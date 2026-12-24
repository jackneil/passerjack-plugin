/**
 * THE HELPER OF THE AGENTS SCREEN ("Agents on this computer").
 *
 * The owner chose one Terminal line the first time and buttons after it. The
 * buttons are a page that this tool serves on 127.0.0.1, so one small Node
 * process for each person must listen there after a restart of the computer.
 * That process is `passerjack agents --serve`. This file installs it, starts
 * it at each sign-in, stops it and takes it out:
 *
 *   - macOS: a launch agent, `~/Library/LaunchAgents/com.passerjack.agents.plist`.
 *   - Windows: one value of the person's own Run key and one start file.
 *   - Other systems: none. `passerjack agents --serve` in a terminal is the way in.
 *
 * WHAT IT WRITES in the PasserJack folder: `tool/<version>/`, a copy of this
 * tool (npm can clean the npx cache while the helper runs from it),
 * `agents-screen.json` (0600), the key of the screen, its port and the PATH of
 * the terminal, and `agents-browsers.json` (0600), the public key of each
 * browser that a person connected to the screen. Only the server of the screen
 * writes the second file while it runs.
 *
 * THE PATH. launchd and Windows start a program with a short PATH, on which
 * `claude`, `codex`, `grok` and `agy` are not found, and the Node that a hook
 * names can be another one (Codex then asks for its trust again). So the
 * install records the PATH of the terminal that ran it, and the server takes
 * it (`applyRecordedPath`) before it reads anything.
 *
 * launchd AND THE REGISTRY DO NOT KNOW `HOME`. `gui/<uid>` and `HKCU` belong
 * to the account. A run with another home folder (a test, a walk in a
 * temporary folder) would load a real job into the real account, so such a
 * run makes no call to the system and says so (`foreignHome`).
 *
 * THE START FILE IS A CHANGE RECORD like each file that the tool writes for
 * another program: its exact bytes from before, and an undo by sha256. The
 * record's harness is `agents-screen`. `remove` does not take that word, so a
 * refused undo gets its next step here (`refuseHelperUndo`).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { withLock, writeJsonAtomic, removeLeftoverTemps } from "../bin/credentials.mjs";
import { applyChange, locksDir, undoChange } from "../setup/changes.mjs";
import { dryRunLines } from "../setup/plan.mjs";
import { isProgramFile, processListPlaces } from "../setup/running.mjs";
import { HELPER_PART as SCREEN, HELPER_RECORD as RECORD, SCREEN_HARNESSES } from "./agents-engine.mjs";
import { MAX_BROWSERS, SCREEN_KEY_RE, SCREEN_PORT, callTool, isScreenPort, newScreenKey, probeScreen, screenPort, wholeBrowser } from "./agents-server.mjs";
import { NPX_MARK, TOOL_ROOT, TOOL_VERSION, confirm, fencedPath } from "./passerjack.mjs";
import { atLeast, carriedPluginVersion } from "./setup.mjs";

const require = createRequire(import.meta.url);
const { SetupStop, sha } = require("../setup/files.cjs");
const { identityOf, stableNode, unsafeInQuotes } = require("../setup/targets.cjs");

/** The one port, by the name that the website's test reads (`tests/unit/agent-install.test.ts`). */
export { SCREEN_PORT as AGENTS_PORT };

/** The name of the helper for launchd. */
export const HELPER_LABEL = "com.passerjack.agents";

const VERSION_RE = /^\d+\.\d+\.\d+$/;

const SERVE = "needs you: run passerjack agents --serve and keep the terminal open";
const HOME_REFUSED = `${SCREEN}: refused, the home folder is not this account's home folder. ${SERVE}`;
const INSTALL = { command: "agents", args: ["--install"] };

const isFileOf = (ctx) => ctx.deps.isFile ?? isProgramFile("win32"); // A file, on each system: the script needs no x bit.
const sleepOf = (ctx) => ctx.deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

/** How often, and for how long, a wait for the system looks again. */
const STEP_MS = 250;
/** launchd ends the old job in 5 s, then kills it. */
const STOP_WAIT_MS = 10_000;
/** A Node process on a busy computer needs some seconds to listen. */
const START_WAIT_MS = 20_000;
/** The whole change: the stop, the copy and the start, with room. The lock is stale after it. */
const LOCK_MS = 120_000;

/** Ask `test` until it answers true, for `ms`. Answers whether it did. */
async function until(ctx, test, ms) {
  for (let left = Math.ceil(ms / STEP_MS); ; left -= 1) {
    if (await test()) return true;
    if (left <= 0) return false;
    await sleepOf(ctx)(STEP_MS);
  }
}

// ---------------------------------------------------------------------------
// THE STATE FILE
// ---------------------------------------------------------------------------

const screenFile = (ctx) => path.join(ctx.base, "agents-screen.json");

/**
 * The state of the screen, `{ v: 1, key, port, path, toolDir, installedAt }`,
 * or null when there is none or it is not whole. `toolDir` and `installedAt`
 * are null while no helper is installed. A value of this file is shown or
 * compared, and never chooses what is deleted.
 *
 * @param {any} ctx
 * @returns {{ v: 1, key: string, port: number, path: string, toolDir: string | null, installedAt: string | null } | null}
 */
export function readScreenFile(ctx) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(screenFile(ctx), "utf8"));
  } catch {
    return null;
  }
  const textOrNull = (v) => v === null || typeof v === "string";
  if (value?.v !== 1 || !SCREEN_KEY_RE.test(value.key) || !isScreenPort(value.port) || typeof value.path !== "string" || !textOrNull(value.toolDir ?? null) || !textOrNull(value.installedAt ?? null)) return null;
  return { v: 1, key: value.key, port: value.port, path: value.path, toolDir: value.toolDir ?? null, installedAt: value.installedAt ?? null };
}

/**
 * Write the fields of `data` into the state file (0600 in a 0700 folder) and
 * keep the others. The first write makes the key. Answers the whole state.
 * The key is the tool's secret: no browser gets it, and no command changes it.
 *
 * A NEW KEY APPROVES NOBODY. A list of browsers that is there with no state
 * file is from an old key (a removal that stopped half way), and its browsers
 * would get in with no number. So the list goes BEFORE the new key is written:
 * a list that cannot be deleted leaves no key, and nothing opens.
 *
 * @param {any} ctx
 * @param {{ key?: string, port?: number, path?: string, toolDir?: string | null, installedAt?: string | null }} data
 */
export function writeScreenFile(ctx, data) {
  const there = readScreenFile(ctx);
  if (!there) removeBrowsersFile(ctx);
  const before = there ?? { key: newScreenKey(), port: screenPort(ctx.env), path: "", toolDir: null, installedAt: null };
  const state = { v: /** @type {const} */ (1), key: data.key ?? before.key, port: data.port ?? before.port, path: data.path ?? before.path, toolDir: data.toolDir === undefined ? before.toolDir : data.toolDir, installedAt: data.installedAt === undefined ? before.installedAt : data.installedAt };
  writeJsonAtomic(screenFile(ctx), state, { platform: ctx.platform });
  return state;
}

// ---------------------------------------------------------------------------
// THE BROWSERS OF THE SCREEN
// ---------------------------------------------------------------------------

const browsersFile = (ctx) => path.join(ctx.base, "agents-browsers.json");

/** What the file holds of a list: its whole entries, `MAX_BROWSERS` at most, and no field that is not of the file. */
const listed = (list) => list.filter(wholeBrowser).slice(0, MAX_BROWSERS).map(({ id, x, y, addedAt, usedAt }) => ({ id, x, y, addedAt, usedAt }));

/**
 * THE BROWSERS THAT A PERSON APPROVED FOR THE SCREEN, `[{ id, x, y, addedAt,
 * usedAt }]`: the public key of each (a point of P-256) and two times. The
 * file holds no secret. It is a file of its own, and not a field of the state
 * file, because the SERVER of the screen is its only writer while it runs, and
 * the tool is the only writer of the state file. An entry that is not whole is
 * left out; a file that does not read is no browsers.
 *
 * @param {any} ctx
 * @returns {{ id: string, x: string, y: string, addedAt: number, usedAt: number }[]}
 */
export function readBrowsersFile(ctx) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(browsersFile(ctx), "utf8"));
  } catch {
    return [];
  }
  return value?.v === 1 && Array.isArray(value.browsers) ? listed(value.browsers) : [];
}

/** Write the list (0600 in a 0700 folder). For the server of the screen only. */
export function writeBrowsersFile(ctx, list) {
  writeJsonAtomic(browsersFile(ctx), { v: 1, browsers: listed(list) }, { platform: ctx.platform });
}

/** Take the file out: every browser must show its number again. Only while no server of the screen runs. */
export function removeBrowsersFile(ctx) {
  fs.rmSync(browsersFile(ctx), { force: true });
  removeLeftoverTemps(browsersFile(ctx));
}

/**
 * THE PATH TO RECORD: the terminal's, less what belongs to one project
 * (`fencedPath`: the helper runs later from the home folder, where no fence
 * can tell a project's folder), and less the folders that npm puts in front
 * for one run (`set-path.js` of `@npmcli/run-script`): the npx cache, the
 * `node_modules/.bin` of the current folder and of each folder above it, and
 * `node-gyp-bin`. Any other folder with such a name is the person's own.
 *
 * @param {any} ctx
 */
export function recordedPath(ctx) {
  const p = ctx.platform === "win32" ? path.win32 : path.posix;
  const ofOneRun = (dir) => {
    const parts = dir.split(/[\\/]+/).filter(Boolean);
    if (parts.includes("_npx") || parts.at(-1) === "node-gyp-bin") return true;
    if (parts.at(-1) !== ".bin" || parts.at(-2) !== "node_modules") return false;
    const from = p.relative(p.resolve(dir, "..", ".."), ctx.cwd);
    return !from.startsWith("..") && !p.isAbsolute(from);
  };
  const separator = ctx.platform === "win32" ? ";" : ":";
  const dirs = fencedPath({ env: ctx.env, platform: ctx.platform, cwd: ctx.cwd, home: ctx.home }).split(separator);
  return [...new Set(dirs.filter((dir) => dir && !ofOneRun(dir)))].join(separator);
}

/**
 * Give this run the PATH that the install recorded, in place: the finder and
 * each program that starts read the same object. Answers the PATH, or null
 * when none is recorded (the PATH then stays as it is).
 *
 * @param {any} ctx
 */
export function applyRecordedPath(ctx) {
  const recorded = readScreenFile(ctx)?.path;
  if (!recorded) return null;
  // Windows writes the name as `Path`: a second name beside it would leave two answers.
  const names = ctx.platform === "win32" ? Object.keys(ctx.env).filter((name) => name.toLowerCase() === "path") : ["PATH"];
  for (const name of names.length ? names : ["Path"]) ctx.env[name] = recorded;
  return recorded;
}

/** The programs of the four rows. */
const ROW_PROGRAMS = SCREEN_HARNESSES.map((row) => row.program);

/**
 * A program of a row that THIS terminal finds and the recorded PATH does not (the final outside review, grok): the
 * person installed it after the helper, and the row said "not installed" for a program that the terminal runs. The
 * install then records the PATH of this terminal again. Another PATH alone is no reason: each terminal has its own.
 *
 * @param {any} ctx
 */
export function pathLost(ctx) {
  const kept = readScreenFile(ctx)?.path;
  if (!kept || typeof ctx.programPath !== "function") return false;
  const names = Object.keys(ctx.env).filter((name) => name.toLowerCase() === "path");
  if (!names.length) return false;
  const mine = names.map((name) => [name, ctx.env[name]]);
  const here = ROW_PROGRAMS.map((name) => Boolean(ctx.programPath(name)));
  try {
    for (const name of names) ctx.env[name] = kept;
    return ROW_PROGRAMS.some((name, i) => here[i] && !ctx.programPath(name));
  } finally {
    for (const [name, value] of mine) ctx.env[name] = value;
  }
}

// ---------------------------------------------------------------------------
// HOW EACH SYSTEM STARTS A PROGRAM AT THE SIGN-IN
// ---------------------------------------------------------------------------

const xml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const unxml = (text) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/**
 * THE LAUNCH AGENT. `KeepAlive` with `SuccessfulExit` false starts the helper
 * again after a crash and leaves it alone after `agents --stop`. The home
 * folder is the working folder, because the project fence is empty there. No
 * log file: a program's output can hold a person's text.
 *
 * @param {{ node: string, script: string, home: string }} spec
 */
export function plistText({ node, script, home }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${HELPER_LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		<string>${xml(node)}</string>
		<string>${xml(script)}</string>
		<string>agents</string>
		<string>--serve</string>
	</array>
	<key>WorkingDirectory</key>
	<string>${xml(home)}</string>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ProcessType</key>
	<string>Background</string>
</dict>
</plist>
`;
}

/** The Node and the script that a plist of this file starts, or null for any other text. */
export function readPlist(text) {
  const m = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>\s*<string>([^<]*)<\/string>/.exec(text);
  return m ? { node: unxml(m[1]), script: unxml(m[2]) } : null;
}

const asciiJson = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * THE START FILE OF WINDOWS, which `wscript.exe` runs at the sign-in.
 *
 * WHY THIS WAY (read on the web, 2026-12-23):
 *   - `node.exe` is a console program. Windows gives it a console window when
 *     Explorer starts it from the Run key. `wscript.exe` has no console, and its
 *     `Run` starts Node with the window hidden (0) and does not wait (false).
 *   - `schtasks /sc onlogon` answers "Access is denied" without an administrator
 *     (superuser.com/questions/1876806).
 *   - `conhost.exe --headless <folder>\node.exe` in the Run key is, word for
 *     word, how the EtherRAT malware starts itself, and security tools look for
 *     it (thehackernews.com/2026/04/etherrat-distribution-spoofing.html). The
 *     people who write conhost say that the flag is "almost certainly not what
 *     you want" (github.com/microsoft/terminal/issues/17178).
 *   - VBScript leaves Windows: off by default from 2027 (Microsoft's "VBScript
 *     deprecation: Frequently asked questions"), and gone on some computers now
 *     (github.com/NousResearch/hermes-agent/issues/107197). JScript is another
 *     engine: that project's JScript start file ran on a computer with no
 *     VBScript (its pull request 107218). `//E:JScript` names the engine, because
 *     an editor can own the `.js` file type.
 *
 * NOT PROVEN ON A WINDOWS COMPUTER YET. Windows Script Host can be off by a
 * policy: then nothing starts, the install says so, and `agents --serve` works.
 *
 * The file holds only ASCII: Windows Script Host reads a file with no mark in
 * the computer's old code page, and a person's name can hold any letter.
 *
 * @param {{ node: string, script: string, home: string }} spec
 */
export function startFileText({ node, script, home }) {
  return `// PasserJack: starts the screen "Agents on this computer" when you sign in to Windows.
// The command "passerjack agents --install" wrote this file. "passerjack agents --remove" takes it out.
var start = ${asciiJson({ node, script, home })};
var shell = new ActiveXObject("WScript.Shell");
shell.CurrentDirectory = start.home;
shell.Run('"' + start.node + '" "' + start.script + '" agents --serve', 0, false);
`;
}

/** The Node and the script that a start file of this tool starts, or null for any other text. */
export function readStartFile(text) {
  try {
    const { node, script } = JSON.parse(/^var start = (\{.*\});$/m.exec(text)?.[1] ?? "");
    return typeof node === "string" && typeof script === "string" ? { node, script } : null;
  } catch {
    return null;
  }
}

/** Windows starts no value of the Run key that has more characters (Microsoft, "Run and RunOnce Registry Keys"). */
const RUN_VALUE_MAX = 260;
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_NAME = "PasserJackAgents";
const WSCRIPT_ARGS = ["//B", "//Nologo", "//E:JScript"];

/** The value of the Run key, or null when it is too long for Windows. It names the start file, so a new version leaves it as it is. */
export function runValue({ system32, file }) {
  const value = `"${path.win32.join(system32, "wscript.exe")}" ${WSCRIPT_ARGS.join(" ")} "${file}"`;
  return value.length > RUN_VALUE_MAX ? null : value;
}

/**
 * The line of a path that the start file cannot hold, or null. A plist takes
 * each character but a control character. On Windows `Run` fills in `%NAME%`,
 * and the path stands in double quotes.
 *
 * @param {string} platform
 * @param {{ node: string, script: string, home: string }} spec
 */
export function startRefusal(platform, { node, script, home }) {
  const bad = (text) => /[\u0000-\u001f\u007f]/.test(text) || (platform === "win32" && unsafeInQuotes(text, "win32"));
  return [node, script, home].some(bad) ? `${SCREEN}: refused, a path has a character that the start file cannot hold. ${SERVE}` : null;
}

/** launchd: one job of the person's own session. Only the exit code of `print` is read; its text is not an interface. */
function macStarter(ctx) {
  const uid = ctx.deps.uid ?? process.getuid?.();
  const launchctl = "/bin/launchctl";
  const file = path.join(ctx.home, "Library", "LaunchAgents", `${HELPER_LABEL}.plist`);
  const job = `gui/${uid}/${HELPER_LABEL}`;
  const start = { program: launchctl, args: ["bootstrap", `gui/${uid}`, file] };
  const stop = { program: launchctl, args: ["bootout", job] };
  // true, false, or null when launchctl gave no answer (it did not start, or it was stopped at its time limit).
  const loaded = async () => {
    const { status } = await ctx.runProgram(launchctl, ["print", job]);
    return status === 0 ? true : typeof status === "number" && status > 0 ? false : null;
  };
  return {
    file,
    text: plistText,
    read: readPlist,
    refusal: null,
    start,
    stop,
    /** Is the helper on for the next sign-in, and does the system run it now? */
    registered: loaded,
    loaded,
    // The plist is the entry. launchd reads it when it loads the job, so the start is a part of the same record, and
    // the undo of the record ends the job before it takes the file out.
    addParts: async (changed) => (changed ? [{ kind: "program", label: SCREEN, ...start, undoArgs: stop.args, has: ["print", job], nothingToUndoWhen: "absent" }] : []),
    takeParts: async () => [],
    startsInRecord: true,
  };
}

/** Windows: the person's own Run key, by `reg.exe` and `wscript.exe` of the Windows folder. Nothing runs the helper again after a crash. */
function windowsStarter(ctx) {
  const system32 = path.win32.dirname(processListPlaces({ platform: "win32", env: ctx.env })[0]);
  const reg = path.win32.join(system32, "reg.exe");
  const file = path.join(ctx.base, "agents-start.js");
  const value = runValue({ system32, file });
  const query = ["query", RUN_KEY, "/v", RUN_NAME];
  const add = ["add", RUN_KEY, "/v", RUN_NAME, "/t", "REG_SZ", "/d", value ?? "", "/f"];
  const drop = ["delete", RUN_KEY, "/v", RUN_NAME, "/f"];
  // reg.exe writes in the console's code page: a letter that it cannot spell is any text here.
  const same = new RegExp(`\\sREG_SZ\\s+${(value ?? "").replace(/[\\^$.*+?()[\]{}|]/g, "\\$&").replace(/[^\x20-\x7e]+/g, ".+")}\\s*$`, "im");
  const registered = async () => same.test((await ctx.readProgram(reg, query)) ?? "");
  return {
    file,
    text: startFileText,
    read: readStartFile,
    refusal: value === null ? `${SCREEN}: refused, the path of the PasserJack folder is too long for the start entry of Windows. ${SERVE}` : null,
    start: { program: path.win32.join(system32, "wscript.exe"), args: [...WSCRIPT_ARGS, file] },
    stop: null,
    registered,
    loaded: async () => false,
    addParts: async () => ((await registered()) ? [] : [{ kind: "program", label: SCREEN, program: reg, args: add, undoArgs: drop, has: query, nothingToUndoWhen: "absent" }]),
    // null: the registry gave no answer. "Not there" would delete the tool and leave its start entry (the final outside review, codex).
    takeParts: async () => {
      const { status } = await ctx.runProgram(reg, query);
      if (status === 0) return [{ kind: "program", label: SCREEN, program: reg, args: drop, undoArgs: add, has: query, nothingToUndoWhen: "present" }];
      return typeof status === "number" && status > 0 ? [] : null;
    },
    startsInRecord: false,
  };
}

const starterOf = (ctx) => (ctx.platform === "darwin" ? macStarter(ctx) : ctx.platform === "win32" ? windowsStarter(ctx) : null);

/**
 * Does this run have another home folder than the account's? Then no call may
 * reach launchd or the registry. A runner of the caller's own changes nothing
 * here: a job of the screen gives its runner to every verb, and that one
 * starts real programs. A test names its temporary home in `accountHome`. An
 * account with no entry in the system's list is refused too: nothing shows
 * that the home folder is its own.
 */
function foreignHome(ctx) {
  let own = ctx.deps.accountHome ?? null;
  try {
    own ??= os.userInfo().homedir;
  } catch {
    own = null;
  }
  const id = own ? identityOf(own) : null;
  return id === null || id !== identityOf(ctx.home);
}

/**
 * THE SCREEN'S OWN DOOR: who has the port, and the request to stop. Both are
 * functions of `agents-server.mjs`. `probe` proves that the listener holds the
 * key. `quit` is a request that the key signs. Neither sends the key. `quit`
 * answers the status: 200 it stops, 409 it makes a change now.
 */
const doorOf = (ctx) => ctx.deps.screenDoor ?? { probe: probeScreen, quit: async ({ port, key }) => (await callTool({ port, key, door: "quit" })).status };

// ---------------------------------------------------------------------------
// THE STATE
// ---------------------------------------------------------------------------

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The version in the path of the script that the start file names (`.../tool/<version>/cli/passerjack.mjs`), or null. */
const versionOf = (script) => {
  const word = String(script).split(/[\\/]/).at(-3) ?? "";
  return VERSION_RE.test(word) ? word : null;
};

/**
 * THE STATE OF THE SCREEN on this computer:
 *   - `on`: it answers, and the helper starts it at each sign-in.
 *   - `foreground`: it answers, and no helper starts it (a terminal runs `agents --serve`).
 *   - `not-running`: the helper is installed, and nothing answers.
 *   - `port-in-use`, `other-user`, `no-answer`: the helper is installed, and what has the port is not proved to be
 *     this screen (`PORT_TAKEN`).
 *   - `not-installed`, and `not-supported` on a system with no helper.
 * `broken` says that the files which the helper starts are not all there.
 *
 * With no file of the screen in this home it starts no program and asks no
 * port: doctor costs nothing there, and the screen of another home folder on
 * the same port is not this one.
 *
 * @param {any} ctx
 * @returns {Promise<{ state: "on" | "foreground" | "not-running" | "port-in-use" | "other-user" | "no-answer" | "not-installed" | "not-supported", port: number, installed: boolean, supported: boolean, version: string | null, broken: boolean }>}
 */
export async function helperState(ctx) {
  const how = starterOf(ctx);
  const file = readScreenFile(ctx);
  const text = how ? readText(how.file) : null;
  const names = how && text !== null ? how.read(text) : null;
  const installed = text !== null;
  const there = isFileOf(ctx);
  const out = { port: file?.port ?? screenPort(ctx.env), installed, supported: how !== null, version: names ? versionOf(names.script) : null, broken: installed && !(file && names && there(names.node) && there(names.script)) };
  const none = /** @type {const} */ (how ? "not-installed" : "not-supported");
  if (!installed && !file) return { ...out, state: none };
  const answer = file ? await doorOf(ctx).probe({ port: file.port, key: file.key }) : "none";
  if (answer === "ours") return { ...out, state: how && installed && !foreignHome(ctx) && (await how.registered()) ? "on" : "foreground" };
  if (!installed) return { ...out, state: none };
  return { ...out, state: PORT_TAKEN[answer]?.state ?? "not-running" };
}

const onLine = (port) => `${SCREEN}: on, port ${port}`;

/**
 * WHAT HAS THE PORT WHEN IT IS NOT PROVED TO BE THIS SCREEN, by the answer of `probeScreen`: the state of the helper,
 * and the one line of doctor, the install and `--serve`. Each line has a step that this person can do: nobody can
 * close a program of another user, and a program that did not answer can be this screen.
 */
const PORT_TAKEN = {
  other: { state: "port-in-use", line: (port) => `${SCREEN}: the port is in use by another program. needs you: close the program that uses port ${port}, then run passerjack agents --install` },
  another: { state: "other-user", line: (port) => `${SCREEN}: another user of this computer has the screen on port ${port}. needs you: ask that user to sign out of this computer, then run passerjack agents --install` },
  silent: { state: "no-answer", line: (port) => `${SCREEN}: the program on port ${port} did not answer. needs you: wait one minute, then run passerjack agents --install. If this line stays, sign out of this computer and sign in again` },
};

/** The line of a port that is taken, or null for the answers "ours" and "none". */
export const takenLine = (answer, port) => PORT_TAKEN[answer]?.line(port) ?? null;

/**
 * Doctor's lines for the helper, in the shape of the findings of
 * `cli/setup.mjs`. `not-added` is no problem: the screen is a choice of the
 * person's. Its line names the command and its `fix` is null, because
 * `doctor --fix` and the screen's own button run each `fix`, and neither one
 * may install a program that the person did not ask for. None on a system with
 * no helper.
 *
 * @param {any} ctx
 * @returns {Promise<{ harness: null, part: string, state: "ok" | "problem" | "needs-you" | "not-added", line: string, fix: { command: string, args: string[] } | null, needsYou: string | null }[]>}
 */
export async function helperFindings(ctx) {
  const now = await helperState(ctx);
  const one = (state, line) => [{ harness: null, part: SCREEN, state, line, fix: state === "problem" ? { ...INSTALL } : null, needsYou: line.includes("needs you: ") ? line.slice(line.indexOf("needs you: ")) : null }];
  const FIX = "fix: passerjack agents --install";
  // A helper that nobody installed is a choice and has no fix: its line names the command with other words than `fix:`.
  const ADD = "To add it: passerjack agents --install";
  const KEEP = "To keep it on: passerjack agents --install";
  if (now.state === "not-supported") return [];
  if (now.state === "foreground") return one(now.installed ? "problem" : "not-added", `${onLine(now.port)}, but nothing starts it at the next sign-in. ${now.installed ? FIX : KEEP}`);
  if (now.state === "not-installed") return one("not-added", `${SCREEN}: not installed. ${ADD}`);
  const taken = Object.values(PORT_TAKEN).find((t) => t.state === now.state);
  if (taken) return one("needs-you", taken.line(now.port));
  if (now.broken) return one("problem", `${SCREEN}: installed, the files that it starts are not there. ${FIX}`);
  // Nothing runs the helper again on Windows after a crash (`windowsStarter`), so the line says when it comes back.
  if (now.state === "not-running") return one("problem", `${SCREEN}: installed, not running. ${ctx.platform === "win32" ? "On Windows it starts again at your next sign-in, or when you run passerjack agents. " : ""}${FIX}`);
  if (now.version && !atLeast(now.version, TOOL_VERSION)) return one("problem", `${SCREEN}: on, port ${now.port}, version ${now.version}, older than this tool. ${FIX}`);
  return one("ok", onLine(now.port));
}

// ---------------------------------------------------------------------------
// THE COPY OF THE TOOL
// ---------------------------------------------------------------------------

const toolFolder = (ctx) => path.join(ctx.base, "tool");

/** A folder that `copyTool` was making or replacing when its run died. */
const LEFT_RE = /^\.\d+\.\d+\.\d+-[0-9a-f]{12}\.(?:tmp|old)$/;

/** The copies in the tool folder: by their names only, so a file of a person's stays. */
function copies(ctx) {
  try {
    return fs.readdirSync(toolFolder(ctx)).filter((name) => VERSION_RE.test(name) || LEFT_RE.test(name));
  } catch {
    return [];
  }
}

/** Each file under `root`, by its path with `/`, in the four folders and the two files that the tool needs. */
function filesUnder(root, { hidden = false } = {}) {
  const files = new Map();
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(root, ...rel.split("/")), { withFileTypes: true })) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      // An editor's file or `.DS_Store` in a copy of the source is not the tool's.
      if (entry.name.startsWith(".") && !hidden) continue;
      if (entry.isDirectory()) walk(at);
      else if (entry.isFile()) files.set(at, fs.readFileSync(path.join(root, ...at.split("/"))));
      else throw new SetupStop(`refused, ${path.join(root, at)} is a link`);
    }
  };
  if (hidden) walk("");
  else for (const folder of ["bin", "bridge", "setup", "cli"]) walk(folder);
  return files;
}

/** THE TOOL AS THE HELPER NEEDS IT: this copy's own files, and the sign of an npx run. */
function toolFiles(ctx) {
  const files = filesUnder(TOOL_ROOT);
  files.set("plugin-version.json", readBytes(path.join(TOOL_ROOT, "plugin-version.json")) ?? Buffer.from(`${JSON.stringify({ version: carriedPluginVersion() })}\n`));
  const manifest = readBytes(path.join(TOOL_ROOT, "package.json"));
  if (manifest) files.set("package.json", manifest);
  if (ctx.program !== "passerjack") files.set(NPX_MARK, Buffer.from("1\n"));
  return files;
}

function readBytes(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/** Does `folder` hold exactly `files`? A copy of the same version can hold other bytes. */
function holds(folder, files) {
  let there;
  try {
    there = filesUnder(folder, { hidden: true });
  } catch {
    return false;
  }
  return there.size === files.size && [...files].every(([rel, bytes]) => there.get(rel)?.equals(bytes));
}

/** Write `files` as a new private folder beside the copies. It is not used until `swapIn`. */
function stage(ctx, files) {
  const temp = path.join(toolFolder(ctx), `.${TOOL_VERSION}-${crypto.randomBytes(6).toString("hex")}.tmp`);
  try {
    fs.mkdirSync(temp, { recursive: true, mode: 0o700 });
    for (const [rel, bytes] of files) {
      const file = path.join(temp, ...rel.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
    }
    return temp;
  } catch {
    fs.rmSync(temp, { recursive: true, force: true });
    return null;
  }
}

/** Put the staged folder in its place. Windows refuses a rename for a moment while a scanner reads a new file. */
async function swapIn(ctx, temp, target) {
  const rename = async (from, to) =>
    until(
      ctx,
      () => {
        try {
          fs.renameSync(from, to);
          return true;
        } catch {
          return false;
        }
      },
      ctx.platform === "win32" ? 5000 : 0,
    );
  const old = fs.existsSync(target) ? temp.replace(/\.tmp$/, ".old") : null;
  if (old && !(await rename(target, old))) return false;
  if (!(await rename(temp, target))) {
    if (old) await rename(old, target);
    return false;
  }
  if (old) fs.rmSync(old, { recursive: true, force: true });
  return true;
}

// ---------------------------------------------------------------------------
// INSTALL
// ---------------------------------------------------------------------------

/** The start file as a part of a change: `bytes` null takes it out. */
const filePart = (file, bytes) => ({
  kind: "file",
  path: file,
  label: SCREEN,
  compute: (before) => (bytes === null ? (before === null ? null : { bytes: null }) : before?.equals(bytes) ? null : { bytes, mode: 0o644 }),
  check: (_before, after) => after.equals(bytes),
  describe: () => [`${bytes === null ? "takes out" : "adds"}: ${path.basename(file)}, PasserJack's own file`],
});

/** Start the helper by the system. launchd refuses while it still ends the old job, so a refusal is tried again. */
async function startBy(ctx, how, program, args) {
  let status = -1;
  await until(
    ctx,
    async () => {
      ({ status } = await ctx.runProgram(program, args));
      return status === 0 || !how.startsInRecord || (await how.loaded());
    },
    how.startsInRecord ? STOP_WAIT_MS : 0,
  );
  return { status };
}

/**
 * STOP WHAT SERVES THE SCREEN NOW. First the screen's own door: it refuses
 * while it makes a change (409), so no stop cuts an install of a harness in
 * two. Then launchd, which would start the program again. Answers null, or the
 * exit code after a line.
 */
async function stopScreen(ctx, how, file) {
  const door = doorOf(ctx);
  const ours = async () => file !== null && (await door.probe({ port: file.port, key: file.key })) === "ours";
  if (await ours()) {
    if ((await door.quit({ port: file.port, key: file.key })) === 409) {
      ctx.say(`${SCREEN}: refused, the screen makes a change now. needs you: wait until the change ends, then run the command again`);
      return 3;
    }
    await until(ctx, async () => !(await ours()), STOP_WAIT_MS);
  }
  if (how?.stop && !foreignHome(ctx) && (await how.loaded()) !== false) {
    await ctx.runProgram(how.stop.program, how.stop.args);
    await until(ctx, async () => (await how.loaded()) === false, STOP_WAIT_MS);
    // THE SYSTEM MUST SAY THAT ITS JOB IS GONE (the final outside review, codex): a remove that went on after a
    // `bootout` that failed deleted the tool and left the job that starts it.
    if ((await how.loaded()) !== false) {
      ctx.say(`${SCREEN}: not stopped, the system still has the job that starts it. needs you: sign out of this computer, sign in again, then run the command again`);
      return 1;
    }
  }
  if (!(await ours())) return null;
  ctx.say(`${SCREEN}: not stopped. needs you: sign out of this computer, sign in again, then run the command again`);
  return 1;
}

/** The parts of a change in the words of every dry run, added to `lines`. Answers 0, or 3 when the run would refuse one. */
function planParts(ctx, command, parts, lines) {
  let code = 0;
  const refused = () => {
    code = 3;
  };
  try {
    lines.push(...dryRunLines({ harness: RECORD, command, parts }, { platform: ctx.platform, onRefusal: refused }));
  } catch (err) {
    if (!(err instanceof SetupStop)) throw err;
    lines.push(`${SCREEN}: ${err.line}`);
    code = 3;
  }
  return code;
}

/**
 * The plan is shown for a dry run and just before a question on a terminal, as
 * by `install` and `remove` of a harness. A run with `--yes` says what it did.
 */
async function askWith(ctx, lines, opts) {
  if (ctx.isTTY && !opts.yes) for (const line of lines) ctx.say(line);
  return confirm(ctx, "agents", { yes: Boolean(opts.yes) });
}

/** Only one install or removal at a time. The lock file is in the folder of the tool's other locks. */
async function alone(ctx, change) {
  try {
    return await withLock(path.join(locksDir(ctx.base), RECORD), change, { staleMs: LOCK_MS, waitMs: ctx.deps.lockWaitMs ?? 3000 });
  } catch (err) {
    if (!(err instanceof Error) || err.message !== "credentials lock timeout") throw err;
    ctx.say("lock: refused, another passerjack command changes this file now");
    return 3;
  }
}

/** Is it up? The last line of an install, and its exit code. */
async function whenUp(ctx, file) {
  const door = doorOf(ctx);
  const up = await until(ctx, async () => (await door.probe({ port: file.port, key: file.key })) === "ours", START_WAIT_MS);
  if (!up) ctx.say(`${SCREEN}: installed, not running. ${SERVE}`);
  return up;
}

/**
 * INSTALL THE HELPER AND START IT (`agents --install`), or bring it to this
 * version. Answers the exit code: 0 the screen answers, 1 it does not, 2 no
 * person can answer the question, 3 refused and nothing changed.
 *
 * `opts` takes the flags of the command as they are:
 *   - `"dry-run"` (or `dryRun`): print the plan and write nothing.
 *   - `yes`: no question.
 *   - `ensure`: for `agents` with no flag. A helper of this version or a newer
 *     one stays as it is, and is started when it does not run.
 *
 * A NEWER HELPER IS NEVER REPLACED BY AN OLDER TOOL, with or without `ensure`:
 * the install records the PATH and starts the newer copy again. To go back to
 * an older version, a person removes the helper first.
 *
 * THE ORDER. The new copy is written beside the old one. Then the screen
 * stops, the copy goes in its place, the state file and the start file are
 * written, and the system starts the helper. Only when the screen answers, the
 * copies of other versions go.
 *
 * @param {any} ctx
 * @param {Record<string, any>} [opts]
 * @returns {Promise<number>}
 */
export async function installHelper(ctx, opts = {}) {
  const dry = Boolean(opts.dryRun ?? opts["dry-run"]);
  const how = starterOf(ctx);
  if (!how) {
    ctx.say(`${SCREEN}: no helper for this system. ${SERVE}`);
    return 1;
  }
  const state = await helperState(ctx);
  if (opts.ensure && !pathLost(ctx) && state.installed && !state.broken && state.version && atLeast(state.version, TOOL_VERSION) && ["on", "not-running"].includes(state.state)) {
    if (state.state === "not-running") {
      if (foreignHome(ctx)) {
        ctx.say(HOME_REFUSED);
        return 3;
      }
      if (dry) {
        ctx.say(`${SCREEN}: would start the helper`);
        return 0;
      }
      // A screen that ended by itself (`agents --stop` through its door) leaves its job loaded, and launchd loads no job
      // two times: the job goes first.
      const stopped = await stopScreen(ctx, how, readScreenFile(ctx));
      if (stopped !== null) return stopped;
      await startBy(ctx, how, how.start.program, how.start.args);
      if (!(await whenUp(ctx, readScreenFile(ctx)))) return 1;
    }
    ctx.say(onLine(state.port));
    return 0;
  }

  // The plan.
  const before = readScreenFile(ctx);
  const version = state.installed && !state.broken && state.version && atLeast(state.version, TOOL_VERSION) ? state.version : TOOL_VERSION;
  const target = path.join(toolFolder(ctx), version);
  const spec = { node: ctx.deps.node ?? stableNode({ execPath: process.execPath, env: ctx.env, platform: ctx.platform }), script: path.join(target, "cli", "passerjack.mjs"), home: ctx.home };
  const no = how.refusal ?? startRefusal(ctx.platform, spec);
  if (no) {
    ctx.say(no);
    return 3;
  }
  let files = null;
  try {
    // Nothing to copy when a newer copy stays, or when the copy itself runs this command (a button of the screen).
    if (version === TOOL_VERSION && identityOf(TOOL_ROOT) !== identityOf(target)) files = toolFiles(ctx);
  } catch (err) {
    if (!(err instanceof SetupStop)) throw err;
    ctx.say(`${SCREEN}: ${err.line}`);
    return 3;
  }
  if (files && holds(target, files)) files = null;
  const foreign = foreignHome(ctx);
  const bytes = Buffer.from(how.text(spec));
  const changed = !readBytes(how.file)?.equals(bytes);
  const parts = [...(changed ? [filePart(how.file, bytes)] : []), ...(foreign && !how.startsInRecord ? [] : await how.addParts(changed))];
  const recorded = recordedPath(ctx) || before?.path || "";
  if (!files && !parts.length && state.state === "on" && before?.path === recorded && before?.toolDir === target) {
    ctx.say(onLine(state.port));
    return 0;
  }

  // The plan in words, then what stops it (with the plan, so the person reads why), then the question.
  const lines = [];
  let code = 0;
  if (files || parts.length) {
    if (!state.installed) lines.push(`${SCREEN}: a small helper program starts each time you sign in to this computer, so the screen opens again after a restart`);
    // A copy of this version that has other bytes (a build from the source, a damaged file) goes too.
    if (files) lines.push(fs.existsSync(target) ? `${SCREEN}: would replace the copy of the tool in ${target}, ${files.size} files, and start the helper again` : `${SCREEN}: would copy the tool to ${target}, ${files.size} files`);
    code = planParts(ctx, "install", parts, lines);
  } else {
    lines.push(state.state === "on" ? `${SCREEN}: would record the PATH of this terminal and start the helper again` : `${SCREEN}: would start the helper`);
  }
  const door = doorOf(ctx);
  const port = before?.port ?? screenPort(ctx.env);
  const who = () => door.probe({ port, key: before?.key ?? "" });
  // A screen of this computer whose state file is gone cannot prove itself, and one that hangs does not answer: launchd
  // knows it, and the stop ends it. The screen of another user is never that one. A run that only opens the page
  // (`ensure`) does not stop a screen that did not answer, because it can be in the middle of a change.
  const now = code ? "none" : await who();
  const ends = !foreign && now !== "another" && !(now === "silent" && opts.ensure);
  const taken = takenLine(now, port);
  if (taken && !(ends && (await how.loaded()))) {
    lines.push(taken);
    code = 3;
  } else if (!code && foreign) {
    lines.push(HOME_REFUSED);
    code = 3;
  }
  if (code || dry) {
    for (const line of lines) ctx.say(line);
    return code;
  }
  if (files || parts.length) {
    const stop = await askWith(ctx, lines, opts);
    if (stop !== null) return stop;
  }

  return alone(ctx, async () => {
    // THE PLAN IS FROM BEFORE THE QUESTION AND THE LOCK (the final outside review, codex): another run can have put a
    // newer copy in place while this one waited, and this one would then put the older copy back and delete the newer.
    const later = await helperState(ctx);
    const laterVersion = later.installed && !later.broken && later.version && atLeast(later.version, TOOL_VERSION) ? later.version : TOOL_VERSION;
    if (laterVersion !== version || (readScreenFile(ctx)?.toolDir ?? null) !== (before?.toolDir ?? null)) {
      ctx.say(`${SCREEN}: refused, another run changed the helper while this one waited. needs you: run the command again`);
      return 3;
    }
    const temp = files ? stage(ctx, files) : null;
    const notCopied = () => {
      ctx.say(`${SCREEN}: refused, the tool was not copied to ${target}. needs you: make sure that the disk has space and that you can write to this folder, then run the command again`);
      return 3;
    };
    if (files && !temp) return notCopied();
    let stopped = await stopScreen(ctx, how, before);
    const left = stopped === null ? takenLine(await who(), port) : null;
    if (left) {
      ctx.say(left);
      stopped = 3;
    }
    if (stopped !== null) {
      if (temp) fs.rmSync(temp, { recursive: true, force: true });
      return stopped;
    }
    /** The change stopped half way: what ran before runs again. */
    const asBefore = async (answer) => {
      if (state.installed) await startBy(ctx, how, how.start.program, how.start.args);
      return answer;
    };
    if (temp && !(await swapIn(ctx, temp, target))) {
      fs.rmSync(temp, { recursive: true, force: true });
      return asBefore(notCopied());
    }
    const file = writeScreenFile(ctx, { path: recorded, toolDir: target, installedAt: ctx.now().toISOString() });
    let runs = false;
    /** The record of a start entry that this run added and that nothing has started yet (Windows). */
    let entered = null;
    if (parts.length) {
      // The question can wait for a long time: the parts are read again.
      const now = [...(changed ? [filePart(how.file, bytes)] : []), ...(await how.addParts(changed))];
      const runProgram = (program, args) => (program === how.start.program && args.join("\0") === how.start.args.join("\0") ? startBy(ctx, how, program, args) : ctx.runProgram(program, args));
      const out = await applyChange({ base: ctx.base, harness: RECORD, command: "install", version: TOOL_VERSION, parts: now, deps: ctx.changeDeps({ runProgram }) });
      for (const line of out.lines) ctx.say(line);
      if (out.outcomes?.includes("applied")) ctx.appliedInRun = true;
      if (out.code !== 0) return asBefore(out.code);
      runs = how.startsInRecord && changed;
      if (!how.startsInRecord && now.some((part) => part.kind === "program")) entered = out.id;
    }
    if (!runs) await startBy(ctx, how, how.start.program, how.start.args);
    if (!(await whenUp(ctx, file))) {
      // NO START ENTRY FOR A HELPER THAT DOES NOT START (the release review, codex): a Windows with the Script Host off
      // would try the value of the Run key, and fail, at each sign-in. An entry from an earlier run stays.
      if (entered && (await undoChange({ base: ctx.base, id: entered, version: TOOL_VERSION, deps: ctx.changeDeps() })).code === 0) {
        ctx.say(`${SCREEN}: the start entry of Windows is taken out again, because the helper did not start`);
      }
      return 1;
    }
    for (const name of copies(ctx).filter((n) => n !== version)) {
      const folder = path.join(toolFolder(ctx), name);
      ctx.say(`removes: ${folder}`);
      fs.rmSync(folder, { recursive: true, force: true });
    }
    ctx.say(onLine(file.port));
    return 0;
  });
}

// ---------------------------------------------------------------------------
// STOP, REMOVE AND UNDO
// ---------------------------------------------------------------------------

/**
 * TAKE THE HELPER OUT (`agents --remove`, and a step of `uninstall`): stop it,
 * take out the start file and the entry of the system, then the copies of the
 * tool and the state file. Answers the exit code.
 *
 *   - `stopOnly`: `agents --stop`. The helper stays installed and starts at the next sign-in.
 *   - `quiet`: no line when there is nothing to take out.
 *   - `"dry-run"` (or `dryRun`) and `yes`, as `installHelper`.
 *
 * @param {any} ctx
 * @param {Record<string, any>} [opts]
 * @returns {Promise<number>}
 */
export async function removeHelper(ctx, opts = {}) {
  const how = starterOf(ctx);
  const foreign = foreignHome(ctx);
  const file = readScreenFile(ctx);
  const plan = async () => {
    const taken = how && !foreign ? await how.takeParts() : [];
    if (taken === null) return null;
    const parts = [...taken, ...(how && fs.existsSync(how.file) ? [filePart(how.file, null)] : [])];
    // THE KEY GOES LAST. The list of browsers is good for this key only, and a run that stops half way (a kill, a file
    // that Windows holds) then still finds the screen and ends the work the next time.
    const paths = [...copies(ctx).map((name) => path.join(toolFolder(ctx), name)), ...[browsersFile(ctx), screenFile(ctx)].filter((file) => fs.existsSync(file))];
    return { parts, paths };
  };
  if (opts.stopOnly) {
    const code = await stopScreen(ctx, how, file);
    if (code === null) ctx.say(`${SCREEN}: stopped`);
    return code ?? 0;
  }
  const NO_ANSWER = `${SCREEN}: not removed, the system did not answer if the start entry is there. needs you: run the command again`;
  const first = await plan();
  if (first === null) {
    ctx.say(NO_ANSWER);
    return 1;
  }
  const { parts, paths } = first;
  if (!parts.length && !paths.length) {
    if (!opts.quiet) ctx.say(`${SCREEN}: not installed`);
    return 0;
  }
  const lines = [];
  if (how?.stop && !foreign && (await how.loaded())) lines.push(`program change: ${SCREEN}, would run: ${[how.stop.program, ...how.stop.args].join(" ")}`);
  const code = planParts(ctx, "remove", parts, lines);
  for (const p of paths) lines.push(`would remove: ${p}`);
  if (code || (opts.dryRun ?? opts["dry-run"])) {
    for (const line of lines) ctx.say(line);
    return code;
  }
  const no = await askWith(ctx, lines, opts);
  if (no !== null) return no;
  return alone(ctx, async () => {
    const stopped = await stopScreen(ctx, how, file);
    if (stopped !== null) return stopped;
    const now = await plan();
    if (now === null) {
      ctx.say(NO_ANSWER);
      return 1;
    }
    if (now.parts.length) {
      const out = await applyChange({ base: ctx.base, harness: RECORD, command: "remove", version: TOOL_VERSION, parts: now.parts, deps: ctx.changeDeps() });
      for (const line of out.lines) ctx.say(line);
      if (out.outcomes?.includes("applied")) ctx.appliedInRun = true;
      if (out.code !== 0) return out.code;
    }
    for (const p of now.paths) {
      ctx.say(`removes: ${p}`);
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {
        ctx.say(`${SCREEN}: not removed, ${p} was not deleted. needs you: make sure that you can write to this folder, then run the command again`);
        return 1;
      }
    }
    removeLeftoverTemps(browsersFile(ctx));
    removeLeftoverTemps(screenFile(ctx));
    try {
      // Only when it is empty: a file of the person's stays, and so does its folder.
      fs.rmdirSync(toolFolder(ctx));
    } catch {
      // Not empty, or not there.
    }
    ctx.say(`${SCREEN}: removed`);
    return 0;
  });
}

/**
 * THE UNDO OF A RECORD OF THE HELPER, before the engine's own checks. Answers
 * the line of a refusal, or null to go on.
 *
 * The engine ends a refusal with `next: passerjack remove <harness>`, and
 * `agents-screen` is no harness: that line would be a usage error (the class of
 * #1203i). So each refusal that such a record can get is made here, with a step
 * that exists. An old start file is put back only while the files that it
 * starts are there: an install deletes the old version's copy.
 *
 * @param {any} ctx
 * @param {any} record
 */
export function refuseHelperUndo(ctx, record) {
  if (record.harness !== RECORD) return null;
  const next = "next: passerjack agents --install";
  if (record.command === "undo") return `undo: refused, an undo of the ${SCREEN} cannot be undone. ${next}`;
  if (record.state === "writing") return `undo: refused, this change of the ${SCREEN} did not finish. ${next}, then passerjack changes remove ${record.id}`;
  const part = record.parts.find((p) => p.kind === "file");
  if (!part) return null;
  const now = readBytes(part.path);
  if (part.after === null ? now !== null : now === null || sha(now) !== part.after.sha) return `undo: refused, the start file of the ${SCREEN} changed after the change. ${next}`;
  if (!part.existed) return null;
  const names = starterOf(ctx)?.read(readText(path.join(record.folder, `${part.n}.before`)) ?? "");
  const there = isFileOf(ctx);
  return names && there(names.node) && there(names.script) ? null : `undo: refused, the tool files that this change starts are not there. ${next}`;
}

/** What the shell takes from this file: the verb itself is in `agents.mjs`. */
export const COMMANDS = { refuseHelperUndo };
