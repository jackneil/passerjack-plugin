/**
 * THE SIGN-IN OF THE COMPUTER and THE STATUS OF ITS SESSIONS, for the
 * `passerjack` tool (design sections 8 and 10).
 *
 * ONE SIGN-IN FOR EACH COMPUTER. The tool signs in through `bin/connect.mjs`
 * (the loopback browser sign-in with PKCE, the relay of the callback
 * address, a key from a file), with the client name `PasserJack on <host>`
 * (D8, D14), into the one credentials file that the plugin, the hooks and
 * the bridge read. connect.mjs's own lines are printed with `sign-in:` (or
 * `sign-out:`) in place of `[passerjack]`; they are closed words of that file
 * and never hold a token, a key or a code. No device flow: the server has no
 * RFC 8628 door (Q4, the lead's reading: none is added).
 *
 * SSH AND HEADLESS COMPUTERS (8.3). The relay: on a terminal of a remote
 * computer, the tool asks for the address of the page that did not load on
 * stdin, so it never goes into an argument or a shell history. A forwarded
 * port: `--port <n>` listens on that port and prints the `ssh -L` line. A
 * key from a file (`--key-file`, 64 KB at most) or from stdin
 * (`--key-stdin`); a key in an argument is refused by the shell.
 *
 * STATUS joins the server's sessions with this computer's own session files
 * BY SESSION ID, never by host name (host names repeat). A server session
 * with this host name and no local file is listed apart, as a labelled
 * fallback. Every field from the server is data that another agent typed,
 * cleaned and cut before it prints (`cleanField`).
 */

import fs from "node:fs";
import path from "node:path";
import { browserOpener, run as connect } from "../bin/connect.mjs";
import { bearerOf, credentialsPath, readCredentials, renewCredential, requestRefresh, needsRefresh } from "../bin/credentials.mjs";
import { processAlive } from "../bin/session-link.mjs";
import { USER_AGENT, fencedPath, openerFolderEnv } from "./passerjack.mjs";
import { cleanField } from "./words.mjs";

const REQUEST_TIMEOUT_MS = 15_000;

/** The connect.mjs seams that make its words the tool's words. */
function connectDeps(ctx, extra = {}) {
  return {
    env: ctx.env,
    platform: ctx.platform,
    hostname: ctx.hostname,
    fetch: ctx.fetch,
    credentialsFile: credentialsPath({ home: ctx.home, platform: ctx.platform }),
    product: "cli",
    again: `${ctx.program} sign-in`,
    app: "the passerjack tool",
    relayTo: "this tool",
    signOutCommand: `${ctx.program} sign-out`,
    pasteCommand: `${ctx.program} sign-in --key-stdin`,
    usage: ctx.usageOf("sign-in"),
    // The opener from its fixed system place; where that has none (a Linux with no /usr/bin/xdg-open), the
    // person's own program, never one in a folder of the project, with no such folder on its PATH (M64 SEC-01). On
    // Linux its environment is an allowlist, and an XDG folder variable stays only outside the project (CONFIRM-07).
    openBrowser:
      ctx.deps.openBrowser ??
      browserOpener(ctx.platform, ctx.env, {
        fallback: (name) => ctx.programPath(name),
        childPath: fencedPath({ env: ctx.env, platform: ctx.platform, cwd: ctx.cwd, home: ctx.home }),
        extraEnv: openerFolderEnv({ env: ctx.env, platform: ctx.platform, cwd: ctx.cwd, home: ctx.home }),
      }),
    timeoutMs: ctx.deps.signInTimeoutMs,
    ...extra,
  };
}

/** A connect.mjs line, in the tool's words. A usage line is the tool's own (`usage` above), so it gets no word in front. */
const relabel = (word) => (line) => String(line).replace(/^\[passerjack\] (usage: )?/, (_, usage) => usage ?? `${word}: `);

/**
 * Who the saved sign-in is, by one `GET /api/me` (renewed first when it is
 * due, under the machine's refresh lock). `{ code, line, cred }`.
 */
export async function signInCheck(ctx) {
  const file = credentialsPath({ home: ctx.home, platform: ctx.platform });
  let cred = readCredentials(file);
  if (!cred) return { code: 4, line: "sign-in: none. needs you: passerjack sign-in" };
  if (cred.origin !== ctx.origin) return { code: 4, line: `sign-in: for ${cred.origin}, not for ${ctx.origin}. needs you: passerjack sign-in` };
  const renew = async () => {
    const out = await renewCredential(file, { staleToken: bearerOf(cred), refresh: (c) => requestRefresh(c, ctx.fetch), retryMs: ctx.deps.refusedRetryMs });
    return out;
  };
  // A pair that the server rotated and the file could not take dies with this
  // process, and the file holds a spent refresh token: never "ok" (as `connect.mjs --status`).
  const unsaved = { code: 4, line: "sign-in: renewed, but the credentials file could not be written. needs you: make the file and its folder writable, then run passerjack sign-in" };
  if (needsRefresh(cred)) {
    const out = await renew();
    if (out.kind === "ok" && out.saved === false) return unsaved;
    if (out.kind === "ok") cred = out.cred;
    else if (out.kind === "refused" || out.kind === "gone") return { code: 4, line: "sign-in: refused. needs you: passerjack sign-in" };
  }
  let answer = await getJson(ctx, "/api/me", bearerOf(cred));
  if (answer.status === 401 && cred.kind === "oauth") {
    const out = await renew();
    if (out.kind === "ok" && out.saved === false) return unsaved;
    if (out.kind === "ok") {
      cred = out.cred;
      answer = await getJson(ctx, "/api/me", bearerOf(cred));
    }
  }
  if (answer.status === 200) {
    const who = cleanField(answer.body?.email ?? answer.body?.id ?? "", 120) || "this account";
    return { code: 0, line: `sign-in: ok, ${who} on ${ctx.origin}`, cred, date: answer.date };
  }
  if (answer.status === 401 || answer.status === 403) return { code: 4, line: "sign-in: refused. needs you: passerjack sign-in" };
  return { code: 5, line: "sign-in: not checked, the server did not answer", cred };
}

/** One read of `path` on the origin with `bearer`. `{ status, body, date }`; status 0 means no answer. */
export async function getJson(ctx, pathname, bearer) {
  try {
    const res = await ctx.fetch(new URL(pathname, ctx.origin), {
      headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), accept: "application/json", "user-agent": USER_AGENT },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body, date: res.headers.get("date") };
  } catch {
    return { status: 0, body: null, date: null };
  }
}

/** Read stdin to its end (a key, or one relayed address), at most 64 KB. */
function readStdin(ctx) {
  return new Promise((resolve) => {
    let text = "";
    ctx.stdin.setEncoding?.("utf8");
    ctx.stdin.on("data", (chunk) => {
      text += chunk;
      if (text.length > 65_536) text = text.slice(0, 65_536);
    });
    ctx.stdin.on("end", () => resolve(text));
    ctx.stdin.on("error", () => resolve(text));
  });
}

async function signIn(ctx, rest, flags) {
  // An empty --key-file names no file (a variable that is not set), and never means the clipboard.
  if (rest.length || (flags["key-file"] && (flags["key-stdin"] || !flags["key-file"][0].trim()))) {
    ctx.say(`usage: ${ctx.usageOf("sign-in")}`);
    return 2;
  }
  if (!ctx.origin) {
    ctx.say("origin: PASSERJACK_ORIGIN is refused. needs you: remove the variable");
    return 2;
  }
  const print = relabel("sign-in");
  const say = (line) => ctx.say(print(line));
  let code;
  if (flags.relay) {
    code = await connect(["--relay", flags.relay[0]], connectDeps(ctx, { print: say }));
    return code === 0 || code === 2 ? code : 4;
  }
  if (flags["key-file"]) {
    code = await connect(["--paste"], connectDeps(ctx, { print: say, keyFile: flags["key-file"][0] }));
  } else if (flags["key-stdin"]) {
    const keyStdin = await readStdin(ctx);
    code = await connect(["--paste"], connectDeps(ctx, { print: say, keyStdin }));
  } else {
    const port = flags.port ? Number(flags.port[0]) : 0;
    if (flags.port && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) {
      ctx.say(`usage: ${ctx.usageOf("sign-in")}`);
      return 2;
    }
    const afterOpen = async ({ port: open, remote }) => {
      if (flags.port) ctx.say(`needs you: on the computer with the browser, run: ssh -L ${open}:127.0.0.1:${open} ${cleanField(ctx.hostname, 80)}`);
      if (!remote || !ctx.isTTY) return;
      const { ask } = await import("./passerjack.mjs");
      const address = await ask(ctx, "Paste the address of the page that did not load:");
      if (address && address.trim()) await connect(["--relay", address.trim()], connectDeps(ctx, { print: say }));
    };
    code = await connect([], connectDeps(ctx, { print: say, port, afterOpen }));
  }
  if (code === 2) return 2;
  if (code !== 0) return 4;
  const check = await signInCheck(ctx);
  ctx.say(check.line);
  // THE SETUP ENDS WHERE THE AGENT SHOWS (#1200i item 9): the person came for the Agents page, and the last line was a
  // name and an address in a terminal.
  if (check.code === 0) ctx.say(`next: open ${ctx.origin}/agents. If your agent does not show there, send it a message or start a new session`);
  return check.code;
}

async function signOut(ctx, rest) {
  if (rest.length) {
    ctx.say("usage: passerjack sign-out");
    return 2;
  }
  if (!ctx.origin) {
    ctx.say("origin: PASSERJACK_ORIGIN is refused. needs you: remove the variable");
    return 2;
  }
  const print = relabel("sign-out");
  const code = await connect(["--sign-out"], connectDeps(ctx, { print: (line) => ctx.say(print(line)) }));
  if (code === 0) ctx.say("sign-out: done");
  return code === 0 ? 0 : 1;
}

/**
 * This computer's own session ids: the Claude Code session links
 * (`sessions/<pid>.json`, with the watcher's pid) and the bridge's state
 * files (`agent-bridge-state/*.json`). No credential is in either.
 */
export function localSessions(base) {
  const out = new Map();
  const read = (dir, kind) => {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
    } catch {
      return;
    }
    for (const name of names) {
      try {
        const value = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
        const id = typeof value?.sessionId === "string" ? value.sessionId.toLowerCase() : null;
        if (!id) continue;
        out.set(id, { kind, watcherPid: Number.isInteger(value.watcherPid) ? value.watcherPid : null });
      } catch {
        // Not a session file.
      }
    }
  };
  read(path.join(base, "sessions"), "claude-code");
  read(path.join(base, "agent-bridge-state"), "bridge");
  return out;
}

const age = (iso, now) => {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "now";
  if (ms < 60_000) return `${Math.round(ms / 1000)} s ago`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h ago`;
  return `${Math.round(ms / 86_400_000)} d ago`;
};

/**
 * The join (section 10): the server's sessions that a local file names are
 * "on this computer"; a server session with this host name and no local file
 * is "same host name, not found on this computer".
 */
export function joinSessions(sessions, local, hostname) {
  const mine = [];
  const sameHost = [];
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const id = typeof s?.id === "string" ? s.id.toLowerCase() : "";
    if (local.has(id)) mine.push({ session: s, local: local.get(id) });
    else if (typeof s?.host === "string" && s.host === hostname) sameHost.push(s);
  }
  return { mine, sameHost };
}

async function status(ctx, rest) {
  if (rest.length) {
    ctx.say("usage: passerjack status [--json]");
    return 2;
  }
  const check = await signInCheck(ctx);
  ctx.say(check.line);
  ctx.say(await storeLine(ctx));
  if (check.code !== 0) return check.code;
  const answer = await getJson(ctx, "/api/sessions", bearerOf(check.cred));
  if (answer.status !== 200 || !Array.isArray(answer.body?.sessions)) {
    ctx.say(`sessions: not read, ${answer.status ? `the server answered ${answer.status}` : "the server did not answer"}`);
    return answer.status ? 1 : 5;
  }
  const { mine, sameHost } = joinSessions(answer.body.sessions, localSessions(ctx.base), ctx.hostname);
  const now = ctx.now().getTime();
  const alive = ctx.deps.processAlive ?? processAlive;
  ctx.say(`sessions on this computer: ${mine.length}`);
  for (const { session, local } of mine) {
    const name = cleanField(session.name ?? "", 40) || "(no name)";
    const folder = cleanField(path.basename(String(session.cwd ?? "")), 40) || "(no folder)";
    const proc = local.watcherPid ? `watcher ${local.watcherPid}: ${alive(local.watcherPid) ? "running" : "not running"}` : "no local process";
    ctx.say(`  ${cleanField(session.harness ?? "", 20) || "?"} ${name} ${folder} ${session.connected ? "connected" : "not connected"} seen ${age(session.lastSeenAt, now)} ${proc}`);
  }
  ctx.say(`same host name, not found on this computer: ${sameHost.length}`);
  ctx.json.extra = { sessions: mine.map(({ session }) => ({ id: session.id, harness: cleanField(session.harness ?? "", 20), connected: Boolean(session.connected) })) };
  return 0;
}

/** Where the sign-in is kept (the credential store comes with C9). */
export async function storeLine() {
  return "sign-in store: file";
}

export const COMMANDS = { "sign-in": signIn, "sign-out": signOut, status };
