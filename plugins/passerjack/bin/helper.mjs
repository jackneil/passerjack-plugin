/**
 * THE PER-MACHINE HELPER (#829i milestone 6; `.claude/rules/claude-code-plugin.md`,
 * THE PER-MACHINE HELPER).
 *
 * Six Claude Code sessions on one computer that share one sign-in held six
 * listen streams, one each. With the helper they hold ONE. The first watcher
 * of a sign-in on this computer binds a local socket and becomes the LEADER:
 * it opens the listen contract with every member's session in one `open`,
 * under the helper's own holder, and hands each member only the events of
 * its own `sub`. Every other watcher of that sign-in is a MEMBER: it attaches
 * over the local socket and prints its own lines, exactly as its own stream
 * would have. When the leader dies, its members see the socket close, one of
 * them binds the socket and leads, and the others attach to it.
 *
 * THE RULES THAT HOLD FOR EVERY HELPER:
 *   - Two sign-ins NEVER share a helper. The address and the holder are keyed
 *     on the sign-in (`signInIdentity`: the OAuth connection, or a hash of the
 *     key) and the origin, and the handshake proves both ends hold it.
 *   - Two versions NEVER mix. The handshake carries the helper protocol and
 *     the plugin version; a watcher that meets a helper of another version
 *     holds its own stream (direct mode), and so does a leader's refusal.
 *   - Anything that fails (no secret, a socket path too long, a bind or an
 *     attach that does not work, a handshake that does not prove) is direct
 *     mode: today's behaviour, one stream for the watcher.
 *   - ONE PEER NEVER HOLDS THE OTHER. Every write races
 *     `HELPER_SEND_TIMEOUT_MS`, and a connection with more than
 *     `HELPER_MAX_UNSENT_BYTES` that the peer did not read closes (`Channel`),
 *     so a member that stops reading (SIGSTOP, Ctrl-Z, a debugger) is closed
 *     and the leader goes on waking the others. The leader beats every
 *     `HELPER_BEAT_MS`, and a member that hears nothing for
 *     `HELPER_SILENCE_MS` elects again (`follow` in `watch.mjs`): a leader
 *     that stopped still takes the connection but never answers the hello,
 *     so the member holds its own stream.
 *   - DIRECT MODE IS NOT FOR GOOD. A watcher that holds its own stream while
 *     the helper runs on this computer asks again every `HELPER_REJOIN_MS`
 *     (`Rejoin` in `watch.mjs`): a leader that answers takes it back as a
 *     member, and when no leader answers it can lead. Its own stream closes
 *     only after the leader's stream carries its session (`in`).
 *
 * THE ACCESS RULE OF THE LOCAL SOCKET: macOS AND LINUX ONLY. The socket is a
 * file in the 0700 sessions folder beside the credentials file, made 0600.
 * Three more walls: (1) the address is derived from a random per-user SECRET
 * (`helper.json`, 0600), so another user cannot name the socket; (2) the
 * handshake is a mutual HMAC challenge over that secret, the sign-in and two
 * fresh nonces, so a process that squats the name cannot pass as a leader
 * and a client cannot pass as a member; (3) the leader writes nothing but its
 * own challenge answer before a member proves itself, and a member trusts no
 * frame before the leader proved itself.
 *
 * ON WINDOWS THE HELPER IS OFF (`helperEnabled`): every watcher holds its own
 * stream, the behaviour before 0.5.3. A named pipe is not a wall there: any
 * local user can list pipe names, so another local account can take the name
 * while no leader holds it and send every watcher of the sign-in to direct
 * mode; and libuv opens the client end with no SECURITY_SQOS_PRESENT, so a
 * process that holds the name and SeImpersonatePrivilege may impersonate the
 * user that connects. The next design (a loopback port written to a file in
 * the user's sessions folder) is in the plugin rule; it waits for the owner's
 * Windows step.
 *
 * This file holds everything that needs no HTTP: the secret, the address,
 * the holder, the frames, the handshake, the election, and the two small
 * memories (the frames of one row, the positions a member has handled).
 * `watch.mjs` runs the leader and the member on top of it. DEPENDENCY-FREE,
 * Node 18+, imports nothing from `src`.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { withLock, writeJsonOnce } from "./credentials.mjs";

/**
 * The helper's own protocol. A handshake of another number is another
 * version: direct mode. 2 since the leader's `beat`: a member of 1 waits for
 * no beat, and a member of 2 would read the silence of a leader of 1 as a
 * leader that stopped, so the two never pair.
 */
export const HELPER_PROTOCOL = 2;

/** The per-user secret, in the sessions folder. */
export const HELPER_SECRET_FILE = "helper.json";

/**
 * Whether the helper runs. `PASSERJACK_HELPER` exactly `0` turns it off on
 * this computer, and it is always off on Windows (the access rule in this
 * file's header): every watcher holds its own stream.
 */
export function helperEnabled(env, platform = process.platform) {
  return platform !== "win32" && env.PASSERJACK_HELPER !== "0";
}

/** The most a member waits for each step of the handshake. */
export const HANDSHAKE_TIMEOUT_MS = 2000;

/**
 * The most one write on a local connection may take. A write that has not
 * left this process by then means a peer that does not read: the connection
 * closes, so one peer never holds the other (`Channel.send`). A peer that
 * reads takes microseconds; the leader writes at most one upstream chunk to a
 * member before it waits.
 */
export const HELPER_SEND_TIMEOUT_MS = 2000;

/** The most bytes a peer may leave unread on one connection before it closes: 16 frames of the largest size. */
export const HELPER_MAX_UNSENT_BYTES = 16 * 64 * 1024;

/** How often a leader tells each member that it is alive (`beat`). */
export const HELPER_BEAT_MS = 2000;

/** A member that hears nothing from its leader for this long (three beats) elects again. */
export const HELPER_SILENCE_MS = 6000;

/** The most an election takes before the watcher gives up and holds its own stream. */
export const ELECTION_BUDGET_MS = 4000;

/**
 * THE REJOIN PROBE. A watcher in direct mode on a computer where the helper
 * runs asks again after this long, plus up to `HELPER_REJOIN_JITTER_MS`
 * (`Rejoin` in `watch.mjs`). A minute, because a watcher in direct mode is
 * fully served in the meantime (it holds its own stream), and asking more
 * often buys nothing: each join costs the leader one `open` of its budget of
 * `HELPER_OPENS_PER_MINUTE` (the server brakes 6 a minute for one holder),
 * and a probe that meets a leader that is still stopped waits
 * `HANDSHAKE_TIMEOUT_MS` and leaves one connection in that leader's listen
 * backlog (128 on macOS) until it goes on.
 */
export const HELPER_REJOIN_MS = 60_000;

/**
 * The jitter of the rejoin probe. Watchers that went to direct mode together
 * (the members of one stopped leader) never probe in step, and their joins
 * still land inside one settle window (`HELPER_SETTLE_MAX_MS`), so the
 * leader opens once for all of them.
 */
export const HELPER_REJOIN_JITTER_MS = 3000;

/**
 * A watcher that joined from direct mode closes its own stream when the
 * leader's stream carries its session (`in`): at once when its own stream
 * ended (the server moved the session to the leader's stream and said
 * `bye replaced`, so every row before the move came on its own stream), else
 * after this long. Both streams carry the session meanwhile, and the
 * positions drop a row that both bring.
 */
export const HELPER_HANDOVER_MS = 5000;

/**
 * The cursors of its own stream that a watcher from direct mode sends with
 * `join` (the first and the newest): the leader opens again from the newest
 * of them that it heard too, so no row of that watcher is lost. Each cursor
 * is about 50 characters, so the frame stays far below `MAX_FRAME_CHARS`;
 * an older cursor would only make the replay longer.
 */
export const HELPER_HANDOVER_HEARD = 64;

/**
 * The election lock is held for the few milliseconds of a probe and a bind.
 * One older than this was left by a process that died in them.
 */
export const ELECTION_LOCK_STALE_MS = 2000;

/** A Unix socket path's limit: `sun_path` is 104 bytes on macOS with its NUL (108 on Linux). */
export const UNIX_PATH_MAX_BYTES = 103;

/** One frame on the local socket, at most. A frame is one JSON object on one line. */
export const MAX_FRAME_CHARS = 64 * 1024;

/** The server's `LISTEN_MAX_SESSIONS_PER_OPEN`: one `open` carries at most this many sessions. */
export const HELPER_MAX_MEMBERS = 20;

/**
 * After a member joins or leaves, the leader waits this long for more before
 * it opens again (sessions often start together), and never longer than
 * `HELPER_SETTLE_MAX_MS` from the first change. A new leader waits the same
 * before its first `open`, so the members of a leader that died attach first.
 */
export const HELPER_SETTLE_MS = 750;
export const HELPER_SETTLE_MAX_MS = 3000;

/**
 * THE OPEN BUDGET OF ONE LEADER: at most this many opens in a minute. The
 * server brakes `open` at 6 a minute for one holder (`listen-open:holder`),
 * and the helper's holder is shared by every leader of the sign-in on this
 * computer, so a leader that dies leaves room for the new leader's open.
 */
export const HELPER_OPENS_PER_MINUTE = 4;

/** The positions a member keeps, so a replay after a takeover never rings twice. */
export const POSITIONS_KEPT = 4096;

/** The wake events, the ones that name a row. `moved`, `hello`, `resync` and `bye` are the stream's own. */
export const WAKE_EVENTS = Object.freeze(["item", "items", "message", "message.passed", "dispatch"]);

const HEX64 = /^[0-9a-f]{64}$/;
const NONCE_RE = /^[0-9a-f]{32}$/;

function hmacHex(secret, text) {
  return crypto.createHmac("sha256", Buffer.from(secret, "hex")).update(text).digest("hex");
}

/**
 * THE PER-USER SECRET: 32 random bytes in `helper.json` in the sessions
 * folder, made ONCE (`writeJsonOnce`: two processes that each made their own
 * would derive two addresses and two holders). Answers the hex secret, or
 * null when it cannot be read or made, or (macOS, Linux) when the file is not
 * this user's own and private: then the watcher holds its own stream.
 *
 * @param {string} dir the sessions folder
 * @param {{ platform?: string, uid?: number | null }} [options]
 */
export function helperSecret(dir, { platform = process.platform, uid = typeof process.getuid === "function" ? process.getuid() : null } = {}) {
  const file = path.join(dir, HELPER_SECRET_FILE);
  const read = () => {
    try {
      if (platform !== "win32") {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || (stat.mode & 0o077) !== 0 || (uid !== null && stat.uid !== uid)) return null;
      }
      const text = fs.readFileSync(file, "utf8");
      if (text.length > 4096) return null;
      const key = JSON.parse(text)?.key;
      return typeof key === "string" && HEX64.test(key) ? key : null;
    } catch {
      return null;
    }
  };
  const have = read();
  if (have) return have;
  if (fs.existsSync(file)) return null; // There and not usable: never replace it.
  try {
    writeJsonOnce(file, { key: crypto.randomBytes(32).toString("hex") }, { platform });
  } catch {
    return null;
  }
  return read();
}

/**
 * The name of one sign-in's helper on this computer: the secret's keyed hash
 * of the origin and the sign-in. Never the version: a helper of another
 * version must be FOUND, so the watcher can fall back instead of opening a
 * second stream under the same holder (the two would replace each other).
 */
function nameOf(secret, origin, identity) {
  return hmacHex(secret, `passerjack-helper-address\0${origin}\0${identity}`).slice(0, NAME_CHARS);
}

/** The length of every name `nameOf` makes. */
const NAME_CHARS = 24;

/**
 * Whether a helper's Unix socket fits in `dir`. Never on Windows: the helper
 * has no address there (the access rule in this file's header). Asked before
 * the secret is made, so a home folder too deep for a socket gets no
 * `helper.json` either.
 */
export function helperPathFits(dir, platform = process.platform) {
  return platform !== "win32" && Buffer.byteLength(path.join(dir, `h-${"0".repeat(NAME_CHARS)}.sock`)) <= UNIX_PATH_MAX_BYTES;
}

/**
 * THE ADDRESS: a Unix socket in the sessions folder, and the election lock
 * beside it. Null on Windows, and when the path would pass
 * `UNIX_PATH_MAX_BYTES` (a deep home folder): direct mode.
 *
 * @param {{ dir: string, secret: string, origin: string, identity: string, platform?: string }} input
 */
export function helperAddress({ dir, secret, origin, identity, platform = process.platform }) {
  if (!helperPathFits(dir, platform)) return null;
  const name = nameOf(secret, origin, identity);
  return { kind: "unix", path: path.join(dir, `h-${name}.sock`), lockFile: path.join(dir, `h-${name}`) };
}

/**
 * THE HELPER'S HOLDER on the listen contract: one for each sign-in on this
 * computer, the same for every leader, so a new leader's `open` takes the
 * seat of the leader that died (the server keeps one seat for each
 * credential and holder) and replaces its stream. 41 characters, which the
 * server's `HOLDER_RE` takes; never a session's `clientId` (a uuid).
 */
export function helperHolder({ secret, origin, identity }) {
  return `h${hmacHex(secret, `passerjack-helper-holder\0${origin}\0${identity}`).slice(0, 40)}`;
}

/** A fresh nonce for the handshake. */
export function helperNonce() {
  return crypto.randomBytes(16).toString("hex");
}

/** One side's proof: the secret's HMAC of the role, the sign-in and both nonces. */
export function helperProof(secret, role, identity, clientNonce, serverNonce) {
  return hmacHex(secret, `passerjack-helper-${role}\0${identity}\0${clientNonce}\0${serverNonce}`);
}

/** A constant-time compare of two proofs. */
export function proofMatches(got, want) {
  if (typeof got !== "string" || typeof want !== "string" || got.length !== want.length || !HEX64.test(got)) return false;
  return crypto.timingSafeEqual(Buffer.from(got, "hex"), Buffer.from(want, "hex"));
}

/** One frame: a JSON object and a line feed. */
export function frameOf(message) {
  return `${JSON.stringify(message)}\n`;
}

/**
 * The frames of one connection, as they arrive. A line that is not a JSON
 * object is skipped; a line over `MAX_FRAME_CHARS` ends the connection
 * (`overflow`), so a peer cannot make the other side hold an endless line.
 */
export class FrameReader {
  constructor() {
    this.buffer = "";
    this.overflow = false;
  }

  push(text) {
    this.buffer += text;
    const out = [];
    for (;;) {
      const at = this.buffer.indexOf("\n");
      if (at === -1) break;
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      if (line.length > MAX_FRAME_CHARS) {
        this.overflow = true;
        return out;
      }
      try {
        const value = JSON.parse(line);
        if (value && typeof value === "object" && !Array.isArray(value)) out.push(value);
      } catch {
        // Not a frame.
      }
    }
    if (this.buffer.length > MAX_FRAME_CHARS) this.overflow = true;
    return out;
  }
}

/**
 * ONE LOCAL CONNECTION, framed. `next(ms)` answers the next frame, `null`
 * once the connection closed, or `undefined` after `ms` with nothing.
 * `send` answers a promise that settles when the frame left this process
 * (the kernel holds it, so a peer reads it even after this process dies):
 * true, or false when the connection is gone. `maxQueued` bounds the frames
 * that this side has not read yet; past it the connection closes.
 *
 * A PEER THAT DOES NOT READ NEVER HOLDS THIS SIDE. A write leaves this
 * process only when the kernel has room, and the kernel has room only when
 * the peer reads. So each `send` races `sendTimeoutMs`, and a send that loses
 * closes the connection and answers false; a send while more than
 * `maxUnsent` bytes wait to leave closes it too. Every send that waits
 * answers false when the connection closes. The frames already in the kernel
 * stay readable by the peer, in order, and nothing after a lost send is ever
 * written: a member that comes back never holds a cursor past a row it did
 * not get.
 */
export class Channel {
  constructor(socket, { maxQueued = 4096, sendTimeoutMs = HELPER_SEND_TIMEOUT_MS, maxUnsent = HELPER_MAX_UNSENT_BYTES } = {}) {
    this.socket = socket;
    this.reader = new FrameReader();
    this.queue = [];
    this.waiters = [];
    this.closed = false;
    this.maxQueued = maxQueued;
    this.sendTimeoutMs = sendTimeoutMs;
    this.maxUnsent = maxUnsent;
    /** The settle function of each send that has not left this process yet. */
    this.sending = new Set();
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      const frames = this.reader.push(chunk);
      for (const value of frames) this.deliver(value);
      if (this.reader.overflow || this.queue.length > this.maxQueued) this.close();
    });
    socket.on("error", () => this.end());
    socket.on("close", () => this.end());
  }

  deliver(value) {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter(value);
    else this.queue.push(value);
  }

  end() {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }

  next(ms = 0) {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift());
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      let timer = null;
      const waiter = (value) => {
        if (timer) clearTimeout(timer);
        resolve(value);
      };
      this.waiters.push(waiter);
      if (ms > 0) {
        timer = setTimeout(() => {
          const at = this.waiters.indexOf(waiter);
          if (at !== -1) this.waiters.splice(at, 1);
          resolve(undefined);
        }, ms);
        timer.unref?.();
      }
    });
  }

  send(message) {
    if (this.closed || this.socket.destroyed) return Promise.resolve(false);
    if (this.socket.writableLength > this.maxUnsent) {
      this.close();
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      let timer = null;
      const settle = (ok) => {
        if (!this.sending.delete(settle)) return;
        clearTimeout(timer);
        resolve(ok);
      };
      this.sending.add(settle);
      timer = setTimeout(() => {
        settle(false);
        this.close();
      }, this.sendTimeoutMs);
      timer.unref?.();
      try {
        this.socket.write(frameOf(message), (err) => settle(!err));
      } catch {
        settle(false);
      }
    });
  }

  close() {
    try {
      this.socket.destroy();
    } catch {
      // Already gone.
    }
    this.end();
    for (const settle of [...this.sending]) settle(false);
  }
}

/**
 * Connect to the address. Answers `{ socket }`, or `{ code }`: `ENOENT` (no
 * socket file) and `ECONNREFUSED` (a socket file that nobody listens on:
 * its leader died) mean NO LEADER; anything else is a reason for direct mode.
 */
export function connectTo(address, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = net.connect(address.path);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ code: "ETIMEDOUT" });
    }, timeoutMs);
    timer.unref?.();
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.removeAllListeners("error");
      // Until a `Channel` takes the socket, an error must not be unhandled.
      socket.on("error", () => {});
      resolve({ socket });
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ code: err?.code ?? "error" });
    });
  });
}

const NO_LEADER = new Set(["ENOENT", "ECONNREFUSED"]);

/**
 * The connections a new leader took before it serves them (`serveConnections`).
 * The election lock's release, and a watcher that stops its own stream before
 * it leads (`Rejoin` in `watch.mjs`), take time between the bind and the
 * leader's handler, and a connection then has no listener: nobody reads its
 * hello, and the member would wait out the handshake and hold its own stream.
 */
const parkedBy = new WeakMap();

/** Bind the address. Answers `{ server }`, or `{ code }` (`EADDRINUSE`: another leader won the race). */
function bindTo(address) {
  return new Promise((resolve) => {
    const server = net.createServer();
    const parked = [];
    const park = (socket) => {
      socket.on("error", () => {});
      parked.push(socket);
    };
    server.on("connection", park);
    parkedBy.set(server, { parked, park });
    const onError = (err) => {
      server.close();
      resolve({ code: err?.code ?? "error" });
    };
    server.once("error", onError);
    server.listen(address.path, () => {
      server.removeListener("error", onError);
      server.on("error", () => {});
      try {
        fs.chmodSync(address.path, 0o600);
      } catch {
        // The folder is 0700 and the handshake proves every member anyway.
      }
      resolve({ server });
    });
  });
}

/**
 * The leader serves its socket: `onConnection` takes every connection from
 * now on, and first each one that came while nobody served it (`bindTo`).
 */
export function serveConnections(server, onConnection) {
  const held = parkedBy.get(server);
  parkedBy.delete(server);
  if (held) server.removeListener("connection", held.park);
  server.on("connection", onConnection);
  for (const socket of held?.parked.splice(0) ?? []) if (!socket.destroyed) onConnection(socket);
}

/**
 * Remove the socket file of a leader that died (its connect was refused).
 * ONLY a socket: a regular file or a link at that name is not the helper's,
 * so the answer is false and the watcher holds its own stream.
 */
function removeDeadSocket(file) {
  try {
    if (!fs.lstatSync(file).isSocket()) return false;
    fs.unlinkSync(file);
    return true;
  } catch (err) {
    return err?.code === "ENOENT";
  }
}

/** A helper socket file this old whose connect is refused is swept at a watcher's start. */
export const DEAD_SOCKET_SWEEP_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Remove the socket files of helpers that died with no election after them
 * (a sign-in that is gone: nothing elects at its address again). A file is
 * removed only when it is a SOCKET, older than `DEAD_SOCKET_SWEEP_MS`, and
 * its connect is refused, all under that address's election lock, so a live
 * leader's file and one an election is binding now are never touched. Never
 * throws. Never on Windows: the helper is off there (`helperEnabled`).
 */
export async function sweepHelperSockets(dir, { now = Date.now(), platform = process.platform } = {}) {
  if (platform === "win32") return;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = /^(h-[0-9a-f]{24})\.sock$/.exec(name);
    if (!match) continue;
    const address = { kind: "unix", path: path.join(dir, name), lockFile: path.join(dir, match[1]) };
    try {
      const stat = fs.lstatSync(address.path);
      if (!stat.isSocket() || now - stat.mtimeMs <= DEAD_SOCKET_SWEEP_MS) continue;
      await withLock(
        address.lockFile,
        async () => {
          const probe = await connectTo(address);
          if (probe.socket) {
            probe.socket.destroy();
            return;
          }
          if (probe.code === "ECONNREFUSED" && fs.lstatSync(address.path).ino === stat.ino) removeDeadSocket(address.path);
        },
        { staleMs: ELECTION_LOCK_STALE_MS, waitMs: ELECTION_BUDGET_MS },
      );
    } catch {
      // Raced with an election, or not ours: the next start looks again.
    }
  }
}

/**
 * THE ELECTION. A watcher connects first: a live leader answers, and the
 * watcher is a member (`follower`, with the socket). When nobody answers, it
 * takes the election lock (`withLock`, the plugin's one lock), connects once
 * more (another watcher may have won meanwhile), removes the socket file of
 * a leader that died, and binds: the bind is the leadership (`leader`, with
 * the server). Answers `direct` with a closed word when it cannot do either
 * inside `budgetMs`.
 *
 * @param {{ kind: string, path: string, lockFile: string }} address
 */
export async function elect(address, { budgetMs = ELECTION_BUDGET_MS } = {}) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    const first = await connectTo(address);
    if (first.socket) return { kind: "follower", socket: first.socket };
    if (!NO_LEADER.has(first.code)) return { kind: "direct", why: first.code };
    let outcome;
    try {
      outcome = await withLock(
        address.lockFile,
        async () => {
          const again = await connectTo(address);
          if (again.socket) return { kind: "follower", socket: again.socket };
          if (!NO_LEADER.has(again.code)) return { kind: "direct", why: again.code };
          if (!removeDeadSocket(address.path)) return { kind: "direct", why: "not-a-socket" };
          const bound = await bindTo(address);
          if (bound.server) return { kind: "leader", server: bound.server };
          if (bound.code === "EADDRINUSE") return null;
          return { kind: "direct", why: bound.code };
        },
        { staleMs: ELECTION_LOCK_STALE_MS, waitMs: Math.max(0, deadline - Date.now()) },
      );
    } catch {
      return { kind: "direct", why: "lock" };
    }
    if (outcome) return outcome;
    await new Promise((resolve) => setTimeout(resolve, 20 + Math.floor(Math.random() * 60)));
  }
  return { kind: "direct", why: "timeout" };
}

/**
 * THE MEMBER'S HANDSHAKE, over a connected socket. It says hello with its
 * protocol, its version and a nonce; the leader answers with its own and its
 * proof; a leader of another version or a proof that does not match is
 * direct mode (`version`, `auth`). Then the member proves itself and sends
 * `join`, and waits for `welcome` (`refused` otherwise: a full helper, a
 * join the leader would not take).
 *
 * @returns {Promise<{ ok: true, channel: Channel, welcome: object } | { ok: false, why: string }>}
 */
export async function joinHelper(socket, { secret, identity, version, join }) {
  const channel = new Channel(socket, { maxQueued: 64 });
  const cn = helperNonce();
  await channel.send({ t: "hi", proto: HELPER_PROTOCOL, version, cn });
  const hi = await channel.next(HANDSHAKE_TIMEOUT_MS);
  const fail = (why) => {
    channel.close();
    return { ok: false, why };
  };
  if (hi === undefined) return fail("timeout");
  if (!hi || hi.t !== "hi") return fail("closed");
  if (hi.proto !== HELPER_PROTOCOL || hi.version !== version) return fail("version");
  if (typeof hi.sn !== "string" || !NONCE_RE.test(hi.sn) || !proofMatches(hi.proof, helperProof(secret, "leader", identity, cn, hi.sn))) {
    return fail("auth");
  }
  await channel.send({ t: "join", proof: helperProof(secret, "member", identity, cn, hi.sn), ...join });
  const welcome = await channel.next(HANDSHAKE_TIMEOUT_MS);
  if (welcome === undefined) return fail("timeout");
  // Closed with no answer: the leader died or stepped down in the middle.
  if (welcome === null) return fail("closed");
  if (welcome.t !== "welcome") return fail("refused");
  channel.maxQueued = 100_000;
  return { ok: true, channel, welcome };
}

/**
 * THE LEADER'S HANDSHAKE, for a socket that connected. It reads ONE hello
 * (nothing is written first); a member of another version gets the leader's
 * protocol and version, so it falls back, and is closed. Otherwise the
 * leader answers its proof and reads `join`, whose proof must match. Answers
 * `{ channel, join }`, or null (closed).
 */
export async function admitMember(socket, { secret, identity, version }) {
  const channel = new Channel(socket, { maxQueued: 4 });
  const hi = await channel.next(HANDSHAKE_TIMEOUT_MS);
  if (!hi || hi.t !== "hi" || typeof hi.cn !== "string" || !NONCE_RE.test(hi.cn)) {
    channel.close();
    return null;
  }
  if (hi.proto !== HELPER_PROTOCOL || hi.version !== version) {
    await channel.send({ t: "hi", proto: HELPER_PROTOCOL, version });
    channel.close();
    return null;
  }
  const sn = helperNonce();
  await channel.send({ t: "hi", proto: HELPER_PROTOCOL, version, sn, proof: helperProof(secret, "leader", identity, hi.cn, sn) });
  const join = await channel.next(HANDSHAKE_TIMEOUT_MS);
  if (!join || join.t !== "join" || !proofMatches(join.proof, helperProof(secret, "member", identity, hi.cn, sn))) {
    channel.close();
    return null;
  }
  channel.maxQueued = 4096;
  return { channel, join };
}

/**
 * THE FRAMES OF ONE ROW. The listen contract sends a journal row that two
 * subscriptions of one stream match as two frames, and ONLY THE LAST carries
 * the row's cursor (`emit` in `src/listen/hub.ts`, one synchronous write per
 * row). `push` holds a wake frame with no id of its own until the frame that
 * carries the row's id, then answers them all with that id as their
 * POSITION: the same row has the same position on every stream (the cursor
 * is deterministic for an account, `listen-contract.md`, THE CURSOR), which
 * is what lets a member drop a row that a replay brings again. A stream's
 * own frames (`moved`, `hello`, `resync`, `bye`) pass at once with their own
 * id. Frames held when the stream ends are dropped by `reset`: the replay
 * from the cursor brings the whole row again.
 */
export class RowFrames {
  constructor() {
    this.held = [];
  }

  push(record) {
    if (!WAKE_EVENTS.includes(record.event)) return [{ ...record, pos: record.id ?? null }];
    if (record.id === null || record.id === undefined) {
      this.held.push(record);
      return [];
    }
    const out = [...this.held, record].map((r) => ({ ...r, pos: record.id }));
    this.held = [];
    return out;
  }

  reset() {
    this.held = [];
  }
}

/**
 * The positions one member has handled, oldest out first. `add` answers
 * false for a position already handled: the member prints nothing for it.
 */
export class Positions {
  constructor(max = POSITIONS_KEPT) {
    this.max = max;
    this.set = new Set();
  }

  add(key) {
    if (this.set.has(key)) return false;
    this.set.add(key);
    if (this.set.size > this.max) this.set.delete(this.set.values().next().value);
    return true;
  }
}

/**
 * The cursors one watcher has heard, oldest first, each once: as a member
 * (the leader passes on every cursor) and as a leader (its own stream's).
 * Cursors are sealed, so their order is known only from this list. A member
 * that attaches after a new leader's first `open` brings its last cursor; when
 * that cursor is in the leader's list, the leader can open again FROM it, and
 * no row of that member is lost (`HelperGroup` in `watch.mjs`).
 */
export class CursorHistory {
  constructor(max = POSITIONS_KEPT) {
    this.max = max;
    this.list = [];
  }

  note(cursor) {
    if (!cursor || this.list.includes(cursor)) return;
    this.list.push(cursor);
    if (this.list.length > this.max) this.list.shift();
  }

  /** The place of `cursor` in the list, or -1 for a cursor this watcher never heard. */
  indexOf(cursor) {
    return cursor ? this.list.indexOf(cursor) : -1;
  }

  /** Of `cursors`, the one this watcher heard last, or null when it heard none of them. */
  newestOf(cursors) {
    let newest = null;
    let at = -1;
    for (const cursor of cursors) {
      const i = this.indexOf(cursor);
      if (i > at) {
        newest = cursor;
        at = i;
      }
    }
    return newest;
  }

  /**
   * What a watcher from direct mode tells the leader that it heard
   * (`HELPER_HANDOVER_HEARD`): the first cursor (where its own stream
   * started, the helper's last cursor when a helper stream carried it) and
   * the newest.
   */
  heard(max = HELPER_HANDOVER_HEARD) {
    if (this.list.length <= max) return [...this.list];
    return [this.list[0], ...this.list.slice(this.list.length - max + 1)];
  }
}

/**
 * The open budget of one leader (`HELPER_OPENS_PER_MINUTE`): `waitMs` is how
 * long the next open must wait, 0 when it may go now.
 */
export class OpenBudget {
  constructor(max = HELPER_OPENS_PER_MINUTE, windowMs = 60_000) {
    this.max = max;
    this.windowMs = windowMs;
    this.times = [];
  }

  note(now = Date.now()) {
    this.times.push(now);
    while (this.times.length > this.max) this.times.shift();
  }

  waitMs(now = Date.now()) {
    if (this.times.length < this.max) return 0;
    return Math.max(0, this.times[0] + this.windowMs - now);
  }
}
