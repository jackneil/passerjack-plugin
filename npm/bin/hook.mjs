#!/usr/bin/env node
/**
 * The plugin's hook command:
 * `node hook.mjs stop|failure|interrupt|end|permission|idle|tool|prompt|start|pretool|batch|request|maker`,
 * run by Claude Code (`hooks/hooks.json`; `tool` for both PostToolUse and
 * PostToolUseFailure, `pretool` for PreToolUse of a question only, `batch` for
 * PostToolBatch, `failure` for StopFailure, `interrupt` for Interrupt and
 * `end` for SessionEnd) with the hook's JSON on stdin: every
 * event as an ASYNC hook, except `request` (PermissionRequest), the one
 * SYNCHRONOUS hook, which may print a decision. The decisions are
 * `hook-core.mjs`; this file gives them the real clock, the real transcript,
 * the hooks' state file, the process table and the network.
 *
 * THE END OF THE SESSION (0.8.2, #1045i): `end` (SessionEnd, synchronous,
 * prints nothing), at a reason at which Claude Code exits, takes this
 * process's row: the live link, else the row that a hook kept in the hooks'
 * state (`row`; Claude Code stops the monitor BEFORE it runs SessionEnd, and
 * the watcher removes its link on its way out). It starts
 * `node hook.mjs ender <session id> <origin> <watcher pid>` detached
 * (`spawnEnder`) and leaves at once. The ender (`runEnder`) waits until
 * Claude Code and the watcher are gone, looks for a live link of any process
 * that names the session (`sessionLinked`: a `claude --continue` registers
 * the same row), and only with none sends `POST /api/sessions/<id>/end` with
 * the watcher's credential: a MARK that the session ended, which deletes
 * nothing and which a resume's registration clears. Its arguments are ids
 * and an address, never a credential: the ender reads the credential as each
 * hook does. THE TURN END THAT THE EXIT TOOK (0.8.3, #1087i): `claude -p`
 * kills the async Stop hook at its teardown, before node starts, so `end`
 * reads the transcript's end and puts the words of a turn end that no hook
 * posted (`exitTurnEnd`) on the ender's stdin; the ender posts `turn_ended`
 * first, then waits and marks.
 *
 * THE INTERRUPT'S WAITER (0.8.2, the review of #1068i): Claude Code ignores
 * `async` on Interrupt and shows a running Interrupt hook on the next turn's
 * spinner. So `interrupt` posts `turn_ended` and starts `node hook.mjs
 * waiter` detached (`spawnWaiter`), with its job on the waiter's stdin (the
 * start time, the turn, the transcript's path; never a command line), and
 * leaves. The waiter (`runIdleWaiter`) posts `idle` after the quiet minute.
 *
 * WHERE IT POSTS: `POST /api/sessions/<id>/state` on the origin the watcher
 * registered with, for the session the watcher holds (`session-link.mjs`).
 * The text it sends (the turn's last message, unless
 * `PASSERJACK_SHARE_LAST_MESSAGE=0`) goes to the owner's own PasserJack
 * account and is shown on the Agents page. It never pushes a phone. The
 * request hook also sends the tool's input (the one place it goes, design
 * `docs/plans/2026-11-26-remote-permission/design.html`, D1; for a question,
 * not with `PASSERJACK_SHARE_QUESTIONS=0`), long-polls
 * `GET /api/sessions/<id>/permissions/<requestKey>?wait=25`, and posts
 * `POST /api/sessions/<id>/permissions/<requestKey>` with `close` or `push`.
 * Every request reads the bearer again: the watcher's renewal ends the old
 * access token at once.
 *
 * THE CREDENTIAL is the watcher's: `PASSERJACK_API_KEY` when it is set, else
 * the file `/passerjack:connect` writes. A hook NEVER refreshes a sign-in: it
 * is a short process, and a refresh whose new pair it could not save would
 * spend the refresh token for nothing (the next refresh would read as a
 * replay and end the connection). It uses the access token the watcher keeps
 * fresh, and a token that has run out means this one post is skipped.
 *
 * THE PRESENCE KEEPER (0.7.0, #973i): with no live link, `start`, `prompt`
 * and `stop` may start `watch.mjs --keep`, detached (`spawnKeeper`), which
 * registers the session and keeps it on the Agents page when no monitor runs.
 * THE PROGRESS NOTES (0.7.0, #974i): `batch` and `stop` send the turn's words
 * between its tool calls, read from the transcript (`readTranscriptLines`).
 *
 * THE MAKER HOOK (0.8.0, #1039i): `maker` is PreToolUse of PasserJack's
 * `create_item`, `publish_page` and `put_part`, the second SYNCHRONOUS hook.
 * It adds this session's id as `sessionId` (`runMaker`), so a press on a card
 * that this session made comes back to this session alone.
 *
 * SILENT AND EXIT 0, ALWAYS: nothing is printed, whatever happens, except
 * the request hook's one decision or the maker hook's one answer, each written as ONE JSON line, and the process
 * exits only in that write's callback (an exit before a pipe write finished
 * could drop it). With `PASSERJACK_HOOK_DEBUG=1` a closed-word trace
 * (`trace.mjs`) says which step gave up: `no-link`, `no-token`, `no-remote`,
 * `post-<status>`, `request <status>`, `poll <status>`, `link-gone`,
 * `close-<by> <status>`, `push <status>`, `decided-allow`, `decided-deny`,
 * `<event>-threw <class>` (a throw inside the event), `hook-threw <class>`
 * (a throw outside it); the request hook's full list is in
 * `.claude/rules/claude-code-plugin.md`. Never a key, an input, a command
 * line, a note or a rule.
 */

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { authIdentity, hookBearer, loadAuth, remoteMark } from "./credentials.mjs";
import {
  exitTurnEnd,
  turnEndLanded,
  POLL_MARGIN_MS,
  POLL_TIMEOUT_MS,
  POLL_WAIT_S,
  POST_TIMEOUT_MS,
  runEnder,
  runHook,
  runIdleWaiter,
  runProgress,
  sessionEndsRow,
  SIGN_TICK_MS,
  TRANSCRIPT_TAIL_BYTES,
} from "./hook-core.mjs";
import { childCommandsOf, childrenOf } from "./programs.mjs";
import {
  addAnswersOff,
  claudeKey,
  linksDir,
  liveKeeper,
  processAlive,
  readAnswersOff,
  readClaudeSession,
  readHookState,
  readLink,
  readTranscriptLines,
  sessionLinked,
  updateHookState,
} from "./session-link.mjs";
import { fileInRoot, makerSessionDecision, notClaudeCode } from "./hook-core.mjs";
import { trace as traceTo, TRACE_SWITCHES } from "./trace.mjs";
import { originAllowed, readConfig } from "./watch-core.mjs";

const VERSION = "0.8.10";

/** The presence keeper is the watcher's own file, run with `--keep` (0.7.0, #973i). */
const WATCHER = path.join(path.dirname(fileURLToPath(import.meta.url)), "watch.mjs");
/** The ender (0.8.2, #1045i) is this file, run with `ender`. */
const HOOK_FILE = fileURLToPath(import.meta.url);
/** Whether this hook file lies inside the plugin root that a harness names (`notClaudeCode`). */
const hookInRoot = (root) => fileInRoot(HOOK_FILE, root, fs.realpathSync);

/**
 * Start the presence keeper, detached: no shell (node by its absolute path,
 * so the Windows shell that a monitor fails in plays no part), no window, no
 * stdio, and the session's environment and folder (the keeper reads the
 * folder's name and its git facts, as the watcher does). Answers its pid, or
 * null when it could not start. It outlives this hook, and leaves when Claude
 * Code ends.
 */
function spawnKeeper() {
  try {
    const child = spawn(process.execPath, [WATCHER, "--keep"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: process.env,
      cwd: process.cwd(),
    });
    child.on("error", () => {});
    child.unref();
    return child.pid ?? null;
  } catch {
    return null;
  }
}

/**
 * The longest that the SessionEnd hook waits for the ender's job to reach its
 * stdin: the budget of a plugin's SessionEnd hooks is 1.5 s, and the job is
 * one short line.
 */
const ENDER_WRITE_MS = 500;
/** The longest that the ender waits for its job on stdin before it goes on with none. */
const ENDER_READ_MS = 2000;

/**
 * Start the ender (0.8.2, #1045i), detached in the same way as the keeper: it
 * outlives this hook and Claude Code, and waits for both Claude Code and the
 * watcher to leave (`runEnder`). Its arguments are the link's session id,
 * origin and watcher pid, read now: the watcher removes the link on its way
 * out. Its JOB goes on its stdin (0.8.3, #1087i): `{ v: 1, turnEnded, turnAt,
 * turnFailed }`, the words of a turn end that the exit took, the time of its
 * transcript line and whether it was an API error (`exitTurnEnd`), never a
 * command line. Resolves to its pid, or null.
 */
async function spawnEnder(link, job) {
  let child;
  try {
    child = spawn(process.execPath, [HOOK_FILE, "ender", link.sessionId, link.origin, String(link.watcherPid)], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
      env: process.env,
      cwd: process.cwd(),
    });
  } catch {
    return null;
  }
  child.on("error", () => {});
  if (!child.pid) return null;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, ENDER_WRITE_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    child.stdin.on("error", done);
    child.stdin.end(`${JSON.stringify({ v: 1, ...job })}\n`, done);
  });
  child.unref();
  return child.pid;
}

/**
 * THE SESSIONEND HOOK (0.8.2, #1045i): at a reason at which Claude Code exits,
 * start the ender for the row of this Claude Code process: the live link (the
 * keeper's), else the row that a hook kept in the hooks' state (the review of
 * #1045i: Claude Code stops the monitor BEFORE it runs SessionEnd, and the
 * watcher removes its link on its way out). Nothing for `/clear` or
 * `/resume`, with no row, or with no Claude Code process id. Prints nothing.
 * THE TURN END THAT THE EXIT TOOK (0.8.3, #1087i): a headless run kills the
 * async Stop hook before it starts, so this hook reads the transcript's end
 * and gives the ender the words of a turn end that no hook posted
 * (`exitTurnEnd`); the ender posts them first.
 */
async function runEnd(input, dir, key) {
  if (!sessionEndsRow(input)) {
    trace("end-skipped");
    return null;
  }
  if (!key) {
    trace("no-claude-pid");
    return null;
  }
  const live = readLink(dir, key, processAlive);
  const state = readHookState(dir, key);
  const row = live ?? state?.row ?? null;
  if (!row) {
    trace("no-row");
    return null;
  }
  const transcript = typeof input.transcript_path === "string" ? input.transcript_path : null;
  const lost = transcript ? exitTurnEnd(state, tail(transcript), process.env) : null;
  const pid = await spawnEnder(row, lost ? { turnEnded: lost.words, turnAt: lost.at, turnFailed: lost.failed } : { turnEnded: null, turnAt: null, turnFailed: false });
  trace("ender", pid ? "started" : "not-started", live ? "link" : "row", ...(lost ? ["turn-end"] : []));
  return null;
}

/**
 * THE ENDER'S PROCESS (`node hook.mjs ender <session id> <origin> <watcher
 * pid>`): `runEnder` with the real clock, the process table, the links folder
 * (a live link of any process that names the session keeps the row unmarked),
 * and one `POST /api/sessions/<id>/end` (the mark, no body) with the
 * credential that the hooks use. Claude Code is `CLAUDE_PID` of the
 * environment that the hook handed on.
 */
async function enderMain() {
  const [sessionId, origin, watcherPid] = process.argv.slice(3);
  const claude = claudeKey(process.env);
  const dir = linksDir();
  // The job (0.8.3): the words of a turn end that the exit took, or none.
  let job = null;
  try {
    job = JSON.parse(await readStdin(ENDER_READ_MS));
  } catch {
    job = null;
  }
  await runEnder(
    {
      sessionId,
      origin,
      watcherPid: Number(watcherPid),
      claudePid: claude ? Number(claude) : Number.NaN,
      turnEnded: job && typeof job === "object" && job.v === 1 ? job.turnEnded : null,
      turnAt: job && typeof job === "object" && job.v === 1 ? job.turnAt : null,
      turnFailed: job && typeof job === "object" && job.v === 1 ? job.turnFailed === true : false,
    },
    {
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      alive: processAlive,
      mark: async (link) => (await sessionCall(link, "POST", `/api/sessions/${link.sessionId}/end`)).status,
      // `except`: the look before a retry of a turn end passes over this Claude Code's own link.
      linked: (id, except) => sessionLinked(dir, id, processAlive, { except }),
      request: (link, body) => sessionCall(link, "POST", `/api/sessions/${link.sessionId}/state`, { body }),
      // A StopFailure hook beside SessionEnd may have posted the turn end by now.
      posted: (at) => turnEndLanded(readHookState(dir, claude)?.endPostedAt, at),
      trace,
    },
  );
  return null;
}

/** The longest that the Interrupt hook waits for its job to reach the waiter's stdin. */
const WAITER_WRITE_MS = 2000;

/**
 * Start the interrupt's waiter (0.8.2, the review of #1068i), detached in the
 * same way as the keeper, and write its job to the waiter's stdin: the start
 * time, the turn and the transcript's path go there and not on its command
 * line. Resolves whether it started. The job's write is awaited (at most
 * `WAITER_WRITE_MS`), because this process exits as soon as the hook is done.
 */
async function spawnWaiter(job) {
  let child;
  try {
    child = spawn(process.execPath, [HOOK_FILE, "waiter"], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
      env: process.env,
      cwd: process.cwd(),
    });
  } catch {
    return false;
  }
  child.on("error", () => {});
  if (!child.pid) return false;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, WAITER_WRITE_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    child.stdin.on("error", done);
    child.stdin.end(`${JSON.stringify({ v: 1, ...job })}\n`, done);
  });
  child.unref();
  return true;
}

/**
 * THE WAITER'S PROCESS (`node hook.mjs waiter`, its job on stdin):
 * `runIdleWaiter` with the real clock, files, process table and network.
 */
async function waiterMain() {
  let job = null;
  try {
    job = JSON.parse(await readStdin());
  } catch {
    job = null;
  }
  const dir = linksDir();
  await runIdleWaiter(job, hookDeps(dir, claudeKey(process.env)));
  return null;
}

/**
 * Does this computer hold a credential that a keeper could register with?
 * Any credential of the watch's origin, also an access token that ran out:
 * the keeper renews it, a hook never does.
 */
function canRegister() {
  const config = readConfig(process.env);
  return config.ok ? loadAuth(process.env, config.origin) !== null : false;
}

/** The events `hooks/hooks.json` runs this file for. */
const EVENTS = new Set(["stop", "failure", "interrupt", "end", "permission", "idle", "tool", "prompt", "start", "pretool", "batch", "request", "maker"]);
/** A hook that SIGTERM stopped leaves by now: Claude Code kills it 1.4 s after the signal. */
const STOP_CAP_MS = 1350;
/** The most stdin read: a turn's last message can be long, and the rest is cut. */
const MAX_STDIN_BYTES = 8 * 1024 * 1024;

/** The hook's stdin, at most `MAX_STDIN_BYTES`. With `waitMs`, what came in that time (the ender's job). */
function readStdin(waitMs = 0) {
  return new Promise((resolve) => {
    const chunks = [];
    let bytes = 0;
    const done = () => resolve(Buffer.concat(chunks).toString("utf8"));
    if (waitMs > 0) setTimeout(done, waitMs).unref();
    process.stdin.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes <= MAX_STDIN_BYTES) chunks.push(chunk);
    });
    process.stdin.on("end", done);
    process.stdin.on("error", () => resolve(""));
  });
}

function size(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return null;
  }
}

function tail(file) {
  try {
    const handle = fs.openSync(file, "r");
    try {
      const { size: total } = fs.fstatSync(handle);
      const length = Math.min(total, TRANSCRIPT_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      fs.readSync(handle, buffer, 0, length, total - length);
      const text = buffer.toString("utf8");
      // The first line is a part of a line unless the read started at 0.
      return length < total ? text.slice(text.indexOf("\n") + 1) : text;
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return "";
  }
}

/** The event this process runs for, in every trace line. */
const EVENT = process.argv[2];

/** One trace line (`PASSERJACK_HOOK_DEBUG=1` only): the event, then closed words. */
function trace(...words) {
  traceTo(process.env, TRACE_SWITCHES.hook, path.join(linksDir(), "hook-debug.log"), "hook", EVENT, ...words);
}

async function post(link, body) {
  let url;
  try {
    url = new URL(`/api/sessions/${link.sessionId}/state`, link.origin);
  } catch {
    trace("bad-origin");
    return false;
  }
  if (!originAllowed(url)) {
    trace("bad-origin");
    return false;
  }
  // The environment's key, else a saved sign-in that has not run out. Never a refresh.
  const token = hookBearer(loadAuth(process.env, url.origin));
  if (!token) {
    trace("no-token");
    return false;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "user-agent": `passerjack-claude-plugin/${VERSION} hook`,
      },
      body: JSON.stringify(body),
      // A redirect is never followed with a bearer on it.
      redirect: "error",
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});
    trace(`post-${body.state}`, res.status);
    return res.ok;
  } catch (err) {
    trace(`post-${body.state}`, "unreachable", err instanceof Error ? err.name : "error");
    return false;
  }
}

/** The ms of a `retry-after` header in seconds, or null. */
function retryAfterMs(res) {
  const seconds = Number(res.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * One request of the request hook to its session, with the bearer read again
 * now. Answers `{ status, answer, retryAfterMs }`: `status` 0 for no answer
 * (no token, an origin that is not allowed, the network, the timeout),
 * `answer` the JSON body or null. `signal` ends it early (a terminal sign).
 */
async function sessionCall(link, method, pathname, { body = undefined, timeoutMs = POST_TIMEOUT_MS, signal = undefined } = {}) {
  let url;
  try {
    url = new URL(pathname, link.origin);
  } catch {
    return { status: 0, answer: null, retryAfterMs: null };
  }
  if (!originAllowed(url)) return { status: 0, answer: null, retryAfterMs: null };
  const token = hookBearer(loadAuth(process.env, url.origin));
  if (!token) return { status: 0, answer: null, retryAfterMs: null };
  // One controller for the timeout and the caller's signal (Node 18 has no AbortSignal.any).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        "user-agent": `passerjack-claude-plugin/${VERSION} hook`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: controller.signal,
    });
    let answer = null;
    if ((res.headers.get("content-type") ?? "").includes("application/json")) {
      try {
        answer = await res.json();
      } catch {
        answer = null;
      }
    } else {
      await res.body?.cancel().catch(() => {});
    }
    return { status: res.status, answer, retryAfterMs: retryAfterMs(res) };
  } catch {
    return { status: 0, answer: null, retryAfterMs: null };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * D8: may this hook's bearer get the owner's answers? Only when the link
 * carries the remote-answer mark of THIS bearer: the watcher writes it for
 * the saved sign-in, or for an environment key that it proved to be of the
 * saved sign-in's account, and for nothing else.
 */
function remoteAllowed(link) {
  let origin;
  try {
    origin = new URL(link.origin);
  } catch {
    trace("bad-origin");
    return false;
  }
  if (!originAllowed(origin)) {
    trace("bad-origin");
    return false;
  }
  const auth = loadAuth(process.env, origin.origin);
  if (!hookBearer(auth)) {
    trace("no-token");
    return false;
  }
  if (!link.remote || remoteMark(authIdentity(auth)) !== link.remote) {
    trace("no-remote");
    return false;
  }
  return true;
}

/**
 * The long poll, with the terminal signs read every `SIGN_TICK_MS` while it
 * is open: a sign ends the request at once and answers `{ sign }`. `probe`
 * is the slow sign (the shell of this call, a `ps` read): one at a time,
 * started at a tick when none is in flight. The poll's own bound is its hold
 * and `POLL_MARGIN_MS`, so a poll never runs past the hook's deadline.
 */
async function poll(link, key, signs, waitS = POLL_WAIT_S, probe = null) {
  const controller = new AbortController();
  let sign = null;
  let probing = false;
  const timer = setInterval(() => {
    try {
      sign ??= signs() || null;
    } catch {
      sign = null;
    }
    if (!sign && probe && !probing) {
      probing = true;
      probe()
        .then(
          (found) => {
            if (found && !sign) {
              sign = found;
              controller.abort();
            }
          },
          () => {},
        )
        .finally(() => {
          probing = false;
        });
    }
    if (sign) controller.abort();
  }, SIGN_TICK_MS);
  try {
    const res = await sessionCall(link, "GET", `/api/sessions/${link.sessionId}/permissions/${key}?wait=${waitS}`, {
      timeoutMs: Math.min(POLL_TIMEOUT_MS, waitS * 1000 + POLL_MARGIN_MS),
      signal: controller.signal,
    });
    return sign ? { sign } : res;
  } finally {
    clearInterval(timer);
  }
}

/**
 * SIGTERM, for the request hook of a question only: `fn` writes and posts how
 * it ended, and the process then leaves. `false` from it means that an answer
 * is handed out, so the process stays and prints it. Any other hook keeps the
 * default, and the signal ends it at once.
 */
function onStop(fn) {
  process.on("SIGTERM", () => {
    setTimeout(() => process.exit(0), STOP_CAP_MS);
    fn().then(
      (leave) => {
        if (leave) process.exit(0);
      },
      () => process.exit(0),
    );
  });
}

async function main() {
  const event = process.argv[2];
  // The ender (0.8.2) is no hook of hooks.json: `end` starts it, with its job on stdin (0.8.3).
  if (event === "ender") return enderMain();
  // Nor is the interrupt's waiter (0.8.2): `interrupt` starts it, with its job on stdin.
  if (event === "waiter") return waiterMain();
  if (!EVENTS.has(event)) return null;
  if (notClaudeCode(process.env, null, hookInRoot)) return null;
  const dir = linksDir();
  const key = claudeKey(process.env);
  // PostToolUse (and PostToolUseFailure, the same `tool` event) runs for
  // EVERY tool call of every session, and its payload
  // carries the tool's whole answer (a file read can be megabytes). Almost
  // every one finds no permission mark, so it leaves before it reads or
  // parses its stdin (/dcr wave 2). `runHook` reads the mark again under its
  // lock when there is one. PostToolBatch carries every answer of its batch,
  // and only a question's entry, a released prompt and a Stop's mark of a
  // turn that may go on (`endedAt`, 0.8.1: the batch must read `agent_id`)
  // have a use for it.
  if (event === "tool" || event === "batch") {
    const seen = readHookState(dir, key);
    const wanted =
      seen?.calls.length ||
      seen?.released.length ||
      (event === "tool" ? seen?.pending || seen?.requests.length : seen?.requests.some((r) => r.ask) || typeof seen?.endedAt === "number");
    if (!wanted) {
      // The progress notes need no stdin: the transcript is in the state (0.7.0).
      if (event === "batch") await runProgress(hookDeps(dir, key));
      return null;
    }
  }
  let input = {};
  try {
    const parsed = JSON.parse(await readStdin());
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) input = parsed;
  } catch {
    return null;
  }
  if (notClaudeCode(process.env, input, hookInRoot)) return null;
  if (event === "maker") return runMaker(input, dir, key);
  if (event === "end") return await runEnd(input, dir, key);
  const out = await runHook(event, input, hookDeps(dir, key));
  // Only the request hook prints, and only a decision object.
  return event === "request" && out && typeof out === "object" ? out : null;
}

/**
 * THE MAKER HOOK (0.8.0, #1039i; `makerSessionDecision` in hook-core.mjs):
 * PreToolUse of `create_item`, `publish_page` and `put_part`, SYNCHRONOUS. It
 * adds this session's id as `sessionId`, so the card records this session as
 * the maker of its form, or in auto mode asks the model once to send it. The
 * stamp of an auto-mode ask is written under the state's lock first: a stamp
 * that could not be written prints nothing, so a hook never asks twice in a
 * row for want of a file.
 */
async function runMaker(input, dir, key) {
  const link = readLink(dir, key, processAlive);
  if (!link) {
    trace(key ? "no-link" : "no-claude-pid");
    return null;
  }
  const now = Date.now();
  const decided = makerSessionDecision(input, link, { askedAt: readHookState(dir, key)?.makerAskedAt ?? null, now });
  if (!decided) return null;
  if (decided.ask) {
    const stamped = await updateHookState(dir, key, (state) => {
      state.makerAskedAt = now;
      return true;
    });
    if (stamped !== true) return null;
    trace("maker-asked");
  } else {
    trace("maker-added");
  }
  return decided.output;
}

/** What `runHook` and `runProgress` are given: the real clock, files, process table and network. */
function hookDeps(dir, key) {
  return {
    env: process.env,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    size,
    tail,
    link: () => {
      const link = readLink(dir, key, processAlive);
      if (!link) trace(key ? "no-link" : "no-claude-pid");
      return link;
    },
    post,
    state: () => readHookState(dir, key),
    update: (fn, options) => updateHookState(dir, key, fn, options),
    // The children of this Claude Code process, other than this hook's own line.
    children: () => (key ? childrenOf(Number(key)) : Promise.resolve(null)),
    // The same children with their command lines, for the request hook's
    // compare only (`shellCallRuns`): never traced, posted or stored.
    childCommands: () => (key ? childCommandsOf(Number(key)) : Promise.resolve(null)),
    // The call digest of a request entry (`callText`): a sha256, never the input.
    digest: (text) => createHash("sha256").update(text).digest("hex"),
    // Whether this Claude Code process still runs: a permission waiter whose
    // session closed in its minute pushes nothing.
    claudeAlive: () => (key ? processAlive(Number(key)) : true),
    // The request hook's own (`runRequest` in hook-core.mjs).
    pid: process.pid,
    alive: processAlive,
    randomKey: randomUUID,
    remote: remoteAllowed,
    request: (link, body) => sessionCall(link, "POST", `/api/sessions/${link.sessionId}/state`, { body }),
    poll,
    action: async (link, requestKey, body, options = {}) =>
      (await sessionCall(link, "POST", `/api/sessions/${link.sessionId}/permissions/${requestKey}`, { ...options, body })).status,
    trace,
    // A question's own (`runQuestion` in hook-core.mjs).
    claudeSession: () => readClaudeSession(key, process.env),
    answersOff: () => readAnswersOff(dir),
    addAnswersOff: (version) => addAnswersOff(dir, version),
    onStop,
    // The presence keeper (0.7.0, #973i, `ensureKeeper`): only with a Claude Code process to keep.
    spawnKeeper: key ? spawnKeeper : null,
    keeperAlive: () => liveKeeper(dir, key) !== null,
    canRegister,
    // The progress notes (0.7.0, #974i, `runProgress`).
    readProgress: readTranscriptLines,
    // The interrupt's detached waiter (0.8.2, the review of #1068i), only with a Claude Code process.
    handOffIdle: key ? spawnWaiter : null,
  };
}

/**
 * Leave by letting the event loop drain, never by process.exit() at once
 * (0.8.4, passerjack-plugin#1): on Windows an exit right after a fetch aborts
 * in libuv ("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file
 * src\win\async.c, line 94", exit code 127), 40 of 40 runs on Node 24.19, and
 * Claude Code shows "hook failed". The unref'd timer exits only when something
 * still holds the loop, at most `DRAIN_CAP_MS` later.
 */
const DRAIN_CAP_MS = 3000;
function leave() {
  process.exitCode = 0;
  setTimeout(() => process.exit(0), DRAIN_CAP_MS).unref();
}

main().then(
  (decision) => {
    // The request hook's decision and the maker hook's input, the two hooks
    // that print (both SYNCHRONOUS in hooks.json).
    // ONE line, and the leave only once it is written: on a pipe, an exit
    // ahead of the write could drop the decision.
    if (decision) process.stdout.write(`${JSON.stringify(decision)}\n`, leave);
    else leave();
  },
  (err) => {
    trace("hook-threw", err instanceof Error ? err.name : "error");
    leave();
  },
);
