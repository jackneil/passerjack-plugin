/**
 * THE LINK between the watcher and the plugin's hooks of ONE Claude Code
 * session (design `docs/plans/2026-11-25-agents-ui/design.html`, section 6).
 *
 * The watcher (a monitor) registers the session with PasserJack and knows its
 * session id; a hook (Stop, Notification, UserPromptSubmit) is a separate
 * short process that needs that id to post the turn's state. The watcher
 * writes the id to a small file; a hook of the same Claude Code session reads
 * it. The file holds the session id, the origin and the watcher's process id,
 * and NEVER a credential.
 *
 * THE KEY is `CLAUDE_PID`, the Claude Code process id. Both a monitor and a
 * hook carry it, with the same value. Measured on this machine on 2026-11-25
 * (Claude Code 2.1.332): `CLAUDE_CODE_SESSION_ID` is also in both, but `/clear`
 * gives the hooks a new one while the monitor keeps the old one, and the
 * monitor's `CLAUDE_PLUGIN_DATA` is another plugin's (the shell snapshot that
 * starts a monitor sets it), so neither can name the file.
 *
 * THE PLACE is a `sessions` folder beside the credentials file
 * (`credentialsPath`), 0700, each file 0600, written by a rename so a hook
 * never reads half a file. A hook that finds no file, or a file whose
 * watcher has exited, does nothing.
 *
 * THE REMOTE-ANSWER MARK (plugin 0.4.0, design
 * `docs/plans/2026-11-26-remote-permission/design.html`, D8): `remote` is
 * `remoteMark` (`credentials.mjs`) of the bearer that the watcher proved may
 * get the owner's answers to a permission prompt, or absent. The request hook
 * takes part only when the mark of its own bearer is this mark. A link of a
 * 0.3.0 watcher has no mark, so its hooks get no remote answers.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_ASK_QUESTIONS, OUTCOME_BY } from "./ask-core.mjs";
import { credentialsPath, removeJsonIfOwned, withLock, writeJsonAtomic } from "./credentials.mjs";
import { MAX_REQUEST_MARKS, TOOL_RE } from "./hook-core.mjs";
import { claudeKey } from "./watch-core.mjs";

export { claudeKey, MAX_REQUEST_MARKS };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A remote-answer mark: a sha256 in hex (`remoteMark`). */
const MARK_RE = /^[0-9a-f]{64}$/;

/** Link files older than this are a session that ended without saying so, and the watcher sweeps them. */
export const STALE_LINK_MS = 2 * 24 * 60 * 60 * 1000;

/** The folder of link files. */
export function linksDir(options) {
  return path.join(path.dirname(credentialsPath(options)), "sessions");
}

/** The link file of one Claude Code process. */
export function linkPath(dir, key) {
  return path.join(dir, `${key}.json`);
}

/** Read a small JSON file, or null. */
function readJson(file, maxChars = 4096) {
  try {
    const text = fs.readFileSync(file, "utf8");
    if (text.length > maxChars) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The watcher's side: say which PasserJack session this Claude Code process
 * holds. Never throws. Answers whether the link landed: a watcher whose link
 * could not be written registers with `waits: false` (watch.mjs), because
 * its hooks find no session and would never post the idle that releases a
 * held question push.
 *
 * `remote` is the remote-answer mark of the watcher's bearer, or null when
 * that bearer gets no remote answers (D8).
 *
 * `keeper` (0.7.0, #973i) says that the presence keeper wrote it (`watch.mjs
 * --keep`), not a monitor: a watcher that starts takes such a link over, and a
 * keeper never writes over a live process's link.
 *
 * @param {{ dir: string, key: string | null, sessionId: string, origin: string, watcherPid: number, remote?: string | null, keeper?: boolean }} link
 * @returns {boolean}
 */
export function writeLink({ dir, key, sessionId, origin, watcherPid, remote = null, keeper = false }) {
  if (!key || !UUID_RE.test(sessionId)) return false;
  const value = { v: 1, sessionId: sessionId.toLowerCase(), origin, watcherPid };
  if (typeof remote === "string" && MARK_RE.test(remote)) value.remote = remote;
  if (keeper === true) value.keeper = true;
  try {
    writeJsonAtomic(linkPath(dir, key), value);
    return true;
  } catch {
    // No link: the hooks do nothing, and the watch goes on.
    return false;
  }
}

/**
 * The watcher's side on the way out, or when it lost its session: remove the
 * link ONLY while it still names this watcher (`watcherPid`). Two watchers can
 * run in one Claude Code process (a plugin reload), and the one that exits
 * must not take away the other's link. Never throws. Synchronous, because it
 * runs in the process's `exit` handler.
 *
 * `removeJsonIfOwned` moves the file aside before it reads it, so a link
 * that the other watcher wrote between a read and a remove is never removed
 * (/dcr wave 2), and the other watcher's `tick` puts a link back within 3 s
 * if a hard link could not.
 *
 * @param {string} dir
 * @param {string | null} key
 * @param {number} watcherPid
 */
export function removeLink(dir, key, watcherPid) {
  if (!key) return;
  removeJsonIfOwned(linkPath(dir, key), (link) => Boolean(link) && /** @type {{ watcherPid?: unknown }} */ (link).watcherPid === watcherPid);
}

/**
 * Does a link of ANOTHER Claude Code process (another key) name this session,
 * with that Claude Code AND its watcher still running? Two terminals that
 * resume one Claude Code session (`claude --continue` while the first still
 * runs) derive the same presence `clientId` and would share one row, so both
 * would act on and ack one owner message (/dcr wave 2). The watcher that finds
 * one registers with a random `clientId` instead (`Presence` in watch.mjs).
 * With `lowerThan`, only the keys below it count: two terminals that started
 * in the same instant both see each other, and only the higher one moves.
 *
 * THE CLAUDE CODE MUST RUN TOO (the review of release 29): the key is that
 * process's id, and its keeper lives up to one guard tick (`KEEPER_TICK_MS`,
 * 3 s) after it exits. A `claude -p --continue` in that time took the dead
 * process's link for a second terminal and registered a NEW row, so the old
 * row kept its thread and the owner's unread message. The ender's look
 * (`sessionLinked`) still counts such a link: it marks nothing while a watcher
 * of the row runs.
 *
 * @param {string} dir
 * @param {string | null} key
 * @param {string} sessionId
 * @param {{ lowerThan?: string | null, alive?: (pid: number) => boolean }} [options]
 */
export function linkedElsewhere(dir, key, sessionId, { lowerThan = null, alive = processAlive } = {}) {
  if (!key || !UUID_RE.test(sessionId)) return false;
  return liveLinkNames(
    dir,
    sessionId,
    (other) => other !== key && (lowerThan === null || Number(other) < Number(lowerThan)) && alive(Number(other)),
    alive,
  );
}

/**
 * Does a live link of ANY Claude Code process of this computer name this
 * session? The ender's check before each mark (0.8.2, the review of
 * #1045i): `claude --continue` started just after the exit registers the SAME
 * row (`sessionClientId`), and a mark that lands after that registration
 * would stand on a live session until it registers again.
 *
 * With `except` (a Claude Code process id), the link of that process does not
 * count: the ender's look before a retry of a turn end (0.8.3, the review of
 * release 30) asks for a resume, and the keeper of the process that exited
 * outlives it by up to one guard tick.
 *
 * @param {string} dir
 * @param {string} sessionId
 * @param {(pid: number) => boolean} [alive]
 * @param {{ except?: number | string | null }} [options]
 */
export function sessionLinked(dir, sessionId, alive = processAlive, { except = null } = {}) {
  if (typeof sessionId !== "string" || !UUID_RE.test(sessionId)) return false;
  const skip = except === null || except === undefined ? null : String(except);
  return liveLinkNames(dir, sessionId, (key) => key !== skip, alive);
}

/** Whether a link file of a key that `accept` takes names `sessionId` with a running watcher. Never throws. */
function liveLinkNames(dir, sessionId, accept, alive) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  const wanted = sessionId.toLowerCase();
  for (const name of names) {
    const match = /^([0-9]+)\.json$/.exec(name);
    if (!match || !accept(match[1])) continue;
    const held = linkHolder(dir, match[1]);
    if (held && held.sessionId.toLowerCase() === wanted && alive(held.watcherPid)) return true;
  }
  return false;
}

/**
 * What the link file says now, with no check that its watcher runs: the
 * watcher's own check (`ensureLink` in watch.mjs) that its link is still
 * there. Null for no file or one that is not a link.
 */
export function linkHolder(dir, key) {
  if (!key) return null;
  const link = readJson(linkPath(dir, key));
  if (!link || link.v !== 1 || typeof link.sessionId !== "string" || !Number.isSafeInteger(link.watcherPid)) return null;
  return { sessionId: link.sessionId, watcherPid: link.watcherPid, remote: remoteOf(link), keeper: link.keeper === true };
}

/** A link's remote-answer mark, or null. */
function remoteOf(link) {
  return typeof link.remote === "string" && MARK_RE.test(link.remote) ? link.remote : null;
}

/** A Claude Code session id as the environment carries it: one short printable line. */
const CLAUDE_SESSION_RE = /^[A-Za-z0-9._:-]{8,200}$/;

/**
 * THE PRESENCE `clientId` OF ONE WATCH. With `CLAUDE_CODE_SESSION_ID` set
 * (Claude Code sets it for every process it starts: the transcript's id,
 * the same after a compaction and, by design, after a resume), the id is a
 * hash of that session, the origin and the sign-in (`signInIdentity`), shaped
 * as a uuid (version 8, RFC 9562), which is all the server asks of a
 * `clientId`. So a restarted or resumed Claude Code registers the SAME row,
 * and a message the owner sent to that row still reaches it; two watchers in
 * one Claude Code PROCESS (a plugin reload) share the row. From 0.8.2
 * (#1045i) a real exit MARKS the row ended (`runEnder` in `hook-core.mjs`),
 * which deletes nothing, and that registration of the same row clears the
 * mark. Two running processes on one session (a second terminal that resumed
 * it) must not share it: the later one finds the earlier one's live link
 * (`linkedElsewhere`: that Claude Code and its watcher both run) and
 * registers with a random id. A link of a Claude Code that exited is no
 * second terminal, so a resume at once after an exit gets the row back. The
 * sign-in is in the hash
 * because the server refuses (409) a `clientId` that another credential
 * registered: a new sign-in gets a new row. With no session id, a random
 * uuid, as before.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ origin: string, identity: string }} watch
 * @param {() => string} [random]
 */
export function sessionClientId(env, { origin, identity }, random = crypto.randomUUID) {
  const session = String(env?.CLAUDE_CODE_SESSION_ID ?? "").trim();
  if (!CLAUDE_SESSION_RE.test(session) || !identity) return random();
  const hex = crypto.createHash("sha256").update(`passerjack-presence\0${origin}\0${session}\0${identity}`).digest("hex").split("");
  hex[12] = "8";
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * The hook's side: the link of this Claude Code process, or null. The
 * watcher that wrote it must still be running (`alive`), so a file that a
 * crashed watcher left behind, or one from an earlier process that had the
 * same id, is never used.
 *
 * @param {string} dir
 * @param {string | null} key
 * @param {(pid: number) => boolean} alive
 */
export function readLink(dir, key, alive) {
  if (!key) return null;
  const link = readJson(linkPath(dir, key));
  if (!link || link.v !== 1 || typeof link.sessionId !== "string" || !UUID_RE.test(link.sessionId)) return null;
  if (typeof link.origin !== "string" || !Number.isSafeInteger(link.watcherPid)) return null;
  if (!alive(link.watcherPid)) return null;
  return { sessionId: link.sessionId, origin: link.origin, watcherPid: link.watcherPid, remote: remoteOf(link), keeper: link.keeper === true };
}

/**
 * THE KEEPER'S FILE (0.7.0, #973i): `<CLAUDE_PID>.keeper.json` beside the link,
 * `{ v: 1, pid }`, the one presence keeper (`watch.mjs --keep`) of this Claude
 * Code process. The keeper claims it under its lock at start and leaves when a
 * live other keeper holds it, so two hooks that both start one end with one
 * keeper. No credential, no text.
 */
export function keeperPath(dir, key) {
  return path.join(dir, `${key}.keeper.json`);
}

/**
 * The keeper's side: claim the file for `pid`. Answers false when a live other
 * keeper holds it (this one leaves), or when the lock or the write failed.
 * Never throws.
 *
 * @param {string} dir
 * @param {string | null} key
 * @param {number} pid
 * @param {(pid: number) => boolean} [alive]
 */
export async function claimKeeper(dir, key, pid, alive = processAlive) {
  if (!key) return false;
  const file = keeperPath(dir, key);
  try {
    return await withLock(
      file,
      async () => {
        const held = readJson(file);
        if (held && held.v === 1 && Number.isSafeInteger(held.pid) && held.pid !== pid && alive(held.pid)) return false;
        writeJsonAtomic(file, { v: 1, pid });
        return true;
      },
      { staleMs: HOOK_LOCK_STALE_MS, waitMs: HOOK_LOCK_WAIT_MS },
    );
  } catch {
    return false;
  }
}

/** The hooks' side: the pid of this Claude Code process's live keeper, or null. Never throws. */
export function liveKeeper(dir, key, alive = processAlive) {
  if (!key) return null;
  const held = readJson(keeperPath(dir, key));
  return held && held.v === 1 && Number.isSafeInteger(held.pid) && held.pid > 0 && alive(held.pid) ? held.pid : null;
}

/** The keeper's way out: remove the file only while it names `pid`. Synchronous, for an `exit` handler. Never throws. */
export function releaseKeeper(dir, key, pid) {
  if (!key) return;
  removeJsonIfOwned(keeperPath(dir, key), (held) => Boolean(held) && /** @type {{ pid?: unknown }} */ (held).pid === pid);
}

/** Whether a process id names a running process. */
export function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it runs, as another user. Anything else: it does not.
    return Boolean(err && err.code === "EPERM");
  }
}

/**
 * THE HOOKS' OWN STATE of one Claude Code process, `<CLAUDE_PID>.hooks.json`
 * beside the link (design section 6; dcr wave 1 P4 and P5). The hooks write
 * it, under its lock, and the watcher never does, so a relink cannot wipe it.
 * No credential, no text: a counter, one mark and the live request hooks.
 *   - `turn`: bumped by every prompt and every session start (a `/clear`, a
 *     resume, a compaction). A Stop waiter posts `idle` only when it did not
 *     move during its minute, so a late `idle` never overwrites `working`.
 *   - `requestTurn` (0.4.0, /dcr wave 1 finding 56): the request hooks' own
 *     counter. ONLY a prompt that the person typed and a session start that
 *     is not a compaction (`startup`, `resume`, `clear`) bump it. A turn that
 *     a monitor line starts (an owner message, a tagged item) and a
 *     compaction say nothing about a prompt that is up, so they leave a
 *     waiting request hook alone.
 *   - `pending`: the permission prompt that the Notification waiter watches,
 *     `{ n, at, tool, toolUseId, posted }`, or null. A finished tool, a
 *     prompt, a Stop or a session start clears it; the waiter of mark `n`
 *     posts only while it is still the mark.
 *   - `requests` (0.4.0): one entry per running PermissionRequest hook,
 *     `{ n, pid, toolUseId, call, accepted }`. `accepted` says that the server
 *     took its request row, so that hook (and not the Notification waiter)
 *     asks for the push. `call` is a sha256 of the call's tool name and input
 *     (`callDigest` in `hook-core.mjs`), never the input itself. A finished
 *     tool clears the entry of its call: by `toolUseId`, and for an entry with
 *     no id, by `call` (the finished call's name and input, one entry for
 *     each finished call). A typed prompt, a session start that is not a
 *     compaction, and a Stop with no live background work clear them all:
 *     the hook reads a missing entry as "answered at the terminal". Several
 *     entries can be
 *     open at once, one per prompt, so one prompt never closes another's
 *     row. An entry of a hook that no longer runs is dropped at the next
 *     request hook's write. The request key of a permission prompt is never
 *     here: it stays in the hook's memory.
 *   - A QUESTION's entry (0.6.0, `ask: true`, `AskUserQuestion`) has more
 *     fields, because another process can have to close its row: the request
 *     hook printed the answer and left, or SIGTERM stopped it. `key` is the
 *     request key, from the server's accept. It names one request of one
 *     session and needs the bearer, and the file is 0600, beside the sign-in
 *     that can read more. `twin` says that two open questions have one digest.
 *     `handed` (`decisionId`, the digest of the printed answers, the time) is
 *     written before the print: from then on, the process that sees the end of
 *     the call posts the close. `outcome` (`word`, `picks`, `at`) is what ended
 *     the question. `posted` (`word`, `at`) is a close with a word that a later
 *     proof can replace. `picks` are option numbers, and `own: true` says only
 *     that own words were given. NO TEXT: no question, no label, no answer.
 *   - `calls` (0.6.0): the open question calls that PreToolUse saw,
 *     `{ id, call, at, n }`. PermissionRequest has no `tool_use_id`, so the
 *     request hook with the same digest takes one (`n` is its entry). One goes
 *     with its entry, at the end of its call, and at a typed prompt.
 *   - `keeperAt` (0.7.0, #973i): when a hook last started the presence keeper
 *     (`watch.mjs --keep`), or null. A hook starts one at most once in
 *     `KEEPER_RESPAWN_MS` (`ensureKeeper` in `hook-core.mjs`).
 *   - `progress` (0.7.0, #974i): `{ path, at }`, the transcript of the session
 *     and the byte offset up to which its text blocks were sent as progress
 *     notes. The path is a file name, never a text of the transcript; `at`
 *     moves only under the lock, so two hooks never send one block twice.
 *   - `released` (0.6.0): the prompts that the owner sent back to the computer
 *     ("Show it in Claude Code"), `{ key, toolUseId, call }`. The request row is
 *     closed on the server, so `key` can only say that the dialog got its
 *     answer. One goes at the end of its call, at a Stop with no live agent and
 *     at a typed prompt.
 *   - `endedAt` (0.8.1, the review of #1059i): the start time of the Stop hook
 *     that posts `turn_ended`, or null. The first tool batch of the MAIN agent
 *     that started after it proves that the turn went on (a Stop hook's block),
 *     posts `machine_turn` and sets it to null (`turnWentOn` in
 *     `hook-core.mjs`). A prompt sets it to null too: its own post says that
 *     the session works.
 *   - `row` (0.8.2, the review of #1045i): `{ sessionId, origin, watcherPid }`
 *     of the live link that a hook of this process saw last (a session start,
 *     a prompt, each end of a turn; `noteRow` in `hook-core.mjs`), or null. It
 *     is what the SessionEnd hook marks ended when the link is gone: Claude Code
 *     stops the monitor about 1.4 s BEFORE it runs SessionEnd, and the watcher
 *     removes its link on its way out (walked on Claude Code 2.1.346 and
 *     2.1.334). A session start of a NEW session (`startup`, `resume`, and
 *     from 0.8.3 `fork`) sets it to null first, so a file of an older process
 *     with the same id names nothing. Ids, an address and a process id: no
 *     credential, no text.
 *   - `endPostedAt` (0.8.3, #1087i): the time before which every end of a
 *     turn counts as sent, or null. A session start `startup`, `resume` or
 *     `fork` writes the floor (`turnEndFloor` in `hook-core.mjs`): null for a
 *     new session, else the time of the last turn end in the transcript at
 *     that start (an older process's), so a fast reply of this process still
 *     counts when the async start hook runs late. Each end of a turn whose `turn_ended` landed (a
 *     2xx) moves it up to that hook's start time. The SessionEnd hook and the
 *     ender post a turn end that the transcript shows only when its line is
 *     newer (`exitTurnEnd`, `turnEndLanded` in `hook-core.mjs`): a headless
 *     run kills the async Stop hook before it starts. A time, no text.
 */
export function hookStatePath(dir, key) {
  return path.join(dir, `${key}.hooks.json`);
}

/**
 * @typedef {{ n: number, at: number, tool: string | null, toolUseId: string | null, posted: boolean }} PermissionMark
 * @typedef {{ o: number[], own: boolean }[]} ReportedPicks
 * @typedef {{ word: string, picks: ReportedPicks | null, at: number }} QuestionOutcome
 * @typedef {{ ask: true, key: string | null, twin: boolean, handed: { decisionId: string, hash: string, at: number } | null, outcome: QuestionOutcome | null, posted: { word: string, at: number } | null }} QuestionFields
 * @typedef {{ n: number, pid: number, toolUseId: string | null, call: string | null, accepted: boolean } & Partial<QuestionFields>} RequestMark
 * @typedef {{ id: string, call: string, at: number, n: number | null }} CallMark
 * @typedef {{ pid: number, n: number }} ShellClaim
 * @typedef {{ key: string, toolUseId: string | null, call: string | null }} ReleasedMark
 * @typedef {{ path: string, at: number }} ProgressMark
 * @typedef {{ sessionId: string, origin: string, watcherPid: number }} HeldRow
 * @typedef {{ v: 1, turn: number, requestTurn: number, marks: number, pending: PermissionMark | null, requests: RequestMark[], claims: ShellClaim[], calls: CallMark[], released: ReleasedMark[], keeperAt: number | null, progress: ProgressMark | null, makerAskedAt: number | null, endedAt: number | null, endPostedAt: number | null, row: HeldRow | null }} HookState
 */

/**
 * A new hooks' state.
 *
 * @returns {HookState}
 */
export function newHookState() {
  return { v: 1, turn: 0, requestTurn: 0, marks: 0, pending: null, requests: [], claims: [], calls: [], released: [], keeperAt: null, progress: null, makerAskedAt: null, endedAt: null, endPostedAt: null, row: null };
}

/**
 * The longest origin that `row` keeps: a scheme, a host name of at most 253
 * characters (DNS) and a port fit in 300. A longer one is no origin.
 */
export const MAX_ROW_ORIGIN_CHARS = 300;

/** The longest transcript path that the state keeps (a path past it gets no progress notes). */
export const MAX_TRANSCRIPT_PATH_CHARS = 4096;

/**
 * The longest hooks' state file that is read. A file over it reads as a NEW
 * state, which resets the turn counter and loses each entry, so the bound must
 * hold the fullest state that the hooks write: `MAX_REQUEST_MARKS` question
 * entries with each field at its longest, and as many calls, claims and
 * released prompts, are under 60,000 characters (pinned by the hooks test). It was 16,384 until
 * 0.6.0, when an entry had no question fields.
 */
export const HOOK_STATE_MAX_CHARS = 65_536;
/** The most option numbers of one pick that the state keeps (Claude Code's own schema has four options). */
const MAX_PICKED_OPTIONS = 32;

const TOOL_USE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
/** A call digest: a lowercase sha256 in hex. */
const CALL_DIGEST_RE = /^[0-9a-f]{64}$/;

/** The picks of an outcome, or null when one of them is not a pick. */
function parsePicks(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_ASK_QUESTIONS) return null;
  const picks = raw.map((pick) =>
    pick &&
    typeof pick.own === "boolean" &&
    Array.isArray(pick.o) &&
    pick.o.length <= MAX_PICKED_OPTIONS &&
    pick.o.every((n) => Number.isSafeInteger(n) && n >= 0 && n < 100_000)
      ? { o: [...pick.o], own: pick.own }
      : null,
  );
  return picks.every((pick) => pick !== null) ? picks : null;
}

/** A word of the close with its time, or null: only a word that a hook can report. */
function parseWord(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.word !== "string" || !Object.hasOwn(OUTCOME_BY, raw.word)) return null;
  return Number.isFinite(raw.at) ? { word: raw.word, at: raw.at } : null;
}

/**
 * The fields that only a question's entry has.
 *
 * @returns {QuestionFields}
 */
function questionFields(r) {
  const handed = r.handed;
  const outcome = parseWord(r.outcome);
  return {
    ask: true,
    key: typeof r.key === "string" && UUID_RE.test(r.key) ? r.key : null,
    twin: r.twin === true,
    handed:
      handed && typeof handed === "object" && UUID_RE.test(String(handed.decisionId)) && CALL_DIGEST_RE.test(String(handed.hash)) && Number.isFinite(handed.at)
        ? { decisionId: String(handed.decisionId), hash: String(handed.hash), at: handed.at }
        : null,
    outcome: outcome && { word: outcome.word, picks: parsePicks(r.outcome.picks), at: outcome.at },
    posted: parseWord(r.posted),
  };
}

/**
 * A parsed hooks' state, repaired field by field.
 *
 * @param {any} value
 * @returns {HookState}
 */
export function parseHookState(value) {
  const out = newHookState();
  if (!value || typeof value !== "object" || value.v !== 1) return out;
  if (Number.isSafeInteger(value.turn) && value.turn >= 0) out.turn = value.turn;
  if (Number.isSafeInteger(value.requestTurn) && value.requestTurn >= 0) out.requestTurn = value.requestTurn;
  if (Number.isSafeInteger(value.marks) && value.marks >= 0) out.marks = value.marks;
  const p = value.pending;
  if (p && typeof p === "object" && Number.isSafeInteger(p.n) && Number.isFinite(p.at)) {
    out.pending = {
      n: p.n,
      at: p.at,
      tool: typeof p.tool === "string" && TOOL_RE.test(p.tool) ? p.tool : null,
      toolUseId: typeof p.toolUseId === "string" && TOOL_USE_ID_RE.test(p.toolUseId) ? p.toolUseId : null,
      posted: p.posted === true,
    };
  }
  if (Array.isArray(value.requests)) {
    for (const r of value.requests) {
      if (out.requests.length >= MAX_REQUEST_MARKS) break;
      if (!r || typeof r !== "object" || !Number.isSafeInteger(r.n) || !Number.isSafeInteger(r.pid) || r.pid <= 0) continue;
      out.requests.push({
        n: r.n,
        pid: r.pid,
        toolUseId: typeof r.toolUseId === "string" && TOOL_USE_ID_RE.test(r.toolUseId) ? r.toolUseId : null,
        call: typeof r.call === "string" && CALL_DIGEST_RE.test(r.call) ? r.call : null,
        accepted: r.accepted === true,
        ...(r.ask === true ? questionFields(r) : {}),
      });
    }
  }
  if (Array.isArray(value.claims)) {
    for (const c of value.claims) {
      if (out.claims.length >= MAX_REQUEST_MARKS) break;
      if (!c || typeof c !== "object" || !Number.isSafeInteger(c.pid) || c.pid <= 0 || !Number.isSafeInteger(c.n)) continue;
      out.claims.push({ pid: c.pid, n: c.n });
    }
  }
  if (Array.isArray(value.calls)) {
    for (const c of value.calls) {
      if (out.calls.length >= MAX_REQUEST_MARKS) break;
      if (!c || typeof c !== "object" || typeof c.id !== "string" || !TOOL_USE_ID_RE.test(c.id)) continue;
      if (typeof c.call !== "string" || !CALL_DIGEST_RE.test(c.call) || !Number.isFinite(c.at)) continue;
      out.calls.push({ id: c.id, call: c.call, at: c.at, n: Number.isSafeInteger(c.n) ? c.n : null });
    }
  }
  if (Number.isFinite(value.keeperAt) && value.keeperAt >= 0) out.keeperAt = value.keeperAt;
  // When the maker hook last asked for the session id in auto mode (0.8.0, #1039i).
  if (Number.isFinite(value.makerAskedAt) && value.makerAskedAt >= 0) out.makerAskedAt = value.makerAskedAt;
  // The Stop whose turn_ended no tool batch answered yet (0.8.1, the review of #1059i).
  if (Number.isSafeInteger(value.endedAt) && value.endedAt >= 0) out.endedAt = value.endedAt;
  // The start of the last turn end whose turn_ended landed (0.8.3, #1087i, `exitTurnEnd`).
  if (Number.isSafeInteger(value.endPostedAt) && value.endPostedAt >= 0) out.endPostedAt = value.endPostedAt;
  // The row that SessionEnd ends when the link is gone (0.8.2, the review of #1045i).
  const h = value.row;
  if (
    h &&
    typeof h === "object" &&
    typeof h.sessionId === "string" &&
    UUID_RE.test(h.sessionId) &&
    typeof h.origin === "string" &&
    h.origin.length <= MAX_ROW_ORIGIN_CHARS &&
    /^https?:\/\/[^\s/]+$/i.test(h.origin) &&
    Number.isSafeInteger(h.watcherPid) &&
    h.watcherPid > 0
  ) {
    out.row = { sessionId: h.sessionId.toLowerCase(), origin: h.origin, watcherPid: h.watcherPid };
  }
  const g = value.progress;
  if (
    g &&
    typeof g === "object" &&
    typeof g.path === "string" &&
    g.path.length > 0 &&
    g.path.length <= MAX_TRANSCRIPT_PATH_CHARS &&
    Number.isSafeInteger(g.at) &&
    g.at >= 0
  ) {
    out.progress = { path: g.path, at: g.at };
  }
  if (Array.isArray(value.released)) {
    for (const r of value.released) {
      if (out.released.length >= MAX_REQUEST_MARKS) break;
      if (!r || typeof r !== "object" || typeof r.key !== "string" || !UUID_RE.test(r.key)) continue;
      out.released.push({
        key: r.key,
        toolUseId: typeof r.toolUseId === "string" && TOOL_USE_ID_RE.test(r.toolUseId) ? r.toolUseId : null,
        call: typeof r.call === "string" && CALL_DIGEST_RE.test(r.call) ? r.call : null,
      });
    }
  }
  return out;
}

/** The hooks' state of this Claude Code process, or null with no key. Never throws. */
export function readHookState(dir, key) {
  if (!key) return null;
  return parseHookState(readJson(hookStatePath(dir, key), HOOK_STATE_MAX_CHARS));
}

/** The longest a hook waits for the state's lock; a lock older than this much more is a dead hook's. */
const HOOK_LOCK_WAIT_MS = 3000;
const HOOK_LOCK_STALE_MS = 10_000;

/**
 * Change the hooks' state under its lock: `fn` changes the state in place and
 * answers what the caller gets. Null with no key, or when the lock or the
 * write failed (a hook then does nothing). Never throws. `waitMs` is for the
 * one caller with less time than that: a hook that SIGTERM stops.
 *
 * @template T
 * @param {string} dir
 * @param {string | null} key
 * @param {(state: HookState) => T} fn
 * @param {{ waitMs?: number }} [options]
 * @returns {Promise<T | null>}
 */
export async function updateHookState(dir, key, fn, { waitMs = HOOK_LOCK_WAIT_MS } = {}) {
  if (!key) return null;
  const file = hookStatePath(dir, key);
  try {
    return await withLock(
      file,
      async () => {
        const state = parseHookState(readJson(file, HOOK_STATE_MAX_CHARS));
        const out = fn(state);
        writeJsonAtomic(file, state);
        return out;
      },
      { staleMs: HOOK_LOCK_STALE_MS, waitMs },
    );
  } catch {
    return null;
  }
}

/** A version as Claude Code writes it in its session file. */
const CLAUDE_VERSION_RE = /^[0-9A-Za-z.+-]{1,40}$/;
/** The longest session file of Claude Code that is read. */
const CLAUDE_SESSION_MAX_CHARS = 262_144;

/**
 * CLAUDE CODE'S OWN FILE of a running session, `sessions/<pid>.json` in its
 * settings folder: `~/.claude`, or `CLAUDE_CONFIG_DIR` when that is an
 * absolute path (read from the vendor's documents, not walked). Two facts are
 * taken: that the file is there (it goes 15 to 36 ms before the hooks of an
 * ending session get SIGTERM, and Esc leaves it), and `version`. The hook's
 * parent is that process, and `CLAUDE_PID` is its id (walked on 2.1.332 and
 * 2.1.335). Null when there is no such file. Never throws, and no other field
 * of the file leaves this function.
 *
 * @param {string | null} key
 * @param {Record<string, string | undefined>} env
 * @param {string} [home]
 * @returns {{ version: string | null } | null}
 */
export function readClaudeSession(key, env, home = os.homedir()) {
  if (!key) return null;
  const named = env?.CLAUDE_CONFIG_DIR ?? "";
  const folder = path.isAbsolute(named) ? named : path.join(home, ".claude");
  const file = path.join(folder, "sessions", `${key}.json`);
  // "There" is the file, not its text: a read in the middle of a write must not look like an ended session.
  if (!fs.existsSync(file)) return null;
  const version = readJson(file, CLAUDE_SESSION_MAX_CHARS)?.version;
  return { version: typeof version === "string" && CLAUDE_VERSION_RE.test(version) ? version : null };
}

/**
 * THE VERSIONS OF CLAUDE CODE THAT REFUSED AN ANSWER, `answers-off.json`
 * beside the links, for each session of this computer. Only a version that was
 * not walked goes in (`claudeWalked`), so a plugin release with a new walk
 * takes it out of use. The newest `MAX_ANSWERS_OFF` are kept.
 */
export function answersOffPath(dir) {
  return path.join(dir, "answers-off.json");
}
const MAX_ANSWERS_OFF = 32;

/**
 * @param {string} dir
 * @returns {string[]}
 */
export function readAnswersOff(dir) {
  const off = readJson(answersOffPath(dir));
  return Array.isArray(off?.versions) ? off.versions.filter((v) => typeof v === "string" && CLAUDE_VERSION_RE.test(v)).slice(-MAX_ANSWERS_OFF) : [];
}

/**
 * Put one version in that file. Answers whether it is there now. Never throws.
 *
 * @param {string} dir
 * @param {string} version
 */
export async function addAnswersOff(dir, version) {
  try {
    return await withLock(
      answersOffPath(dir),
      async () => {
        const versions = [...readAnswersOff(dir).filter((v) => v !== version), version].slice(-MAX_ANSWERS_OFF);
        writeJsonAtomic(answersOffPath(dir), { v: 1, versions });
        return true;
      },
      { staleMs: HOOK_LOCK_STALE_MS, waitMs: HOOK_LOCK_WAIT_MS },
    );
  } catch {
    return false;
  }
}

/**
 * THE FILES THAT `sweepLinks` OWNS in the sessions folder, by name: a link,
 * the hooks' state or a keeper of one Claude Code process, and a temporary or
 * lock file. The tool's doctor counts its leftovers with this same test
 * (`staleLinks`), so it never counts a file that its fix does not remove.
 * Never one of the other files of the folder: `helper.json` (the helper's
 * secret), `listen-<holder>.json` (the watcher's cursor, which
 * `sweepListenState` in `watch.mjs` sweeps by its own age) and
 * `answers-off.json`. Doctor 1.0.0 counted every old `.json` file there, and
 * its fix could not remove those three, so doctor answered 1 on each computer.
 *
 * @param {string} name
 */
export function sweptLinkName(name) {
  return /^[0-9]+\.(hooks\.|keeper\.)?json$/.test(name) || name.endsWith(".tmp") || name.endsWith(".lock");
}

/** Call `fn(file)` for each file of `dir` that `sweptLinkName` names, older than `STALE_LINK_MS`. Never throws. */
function eachStaleLink(dir, now, fn) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!sweptLinkName(name)) continue;
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > STALE_LINK_MS) fn(file);
    } catch {
      // Raced with its owner, or not ours.
    }
  }
}

/** The files that `sweepLinks` removes now, and nothing else. Never throws. */
export function staleLinks(dir, now = Date.now()) {
  const files = [];
  eachStaleLink(dir, now, (file) => files.push(file));
  return files;
}

/**
 * The watcher's start, and the tool's doctor --fix: remove the files of
 * `staleLinks`. Answers the paths that it removed. Never throws.
 */
export function sweepLinks(dir, now = Date.now()) {
  const removed = [];
  eachStaleLink(dir, now, (file) => {
    fs.rmSync(file, { force: true });
    removed.push(file);
  });
  return removed;
}

/** The chunk that `readTranscriptLines` reads at a time. */
const TRANSCRIPT_CHUNK_BYTES = 1024 * 1024;
/** A line longer than this whose start names no assistant record is passed over, not held (a tool's result can be many megabytes). */
const TRANSCRIPT_LINE_PROBE_BYTES = 64 * 1024;
/** How much of a long line's start is read for that test. */
const TRANSCRIPT_LINE_HEAD_BYTES = 2048;
/** Every assistant record carries this near its start (`message.role`), and no other record does. */
const ASSISTANT_ROLE = '"role":"assistant"';

/**
 * THE TRANSCRIPT FROM A BYTE OFFSET (0.7.0, #974i, the progress notes of
 * `runProgress` in `hook-core.mjs`): the whole lines from `from` to the last
 * newline of the file, read in chunks, and `end`, the offset after that
 * newline (a line that is still being written stays for the next read). NO CAP
 * on the range: it can hold megabytes of tool results, and a cut would drop
 * notes in silence. Only the lines of an assistant record are kept, and a long
 * line whose start names no assistant record is passed over without being
 * held. A `from` past the end (a file that shrank) answers no line and the
 * file's size. Null when the file cannot be read. Never throws.
 *
 * @param {string} file
 * @param {number} from
 * @returns {{ lines: string[], end: number } | null}
 */
export function readTranscriptLines(file, from) {
  let handle = null;
  try {
    handle = fs.openSync(file, "r");
    const { size } = fs.fstatSync(handle);
    if (from >= size) return { lines: [], end: size };
    const lines = [];
    const chunk = Buffer.alloc(TRANSCRIPT_CHUNK_BYTES);
    /** The pieces of the line that is being read, and their length. */
    let current = [];
    let currentBytes = 0;
    let skipping = false;
    /** The current line was long enough to be tested once, and it is an assistant's. */
    let probed = false;
    let pos = from;
    let end = from;
    const keep = (piece) => {
      if (skipping || piece.length === 0) return;
      current.push(Buffer.from(piece));
      currentBytes += piece.length;
      if (!probed && currentBytes > TRANSCRIPT_LINE_PROBE_BYTES) {
        probed = true;
        const head = Buffer.concat(current).subarray(0, TRANSCRIPT_LINE_HEAD_BYTES).toString("utf8");
        if (!head.includes(ASSISTANT_ROLE)) {
          skipping = true;
          current = [];
          currentBytes = 0;
        }
      }
    };
    while (pos < size) {
      const n = fs.readSync(handle, chunk, 0, Math.min(chunk.length, size - pos), pos);
      if (n <= 0) break;
      let start = 0;
      for (let nl = chunk.indexOf(0x0a, start); nl !== -1 && nl < n; nl = chunk.indexOf(0x0a, start)) {
        keep(chunk.subarray(start, nl));
        if (!skipping && currentBytes > 0) {
          const line = Buffer.concat(current).toString("utf8");
          if (line.includes(ASSISTANT_ROLE)) lines.push(line);
        }
        current = [];
        currentBytes = 0;
        skipping = false;
        probed = false;
        start = nl + 1;
        end = pos + start;
      }
      keep(chunk.subarray(start, n));
      pos += n;
    }
    return { lines, end };
  } catch {
    return null;
  } finally {
    if (handle !== null) {
      try {
        fs.closeSync(handle);
      } catch {
        // Closed already.
      }
    }
  }
}
