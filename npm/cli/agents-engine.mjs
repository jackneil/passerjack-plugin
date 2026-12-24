/**
 * THE ENGINE OF THE AGENTS SCREEN: what the page shows (`state`), what a
 * button would do (`plan`), and the change itself (`apply`, one job at a
 * time). `agents-server.mjs` is the door in front of it.
 *
 * IT IS THE TOOL'S OWN VERBS, in this process, with a `print` that collects
 * the lines: `install`, `update`, `remove`, `undo`, `doctor --fix`, `sign-in`
 * and `sign-out`. So the screen has every check, record and undo that the
 * terminal has, and no second copy of any of it.
 *
 * THE YES (D9). `plan` runs the dry run of the verb and answers its lines. The
 * press on the confirm button is the person's yes to THOSE lines: `apply` runs
 * the dry run again, compares the lines, and only then runs the verb with
 * `--yes`. `--yes` is written in one place (`start`). A plan is used one time
 * and is good for `PLAN_AGE_MS`.
 *
 * CLOSED SETS. No text of a request becomes a word of a command. A harness is
 * one of the four rows, an action is one of `ACTIONS`, and a change id is one
 * that the record folder holds (the id is taken from the list, not from the
 * request).
 *
 * THE STOP ends the child program that the job started, by its process handle,
 * and starts no other change program for that job. A file that the verb writes
 * by itself after that is still written, in full and with its record: a stop
 * never cuts a write in two. A READ (`mcp get`, a list)
 * still runs: a record says "applied" or "failed" by such a read, and a read
 * that never ran would answer for an entry that nobody looked at.
 *
 * TEXT THAT AN AGENT TYPED (a session's host, name, folder, status) never goes
 * into an answer: the sessions of the server are joined by id, and only a time
 * and a word of this file come out. The account's address is in the sign-in
 * line only.
 */

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { bearerOf, credentialsPath, readCredentials, writeJsonAtomic } from "../bin/credentials.mjs";
import { processTable, programPath } from "../bin/programs.mjs";
import { harnessFor } from "../bridge/harnesses.mjs";
import { processAlive } from "../bin/session-link.mjs";
import { HARNESS_ORDER, harnessFacts } from "../setup/catalog.mjs";
import { forgottenAt, listChanges } from "../setup/changes.mjs";
import { readOnlyCommand } from "../setup/native.mjs";
import { getJson, signInCheck } from "./account.mjs";
import { TOOL_VERSION, contextOf, run as runTool, startProgram } from "./passerjack.mjs";
import { cleanField, runnable } from "./words.mjs";

/** How long a plan is good for. */
export const PLAN_AGE_MS = 5 * 60_000;
/** A session that was seen in this time makes a row "working". */
export const SEEN_MS = 24 * 60 * 60_000;
/** A state that is this old is read again when the page asks. */
export const STATE_AGE_MS = 10_000;
/** How long a program's own sign-in waits for the person: a little more than the tool's own (9 minutes). */
export const LOGIN_TIMEOUT_MS = 10 * 60_000;
/** After the stop's first signal, a child that still runs is ended. */
const STOP_GRACE_MS = 3000;
/** The ended jobs that a page can still read. */
const JOBS_KEPT = 50;

/**
 * THE FOUR ROWS, and the sign-in that each program has as a command (read from its own `--help` on 2026-12-23: Claude
 * Code 2.1 and Codex 0.179 have `mcp login <name>`; Grok Build and Antigravity have no such command, so the person
 * does it in the program, and the row has no button for it).
 */
export const SCREEN_HARNESSES = [
  { id: "claude-code", login: ["mcp", "login", "passerjack"] },
  { id: "codex", login: ["mcp", "login", "passerjack"] },
  { id: "grok", login: null },
  { id: "antigravity", login: null },
].map((row) => {
  const facts = harnessFacts(row.id, { home: "/", origin: "https://passerjack.com", harnessHome: (_name, fallback) => fallback });
  // `reported`: the name that the program's bridge gives the server for its sessions ("grok-build" for the row "grok").
  return { ...row, name: facts.label, program: facts.program, mcpSignIn: Boolean(facts.mcpSignIn), reported: harnessFor(row.id)?.reported ?? row.id };
});

/** The name that the server has for a session of a row (the final outside review, codex: Grok Build never got a proof). */
export const reportedName = (id) => SCREEN_HARNESSES.find((row) => row.id === id)?.reported ?? id;

const ROW = new Map(SCREEN_HARNESSES.map((row) => [row.id, row]));

/** The actions of a row, and of the computer. */
const ROW_ACTIONS = new Set(["install", "update", "remove", "sign-in-again", "fix-all"]);
const COMPUTER_ACTIONS = new Set(["computer-sign-in", "computer-sign-out", "undo", "fix-all"]);

const LABELS = { install: "Install", update: "Update", remove: "Remove", "sign-in-again": "Sign in again", "fix-all": "Fix" };

/** The harness word of the helper's own change records (`helper.mjs`). */
export const HELPER_RECORD = "agents-screen";
/** The part of the helper's own findings (`helperFindings`). The page has a row of its own for the helper. */
export const HELPER_PART = "agents screen";

/** The words of a change record that the page shows. A word that is not here is `other`. */
const CHANGE_COMMANDS = new Set(["install", "update", "remove", "undo", "import"]);
const CHANGE_STATES = new Map([
  ["applied", "done"],
  ["partly-applied", "partly done"],
  ["undone", "undone"],
  ["partly-undone", "partly undone"],
  ["failed", "failed"],
  ["writing", "not finished"],
  ["imported-stale", "old copy"],
  ["unreadable", "cannot be read"],
]);
/**
 * A change that the page can take back. Not an undo (the button of the change makes it again), and not the helper's own
 * start file: the page would end the server that gives it.
 */
/** A record has something to undo when a part of it is a file, or a program command that kept its undo command. A record that names no part is read as before. */
const hasUndo = (r) => !Array.isArray(r.parts) || !r.parts.length || r.parts.some((p) => p && typeof p === "object" && (p.kind !== "program" || Array.isArray(p.undoArgs)));
const canUndo = (r) => r.command !== "undo" && r.harness !== HELPER_RECORD && ["applied", "partly-applied", "partly-undone"].includes(r.state) && hasUndo(r);

const newId = () => crypto.randomBytes(16).toString("hex");
const sameLines = (a, b) => a.length === b.length && a.every((line, i) => line === b[i]);
const answer = (status, body) => ({ status, body });

/** The step in a line that only the person can do: the words after `needs you:`, or null. */
export function stepOf(line) {
  const at = String(line).search(/(?:^|\s)needs you: /);
  return at < 0 ? null : String(line).slice(at).replace(/^\s*needs you: /, "").trim() || null;
}

/** Each step of the lines, one time, in order. */
export const stepsOf = (lines) => [...new Set(lines.map(stepOf).filter(Boolean))];

// ---------------------------------------------------------------------------
// THE EVIDENCE OF A SESSION
// ---------------------------------------------------------------------------

/**
 * The JSON files of a folder: `{ listed, files: [[name, value | null]] }`. `listed` is false when the folder is THERE
 * and its names did not read (no permission, a read fault): then nothing says which files it holds. A folder that is
 * gone holds none. A file that is THERE and did not read (a read fault, a text that is no object) has the value null.
 * A file that went between the two reads is not in the answer.
 *
 * @param {string} dir
 * @param {RegExp} wanted
 */
function jsonFiles(dir, wanted) {
  const gone = (error) => error?.code === "ENOENT";
  let names;
  try {
    names = fs.readdirSync(dir).filter((name) => wanted.test(name));
  } catch (error) {
    return { listed: gone(error), files: [] };
  }
  const files = [];
  for (const name of names) {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      files.push([name, value && typeof value === "object" ? value : null]);
    } catch {
      // Also a file that went between the two reads: the folder listed its name, so the look saw it (the delta review,
      // codex: the name was left out, and the same conversation then wrote it again as a new one).
      files.push([name, null]);
    }
  }
  return { listed: true, files };
}
const SESSION_ID_RE = /^[0-9a-f-]{1,64}$/;

/**
 * THE NEWEST SESSION OF EACH ROW ON THIS COMPUTER, by the files that the hooks
 * and the watcher write: `Map<id, { at, sessionId }>`. The bridge writes
 * `updatedAt` at each event of a harness, and `sessionId` only after the server
 * took the session. A Claude Code link counts while its watcher runs, and then
 * the session is open now. The server's `connected` is not read: Codex and
 * Antigravity hold no stream, so it is never true for them.
 *
 * @param {string} base
 * @param {{ now: number, alive?: (pid: number) => boolean }} options
 */
export function seenSessions(base, { now, alive = processAlive }) {
  return localSnapshot(base, { now, alive }).sessions;
}

/** A state file of the bridge by its name (`statePath` in `bridge/bridge-core.mjs`: 40 hex characters). */
const STATE_FILE_RE = /^[A-Za-z0-9_-]{1,64}\.json$/;
/**
 * ONE LOOK AT THE SESSION FILES OF THIS COMPUTER. It gives the sessions (`seenSessions`), the key of each session file
 * (`notesNow`), and `listed`: the names of the state folder were read, so a state file with no key here is not there.
 *
 * ONE LOOK, NOT TWO (the sixth outside review): the sessions and the keys came from two reads of the folder, and a file
 * that read the first time and not the second gave a session with no first sight.
 *
 * A KEY IS THE NAME OF THE FILE. A state file of the bridge has one name for one conversation of its program
 * (`n:<name>`), and it has its key ALSO when its text does not read: a file that is there and does not read is not a
 * file that is not there. A Claude Code link has the process id of ITS CLAUDE CODE, which is the name of the link file
 * (`p:<pid>`, `linkPath` in `bin/session-link.mjs`). It is not the watcher's id: the keeper of that same Claude Code
 * can write the link again with another watcher (the sixth outside review). A state file with no `clientId` gives no
 * session: the bridge's own reader refuses it.
 *
 * @param {string} base
 * @param {{ now: number, alive?: (pid: number) => boolean }} options
 */
export function localSnapshot(base, { now, alive = processAlive }) {
  const sessions = [];
  const keys = new Set();
  /** The watcher of each Claude Code link, by its key: `notesNow` asks that the process of the link started before it. */
  const watchers = new Map();
  const state = jsonFiles(path.join(base, "agent-bridge-state"), STATE_FILE_RE);
  for (const [name, s] of state.files) {
    const key = `n:${name.slice(0, -".json".length)}`;
    keys.add(key);
    if (!s || !ROW.has(s.harness) || typeof s.clientId !== "string" || !SESSION_ID_RE.test(s.clientId.toLowerCase())) continue;
    if (typeof s.sessionId === "string" && s.sessionId && Number.isFinite(s.updatedAt)) {
      sessions.push({ id: s.harness, sessionId: s.sessionId.toLowerCase(), at: Math.min(s.updatedAt, now), key });
    }
  }
  for (const [name, s] of jsonFiles(path.join(base, "sessions"), /^\d{1,10}\.json$/).files) {
    const pid = Number(name.slice(0, -".json".length));
    if (!s || pid <= 0 || !Number.isInteger(s.watcherPid) || s.watcherPid <= 0 || !alive(s.watcherPid)) continue;
    const key = `p:${pid}`;
    keys.add(key);
    watchers.set(key, s.watcherPid);
    if (typeof s.sessionId === "string" && s.sessionId) sessions.push({ id: "claude-code", sessionId: s.sessionId.toLowerCase(), at: now, key });
  }
  return { sessions, keys, watchers, listed: state.listed };
}
// ---------------------------------------------------------------------------
// THE PROOF THAT A SESSION IS NEWER THAN THE LAST CHANGE (J7)
// ---------------------------------------------------------------------------

/** The file of the proofs, 0600, in the PasserJack folder. */
const PROOFS_FILE = "agents-seen.json";
/** What the page shows while the engine cannot keep its notes (`keepNotes`). No path and no text of the system. */
const NOTES_LINE = "session notes: the tool cannot keep them, so a row can ask for a new session again. needs you: make sure that the disk has space and that you can write to the PasserJack folder, then press Check again";
/** A proof that the server gives again is written again after this long, not at each read of the page. */
const PROOF_TOUCH_MS = 10 * 60_000;
/** The harness word of the bridge's own change records (`setup/changes.mjs`). */
const BRIDGE_RECORD = "bridge";

/**
 * THE EARLIEST MOMENT, ON THIS COMPUTER'S CLOCK, AT WHICH A SESSION CAN HAVE STARTED. THE TWO CLOCKS ARE NEVER
 * COMPARED: the server says when the session started (`created`) and what its own clock says now (`date`, the `Date`
 * header of the same answer), so the session's age is the server's own. `Date` has whole seconds, and the answer left
 * the server after this computer asked (`asked`), so the session is not older than that age plus one second, counted
 * back from `asked`. A session that started after the server's own clock is no answer of the server: null.
 *
 * @param {{ asked: number, date: number | null, created: number }} read
 * @returns {number | null}
 */
export function startedNotBefore({ asked, date, created }) {
  if (date === null || !Number.isFinite(date) || !Number.isFinite(created) || created > date + 1000) return null;
  return asked - (date + 1000 - created);
}

/** The form of the notes file. A file of another form is no notes: the form before this one took a session with no note for a new one. */
const NOTES_V = 2;
/** `ps` says the age of a process in whole seconds, so a process started "after a look" only when it started this long after it. */
const START_SLACK_MS = 2000;
/**
 * The first sight of a state file stays this long after the file went. The bridge deletes the state file of a
 * conversation with no event for 3 days (`STATE_MAX_AGE_MS`) and makes it again, with the same name, at the next
 * event of that conversation: without the kept sight, a conversation from before a change was a new one then. The
 * limit is here because the notes are read at each look and written at each change of them.
 */
const GONE_KEEP_MS = 90 * 24 * 60 * 60_000;
const KEY_RE = /^(?:n:[A-Za-z0-9_-]{1,64}|p:[1-9]\d{0,9})$/;
const noNotes = (state) => ({ state, proofs: [], locals: new Map(), rows: new Map() });
/**
 * THE NOTES OF THIS ENGINE (`agents-seen.json`, 0600): what it saw at its earlier looks.
 *
 * - `proofs`: `[{ id, harness, createdMin, confirmedAt, localFirst }]`, the sessions that the server listed. The server
 *   lists a session for ten minutes after its last sign of life only, and Codex and Antigravity hold no stream, so a
 *   proof lives `SEEN_MS` after the server gave it last. `localFirst` is the evidence of this computer (`notesNow`), or
 *   null when there is none.
 * - `locals`: `[{ key, firstSeen, started, goneAt }]`, each session file that the engine saw (`localSnapshot`).
 * - `rows`: `[{ id, mark, lookedAt }]`, for each row the newest change that the engine knows and its first look after it.
 *
 * ALL OR NOTHING (the owner's rule of 2026-12-23: "No note, a lost note or a deleted record means 'start a new
 * session', never green"). `state` is `ok`, `none` (no file), `bad` (a text that is not these notes: one entry that
 * does not read makes the whole file no notes, because the entries prove things only together) or `unread` (the file
 * is there and the system did not give it). `ahead` is a file of this form that a later clock wrote: its first sights
 * are kept, and it proves nothing (see the code). With no notes the engine knows nothing about before, and every session
 * that is open then is not a new one. The final outside review found the old reader, which dropped a bad entry and
 * kept the rest: a session whose note was lost read as new.
 *
 * A NOTE IS DATA OF A FILE. It can make a light green, and it starts nothing.
 *
 * @param {string} base
 * @param {{ now: number }} options
 */
export function readNotes(base, { now }) {
  let value;
  try {
    value = fs.readFileSync(path.join(base, PROOFS_FILE), "utf8");
  } catch (error) {
    return noNotes(error?.code === "ENOENT" ? "none" : "unread");
  }
  try {
    value = JSON.parse(value);
  } catch {
    return noNotes("bad");
  }
  // The form is read with no upper limit of a time: a time after this computer's clock is not a fault of the form.
  const time = (t) => Number.isFinite(t) && t >= 0;
  const proof = (p) =>
    p && typeof p === "object" && typeof p.id === "string" && SESSION_ID_RE.test(p.id) && ROW.has(p.harness) &&
    time(p.createdMin) && time(p.confirmedAt) && p.createdMin <= p.confirmedAt && (p.localFirst === null || time(p.localFirst));
  const local = (l) =>
    l && typeof l === "object" && typeof l.key === "string" && KEY_RE.test(l.key) && time(l.firstSeen) &&
    (l.started === null || (l.key.startsWith("p:") && time(l.started))) && (l.goneAt === null || (time(l.goneAt) && l.goneAt >= l.firstSeen));
  const row = (r) => r && typeof r === "object" && ROW.has(r.id) && Number.isFinite(r.mark) && r.mark >= 0 && (r.lookedAt === null || (time(r.lookedAt) && r.lookedAt > r.mark));
  const lists = value && typeof value === "object" && value.v === NOTES_V ? [value.proofs, value.locals, value.rows] : [];
  if (lists.length !== 3 || !lists.every(Array.isArray) || !lists[0].every(proof) || !lists[1].every(local) || !lists[2].every(row)) return noNotes("bad");
  // NOTES FROM A LATER CLOCK (`ahead`, the owner's answer of 2026-12-23: "keep the notes, show no green"). The clock of
  // this computer went back after the notes were written. Read as `bad`, the notes were written over and each first
  // sight was lost: a conversation from before a change, whose state file the bridge had deleted, was a new one when
  // its file came back (#1222i). So the first sights stay, each moved back to now at most, every proof goes (its times
  // are of the other clock), and each row starts again at now with no look after it: no session that this computer
  // knows, or that is open at the next look, is a new one. HOW THE NOTES ARE MOVED BACK IS THE LEAD'S READING.
  const times = [...lists[0].flatMap((p) => [p.createdMin, p.confirmedAt, p.localFirst]), ...lists[1].flatMap((l) => [l.firstSeen, l.started, l.goneAt]), ...lists[2].flatMap((r) => [r.mark, r.lookedAt])];
  if (times.some((t) => t !== null && t > now)) {
    const back = (t) => (t === null ? null : Math.min(t, now));
    return {
      state: "ahead",
      proofs: [],
      locals: new Map(lists[1].map(({ key, firstSeen, started, goneAt }) => [key, { firstSeen: back(firstSeen), started: back(started), goneAt: back(goneAt) }])),
      rows: new Map(lists[2].map(({ id }) => [id, { mark: now, lookedAt: null }])),
    };
  }
  return {
    state: "ok",
    // A proof that is too old is not a fault of the file: it is dropped alone.
    proofs: lists[0].filter((p) => now - p.confirmedAt < SEEN_MS).map(({ id, harness, createdMin, confirmedAt, localFirst }) => ({ id, harness, createdMin, confirmedAt, localFirst })),
    locals: new Map(lists[1].map(({ key, firstSeen, started, goneAt }) => [key, { firstSeen, started, goneAt }])),
    rows: new Map(lists[2].map(({ id, mark, lookedAt }) => [id, { mark, lookedAt }])),
  };
}
/**
 * WHEN EACH OF THESE PROCESSES STARTED, on this computer's clock: `Map<pid, ms>`. A process with no answer is not in
 * the map, and a caller reads that as "not known", never as "new". The table of the system's processes gives the age
 * of each in whole seconds (`processTable`: `ps -A`, never `ps -p <ids>`, which answers nothing at all when one id of
 * its list is too large for the system). Windows has no `ps`: there the system's own PowerShell says the start of the
 * ids (`programPath`). Only the ids and the times are asked for: no command line, no user.
 *
 * @param {number[]} pids
 * @param {{ env?: Record<string, string | undefined>, platform?: string, now?: () => number, run?: typeof execFile, table?: typeof processTable }} [options]
 * @returns {Promise<Map<number, number>>}
 */
export async function processStarts(pids, { env = process.env, platform = process.platform, now = Date.now, run = execFile, table = processTable } = {}) {
  // An id that PowerShell cannot hold as a number would end its whole command.
  const ids = new Set(pids.filter((pid) => Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff));
  if (!ids.size) return new Map();
  let read;
  if (platform === "win32") {
    const command = `Get-Process -Id ${[...ids].join(",")} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $(([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds())" }`;
    const options = { timeout: 10_000, windowsHide: true, encoding: "utf8", maxBuffer: 1024 * 1024, env };
    // A process of the list that is gone ends the command with a status, and the others are still in the text.
    const text = await new Promise((resolve) => run(programPath("powershell", { env, platform }), ["-NoProfile", "-NonInteractive", "-Command", command], /** @type {any} */ (options), (_error, stdout) => resolve(String(stdout ?? ""))));
    read = [...text.matchAll(/^(\d+) (\d+)\s*$/gm)].map((m) => [Number(m[1]), Number(m[2])]);
  } else {
    // The time is taken BEFORE the read: taken after it, the wait of a slow read made every process younger by that
    // wait, past the slack of the whole seconds (the delta review, agy).
    const before = now();
    const rows = (await table({ env, platform })) ?? [];
    read = rows.map((r) => [r.pid, before - r.elapsedMs]);
  }
  const at = now();
  return new Map(read.filter(([pid, start]) => ids.has(pid) && Number.isFinite(start) && start >= 0 && start <= at));
}
/**
 * THE NOTES AFTER THIS LOOK, and for each session file that is there now the time SINCE WHICH this computer can say
 * that its session is there (`since`, null for "it cannot say"). Pure.
 *
 * THE RULE IS THE OWNER'S (2026-12-23): "A session counts as new only when the tool itself looked after the change,
 * did not see it, and saw it appear later." So each row has `mark`, the newest change of the row that the engine
 * knows, and `lookedAt`, its FIRST look after that change at which it read the names of the state folder. A session
 * is new for a row when its `since` is after `lookedAt`. A session that is open at that first look has its first
 * sight AT the look, not after it, so it is never new: that is also the case of a computer with no notes.
 *
 * - `mark` never goes down: a record that somebody deletes does not make the change older (the final outside review).
 *   A change whose time does not read, or is after this computer's clock, counts as now. When `mark` goes up,
 *   `lookedAt` starts again.
 * - A STATE FILE: `since` is the first sight of its name. The sight stays `GONE_KEEP_MS` after the file went.
 * - A CLAUDE CODE: `since` is the start of its process less `START_SLACK_MS`, and null when the system does not say
 *   the start. A LINK THAT IS NOT THERE IS NOT A CLAUDE CODE THAT IS NOT THERE: the link goes while the watcher is
 *   down or registers again, so a look with no link says nothing about the process (THE LEAD'S READING of the rule,
 *   for the final outside review's case of a first look that met no link). The start is read one time and kept while
 *   the link is there or the process runs.
 *
 * @param {{ kept: ReturnType<typeof readNotes>, snapshot: { keys: Set<string>, listed: boolean, watchers?: Map<string, number> }, changes: Map<string, number>, starts?: Map<number, number>, now: number, alive?: (pid: number) => boolean }} input
 */
export function notesNow({ kept, snapshot, changes, starts = new Map(), now, alive = processAlive }) {
  const pidOf = (key) => Number(key.slice(2));
  const ofProcess = (key) => key.startsWith("p:");
  const locals = new Map();
  for (const [key, had] of kept.locals) {
    if (snapshot.keys.has(key)) continue;
    if (ofProcess(key)) {
      if (alive(pidOf(key))) locals.set(key, had);
    } else if (!snapshot.listed) locals.set(key, had);
    else if (now - (had.goneAt ?? now) < GONE_KEEP_MS) locals.set(key, { ...had, goneAt: had.goneAt ?? now });
  }
  const since = new Map();
  for (const key of snapshot.keys) {
    const had = kept.locals.get(key);
    const read = ofProcess(key) ? starts.get(pidOf(key)) : undefined;
    // THE PROCESS WITH THE ID OF A LINK IS THE CLAUDE CODE OF THE LINK ONLY WHEN IT STARTED BEFORE THE LINK'S WATCHER
    // (#1222i). A Claude Code starts its watcher. When the Claude Code ends and its watcher stays, the link stays, and
    // the system can give the id to a new process: that process started after the watcher, and its start made the old
    // session a new one. No name is read: another Claude Code can get the id too. A watcher with no start that the
    // system says is "it cannot say". THE CHECK BY THE ORDER OF THE STARTS IS THE LEAD'S READING of the owner's
    // "the process must be a Claude Code".
    const watcher = ofProcess(key) ? starts.get(snapshot.watchers?.get(key)) : undefined;
    const own = Number.isFinite(read) && read >= 0 && read <= now && Number.isFinite(watcher) && read <= watcher + START_SLACK_MS;
    const started = !ofProcess(key) ? null : Number.isFinite(had?.started) ? had.started : own ? read : null;
    const note = { firstSeen: had?.firstSeen ?? now, started, goneAt: null };
    locals.set(key, note);
    since.set(key, ofProcess(key) ? (started === null ? null : Math.max(0, started - START_SLACK_MS)) : note.firstSeen);
  }
  const rows = new Map();
  for (const { id } of SCREEN_HARNESSES) {
    const changed = changes.get(id) ?? 0;
    const prev = kept.rows.get(id);
    const mark = Math.max(prev?.mark ?? 0, Number.isFinite(changed) && changed <= now ? changed : now);
    let lookedAt = prev && prev.mark === mark ? prev.lookedAt : null;
    if (lookedAt === null && snapshot.listed && now > mark) lookedAt = now;
    rows.set(id, { mark, lookedAt });
  }
  return { locals, rows, since };
}
/** The notes as the file holds them. */
const notesValue = ({ proofs, locals, rows }) => ({ v: NOTES_V, proofs, locals: [...locals].map(([key, l]) => ({ key, ...l })), rows: [...rows].map(([id, r]) => ({ id, ...r })) });
/**
 * The proofs of now: those of the notes, and one for each session that a file of this computer gives to a row AND that
 * the server lists now, as a session of that same program, with a start that the server's own clock can say.
 * `write` says that the file must be written again.
 *
 * THE EVIDENCE IS IN THE PROOF (`localFirst`, the `since` of the session's file in `notesNow`). The proof outlives the
 * file (a watcher that ends takes its link away), so evidence that was read from the files of now ended with the file,
 * and a session from before a change turned green then (the fifth outside review). The earliest time is kept. A
 * session with no evidence still has its proof, with null: the row then says "start a NEW session", because the
 * server does list a session of the program.
 *
 * @param {{ kept: any[], local: any[], online: { asked: number, date: number | null, byId: Map<string, any> }, now: number, since: Map<string, number | null> }} input
 */
export function proofsNow({ kept, local, online, now, since }) {
  const byId = new Map(kept.map((p) => [p.id, { ...p }]));
  let write = false;
  for (const s of local) {
    const listed = online.byId.get(s.sessionId);
    if (!listed || listed.harness !== reportedName(s.id) || !SESSION_ID_RE.test(s.sessionId)) continue;
    const createdMin = startedNotBefore({ asked: online.asked, date: online.date, created: listed.created });
    if (createdMin === null) continue;
    const had = byId.get(s.sessionId);
    const same = had && had.harness === s.id;
    const times = [same ? had.localFirst : null, since.get(s.key)].filter(Number.isFinite);
    const localFirst = times.length ? Math.min(...times) : null;
    // Each read gives a floor that is true. The highest one is kept: a slow answer gives a lower floor of the same start.
    if (same) {
      if (now - had.confirmedAt >= PROOF_TOUCH_MS || createdMin - had.createdMin > 1000 || localFirst !== had.localFirst) write = true;
      byId.set(s.sessionId, { id: s.sessionId, harness: s.id, createdMin: Math.max(had.createdMin, createdMin), confirmedAt: now, localFirst });
    } else {
      byId.set(s.sessionId, { id: s.sessionId, harness: s.id, createdMin, confirmedAt: now, localFirst });
      write = true;
    }
  }
  return { proofs: [...byId.values()], write };
}
/**
 * WHEN THE NEWEST CHANGE OF ONE ROW ENDED, in ms, or 0 for none. A change of the row is a record of its own program
 * (an undo too, and a change that failed or never ended: its files can be new), and a record of the bridge files for
 * every program that the bridge serves, which is every program of the catalog but Claude Code (`HARNESS_ORDER`: Claude
 * Code runs the plugin's own copy). The helper's own record is no change of a program. A record says when it ended
 * (`finishedAt`); one from before that field, and one that never ended, counts from its start (`at`). A record of the
 * row with a time that does not read counts as now: no session is newer than it.
 *
 * @param {any[]} records
 * @param {string} id
 */
export function lastChangeAt(records, id) {
  const bridged = id !== "claude-code" && HARNESS_ORDER.includes(id);
  let newest = 0;
  for (const r of records) {
    // Grok Build loads the plugin of Claude Code too, so a change of Claude Code is a change of what Grok Build runs
    // (the delta review, codex: an update of Claude Code's copy left an old Grok session green).
    if (r.harness !== id && !(bridged && r.harness === BRIDGE_RECORD) && !(id === "grok" && r.harness === "claude-code")) continue;
    const at = Date.parse(typeof r.finishedAt === "string" ? r.finishedAt : typeof r.at === "string" ? r.at : "");
    newest = Math.max(newest, Number.isFinite(at) ? at : Infinity);
  }
  return newest;
}

// ---------------------------------------------------------------------------
// ONE ROW
// ---------------------------------------------------------------------------

/**
 * THE LIGHT AND THE BUTTONS OF ONE ROW, from doctor's findings, the program on
 * this computer and the newest session. Pure.
 *
 * A PROGRAM THAT GAVE NO ANSWER (`silent`: a part that is not checked and has no step of its own, because the program
 * hung, was stopped at its time limit or answered what the tool cannot read) says nothing of what is there. So its row
 * is never "not set up", whose button would install what can be there, and never green. THE BUILDER'S READING: the light
 * is "needs you", because its step says what the person can do.
 *
 * ONLY A FINDING CLOSES A STEP. A session that ran is no proof that Codex
 * trusts its hooks: a Codex session that started before the last change can
 * still run the hooks of before. So a `needs-you` finding keeps the row at
 * "needs you" until doctor reads the step as done. A part that doctor could
 * not check and that has a step (`not-checked` with `needsYou`, the trust of
 * the hooks) does not hold the light back, and its step is shown under every
 * light, "working" too. With no step it is a program that gave no answer.
 *
 * "WORKING" NEEDS A SESSION THAT STARTED AFTER THE LAST CHANGE (J7, `seen.fresh`). A session from before a fix proves
 * nothing about the fix, and the files of this computer alone do not say when a session started. `seen.before` says
 * that the server lists a session of the row now and that nothing proves it newer than the change.
 *
 * A SIGN-IN THAT THE PROGRAM DOES NOT SAY (`unread`, Grok Build and Antigravity) never makes the row green and never
 * makes it "needs you": nothing says that a step waits. With a new session the light is "not-verified"; its step is
 * in view under every light.
 *
 * NO GREEN WITHOUT THE SIGN-IN OF THE COMPUTER (`signIn`, the final outside review, agy): a proof lives a day, and a
 * computer that signed out in that day gets no message. "none" and "expired" make the row "needs you" with the step;
 * "unknown" (the server did not answer) makes no light green and names no step that would be false. `sessionsRead` is
 * false when the server did not say which sessions there are: then too, no row asks for a new session. The answer then
 * has `unreachable: true` beside the light "ready", whose word on the page is "Waiting for a session": the page draws
 * "Not checked" for it. The field is there only when it is true.
 *
 * `helperSupported` is false on a system with no login helper: there the way in is `agents --serve` in a terminal, and
 * `agents --install` ends with a refusal. The screen that runs has the port, so the step stops it first.
 *
 * @param {{ row: any, found: boolean, findings: any[], seen: { at: number, by: "server" | "local", fresh?: boolean, before?: boolean } | null, now: number, signIn?: "ok" | "none" | "expired" | "unknown", sessionsRead?: boolean, helperSupported?: boolean }} input
 */
export function rowState({ row, found, findings: parts, seen, now, signIn = "ok", sessionsRead = true, helperSupported = true }) {
  const there = parts.some((f) => f.state === "ok" || f.state === "problem" || f.state === "needs-you");
  const bad = parts.filter((f) => f.state === "problem" || f.state === "not-added");
  const fixable = bad.filter((f) => f.fix);
  // A problem with no fix and no step for the person is still a problem: it never reads as good.
  const stuck = bad.filter((f) => !f.fix && !f.needsYou);
  const asks = parts.filter((f) => f.needsYou && !f.fix && f.state !== "ok");
  const unread = asks.filter((f) => f.unread === true);
  const waiting = asks.filter((f) => f.state !== "not-checked" && f.unread !== true);
  const silent = parts.filter((f) => f.state === "not-checked" && !f.needsYou);
  const signedOut = signIn === "none" || signIn === "expired";
  const proved = signIn === "ok" && seen !== null && seen.fresh === true && now - seen.at < SEEN_MS;
  const unreachable = signIn === "unknown" || !sessionsRead;
  let light;
  if (!found) light = "not-installed";
  else if (!there && !silent.length) light = "not-set-up";
  else if (there && (fixable.length || stuck.length)) light = "problem";
  else if (waiting.length || signedOut || silent.length) light = "needs-you";
  else light = !proved ? "ready" : unread.length ? "not-verified" : "working";

  /** The page writes the word of the light in front, and has the button and the steps apart. */
  const said = (f) => f.line.replace(/\. (?:fix|needs you): .*$/, "");
  const summary =
    light === "not-installed" ? `the program ${row.program} was not found on this computer`
    : light === "not-set-up" ? `PasserJack is not added to ${row.name}`
    : light === "problem" ? said(fixable[0] ?? stuck[0])
    : light === "needs-you" && signedOut ? "this computer is not signed in to PasserJack, so its agents get no messages"
    : light === "needs-you" && waiting.length ? said(waiting[0])
    : light === "needs-you" ? `the tool got no answer that it can read from ${row.name}, so it cannot check PasserJack there`
    : light === "working" ? "a session started after the last change"
    : light === "not-verified" ? `a session started after the last change, and ${row.name} does not say if its sign-in to PasserJack is done`
    : unreachable ? `the tool cannot reach PasserJack now, so it cannot check a session of ${row.name}`
    : seen !== null && seen.before === true ? `the tool did not see a new session of ${row.name} start. Start a new session in ${row.name}`
    : `start a session in ${row.name} to finish the check`;
  // The row has a button that runs the program's own sign-in: the step names the button, never the command (agy). It
  // names the program too: the computer has a "Sign in again" of its own at the top of the page. A button that does not
  // lead the row is under "More", and the step says so.
  const signsIn = (f) => Boolean(row.login) && f.part === "mcp sign-in" && f.state !== "not-checked" && f.unread !== true;
  const signInLeads = light === "needs-you" && !signedOut && waiting.some(signsIn);
  const signInLabel = `${LABELS["sign-in-again"]} in ${row.name}`;
  const byButton = `${signInLeads ? "" : "open More, then "}press ${signInLabel}, and sign in on the browser tab that opens`;
  // A STEP THAT A BUTTON OF THIS ROW DOES names the button, not the terminal command of doctor's line (`button` on the
  // finding; the tool's own entries beside a copy that only the clone proves). The press shows its plan and asks its yes.
  const byRemove = "open More, then press Remove. The plan removes only the entries of the tool, and the plugin stays";
  const asked = [...new Set(asks.map((f) => (signsIn(f) ? byButton : f.button === "remove" && there ? byRemove : (stepOf(f.needsYou) ?? f.needsYou))))];
  const steps = [
    ...(light === "needs-you" && signedOut ? ["sign this computer in to PasserJack, at the top of this page"] : []),
    ...asked,
    ...(light === "needs-you" && silent.length ? [`press Check again. If this stays, make sure that ${row.name} starts in a terminal and that it is up to date`] : []),
  ];
  const elsewhere = helperSupported
    ? `if ${row.name} is on this computer, run passerjack agents --install in the terminal where ${row.program} works`
    : `if ${row.name} is on this computer, run passerjack agents --stop, then run passerjack agents --serve in the terminal where ${row.program} works and keep the terminal open`;
  const needsYou = light === "not-installed" ? [elsewhere] : steps;

  const actions = [];
  const add = (action, primary = false, label = LABELS[action]) => {
    if (!actions.some((a) => a.action === action)) actions.push({ action, label, primary });
  };
  // With no answer of the program, Install is there and does not lead: PasserJack can be there already.
  if (light !== "not-installed" && !there) add("install", light === "not-set-up");
  else if (light !== "not-installed") {
    // EVERY FIX OF A ROW IS DOCTOR'S OWN FIX ("Fix"), never the command that the line names. Doctor's fix can be
    // narrower than that command: where the line says `remove`, the fix takes out the second hook set and never the
    // plugin (`pluginStays`), and where it says `update`, the fix can be `install --no-mcp`. A bare `remove` from
    // this button would uninstall the plugin at the second press.
    if (light === "problem" && fixable.length) add("fix-all", true);
    add("update");
    if (row.login) add("sign-in-again", signInLeads, signInLabel);
  }
  if (there) add("remove");
  return {
    id: row.id,
    name: row.name,
    light,
    ...(light === "ready" && unreachable ? { unreachable: true } : {}),
    summary,
    lastSeen: seen ? new Date(seen.at).toISOString() : null,
    seenBy: seen ? seen.by : null,
    parts: parts.map(({ part, state, line }) => ({ part, state, line })),
    needsYou,
    actions,
  };
}

// ---------------------------------------------------------------------------
// THE PROGRAMS OF ONE JOB
// ---------------------------------------------------------------------------

/**
 * A command that only reads. Each other command changes something. ONE LIST WITH THE READS OF A CHANGE RECORD
 * (`readOnlyCommand`, the words of `readOnlyHas` with the program of a system read): this one had its own, by single words, so it freed `mcp list --fix` and refused doctor's own read of
 * the helper (`launchctl print <job>`), and each Fix of a computer with the helper ended as failed (F4). A new read
 * that the tool sends through `runProgram` goes into that list.
 *
 * @param {string} program
 * @param {string[]} args
 * @param {Record<string, string | undefined>} [env] the environment that names the Windows folder
 */
export const isRead = (program, args, env = process.env, platform = process.platform) => readOnlyCommand(program, args, env, platform);

/** A refused command as its line names it: the program and its first two words. A record is a file, so the text is cleaned. */
const shortCommand = (program, args) => cleanField([path.win32.basename(program), ...args.slice(0, 2)].join(" "));

/** THE RUNNERS OF ONE JOB: the tool's own (`startProgram`), with the child kept in `job.children` so that the stop can end it. */
export function jobPrograms(job, ctx) {
  const start = async (program, args, read, options) => {
    if (job.stopping && !read) return { status: -1, text: null };
    let entry = null;
    const out = await startProgram(ctx, program, args, { ...options, onChild: (child) => job.children.add((entry = { child, read })) });
    job.children.delete(entry);
    return out;
  };
  return {
    runProgram: async (program, args, { timeout } = {}) => ({ status: (await start(program, args, isRead(program, args, ctx.env, ctx.platform), { timeout })).status }),
    readProgram: async (program, args) => (await start(program, args, true, { text: true })).text,
  };
}

const running = (child) => child.exitCode === null && child.signalCode === null;

/** End the change program that the job runs now, and only that: by its own handle, while it runs. */
function endChildren(job) {
  for (const { child, read } of job.children) {
    if (read || !running(child)) continue;
    child.kill("SIGTERM");
    setTimeout(() => {
      if (running(child)) child.kill("SIGKILL");
    }, STOP_GRACE_MS).unref();
  }
}

/**
 * END THE TOOL'S OWN SIGN-IN, which waits for the browser on a loopback address
 * and has no other way out: the answer that a person who says no gives. The
 * address is the one that this job's own sign-in printed; the state in it is
 * what its listener asks for.
 *
 * @param {string} address
 * @param {string} issuer
 */
export function refuseSignIn(address, issuer) {
  let back;
  try {
    const params = new URL(address).searchParams;
    back = new URL(params.get("redirect_uri") ?? "");
    if (back.protocol !== "http:" || back.hostname !== "127.0.0.1" || back.pathname !== "/callback") return;
    back.search = new URLSearchParams({ state: params.get("state") ?? "", error: "stopped", iss: issuer }).toString();
  } catch {
    return;
  }
  http.get(back, { agent: false, timeout: 5000 }, (res) => res.resume()).on("error", () => {});
}

// ---------------------------------------------------------------------------
// THE ENGINE
// ---------------------------------------------------------------------------

/** The file of a plan's `file:` line with its size and mode, or null. */
const fileOfLine = (line) => /^file: (.*), \d+ bytes, mode \S+$/.exec(line)?.[1] ?? null;
/** What a plan's `takes out:` line takes out, and how many entries, or null. */
function takenOut(line) {
  const m = /^takes out: (.*), (\d+) (?:entry|entries)$/.exec(line);
  return m ? { what: m[1], count: Number(m[2]) } : null;
}

/**
 * `ctx` is the context of the tool's own run. `deps` holds `findings(ctx)`,
 * `helperState(ctx)` and `applyRecordedPath(ctx)`; `run` and `now` are for
 * tests.
 *
 * @param {{ ctx: any, deps: any, run?: (argv: string[], deps: any) => Promise<number>, now?: () => number }} options
 */
export function createEngine({ ctx, deps, run = runTool, now = Date.now }) {
  /** @type {Map<string, any>} */
  const plans = new Map();
  /** @type {Map<string, any>} */
  const jobs = new Map();
  /** The id of the job that runs or that starts now: one for the whole computer. */
  let current = null;
  let cached = null;
  let reading = null;
  /** Counts each start and end of a job: a read that crosses one saw a computer that changed, and is not kept. */
  let epoch = 0;

  /**
   * What each run of a verb gets: this run's own seams, and no terminal. `insideScreen`: doctor gives the helper's own
   * problem no fix here, in the read, in the dry run and in the run alike (the fix would stop this server).
   */
  const baseDeps = () => ({ ...ctx.deps, env: ctx.env, platform: ctx.platform, cwd: ctx.cwd, isTTY: false, insideScreen: true });

  /** A context for a read, with no line printed. */
  async function readCtx() {
    await deps.applyRecordedPath?.(ctx);
    const own = contextOf({ ...baseDeps(), print: () => {} });
    own.usageOf = ctx.usageOf ?? (() => "");
    own.commands = ctx.commands;
    own.say = (line) => own.out.push(runnable(line, own.program));
    return own;
  }

  // --- The state -----------------------------------------------------------

  async function signInState(own) {
    const check = await signInCheck(own);
    const account = check.code === 0 ? (/^sign-in: ok, (.+) on \S+$/.exec(check.line)?.[1] ?? null) : null;
    const state = check.code === 0 ? "ok" : /^sign-in: (?:none|for )/.test(check.line) ? "none" : /^sign-in: refused/.test(check.line) ? "expired" : "unknown";
    return { cred: check.code === 0 ? check.cred : null, shown: { state, account, line: runnable(check.line, own.program) } };
  }

  /**
   * The live sessions of the account by id: the server's time of the last sign of life, the server's time of the
   * start, and the program. With them, when this computer asked and what the server's own clock said in the answer
   * (`startedNotBefore`), and whether it answered with a list (`read`). Nothing else is kept.
   */
  async function serverSessions(own, cred) {
    const asked = now();
    if (!cred) return { asked, date: null, byId: new Map(), read: false };
    const got = await getJson(own, "/api/sessions", bearerOf(cred));
    const read = got.status === 200 && Array.isArray(got.body?.sessions);
    const list = read ? got.body.sessions : [];
    const date = got.status === 200 && typeof got.date === "string" ? Date.parse(got.date) : NaN;
    const byId = new Map(
      list
        .filter((s) => typeof s?.id === "string")
        .map((s) => [s.id.toLowerCase(), { lastSeen: Date.parse(s.lastSeenAt) || 0, created: Date.parse(s.createdAt), harness: typeof s.harness === "string" ? s.harness : null }]),
    );
    return { asked, date: Number.isFinite(date) ? date : null, byId, read };
  }

  /**
   * The proofs and the notes of now, and the file written again when either changed. A folder that cannot be written
   * loses them at the next read. NOTES THAT ARE THERE AND DID NOT READ (`unread`) are not written over, and this look
   * proves nothing: the next look reads them again. `lost` says that one of the two happened: the lights stay as they
   * are, on the safe side, and the page says why a row asks for a new session again (`NOTES_LINE`).
   */
  function keepNotes(own, kept, snapshot, online, changes, starts, at) {
    if (kept.state === "unread") return { proofs: [], rows: new Map(), lost: true };
    const next = notesNow({ kept, snapshot, changes, starts, now: at, alive: ctx.deps.processAlive ?? processAlive });
    const { proofs, write } = proofsNow({ kept: kept.proofs, local: snapshot.sessions, online, now: at, since: next.since });
    const text = (notes) => JSON.stringify(notesValue({ ...notes, proofs: [] }));
    let lost = false;
    if (write || kept.state !== "ok" || text(next) !== text(kept)) {
      try {
        writeJsonAtomic(path.join(own.base, PROOFS_FILE), notesValue({ proofs, ...next }), { platform: own.platform });
      } catch {
        // The light of this read is still true.
        lost = true;
      }
    }
    return { proofs, rows: next.rows, lost };
  }
  /** Every change record, newest first, in words of this file: a record is a file, and its words are not shown. */
  function changesShown(records) {
    const label = (harness) => (harness === "bridge" ? "Bridge files" : harness === HELPER_RECORD ? "Agents screen" : HARNESS_ORDER.includes(harness) ? (ROW.get(harness)?.name ?? harnessFacts(harness, { home: ctx.home, origin: "", harnessHome: (_n, f) => f })?.label ?? harness) : "Other");
    return [...records].reverse().map((r) => ({
      id: r.id,
      when: typeof r.at === "string" && Number.isFinite(Date.parse(r.at)) ? new Date(r.at).toISOString() : null,
      line: `${label(r.harness)}: ${CHANGE_COMMANDS.has(r.command) ? r.command : "other"}, ${CHANGE_STATES.get(r.state) ?? "other"}`,
      canUndo: canUndo(r),
    }));
  }

  async function readState() {
    const own = await readCtx();
    const { cred, shown: signIn } = await signInState(own);
    const [online, raw, helper] = await Promise.all([serverSessions(own, cred), deps.findings(own), deps.helperState?.(own)]);
    const findings = raw.map((f) => ({ ...f, line: runnable(f.line, own.program), needsYou: f.needsYou ? runnable(f.needsYou, own.program) : null }));
    const at = now();
    const snapshot = localSnapshot(own.base, { now: at, alive: ctx.deps.processAlive ?? processAlive });
    const local = snapshot.sessions;
    const records = listChanges(own.base);
    // A record that `changes remove` deleted left its time (`forgottenAt`): no session from before it proves a row.
    const forgotten = forgottenAt(own.base);
    const changes = new Map(SCREEN_HARNESSES.map((row) => [row.id, Math.max(lastChangeAt(records, row.id), forgotten)]));
    const kept = readNotes(own.base, { now: at });
    // The start of each Claude Code whose start the notes do not have: one program for all of them, and none when all are known.
    // With the start of the watcher of each: the process of a link is its Claude Code only when it started before that.
    const unknown = [...new Set([...snapshot.keys].filter((key) => key.startsWith("p:") && !Number.isFinite(kept.locals.get(key)?.started)).flatMap((key) => [Number(key.slice(2)), snapshot.watchers.get(key)]))];
    const starts = unknown.length ? await (ctx.deps.processStarts ?? processStarts)(unknown, { env: own.env ?? ctx.env, platform: own.platform, now }) : new Map();
    const { proofs, rows, lost } = keepNotes(own, kept, snapshot, online, changes, starts, at);
    const helperSupported = helper?.supported !== false;
    const harnesses = SCREEN_HARNESSES.map((row) => {
      const listed = (id) => online.byId.get(id)?.harness === row.reported;
      const mine = local
        .filter((s) => s.id === row.id)
        .map((s) => ({ at: Math.min(Math.max(s.at, listed(s.sessionId) ? online.byId.get(s.sessionId).lastSeen : 0), at), by: listed(s.sessionId) ? "server" : "local" }))
        .sort((a, b) => b.at - a.at || (a.by === "server" ? -1 : 1));
      const { mark = Infinity, lookedAt = null } = rows.get(row.id) ?? {};
      const rowProofs = proofs.filter((p) => p.harness === row.id).sort((a, b) => b.confirmedAt - a.confirmedAt);
      // NEW (`notesNow`): the engine looked after the change (`lookedAt`), this computer's evidence of the session is
      // from after that look, and the server's start of the session is after the change too.
      const fresh = rowProofs.find((p) => lookedAt !== null && p.localFirst !== null && p.localFirst > lookedAt && p.createdMin > mark);
      // The time that the page shows is the last sign of the session. A proof with no file of this computer left has the time of the server's last answer.
      const newest = fresh && !mine.length ? { at: fresh.confirmedAt, by: "server" } : (mine[0] ?? (rowProofs[0] ? { at: rowProofs[0].confirmedAt, by: "server" } : null));
      const shown = rowState({
        row,
        found: Boolean(own.programPath(row.program)),
        findings: findings.filter((f) => f.harness === row.id),
        seen: /** @type {any} */ (newest ? { ...newest, fresh: Boolean(fresh), before: !fresh && rowProofs.some((p) => listed(p.id)) } : null),
        now: at,
        signIn: signIn.state,
        sessionsRead: online.read,
        helperSupported,
      });
      return { ...shown, needsYou: shown.needsYou.map((step) => runnable(step, own.program)) };
    });
    const bridge = findings.find((f) => /^bridge: /.test(f.line));
    const newer = findings.map((f) => /^tool: \S+, the newest is (\d+\.\d+\.\d+)\./.exec(f.line)?.[1]).find(Boolean) ?? null;
    // A finding of the computer or of a program with no row here (the leftovers, the clock, Cursor): the page can show
    // them, and one button fixes them with the rest. A program with no row and nothing of PasserJack is not in the
    // list: nobody chose it, and it is no problem (its `not-added` parts have no fix here, `checks` in `setup.mjs`).
    const shown = (f) => f.state === "problem" || f.state === "needs-you" || (f.state === "not-added" && (f.harness === null || Boolean(f.fix)));
    const rest = findings.filter((f) => !ROW.has(f.harness) && f.part !== HELPER_PART && shown(f) && !/^sign-in: /.test(f.line) && f !== bridge);
    if (lost) rest.push({ harness: null, part: "session notes", state: "needs-you", line: NOTES_LINE, fix: null, needsYou: stepOf(NOTES_LINE) });
    /** The computer's "Fix" ends it. The page reads this from each part: a part that is not added can have a fix too. */
    const fixable = (f) => Boolean(f.fix) && (f.state === "problem" || f.state === "not-added");
    return {
      tool: { version: TOOL_VERSION, newer },
      signIn,
      // This server answers now. "on" says that the system also starts it at the next sign-in to the computer.
      // `supported` is false on a system with no login helper: the page then names no `agents --install`.
      helper: { state: helper?.state === "on" ? "on" : "foreground", port: deps.port ?? helper?.port ?? null, supported: helperSupported },
      harnesses,
      bridge: bridge ? { state: bridge.state, line: bridge.line } : { state: "not-added", line: "bridge files: not added" },
      computer: {
        parts: rest.map((f) => ({ part: f.part, state: f.state, line: f.line, fixable: fixable(f) })),
        needsYou: [...new Set(rest.filter((f) => f.needsYou && !f.fix).map((f) => stepOf(f.needsYou) ?? f.needsYou))],
        actions: findings.some(fixable) ? [{ action: "fix-all", label: LABELS["fix-all"], primary: false }] : [],
      },
      // The records that the rows were read with, so the list and the lights are one moment.
      changes: changesShown(records),
    };
  }

  /**
   * THE STATE. One read at a time (it starts programs and asks the server). While a job runs, the last read is the
   * answer: a read of a computer that changes now would show a half-made change as a problem.
   */
  async function state(fresh = false) {
    // "Check again" never takes a read that began before the press.
    if (fresh && current === null && reading) await reading.catch(() => {});
    let shown = cached && (current !== null || (!fresh && !cached.crossed && now() - cached.at < STATE_AGE_MS)) ? cached : null;
    if (!shown) {
      const began = epoch;
      reading ??= readState()
        .then((value) => (cached = { at: now(), value, crossed: began !== epoch }))
        .finally(() => {
          reading = null;
        });
      shown = await reading;
    }
    const job = current === null ? null : jobs.get(current);
    return answer(200, { ...shown.value, readAt: new Date(shown.at).toISOString(), job: job ? { id: job.id, state: job.state } : null });
  }

  // --- The plan ------------------------------------------------------------

  /** The request as a closed choice, or null: `{ action, row, changeId }`. */
  function choiceOf(input) {
    const { harness = null, action = null, changeId = null, ...unknown } = input ?? {};
    if (Object.keys(unknown).length || typeof action !== "string") return null;
    if (harness !== null) {
      const row = typeof harness === "string" ? ROW.get(harness) : null;
      if (!row || changeId !== null || !ROW_ACTIONS.has(action) || (action === "sign-in-again" && !row.login)) return null;
      return { action, row, changeId: null };
    }
    if (!COMPUTER_ACTIONS.has(action) || (action === "undo") !== (changeId !== null)) return null;
    if (action !== "undo") return { action, row: null, changeId: null };
    const known = listChanges(ctx.base).find((r) => r.id === changeId);
    return known && canUndo(known) ? { action, row: null, changeId: known.id } : null;
  }

  /** The verb of a choice, with no `--dry-run` and no `--yes`. Null for an action that is not a verb with a dry run. */
  function verbOf({ action, row, changeId }) {
    if (action === "undo") return ["undo", changeId];
    if (action === "fix-all") return ["doctor", "--fix", ...(row ? ["--harness", row.id] : [])];
    return row && action !== "sign-in-again" ? [action, row.id] : null;
  }

  /**
   * Doctor prints each check first, the account's address among them. The plan and the job show what the fix does: the
   * lines from its count on. A run that stopped before its count shows its lines without the sign-in line.
   */
  const fromTheCount = (action, lines, ended = true) => {
    if (action !== "fix-all") return lines;
    const at = lines.findIndex((line) => /^problems: /.test(line));
    return at >= 0 ? lines.slice(at) : ended ? lines.filter((line) => !/^sign-in: /.test(line)) : [];
  };

  /** What `choice` would do, in lines, and whether there is anything to say yes to. Writes nothing. */
  async function preview(choice) {
    const { action, row } = choice;
    // The file only: a server that answers one time and not the next would make the two dry runs differ.
    const signedIn = () => readCredentials(credentialsPath({ home: ctx.home, platform: ctx.platform })) !== null;
    if (action === "computer-sign-in") {
      const lines = ["sign-in: would open a browser tab, where you sign this computer in to PasserJack"];
      if (signedIn()) lines.push("sign-in: would replace the sign-in that this computer has now");
      return { lines, exit: 0, canApply: true, opensBrowser: true };
    }
    if (action === "computer-sign-out") {
      if (!signedIn()) return { lines: ["sign-out: nothing to do, this computer has no sign-in"], exit: 0, canApply: false, opensBrowser: false };
      return { lines: ["sign-out: would end the sign-in of this computer on the server, then delete it here", "sign-out: the agents on this computer then get no messages until you sign in again"], exit: 0, canApply: true, opensBrowser: false };
    }
    if (action === "sign-in-again") {
      const own = await readCtx();
      const program = own.programPath(row.program);
      if (!program) return { lines: [`${row.id} mcp: not signed in, ${row.program} is not found`], exit: 1, canApply: false, opensBrowser: false };
      return {
        lines: [`${row.id} mcp: would sign in again. ${row.name} opens a browser tab, and you sign in there`, `program change: ${row.id} mcp, would run: ${[program, ...row.login].join(" ")}`],
        exit: 0,
        canApply: true,
        opensBrowser: true,
      };
    }
    await deps.applyRecordedPath?.(ctx);
    const all = [];
    const exit = await run([...verbOf(choice), "--dry-run"], { ...baseDeps(), print: (line) => all.push(line) });
    const lines = fromTheCount(action, all);
    const changes = lines.some((line) => /^(?:change|program change): /.test(line));
    // `update` leaves out a file that it cannot write now, and changes the rest: its dry run says 3 for both. The verb
    // decides again, and it refuses by itself with nothing changed.
    const canApply =
      action === "fix-all" ? exit < 4 && /^problems: \d+, of which [1-9]\d* have a fix$/.test(lines[0] ?? "")
      : action === "undo" ? exit === 0 && !lines.some((line) => /^undo: nothing to do/.test(line))
      : changes && (exit === 0 || exit === 1 || (action === "update" && exit === 3));
    // Codex opens the sign-in of its MCP server when the entry is added (`mcpSignIn` in the catalog).
    const opensBrowser = SCREEN_HARNESSES.some((h) => h.mcpSignIn && lines.some((line) => line.startsWith(`program change: ${h.id} mcp, would run: `) && / mcp add /.test(line)));
    return { lines, all, exit, canApply, opensBrowser };
  }

  const busy = () => answer(409, { error: "busy", jobId: current, line: "change: refused, another change runs now" });

  async function plan(input) {
    const choice = choiceOf(input);
    if (!choice) return answer(400, { error: "request" });
    if (current !== null) return busy();
    const made = await preview(choice);
    const at = now();
    for (const [id, p] of plans) if (at - p.at > PLAN_AGE_MS) plans.delete(id);
    // With nothing to say yes to there is no plan: its lines say why, and no press can follow.
    const planId = made.canApply ? newId() : null;
    if (planId) plans.set(planId, { choice, at, lines: made.lines });
    // A program that starts can take minutes (a plugin install clones a repository), and a browser waits for a person.
    const canTakeMinutes = made.opensBrowser || made.lines.some((line) => line.startsWith("program change: "));
    return answer(200, { planId, lines: made.lines, opensBrowser: made.opensBrowser, canTakeMinutes, canApply: made.canApply, exit: made.exit });
  }

  // --- The job -------------------------------------------------------------

  const shownJob = (job) => ({ id: job.id, action: job.action, harness: job.harness, state: job.state, exit: job.exit, lines: job.lines, needsYou: stepsOf(job.lines) });

  /** Run the choice. Answers the exit code. THE ONE PLACE THAT WRITES `--yes`. */
  async function start(job, choice, confirmed) {
    // The commands of the plan, as its lines write them (`dryRunLines`, `undoChange`, the sign-in's own line).
    const planned = new Set(confirmed.map((line) => /^program change: .*?, would run: (.+)$/.exec(line)?.[1]).filter(Boolean));
    const programs = jobPrograms(job, ctx);
    // ONLY A COMMAND OF THE PLAN THAT THE PERSON SAW CHANGES SOMETHING (the final outside review, codex): the verb
    // plans again when it runs, and a lookup that failed only then put `plugin uninstall` in a run whose plan said
    // that the plugin stays. The guard is on the runner that the verb gets, the tool's own or an injected one. A read
    // is always free.
    const inPlan = (runner) => async (program, args, options) => {
      if (isRead(program, args, ctx.env, ctx.platform) || planned.has([program, ...args].join(" "))) return runner(program, args, options);
      job.offPlan.add(shortCommand(program, args));
      return { status: -1 };
    };
    const runProgram = inPlan(ctx.deps.runProgram ?? programs.runProgram);
    // The lines of the plan bind the files too, for a verb that plans one time. A fix runs several verbs, and each
    // one after the first plans on a computer that the fix before it changed: a size, a mode and an added entry can
    // differ there. A FILE AND A REMOVAL CANNOT: each one must be in the plan that the person confirmed (the release
    // review, codex: a check that found less only in the run took out hooks that no line named).
    const known = new Set(confirmed);
    const files = new Set(confirmed.map(fileOfLine).filter(Boolean));
    const taken = new Map();
    for (const line of confirmed) {
      const gone = takenOut(line);
      if (gone) taken.set(gone.what, Math.max(gone.count, taken.get(gone.what) ?? 0));
    }
    // Fewer entries than the plan named: an earlier fix took some out. More is a change that nobody confirmed.
    const inFix = (line) => {
      const file = fileOfLine(line);
      if (file) return files.has(file);
      const gone = takenOut(line);
      if (gone) return gone.count <= (taken.get(gone.what) ?? 0);
      return !/^(file|takes out|removes): /.test(line) || known.has(line);
    };
    const planGate = (lines) => lines.every(choice.action === "fix-all" ? inFix : (line) => known.has(line));
    const all = [];
    const print = (line) => {
      all.push(line);
      // The sign-in's own address, which only its listener and this job know: the stop answers it.
      const address = choice.action === "computer-sign-in" ? /open this address: (\S+)$/.exec(line)?.[1] : null;
      if (address) {
        job.signInAddress = address;
        if (job.stopping) refuseSignIn(address, ctx.origin);
      }
      job.lines = fromTheCount(choice.action, all, false);
    };
    // `stopRequested`: the verb can ask before its next part whether the person stopped the job.
    const own = { ...baseDeps(), runProgram, ...(ctx.deps.readProgram ? {} : { readProgram: programs.readProgram }), stopRequested: () => job.stopping, planGate, print };
    if (choice.action === "computer-sign-in") return run(["sign-in"], own);
    if (choice.action === "computer-sign-out") return run(["sign-out"], own);
    if (choice.action !== "sign-in-again") {
      const exit = await run([...verbOf(choice), "--yes"], own);
      job.lines = fromTheCount(choice.action, all);
      return exit;
    }
    const { row } = choice;
    const program = ctx.programPath(row.program);
    if (!program) {
      print(`${row.id} mcp: not signed in, ${row.program} is not found`);
      return 1;
    }
    const { status } = await runProgram(program, row.login, { timeout: LOGIN_TIMEOUT_MS });
    // What the program says, never "signed in": only a read of doctor can say that.
    if (status !== 0) print(`${row.id} mcp: not signed in, the program answered ${status < 0 ? "nothing" : `exit ${status}`}`);
    else {
      print(`${row.id} mcp: the program says that the sign-in is done`);
      print(`needs you: start a new session in ${row.name}`);
    }
    return status === 0 ? 0 : 1;
  }

  /** Doctor answers 1 while a step for the person is open. With no fix left, the fix did all that a program can do. */
  const fixesDone = (action, exit, lines) => action === "fix-all" && exit === 1 && /^problems: \d+, of which 0 have a fix$/.test(lines.filter((line) => /^problems: /.test(line)).at(-1) ?? "");

  async function apply(input) {
    const { planId, ...unknown } = input ?? {};
    if (typeof planId !== "string" || Object.keys(unknown).length) return answer(400, { error: "request" });
    if (current !== null) return busy();
    const made = plans.get(planId);
    plans.delete(planId);
    if (!made || now() - made.at > PLAN_AGE_MS) return answer(409, { error: "plan-old", line: "change: refused, the plan is more than 5 minutes old or was used. Look at the plan again" });
    // THE PLACE AND ITS JOB ARE THERE BEFORE THE SECOND DRY RUN, which takes as long as the slowest program. A second
    // press meets the place, and it gets the id of the job: so another tab can follow that job and stop it, and the end
    // of the server waits for it. The id came before the job, and each of the three met a job that was not there.
    const id = newId();
    let over = () => {};
    const job = { id, action: made.choice.action, harness: made.choice.row?.id ?? null, state: "running", exit: null, lines: [], children: new Set(), stopping: false, offPlan: new Set(), signInAddress: null, done: new Promise((done) => (over = () => done(null))) };
    jobs.set(id, job);
    current = id;
    for (const old of [...jobs.keys()].slice(0, -JOBS_KEPT)) jobs.delete(old);
    /** The job is over: only now the next change may start. */
    const end = (state, exit, ...lines) => {
      Object.assign(job, { state, exit, lines: [...job.lines, ...lines] });
      current = null;
      over();
    };
    const STOPPED = "change: stopped. No other program starts for it. What is done stays, and Undo can take it back";
    // A bug. No message: it could quote a file.
    const BUG = "passerjack: stopped by an unexpected error";
    let again;
    try {
      again = await preview(made.choice);
    } catch (err) {
      end("failed", 10, BUG);
      throw err;
    }
    // Nothing changed yet, so each of these two is an exit 3.
    if (job.stopping) {
      end("stopped", 3, STOPPED);
      return answer(200, { jobId: id });
    }
    if (!again.canApply || !sameLines(again.lines, made.lines)) {
      const line = "change: refused, the computer changed after the plan was made. Look at the plan again";
      end("failed", 3, line);
      return answer(409, { error: "plan-changed", line });
    }
    epoch += 1;
    void start(job, made.choice, again.all ?? again.lines)
      .catch(() => {
        job.lines = [...job.lines, BUG];
        return 10;
      })
      .then((exit) => {
        // The page reads the computer again.
        cached = null;
        epoch += 1;
        if (job.stopping) end("stopped", exit, STOPPED);
        else if (job.offPlan.size) end("failed", exit, ...[...job.offPlan].map((command) => `change: refused ${command}. It was not in the plan, because the computer changed. Look at the plan again`));
        else end(exit === 0 || fixesDone(job.action, exit, job.lines) ? "done" : "failed", exit);
      });
    return answer(200, { jobId: id });
  }

  function job(id) {
    const found = jobs.get(id);
    return found ? answer(200, shownJob(found)) : answer(404, { error: "not-found" });
  }

  function stop(id) {
    const found = jobs.get(id);
    if (!found) return answer(404, { error: "not-found" });
    if (found.state === "running" && !found.stopping) {
      found.stopping = true;
      endChildren(found);
      if (found.signInAddress) refuseSignIn(found.signInAddress, ctx.origin);
    }
    return answer(200, shownJob(found));
  }

  return {
    state,
    plan,
    apply,
    job,
    stop,
    busy: () => current !== null,
    /** The server stops: end the job's child, and wait a moment for the verb to write its record. */
    async close(waitMs = STOP_GRACE_MS + 1000) {
      const now_ = current === null ? null : jobs.get(current);
      if (!now_) return;
      stop(now_.id);
      await Promise.race([now_.done, new Promise((done) => setTimeout(done, waitMs).unref())]);
    },
  };
}
