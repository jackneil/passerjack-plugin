#!/usr/bin/env node
/**
 * The PasserJack watcher: the plugin's monitor command.
 *
 * Claude Code starts this in the background for the whole of an interactive
 * session and turns every line it prints into a notification. It holds the
 * server-sent-events form of one feed per lane (`feed=items&tag=...`, and a
 * message lane that is `feed=messages&to=...` when a name is set and
 * `feed=messages&session=...` alone otherwise) and prints one line per doorbell,
 * message and catch-up, in the server's own lines-mode words.
 *
 * WHY THIS AND NOT THE CURL RECIPE. The server ends every feed at fourteen
 * minutes (Railway cuts any response at fifteen), and under the curl recipe
 * the command's exit is itself a wake-up: the session wakes, reads the goodbye,
 * and re-arms, four times an hour whether anything happened or not. This
 * process re-arms itself, carrying the goodbye's cursor as `Last-Event-ID`, so
 * the session only ever wakes for something that arrived.
 *
 * THE CREDENTIAL. `PASSERJACK_API_KEY` from the environment wins when it is
 * set (see `readConfig`), BUT NOT OVER ANOTHER ACCOUNT (D8, #787i, plugin
 * 0.4.0): when the credentials file also holds a sign-in for this origin,
 * the watcher asks `GET /api/me` with each, at start and whenever that
 * sign-in changes. Different accounts: it registers nothing, writes no link
 * (so every hook does nothing) and prints ONE line, `ACCOUNTS_DIFFER_LINE`.
 * The same account: the key runs the watch, and the link carries the
 * remote-answer mark, so the request hook may take the owner's answers. A
 * key with no saved sign-in runs the watch with NO mark: messages and status
 * work, and every permission prompt stays at the terminal, so a repository
 * that sets the key cannot press Allow on this computer from another
 * account. A saved sign-in alone always carries the mark. Otherwise the credentials file that
 * `/passerjack:connect` writes (`credentials.mjs`): a browser sign-in, whose
 * access token this process refreshes before it expires and on a 401, under a
 * lock shared by every session on the machine, or a key saved with `--paste`.
 * With neither, it prints ONE waiting line and checks the file every three
 * seconds, so a sign-in made after Claude Code started reaches this session
 * with no restart. A sign-in the server refuses prints ONE stopped line and
 * the watch waits again. WHILE it watches it keeps checking the file the same
 * way: a sign-out stops the watch with no line (the person did it on
 * purpose), and a new sign-in (another account, or a pasted key) restarts the
 * watch on it. The key or token goes into one request header and nowhere
 * else: never printed, never logged, never on a command line.
 *
 * PRESENCE. At start it registers this session (`POST /api/sessions`: host,
 * the working directory's last segment, the repo's `owner/name`, the branch)
 * and prints ONE line saying so; before every reconnect it registers again,
 * silently and idempotently (same `clientId`), and each feed carries the
 * session id so the server can keep it marked present. The `clientId` comes
 * from the Claude Code session and the sign-in (`sessionClientId`), so a
 * restarted or resumed Claude Code comes back to the SAME row, unless another
 * Claude Code that still runs holds that row (a second terminal on the same
 * session, `linkedElsewhere`): then it registers a row of its own. A
 * registration that fails prints nothing and the watch runs on without
 * presence.
 *
 * THE WATCHER NEVER ENDS ITS SESSION ON THE SERVER. SIGINT, SIGTERM and SIGHUP
 * (Claude Code closing), a new sign-in and every lane stopping all leave the
 * row in place: `DELETE /api/sessions/<id>` cascades the session's Agents page
 * thread away (migration 0138), with an owner message that the session did
 * not read yet and a reply that the owner did not read yet. The row goes
 * quiet once its feed is gone and expires a day after its last sign of life;
 * the agent bridge does the same (`bridge.mjs`, session end). The signal
 * handlers are the exit path (the lanes never resolve on their own, so
 * `beforeExit` would never fire): they let a refresh in flight finish, remove
 * this watcher's link file and exit. FROM 0.8.2 (#1045i) THE SESSIONEND HOOK
 * MARKS the row ended when Claude Code itself exits (`hook.mjs end`,
 * `runEnder` in `hook-core.mjs`; `POST /api/sessions/<id>/end`), which
 * deletes nothing: the thread and an unread owner message stay, and this
 * watcher's next registration of the same row (a resume) clears the mark; a
 * resume registers once more 12 s later, for a mark that crossed its first
 * registration (`settleLater`). Only
 * after this watcher and Claude Code are gone, with no live link of any
 * process naming the row, and never at `/clear` or `/resume`. Claude Code
 * stops this monitor BEFORE it runs SessionEnd, and the link goes with it, so
 * the hook marks the row that the hooks kept in their state (`row`,
 * `noteRow`). A signal to this watcher alone marks nothing.
 */

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bearerOf,
  credentialsPath,
  fingerprint,
  needsRefresh,
  readAccount,
  readCredentials,
  remoteMark,
  renewCredential,
  requestRefresh,
  sameSignIn,
  signInIdentity,
  writeJsonAtomic,
} from "./credentials.mjs";
import {
  CursorHistory,
  HANDSHAKE_TIMEOUT_MS,
  HELPER_BEAT_MS,
  HELPER_HANDOVER_HEARD,
  HELPER_HANDOVER_MS,
  HELPER_MAX_MEMBERS,
  HELPER_REJOIN_JITTER_MS,
  HELPER_REJOIN_MS,
  HELPER_SETTLE_MAX_MS,
  HELPER_SETTLE_MS,
  HELPER_SILENCE_MS,
  OpenBudget,
  Positions,
  RowFrames,
  admitMember,
  elect,
  helperAddress,
  helperEnabled,
  helperHolder,
  helperPathFits,
  helperSecret,
  joinHelper,
  serveConnections,
  sweepHelperSockets,
} from "./helper.mjs";
import { findOnPath, safeCwd } from "./programs.mjs";
import {
  claimKeeper,
  claudeKey,
  linkedElsewhere,
  linkHolder,
  linksDir,
  processAlive,
  releaseKeeper,
  removeLink,
  sessionClientId,
  sweepLinks,
  writeLink,
} from "./session-link.mjs";
import {
  ACCOUNTS_DIFFER_LINE,
  BurstWindow,
  KEEPER_TICK_MS,
  keeperBeatMs,
  LISTEN_HEALTHY_MS,
  LISTEN_OPEN_PATH,
  LISTEN_PLAN_WAIT_MS,
  LISTEN_PROBE_MS,
  LISTEN_PROTOCOL,
  LISTEN_TICKET_MARGIN_MS,
  allPassedLine,
  burstLine,
  byeAction,
  doorbellFromItem,
  itemUnreadLine,
  itemsMovedLine,
  listenBackoffMs,
  listenCatchupLine,
  listenBadRequestKind,
  listenCursorOrNull,
  listenDoorbellLine,
  listenMessageLine,
  listenOpenBody,
  listenOpenBodyMany,
  listenSessionEntry,
  listenUrlAllowed,
  messageBurstLine,
  retryAfterMs,
  uuidOrNull,
  IDLE_TIMEOUT_MS,
  KEY_REFUSED_LINE,
  MAX_RETRY_HINT_MS,
  MIN_HEALTHY_LIFETIME_MS,
  NO_SESSION_LINE,
  OutageMemo,
  SAVED_KEY_REFUSED_LINE,
  SIGN_IN_EXPIRED_LINE,
  SseParser,
  TOO_MANY_WATCHERS_WAIT_MS,
  WAITING_FOR_SIGN_IN_LINE,
  backoffMs,
  burstLineFor,
  feedUrl,
  laneStoppedLine,
  lineForFrame,
  readConfig,
  registeredLine,
  reprintsRegistered,
  resumeHeader,
  resumeSettleMs,
  sessionBody,
  sessionIdFrom,
} from "./watch-core.mjs";

const VERSION = "0.8.10";

/**
 * Where this watcher tells the plugin's hooks which session it holds
 * (`session-link.mjs`): the folder beside the credentials file, and the
 * Claude Code process id it runs under. No credential is ever in that file.
 */
const LINKS_DIR = linksDir();
const CLAUDE_KEY = claudeKey(process.env);

/**
 * THE PRESENCE KEEPER (`node watch.mjs --keep`, 0.7.0, #973i). The plugin's
 * hooks start it, detached, when they find no live link: the monitor was
 * stopped (an agent's TaskStop), failed at launch (seen on Windows), or never
 * starts (a session of the Agent SDK). It is this file with no lanes and no
 * lines: it registers the session, writes the link (`keeper: true`) so the
 * hooks post, renews the sign-in for them (`keepFresh`), and registers again
 * every `KEEPER_BEAT_MS`, so the row stays live. It never wakes the session.
 * It leaves when Claude Code (`CLAUDE_PID`) is gone, and when a live watcher
 * holds the link: a watcher that starts takes a keeper's link over
 * (`Presence.ensureLink`). One keeper for each Claude Code process
 * (`claimKeeper`).
 */
const KEEPER = process.argv.includes("--keep");

function print(line) {
  // The keeper's stdout goes nowhere, and it never prints.
  if (KEEPER) return;
  process.stdout.write(`${line}\n`);
}

/** A sleep that ends early when `signal` aborts (the credential died). */
function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** How often the waiting watcher looks at the credentials file: one `stat`. */
const SIGN_IN_POLL_MS = 3000;

/** The least time between two renewals that `keepFresh` starts. */
const KEEP_FRESH_RETRY_MS = 60_000;

/** Statuses asking again will never fix: say so once and stop that lane. */
const PERMANENT = new Set([400, 403, 404]);

/** How long a registration may take before the watch goes on without it. */
const REGISTER_TIMEOUT_MS = 5000;

/** The most the way out waits for a refresh in flight, so its rotated pair is saved. */
const END_TIMEOUT_MS = 2000;

/**
 * A registration younger than this is not repeated before a connect. Both
 * lanes open together at start and reconnect within moments of each other
 * after the server's goodbye, and one POST answers for all of them.
 */
const FRESH_MS = 10_000;

function requestHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    "user-agent": `passerjack-claude-plugin/${VERSION}`,
  };
}

/**
 * A key from `PASSERJACK_API_KEY`. It cannot be renewed, and a 401 on it keeps
 * the behaviour it always had: say so once and exit (`stopOnDeadKey`).
 * `remote` is its remote-answer mark when the watcher proved that the saved
 * sign-in is of the same account, else null (D8). Its watch stops only with
 * `different`: the saved sign-in changed to another account.
 */
class EnvAuth {
  constructor(key, remote = null) {
    this.key = key;
    this.kind = "env";
    this.identity = signInIdentity({ kind: "env", key });
    this.remote = remote;
    this.dead = false;
    this.stopReason = null;
    this.controller = new AbortController();
    this.signal = this.controller.signal;
    this.inFlight = null;
  }

  get stopped() {
    return this.stopReason !== null;
  }

  async bearer() {
    return this.key;
  }

  token() {
    return this.key;
  }

  async recover() {
    return "dead";
  }

  stop(reason) {
    if (this.stopReason !== null) return;
    this.stopReason = reason;
    this.controller.abort();
  }
}

/**
 * A credential from the credentials file. ONE recovery runs at a time in this
 * process (every lane and the registration can hit the same 401 together),
 * and `refreshUnderLock` makes it one per MACHINE: it re-reads the file under
 * the lock, so a token another session already refreshed is used rather than
 * spending the refresh token a second time, which the server would read as a
 * replay outside its grace window.
 *
 * The watch on this credential STOPS (`signal` aborts, every lane drops what
 * it is doing) for one of three reasons, in `stopReason`:
 *   - `refused`: the server refused the credential. `main` prints one line
 *     and waits for a different one.
 *   - `signed-out`: the file is gone, or now names another origin. A person
 *     did that on purpose, so nothing is printed, and the watch waits.
 *   - `replaced`: the file holds a NEW sign-in (another `connection` id, or
 *     another key). The watch starts again on it, with a new presence
 *     `clientId`, because it may be another account.
 * A token that another session rotated is the SAME sign-in (`sameSignIn`),
 * and is taken over in place with no stop.
 */
class FileAuth {
  constructor(file, cred) {
    this.file = file;
    this.cred = cred;
    this.kind = cred.kind;
    /** The sign-in this watch runs on; a rotated pair keeps it, a new sign-in is a new watch. */
    this.identity = signInIdentity(cred);
    /** The saved sign-in is the bearer, so the request hook may take the owner's answers (D8). */
    this.remote = remoteMark(this.identity);
    this.dead = false;
    this.stopReason = null;
    this.controller = new AbortController();
    this.signal = this.controller.signal;
    this.inFlight = null;
    /** A rotated pair that the file could not take: see `refreshUnderLock`. */
    this.unsaved = null;
    this.fileTimer = null;
    this.fileStamp = statStamp(file);
    /** When `keepFresh` last tried a renewal, so a failing one is tried once a minute and no more. */
    this.lastKeepFresh = 0;
  }

  get stopped() {
    return this.stopReason !== null;
  }

  token() {
    return bearerOf(this.cred);
  }

  /** The token to send, refreshed first when it has less than a few minutes left. */
  async bearer() {
    if (!this.stopped && needsRefresh(this.cred)) await this.recover(this.token());
    return this.token();
  }

  /**
   * `usedToken` was refused (or is due). Answers `ok` (use `token()` now),
   * `transient` (try again later; the network or the lock) or `dead`.
   */
  recover(usedToken) {
    if (this.stopped) return Promise.resolve("dead");
    if (this.token() !== usedToken) return Promise.resolve("ok");
    this.inFlight ??= this.renew(usedToken).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  async renew(usedToken) {
    const out = await renewCredential(this.file, {
      staleToken: usedToken,
      refresh: (cred) => requestRefresh(cred),
      unsaved: this.unsaved,
    });
    if (this.stopped) return "dead";
    if (out.kind === "transient") return "transient";
    if (out.kind === "ok") {
      if (!sameSignIn(this.cred, out.cred)) {
        this.stop("replaced");
        return "dead";
      }
      // `replaces` is what the FILE holds, which after two failed saves is
      // older than the pair this process held before.
      this.unsaved = out.saved === false ? { cred: out.cred, replaces: out.replaces } : null;
      this.cred = out.cred;
      this.fileStamp = statStamp(this.file);
      return "ok";
    }
    if (out.kind === "gone") {
      this.stop("signed-out");
      return "dead";
    }
    this.dead = true;
    this.stop("refused");
    return "dead";
  }

  stop(reason) {
    if (this.stopReason !== null) return;
    this.stopReason = reason;
    this.unwatchFile();
    this.controller.abort();
  }

  /**
   * While the watch runs, one `stat` of the file every few seconds, the same
   * check `waitForSignIn` makes. Nothing else would ever see a sign-out or a
   * new sign-in: a pasted key never comes due, and a browser sign-in only
   * looks at the file when it refreshes, up to an hour later.
   */
  watchFile(origin) {
    this.fileTimer = setInterval(() => {
      this.keepFresh();
      const stamp = statStamp(this.file);
      if (stamp === this.fileStamp) return;
      this.fileStamp = stamp;
      const cred = stamp === "missing" ? null : readCredentials(this.file);
      if (!cred || cred.origin !== origin) {
        this.stop("signed-out");
      } else if (!sameSignIn(this.cred, cred)) {
        this.stop("replaced");
      } else if (fingerprint(cred) !== fingerprint(this.cred) && !this.unsaved) {
        // Another session rotated the pair: take it over in place.
        this.cred = cred;
      }
    }, SIGN_IN_POLL_MS);
    this.fileTimer.unref?.();
  }

  /**
   * Renew the sign-in ahead of its expiry even while no connect asks for a
   * token. The plugin's hooks read the access token from the file and never
   * renew it themselves (`hook.mjs`: a short process cannot keep a rotated
   * pair it failed to save), and a connect asks only about every fourteen
   * minutes, so without this the file could hold a token that has run out
   * for minutes at a time and each hook in that time would post nothing.
   * The same single-flight renewal, under the machine's lock, as a connect.
   */
  keepFresh() {
    if (this.stopped || this.inFlight || !needsRefresh(this.cred)) return;
    const now = Date.now();
    if (now - this.lastKeepFresh < KEEP_FRESH_RETRY_MS) return;
    this.lastKeepFresh = now;
    void this.recover(this.token());
  }

  unwatchFile() {
    if (this.fileTimer) clearInterval(this.fileTimer);
    this.fileTimer = null;
  }
}

/** One `stat` of the file, as a stamp that changes when the file does. */
function statStamp(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "missing";
  }
}

/**
 * One fact from git, or null on any failure (no git, not a repository, no
 * remote, a timeout). An argv array and no shell, so nothing in a directory
 * name or a remote is ever interpreted.
 *
 * `git` is started by its ABSOLUTE path from an absolute PATH entry, never by
 * a bare name: on Windows a bare name is looked for in the current folder
 * first, which is the project, so a `git.exe` in a cloned repository would
 * run (`programs.mjs`). The project is named with `-C`, and on Windows the
 * child starts in System32.
 */
function git(gitPath, args) {
  return new Promise((resolve) => {
    if (!gitPath) return resolve(null);
    execFile(
      gitPath,
      ["-C", process.cwd(), ...args],
      { timeout: 2000, windowsHide: true, encoding: "utf8", cwd: safeCwd(process.platform, process.env) },
      (err, stdout) => {
        if (err) return resolve(null);
        const out = String(stdout ?? "").trim();
        resolve(out || null);
      },
    );
  });
}

async function gatherFacts() {
  const gitPath = findOnPath("git", { env: process.env, platform: process.platform });
  const [remote, branch] = await Promise.all([
    git(gitPath, ["remote", "get-url", "origin"]),
    git(gitPath, ["rev-parse", "--abbrev-ref", "HEAD"]),
  ]);
  // Raw here and reduced by `sessionBody` before anything is sent: the full
  // directory and the remote URL (which may carry a token) never leave. The
  // presence `clientId` is NOT here: each watch makes its own (`watchWith`).
  return { hostname: os.hostname(), cwd: process.cwd(), remote, branch };
}

/**
 * This session's registration. Quiet by construction: the only line it ever
 * prints is a successful registration's, once per distinct session id (the
 * first, and again only when the server hands back a NEW id because an End, an
 * eviction or the sweep took the old row), never on a same-id re-registration.
 */
class Presence {
  constructor(config, auth, body) {
    this.config = config;
    this.auth = auth;
    this.body = body;
    /** The `clientId` this watch was given (`sessionClientId`); see the 409 in `post`. */
    this.derivedClientId = body.clientId ?? null;
    /** True once a 409 for the derived id was answered by registering with a random one. */
    this.fellBack = false;
    /** True once this watch left a row that another Claude Code process holds (`splitIfShared`). */
    this.splitOff = false;
    this.id = null;
    this.confirmedAt = 0;
    this.inFlight = null;
    this.disabled = false;
    this.announcedId = null;
    /** The session id the link file names now, or null when there is none. */
    this.linkedId = null;
    /** The old row that this watch registered once more (`settleLater`), or null. */
    this.settledId = null;
    /**
     * How the last registration went: `ok`, `unreachable` (no answer, or a
     * 5xx), `refused-401` (a dead key) or `refused-other` (any other refusal,
     * a 429 included). The nameless message lane reads it, because for that
     * lane a registration that failed is the whole watch failing.
     */
    this.lastOutcome = "ok";
  }

  /** One POST, shared by every caller while it is in flight. Resolves to its outcome. */
  register() {
    if (this.disabled) return Promise.resolve(this.lastOutcome);
    this.inFlight ??= this.post()
      .then((outcome) => {
        this.lastOutcome = outcome;
        return outcome;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  /** Answers `ok`, `unreachable`, `refused-401` or `refused-other`; see `lastOutcome`. */
  async post(renewed = false, fallback = false) {
    let res;
    const token = await this.auth.bearer();
    try {
      res = await fetch(new URL("/api/sessions", this.config.origin), {
        method: "POST",
        headers: { ...requestHeaders(token), "content-type": "application/json" },
        body: JSON.stringify(this.body),
        redirect: "error",
        signal: AbortSignal.timeout(REGISTER_TIMEOUT_MS),
      });
    } catch {
      // Unreachable. Keep whatever id we had: the row outlives a blip, and the
      // feed that fails alongside will ask again on its next attempt.
      return "unreachable";
    }
    if (res.status === 401 && this.auth.kind !== "env") {
      // A token that expired or was rotated by another session: renew it and
      // ask once more. A renewal that cannot happen yet is a transient.
      await res.body?.cancel().catch(() => {});
      const recovered = await this.auth.recover(token);
      if (recovered === "ok" && !renewed) return this.post(true, fallback);
      return recovered === "dead" ? "refused-401" : "unreachable";
    }
    let answer = null;
    try {
      answer = await res.json();
    } catch {
      // Not JSON (a captive portal, a proxy page): no id.
    }
    if (this.disabled) return "refused-other";
    // A 5xx or a 429 is a transient, exactly like the network error above: the
    // server is overloaded or restarting, not saying no, so keep whatever id we
    // had. Only a real refusal (401 a dead key, 400 a shape, 409 the cap or a
    // foreign clientId) means no session, and the feed goes without one.
    if (res.status >= 500) return "unreachable";
    if (res.status === 429) return "refused-other";
    if (res.status === 409 && !fallback && !this.fellBack && this.derivedClientId && this.body.clientId === this.derivedClientId) {
      // The derived id is held by another credential of this account (a row
      // from an earlier sign-in that the hash did not tell apart). A 409 also
      // means the session cap, so the random id is kept only when it works.
      const derived = this.body.clientId;
      this.body = { ...this.body, clientId: randomUUID() };
      const outcome = await this.post(renewed, true);
      if (outcome === "ok") {
        this.fellBack = true;
        return outcome;
      }
      this.body = { ...this.body, clientId: derived };
      return outcome;
    }
    const id = res.ok ? sessionIdFrom(answer) : null;
    if (id && this.mayShare() && linkedElsewhere(LINKS_DIR, CLAUDE_KEY, id)) {
      // Another running Claude Code process (a second terminal on a resumed
      // session) holds this row: register a row of our own, before any link
      // or line names the shared one (`linkedElsewhere`).
      this.splitOff = true;
      this.body = { ...this.body, clientId: randomUUID() };
      return this.post(renewed, true);
    }
    this.id = id;
    this.confirmedAt = id ? Date.now() : 0;
    this.relink();
    // The server's 200 is an old row, which an ender's mark can cross; its 201 is a new row (`settleLater`).
    if (id) this.settleLater(id, res.status === 200);
    if (id && id !== this.announcedId && reprintsRegistered("new-id")) {
      this.announcedId = id;
      print(registeredLine({ ...this.body, id }));
    }
    if (id) return "ok";
    return res.status === 401 ? "refused-401" : "refused-other";
  }

  /**
   * ONE MORE REGISTRATION OF AN OLD ROW (0.8.2, #1045i, the review of release
   * 29; `RESUME_SETTLE_MS` in `watch-core.mjs`). The ender of the Claude Code
   * that exited marks the row ended when no live link names it, and this
   * registration came before this watch's link. A mark that crossed it is
   * cleared by the registration `resumeSettleMs` later, once for each row of
   * this watch, at its first registration: a new row (201, `old` false) is no
   * row that an ender knows, and a later 200 for it is this watch's own beat.
   * Silent, as each same-id registration is.
   */
  settleLater(id, old) {
    if (this.settledId === id) return;
    this.settledId = id;
    if (!old) return;
    const timer = setTimeout(() => {
      if (!this.disabled && this.id === id) void this.register();
    }, resumeSettleMs(process.env));
    timer.unref?.();
  }

  /**
   * Keep the link file in step with the session this watcher holds, so the
   * plugin's hooks post the turn's state for the right session, and for none
   * when it has none.
   */
  relink() {
    if (this.id === this.linkedId) return;
    if (this.id) {
      // The keeper never writes over a live process's link: its guard leaves.
      if (KEEPER && heldByOther()) return;
      this.linkWritten(writeLink(this.linkFor(this.id)));
    } else {
      // Only this watcher's own link: another watcher of the same Claude Code
      // process (a plugin reload) may hold the file now.
      removeLink(LINKS_DIR, CLAUDE_KEY, process.pid);
    }
    this.linkedId = this.id;
  }

  /**
   * Put the link back when it is gone, or names a watcher that has exited or
   * another session: a second watcher of this Claude Code process that
   * exited took it with it. A live other watcher's link for the same session
   * is left alone. One small read, before each connect.
   */
  ensureLink() {
    if (!this.id || !CLAUDE_KEY) return;
    const held = linkHolder(LINKS_DIR, CLAUDE_KEY);
    if (held && held.watcherPid !== process.pid && processAlive(held.watcherPid)) {
      // Another live process holds the link. The keeper never takes it (its
      // guard leaves); a watcher leaves another watcher's link of this session
      // alone, and takes a keeper's link over (0.7.0): the watcher is the one
      // that can wake the session.
      if (KEEPER) return;
      if (!held.keeper && held.sessionId === this.id) return;
    } else if (held && held.watcherPid === process.pid && held.sessionId === this.id && held.remote === (this.auth.remote ?? null)) {
      // This process's own link keeps its remote-answer mark in step (D8).
      return;
    }
    this.linkWritten(writeLink(this.linkFor(this.id)));
    this.linkedId = this.id;
  }

  /** The link for session `id`: this watcher, the remote-answer mark of its bearer or none (D8), and the keeper's mark. */
  linkFor(id) {
    return { dir: LINKS_DIR, key: CLAUDE_KEY, sessionId: id, origin: this.config.origin, watcherPid: process.pid, remote: this.auth.remote ?? null, keeper: KEEPER };
  }

  /** The remote-answer mark changed (the saved sign-in changed): write the link again at once. */
  refreshLink() {
    if (this.disabled || !this.id || !CLAUDE_KEY) return;
    if (KEEPER && heldByOther()) return;
    this.linkWritten(writeLink(this.linkFor(this.id)));
    this.linkedId = this.id;
  }

  /** Whether this watch still uses the derived `clientId`, so it may share a row with another process. */
  mayShare() {
    return Boolean(CLAUDE_KEY && !this.splitOff && this.derivedClientId && this.body.clientId === this.derivedClientId);
  }

  /**
   * The watch's few-second check (`watchWith`): put a lost link back at once
   * (a second watcher of this process that exited took it), not at the next
   * connect up to fourteen minutes later, and leave a row that a Claude Code
   * process with a LOWER key also holds. Two terminals that started in the
   * same instant both registered before either link was written; the lower
   * key keeps the row, the higher one moves. Never throws.
   */
  tick() {
    if (this.disabled || !this.id) return;
    this.ensureLink();
    if (this.mayShare() && linkedElsewhere(LINKS_DIR, CLAUDE_KEY, this.id, { lowerThan: CLAUDE_KEY })) {
      this.splitOff = true;
      this.body = { ...this.body, clientId: randomUUID() };
      this.confirmedAt = 0;
      void this.register();
    }
  }

  /**
   * A session says `waits: true` only while its hooks can find it. When the
   * link cannot be written (a folder that is not writable), the hooks post
   * nothing, no `idle` ever comes, and a question push that the server holds
   * for the idle would never go: register again at once with an explicit
   * `waits: false` (a re-registration keeps a `waits` it does not send), so
   * questions push at once. A later link that lands says `waits: true` again.
   */
  linkWritten(ok) {
    if (!CLAUDE_KEY || this.body.waits === ok) return;
    this.body = { ...this.body, waits: ok };
    this.confirmedAt = 0;
    // After the registration in flight (this runs inside it) has finished.
    setTimeout(() => {
      if (!this.disabled) void this.register();
    }, 0).unref?.();
  }

  /**
   * The per-machine helper's `open` registered this session under `id`: the
   * leader's open carries every member's registration, so a row that went
   * (the owner ended it, or the sweep took it) comes back under a NEW id
   * there, not in this watcher's own POST. Take it as `post` would: the link
   * and the `registered` line for a new id.
   */
  adoptId(id) {
    if (this.disabled || !id || id === this.id) return;
    this.id = id;
    this.confirmedAt = Date.now();
    this.relink();
    if (id !== this.announcedId && reprintsRegistered("new-id")) {
      this.announcedId = id;
      print(registeredLine({ ...this.body, id }));
    }
  }

  /** Print the `registered` line again for this session, when `reprintsRegistered(reason)` says so. */
  announceAgain(reason) {
    if (this.id && !this.disabled && reprintsRegistered(reason)) print(registeredLine({ ...this.body, id: this.id }));
  }

  /** The session id a connect should carry, registering again first unless that just happened. */
  async beforeConnect() {
    if (this.disabled) return null;
    if (Date.now() - this.confirmedAt >= FRESH_MS) await this.register();
    if (!this.disabled) this.ensureLink();
    return this.disabled ? null : this.id;
  }

  /**
   * The feed answered 400 to a connect carrying `id`. Most likely the row went
   * (the owner ended it, or it was swept), so forget the id and its
   * confirmation and the next connect registers again; if that registration
   * then fails, the connect goes without a session rather than carrying the
   * dead id back into the same 400. If the registration was fresh and the feed
   * still refused it, presence is not going to work here: stop using it, so
   * the lane asks without a session and a 400 that is really about something
   * else still reaches the person with the server's own sentence.
   */
  refused(id) {
    if (this.disabled || id !== this.id) return;
    if (Date.now() - this.confirmedAt < FRESH_MS) {
      this.disabled = true;
      this.id = null;
    } else {
      this.id = null;
      this.confirmedAt = 0;
    }
    this.relink();
  }

  /**
   * The watch is over (Claude Code closes, a new sign-in, every lane
   * stopped): stop using the session and remove this watcher's link. NO
   * `DELETE /api/sessions/<id>`: it would cascade the Agents page thread away
   * with the owner's unread words. The row goes quiet and expires a day after
   * its last sign of life. Never throws.
   */
  leave() {
    this.disabled = true;
    this.id = null;
    this.relink();
  }
}

/**
 * One connection, start to end. Answers how it ended:
 * `{ kind: "clean", healthy, retryHint }` for a stream that ended on its own,
 * `{ kind: "failed", healthy }` for anything transient, `{ kind: "busy" }` for a 429,
 * `{ kind: "stopped", status, body }` for a permanent refusal and
 * `{ kind: "unauthorized" }` for a 401.
 *
 * `onOpen` fires once the server has answered with a stream, which is what
 * counts as "back online".
 */
async function connect(config, auth, lane, state, onOpen, sessionId) {
  const controller = new AbortController();
  // A dead credential ends every open feed at once.
  const onDead = () => controller.abort();
  auth.signal.addEventListener("abort", onDead, { once: true });
  let idle = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
  };
  const started = Date.now();
  let openedAt = null;
  try {
    let res;
    for (let attempt = 0; ; attempt += 1) {
      const token = await auth.bearer();
      const headers = { accept: "text/event-stream", ...requestHeaders(token) };
      const cursor = resumeHeader(state.lastEventId);
      if (cursor !== null) headers["last-event-id"] = cursor;
      // `redirect: "error"`: a redirect is never followed with a bearer key on it.
      res = await fetch(feedUrl(config.origin, lane, sessionId), {
        headers,
        signal: controller.signal,
        redirect: "error",
      });
      if (res.status !== 401) break;
      await res.body?.cancel().catch(() => {});
      // An expired or rotated token is renewed and the feed asked ONCE more;
      // a key from the environment cannot be, and is a dead key at once.
      const recovered = await auth.recover(token);
      if (recovered === "dead") return { kind: "unauthorized" };
      if (recovered !== "ok" || attempt >= 1) return { kind: "failed" };
    }
    if (res.status === 429) return { kind: "busy" };
    if (PERMANENT.has(res.status)) {
      return { kind: "stopped", status: res.status, body: await res.text().catch(() => "") };
    }
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !res.body || !type.startsWith("text/event-stream")) {
      // A 5xx, or a captive portal answering 200 with a web page.
      await res.body?.cancel().catch(() => {});
      return { kind: "failed" };
    }
    openedAt = Date.now();
    onOpen();
    const parser = new SseParser(state.lastEventId);
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    let sawFrame = false;
    let retryHint = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      touch();
      for (const record of parser.push(decoder.decode(value, { stream: true }))) {
        if (record.type === "retry") {
          // The opening hint is the server's reconnect spread for a browser;
          // only one arriving after the first frame is a drain saying "wait".
          if (sawFrame) retryHint = Math.min(record.ms, MAX_RETRY_HINT_MS);
          continue;
        }
        sawFrame = true;
        const out = lineForFrame(lane, record, sessionId);
        if (!out) continue;
        if (out.kind === "catchup") print(out.line);
        else state.burst.ring(out.line);
      }
      // Kept after every chunk rather than at the end, so a connection that
      // dies mid-stream still resumes from the last cursor it heard.
      state.lastEventId = parser.lastEventId;
    }
    const healthy = sawFrame && Date.now() - started >= MIN_HEALTHY_LIFETIME_MS;
    return { kind: "clean", healthy, retryHint };
  } catch {
    // A network error, a refused redirect, or the idle watchdog. Transient by
    // definition, and deliberately unprinted: see `OutageMemo`. `healthy` says
    // the stream had been up long enough that this is a fresh blip rather than
    // more of an earlier outage, so the backoff starts over.
    const healthy = openedAt !== null && Date.now() - openedAt >= MIN_HEALTHY_LIFETIME_MS;
    return { kind: "failed", healthy };
  } finally {
    clearTimeout(idle);
    auth.signal.removeEventListener("abort", onDead);
  }
}

/** Whether this process already said `NO_SESSION_LINE`: once, ever. */
let noSessionSaid = false;

/** Exit once the key-refused line is written; see the 401 branch in `runLane`. */
function stopOnDeadKey() {
  // The keeper stays, silent, until Claude Code ends (its guard): a keeper
  // that left would be started again by the next hook, a refused request a
  // minute for nothing. The monitor says the key is dead.
  if (KEEPER) return new Promise(() => {});
  // Exit once the line is written: stdout is asynchronous on some pipes, and
  // an exit ahead of the write would stop in silence.
  process.stdout.write(`${KEY_REFUSED_LINE}\n`, () => process.exit(0));
  return new Promise(() => {});
}

/** Does a live process other than this one hold this Claude Code process's link? */
function heldByOther() {
  const held = CLAUDE_KEY ? linkHolder(LINKS_DIR, CLAUDE_KEY) : null;
  return Boolean(held && held.watcherPid !== process.pid && processAlive(held.watcherPid));
}

/**
 * THE KEEPER'S BEAT: register the session again every `keeperBeatMs` (the
 * same `clientId`, so the same row, its clock moved), until the credential's
 * watch stops. A row that went (the owner ended it, or the sweep took it) comes
 * back under a new id, and the link follows it (`Presence.post`).
 */
async function keepBeating(presence, auth) {
  const beat = keeperBeatMs(process.env);
  while (!auth.stopped) {
    await sleep(beat, auth.signal);
    if (auth.stopped) break;
    presence.confirmedAt = 0;
    await presence.register();
    presence.ensureLink();
  }
}

/**
 * The keeper's guard, every `KEEPER_TICK_MS`: leave when Claude Code is gone,
 * and when a live process other than this one holds the link (a watcher
 * started, and took it over). The row stays: it goes quiet and expires as a
 * watcher's does. Each `process.exit` here runs `keeperExit`, which removes
 * the link first when it still names this keeper (#1051i), and never touches
 * a link that a watcher took over.
 */
function keeperGuard() {
  if (!CLAUDE_KEY || !processAlive(Number(CLAUDE_KEY))) process.exit(0);
  if (heldByOther()) process.exit(0);
}

/**
 * THE KEEPER'S EXIT HANDLER (#1051i): remove this keeper's link, as the
 * monitor does when it leaves (`Presence.leave`), then give up its claim. A
 * link that names a dead keeper was litter until the two-day `sweepLinks`,
 * and a reused pid could make it read as live. Synchronous, as an `exit`
 * handler must be.
 *
 * ONLY A LINK THAT NAMES THIS PROCESS IS TOUCHED. Two exits find a watcher's
 * link: the guard's take-over exit, and a late keeper that leaves `main`
 * because a watcher holds the link. `removeLink` alone would put that link
 * back, but it first MOVES the file aside, so a hook that read in that moment
 * found no link, and on a folder that refuses hard links (exFAT, some SMB
 * mounts) the link stayed gone until the watcher's next tick (the security
 * review of release 26). So the keeper reads the link first and calls
 * `removeLink` only for its own; `removeLink` still decides atomically, for a
 * watcher that takes the link over between the read and the remove.
 */
function keeperExit() {
  if (linkHolder(LINKS_DIR, CLAUDE_KEY)?.watcherPid === process.pid) removeLink(LINKS_DIR, CLAUDE_KEY, process.pid);
  releaseKeeper(LINKS_DIR, CLAUDE_KEY, process.pid);
}

/**
 * One lane's reconnect loop. Resolves when the lane stops for good, or when
 * the watch on the credential from the file stopped (`auth.stopped`). `onlyLane` says no other
 * lane is running, which matters to the nameless message lane: alone, nothing
 * else would ever report a dead key or an outage for it.
 */
async function runLane(config, auth, lane, outage, presence, onlyLane) {
  const state = {
    lastEventId: "",
    burst: new BurstWindow(print, (n) => burstLineFor(lane, n), (fn, ms) => setTimeout(fn, ms).unref()),
  };
  const wait = (ms) => sleep(ms, auth.signal);
  // The back-online line, and beside it this session's id again (`reprintsRegistered`).
  const sayBack = (line) => {
    print(line);
    presence.announceAgain("back-online");
  };
  let attempt = 0;
  for (;;) {
    if (auth.stopped) return;
    const sessionId = await presence.beforeConnect();
    if (auth.stopped) return;
    if (lane.kind === "messages" && lane.to === null && !sessionId) {
      // A nameless message lane IS its session (the server rings it for what
      // hinted sends deliver there), so without one it has nothing to ask for
      // and the server would refuse it. What the registration said decides
      // what, if anything, is printed; then wait and try again.
      const outcome = presence.lastOutcome;
      if (outcome === "refused-401" && onlyLane && auth.kind === "env") return stopOnDeadKey();
      if (outcome === "unreachable") {
        // The one lane that would otherwise sit silent through an outage:
        // feed the same memo a failed connect does, so the offline line can print.
        const line = outage.failed(lane, Date.now());
        if (line) print(line);
        await wait(backoffMs(attempt));
        attempt += 1;
        continue;
      }
      outage.answered(lane);
      // A dead key with other lanes running: they say it, and exit.
      if (!noSessionSaid && outcome !== "refused-401") {
        noSessionSaid = true;
        print(NO_SESSION_LINE);
      }
      await wait(TOO_MANY_WATCHERS_WAIT_MS);
      continue;
    }
    if (lane.kind === "messages" && lane.to === null) {
      // Registered again after an outage on this lane: say so if it was said.
      const back = outage.recovered(lane);
      if (back) sayBack(back);
    }
    const ended = await connect(
      config,
      auth,
      lane,
      state,
      () => {
        const line = outage.recovered(lane);
        if (line) sayBack(line);
      },
      sessionId,
    );
    if (auth.stopped) return;
    if (ended.kind === "stopped" && ended.status === 400 && sessionId) {
      // Possibly the session the feed was asked to carry, not the watch
      // itself: never a reason to stop the lane. See `Presence.refused`.
      outage.answered(lane);
      presence.refused(sessionId);
      // Backed off like any other retry, so a refusal that repeats cannot spin
      // the loop against the server.
      await wait(backoffMs(attempt));
      attempt += 1;
      continue;
    }
    if (ended.kind === "unauthorized") {
      // A key from the environment: say so once and exit, as it always did. A
      // credential from the file is already marked dead, and `watchWith` says so.
      if (auth.kind === "env") return stopOnDeadKey();
      return;
    }
    if (ended.kind === "stopped") {
      // The server answered, so this lane is not offline, and it will never
      // fail or recover again: take it out of the outage memo, or its old
      // failure time would fake an offline line on the other lane's next blip
      // and hold "back online" back for good.
      const back = outage.recovered(lane);
      if (back) sayBack(back);
      print(laneStoppedLine(ended.status, ended.body));
      return;
    }
    if (ended.kind === "clean" && ended.healthy) {
      // The goodbye, or a drain: straight back, from the cursor it left.
      attempt = 0;
      if (ended.retryHint) await wait(ended.retryHint);
      continue;
    }
    if (ended.kind === "busy") {
      // Too many feeds open on the account. The server answered, so this is
      // not an outage: wait silently and never feed the offline line.
      outage.answered(lane);
      attempt = 0;
      await wait(TOO_MANY_WATCHERS_WAIT_MS);
      continue;
    }
    if (ended.healthy) attempt = 0;
    const line = outage.failed(lane, Date.now());
    if (line) print(line);
    await wait(backoffMs(attempt));
    attempt += 1;
  }
}

/* ------------------------------------------------------------------ */
/* The listen contract (0.5.0)                                          */
/* ------------------------------------------------------------------ */

/** How long `open` and a card read may take. */
const LISTEN_REQUEST_TIMEOUT_MS = 15_000;
/** The cursor is written at most this often while a stream runs, and at its end. */
const CURSOR_SAVE_MS = 2000;
/** A listen state file not touched for this long is swept: the server keeps a cursor 7 days. */
const LISTEN_STATE_STALE_MS = 7 * 24 * 60 * 60 * 1000;

/** The signal of `parent` and of a timeout, as one (Node 18 has no `AbortSignal.any`). */
function signalWithin(parent, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  timer.unref?.();
  const onAbort = () => controller.abort();
  if (parent.aborted) controller.abort();
  else parent.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      parent.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * THE LISTEN STATE FILE of one holder: its last cursor, so a restart of
 * Claude Code replays what it missed. `listen-<holder>.json` in the 0700
 * sessions folder, 0600, written by `writeJsonAtomic`. The cursor is the
 * server's opaque token; the ticket is NEVER written anywhere, it stays in
 * this process's memory.
 */
function listenStateFile(holder) {
  return path.join(LINKS_DIR, `listen-${holder}.json`);
}

function readListenCursor(holder) {
  try {
    return listenCursorOrNull(JSON.parse(fs.readFileSync(listenStateFile(holder), "utf8"))?.cursor);
  } catch {
    return null;
  }
}

function saveListenCursor(holder, cursor) {
  if (!listenCursorOrNull(cursor)) return;
  try {
    writeJsonAtomic(listenStateFile(holder), { cursor });
  } catch {
    // A folder that is not writable: the cursor lives in memory only, and a
    // restart starts from the open's own cursor (the level counts tell).
  }
}

/** Listen state files of holders that have not listened for a week: gone, as the server's cursor is. */
function sweepListenState(dir, now = Date.now()) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!/^listen-[A-Za-z0-9_-]{8,64}\.json$/.test(name)) continue;
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > LISTEN_STATE_STALE_MS) fs.rmSync(file, { force: true });
    } catch {
      // Raced with its owner.
    }
  }
}

/**
 * ONE WATCHER'S LINES on the listen contract: what its own session hears,
 * printed in the server's words. A direct watch feeds it from its own
 * stream; a member of the per-machine helper feeds it from the leader's
 * frames, and the leader feeds its own the same way. Every line goes through
 * ONE queue in event order, so the card read of an `item` never lets a later
 * line overtake it, and through the burst windows of the old lanes.
 *
 * `event` takes the row's POSITION (`RowFrames` in `helper.mjs`): a position
 * this watcher already handled prints nothing, so a replay after the leader
 * died never rings twice.
 */
class ListenSink {
  constructor(config, auth, outage, presence) {
    this.config = config;
    this.auth = auth;
    this.outage = outage;
    this.presence = presence;
    /** The outage memo's key for the listen lane. */
    this.lane = { kind: "listen" };
    this.tag = config.lanes.find((l) => l.kind === "items")?.tag ?? null;
    this.name = config.lanes.find((l) => l.kind === "messages")?.to ?? null;
    /** The session the stream carries for this watcher: an owner line names it. */
    this.sessionId = null;
    const schedule = (fn, ms) => setTimeout(fn, ms).unref();
    this.bursts = {
      item: new BurstWindow(print, (n) => burstLine(n, this.tag ?? "?"), schedule),
      message: new BurstWindow(print, (n) => messageBurstLine(n, this.name), schedule),
    };
    this.queue = Promise.resolve();
    this.seen = new Positions();
  }

  later(fn) {
    this.queue = this.queue.then(fn).catch(() => {});
  }

  /** One event of this watcher's own subscription. */
  event(ev, data, pos) {
    if (!data || typeof data !== "object") return;
    if (pos && !this.seen.add(`${ev}\n${pos}`)) return;
    if (ev === "item") {
      this.later(async () => {
        const line = await itemLine(this.config, this.auth, data, this.tag);
        if (line) this.bursts.item.ring(line);
      });
    } else if (ev === "items") {
      const n = Number(data.count);
      if (Number.isSafeInteger(n) && n > 0) this.later(() => print(itemsMovedLine(n, this.tag)));
    } else if (ev === "message") {
      this.later(() => this.bursts.message.ring(listenMessageLine(data, { sessionId: this.sessionId, name: this.name })));
    } else if (ev === "message.passed") {
      this.later(() => this.bursts.message.ring(allPassedLine(data)));
    } else if (ev === "resync") {
      this.later(() => {
        const line = listenCatchupLine({ resync: true, tag: this.tag, name: this.name });
        if (line) print(line);
      });
    }
    // `moved` and every name this watcher does not know: nothing (protocol 1).
  }

  /** Nothing to replay from: the level count is how this watcher hears what waits. */
  catchup(messages) {
    this.later(() => {
      const line = listenCatchupLine({ messages, name: this.name });
      if (line) print(line);
    });
  }

  /** The stream said hello: the back-online line after an announced outage, with this session's id again. */
  live() {
    const back = this.outage.recovered(this.lane);
    if (back) {
      print(back);
      this.presence.announceAgain("back-online");
    }
  }

  failed() {
    const line = this.outage.failed(this.lane, Date.now());
    if (line) print(line);
  }

  answered() {
    this.outage.answered(this.lane);
  }

  /** A refusal that asking again will not fix: the server's own sentence, and the watch is over. */
  stopped(status, body) {
    this.live();
    print(laneStoppedLine(status, body));
  }

  idle() {
    return this.queue;
  }
}

/**
 * THE DIRECT WATCH: this watcher's own stream for its own session, under its
 * own holder (the session's `clientId`). Today's behaviour, and the fall
 * back of the per-machine helper. The upstream loop (`runUpstream`) asks it
 * for the `open` body and hands it what the stream says.
 */
class DirectGroup {
  /**
   * `carry` is what a member of the per-machine helper hands on when it falls
   * back to its own stream (`runShared`): its lines (so a position it handled
   * still prints nothing) and the helper's last cursor, when a helper stream
   * carried its session. Its own cursor file may be days old, or missing.
   *
   * BACK TO THE HELPER (`Rejoin`): the watch ends with `rejoin` when the
   * helper takes this session over (`handOver`). After the leader said `in`
   * (`armHandover`) this stream is never opened or connected again: a
   * stream of its own would take the session back from the leader's.
   */
  constructor(config, auth, outage, presence, carry = null) {
    this.config = config;
    this.auth = auth;
    this.presence = presence;
    this.sink = carry?.sink ?? new ListenSink(config, auth, outage, presence);
    this.carriedCursor = carry?.cursor ?? null;
    this.shared = false;
    this.controller = new AbortController();
    this.signal = this.controller.signal;
    this.onAuthStop = () => this.controller.abort();
    if (auth.signal.aborted) this.controller.abort();
    else auth.signal.addEventListener("abort", this.onAuthStop, { once: true });
    /** `rejoin` once the helper took this watch over. */
    this.word = null;
    this.kick = null;
    /** When the stream that is connected now said hello; null between streams. */
    this.liveAt = null;
    /** The last stream ended because the server moved the session to another stream (`bye replaced`). */
    this.movedOut = false;
    /** The cursors this watch heard, in order, and the last one. */
    this.history = new CursorHistory();
    this.cursor = null;
    /** The handover timer, once the leader's stream carries this session. */
    this.armed = null;
    /** Set by `Rejoin` while a join waits for `in`: answers whether `in` came inside `ms`. */
    this.awaitIn = null;
  }

  heardCursor(cursor) {
    if (!cursor) return;
    this.cursor = cursor;
    this.history.note(cursor);
  }

  /**
   * The leader's stream carries this session now (`in`). Its own stream
   * closes when it ends (the server moved the session to the leader's stream
   * with `bye replaced`, so every row before the move came on it), and at the
   * latest after `HELPER_HANDOVER_MS`. With no stream connected it closes at
   * once, and a leader that did not open again from a cursor this watch heard
   * (`rewound`) cannot have replayed what came while none was: then this
   * session's own waiting count is printed, as a late member's is.
   */
  armHandover({ rewound, n }) {
    if (this.word !== null || this.armed !== null) return;
    if (this.liveAt === null) {
      if (!rewound && !this.movedOut && n > 0) this.sink.catchup(n);
      this.handOver();
      return;
    }
    this.armed = setTimeout(() => this.handOver(), HELPER_HANDOVER_MS);
    this.armed.unref?.();
  }

  /** The helper takes this watch over: the stream and every wait end now. */
  handOver() {
    if (this.word !== null) return;
    this.word = "rejoin";
    if (this.armed) clearTimeout(this.armed);
    this.kick?.abort();
    this.controller.abort();
  }

  close() {
    if (this.armed) clearTimeout(this.armed);
    this.auth.signal.removeEventListener("abort", this.onAuthStop);
  }

  /**
   * The session registers first, as before (`Presence.beforeConnect`: the
   * 409 fallback, the split from another terminal, the link and the
   * `registered` line stay where they are), and the open registers it again
   * in the same call with the same `clientId`, which the server answers as
   * the same row. The holder is that `clientId`: one per watch of this
   * Claude Code session and sign-in, kept across a restart, and a new one
   * when the watch had to take a row of its own.
   */
  async prepare() {
    const sessionId = await this.presence.beforeConnect();
    const holder = this.presence.body.clientId;
    return { holder, sessionId, sessions: sessionId ? 1 : 0, body: listenOpenBody(this.config, holder, this.presence.body, sessionId) };
  }

  /** The open's 400 was about the session: as the old feed's 400 (`Presence.refused`). */
  refused(sessionId) {
    this.presence.refused(sessionId);
  }

  startCursor(holder) {
    if (this.carriedCursor) {
      const cursor = this.carriedCursor;
      this.carriedCursor = null;
      this.heardCursor(cursor);
      return { cursor, fromFile: false };
    }
    const cursor = readListenCursor(holder);
    this.heardCursor(cursor);
    return { cursor, fromFile: true };
  }

  takeRewind() {
    return null;
  }

  adopt(opened, { hasCursor }) {
    this.sink.sessionId = opened.sessionId ?? null;
    if (!hasCursor) this.sink.catchup(Number(opened.answer.pending?.messages) || 0);
  }

  async beforeOpen() {}

  streamSignal() {
    this.kick = new AbortController();
    if (this.word !== null) this.kick.abort();
    return this.kick.signal;
  }

  beforeConnect() {
    this.presence.ensureLink();
  }

  route(ev, data, pos) {
    this.sink.event(ev, data, pos);
  }

  async flush() {}

  cursorChanged(cursor) {
    this.heardCursor(cursor);
  }

  /** One stream ended. After `in`, that is the handover: it is never connected again. */
  ended(how) {
    this.liveAt = null;
    this.movedOut = how.kind === "bye" && how.reason === "replaced";
    if (this.armed !== null) this.handOver();
  }

  live() {
    this.liveAt = Date.now();
    this.sink.live();
  }

  failed() {
    this.sink.failed();
  }

  answered() {
    this.sink.answered();
  }

  stopped(status, body) {
    this.sink.stopped(status, body);
  }

  idle() {
    return this.sink.idle();
  }

  done() {
    return this.auth.stopped || this.word !== null;
  }

  outcome() {
    return this.auth.stopped ? undefined : this.word;
  }

  async release() {}

  /**
   * `replaced` while a join waits for `in` is the leader's stream taking
   * this session: the leader says `in` before its stream connects, but both
   * can reach this process in one turn of its loop. So it waits for `in`
   * (`HANDSHAKE_TIMEOUT_MS`), and only a `replaced` with no `in` after it is
   * another watcher that took this session (the watch ends with no line).
   */
  async finish(why) {
    if (why === "replaced" && this.awaitIn && (await this.awaitIn(HANDSHAKE_TIMEOUT_MS)) && this.word !== null) return this.word;
    return why === "stopped" ? undefined : why;
  }
}

/** The `code` of a refusal's JSON body, or null. */
function refusalCode(text) {
  try {
    const code = JSON.parse(text)?.code;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

/**
 * ONE `open` (`POST /api/agent/listen`) of the body that `group` prepares.
 *
 * Answers `{ kind: "ok", answer, holder, sessionId }`, `absent` (404: the
 * server does not serve the contract), `unauthorized` (a dead credential),
 * `wait` with `ms` (429, 503: rule 7; a 400 about the session: the
 * registration's backoff), `plan` (402: rule 9), `stopped` with the status
 * and the body (400, 403, 426: asking again will not fix it), `direct` (the
 * helper's open of several sessions met an answer that each session must
 * meet on its own stream: a 402, a session cap, a 400 about one of the
 * sessions) or `failed`.
 */
async function openUpstream(config, auth, group, attempt = 0) {
  const prepared = await group.prepare();
  if (auth.stopped || !prepared) return { kind: "failed" };
  const { holder, sessionId, body } = prepared;
  const several = group.shared && prepared.sessions > 1;
  let res;
  for (let tries = 0; ; tries += 1) {
    const token = await auth.bearer();
    const bound = signalWithin(auth.signal, LISTEN_REQUEST_TIMEOUT_MS);
    try {
      res = await fetch(new URL(LISTEN_OPEN_PATH, config.origin), {
        method: "POST",
        headers: { ...requestHeaders(token), "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: bound.signal,
      });
    } catch {
      return { kind: "failed" };
    } finally {
      bound.done();
    }
    if (res.status !== 401) break;
    await res.body?.cancel().catch(() => {});
    // Rule 8: refresh an OAuth token once, else stop and tell the person.
    const recovered = await auth.recover(token);
    if (recovered === "dead") return { kind: "unauthorized" };
    if (recovered !== "ok" || tries >= 1) return { kind: "failed" };
  }
  const text = await res.text().catch(() => "");
  if (res.status === 404) return { kind: "absent" };
  // The plan refuses the helper's stream: each session asks on its own
  // stream, as it would with no helper, prints its own line, and the seat
  // count decides which connect.
  if (group.shared && (res.status === 402 || (several && res.status === 429 && refusalCode(text) === "session_cap"))) return { kind: "direct" };
  if (res.status === 429 || res.status === 503) return { kind: "wait", ms: retryAfterMs(res.headers.get("retry-after"), 15) };
  if (res.status === 402) return { kind: "plan", status: 402, body: text };
  if (res.status === 400 && listenBadRequestKind(text) === "session") {
    // The session, not the watch: as the old feed's 400 (`Presence.refused`).
    // A sentence that says the watch itself is malformed stops below instead:
    // a new registration cannot fix it, and asking again would loop. The
    // helper cannot tell WHICH session: each member meets it on its own.
    if (group.shared) return { kind: "direct" };
    if (sessionId) {
      group.refused(sessionId);
      return { kind: "wait", ms: backoffMs(attempt) };
    }
  }
  if (res.status === 400 || res.status === 403 || res.status === 426) return { kind: "stopped", status: res.status, body: text };
  if (!res.ok) return { kind: "failed" };
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    return { kind: "failed" };
  }
  if (
    !answer ||
    answer.protocol !== LISTEN_PROTOCOL ||
    typeof answer.ticket !== "string" ||
    !listenUrlAllowed(answer.url, config.origin) ||
    !Number.isFinite(Date.parse(answer.ticketExpiresAt))
  ) {
    return { kind: "failed" };
  }
  return { kind: "ok", answer, holder, sessionId };
}

/**
 * The probe of the old feeds (`runLegacy`): one direct `open` for this
 * watcher, handed to the listen watch when it answers.
 */
function openListen(config, auth, presence, outage) {
  return openUpstream(config, auth, new DirectGroup(config, auth, outage, presence));
}

/**
 * The wake line of one `item` event: the card read with this watcher's own
 * credential and the server's doorbell built from it (`doorbellFromItem`).
 * A 404 prints nothing; no answer prints the id and the tag
 * (`itemUnreadLine`). The read is an ordinary item read: it counts toward the
 * account's requests a day.
 */
async function itemLine(config, auth, data, tag) {
  const id = uuidOrNull(data?.itemId);
  if (!id) return null;
  for (let tries = 0; tries < 2; tries += 1) {
    const token = await auth.bearer();
    const bound = signalWithin(auth.signal, LISTEN_REQUEST_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(new URL(`/api/items/${id}`, config.origin), { headers: requestHeaders(token), redirect: "error", signal: bound.signal });
    } catch {
      return auth.stopped ? null : itemUnreadLine(data, tag);
    } finally {
      bound.done();
    }
    if (res.status === 401 && tries === 0) {
      await res.body?.cancel().catch(() => {});
      if ((await auth.recover(token)) === "ok") continue;
      return null;
    }
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return itemUnreadLine(data, tag);
    }
    let item;
    try {
      item = await res.json();
    } catch {
      return itemUnreadLine(data, tag);
    }
    const bell = doorbellFromItem(item?.item ?? item, tag);
    return bell ? listenDoorbellLine(bell) : null;
  }
  return null;
}

/**
 * ONE stream of the listen contract, start to end. Answers how it ended:
 * `bye` with its `reason` and `retryAfterMs`, `absent` (404: the server no
 * longer serves the contract), `ticket` (401: rule 8, one `open`), `wait`
 * with `ms` (429, 503), `kicked` (the helper's members changed: open again),
 * `ended` (the server closed with no `bye`) or `failed` (a network error,
 * the idle watchdog). Each carries `lived`, the ms since the stream said
 * hello (0 when it never did).
 *
 * The frames of one row are put together (`RowFrames`) and handed to the
 * group with the row's position. After each chunk the group FLUSHES (the
 * helper's frames to its members have left this process) before the cursor
 * moves and is passed on, so a leader that dies after a member heard of a
 * cursor never leaves a member without a row at or before that cursor.
 */
async function connectUpstream(config, auth, ticket, state, group) {
  const controller = new AbortController();
  const onDead = () => controller.abort();
  auth.signal.addEventListener("abort", onDead, { once: true });
  const kick = group.streamSignal();
  kick?.addEventListener("abort", onDead, { once: true });
  const idleMs = Math.max(30, Number(ticket.answer.timing?.idleSeconds) || IDLE_TIMEOUT_MS / 1000) * 1000;
  let idle = setTimeout(() => controller.abort(), idleMs);
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(), idleMs);
  };
  let helloAt = null;
  let bye = null;
  const rows = new RowFrames();
  const lived = () => (helloAt === null ? 0 : Date.now() - helloAt);
  const kicked = () => Boolean(kick?.aborted) && !auth.stopped;
  try {
    group.beforeConnect();
    const headers = {
      accept: "text/event-stream",
      authorization: `Bearer ${ticket.answer.ticket}`,
      "user-agent": `passerjack-claude-plugin/${VERSION}`,
    };
    if (state.cursor) headers["last-event-id"] = state.cursor;
    const res = await fetch(ticket.answer.url, { headers, signal: controller.signal, redirect: "error" });
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      return { kind: "absent", lived: 0 };
    }
    if (res.status === 401) {
      await res.body?.cancel().catch(() => {});
      return { kind: "ticket", lived: 0 };
    }
    if (res.status === 429 || res.status === 503) {
      await res.body?.cancel().catch(() => {});
      return { kind: "wait", ms: retryAfterMs(res.headers.get("retry-after"), 5), lived: 0 };
    }
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !res.body || !type.startsWith("text/event-stream")) {
      await res.body?.cancel().catch(() => {});
      return { kind: "failed", lived: 0 };
    }
    const parser = new SseParser(state.cursor ?? "");
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      touch();
      for (const record of parser.push(decoder.decode(value, { stream: true }))) {
        if (record.type !== "event") continue;
        let data;
        try {
          data = JSON.parse(record.data);
        } catch {
          continue;
        }
        if (!data || typeof data !== "object") continue;
        const ev = record.event;
        if (ev === "hello") {
          helloAt = Date.now();
          group.live();
        } else if (ev === "bye") {
          bye = { reason: typeof data.reason === "string" ? data.reason : "", retryAfterMs: Math.max(0, Math.min(Number(data.retryAfterMs) || 0, 60_000)) };
        } else {
          for (const one of rows.push({ event: ev, data, id: record.id })) group.route(one.event, one.data, one.pos);
        }
      }
      await group.flush();
      const cursor = listenCursorOrNull(parser.lastEventId);
      if (cursor && cursor !== state.cursor) state.setCursor(cursor);
    }
    await group.idle();
    if (kicked()) return { kind: "kicked", lived: lived() };
    if (bye) return { kind: "bye", ...bye, lived: lived() };
    return { kind: "ended", lived: lived() };
  } catch {
    await group.flush();
    return { kind: kicked() ? "kicked" : "failed", lived: lived() };
  } finally {
    clearTimeout(idle);
    auth.signal.removeEventListener("abort", onDead);
    kick?.removeEventListener("abort", onDead);
    rows.reset();
    state.flushCursor();
  }
}

/**
 * THE LISTEN WATCH, by the client contract's reconnect rules (#829i,
 * "Reconnect rules"): one stream for both lanes, of ONE group: a direct
 * watch (`DirectGroup`) or the per-machine helper's members (`HelperGroup`).
 * `first` is an open that a probe from the old feeds already made. Answers
 * `legacy` when the server does not serve the contract (a 404 from `open` or
 * the stream door), `replaced` when another stream took a direct watch's
 * holder (`bye replaced`: the watch ends with no line), the helper's own
 * words (`direct`, `reelect`, `replaced` for a leader whose own session
 * moved), and nothing when the watch is over otherwise (the credential
 * stopped, a refusal that asking again will not fix, which it printed).
 */
async function runUpstream(config, auth, group, first = null) {
  const state = {
    holder: null,
    cursor: null,
    saveTimer: null,
    setCursor(cursor) {
      state.cursor = cursor;
      group.cursorChanged(cursor);
      if (state.saveTimer) return;
      state.saveTimer = setTimeout(() => state.flushCursor(), CURSOR_SAVE_MS);
      state.saveTimer.unref?.();
    },
    flushCursor() {
      if (state.saveTimer) clearTimeout(state.saveTimer);
      state.saveTimer = null;
      if (state.holder && state.cursor) saveListenCursor(state.holder, state.cursor);
    },
  };
  const wait = (ms) => sleep(ms, group.signal);
  let ticket = first;
  let failures = 0;
  let planSaid = false;
  let openAttempt = 0;
  const adopt = (opened) => {
    if (opened.holder !== state.holder) {
      state.holder = opened.holder;
      state.cursor = group.startCursor(opened.holder).cursor;
    }
    // Nothing to replay from: the level count at this moment is how the client hears what waits.
    group.adopt(opened, { hasCursor: Boolean(state.cursor) });
    // A member that came back late to the helper: this stream starts at its
    // last cursor, and every other member drops the rows it already handled.
    const rewind = group.takeRewind();
    if (rewind) state.cursor = rewind;
  };
  if (ticket) adopt(ticket);
  for (;;) {
    if (group.done()) return group.outcome();
    if (!ticket || Date.parse(ticket.answer.ticketExpiresAt) - Date.now() < LISTEN_TICKET_MARGIN_MS) {
      await group.beforeOpen();
      if (group.done()) return group.outcome();
      const opened = await openUpstream(config, auth, group, openAttempt);
      if (group.done()) return group.outcome();
      if (opened.kind === "absent") {
        // The old feeds take over; this lane's failures are not theirs.
        group.answered();
        return group.finish("legacy");
      }
      if (opened.kind === "direct") return group.finish("direct");
      if (opened.kind === "unauthorized") {
        // Every member meets the dead credential on its own stream and prints its own line.
        await group.release("direct");
        return auth.kind === "env" ? stopOnDeadKey() : undefined;
      }
      if (opened.kind === "wait") {
        group.answered();
        openAttempt += 1;
        await wait(opened.ms);
        continue;
      }
      if (opened.kind === "plan") {
        group.answered();
        if (!planSaid) print(laneStoppedLine(opened.status, opened.body));
        planSaid = true;
        await wait(LISTEN_PLAN_WAIT_MS);
        continue;
      }
      if (opened.kind === "stopped") {
        group.stopped(opened.status, opened.body);
        return group.finish("stopped");
      }
      if (opened.kind === "failed") {
        group.failed();
        await wait(listenBackoffMs(failures));
        failures += 1;
        continue;
      }
      openAttempt = 0;
      planSaid = false;
      ticket = opened;
      adopt(opened);
    }
    const ended = await connectUpstream(config, auth, ticket, state, group);
    group.ended?.(ended);
    if (group.done()) return group.outcome();
    if (ended.lived >= LISTEN_HEALTHY_MS) failures = 0;
    if (ended.kind === "kicked") {
      // The helper's members changed: one `open` with the new set, from the same cursor.
      ticket = null;
      continue;
    }
    if (ended.kind === "absent") {
      group.answered();
      return group.finish("legacy");
    }
    if (ended.kind === "ticket") {
      ticket = null;
      continue;
    }
    if (ended.kind === "wait") {
      group.answered();
      await wait(ended.ms);
      continue;
    }
    if (ended.kind === "bye") {
      const action = byeAction(ended.reason);
      // Another stream holds this holder. A direct watch ends with no line; a
      // helper's holder is held only by a helper of this sign-in on this
      // computer, so two leaders met: this one steps down and elects again.
      if (action === "stop") return group.finish(group.shared ? "reelect" : "replaced");
      if (action === "retry") {
        await wait(ended.retryAfterMs);
        continue;
      }
      if (action === "reopen") {
        ticket = null;
        await wait(ended.retryAfterMs);
        continue;
      }
      if (action === "plan") {
        if (group.shared) return group.finish("direct");
        ticket = null;
        await wait(LISTEN_PLAN_WAIT_MS);
        continue;
      }
    }
    // Any other end, or a network error: rule 6.
    group.failed();
    await wait(listenBackoffMs(failures));
    failures += 1;
  }
}

/**
 * THE DIRECT LISTEN WATCH (0.5.0): this watcher's own stream. `first` is an
 * open that a probe already made; `carry` is what the per-machine helper
 * handed on when this watcher fell back from it (`DirectGroup`). When the
 * helper can run on this computer (`carry.seat`), the watch asks it again
 * (`Rejoin`), and answers `rejoin` when the helper took the watch over, with
 * what `runShared` goes on with in `carry.resume`.
 */
async function runListen(config, auth, outage, presenceOf, first = null, carry = null) {
  const group = new DirectGroup(config, auth, outage, presenceOf, carry);
  const rejoin = carry?.seat ? new Rejoin(config, auth, presenceOf, group, carry.seat) : null;
  let why;
  try {
    why = await runUpstream(config, auth, group, first);
  } finally {
    group.close();
    const resume = rejoin?.finish(why === "rejoin") ?? null;
    if (resume) carry.resume = resume;
  }
  return why;
}

/* ------------------------------------------------------------------ */
/* The per-machine helper (#829i milestone 6)                           */
/* ------------------------------------------------------------------ */

/** A watcher that elects this often in a minute stops trying and holds its own stream: two leaders flap. */
const HELPER_ELECTIONS_PER_MINUTE = 5;
/** How often a member tells the leader that its registration changed, and the leader reads its own. */
const HELPER_SYNC_MS = 1000;
/** How often a leader checks that the socket file is still the one it bound. */
const HELPER_OWNERSHIP_MS = 3000;

/** The ending words a leader sends a member, and the member's answer to each. */
const HELPER_ENDS = new Set(["legacy", "replaced", "direct", "reelect", "stopped"]);

/**
 * What a member sends with `join` and `update`: its `open` entry, its
 * session, whether a helper stream carried it yet, and the last cursor it
 * heard.
 */
function memberState(config, presence, self) {
  return { session: listenSessionEntry(config, presence.body), sessionId: presence.id, included: self.included, cursor: self.cursor };
}

/** A session entry a member sent: a registration body with a uuid `clientId`, and small. */
function memberEntryOk(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  if (!uuidOrNull(entry.clientId)) return false;
  try {
    return JSON.stringify(entry).length <= 8192;
  } catch {
    return false;
  }
}

/**
 * THE HELPER'S MEMBERS, as the upstream loop sees them (the leader's side).
 * The leader's own watch is a member like the others (`local`), fed in this
 * process; every other member is a framed local connection.
 *
 * ONE `open` for all of them, under the helper's holder, with one session
 * entry for each (`listenOpenBodyMany`, at most `HELPER_MAX_MEMBERS`). The
 * answer's `sessions` maps each `sub` to its `clientId`, and so to its
 * member. A change of members (a join, a leave, a new registration) ends the
 * stream and opens again (`kicked`): break before make, from the same
 * cursor, so no row is lost, after `HELPER_SETTLE_MS` of quiet and inside
 * the open budget (`OpenBudget`).
 *
 * A member is told its own events (`ev`, with the row's position), every
 * cursor (`cur`, after the row's frames have left this process), `live`,
 * `failed`, `answered`, its own waiting count the first time a stream
 * carries it (`catchup`, with `in`), a new session id (`session`), that the
 * leader is alive (`beat`, every `HELPER_BEAT_MS`), and the end (`end` with
 * a word of `HELPER_ENDS`). No member holds the others: a send to a member
 * that does not read loses its race and closes that member (`Channel.send`),
 * so `flush` and `release` wait at most `HELPER_SEND_TIMEOUT_MS`.
 */
class HelperGroup {
  /**
   * `fromDirect`: this leader was a watcher in direct mode (`Rejoin`), so
   * its first stream starts from its OWN stream's last cursor, not from a
   * cursor that a leader before it passed on. A member that a stream of the
   * leader before carried is then late from the start (`addRemote`).
   */
  constructor({ config, auth, holder, self, fromDirect = false }) {
    this.config = config;
    this.auth = auth;
    this.holder = holder;
    this.self = self;
    this.fromDirect = fromDirect;
    this.shared = true;
    this.members = [];
    this.bySub = new Map();
    this.opening = [];
    this.writes = [];
    this.localOutcome = null;
    this.closed = false;
    this.controller = new AbortController();
    this.signal = this.controller.signal;
    this.onAuthStop = () => this.controller.abort();
    if (auth.signal.aborted) this.controller.abort();
    else auth.signal.addEventListener("abort", this.onAuthStop, { once: true });
    this.kickController = null;
    this.kickTimer = null;
    this.dirty = false;
    this.dirtySince = 0;
    this.budget = new OpenBudget();
    this.firstOpen = true;
    this.startedFromFile = false;
    /** True once this leader's first `open` was made: a member that comes back after it is LATE. */
    this.prepared = false;
    /** The cursor the next stream starts from for a late member, taken once. */
    this.rewind = null;
  }

  /** The leader's own watch. */
  addLocal(sink, presence) {
    const member = { local: true, sink, presence, ended: false };
    this.readLocal(member);
    this.members.push(member);
    return member;
  }

  /** Read the leader's own registration again; a new `clientId` or session is a change of members. */
  readLocal(member) {
    const state = memberState(this.config, member.presence, this.self);
    const moved = member.clientId !== undefined && (member.clientId !== state.session.clientId || member.sessionId !== state.sessionId);
    member.entry = state.session;
    member.clientId = state.session.clientId;
    member.sessionId = state.sessionId;
    member.sink.sessionId = state.sessionId;
    member.included ??= this.self.included;
    if (moved) this.change();
  }

  /** The leader's own watch ends (`replaced`) or steps down (`reelect`): the stream and every wait end now. */
  stepDown(why) {
    if (this.localOutcome !== null) return;
    this.localOutcome = why;
    this.controller.abort();
    this.kickController?.abort();
  }

  syncLocal() {
    for (const member of this.members) if (member.local && !member.ended) this.readLocal(member);
  }

  /**
   * A member that proved itself. The newer of two members for one session
   * keeps it and the older ends with no line, as a newer stream of one holder
   * does (two watchers in one Claude Code process after a plugin reload).
   * Null when the helper is full: that member holds its own stream.
   */
  addRemote(channel, join) {
    if (this.closed || !memberEntryOk(join.session)) return null;
    const live = this.members.filter((m) => !m.ended);
    const sessionId = uuidOrNull(join.sessionId);
    const same = live.filter((m) => m.clientId === join.session.clientId || (sessionId && m.sessionId === sessionId));
    if (live.length - same.length >= HELPER_MAX_MEMBERS) return null;
    for (const old of same) this.endMember(old, "replaced");
    // A member that a stream of the leader before carried. Before this
    // leader's first open, the first stream starts at the last cursor that
    // leader passed on, which is at or past every row it gave any member: it
    // is carried. After it, this stream is already past rows that were its
    // own: it starts again from that member's last cursor when this leader
    // heard it, else it is counted as new (its own waiting count). A leader
    // from direct mode starts from its own stream's cursor: every such
    // member is late.
    const cursor = listenCursorOrNull(join.cursor);
    const carried = join.included === true && !this.prepared && !this.fromDirect;
    const late = join.included === true && (this.prepared || this.fromDirect);
    // A watcher that held its own stream until now (`Rejoin`): no helper
    // stream carried it, and it keeps its own stream until `in`. The stream
    // that carries it starts again from the newest cursor that both heard,
    // when there is one, so no row before it is lost.
    const handover = join.handover === true && join.included !== true;
    const heard = handover && Array.isArray(join.heard) ? join.heard.slice(-HELPER_HANDOVER_HEARD).map((c) => listenCursorOrNull(c)).filter(Boolean) : [];
    const member = {
      local: false,
      channel,
      entry: join.session,
      clientId: join.session.clientId,
      sessionId,
      included: carried,
      handover,
      rewindTo: handover ? this.self.history.newestOf(heard) : late && this.self.history.indexOf(cursor) !== -1 ? cursor : null,
      rewound: false,
      ended: false,
    };
    this.members.push(member);
    this.change();
    void this.readRemote(member);
    return member;
  }

  /** A member's frames: a new registration, or the end of its connection. */
  async readRemote(member) {
    for (;;) {
      const frame = await member.channel.next();
      if (frame === null) break;
      if (frame === undefined || frame.t !== "update" || !memberEntryOk(frame.session)) continue;
      const sessionId = uuidOrNull(frame.sessionId);
      const moved = frame.session.clientId !== member.clientId || sessionId !== member.sessionId;
      member.entry = frame.session;
      member.clientId = frame.session.clientId;
      member.sessionId = sessionId;
      if (moved) this.change();
    }
    if (!member.ended) {
      member.ended = true;
      this.members = this.members.filter((m) => m !== member);
      this.change();
    }
  }

  /** The members changed: open again once they settle, inside the open budget. */
  change() {
    if (this.closed) return;
    const now = Date.now();
    if (!this.dirty) {
      this.dirty = true;
      this.dirtySince = now;
    }
    this.armKick(now);
  }

  armKick(now = Date.now()) {
    if (this.kickTimer) clearTimeout(this.kickTimer);
    const due = Math.min(now + HELPER_SETTLE_MS, this.dirtySince + HELPER_SETTLE_MAX_MS);
    const ms = Math.max(due - now, this.budget.waitMs(now));
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null;
      if (this.dirty) this.kickController?.abort();
    }, ms);
    this.kickTimer.unref?.();
  }

  /** End one member: a remote one is told why; the leader's own ends the leader's watch. */
  endMember(member, why) {
    if (member.ended) return;
    member.ended = true;
    this.members = this.members.filter((m) => m !== member);
    if (member.local) {
      this.stepDown(why);
      return;
    }
    void member.channel.send({ t: "end", why }).then(() => member.channel.close());
    this.change();
  }

  /** Tell one member something; the leader's own is told in this process. */
  tell(member, frame) {
    if (member.ended) return;
    if (!member.local) {
      const sent = member.channel.send(frame);
      // Only an event must have left this process before the cursor moves (`flush`).
      if (frame.t === "ev") this.writes.push(sent);
      return;
    }
    if (frame.t === "session") {
      member.presence.adoptId(frame.id);
      member.sink.sessionId = member.presence.id ?? frame.id;
    } else if (frame.t === "in") {
      this.self.included = true;
    } else if (frame.t === "catchup") {
      member.sink.catchup(frame.n);
    } else if (frame.t === "ev") {
      member.sink.event(frame.e, frame.d, frame.p);
    } else if (frame.t === "live") {
      member.sink.live();
    } else if (frame.t === "failed") {
      member.sink.failed();
    } else if (frame.t === "answered") {
      member.sink.answered();
    }
  }

  tellAll(frame) {
    for (const member of this.members) this.tell(member, frame);
  }

  /** Every remote member hears that the leader is alive: a member that hears nothing elects again (`follow`). */
  beat() {
    for (const member of this.members) if (!member.local && !member.ended) void member.channel.send({ t: "beat" });
  }

  async prepare() {
    this.syncLocal();
    const live = this.members.filter((m) => !m.ended).slice(0, HELPER_MAX_MEMBERS);
    if (live.length === 0) return null;
    this.opening = live;
    this.prepared = true;
    this.dirty = false;
    if (this.kickTimer) clearTimeout(this.kickTimer);
    this.kickTimer = null;
    this.budget.note();
    // The earliest cursor of a late member that this stream must start from.
    const late = live.filter((m) => !m.included && m.rewindTo);
    this.rewind = null;
    for (const member of late) {
      if (this.rewind === null || this.self.history.indexOf(member.rewindTo) < this.self.history.indexOf(this.rewind)) this.rewind = member.rewindTo;
      member.rewound = true;
    }
    return { holder: this.holder, sessionId: null, sessions: live.length, body: listenOpenBodyMany(this.holder, live.map((m) => m.entry)) };
  }

  refused() {}

  takeRewind() {
    const rewind = this.rewind;
    this.rewind = null;
    return rewind;
  }

  /**
   * Where the helper's stream starts: the last cursor this watcher heard as a
   * member (the leader it replaces broadcast it after the row's frames left,
   * so no member misses a row at or before it), else the helper's saved
   * cursor (a cold start: the replay a restart of one watcher gets too).
   */
  startCursor(holder) {
    if (this.self.cursor) return { cursor: this.self.cursor, fromFile: false };
    const cursor = readListenCursor(holder);
    this.startedFromFile = Boolean(cursor);
    return { cursor, fromFile: true };
  }

  /**
   * The open answered: map each `sub` to its member, give each the session id
   * the open registered, and to each member that no stream carried before,
   * `in` and its own waiting count (the server's `sessions[].pending`, else
   * the total when it carries one session). A cold start that resumes from
   * the saved cursor replays instead, as one watcher's restart does.
   */
  adopt(opened, { hasCursor }) {
    const coldReplay = this.firstOpen && this.startedFromFile && hasCursor;
    this.firstOpen = false;
    this.bySub = new Map();
    const answered = Array.isArray(opened.answer.sessions) ? opened.answer.sessions : [];
    const single = this.opening.length === 1;
    for (const member of this.opening) {
      if (member.ended) continue;
      const entry = answered.find((s) => s && typeof s === "object" && s.clientId === member.clientId && typeof s.sub === "string");
      if (!entry) continue;
      this.bySub.set(entry.sub, member);
      const id = uuidOrNull(entry.id);
      if (id && id !== member.sessionId) {
        member.sessionId = id;
        this.tell(member, { t: "session", id });
      }
      if (member.included) continue;
      member.included = true;
      const own = Number(entry.pending?.messages);
      const n = Number.isSafeInteger(own) && own >= 0 ? own : single ? Number(opened.answer.pending?.messages) || 0 : 0;
      if (member.handover) {
        // Its own stream told every row until now: no count. It closes that
        // stream on `in`, and prints `n` only when no stream of its own was
        // connected and this one did not start from a cursor it heard.
        this.tell(member, { t: "in", rewound: member.rewound, n });
        continue;
      }
      this.tell(member, { t: "in" });
      // A late member that this stream replays from its own cursor hears its rows, not a count.
      if (coldReplay || member.rewound) continue;
      if (n > 0) this.tell(member, { t: "catchup", n });
    }
  }

  async beforeOpen() {
    const ms = this.budget.waitMs();
    if (ms > 0) await sleep(ms, this.signal);
  }

  streamSignal() {
    this.kickController = new AbortController();
    if (this.dirty) this.armKick();
    return this.kickController.signal;
  }

  beforeConnect() {
    for (const member of this.members) if (member.local) member.presence.ensureLink();
  }

  /** One event: to the member of its `sub`; `resync` to every member the stream carries; `moved` ends that member. */
  route(ev, data, pos) {
    if (ev === "resync") {
      for (const member of new Set(this.bySub.values())) this.tell(member, { t: "ev", e: ev, d: data, p: pos });
      return;
    }
    const member = this.bySub.get(typeof data.sub === "string" ? data.sub : "");
    if (!member) return;
    if (ev === "moved") {
      // Another stream now holds this session (a newer watcher of it holds its
      // own): this member ends with no line, as a direct watch whose stream
      // another one replaced.
      this.bySub.delete(data.sub);
      this.endMember(member, "replaced");
      return;
    }
    this.tell(member, { t: "ev", e: ev, d: data, p: pos });
  }

  /** Every frame told so far has left this process. */
  async flush() {
    const writes = this.writes.splice(0);
    if (writes.length > 0) await Promise.all(writes);
  }

  cursorChanged(cursor) {
    this.self.cursor = cursor;
    this.self.history.note(cursor);
    for (const member of this.members) if (!member.local && !member.ended) void member.channel.send({ t: "cur", c: cursor });
  }

  live() {
    this.tellAll({ t: "live" });
  }

  failed() {
    this.tellAll({ t: "failed" });
  }

  answered() {
    this.tellAll({ t: "answered" });
  }

  stopped(status, body) {
    for (const member of this.members) {
      if (member.local) member.sink.stopped(status, body);
    }
    this.stoppedFrame = { status, body };
  }

  idle() {
    const local = this.members.find((m) => m.local);
    return local ? local.sink.idle() : Promise.resolve();
  }

  done() {
    return this.auth.stopped || this.localOutcome !== null;
  }

  outcome() {
    return this.auth.stopped ? undefined : this.localOutcome;
  }

  /** Every remote member is told `why` and closed. The leader's own watch decides on its own. */
  async release(why) {
    this.closed = true;
    if (this.kickTimer) clearTimeout(this.kickTimer);
    const remote = this.members.filter((m) => !m.local && !m.ended);
    for (const member of remote) member.ended = true;
    await Promise.all(
      remote.map((m) =>
        m.channel.send(why === "stopped" ? { t: "end", why, ...this.stoppedFrame } : { t: "end", why }).then(() => m.channel.close()),
      ),
    );
  }

  /** The upstream loop is over with `why`: every member is told, and the leader's own answer is returned. */
  async finish(why) {
    await this.release(why);
    if (why === "stopped") return undefined;
    return why;
  }

  /** The leader steps down or dies with its watch: every connection closes, and each member elects again. */
  close() {
    this.closed = true;
    if (this.kickTimer) clearTimeout(this.kickTimer);
    this.auth.signal.removeEventListener("abort", this.onAuthStop);
    for (const member of this.members) if (!member.local && !member.ended) member.channel.close();
    this.members = [];
  }
}

/** The inode of a file, or null. */
function inodeOf(file) {
  try {
    return fs.lstatSync(file).ino;
  } catch {
    return null;
  }
}

/**
 * THE LEADER. Its own watch is the first member; every watcher of this
 * sign-in that connects and proves itself joins. It waits `HELPER_SETTLE_MS`
 * before the first `open` (the members of a leader that died attach first),
 * then runs the upstream loop for the group. On the way out the server
 * closes and every connection with it: the members elect again.
 */
async function lead(server, address, ctx) {
  const { config, auth, presence, sink, self, secret, holder } = ctx;
  const group = new HelperGroup({ config, auth, holder, self, fromDirect: ctx.fromDirect === true });
  group.addLocal(sink, presence);
  // Every connection, and first each one that came after the bind.
  serveConnections(server, (socket) => {
    void (async () => {
      const admitted = await admitMember(socket, { secret, identity: auth.identity, version: VERSION });
      if (!admitted) return;
      // A leader that is stepping down closes the connection: the member elects again.
      if (group.closed) {
        admitted.channel.close();
        return;
      }
      const member = group.addRemote(admitted.channel, admitted.join);
      if (!member) {
        await admitted.channel.send({ t: "full" });
        admitted.channel.close();
        return;
      }
      // A leader from direct mode passes on no cursor before its first stream: its own stream's cursor is not one that its members heard.
      await admitted.channel.send({ t: "welcome", cursor: group.fromDirect && !group.prepared ? null : (self.cursor ?? null) });
    })().catch(() => socket.destroy());
  });
  const sync = setInterval(() => group.syncLocal(), HELPER_SYNC_MS);
  sync.unref?.();
  const beat = setInterval(() => group.beat(), HELPER_BEAT_MS);
  beat.unref?.();
  // A socket file that is not the one this leader bound (removed, or bound
  // again by another leader) means two leaders: this one steps down.
  const bound = address.kind === "unix" ? inodeOf(address.path) : null;
  const ownership =
    bound === null
      ? null
      : setInterval(() => {
          if (inodeOf(address.path) !== bound) group.stepDown("reelect");
        }, HELPER_OWNERSHIP_MS);
  ownership?.unref?.();
  try {
    await sleep(HELPER_SETTLE_MS, group.signal);
    return await runUpstream(config, auth, group, null);
  } finally {
    clearInterval(sync);
    clearInterval(beat);
    if (ownership) clearInterval(ownership);
    group.close();
    // Close only while the socket file is the one this leader bound: libuv
    // removes the path at the close (`uv__pipe_close`), and a file that
    // another leader bound since (an election that met this leader's full
    // listen backlog while it was stopped) would go with it. A server left
    // open takes no connection, because its file is gone; it holds nothing
    // open for the process to wait on.
    if (address.kind !== "unix" || (bound !== null && inodeOf(address.path) === bound)) server.close();
    else server.unref();
  }
}

/** What a leader tells a member that its own stream says itself while a join from direct mode waits for `in`. */
const HANDOVER_QUIET = new Set(["live", "failed", "answered", "catchup"]);

/**
 * A MEMBER. It hears the leader's frames for its own session and prints its
 * own lines (`ListenSink`), keeps the last cursor the leader passed on (a
 * takeover starts there), and tells the leader when its registration
 * changes. Answers `takeover` when the connection closes (the leader died
 * or stepped down: elect again) or when the leader says nothing for
 * `HELPER_SILENCE_MS` (it beats every `HELPER_BEAT_MS`; a leader that stopped
 * keeps the socket but never answers, so the next hello times out and this
 * watcher holds its own stream), the word of an `end`, or `stopped`.
 *
 * `ctx.handover` is a join from direct mode (`Rejoin`): until the leader says
 * `in`, the watcher's own stream speaks for its session, so the leader's
 * `live`, `failed`, `answered` and `catchup` say nothing and an `end` only
 * ends the join (`takeover`); `in` calls `handover.onIn`.
 */
async function follow(channel, welcome, ctx) {
  const { config, auth, presence, sink, self } = ctx;
  let handover = ctx.handover ?? null;
  const welcomeCursor = listenCursorOrNull(welcome?.cursor);
  if (welcomeCursor) {
    self.cursor = welcomeCursor;
    self.history.note(welcomeCursor);
  }
  sink.sessionId = presence.id;
  // Only the registration: the cursor moves with every row and is the leader's to give.
  const registration = () => {
    const { session, sessionId } = memberState(config, presence, self);
    return { session, sessionId };
  };
  let last = JSON.stringify(registration());
  const sync = setInterval(() => {
    const now = registration();
    const text = JSON.stringify(now);
    if (text === last) return;
    last = text;
    void channel.send({ t: "update", ...now });
  }, HELPER_SYNC_MS);
  sync.unref?.();
  const onDead = () => channel.close();
  auth.signal.addEventListener("abort", onDead, { once: true });
  try {
    for (;;) {
      const frame = await channel.next(HELPER_SILENCE_MS);
      if (frame === null) return auth.stopped ? "stopped" : "takeover";
      if (frame === undefined) {
        // The leader is silent: it stopped (SIGSTOP, Ctrl-Z, a debugger) or its process hangs.
        channel.close();
        return auth.stopped ? "stopped" : "takeover";
      }
      if (typeof frame.t !== "string" || frame.t === "beat") continue;
      if (handover && HANDOVER_QUIET.has(frame.t)) continue;
      if (handover && frame.t === "end") {
        channel.close();
        return auth.stopped ? "stopped" : "takeover";
      }
      if (frame.t === "ev") {
        if (typeof frame.e === "string" && frame.d && typeof frame.d === "object") sink.event(frame.e, frame.d, typeof frame.p === "string" ? frame.p : null);
      } else if (frame.t === "cur") {
        const cursor = listenCursorOrNull(frame.c);
        if (cursor) {
          self.cursor = cursor;
          self.history.note(cursor);
        }
      } else if (frame.t === "live") {
        sink.live();
      } else if (frame.t === "failed") {
        sink.failed();
      } else if (frame.t === "answered") {
        sink.answered();
      } else if (frame.t === "catchup") {
        const n = Number(frame.n);
        if (Number.isSafeInteger(n) && n > 0) sink.catchup(n);
      } else if (frame.t === "session") {
        const id = uuidOrNull(frame.id);
        if (id) {
          presence.adoptId(id);
          sink.sessionId = presence.id ?? id;
        }
      } else if (frame.t === "in") {
        self.included = true;
        if (handover) {
          const n = Number(frame.n);
          handover.onIn({ rewound: frame.rewound === true, n: Number.isSafeInteger(n) && n > 0 ? n : 0 });
          handover = null;
        }
      } else if (frame.t === "end") {
        channel.close();
        await sink.idle();
        const why = HELPER_ENDS.has(frame.why) ? frame.why : "direct";
        if (why === "stopped") {
          sink.stopped(Number(frame.status) || 0, typeof frame.body === "string" ? frame.body : "");
        }
        return why;
      }
    }
  } finally {
    clearInterval(sync);
    auth.signal.removeEventListener("abort", onDead);
  }
}

/**
 * The helper's place for this sign-in on this computer: the secret, the
 * address and the holder. Null when the helper cannot run here (it is off,
 * the socket path does not fit, no secret, no address): direct mode.
 */
function helperSeat(config, auth) {
  if (!helperEnabled(process.env) || !helperPathFits(LINKS_DIR)) return null;
  const secret = helperSecret(LINKS_DIR);
  if (!secret) return null;
  const address = helperAddress({ dir: LINKS_DIR, secret, origin: config.origin, identity: auth.identity });
  if (!address) return null;
  return { secret, address, holder: helperHolder({ secret, origin: config.origin, identity: auth.identity }) };
}

/** Let go of a socket this watcher bound and will not lead on: the connections that waited for it close too. */
function closeServer(server) {
  serveConnections(server, (socket) => socket.destroy());
  server.close();
}

/** Let go of a role that nobody takes up: a follower's connection, a leader's socket. */
function dropRole(role) {
  if (role?.kind === "follower") role.socket.destroy();
  else if (role?.kind === "leader") closeServer(role.server);
}

/**
 * THE PER-MACHINE HELPER (#829i milestone 6, `helper.mjs`). Elect: lead, or
 * join the leader of this sign-in on this computer, or hold its own stream.
 * Answers null for DIRECT MODE (the caller runs `runListen`: the helper is
 * off, this watch has no session, no secret or address, an election or a
 * handshake that did not work, a helper of another version, a full helper,
 * a leader that said `direct`), `legacy` (the server does not serve the
 * contract), `replaced` (another watcher took this session: the watch ends
 * with no line), or nothing when the watch is over (the credential stopped,
 * or a refusal that it printed). `carry.seat` is set whenever the helper can
 * run here, so a watch in direct mode asks it again (`Rejoin`).
 *
 * `resume` is what the direct watch hands on when the helper took it over
 * (`Rejoin`): the same lines, and its role: a join whose leader's stream
 * carries it already (`member`, with `following`), or the socket it bound
 * (`leader`, `fromDirect`).
 */
async function runShared(config, auth, outage, presence, carry = {}, resume = null) {
  const seat = resume?.seat ?? helperSeat(config, auth);
  if (!seat) return null;
  carry.seat = seat;
  let next = resume?.role ?? null;
  if (!next) {
    // The registration at the start may have failed for a moment: once more, as a direct open would.
    if (!presence.id) await presence.beforeConnect();
    if (!presence.id || auth.stopped) return null;
  }
  const { secret, address, holder } = seat;
  const sink = resume?.sink ?? new ListenSink(config, auth, outage, presence);
  /** What this watcher knows across leaders: whether a stream carried its session, and the cursors it heard. */
  const self = resume?.self ?? { included: false, cursor: null, history: new CursorHistory() };
  // Direct mode after a helper hands on this watcher's lines, and the
  // helper's last cursor when a helper stream carried its session; a session
  // no stream carried yet starts new (its own waiting count).
  const fallBack = () => {
    carry.sink = sink;
    carry.cursor = self.included ? self.cursor : null;
    return null;
  };
  const elections = [];
  // Every way to direct mode below goes through `fallBack`, which is safe for a watcher that was never a member.
  for (;;) {
    let role = next;
    next = null;
    if (auth.stopped) {
      dropRole(role);
      return undefined;
    }
    if (role === null) {
      if (!presence.id) return fallBack();
      const now = Date.now();
      elections.push(now);
      while (elections.length > 0 && now - elections[0] > 60_000) elections.shift();
      if (elections.length > HELPER_ELECTIONS_PER_MINUTE) return fallBack();
      role = await elect(address);
      if (role.kind === "direct") return fallBack();
      if (auth.stopped) {
        dropRole(role);
        return undefined;
      }
    }
    let why;
    if (role.kind === "member") {
      // A join from direct mode: the leader's stream carries this session already.
      why = await role.following;
    } else if (role.kind === "follower") {
      const joined = await joinHelper(role.socket, { secret, identity: auth.identity, version: VERSION, join: memberState(config, presence, self) });
      // The leader closed in the middle (it died, or stepped down): elect again.
      // Another version, a proof that does not match, a full helper: direct.
      if (!joined.ok && joined.why === "closed") continue;
      if (!joined.ok) return fallBack();
      why = await follow(joined.channel, joined.welcome, { config, auth, presence, sink, self });
    } else {
      why = await lead(role.server, address, { config, auth, presence, sink, self, secret, holder, fromDirect: role.fromDirect === true });
      if (why === "reelect") continue;
      if (why === "direct") return fallBack();
      return why;
    }
    if (why === "takeover" || why === "reelect") continue;
    if (why === "direct") return fallBack();
    if (why === "stopped") return undefined;
    return why;
  }
}

/**
 * BACK TO THE HELPER. Direct mode is not for good: a watcher in direct mode
 * on a computer where the helper can run (`helperSeat`) asks again every
 * `HELPER_REJOIN_MS`, plus up to `HELPER_REJOIN_JITTER_MS`, while it has a
 * session and its own stream is live. It asks with the election (`elect`)
 * and the handshake (`joinHelper`), so another sign-in, another version or
 * another protocol is refused as before, and the watcher stays in direct
 * mode until the next probe.
 *
 *   - A LEADER ANSWERS. The watcher joins as a member that no helper stream
 *     carries yet, with `handover` and the cursors its own stream heard
 *     (`heard`). It follows the leader from the welcome on, and its own
 *     stream stays until the leader's stream carries its session: the leader
 *     opens again with it, from the newest cursor that both heard when there
 *     is one, gives it no waiting count, and says `in` (`armHandover`). A
 *     join that ends before `in` changes nothing.
 *   - NO LEADER ANSWERS (the leader died, or a stopped leader was killed).
 *     The watcher binds the socket under the election lock, closes its own
 *     stream, and leads from that stream's last cursor (`fromDirect`): one
 *     process, so no row is lost. Connections that come meanwhile wait
 *     (`serveConnections`).
 *
 * `finish` answers what `runShared` goes on with when the helper took the
 * watch over, and lets go of a join or a socket otherwise.
 */
class Rejoin {
  constructor(config, auth, presence, group, seat) {
    this.config = config;
    this.auth = auth;
    this.presence = presence;
    this.group = group;
    this.seat = seat;
    this.timer = null;
    this.stopped = false;
    /** A join from the welcome on (`member`), or the socket this watcher bound (`leader`). */
    this.pending = null;
    this.schedule();
  }

  schedule() {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.probe().catch(() => this.schedule()), HELPER_REJOIN_MS + Math.floor(Math.random() * HELPER_REJOIN_JITTER_MS));
    this.timer.unref?.();
  }

  over() {
    return this.stopped || this.group.done();
  }

  async probe() {
    this.timer = null;
    if (this.over()) return;
    // From a live stream only: the handover needs one, and a watch that cannot connect has another trouble.
    if (!this.presence.id || this.group.liveAt === null) return this.schedule();
    const role = await elect(this.seat.address);
    if (this.over()) return dropRole(role);
    if (role.kind === "leader") {
      this.pending = { kind: "leader", server: role.server };
      this.group.handOver();
      return;
    }
    if (role.kind !== "follower") return this.schedule();
    const self = { included: false, cursor: null, history: new CursorHistory() };
    const join = { ...memberState(this.config, this.presence, self), handover: true, heard: this.group.history.heard() };
    const joined = await joinHelper(role.socket, { secret: this.seat.secret, identity: this.auth.identity, version: VERSION, join });
    if (!joined.ok) return this.schedule();
    if (this.over()) return joined.channel.close();
    let heardIn = false;
    const waiting = [];
    const onIn = (frame) => {
      heardIn = true;
      for (const wake of waiting.splice(0)) wake(true);
      this.group.armHandover(frame);
    };
    const { config, auth, presence, group } = this;
    const following = follow(joined.channel, joined.welcome, { config, auth, presence, sink: group.sink, self, handover: { onIn } });
    this.pending = { kind: "member", following, self, channel: joined.channel };
    group.awaitIn = (ms) =>
      heardIn
        ? Promise.resolve(true)
        : new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), ms);
            timer.unref?.();
            waiting.push((ok) => {
              clearTimeout(timer);
              resolve(ok);
            });
          });
    void following.then(() => {
      // After `in` the handover goes on whatever the join does next: its own
      // stream is closed or closing, and `runShared` takes the join's word.
      if (heardIn || this.pending?.following !== following) return;
      this.pending = null;
      group.awaitIn = null;
      for (const wake of waiting.splice(0)) wake(false);
      this.schedule();
    });
  }

  /** The direct watch is over. `taken`: the helper took it over. */
  finish(taken) {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const pending = this.pending;
    this.pending = null;
    const { group, seat } = this;
    if (taken && pending?.kind === "leader") {
      const self = { included: group.cursor !== null, cursor: group.cursor, history: group.history };
      return { seat, sink: group.sink, self, role: { kind: "leader", server: pending.server, fromDirect: true } };
    }
    if (taken && pending?.kind === "member") return { seat, sink: group.sink, self: pending.self, role: { kind: "member", following: pending.following } };
    if (pending?.kind === "leader") closeServer(pending.server);
    else if (pending?.kind === "member") pending.channel.close();
    return null;
  }
}

/**
 * The lanes' view of the credential while the old feeds run: everything is
 * the credential's own (one refresh in flight, one stop), but `signal` and
 * `stopped` also end when a probe found the listen contract served.
 */
function lanesView(auth, signal) {
  return new Proxy(auth, {
    get(target, prop) {
      if (prop === "signal") return signal;
      if (prop === "stopped") return target.stopped || signal.aborted;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * THE OLD FEEDS (`feed=items`, `feed=messages`), for a server that does not
 * serve the listen contract. Every `LISTEN_PROBE_MS` (about each re-arm of
 * the old feeds) it asks `open` again; when that answers, the lanes end and
 * the open is handed to the listen watch. Answers that open, or null when
 * every lane stopped.
 */
async function runLegacy(config, auth, outage, presenceOf) {
  const controller = new AbortController();
  const onStop = () => controller.abort();
  if (auth.signal.aborted) controller.abort();
  else auth.signal.addEventListener("abort", onStop, { once: true });
  const view = lanesView(auth, controller.signal);
  let found = null;
  let busy = false;
  const probe = setInterval(async () => {
    if (busy || found || controller.signal.aborted) return;
    busy = true;
    try {
      const opened = await openListen(config, auth, presenceOf, outage);
      if (opened.kind === "ok") {
        found = opened;
        controller.abort();
      }
    } catch {
      // Asked again at the next probe.
    } finally {
      busy = false;
    }
  }, LISTEN_PROBE_MS);
  probe.unref?.();
  try {
    const onlyLane = config.lanes.length === 1;
    await Promise.all(config.lanes.map((lane) => runLane(config, view, lane, outage, presenceOf, onlyLane)));
  } finally {
    clearInterval(probe);
    auth.signal.removeEventListener("abort", onStop);
    // The listen watch takes over; the old lanes' failures are not its own.
    for (const lane of config.lanes) outage.answered(lane);
  }
  return found;
}

/**
 * Wait until the credentials file holds a usable credential for `origin`,
 * other than the one already refused (`refused`). One `stat` every few
 * seconds; the file is read again only when the stat changes.
 */
async function waitForSignIn(file, origin, refused) {
  let seen = null;
  for (;;) {
    const stamp = statStamp(file);
    if (stamp !== seen) {
      seen = stamp;
      const cred = stamp === "missing" ? null : readCredentials(file);
      if (cred && cred.origin === origin && fingerprint(cred) !== refused) return cred;
    }
    await sleep(SIGN_IN_POLL_MS);
  }
}

/**
 * One watch on one credential: register, run every lane, leave the session
 * (never delete it). Answers the credential's `stopReason` (`refused`,
 * `signed-out` or `replaced`) when it stopped, and `stopped` when every lane
 * stopped for good. The presence `clientId` is the Claude Code session's and
 * this sign-in's (`sessionClientId`): the same after a restart or a resume on
 * the same sign-in, and a NEW one for a new sign-in, which may be another
 * account (the server refuses a `clientId` that another credential holds).
 */
async function watchWith(config, auth, facts, current, saved = null) {
  const clientId = sessionClientId(process.env, { origin: config.origin, identity: auth.identity });
  const presence = new Presence(config, auth, sessionBody(process.env, { ...facts, clientId }));
  current.presence = presence;
  current.auth = auth;
  if (auth instanceof FileAuth) auth.watchFile(config.origin);
  const savedTimer = auth instanceof EnvAuth && saved ? watchSavedSignIn(config, auth, presence, saved) : null;
  const linkTimer = setInterval(() => presence.tick(), SIGN_IN_POLL_MS);
  linkTimer.unref?.();
  try {
    await presence.register();
    if (KEEPER) {
      // No lanes and no lines: the beat, until the credential's watch stops.
      await keepBeating(presence, auth);
      presence.leave();
      return auth.stopReason ?? "stopped";
    }
    const outage = new OutageMemo();
    // THE LISTEN CONTRACT FIRST (0.5.0), the old feeds when the server does
    // not serve it (a 404), and back to the contract when a probe from the
    // old feeds finds it served (`runLegacy`). On the contract, the
    // per-machine helper first (`runShared`: one stream for every session of
    // this sign-in on this computer), and this watcher's own stream when the
    // helper cannot be used (direct mode). A probe's open is used only by a
    // direct watch; the helper opens with its own holder.
    // A direct watch that the helper took over (`Rejoin`) answers `rejoin`,
    // and the helper goes on with what it handed on.
    let handoff = null;
    let resume = null;
    for (;;) {
      const carry = {};
      let mode = await runShared(config, auth, outage, presence, carry, resume);
      resume = null;
      if (mode === null && !auth.stopped) mode = await runListen(config, auth, outage, presence, handoff, carry);
      handoff = null;
      if (mode === "rejoin") {
        resume = carry.resume ?? null;
        continue;
      }
      if (mode !== "legacy" || auth.stopped) break;
      handoff = await runLegacy(config, auth, outage, presence);
      if (!handoff || auth.stopped) break;
    }
    // Nothing is watching. The row goes quiet; it is never deleted.
    presence.leave();
  } finally {
    clearInterval(linkTimer);
    if (savedTimer) clearInterval(savedTimer);
    if (auth instanceof FileAuth) auth.unwatchFile();
  }
  return auth.stopReason ?? "stopped";
}

/**
 * D8: which account the environment's key and the saved sign-in belong to.
 * Answers `alone` (no saved sign-in for this origin, or one that the server
 * refused), `same` with the saved sign-in's `identity`, `different`,
 * `dead-key` (the server refused the key: today's line and exit) or
 * `unknown` (no answer yet: ask again later). Only `same` ever gives the
 * request hook the owner's answers. `holder.auth` keeps ONE `FileAuth` for
 * the saved sign-in, so a token that has run out is renewed under the
 * machine's lock (never a second spend of one refresh token), and a pair the
 * file could not take stays in memory for the next renewal.
 */
async function compareAccounts(config, file, holder) {
  const cred = readCredentials(file);
  if (!cred || cred.origin !== config.origin) {
    holder.auth = null;
    return { kind: "alone" };
  }
  const userAgent = `passerjack-claude-plugin/${VERSION}`;
  const key = await readAccount(config.origin, config.key, { userAgent });
  if (key.kind === "refused" && key.status === 401) return { kind: "dead-key" };
  // A key that may not read the account: the lanes say what the server says,
  // and the key gets no remote answers.
  if (key.kind === "refused") return { kind: "alone" };
  if (key.kind !== "ok") return { kind: "unknown" };
  if (!holder.auth || holder.auth.stopReason === "replaced" || holder.auth.stopReason === "signed-out" || !sameSignIn(holder.auth.cred, cred)) {
    holder.auth = new FileAuth(file, cred);
  }
  const auth = holder.auth;
  if (auth.stopped) return auth.stopReason === "refused" ? { kind: "alone" } : { kind: "unknown" };
  let token = await auth.bearer();
  let account = auth.stopped ? null : await readAccount(config.origin, token, { userAgent });
  if (account?.kind === "refused" && account.status === 401) {
    const renewed = await auth.recover(token);
    if (renewed === "transient") return { kind: "unknown" };
    token = auth.token();
    account = auth.stopped ? null : await readAccount(config.origin, token, { userAgent });
  }
  if (auth.stopped) return auth.stopReason === "refused" ? { kind: "alone" } : { kind: "unknown" };
  if (!account || account.kind === "transient") return { kind: "unknown" };
  // A saved key that the server refused is no sign-in.
  if (account.kind === "refused") return { kind: "alone" };
  return account.id === key.id ? { kind: "same", identity: auth.identity } : { kind: "different" };
}

/**
 * D8 while the key's watch runs: one `stat` of the credentials file every few
 * seconds. A rotated pair of the sign-in already compared changes nothing. A
 * new sign-in, or one that went, is compared again, with NO remote answers
 * until the answer is in: `same` writes the mark into the link, `alone` takes
 * it out, `different` stops the watch (the caller prints the one line), and
 * `unknown` asks again on the next tick.
 */
function watchSavedSignIn(config, auth, presence, saved) {
  let stamp = statStamp(saved.file);
  let due = false;
  let busy = false;
  const setRemote = (mark) => {
    if (auth.remote === mark) return;
    auth.remote = mark;
    presence.refreshLink();
  };
  const timer = setInterval(async () => {
    const now = statStamp(saved.file);
    if (now !== stamp) {
      stamp = now;
      const cred = now === "missing" ? null : readCredentials(saved.file);
      const usable = cred && cred.origin === config.origin ? cred : null;
      // A rotated pair (or a stat that changed for nothing) of the same sign-in.
      if ((usable ? signInIdentity(usable) : null) !== saved.identity || due) due = true;
    }
    if (!due || busy || auth.stopped) return;
    busy = true;
    try {
      setRemote(null);
      const verdict = await compareAccounts(config, saved.file, saved.holder);
      if (verdict.kind === "unknown" || auth.stopped) return;
      due = false;
      if (verdict.kind === "different") return auth.stop("different");
      saved.identity = verdict.kind === "same" ? verdict.identity : null;
      setRemote(verdict.kind === "same" ? remoteMark(auth.identity) : null);
    } catch {
      // Asked again on the next tick.
    } finally {
      busy = false;
    }
  }, SIGN_IN_POLL_MS);
  timer.unref?.();
  return timer;
}

/** Wait until the credentials file's `stat` is not `stamp` any more. */
async function fileChanged(file, stamp) {
  while (statStamp(file) === stamp) await sleep(SIGN_IN_POLL_MS);
}

/** Resolve after `promise` or after `ms`, whichever is first. Never rejects. */
function within(promise, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    Promise.resolve(promise)
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

async function main() {
  const config = readConfig(process.env);
  if (!config.ok) {
    print(config.line);
    return;
  }
  if (KEEPER) {
    // A keeper with no Claude Code to keep, a second keeper, or a session that
    // a live process already holds: nothing to do.
    if (!CLAUDE_KEY || !processAlive(Number(CLAUDE_KEY))) return;
    if (!(await claimKeeper(LINKS_DIR, CLAUDE_KEY, process.pid))) return;
    process.on("exit", keeperExit);
    if (heldByOther()) return;
    setInterval(keeperGuard, KEEPER_TICK_MS);
  }
  // Link files a crashed session left behind, days old: gone before this one writes its own.
  sweepLinks(LINKS_DIR);
  sweepListenState(LINKS_DIR);
  void sweepHelperSockets(LINKS_DIR);
  const facts = await gatherFacts();
  const current = { presence: null, auth: null };
  let ending = false;
  const stop = () => {
    // A second signal while the first is still ending the session: go now.
    if (ending) process.exit(0);
    ending = true;
    // A refresh in flight is let finish first (bounded): the server may have
    // rotated the pair already, and an exit before the save would leave the
    // file with a spent refresh token, which the next refresh, after the
    // server's 60-second grace, spends as a replay that revokes the
    // connection.
    within(current.auth?.inFlight, END_TIMEOUT_MS)
      .then(() => current.presence?.leave())
      .finally(() => process.exit(0));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);

  // The home folder alone decides the place: no environment variable moves it.
  const file = credentialsPath();

  if (config.key) {
    // The environment wins, but never over ANOTHER account (D8).
    const holder = { auth: null };
    let said = false;
    let attempt = 0;
    for (;;) {
      const stamp = statStamp(file);
      const verdict = await compareAccounts(config, file, holder);
      if (verdict.kind === "dead-key") return stopOnDeadKey();
      if (verdict.kind === "unknown") {
        // No answer yet: nothing is registered until the accounts are known.
        await sleep(backoffMs(attempt));
        attempt += 1;
        continue;
      }
      attempt = 0;
      if (verdict.kind === "different") {
        if (!said) print(ACCOUNTS_DIFFER_LINE);
        said = true;
        await fileChanged(file, stamp);
        continue;
      }
      said = false;
      const auth = new EnvAuth(config.key, verdict.kind === "same" ? remoteMark(signInIdentity({ kind: "env", key: config.key })) : null);
      const saved = { file, holder, identity: verdict.kind === "same" ? verdict.identity : null };
      const outcome = await watchWith(config, auth, facts, current, saved);
      current.presence = null;
      current.auth = null;
      // The saved sign-in changed to another account: the next pass says so.
      if (outcome === "different") continue;
      return;
    }
  }

  let cred = readCredentials(file);
  if (!cred || cred.origin !== config.origin) {
    // ONE line. After a stopped line below, nothing more is printed while it
    // waits: the person has already been told what to run.
    print(WAITING_FOR_SIGN_IN_LINE);
    cred = await waitForSignIn(file, config.origin, null);
  }
  for (;;) {
    const auth = new FileAuth(file, cred);
    const outcome = await watchWith(config, auth, facts, current);
    current.presence = null;
    current.auth = null;
    if (outcome === "replaced") {
      // A new sign-in is in the file: start on it, with no line.
      cred = readCredentials(file) ?? (await waitForSignIn(file, config.origin, null));
      if (cred.origin !== config.origin) cred = await waitForSignIn(file, config.origin, null);
      continue;
    }
    if (outcome === "signed-out") {
      // Done on purpose: say nothing, and wait for the next sign-in.
      cred = await waitForSignIn(file, config.origin, null);
      continue;
    }
    if (outcome !== "refused") return;
    print(auth.kind === "oauth" ? SIGN_IN_EXPIRED_LINE : SAVED_KEY_REFUSED_LINE);
    // The refused credential stays in the file until a new sign-in replaces
    // it, so the wait skips it rather than starting on it again.
    cred = await waitForSignIn(file, config.origin, fingerprint(auth.cred));
  }
}

main().catch((err) => {
  // Only a bug reaches here. Its class and nothing more: a message is free
  // text, and this line lands in the session's context.
  print(`[passerjack] watch stopped: unexpected ${err instanceof Error ? err.name : "error"}`);
});
