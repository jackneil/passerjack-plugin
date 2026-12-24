/**
 * THE CHANGE RECORDS OF THE `passerjack` TOOL (design section 5): every
 * change to another program's file, its backup and its undo.
 *
 * A CHANGE RECORD is a folder `<PasserJack folder>/changes/<id>/`, never
 * beside the target (a backup in a program's own folder is a file of that
 * program, and a project file's backup would go into `git add -A`). It holds
 * `change.json` (no secret: paths, sha256 values, sizes, modes, states) and
 * one `<n>.before` file with the exact bytes of each file that existed
 * before. Both are 0600 in a 0700 folder: the bytes are copies of other
 * programs' settings, which can hold keys. NOTHING DELETES A RECORD unless
 * the person names it (`removeChanges`): an automatic limit would delete the
 * oldest record, which is the copy of the file before PasserJack ever
 * changed it (D3, D13).
 *
 * THE ORDER OF ONE FILE CHANGE (5.2) is the contract, and `applyChange`
 * keeps it: (1) the tool's lock for the file (`locks/<sha256 of the real
 * path>.lock`, `withLock` of `bin/credentials.mjs`, the one copy of the lock
 * code); (2) the real path, so a link stays a link; (3) a file that the
 * person cannot write or that another user owns is refused; (4) a file that
 * its program writes while it runs is refused while that program runs; (5)
 * the bytes and their sha256 (bytes that are not UTF-8 are refused: the
 * engine reads text, and a write would change them); (6) the new bytes, and
 * the engine's own check of them. Steps 3 and 4 refuse only a part that
 * step 6 gives bytes to write (`prepareFile`, M64 CONFIRM-01): a part with
 * nothing to do is "nothing" while its program runs or its file is
 * read-only. (7) the record, `writing`, with the facts
 * of the new bytes; (8) a temporary file beside the target; (9) the target
 * read again and compared, so a save by another writer stops the run; (10)
 * the rename. On Windows a rename that another program's open file refuses
 * is tried again for up to `RENAME_RETRY_BUDGET_MS`, and steps 9 and 10 run
 * again for EACH try: a save during the wait stops the run, and the rename
 * never lands over a write that the tool did not compare. (11) the file read
 * back, `applied`; (12) after the lock, one more read a moment later, which
 * finds a program that wrote its own copy over the change. A refusal before
 * any part is applied changes nothing and answers exit 3; a stop after a
 * part was applied answers exit 1.
 *
 * UNDO restores the exact bytes through the same order, and refuses the
 * whole undo when any file of the record changed after the change (5.3).
 * The undo is a record too, so undoing it applies the change again. A
 * program change (`claude mcp add`) is undone by the program's own inverse
 * command, first.
 *
 * Nothing here prints a line of a file. The answer of each function is
 * `{ code, lines }`: fixed words, paths, sizes and modes only.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { LOCK_STALE_MS, RENAME_RETRY_BUDGET_MS, withLock, writeJsonAtomic } from "../bin/credentials.mjs";

const require = createRequire(import.meta.url);
const { SetupStop, roundTrips, stop } = require("./files.cjs");
const { identityOf } = require("./targets.cjs");

const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/** Windows refuses a read, a rename or a removal of a file that another process holds open, for a moment. */
const heldOn = (platform, err) => platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(err?.code);

/** A wait that blocks without a busy loop (as `renameWithRetry` in `bin/credentials.mjs`). */
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, Math.floor(ms)));

const HELD = Symbol("held");

/** The bytes of `file`, null when there is none, or `HELD` when Windows refuses the read for a moment. */
function readOrHeld(file, platform) {
  try {
    return readMaybe(file);
  } catch (err) {
    if (heldOn(platform, err)) return HELD;
    throw err;
  }
}

/** The PasserJack folder of a home folder: the folder of the credentials file (`credentialsPath`). */
export function passerjackFolder({ home, platform }) {
  return platform === "win32" ? path.win32.join(home, "AppData", "Local", "PasserJack") : path.posix.join(home, ".config", "passerjack");
}

export const changesDir = (base) => path.join(base, "changes");
export const locksDir = (base) => path.join(base, "locks");

/** How long the tool waits for its own lock of a file before it refuses. */
export const FILE_LOCK_WAIT_MS = 3000;

/** How long after a write the tool reads the file once more (5.2 step 12). */
export const SETTLE_MS = 2000;

const ID_RE = /^\d{8}T\d{6}Z-[a-z0-9-]{1,40}-[a-z]{1,10}-[0-9a-f]{6}$/;

let orderCounter = 0;

/**
 * The order of a new record: milliseconds, then a counter, so that two
 * records of one second (an undo and the next change) sort by time and not
 * by the words of their ids.
 */
function nextOrder(now) {
  orderCounter = (orderCounter + 1) % 1000;
  return now.getTime() * 1000 + orderCounter;
}

/** A new record id: `<UTC stamp>-<harness>-<command>-<6 hex>`. It sorts by time and a person can read it. */
export function newChangeId(harness, command, now = new Date(), random = () => crypto.randomBytes(3).toString("hex")) {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return `${stamp}-${harness}-${command}-${random()}`;
}

/** A real path for `file`: the file a link points to, or the real folder and the name of a file that is not there yet. */
export function realPathOf(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    } catch {
      return path.resolve(file);
    }
  }
}

function makePrivateDir(dir, platform) {
  const made = fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform !== "win32" && made !== undefined) fs.chmodSync(dir, 0o700);
}

/** Write `bytes` as a new private file (O_EXCL, 0600, flushed). */
function writeNewPrivate(file, bytes) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function readMaybe(file) {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

/** The facts of a file's bytes that a record keeps: never the bytes themselves. */
function factsOf(bytes, mode) {
  const text = bytes.toString("utf8");
  const nl = text.indexOf("\n");
  return {
    sha: sha(bytes),
    size: bytes.length,
    mode: mode ?? null,
    eol: nl > 0 && text[nl - 1] === "\r" ? "crlf" : "lf",
    bom: text.charCodeAt(0) === 0xfeff,
  };
}

const modeText = (mode) => (mode === null || mode === undefined ? "none" : `0${(mode & 0o777).toString(8)}`);

/** The record's `change.json`, written atomically and privately. */
function saveRecord(dir, record, platform) {
  writeJsonAtomic(path.join(dir, "change.json"), record, { platform, indent: 2 });
}

/** Every record, oldest first. A folder whose `change.json` does not read is listed as `unreadable`. */
export function listChanges(base) {
  const dir = changesDir(base);
  let names;
  try {
    names = fs.readdirSync(dir).filter((name) => ID_RE.test(name)).sort();
  } catch {
    return [];
  }
  const all = names.map((id) => {
    const folder = path.join(dir, id);
    let size = 0;
    try {
      for (const name of fs.readdirSync(folder)) size += fs.statSync(path.join(folder, name)).size;
    } catch {
      // Counted as far as it reads.
    }
    try {
      const record = JSON.parse(fs.readFileSync(path.join(folder, "change.json"), "utf8"));
      return { ...record, id, size, folder };
    } catch {
      return { id, state: "unreadable", parts: [], size, folder };
    }
  });
  const orderOf = (r) => (typeof r.order === "number" ? r.order : (Date.parse(r.at ?? "") || 0) * 1000);
  return all.sort((a, b) => orderOf(a) - orderOf(b) || (a.id < b.id ? -1 : 1));
}

/** One record by id, or null. */
export function readChange(base, id) {
  if (!ID_RE.test(String(id))) return null;
  return listChanges(base).find((record) => record.id === id) ?? null;
}

/**
 * The one shared refusal shape: the lines and the exit code. 3 is "refused
 * for safety, nothing changed".
 */
const refused = (lines) => ({ code: 3, lines });

/**
 * Whether a program part's command can FETCH a plugin: a `plugin` command that is not a removal. The decision reads
 * the argument list only, never the harness of the record: a record is a file, and its harness is a word in it.
 */
export const fetchesPlugin = (args) =>
  Array.isArray(args) && (args.includes("plugin") || args.includes("plugins")) && !((args[0] === "plugin" || args[0] === "plugins") && (args[1] === "uninstall" || args[1] === "remove" || (args[1] === "marketplace" && args[2] === "remove")));

/** The refusal of a plugin command whose source nothing proved. */
export const pluginUnprovedLine = (label) => `${label}: refused, the tool cannot prove the source of the plugin now. needs you: run passerjack doctor`;

/**
 * Apply ONE change of one harness: its parts in the order given (a program
 * part runs its program; a file part keeps the order of 5.2). Answers `{ code, lines, id,
 * record }`.
 *
 * A file part: `{ kind: "file", path, label, compute(before: Buffer | null) =>
 * { bytes: Buffer | null, mode? } | null, check?(before, after) => boolean,
 * stillOurs?(bytes) => boolean, writesWhileRunning?: { program, names } }`.
 * `compute` answering null means "nothing to change"; `bytes: null` deletes
 * the file. `check` is the engine's own compare (D4): false is a bug, exit
 * 10, nothing written.
 *
 * A program part: `{ kind: "program", label, program, args, undoArgs }`,
 * run by `deps.runProgram(program, args)` (an absolute path and an argument
 * list, never a shell).
 *
 * @param {{ base: string, harness: string, command: string, version: string, parts: any[],
 *   deps?: { platform?: string, now?: () => Date, random?: () => string, isRunning?: (names: string[]) => Promise<boolean>,
 *     whileRunning?: boolean, runProgram?: (program: string, args: string[]) => Promise<{ status: number }>,
 *     settleMs?: number, lockWaitMs?: number, beforeCompare?: (real: string) => void,
 *     onRenameTry?: (n: number, facts: { aside: boolean }) => void, rename?: (from: string, to: string) => void,
 *     noAside?: boolean, afterLink?: (real: string) => void, afterRename?: (aside: string | null) => void,
 *     programHas?: (part: Record<string, any>) => Promise<boolean | null> } }} options
 */
export async function applyChange({ base, harness, command, version, parts, undoes = null, deps = {} }) {
  const platform = deps.platform ?? process.platform;
  const id = newChangeId(harness, command, deps.now?.() ?? new Date(), deps.random);
  const dir = path.join(changesDir(base), id);
  const at = deps.now?.() ?? new Date();
  const record = { id, at: at.toISOString(), order: nextOrder(at), tool: version, command, harness, state: "writing", parts: [] };
  // An undo record names the record that it undid, so its own undo can make that record live again (M64 SEC-10).
  if (undoes) record.undoes = undoes;
  const lines = [];
  let made = false;
  const ensureRecord = () => {
    if (made) return;
    makePrivateDir(changesDir(base), platform);
    fs.mkdirSync(dir, { mode: 0o700 });
    if (platform !== "win32") fs.chmodSync(dir, 0o700);
    made = true;
  };
  // What happened to each part given, in order: "applied", "nothing" (no change was needed), "failed" or "not reached".
  const outcomes = parts.map(() => "not reached");
  const anyApplied = () => record.parts.some((p) => p.state === "applied");
  const finish = (state, code, extra = []) => {
    if (made) {
      // A part that did not finish keeps the whole record in `writing`: only its undo by id can settle it.
      record.state = record.parts.some((p) => p.state === "writing") ? "writing" : state;
      // When the change ENDED. A program part can wait minutes for a sign-in in a browser, and the Agents screen asks
      // if a session started after the change (`lastChangeAt`): the start of the change would answer yes too early.
      record.finishedAt = (deps.now?.() ?? new Date()).toISOString();
      saveRecord(dir, record, platform);
    }
    return { code, lines: [...lines, ...extra], id: made ? id : null, record: made ? record : null, outcomes };
  };
  /** A stop after a part was applied is exit 1, not 3: 3 says that nothing changed. */
  const stopped = (code, extra) => finish(anyApplied() ? "partly-applied" : "failed", code === 3 && anyApplied() ? 1 : code, extra);

  let n = 0;
  for (const [index, part] of parts.entries()) {
    if (part.kind === "program") {
      // THE SOURCE OF A PLUGIN IS PROVED AT THE MOMENT ITS COMMAND RUNS (the review of 2026-12-23). A check before
      // the first part of a plan cannot see a marketplace that changes while an earlier part runs (a marketplace
      // upgrade, a sign-in that waits three minutes), and an undo reads the entry two times. So `deps.pluginGuard`
      // answers a refusal line or null for THIS part, now. No guard is a refusal: every door to this function
      // (the tool's apply, its undo, the screen's job) gets the guard from `changeDeps`, and a door without it
      // must not run a plugin command.
      if (fetchesPlugin(part.args)) {
        // ONLY AN EXPLICIT null LETS THE COMMAND RUN: no guard, a guard that throws, and an answer of any other kind refuse.
        let line = pluginUnprovedLine(part.label);
        try {
          if (deps.pluginGuard) {
            const answer = await deps.pluginGuard(part);
            if (answer === null) line = null;
            else if (typeof answer === "string" && answer) line = answer;
          }
        } catch {
          // A guard that throws proved nothing: the refusal stands.
        }
        if (line) return stopped(3, [line]);
      }
      ensureRecord();
      const entry = {
        kind: "program",
        label: part.label,
        program: part.program,
        args: part.args,
        undoArgs: part.undoArgs ?? null,
        has: part.has ?? null,
        ...(part.hasRead ? { hasRead: part.hasRead } : {}),
        nothingToUndoWhen: part.nothingToUndoWhen ?? null,
        ...(Number.isInteger(part.undoesPart) ? { undoesPart: part.undoesPart } : {}),
        state: "writing",
      };
      record.parts.push(entry);
      saveRecord(dir, record, platform);
      let status = -1;
      try {
        status = (await deps.runProgram(part.program, part.args)).status;
      } catch {
        status = -1;
      }
      // A PROGRAM THAT DID ITS WORK AND THEN DID NOT END WELL: `codex mcp add` writes its entry, then starts the
      // MCP sign-in in a browser and waits for it, and a person who does not sign in gets it stopped at
      // `PROGRAM_TIMEOUT_MS`. The program's own read then says whether the change is there (an add: the entry is
      // there; a remove: it is gone); a read that does not answer leaves the part failed.
      if (status !== 0 && part.nothingToUndoWhen && deps.programHas) {
        let there = null;
        try {
          there = await deps.programHas(part);
        } catch {
          there = null;
        }
        if (there === (part.nothingToUndoWhen === "absent")) status = 0;
      }
      entry.state = status === 0 ? "applied" : "failed";
      outcomes[index] = entry.state;
      if (status !== 0) return stopped(1, [`${part.label}: not added, the program answered ${status < 0 ? "nothing" : `exit ${status}`}`]);
      continue;
    }
    n += 1;
    let out;
    try {
      out = await applyFile({ base, dir, n, part, deps, platform, ensureRecord, record, lines });
    } catch (err) {
      // A bug: the record is saved as far as it went, so undo by id can settle it, and the error goes up.
      outcomes[index] = "failed";
      stopped(10);
      throw err;
    }
    outcomes[index] = out.code === 0 ? (out.nothing ? "nothing" : "applied") : "failed";
    if (out.code !== 0) return stopped(out.code, out.lines);
  }
  if (!made) return { code: 0, lines, id: null, record: null, outcomes };
  const result = finish("applied", 0);
  result.lines.unshift(`change: ${id}`);
  // 5.2 step 12: after the lock, one more read a moment later.
  const checks = parts.filter((p) => p.kind === "file" && p.stillOurs);
  if (checks.length && (deps.settleMs ?? SETTLE_MS) > 0) await new Promise((resolve) => setTimeout(resolve, deps.settleMs ?? SETTLE_MS));
  for (const part of checks) {
    const now = readMaybe(realPathOf(part.path));
    if (now !== null && !part.stillOurs(now)) {
      result.code = 1;
      result.lines.push(`file: the program wrote its own copy over the change. Close ${part.writesWhileRunning?.program ?? "the program"}, then run the command again.`);
    }
  }
  return result;
}

/** The link that `file` is, as an absolute path, or null when it is not a link (5.2 step 2: a link stays a link). */
export function linkOf(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink() ? path.resolve(file) : null;
  } catch {
    return null;
  }
}

/**
 * 5.2 STEP 3 for the real path `real`: the lines of its refusal, or null when
 * this user may write it. A folder at the path, a file of another user, and a
 * file that this user cannot write are refused. The run (`applyFile`) and the
 * dry run (`dryRunLines`) call this one function, so the dry run never says
 * yes to a write that the run refuses (M64 SEC-04).
 */
export function accessRefusal(real, platform) {
  let stat = null;
  try {
    stat = fs.statSync(real);
  } catch {
    return null;
  }
  if (!stat.isFile()) return ["file: has an unexpected shape"];
  if (platform !== "win32" && typeof process.getuid === "function" && stat.uid !== process.getuid()) return ["file: read-only"];
  try {
    fs.accessSync(real, fs.constants.W_OK);
  } catch {
    return ["file: read-only"];
  }
  return null;
}

/** 5.2 STEP 4: the line of a file that its program writes while it runs, while that program runs. */
export const runningLine = (part) => `file: refused, ${part.writesWhileRunning.program} is running and can write this file. Close it, then run the command again.`;

/**
 * 5.2 STEPS 2 TO 6 OF ONE FILE PART, for the run (`applyFile`, under its
 * lock) and the dry run (`dryRunLines`): the one copy of their order, so the
 * dry run never says yes to a change that the run refuses (M64 SEC-04).
 *
 * "NOTHING TO DO" IS DECIDED FIRST (M64 CONFIRM-01): the bytes are read and
 * the new bytes computed, and steps 3 (a file that this user cannot write)
 * and 4 (a file whose program runs) refuse only a part that has bytes to
 * write or a file to delete. Before, they refused a part with nothing to
 * write, and that one refusal stopped the bridge and every other harness:
 * a repeat install while Cursor ran answered 3.
 *
 * Answers `{ refuse: lines }`, `{ nothing: true, before }`, or `{ before,
 * next, stat }`. A path that is not a regular file is refused first. A file
 * that cannot be read, bytes that are not UTF-8 and a stop of the engine's
 * `compute` throw `SetupStop` with their fixed line: the run answers it as a
 * refusal, and the dry run's caller prints it with the harness name.
 * `running()` answers whether the part's program runs (the caller read the
 * process list before: the read is not synchronous).
 *
 * @param {any} part
 * @param {string} real the real path of `part.path` (`realPathOf`)
 * @param {{ platform: string, running: () => boolean }} options
 */
export function prepareFile(part, real, { platform, running }) {
  let stat = null;
  try {
    stat = fs.statSync(real);
  } catch {
    stat = null;
  }
  if (stat && !stat.isFile()) return { refuse: ["file: has an unexpected shape"] };
  // (5) The bytes. The engine computes in text: bytes that are not UTF-8 would come back changed (a Latin-1 byte
  // in another entry becomes EF BF BD), and its own check compares text, so it cannot see that.
  let before;
  try {
    before = readMaybe(real);
  } catch {
    return stop("file: cannot be read");
  }
  if (before !== null && !roundTrips(before)) return stop("file: has an unexpected shape");
  // (6) The new bytes. A refusal of the engine is a fixed line (`SetupStop`).
  const next = part.compute(before);
  if (!next) return { nothing: true, before };
  if (next.refuse) return { refuse: next.refuse };
  if (next.bytes === null && before === null) return { nothing: true, before };
  // (3) Who may write it, and (4) a program that writes this file while it runs: only for bytes to write.
  const access = accessRefusal(real, platform);
  if (access) return { refuse: access };
  if (part.writesWhileRunning && running()) return { refuse: [runningLine(part)] };
  return { before, next, stat };
}

/** One file part, by the order of 5.2. Answers `{ code, lines }`. */
async function applyFile({ base, dir, n, part, deps, platform, ensureRecord, record, lines }) {
  const real = realPathOf(part.path);
  const via = linkOf(part.path);
  const lockFile = path.join(locksDir(base), sha(real));
  makePrivateDir(locksDir(base), platform);
  const nothing = { code: 0, lines: [], nothing: true };
  try {
    return await withLock(
      lockFile,
      async () => {
        // (4) is asked only for a part with bytes to write (`prepareFile`); the process list is read here, because
        // the read is not synchronous.
        const runs = Boolean(part.writesWhileRunning && !deps.whileRunning && (await deps.isRunning?.(part.writesWhileRunning.names)));
        // (3) to (6): the bytes, the new bytes, and then who may write them (M64 CONFIRM-01: nothing to do first).
        let prepared;
        try {
          prepared = prepareFile(part, real, { platform, running: () => runs });
        } catch (err) {
          if (err instanceof SetupStop) return refused([err.line]);
          throw err;
        }
        if (prepared.refuse) return refused(prepared.refuse);
        if (prepared.nothing) return nothing;
        const { before, next, stat } = prepared;
        // The engine's own check of the new bytes (D4): false is a bug, and nothing is written.
        if (next.bytes !== null && part.check && !part.check(before, next.bytes)) return { code: 10, lines: ["passerjack: stopped by an unexpected error"] };
        // The file's own mode stays; an undo restores the recorded one (`exactMode`).
        const mode = next.exactMode && next.mode != null ? next.mode : stat ? stat.mode & 0o777 : (next.mode ?? 0o600);
        // (7) The record, with the facts of the new bytes: a part left in `writing` is settled by comparing
        // the file with the before and the after facts (`undoChange`). It names the temporary file and the aside
        // that steps 8 and 9 make beside the target, so a run that dies between them leaves files that `undo <id>`
        // and doctor can find and remove, by these two paths only (M64 SEC-13; the names were made after this save).
        ensureRecord();
        const hex = crypto.randomBytes(6).toString("hex");
        const beside = (suffix) => path.join(path.dirname(real), `.${path.basename(real)}.passerjack-${hex}.${suffix}`);
        const entry = {
          kind: "file",
          n,
          label: part.label,
          ...(typeof part.follows === "string" ? { follows: part.follows } : {}),
          path: real,
          via,
          existed: before !== null,
          before: before === null ? null : factsOf(before, platform === "win32" ? null : mode),
          after: next.bytes === null ? null : factsOf(next.bytes, platform === "win32" ? null : mode),
          madeDirs: [],
          temp: next.bytes === null ? null : beside("tmp"),
          aside: before === null ? null : beside("aside"),
          ...(Number.isInteger(part.undoesPart) ? { undoesPart: part.undoesPart } : {}),
          state: "writing",
        };
        record.parts.push(entry);
        if (before !== null) writeNewPrivate(path.join(dir, `${n}.before`), before);
        saveRecord(dir, record, platform);
        lines.push(`file: ${real}, ${before === null ? 0 : before.length} bytes, mode ${modeText(stat ? mode : null)}`);
        if (via) lines.push(`file: a link to ${real}, the change goes there`);
        const result = writeInOrder({ real, before, bytes: next.bytes, mode, platform, deps, entry });
        if (result.code !== 0) {
          // Moved but not read back: the file may hold the change. `writing` keeps that open for undo.
          entry.state = result.unsure ? "writing" : "failed";
          saveRecord(dir, record, platform);
          return result;
        }
        entry.state = "applied";
        saveRecord(dir, record, platform);
        return { code: 0, lines: [] };
      },
      { waitMs: deps.lockWaitMs ?? FILE_LOCK_WAIT_MS },
    );
  } catch (err) {
    if (err instanceof Error && err.message === "credentials lock timeout") return refused(["lock: refused, another passerjack command changes this file now"]);
    throw err;
  }
}

/**
 * Steps 8 to 11 for `real`: a temporary file beside it, the compare with
 * the bytes read at step 5 (`before`), the rename, the read-back. `bytes:
 * null` removes the file instead. Answers `{ code, lines, unsure? }`;
 * `unsure` says that the rename landed and the read-back could not confirm
 * it. The temporary file is removed on every way out that did not rename it.
 *
 * THE COMPARE RUNS BEFORE EACH TRY OF THE RENAME. Windows refuses a rename
 * over a file that another program holds open, and the tool tries again for
 * up to `RENAME_RETRY_BUDGET_MS`. A program that saves the file during that
 * wait must stop the run: before 2026-12-08 the compare ran once, the loop
 * then renamed over the saves it did not see, and the ML PC walk lost 9
 * writes of 300 runs. A read that Windows refuses for a moment is a wait,
 * never a compare that passed. `deps.onRenameTry(n, { aside })` (the walk)
 * counts the tries.
 *
 * THE ASIDE (2026-12-08, D5). Between the last compare and the rename
 * another program can still save. Two kinds of save are told apart:
 * - A save IN PLACE (the program opens the file and writes its bytes): the
 *   tool first makes a hard link to the file under a name of its own
 *   (`.<name>.passerjack-<hex>.aside`), compares THE ASIDE with `before`,
 *   and checks that the file and the aside are still one file (device and
 *   inode, or the Windows file index: `identityOf`). After the rename the
 *   old file lives on as the aside, so a save in place between the compare
 *   and the rename shows there: the tool puts the aside back over its own
 *   new bytes and stops with `file: changed during the setup` (exit 3).
 * - A save BY RENAME (the program writes its own temporary file and renames
 *   it over the file): one after the link shows as a new identity and stops
 *   the run. One in the moment between the identity check and the rename
 *   is still replaced by the tool's rename, and nothing can see it: no
 *   compare can, and Node has no rename that swaps or keeps the file that
 *   it replaces. The walk measures that moment.
 * A volume with no hard links (some FAT and network volumes), or a file
 * system with no inode numbers, gets the compare of the file itself, as
 * before 2026-12-08 (`deps.noAside` forces it, for the walk's A/B). The
 * aside goes on every way out, but one: when it holds another program's
 * save and cannot be put back, it stays, and the tool names it.
 */
function writeInOrder({ real, before, bytes, mode, platform, deps, entry }) {
  const dirOf = path.dirname(real);
  let temp = null;
  let aside = null;
  let keepAside = false;
  let moved = false;
  const changed = { code: 3, lines: ["file: changed during the setup"] };
  try {
    if (bytes !== null && !fs.existsSync(dirOf)) {
      // Folders that the change makes, outermost first: undo removes each one only when it is empty.
      const missing = [];
      for (let d = dirOf; !fs.existsSync(d); d = path.dirname(d)) missing.unshift(d);
      try {
        fs.mkdirSync(dirOf, { recursive: true, mode: 0o700 });
      } catch {
        return { code: 3, lines: ["file: cannot be written"] };
      }
      entry.madeDirs = missing;
    }
    if (bytes !== null) {
      // The name that the record holds (step 7), so a leftover of a run that died is found by it.
      temp = entry.temp ?? path.join(dirOf, `.${path.basename(real)}.passerjack-${crypto.randomBytes(6).toString("hex")}.tmp`);
      try {
        const fd = fs.openSync(temp, "wx", mode);
        try {
          fs.writeFileSync(fd, bytes);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        if (platform !== "win32") fs.chmodSync(temp, mode);
      } catch {
        return { code: 3, lines: ["file: cannot be written"] };
      }
    }
    // The seam for a writer between the read and the compare (tests only).
    deps.beforeCompare?.(real);
    const until = Date.now() + RENAME_RETRY_BUDGET_MS;
    let tries = 0;
    // No file at step 5: nothing to link, and a file that another program makes meanwhile is a change.
    let linkable = before !== null && !deps.noAside;
    for (let wait = 25; ; wait = Math.min(wait * 2, 500)) {
      let held = false;
      // (9a) The aside: a hard link to the file, made once. It stays a link to the file of this moment.
      if (linkable && aside === null) {
        const name = entry.aside ?? path.join(dirOf, `.${path.basename(real)}.passerjack-${crypto.randomBytes(6).toString("hex")}.aside`);
        try {
          fs.linkSync(real, name);
          aside = name;
          if (identityOf(aside) === null) {
            // No inode numbers here: the identity check cannot work, so the compare of the file itself.
            fs.rmSync(aside, { force: true });
            aside = null;
            linkable = false;
          }
          // The seam for a save by rename after the link (tests only).
          if (aside !== null) deps.afterLink?.(real);
        } catch (err) {
          if (err?.code === "ENOENT") return changed;
          if (heldOn(platform, err)) held = true;
          // Any other refusal: this volume has no hard links. The compare of the file itself.
          else linkable = false;
        }
      }
      if (!held) {
        // (9b) The compare with the bytes of step 5, before EVERY try: of the aside, which is the file.
        let now;
        try {
          now = readOrHeld(aside ?? real, platform);
        } catch {
          return { code: 3, lines: ["file: cannot be read"] };
        }
        if (now === HELD) held = true;
        else if ((now === null) !== (before === null) || (now !== null && !now.equals(before))) return changed;
      }
      if (!held && aside !== null) {
        // (9c) The file is still the aside's file: a rename of another program's file over it shows here.
        const fileId = identityOf(real);
        if (fileId === null && !fs.existsSync(real)) return changed;
        if (fileId === null) held = platform === "win32";
        if (fileId === null && !held) return { code: 3, lines: ["file: cannot be read"] };
        if (fileId !== null && fileId !== identityOf(aside)) return changed;
      }
      if (!held) {
        // (10) The rename, or the removal.
        tries += 1;
        deps.onRenameTry?.(tries, { aside: aside !== null });
        try {
          // `deps.rename` is a seam for a test of Windows's refusal; the tool always uses fs.renameSync.
          if (bytes === null) fs.rmSync(real);
          else (deps.rename ?? fs.renameSync)(temp, real);
          moved = true;
          break;
        } catch (err) {
          if (!heldOn(platform, err)) return { code: 3, lines: ["file: cannot be written"] };
        }
      }
      if (Date.now() >= until) return { code: 3, lines: ["file: refused, another program holds the file open"] };
      pause(Math.min(wait, until - Date.now()));
    }
    /** A read that Windows refuses for a moment is waited on, inside a second budget. */
    const readWaiting = (file) => {
      let got = readOrHeld(file, platform);
      for (let wait = 25; got === HELD && Date.now() < until + RENAME_RETRY_BUDGET_MS; wait = Math.min(wait * 2, 500)) {
        pause(wait);
        got = readOrHeld(file, platform);
      }
      return got;
    };
    // The seam for a save in place into the old file, after the compare (tests only).
    deps.afterRename?.(aside);
    // (11) Read it back. Windows can refuse this read for a moment too: wait inside the same budget.
    const back = readWaiting(real);
    if (back === HELD) return { code: 1, lines: ["file: cannot be read"], unsure: true };
    if (bytes === null ? back !== null : back === null || sha(back) !== sha(bytes)) return { code: 1, lines: ["file: changed during the setup"] };
    // (11b) The aside, as late as possible before it goes: a save in place between the compare and the rename
    // went into the old file, which only the aside holds now.
    if (aside !== null) {
      const old = readWaiting(aside);
      if (old === HELD || old === null || !old.equals(before)) {
        // Put it back, only over the tool's own bytes (the read-back saw them): a save after the rename is newer.
        for (let wait = 25; ; wait = Math.min(wait * 2, 500)) {
          const nowFile = readOrHeld(real, platform);
          const ours = bytes === null ? nowFile === null : nowFile !== HELD && nowFile !== null && nowFile.equals(bytes);
          if (nowFile !== HELD && !ours) return { code: 1, lines: ["file: changed during the setup"] };
          try {
            if (nowFile !== HELD) {
              fs.renameSync(aside, real);
              aside = null;
              return { code: 3, lines: ["file: changed during the setup"] };
            }
          } catch (err) {
            if (!heldOn(platform, err)) break;
          }
          if (Date.now() >= until + RENAME_RETRY_BUDGET_MS) break;
          pause(wait);
        }
        // The other program's save is only in the aside: it stays, and the line names it.
        keepAside = true;
        return { code: 1, lines: ["file: changed during the setup", `file: the other program's copy is kept at ${aside}`] };
      }
    }
    return { code: 0, lines: [] };
  } finally {
    if (!moved && temp) fs.rmSync(temp, { force: true });
    if (aside !== null && !keepAside) {
      try {
        fs.rmSync(aside, { force: true });
      } catch {
        // Windows can refuse for a moment; a later run of the tool does not read it.
      }
    }
  }
}

/**
 * WHETHER A PROGRAM PART HAS NOTHING TO UNDO: its program's own read (`has`)
 * finds the entry as it was before the change. A record that added the entry
 * has nothing to undo when the entry is gone; a record that REMOVED it, when
 * the entry is there (`nothingToUndoWhen`; a record from before the field
 * takes it from its command). Before 2026-12-08 every part counted as "gone
 * means nothing to undo", so the undo of `remove codex` never ran `codex mcp
 * add` and answered `undo: done` (M64 SEC-02). A part with no `has` (Gemini
 * CLI, Grok) always runs its inverse command.
 */
export async function nothingToUndo(record, part, deps) {
  if ((!part.has && !part.hasRead) || !deps.programHas) return false;
  const when = part.nothingToUndoWhen ?? (record.command === "remove" ? "present" : "absent");
  const there = await deps.programHas(part);
  // A read that did not answer (null) never says "nothing to undo": the inverse command runs, as for a part with no `has`.
  if (there === null || there === undefined) return false;
  return when === "present" ? there : !there;
}

/**
 * THE NEXT STEP AFTER A REFUSED UNDO, for this record (#1203i). `remove` takes
 * a harness. The bridge's own record (harness `bridge`) is not one, and
 * `passerjack remove bridge` is a usage error: `update` writes the bridge
 * files again while the bridge folder is there, and `uninstall` is the one
 * command that takes the bridge out. With no bridge folder, only the record
 * is left. `unfinished` is a record that no undo can settle, so the step also
 * names the delete of the record (M64 FINAL-01: `changes remove` kept it, and
 * doctor named it on every run).
 */
function nextStep(record, base, { unfinished = false } = {}) {
  const drop = `passerjack changes remove ${record.id} (it deletes this record)`;
  if (record.harness === "bridge") {
    if (!fs.existsSync(path.join(base, "agent-bridge"))) return `next: ${drop}`;
    const update = "next: passerjack update (it writes the bridge files again)";
    return unfinished ? `${update}, then ${drop}` : `${update}. To remove the bridge and all of PasserJack, run passerjack uninstall`;
  }
  const remove = `next: passerjack remove ${record.harness} (it takes out only the PasserJack entries and keeps the new changes)`;
  return unfinished ? `${remove}, then ${drop}` : remove;
}

/**
 * UNDO ONE RECORD (5.3). With no id, the newest record that is applied and
 * is not itself an undo.
 * `deps.programHas(part)` answers whether a program part's entry is still
 * there (by the program's own list); `deps.refuseUndo(record)` answers a
 * refusal line or null (the bridge record while hooks name the bridge; a
 * plugin whose source is not proved, `refusePluginUndo` in `cli/setup.mjs`).
 * It can be async, and the dry run asks it too.
 * `dryRun` checks and says what would happen, and writes nothing.
 *
 * @param {{ base: string, id?: string | null, version: string, dryRun?: boolean, deps?: Record<string, any> }} options
 */
export async function undoChange({ base, id, version, dryRun = false, deps = {} }) {
  const platform = deps.platform ?? process.platform;
  const records = listChanges(base);
  // With no id: the newest change, never an undo record, so that two undos in
  // a row walk back two changes. An undo is applied again only by its own id.
  // A newer change that did not finish (`writing`) or cannot be read stops a
  // bare undo: an older change undone under it would hide it.
  let record;
  if (id) {
    record = records.find((r) => r.id === id);
    if (!record) return { code: 1, nothing: true, lines: ["undo: refused, no record has that id"] };
  } else {
    record = [...records].reverse().find((r) => r.command !== "undo" && !["failed", "undone", "imported-stale"].includes(r.state));
    if (record?.state === "writing" || record?.state === "unreadable") {
      return { code: 1, nothing: true, lines: [`undo: refused, the newest change ${record.id} did not finish or cannot be read. To look at it: passerjack undo ${record.id} --dry-run`] };
    }
  }
  // `nothing` marks an answer about the WHOLE record; a part that has nothing to undo says so on its own line.
  if (!record) return { code: 0, nothing: true, lines: ["undo: nothing to do, no change is applied"] };
  const lines = [`undo: ${record.id}`];
  // A record that does not read proves nothing: never undo it, and never save over it (its paths would be lost).
  if (record.state === "unreadable") return { code: 1, nothing: true, lines: [...lines, "undo: refused, the record cannot be read"] };
  if (record.state === "undone") return { code: 0, nothing: true, lines: [...lines, "undo: nothing to do, the change is already undone"] };
  if (record.state === "imported-stale") {
    return refused([...lines, "undo: refused, the file changed after the change (sha256 is not the one that the change wrote)", nextStep(record, base)]);
  }
  const refusal = await deps.refuseUndo?.(record);
  if (refusal) return refused([...lines, refusal]);
  // A part that did not finish and that the undo refuses: no undo can settle its record.
  const unfinishedNext = nextStep(record, base, { unfinished: true });
  const changedAfter = (next = nextStep(record, base)) => refused([...lines, "undo: refused, the file changed after the change (sha256 is not the one that the change wrote)", next]);
  // A part that did not finish (`writing`): the file shows whether the change landed. The new bytes are
  // there: undo it like an applied part. The old bytes are there: it never landed, nothing to undo. Else refuse.
  const settle = [];
  let leftoversKept = 0;
  for (const part of record.parts.filter((p) => p.state === "writing")) {
    if (part.kind === "program") {
      // The program's own read finds the entry as it was before: the command did not land.
      if (await nothingToUndo(record, part, deps)) {
        settle.push([part, "failed"]);
        continue;
      }
      return refused([...lines, `undo: refused, ${part.label} did not finish, and the record cannot show what it changed`, unfinishedNext]);
    }
    const now = readMaybe(part.path);
    const isAfter = part.after === null ? now === null : now !== null && sha(now) === part.after.sha;
    const isBefore = part.before === null ? now === null : now !== null && sha(now) === part.before.sha;
    if (isAfter && !isBefore) settle.push([part, "applied"]);
    else if (isBefore) settle.push([part, "failed"]);
    else return changedAfter(unfinishedNext);
  }
  const settled = new Map(settle);
  const stateOf = (p) => settled.get(p) ?? p.state;
  const files = record.parts.filter((p) => p.kind === "file" && stateOf(p) === "applied");
  // A file that only serves a program part with no undo command is not put back: it is not checked and not touched.
  const noInverse = record.parts.filter((p) => p.kind === "program" && stateOf(p) === "applied" && !Array.isArray(p.undoArgs));
  const heldBack = (f) => typeof f.follows === "string" && noInverse.some((p) => p.label === f.follows);
  // Check every part first: one that refuses refuses the whole undo, and nothing changes.
  for (const part of files) {
    if (heldBack(part)) continue;
    const now = readMaybe(part.path);
    const matches = part.after === null ? now === null : now !== null && sha(now) === part.after.sha;
    lines.push(`file: ${part.path}${dryRun ? `, ${matches ? "unchanged since the change" : "changed after the change"}` : ""}`);
    if (!matches) return changedAfter();
    if (part.existed) {
      // The copy must be the bytes that the record names, before anything is written.
      const copy = readMaybe(path.join(record.folder, `${part.n}.before`));
      if (copy === null) return refused([...lines, "undo: refused, the record has no copy of the file before the change"]);
      if (sha(copy) !== part.before?.sha) return refused([...lines, "undo: refused, the copy in the record is not the file from before the change"]);
    }
  }
  if (!dryRun) {
    for (const [part, state] of settle) part.state = state;
    // A part that did not finish can have left its temporary file and its aside beside the target: the record
    // names both, and they go now that the part is settled (M64 SEC-13).
    if (settle.length) {
      const left = changeLeftovers(base, [{ ...record, parts: settle.map(([part]) => part) }]);
      const out = await removeChangeLeftovers(base, left, deps);
      for (const gone of out.removed) lines.push(`removes: ${gone}`);
      // A file that stays is named, and the undo answers 1: a problem is still there (M64 CONFIRM-05).
      for (const item of out.kept) lines.push(leftoverLine(item));
      leftoversKept = out.kept.length;
    }
  }
  const programs = record.parts.filter((p) => p.kind === "program" && stateOf(p) === "applied");
  const programTodo = [];
  // Program parts with nothing to undo: marked undone with the rest, never run.
  const skipped = [];
  for (const part of programs) {
    // A part with no inverse command (a `claude plugin update`) is never run backward.
    if (!Array.isArray(part.undoArgs)) {
      lines.push(`${part.label}: nothing to undo, it has no undo command`);
      skipped.push(part);
      continue;
    }
    if (await nothingToUndo(record, part, deps)) {
      lines.push(`${part.label}: nothing to undo, the entry is ${(part.nothingToUndoWhen ?? (record.command === "remove" ? "present" : "absent")) === "present" ? "there" : "not there"}`);
      skipped.push(part);
      continue;
    }
    programTodo.push(part);
    if (dryRun) lines.push(`program change: ${part.label}, would run: ${[part.program, ...part.undoArgs].join(" ")}`);
  }
  // A FILE THAT ONLY SERVES A PROGRAM PART (`follows`: the rule that Grok Build's plugin left) is not put back when
  // that part has no undo command. The undo of a remove whose plugin has no proved source adds no plugin, and the
  // rule alone would start a watch from a plugin folder that is gone at each new session (the review of 2026-12-23).
  const held = files.filter((f) => typeof f.follows === "string" && skipped.some((p) => p.label === f.follows && !Array.isArray(p.undoArgs)));
  for (const part of held) lines.push(`${part.label}: not put back, ${part.follows} has no undo command`);
  const restore = files.filter((f) => !held.includes(f));
  if (dryRun) return { code: 0, lines };
  /**
   * The last line of an undo that went through. A part that it did not run (no inverse command, or the program
   * reads the entry as it was) is never "done" with exit 0: the tool did not restore it, it trusted a read or
   * had no command (M64 SEC-02). The record is still settled, so a bare undo walks past it.
   */
  const closing = () =>
    skipped.length
      ? { code: 1, line: `undo: partly done, program parts not run: ${skipped.length} (the lines above say why)` }
      : { code: 0, line: "undo: done" };
  if (!restore.length && !programTodo.length) {
    for (const p of [...programs, ...held]) p.state = "undone";
    // A change that never landed (every part settled as failed) is not an undone change.
    const landed = record.parts.some((p) => p.state === "undone" || p.state === "applied");
    record.state = landed ? "undone" : "failed";
    saveRecord(record.folder, stripListing(record), platform);
    if (!landed) return { code: leftoversKept ? 1 : 0, lines: [...lines, "undo: nothing to do, the change never reached the file"] };
    const end = closing();
    return { code: Math.max(end.code, leftoversKept ? 1 : 0), lines: [...lines, end.line] };
  }

  // The undo is a record of its own: applying IT again re-applies the change.
  const undoParts = [
    ...programTodo.map((part) => ({
      kind: "program",
      label: part.label,
      program: part.program,
      args: part.undoArgs,
      undoArgs: part.args,
      // The undo of THIS record runs `args` again: it has nothing to do in the state that this part's own undo had.
      has: part.has ?? null,
      ...(part.hasRead ? { hasRead: part.hasRead } : {}),
      nothingToUndoWhen: part.has || part.hasRead ? ((part.nothingToUndoWhen ?? (record.command === "remove" ? "present" : "absent")) === "present" ? "absent" : "present") : null,
      undoesPart: record.parts.indexOf(part),
      from: part,
    })),
    ...restore.map((part) => ({
      kind: "file",
      label: part.label,
      path: part.path,
      undoesPart: record.parts.indexOf(part),
      from: part,
      compute: (now) => {
        // Read again under the lock: the file must still be what the change wrote.
        const still = part.after === null ? now === null : now !== null && sha(now) === part.after.sha;
        if (!still) return { refuse: ["undo: refused, the file changed after the change (sha256 is not the one that the change wrote)"] };
        if (!part.existed) return { bytes: null };
        const copy = fs.readFileSync(path.join(record.folder, `${part.n}.before`));
        if (sha(copy) !== part.before?.sha) return { refuse: ["undo: refused, the copy in the record is not the file from before the change"] };
        return { bytes: copy, mode: part.before?.mode ?? 0o600, exactMode: part.before?.mode != null };
      },
    })),
  ];
  const out = await applyChange({ base, harness: record.harness, command: "undo", version, parts: undoParts, undoes: record.id, deps: { ...deps, settleMs: 0 } });
  // Mark what was undone, part by part, so a second undo does only the rest.
  for (const [index, part] of undoParts.entries()) if (out.outcomes?.[index] === "applied") part.from.state = "undone";
  // THE UNDO OF AN UNDO applies the change again, so the record that the undo undid is live again: its parts that
  // came back are `applied`, and it is no more `undone`. Else a bare undo walked past the live change and undid an
  // older one (M64 SEC-10).
  if (record.command === "undo" && record.undoes) {
    const original = records.find((r) => r.id === record.undoes);
    if (original && original.state !== "unreadable") {
      for (const [index, part] of undoParts.entries()) {
        const at = part.from.undoesPart;
        if (out.outcomes?.[index] === "applied" && Number.isInteger(at) && original.parts[at]?.state === "undone") original.parts[at].state = "applied";
      }
      const states = original.parts.map((p) => p.state);
      original.state = states.includes("undone") ? "partly-undone" : states.every((st) => st === "applied") ? "applied" : "partly-applied";
      delete original.undoneBy;
      saveRecord(original.folder, stripListing(original), platform);
      // THE CHAIN, TO ITS END (M64 CONFIRM-03): a record is live exactly when the undo record that names it is not.
      // When `original` is itself an undo that is live again, the record that IT undid is undone again, and so on.
      // Before, only one level flipped: after three undos the Codex install read `applied` while its hooks were gone,
      // and a bare undo took it and refused, never reaching the change before it.
      settleChain(records, original, platform);
    }
  }
  for (const part of files) {
    if (part.state !== "undone") continue;
    // A file the change made is gone again; a folder it made goes only when empty.
    for (const d of [...(part.madeDirs ?? [])].reverse()) {
      try {
        fs.rmdirSync(d);
      } catch {
        break;
      }
    }
  }
  // A skipped part is done only when the undo itself went through.
  if (out.code === 0) for (const part of [...skipped, ...held]) part.state = "undone";
  const left = record.parts.filter((p) => p.state === "applied").length;
  record.state = left ? "partly-undone" : "undone";
  if (out.id) record.undoneBy = out.id;
  saveRecord(record.folder, stripListing(record), platform);
  if (out.code !== 0 || left) {
    // 3 only when nothing was restored (applyChange answers 1 after a part was applied); left parts alone are 1.
    return { code: out.code || 1, lines: [...lines, ...out.lines.filter((l) => !l.startsWith("change: ")), `undo: partly done, ${left} parts left. Run passerjack undo ${record.id} again`] };
  }
  // The restored bytes are the before bytes, exactly.
  for (const part of restore) {
    const now = readMaybe(part.path);
    const ok = part.existed ? now !== null && sha(now) === part.before.sha : now === null;
    if (!ok) return { code: 1, lines: [...lines, `file: ${part.path}`, "undo: partly done, the file is not the copy from before the change"] };
  }
  const end = closing();
  return { code: Math.max(end.code, leftoversKept ? 1 : 0), lines: [...lines, `change: ${out.id}`, end.line] };
}

/**
 * Walk the `undoes` chain down from `start`, an undo record whose state just
 * changed: each part of a LIVE undo record (`applied`) leaves the part that it
 * undid (`undoesPart`) `undone`, and each part of an undo record that is not
 * live (`undone`) leaves it `applied`. A record that does not read ends the
 * walk, and so does a record seen before (a record that names itself).
 *
 * @param {any[]} records every record (`listChanges`)
 * @param {any} start
 * @param {string} platform
 */
function settleChain(records, start, platform) {
  const seen = new Set([start.id]);
  for (let undo = start; undo.command === "undo" && undo.undoes; ) {
    const target = records.find((r) => r.id === undo.undoes);
    if (!target || target.state === "unreadable" || seen.has(target.id)) return;
    seen.add(target.id);
    let changed = false;
    for (const part of undo.parts ?? []) {
      const at = part.undoesPart;
      const theirs = Number.isInteger(at) ? target.parts?.[at] : undefined;
      if (!theirs) continue;
      const want = part.state === "applied" ? "undone" : part.state === "undone" ? "applied" : null;
      if (want && theirs.state !== want && (theirs.state === "applied" || theirs.state === "undone")) {
        theirs.state = want;
        changed = true;
      }
    }
    if (!changed) return;
    const states = target.parts.map((p) => p.state).filter((st) => st !== "failed");
    if (states.every((st) => st === "undone")) {
      target.state = "undone";
      target.undoneBy = undo.id;
    } else {
      target.state = states.includes("undone") ? "partly-undone" : states.every((st) => st === "applied") ? "applied" : "partly-applied";
      if (target.state === "applied") delete target.undoneBy;
    }
    saveRecord(target.folder, stripListing(target), platform);
    undo = target;
  }
}

/** A record as it is saved: the listing's own fields taken off. */
function stripListing(record) {
  const rest = { ...record };
  delete rest.folder;
  delete rest.size;
  return rest;
}

/**
 * The served setup script's old backups beside a target (`<file>
 * .bak-passerjack-<stamp>-<hex>`, design 5.1), COPIED into records so that
 * undo can use them. The original is never deleted: a setup page that runs
 * now may still need it. `sameOthers(backup, current)` answers whether the
 * file now is that backup plus PasserJack's entries only; when it is not,
 * the record is `imported-stale` and its undo refuses. A backup already
 * imported (same path and sha256) is not imported again.
 *
 * @param {{ base: string, harness: string, file: string, backups: string[], sameOthers: (backup: Buffer, current: Buffer) => boolean,
 *   version: string, deps?: Record<string, any> }} options
 */
export function importBackups({ base, harness, file, backups, sameOthers, version, deps = {} }) {
  const platform = deps.platform ?? process.platform;
  // A backup counts as imported only while its record still holds the copy with its sha256: a copy that a sync
  // tool, a disk fault or a person took away is copied again (M64 SEC-09).
  const known = new Set(importedCopies(base).map((c) => `${c.importedFrom}\0${c.sha}`));
  const out = [];
  for (const backup of backups) {
    const bytes = fs.readFileSync(backup);
    if (known.has(`${backup}\0${sha(bytes)}`)) continue;
    const current = readMaybe(file);
    const fresh = current !== null && sameOthers(bytes, current);
    const id = newChangeId(harness, "import", deps.now?.() ?? new Date(), deps.random);
    const dir = path.join(changesDir(base), id);
    makePrivateDir(changesDir(base), platform);
    fs.mkdirSync(dir, { mode: 0o700 });
    writeNewPrivate(path.join(dir, "1.before"), bytes);
    // The copy must be the backup, byte for byte.
    if (sha(fs.readFileSync(path.join(dir, "1.before"))) !== sha(bytes)) {
      fs.rmSync(dir, { recursive: true, force: true });
      out.push(`backup: ${backup}, not imported (the copy differs)`);
      continue;
    }
    const at = deps.now?.() ?? new Date();
    const record = {
      id,
      at: at.toISOString(),
      order: nextOrder(at),
      tool: version,
      command: "import",
      harness,
      state: fresh ? "applied" : "imported-stale",
      parts: [
        {
          kind: "file",
          n: 1,
          label: `${harness} hooks`,
          path: realPathOf(file),
          via: null,
          existed: true,
          importedFrom: backup,
          before: factsOf(bytes, null),
          after: fresh ? factsOf(current, null) : null,
          madeDirs: [],
          state: fresh ? "applied" : "imported-stale",
        },
      ],
    };
    saveRecord(dir, record, platform);
    out.push(`change: ${id}`);
    out.push(`backup: ${backup}`);
  }
  return out;
}

/**
 * The old setup backups that a record holds a TRUE copy of: the record's
 * `<n>.before` is there and has the sha256 that the record names. Each entry:
 * `{ importedFrom, sha }`. `changes remove --setup-backups` deletes an
 * original only when its own bytes have that sha256 too (M64 SEC-09: it
 * deleted the original while the record's copy was gone, and then neither
 * was left).
 */
export function importedCopies(base) {
  const out = [];
  for (const record of listChanges(base)) {
    for (const part of record.parts ?? []) {
      if (!part.importedFrom || !part.before?.sha) continue;
      const copy = readMaybeQuiet(path.join(record.folder, `${part.n}.before`));
      if (copy !== null && sha(copy) === part.before.sha) out.push({ importedFrom: part.importedFrom, sha: part.before.sha });
    }
  }
  return out;
}

/** The name of a temporary file or an aside of the tool beside `<base name>`: `.<base name>.passerjack-<12 hex>.<kind>`. */
const BESIDE_RE = /^\.(.+)\.passerjack-[0-9a-f]{12}\.(tmp|aside)$/;

/**
 * The temporary file and the aside that a record's file parts name (`temp`,
 * `aside`), TAKEN ONLY WHEN the path is in the folder of the part's own path
 * and its name is the tool's own name for that file (M64 CONFIRM-04): a
 * record is a file of the PasserJack folder, and a path that it names is
 * deleted, so a record that a sync tool or a person changed cannot name the
 * person's own file. Each entry is `{ path, real, kind, part, record }`.
 *
 * @param {any} record
 */
export function recordedBeside(record) {
  const out = [];
  for (const part of record.parts ?? []) {
    if (part.kind !== "file" || typeof part.path !== "string") continue;
    for (const kind of ["tmp", "aside"]) {
      const p = kind === "tmp" ? part.temp : part.aside;
      if (typeof p !== "string" || path.dirname(p) !== path.dirname(part.path)) continue;
      const m = BESIDE_RE.exec(path.basename(p));
      if (m && m[1] === path.basename(part.path) && m[2] === kind) out.push({ path: p, real: part.path, kind, part, record });
    }
  }
  return out;
}

/**
 * THE FILES THAT A CHANGE LEFT BESIDE ITS TARGET (M64 SEC-13): a run that
 * died between steps 8 and 11 (a kill, a power loss, Ctrl-C in the wait that
 * Windows causes) leaves its temporary file and its aside, which the record
 * names (`temp`, `aside`, taken only beside the target with the tool's own
 * name: `recordedBeside`). Each entry is `{ path, real }`. A temporary file
 * is always one; an aside only when its bytes have the record's before sha256
 * (and the record's own copy of those bytes is true) or its after sha256. An
 * aside with any other bytes holds another program's save, which the run
 * kept on purpose and named: it stays. Never a sweep by a name pattern.
 *
 * @param {string} base
 * @param {any[]} [records] the records to read, every record by default
 */
export function changeLeftovers(base, records = listChanges(base)) {
  const out = [];
  for (const record of records) {
    for (const { path: p, real, kind, part } of recordedBeside(record)) {
      if (!fs.existsSync(p)) continue;
      if (kind === "tmp") {
        out.push({ path: p, real });
        continue;
      }
      const bytes = readMaybeQuiet(p);
      if (bytes === null) continue;
      const own = sha(bytes);
      const copy = readMaybeQuiet(path.join(record.folder ?? "", `${part.n}.before`));
      const isBefore = part.before?.sha === own && copy !== null && sha(copy) === own;
      const isAfter = part.after?.sha === own;
      if (isBefore || isAfter) out.push({ path: p, real });
    }
  }
  return out;
}

/**
 * Remove `leftovers` (`changeLeftovers`), each under the tool's lock of its
 * target, so a run of the tool that writes that file now keeps its own files.
 * Answers `{ removed, kept }`: the paths that it removed, and each path that
 * it did not with why (`lock`: a passerjack command holds the lock, which is
 * stale only after 30 s; `delete`: the system refused the delete). The
 * caller prints `removes:` only for a removed path, and `leftoverLine` for
 * each other (M64 CONFIRM-05: doctor printed `removes:` for files that it
 * did not remove).
 *
 * @param {string} base
 * @param {{ path: string, real: string }[]} leftovers
 * @param {{ platform?: string, lockWaitMs?: number }} [deps]
 */
export async function removeChangeLeftovers(base, leftovers, deps = {}) {
  const platform = deps.platform ?? process.platform;
  const removed = [];
  const kept = [];
  makePrivateDir(locksDir(base), platform);
  for (const item of leftovers) {
    try {
      await withLock(
        path.join(locksDir(base), sha(item.real)),
        async () => {
          try {
            fs.rmSync(item.path, { force: true });
            removed.push(item.path);
          } catch {
            // Windows refuses a delete of a file that another process holds open: it stays for the next fix.
            kept.push({ path: item.path, why: "delete" });
          }
        },
        { waitMs: deps.lockWaitMs ?? 500 },
      );
    } catch {
      // A run holds the file's lock (a dead run's lock is taken over only once it is stale): it stays.
      kept.push({ path: item.path, why: "lock" });
    }
  }
  return { removed, kept };
}

/**
 * The dry run's view of `removeChangeLeftovers`: true when a run holds the lock
 * of the leftover's target now (its lock file is there and not stale), so the
 * run keeps the file. A dry run that said `would remove:` for it disagreed
 * with the run.
 */
export function leftoverLockHeld(base, item) {
  try {
    return Date.now() - fs.statSync(`${path.join(locksDir(base), sha(item.real))}.lock`).mtimeMs <= LOCK_STALE_MS;
  } catch {
    return false;
  }
}

/** The line of a leftover that `removeChangeLeftovers` did not remove. */
export const leftoverLine = (item) =>
  `leftovers: not removed, ${item.path}, ${item.why === "lock" ? "a passerjack command holds the lock of its file" : "the system refused the delete"}. needs you: run passerjack doctor --fix`;

/** The bytes of `file`, or null when it cannot be read for any reason. */
function readMaybeQuiet(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/**
 * Delete the records that the person names (`ids`), every record made before
 * `before` (a Date), or every record (`all`, `uninstall --remove-changes`).
 * Prints each record that it keeps and each that it deletes. `dryRun`
 * deletes nothing.
 *
 * A RECORD IS THE ONLY POINTER TO THE FILES THAT ITS RUN LEFT BESIDE ITS
 * TARGET, and an aside can hold the only true copy of the file from before
 * the change (M64 CONFIRM-04). So for each record that is to go, its own
 * leftovers go first (`changeLeftovers`, each under the target's lock); a
 * record goes only when no temporary file or aside that it names
 * (`recordedBeside`) is still there. Else `keeps: <id>, a file that it left
 * is still there: <path>`, and the answer is 1. A record that did not finish
 * (`writing`) goes too when the person names it (M64 FINAL-01): an undo
 * refuses a program part that did not finish, so before, a Ctrl-C in
 * `claude plugin install` left a record that no command could delete.
 * Answers `{ code, lines, unknown }`: `unknown` holds the ids that no record
 * has.
 *
 * @param {{ base: string, ids?: string[], before?: Date | null, all?: boolean, dryRun?: boolean,
 *   deps?: { platform?: string, lockWaitMs?: number } }} options
 */
export async function removeChanges({ base, ids = [], before = null, all = false, dryRun = false, deps = {} }) {
  const lines = [];
  let forgot = false;
  let removed = 0;
  let kept = 0;
  const records = listChanges(base);
  for (const record of records) {
    const named = all || ids.includes(record.id) || (before && Date.parse(record.at ?? "") < before.getTime());
    if (!named) {
      lines.push(`keeps: ${record.id}`);
      continue;
    }
    const left = changeLeftovers(base, [record]);
    if (dryRun) {
      for (const item of left) lines.push(leftoverLockHeld(base, item) ? leftoverLine({ path: item.path, why: "lock" }) : `would remove: ${item.path}`);
    } else {
      const out = await removeChangeLeftovers(base, left, deps);
      for (const gone of out.removed) lines.push(`removes: ${gone}`);
      for (const item of out.kept) lines.push(leftoverLine(item));
    }
    // A leftover that a dry run would remove is not "still there"; any other recorded file is (an aside that holds
    // another program's save, a file that the lock or the system kept).
    const going = new Set(dryRun ? left.filter((item) => !leftoverLockHeld(base, item)).map((item) => item.path) : []);
    const still = recordedBeside(record).find((item) => !going.has(item.path) && fs.existsSync(item.path));
    if (still) {
      lines.push(`keeps: ${record.id}, a file that it left is still there: ${still.path}. needs you: run passerjack doctor --fix, or look at the file and delete it`);
      kept += 1;
      continue;
    }
    if (!dryRun) {
      // The time goes on record BEFORE the record goes (`forgottenAt`): the files of the change stay changed.
      if (!forgot) writeJsonAtomic(forgottenFile(base), { at: new Date(deps.now?.() ?? Date.now()).toISOString() }, { platform: deps.platform });
      forgot = true;
      fs.rmSync(record.folder, { recursive: true, force: true });
    }
    removed += 1;
    lines.push(`${dryRun ? "would delete" : "deletes"}: ${record.id}`);
  }
  const unknown = ids.filter((id) => !records.some((r) => r.id === id));
  for (const id of unknown) lines.push(`changes: no record ${id}`);
  lines.push(`changes: ${removed} ${dryRun ? "would be deleted" : "deleted"}`);
  return { code: unknown.length || kept ? 1 : 0, lines, unknown };
}

/** The file that says when a record was last deleted. It is in the records folder (0600), so it goes when `uninstall --remove-changes` removes that folder; its name is no record id, so no reader of records takes it for one. */
const forgottenFile = (base) => path.join(changesDir(base), "forgotten.json");
/**
 * WHEN A RECORD WAS LAST DELETED (`removeChanges`), in ms, or 0 for never. A deleted record does not undo its change,
 * so the Agents screen counts the deletion as a change of every program: without it, a session from before a change
 * whose record went read as newer than every change that is left (the final outside review). A text that does not
 * read counts from the last write of the file: the file is written only at a deletion, and a time of "now" at each
 * look would keep every light from green until somebody mended the file. A file that the system does not give
 * answers `Infinity`: the caller counts that as now.
 *
 * @param {string} base
 */
export function forgottenAt(base) {
  const file = forgottenFile(base);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    return error?.code === "ENOENT" ? 0 : Infinity;
  }
  try {
    const at = Date.parse(JSON.parse(text)?.at);
    if (Number.isFinite(at)) return at;
  } catch {
    // The time of the last write stands in.
  }
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return Infinity;
  }
}

/** Count, size and oldest of the records: what `doctor` says. */
export function changesSummary(base) {
  const records = listChanges(base);
  const size = records.reduce((sum, r) => sum + r.size, 0);
  return { count: records.length, size, oldest: records[0]?.at ?? null };
}
