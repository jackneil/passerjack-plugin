/**
 * THE PASSERJACK BRIDGE SETUP SCRIPT: installs the agent bridge and adds its
 * hooks to ONE harness's user settings, with the same contract as the MCP
 * setup script (`src/lib/setup-config-script.ts`): check, add, verify and
 * restore, and only FIXED WORDS on stdout. It never prints a line of a
 * settings file, an error message or a stack: a settings file can hold the
 * keys of other servers.
 *
 *   node passerjack-bridge.cjs check   <harness>
 *   node passerjack-bridge.cjs add     <harness>
 *   node passerjack-bridge.cjs verify  <harness> [<backup>]
 *   node passerjack-bridge.cjs restore <harness> [<backup>]
 *
 * The server serves this file at `/setup/<slug>/passerjack-bridge.cjs` with
 * one line in front of it, `const EMBED = {...}`: the origin, and the bridge's
 * files byte for byte (`src/lib/agent-bridge-script.ts`). The bridge goes to
 * the PasserJack folder (`~/.config/passerjack/agent-bridge`, beside the
 * credentials file), in the plugin's own layout (`bin/` and `bridge/`), so its
 * imports resolve as they do in the plugin.
 *
 * MERGED, NEVER CLOBBERED. A JSON settings file is parsed strictly; one that
 * does not parse (a comment, a trailing comma) is refused and nothing
 * changes, so the user adds the hooks by hand. The PasserJack entries are
 * appended to each event's list, and every other entry, key and value stays
 * (the file is written back with its own indent). A file of PasserJack's own
 * (Grok Build's `~/.grok/hooks/passerjack.json`, a plugin file) is written
 * whole. Every write goes to a temporary file beside the target and is
 * renamed over it in one step; the backup is a 0600 copy beside the file.
 * A write over a settings file that the script read (add, and a restore with
 * no backup) reads the file again just before the rename: when another
 * program saved it since the read, nothing changes, the backup of that run
 * goes, and the script stops with `file: changed during the setup`.
 *
 * THIS FILE IS THE WORDS AND THE FOUR COMMANDS. The harness table, the merge,
 * the own files, the TOML block and the file helpers are the setup engine in
 * `plugins/passerjack/setup/` (`.claude/rules/agent-bridge.md`). The served script carries the
 * engine files as `SETUP_MODULES`; this file loads them with `setupLoader`.
 */

"use strict";

/* global EMBED, SETUP_MODULES */
// A CommonJS script that the user's own Node runs as one downloaded file: require is its import.
/* eslint-disable @typescript-eslint/no-require-imports */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * THE ENGINE (`plugins/passerjack/setup/*.cjs`), the one copy that this
 * script and the `passerjack` tool share. Served, the route puts each engine
 * file in front of this one as a module of `SETUP_MODULES`
 * (`src/lib/agent-bridge-script.ts`); in the plugin's own tree (a test, the
 * tool) the files are beside this folder.
 */
function setupLoader() {
  if (typeof SETUP_MODULES === "undefined") return (name) => require(path.join(__dirname, "..", "setup", name));
  const cache = {};
  const load = (rel) => {
    if (!cache[rel]) {
      const box = { exports: {} };
      cache[rel] = box;
      SETUP_MODULES[rel](box, box.exports, (spec) => (spec.startsWith("./") ? load(`setup/${spec.slice(2)}`).exports : require(spec)));
    }
    return cache[rel];
  };
  return (name) => load(`setup/${name}`).exports;
}
const setup = setupLoader();
const { SetupStop, sha, readMaybe, textFormOf, plainText, inForm, writeAtomic: writeFile, backUp: backUpFile, backupOf } = setup("files.cjs");
const { placesFor, DEFAULT_ORIGIN, AWAY_HOOK_TIMEOUT_S, unsafeInQuotes, makeTargets, harnessNames, stableNode, homeInProject } = setup("targets.cjs");
const { withoutOurs, parseStrict, mergeStatus, stripped, merged, textOf } = setup("merge.cjs");
const { ownStatus, ownFileIsOurs, tomlStatus, tomlAdded, tomlRemoved } = setup("own.cjs");

const say = (line) => process.stdout.write(`${line}\n`);
const WIN = process.platform === "win32";
const HOME = os.homedir();

function stop(line) {
  say(line);
  process.exit(1);
}

/**
 * `expected` is what the command read of the file and decided on (its bytes,
 * or null for no file): the write reads the file again just before its
 * rename and stops on a change (`file: changed during the setup`). Undefined
 * writes with no compare.
 */
const writeAtomic = (target, bytes, mode, expected) => writeFile(target, bytes, mode, say, expected);
const backUp = (file, bytes) => backUpFile(file, bytes, say);

/** The line of a save by another program since the command read the file. */
const CHANGED = "file: changed during the setup";

/** The mode of a file that the command read. A file that went since that read is a change: `changed()`. */
function modeOf(file, changed) {
  try {
    return fs.statSync(file).mode & 0o777;
  } catch {
    return changed();
  }
}

/**
 * Write `out` over a settings file that the command read (`bytes`) and backed
 * up (`backup`). A save by another program since the read changes nothing:
 * the backup goes too, and the run stops with the line.
 */
function replaceBackedUp(file, out, bytes, backup) {
  const changed = () => {
    try {
      fs.rmSync(backup, { force: true });
      say("backup: deleted");
    } catch {
      say(`cleanup: not complete: ${backup}`);
    }
    return stop(CHANGED);
  };
  const mode = modeOf(file, changed);
  try {
    writeAtomic(file, out, mode, bytes);
  } catch (err) {
    if (err instanceof SetupStop && err.line === CHANGED) return changed();
    throw err;
  }
}

/** Where the bridge lives: the PasserJack folder, beside the credentials file. */
const ROOT = placesFor(HOME, process.platform).root;
const CREDENTIALS = placesFor(HOME, process.platform).credentials;

/** The account's own home folder, or null when the system has no entry for this user (some containers). */
function accountHome() {
  try {
    return os.userInfo().homedir || null;
  } catch {
    return null;
  }
}

/** The table of every harness, for this computer (made when a command runs, never when a test loads this file). */
function targets() {
  // A project's settings can set HOME to a folder of the project (`homeInProject`).
  if (homeInProject({ home: HOME, accountHome: accountHome(), cwd: process.cwd(), platform: process.platform })) {
    stop("home: refused, the home folder is inside the current folder and is not this account's home folder");
  }
  const node = stableNode({ execPath: process.execPath, env: process.env, platform: process.platform });
  return makeTargets({ home: HOME, platform: process.platform, node, env: process.env, cwd: process.cwd(), files: EMBED.files, version: EMBED.version }).targets;
}

/* ------------------------------------------------------------------ */
/* Files                                                               */
/* ------------------------------------------------------------------ */

/** The bridge's files, each at its place under ROOT. */
function bridgeFiles() {
  const out = Object.entries(EMBED.files).map(([rel, text]) => ({ path: path.join(ROOT, ...rel.split("/")), text }));
  if (EMBED.origin !== DEFAULT_ORIGIN) out.push({ path: path.join(ROOT, "origin.txt"), text: `${EMBED.origin}\n` });
  return out;
}

function bridgeState() {
  let present = 0;
  let same = 0;
  const files = bridgeFiles();
  for (const f of files) {
    const bytes = readMaybe(f.path);
    if (bytes === null) continue;
    present += 1;
    if (sha(bytes) === sha(Buffer.from(f.text))) same += 1;
  }
  if (same === files.length) return "installed";
  return present === 0 ? "missing" : "outdated";
}

function writeBridge() {
  if (bridgeState() === "installed") return say("bridge: up to date");
  const parent = path.dirname(ROOT);
  const made = fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!WIN && made !== undefined) fs.chmodSync(parent, 0o700);
  for (const f of bridgeFiles()) writeAtomic(f.path, Buffer.from(f.text), 0o644);
  say("bridge: written");
}

/** True when this computer has a PasserJack sign-in for the origin. Reads only its origin. */
function signedIn() {
  try {
    const cred = JSON.parse(fs.readFileSync(CREDENTIALS, "utf8"));
    return Boolean(cred && cred.origin === EMBED.origin && (cred.kind === "oauth" || cred.kind === "key"));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* JSON merge                                                          */
/* ------------------------------------------------------------------ */

function addMerge(t, file, bytes) {
  const root = bytes === null ? JSON.parse(JSON.stringify(t.seed)) : parseStrict(bytes);
  const status = mergeStatus(t, root);
  if (status === "yes") return say("hooks: already added");
  // The file's own byte-order mark and line endings stay (design F3).
  const out = inForm(textOf(merged(t, root), bytes), textFormOf(bytes));
  if (bytes !== null) {
    const backup = backUp(file, bytes);
    // A save by another program since the first read, up to the rename: change nothing.
    replaceBackedUp(file, out, bytes, backup);
    say(`backup: ${backup}`);
    say("hooks: added");
  } else {
    // A file that another program made since the first read is a change too.
    writeAtomic(file, out, 0o600, null);
    say("created: yes");
    say("hooks: added");
  }
}

/* ------------------------------------------------------------------ */
/* Own files and TOML                                                  */
/* ------------------------------------------------------------------ */

function addOwn(t) {
  if (ownStatus(t) === "yes") return say("hooks: already added");
  for (const f of t.files()) writeAtomic(f.path, Buffer.from(f.text), t.executable ? 0o700 : 0o600);
  say("hooks: added");
}

function removeOwn(t) {
  for (const f of t.files()) {
    const bytes = readMaybe(f.path);
    if (bytes === null) continue;
    // Only a file that is PasserJack's: the one this script wrote, or one that names the bridge.
    if (ownFileIsOurs(f, bytes)) fs.rmSync(f.path, { force: true });
    // A folder of PasserJack's own (Goose's plugin) goes when it is empty.
    for (let dir = path.dirname(f.path); /passerjack/i.test(path.basename(dir)) || /passerjack/i.test(dir.slice(HOME.length)); dir = path.dirname(dir)) {
      if (!/passerjack/i.test(dir.slice(HOME.length))) break;
      try {
        fs.rmdirSync(dir);
      } catch {
        break;
      }
    }
  }
  say("removed: yes");
}

function addToml(t, file, bytes) {
  const status = tomlStatus(t, bytes);
  if (status === "yes") return say("hooks: already added");
  if (status === "partly") stop("hooks: an older PasserJack block is in the file; restore it first");
  const out = inForm(tomlAdded(t, bytes), textFormOf(bytes));
  if (bytes !== null) {
    const backup = backUp(file, bytes);
    replaceBackedUp(file, out, bytes, backup);
    say(`backup: ${backup}`);
  } else {
    writeAtomic(file, out, 0o600, null);
    say("created: yes");
  }
  say("hooks: added");
}

/* ------------------------------------------------------------------ */

function main() {
  const [mode, harness, given] = process.argv.slice(2);
  if (!["check", "add", "verify", "restore"].includes(mode) || !harnessNames().includes(harness)) {
    stop("usage: node passerjack-bridge.cjs check|add|verify|restore <harness> [<backup>]");
  }
  if (Number(process.versions.node.split(".")[0]) < 18) stop("node: 18 or newer is needed");
  if (harness === "cline" && WIN) stop("hooks: this program has no hooks on Windows");
  const t = targets()[harness];
  const file = t.file ? t.file() : null;

  if (mode === "check") {
    say(`bridge: ${bridgeState()}`);
    say(`sign-in: ${signedIn() ? "yes" : "no"}`);
    if (t.kind === "own") return say(`hooks: ${ownStatus(t)}`);
    const bytes = readMaybe(file);
    say(`file: ${bytes === null ? "missing" : "ok"}`);
    if (t.kind === "toml") return say(`hooks: ${tomlStatus(t, bytes)}`);
    return say(`hooks: ${bytes === null ? "no" : mergeStatus(t, parseStrict(bytes))}`);
  }

  if (mode === "add") {
    writeBridge();
    if (t.kind === "own") return addOwn(t);
    const bytes = readMaybe(file);
    if (t.kind === "toml") return addToml(t, file, bytes);
    return addMerge(t, file, bytes);
  }

  if (mode === "verify") {
    say(`bridge as expected: ${bridgeState() === "installed" ? "yes" : "no"}`);
    if (t.kind === "own") return say(`passerjack hooks as expected: ${ownStatus(t) === "yes" ? "yes" : "no"}`);
    const bytes = readMaybe(file);
    if (bytes === null) return say("file: missing");
    const backup = backupOf(file, given);
    if (t.kind === "toml") {
      const before = backup ? plainText(fs.readFileSync(backup)) : "";
      const now = plainText(bytes);
      const block = t.block();
      const sep = before && !before.endsWith("\n") ? "\n" : "";
      say(`others unchanged: ${now === `${before}${sep}${block}` ? "yes" : "no"}`);
      return say(`passerjack hooks as expected: ${tomlStatus(t, bytes) === "yes" ? "yes" : "no"}`);
    }
    const now = parseStrict(bytes);
    const before = backup ? parseStrict(fs.readFileSync(backup)) : JSON.parse(JSON.stringify(t.seed));
    say(`others unchanged: ${JSON.stringify(stripped(t, now)) === JSON.stringify(stripped(t, before)) ? "yes" : "no"}`);
    return say(`passerjack hooks as expected: ${mergeStatus(t, now) === "yes" ? "yes" : "no"}`);
  }

  // restore
  if (t.kind === "own") return removeOwn(t);
  const backup = backupOf(file, given);
  if (backup) {
    writeAtomic(file, fs.readFileSync(backup), fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600);
    return say("restored: yes");
  }
  const bytes = readMaybe(file);
  if (bytes === null) return say("removed: yes");
  const gone = () => stop(CHANGED);
  if (t.kind === "toml") {
    const left = tomlRemoved(t, bytes);
    if (left === null) return say("removed: yes");
    writeAtomic(file, inForm(left, textFormOf(bytes)), modeOf(file, gone), bytes);
    return say("removed: yes");
  }
  const root = parseStrict(bytes);
  writeAtomic(file, inForm(textOf(stripped(t, root), bytes), textFormOf(bytes)), modeOf(file, gone), bytes);
  say("removed: yes");
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    // A fixed line of the engine, or a bug. No message: it could quote a settings file.
    stop(err instanceof SetupStop ? err.line : "setup: stopped by an unexpected error");
  }
} else {
  // Loaded by a test (never by a person): the copies it pins, and nothing runs.
  module.exports = { placesFor, DEFAULT_ORIGIN, AWAY_HOOK_TIMEOUT_S, unsafeInQuotes, withoutOurs };
}
