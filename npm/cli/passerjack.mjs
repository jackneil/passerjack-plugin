#!/usr/bin/env node
/**
 * THE `passerjack` COMMAND-LINE TOOL (design docs/plans/2026-12-07-cli, M64):
 * doctor, install, update and remove of the plugin and the hooks for each
 * harness that the bridge supports, the status of this computer's sessions,
 * and one sign-in for each computer.
 *
 *   passerjack doctor [--harness <name>]... [--offline] [--json]
 *   passerjack doctor --fix [--dry-run] [--yes] [--while-running] [--local-origin]
 *   passerjack status [--json]
 *   passerjack sign-in [--relay <address>] [--port <n>] [--key-file <path>] [--key-stdin]
 *   passerjack sign-out
 *   passerjack install <harness>... | --all [--no-mcp] [--dry-run] [--yes] [--while-running] [--local-origin]
 *   passerjack update [<harness>...] [--dry-run] [--yes] [--while-running] [--local-origin]
 *   passerjack update --self
 *   passerjack remove <harness>... | --all [--dry-run] [--yes] [--while-running]
 *   passerjack undo [<change id>] [--dry-run] [--yes]
 *   passerjack changes [--json]
 *   passerjack changes remove <id>... | --before <date> | --setup-backups [--dry-run]
 *   passerjack uninstall [--remove-changes] [--dry-run] [--yes]
 *   passerjack agents [--no-open] | --forget-browsers | --install | --remove | --stop | --status [--json] | --serve
 *   passerjack                      with a terminal: the same as `passerjack agents`
 *   passerjack version | --version | -v
 *   passerjack help [<command>] | --help | -h | <command> --help
 *
 * EVERY LINE IS `<subject>: <state>` IN CLOSED WORDS (`words.mjs`). A line
 * never holds a line of a settings file, an error message of the system, a
 * stack, a token, a key or a code. A key in an argument is refused (exit 2)
 * and the line says to revoke it: it is now in a shell history or a
 * conversation.
 *
 * EXIT CODES (4.4): 0 done; 1 a problem is still there; 2 usage; 3 refused
 * for safety, nothing changed; 4 sign-in; 5 network; 10 a bug, nothing
 * written after it.
 *
 * DEPENDENCY-FREE, Node 18+, like `bin/`. Every outside effect (the home
 * folder, the environment, the network, the programs it starts, the
 * terminal) is a field of `deps`, so the tests drive the whole tool in this
 * process against a temporary home and stub programs.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { keyIn } from "../bin/connect.mjs";
import { findOnPath, programPath as systemProgramPath, safeCwd } from "../bin/programs.mjs";
import { originAllowed } from "../bin/watch-core.mjs";
import { listChanges, passerjackFolder, removeChanges, undoChange } from "../setup/changes.mjs";
import { entryThere, readCodexTrust } from "../setup/native.mjs";
import { isProgramFile, isRunning as processRuns } from "../setup/running.mjs";
import { cleanField, runnable } from "./words.mjs";

const require = createRequire(import.meta.url);
const { outsideProject, homeInProject } = require("../setup/targets.cjs");

/** The tool's own version (`npm/package.json` is written from it by `scripts/build-cli.mjs`). */
export const TOOL_VERSION = "1.0.5";

/** The user agent of every request: the version, never a host name. */
export const USER_AGENT = `passerjack-cli/${TOOL_VERSION}`;

const USAGE = {
  doctor: "passerjack doctor [--harness <name>]... [--offline] [--json] [--fix [--dry-run] [--yes] [--while-running] [--local-origin]]",
  status: "passerjack status [--json]",
  "sign-in": "passerjack sign-in [--relay <address>] [--port <n>] [--key-file <path>] [--key-stdin]",
  "sign-out": "passerjack sign-out",
  install: "passerjack install <harness>... | --all [--no-mcp] [--dry-run] [--yes] [--while-running] [--local-origin]",
  update: "passerjack update [<harness>...] [--dry-run] [--yes] [--while-running] [--local-origin] | --self",
  remove: "passerjack remove <harness>... | --all [--dry-run] [--yes] [--while-running]",
  undo: "passerjack undo [<change id>] [--dry-run] [--yes]",
  changes: "passerjack changes [--json] | changes remove <id>... | --before <date> | --setup-backups [--dry-run]",
  uninstall: "passerjack uninstall [--remove-changes] [--dry-run] [--yes]",
  agents: "passerjack agents [--no-open] [--dry-run] [--yes] | --forget-browsers | --install [--dry-run] [--yes] | --remove [--dry-run] [--yes] | --stop | --status [--json] | --serve",
  version: "passerjack version | --version | -v",
  help: "passerjack help [<command>] | --help | -h",
};

/**
 * Does the usage line of `command` have ONE form (the parts between ` | `) for exactly these flags: it names each flag,
 * and each flag that it does not put in brackets is there? A flag that a form does not name can say the opposite of
 * what the form does (`agents --stop --dry-run` stopped the helper), so it is a usage error and never passed over in
 * silence.
 *
 * @param {string} command
 * @param {Record<string, unknown>} flags
 */
export function fitsUsage(command, flags) {
  const given = Object.keys(flags).map((name) => `--${name}`);
  const flagsIn = (text) => text.match(/--[a-z-]+/g) ?? [];
  return USAGE[command].split(" | ").some((form) => given.every((flag) => flagsIn(form).includes(flag)) && flagsIn(form.replace(/\[[^\]]*\]/g, "")).every((flag) => given.includes(flag)));
}

const VALUE_FLAGS = new Set(["--harness", "--relay", "--port", "--key-file", "--before"]);
const BOOL_FLAGS = new Set([
  "--offline",
  "--json",
  "--fix",
  "--dry-run",
  "--yes",
  "--all",
  "--no-mcp",
  "--while-running",
  "--local-origin",
  "--self",
  "--key-stdin",
  "--remove-changes",
  "--setup-backups",
  "--file",
  // `agents` only.
  "--install",
  "--remove",
  "--stop",
  "--status",
  "--serve",
  "--no-open",
  "--forget-browsers",
]);

/** The options that a person and a script try first (#1203i), as the words that they mean. */
const WORD_OPTIONS = new Map([
  ["--version", "version"],
  ["-v", "version"],
  ["--help", "help"],
  ["-h", "help"],
]);

/**
 * The words of `argv`: `{ command, rest: [...], flags: { name: true | [values] } }`,
 * or `{ usage }` for anything the tool does not know, or `{ keyInArgument }`.
 */
export function parseArgs(argv) {
  const args = argv.map(String);
  if (args.some((a) => keyIn(a).key || keyIn(a).several)) return { keyInArgument: true };
  const [first, ...words] = args;
  const command = WORD_OPTIONS.get(first) ?? first;
  if (!command || !Object.hasOwn(USAGE, command)) return { usage: "passerjack doctor | status | sign-in | sign-out | install | update | remove | undo | changes | uninstall | agents | version | help" };
  const flags = {};
  const rest = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (VALUE_FLAGS.has(word)) {
      const value = words[i + 1];
      if (value === undefined || value.startsWith("--")) return { usage: USAGE[command] };
      (flags[word.slice(2)] ??= []).push(value);
      i += 1;
    } else if (BOOL_FLAGS.has(word)) {
      flags[word.slice(2)] = true;
    } else if (WORD_OPTIONS.get(word) === "help") {
      // `<command> --help` never runs the command: it prints that command's usage line.
      return { command: "help", rest: command === "help" ? rest : [command], flags: {} };
    } else if (word.startsWith("-")) {
      return { usage: USAGE[command] };
    } else {
      rest.push(word);
    }
  }
  // --json only where the usage names it (doctor, status, changes): it holds every line back to the end, so a
  // change command that asks would ask with no plan in view (M64 SEC-08).
  if (flags.json && !USAGE[command].includes("--json")) return { usage: USAGE[command] };
  // Also here, before `--json` holds the usage line back for its object. The other commands keep their own checks.
  if (command === "agents" && !fitsUsage(command, flags)) return { usage: USAGE[command] };
  return { command, rest, flags };
}

/** The origin: `PASSERJACK_ORIGIN` when the plugin's pin takes it, else the hosted one. Null when it is refused. */
export function originOf(env) {
  try {
    const url = new URL(String(env.PASSERJACK_ORIGIN ?? "").trim() || "https://passerjack.com");
    return originAllowed(url) ? url.origin : null;
  } catch {
    return null;
  }
}

/** The tool's folder: where `bin/`, `bridge/`, `setup/` and `cli/` sit (the plugin's own layout). */
export const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** How long one program that the tool starts may run (a `claude plugin install` clones a repository). */
export const PROGRAM_TIMEOUT_MS = 180_000;

/**
 * THE FOLDER THAT A HARNESS PROGRAM STARTS IN: System32 on Windows, the home
 * folder elsewhere. Never the current folder: `claude`, `codex`, `gemini`
 * and `grok` read a project's own settings there (`claude mcp get passerjack`
 * answers for a project `.mcp.json` entry), so the tool would see the
 * project's entry in place of the person's.
 */
function programCwd(platform, env, home) {
  return platform === "win32" ? safeCwd(platform, env) : home;
}

/**
 * A PROGRAM THAT THE TOOL STARTS GETS NO STANDARD INPUT: its input ends at once. No person can answer a question that
 * such a program asks (`agy plugin uninstall` asks y/N), so it reads the end of its input and decides by itself, and
 * it does not wait until the time limit. A runner of another module calls it too (`agents-engine.mjs`).
 *
 * @param {import("node:child_process").ChildProcess} child
 */
export function noInput(child) {
  // The program can end before its input closes: that write error says nothing.
  child.stdin?.on("error", () => {});
  child.stdin?.end();
}

/** How long the output of a program that ended may stay open before the tool goes on without the end of it. */
const OUTPUT_GRACE_MS = 250;

/**
 * START ONE PROGRAM: an absolute path, an argument list, no shell, a safe folder and no input. THE ONE RUNNER of a
 * terminal (`contextOf`) and of a job of the Agents screen (`jobPrograms`): they were two copies, and only one of them
 * had the rule of the next paragraph. `commandOf` answers the file and the list that really start (a `.cmd` file of
 * npm on Windows), or null for a file that the tool never starts.
 *
 * A PROGRAM IS OVER WHEN IT ENDS, not when its output ends. It can leave a program of its own that holds the output
 * open, and the run then waited for the time limit and called a change that worked a failure. With `text` the caller
 * needs the whole output, so that read waits for its end, up to the time limit.
 *
 * `status` is the exit code, or -1 for a program that did not start or that was stopped (the time limit, the stop of
 * a job). `text` is the output of a run that answered 0, else null. The output is never printed: it can quote a
 * settings file.
 *
 * @param {{ env: Record<string, string | undefined>, platform: string, home: string, commandOf: (program: string, args: string[]) => any }} where
 * @param {string} program
 * @param {string[]} args
 * @param {{ text?: boolean, timeout?: number, onChild?: (child: import("node:child_process").ChildProcess) => void }} [options]
 * @returns {Promise<{ status: number, text: string | null }>}
 */
export function startProgram({ env, platform, home, commandOf }, program, args, { text = false, timeout = text ? 60_000 : PROGRAM_TIMEOUT_MS, onChild } = {}) {
  return new Promise((resolve) => {
    const command = commandOf(program, args);
    if (!command) {
      resolve({ status: -1, text: null });
      return;
    }
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let grace;
    const child = execFile(command[0], command[1], { timeout, windowsHide: true, cwd: programCwd(platform, env, home), env, encoding: "utf8", maxBuffer: 16 << 20 }, (err, stdout) => {
      clearTimeout(grace);
      resolve({ status: err ? (typeof err.code === "number" ? err.code : -1) : 0, text: text && !err ? String(stdout ?? "") : null });
    });
    noInput(child);
    onChild?.(child);
    if (text) return;
    child.once("exit", (code) => {
      grace = setTimeout(() => {
        resolve({ status: code ?? -1, text: null });
        // The open output and its time limit would keep the tool's own process in a terminal running.
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, OUTPUT_GRACE_MS);
    });
  });
}

/** The runner of a change, and of a read whose exit code is the answer. Answers `{ status }` only. */
function defaultRunProgram(env, platform, home, commandOf) {
  return async (program, args) => ({ status: (await startProgram({ env, platform, home, commandOf }, program, args)).status });
}

/**
 * Start `program` and answer its standard output, or null. Used ONLY for a
 * program's own JSON list (`claude plugin list --json`, `claude plugin
 * marketplace list --json`), which the tool parses and never prints.
 */
function defaultReadProgram(env, platform, home, commandOf) {
  return async (program, args) => (await startProgram({ env, platform, home, commandOf }, program, args, { text: true })).text;
}

/**
 * True when this copy of the tool is the npm package (its `package.json`
 * names it and no `.claude-plugin` folder is beside it). The copy in the
 * plugin's tree updates with the plugin: it never reads the npm registry and
 * never runs npm, so nothing it does depends on who holds the npm name before
 * the owner publishes it (Q1).
 */
export function fromNpmPackage(root = TOOL_ROOT) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).name === "passerjack" && !fs.existsSync(path.join(root, ".claude-plugin"));
  } catch {
    return false;
  }
}

/** The file in the helper's copy of the tool that says: an npx run made this copy (`helper.mjs`). */
export const NPX_MARK = "from-npx";

/**
 * Did `npx` start this copy? npm keeps such a package in a folder named
 * `_npx` of its cache, on each system. The folder is the proof that does not
 * depend on the environment. The variables cover a copy that `npx` takes from
 * a project's `node_modules`. Each child of an `npx` run inherits them (Claude
 * Code that `npx` started, and an installed `passerjack` in it), so the script
 * that `npx` runs must be `passerjack` too. The helper of the agents screen
 * runs a copy of the tool (`helper.mjs`), and a copy that an npx run made
 * holds the file `NPX_MARK`: that person has no `passerjack` command.
 *
 * @param {{ file?: string, env?: Record<string, string | undefined> }} [from]
 */
export function startedByNpx({ file = TOOL_ROOT, env = process.env } = {}) {
  return fs.existsSync(path.join(file, NPX_MARK)) || file.split(/[\\/]/).includes("_npx") || (env.npm_command === "exec" && env.npm_lifecycle_event === "npx" && /(?:^|[\s"'\\/])passerjack(?:$|[\s"'@])/.test(env.npm_lifecycle_script ?? ""));
}

/**
 * A PROGRAM OF THE PERSON'S, FROM PATH (`claude`, `codex`, `gemini`, `grok`,
 * `npm`), never from a folder of the project (`outsideProject`). The tool
 * changes the person's own settings with it, and a change record keeps its
 * path for the undo, which can run from any folder later. A repository's
 * `.claude/settings.json` can put a project folder on PATH, and a program
 * there is the project's, not the person's.
 *
 * ON WINDOWS npm installs a program as a `.cmd` file (`codex.cmd`), which
 * `findOnPath` does not take. The finder takes one that `windowsShim` can
 * read, folder by folder as the terminal does, `.exe` before `.cmd` in one
 * folder. It answers the path of the `.cmd` file itself: a plan and a change
 * record hold ONE path, and `commandOf` reads the file again at each start.
 *
 * @param {string} name
 * @param {{ env: Record<string, string | undefined>, platform: string, cwd: string, home: string } & Partial<ShimFiles>} ctx
 */
export function userProgramPath(name, { env, platform, cwd, home, ...files }) {
  const isFile = files.isFile ?? isProgramFile(platform);
  const outside = files.outside ?? ((dir) => outsideProject(dir, { cwd, home, platform }));
  const p = platform === "win32" ? path.win32 : path.posix;
  const isProgram = (file) => isFile(file) && outside(p.dirname(file));
  if (platform !== "win32") return findOnPath(name, { env, platform, isProgram });
  for (const PATH of String(env.PATH ?? env.Path ?? "").split(";")) {
    const program = findOnPath(name, { env: { PATH }, platform, isProgram });
    if (program) return program;
    const shim = findOnPath(`${name}.cmd`, { env: { PATH }, platform, isProgram });
    if (shim && windowsShim(shim, { env, cwd, home, ...files })) return shim;
  }
  return null;
}

/**
 * The files that a `.cmd` shim is read with (a test gives its own).
 *
 * @typedef {{ isFile: (file: string) => boolean, readText: (file: string) => string | null, outside: (dir: string) => boolean }} ShimFiles
 */

/** The largest `.cmd` file that is read. A shim of npm or pnpm has under 1 KB. */
const SHIM_BYTES = 64 * 1024;

function shimText(file) {
  try {
    return fs.statSync(file).size > SHIM_BYTES ? null : fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The folder of the shim, as npm (`%dp0%`) and pnpm (`%~dp0`) write it. */
const DP0 = String.raw`(?:%dp0%|%~dp0)\\`;
/** A line that starts the program: what starts it, its flags, and the target in the shim's own folder. */
const SHIM_LINE = new RegExp(String.raw`^(.*?)((?:\s+--?[A-Za-z][\w-]*(?:=[\w.,:/-]+)?)*)\s*"${DP0}([^"%]+)"\s+%\*\s*$`, "i");
/** What npm writes in front of `"%_prog%"`. */
const NPM_FRONT = /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & /i;
/** Node, in the three ways that a shim names it. */
const SHIM_NODE = new RegExp(String.raw`^@?(?:"%_prog%"|"${DP0}node\.exe"|node)$`, "i");

/**
 * WHAT A `.cmd` SHIM OF npm OR pnpm STARTS, as `{ program, args }`, or null.
 *
 * Node refuses to start a `.cmd` file with no shell (spawn EINVAL, since
 * 18.20.2), and a shell would read `&`, `%` and `^` in an argument as its own
 * (CVE-2024-27980). So the tool never starts the shim: it reads the one line
 * that npm wrote into it, and starts Node with the script and an argument
 * list. A program that is an `.exe` in the package starts as itself.
 *
 * ONLY THE EXACT SHAPE THAT npm's AND pnpm's OWN WRITERS MAKE IS TAKEN
 * (`cmd-shim` of npm 11 and `@pnpm/cmd-shim`, read 2026-12-23): each line that
 * takes the arguments (`%*`) names Node or the program itself, and the same
 * target, which is a file inside the shim's folder and outside the project.
 * Any other file (a person's batch file, Volta's shim, `npm.cmd`) is null, and
 * the program then reads as not found.
 *
 * @param {string} file
 * @param {{ env: Record<string, string | undefined>, cwd: string, home: string } & Partial<ShimFiles>} options
 * @returns {{ program: string, args: string[] } | null}
 */
export function windowsShim(file, { env, cwd, home, isFile = isProgramFile("win32"), readText = shimText, outside = (dir) => outsideProject(dir, { cwd, home, platform: "win32" }) }) {
  const text = readText(file);
  if (!text) return null;
  const dir = path.win32.dirname(file);
  const lines = text.split(/\r?\n/).filter((line) => line.includes("%*"));
  if (!lines.length) return null;
  const found = new Map();
  for (const line of lines) {
    const m = SHIM_LINE.exec(line.trim().replace(NPM_FRONT, ""));
    if (!m) return null;
    const [, starter, flags, rel] = m;
    const target = path.win32.join(dir, rel);
    const args = flags.trim() ? flags.trim().split(/\s+/) : [];
    if (starter === "" || starter === "@") {
      if (args.length || !/\.(?:exe|com)$/i.test(target)) return null;
      found.set(`program ${target}`, { program: target, args, target });
      continue;
    }
    if (!SHIM_NODE.test(starter) || !/\.[cm]?js$/i.test(target)) return null;
    // npm's shim names the program in a variable: it must be Node, in each place that sets it.
    if (/%_prog%/i.test(starter) && ![...text.matchAll(/SET "_prog=([^"]*)"/gi)].every((set) => /(?:^|\\)node(?:\.exe)?$/i.test(set[1]))) return null;
    found.set([target, ...args].join("\0"), { program: null, args: [...args, target], target });
  }
  if (found.size !== 1) return null;
  const [one] = found.values();
  if (!one.target.toLowerCase().startsWith(`${dir.toLowerCase()}\\`) || !isFile(one.target) || !outside(path.win32.dirname(one.target))) return null;
  if (one.program) return { program: one.program, args: one.args };
  // The Node that the shim itself takes: the one beside it, else the one on PATH. With neither, the Node that runs this tool.
  const beside = path.win32.join(dir, "node.exe");
  const node = isFile(beside) ? beside : findOnPath("node", { env, platform: "win32", isProgram: (f) => isFile(f) && outside(path.win32.dirname(f)) });
  return { program: node ?? process.execPath, args: one.args };
}

/**
 * THE PROGRAM FILE AND THE ARGUMENT LIST THAT START `program`: the pair as it
 * is, or for a `.cmd` shim on Windows what the shim starts. Null for a `.cmd`
 * or `.bat` file that `windowsShim` does not take: it is never started, with
 * or without a shell. EVERY start of a program of the person's goes through
 * this function, also in a runner of another module (`ctx.commandOf`).
 *
 * @param {string} program
 * @param {string[]} args
 * @param {{ env: Record<string, string | undefined>, platform: string, cwd: string, home: string } & Partial<ShimFiles>} ctx
 * @returns {[string, string[]] | null}
 */
export function commandOf(program, args, { platform, ...rest }) {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(program)) return [program, args];
  const shim = windowsShim(program, rest);
  return shim ? [shim.program, [...shim.args, ...args]] : null;
}

/**
 * The person's PATH with every folder of the project taken out (and every
 * relative or empty entry): the PATH of a program that the tool starts and
 * that itself looks up programs, such as `xdg-open` (M64 SEC-01).
 *
 * @param {{ env: Record<string, string | undefined>, platform: string, cwd: string, home: string }} ctx
 */
export function fencedPath({ env, platform, cwd, home }) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const sep = platform === "win32" ? ";" : ":";
  const raw = String(env.PATH ?? env.Path ?? "");
  return raw
    .split(sep)
    .filter((dir) => dir && p.isAbsolute(dir) && outsideProject(dir, { cwd, home, platform }))
    .join(sep);
}

/**
 * THE XDG FOLDER VARIABLES THAT THE BROWSER OPENER MAY KEEP on Linux (M64
 * CONFIRM-07): `xdg-open` reads the handlers in these folders, so one that a
 * project's settings point into the project could choose the program that
 * gets the sign-in address. Each folder in a variable is kept only when it is
 * absolute and outside the project by the fence's own test
 * (`outsideProject`). The others are taken out, and the variable keeps the
 * folders that are left, in their order (M64 FINAL-02: one folder that was
 * not there took out the whole `XDG_DATA_DIRS`). A folder that is not there
 * is taken out too: the fence cannot read it, and it holds no handler. A
 * variable with no folder left goes, and `xdg-open` reads its default
 * folders. `connect.mjs`'s `openerEnv` takes the answer as `extra`.
 *
 * @param {{ env: Record<string, string | undefined>, platform: string, cwd: string, home: string }} ctx
 * @returns {Record<string, string>}
 */
export function openerFolderEnv({ env, platform, cwd, home }) {
  const out = {};
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CONFIG_DIRS", "XDG_DATA_DIRS"]) {
    const value = env[name];
    if (typeof value !== "string" || !value) continue;
    const kept = value.split(":").filter((folder) => path.posix.isAbsolute(folder) && outsideProject(folder, { cwd, home, platform }));
    if (kept.length) out[name] = kept.join(":");
  }
  return out;
}

/** The account's own home folder (never the HOME variable), or null when the system has no entry for this user. */
function accountHome() {
  try {
    return os.userInfo().homedir || null;
  } catch {
    return null;
  }
}

/**
 * The context of one run: the home folder, the platform, the environment,
 * the output, and every outside effect. A test passes its own.
 */
export function contextOf(deps = {}) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? os.homedir();
  const cwd = deps.cwd ?? process.cwd();
  // The home folder of the environment inside the project (`homeInProject`): the records there are the project's.
  // A test passes its own home, and `deps.accountHome` to test this check.
  const homeRefused = deps.home === undefined || deps.accountHome !== undefined ? homeInProject({ home, accountHome: deps.accountHome ?? accountHome(), cwd, platform }) : false;
  const out = [];
  const json = { lines: out };
  /** What the finder and `commandOf` read this computer with (`deps.windowsFiles`: a test's own files). */
  const programs = { env, platform, cwd, home, ...deps.windowsFiles };
  const command = (program, args) => commandOf(program, args, programs);
  /** `spawn` for a program that `readCodexTrust` starts itself. */
  const spawnImpl = (program, args, options) => {
    const pair = command(program, args);
    if (!pair) throw new Error("not a program that starts");
    return spawn(pair[0], pair[1], options);
  };
  return {
    env,
    platform,
    home,
    homeRefused,
    cwd,
    base: passerjackFolder({ home, platform }),
    origin: originOf(env),
    hostname: deps.hostname ?? os.hostname(),
    fetch: deps.fetch ?? fetch,
    now: deps.now ?? (() => new Date()),
    stdin: deps.stdin ?? process.stdin,
    isTTY: deps.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY),
    print: deps.print ?? ((line) => process.stdout.write(`${line}\n`)),
    programPath: deps.programPath ?? ((name) => (name === "powershell" || name === "rundll32" ? systemProgramPath(name, { env, platform }) : userProgramPath(name, programs))),
    /** The file and the argument list that start a program: a runner outside this file asks it (`commandOf`). */
    commandOf: command,
    runProgram: deps.runProgram ?? defaultRunProgram(env, platform, home, command),
    readProgram: deps.readProgram ?? defaultReadProgram(env, platform, home, command),
    fromPackage: deps.fromPackage ?? fromNpmPackage(),
    /** What starts this tool here, for each line that names a command (`runnable`). */
    program: (deps.npx ?? startedByNpx({ env })) ? `npx passerjack@${TOOL_VERSION}` : "passerjack",
    isRunning: deps.isRunning ?? ((names) => processRuns(names, { platform, env })),
    /** The trust of the Codex plugin's hooks, by Codex itself in a folder of its own (`readCodexTrust`), or null. */
    codexTrust: deps.codexTrust ?? ((program, plugin) => readCodexTrust({ program, home, plugin, env, spawnImpl })),
    deps,
    out,
    json,
    /** The seams that `changes.mjs` takes, for this run. */
    changeDeps(extra = {}) {
      return {
        platform,
        runProgram: this.runProgram,
        isRunning: this.isRunning,
        settleMs: deps.settleMs,
        lockWaitMs: deps.lockWaitMs,
        // true, false, or null when the part has no read or the read did not answer (`entryThere`).
        programHas: (part) => entryThere(part, { runProgram: this.runProgram, readProgram: this.readProgram, env: this.env, platform }),
      // The source of a plugin, proved at the moment its command runs (`applyChange`): a run, an undo and a job of the screen.
      pluginGuard: async (part) => (this.commands?.pluginGuard ? this.commands.pluginGuard(this, part) : undefined),
        refuseUndo: async (record) => (await this.commands?.refuseUndo?.(this, record)) ?? this.commands?.refuseHelperUndo?.(this, record) ?? null,
        ...extra,
      };
    },
  };
}

/** Ask one question on the terminal. Answers the line that the person typed, or null. */
export function ask(ctx, question) {
  if (ctx.deps.answer) return Promise.resolve(ctx.deps.answer(question));
  return new Promise((resolve) => {
    const rl = createInterface({ input: ctx.stdin, output: process.stdout, terminal: false });
    process.stdout.write(`${question} `);
    // `rl.close()` gives the `close` event before it returns. So `close` gives the answer: a `resolve(null)` there
    // came first, and each line that a person typed at a terminal was lost (found 2026-12-24, in each release from 2026-12-08).
    let typed = null;
    rl.once("line", (line) => ((typed = line), rl.close()));
    rl.once("close", () => resolve(typed));
  });
}

/**
 * D9: a person confirms each change that a terminal can ask about. With no
 * terminal (an agent's Bash tool, a script), the command needs `--yes`, or it
 * stops with exit 2. Answers null to go on, or an exit code.
 */
export async function confirm(ctx, command, flags) {
  if (flags.yes) return null;
  // With --json every line waits for the one object at the end, so the plan is not in view: no question (D9).
  if (!ctx.isTTY || ctx.jsonMode) {
    ctx.say(`${command}: needs --yes, because no person can answer here`);
    return 2;
  }
  const answer = await ask(ctx, "Apply these changes? [y/N]");
  if (/^y(es)?$/i.test(String(answer ?? "").trim())) return null;
  ctx.say(`${command}: not applied, no answer yes`);
  return 1;
}

/** `changes [--json]`: the records, with their total size. */
function changesList(ctx) {
  const records = listChanges(ctx.base);
  if (!records.length) {
    ctx.say("changes: none");
    return 0;
  }
  const size = records.reduce((n, r) => n + r.size, 0);
  ctx.say(`changes: ${records.length} records, ${kb(size)}, the oldest from ${String(records[0].at ?? "").slice(0, 10)}`);
  for (const r of records) ctx.say(`  ${r.id} ${r.harness ?? "?"} ${r.command ?? "?"} ${r.state} ${kb(r.size)}`);
  return 0;
}

const kb = (bytes) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

async function changesCommand(ctx, rest, flags) {
  if (rest[0] !== "remove") {
    if (rest.length) return usage(ctx, "changes");
    return changesList(ctx);
  }
  const ids = rest.slice(1);
  const before = flags.before ? new Date(flags.before[0]) : null;
  if (before && Number.isNaN(before.getTime())) return usage(ctx, "changes");
  if (flags["setup-backups"]) return ctx.commands.setupBackups(ctx, flags);
  if (!ids.length && !before) return usage(ctx, "changes");
  const deps = { platform: ctx.platform, lockWaitMs: ctx.deps.lockWaitMs };
  if (!flags["dry-run"]) {
    // An id that no record has stops the command before the question; a record that it would keep does not.
    const preview = await removeChanges({ base: ctx.base, ids, before, dryRun: true, deps });
    if (preview.unknown.length) {
      for (const line of preview.lines) ctx.say(line);
      return preview.code;
    }
    const stop = await confirm(ctx, "changes remove", flags);
    if (stop !== null) return stop;
  }
  const out = await removeChanges({ base: ctx.base, ids, before, dryRun: Boolean(flags["dry-run"]), deps });
  for (const line of out.lines) ctx.say(line);
  return out.code;
}

async function undoCommand(ctx, rest, flags) {
  if (rest.length > 1) return usage(ctx, "undo");
  const deps = ctx.changeDeps();
  const id = rest[0] ?? null;
  const dry = await undoChange({ base: ctx.base, id, version: TOOL_VERSION, dryRun: true, deps });
  if (flags["dry-run"] || dry.code !== 0 || dry.nothing) {
    for (const line of dry.lines) ctx.say(line);
    return dry.code;
  }
  for (const line of dry.lines) ctx.say(line);
  const stop = await confirm(ctx, "undo", flags);
  if (stop !== null) return stop;
  const out = await undoChange({ base: ctx.base, id: dry.lines[0].slice("undo: ".length), version: TOOL_VERSION, deps });
  for (const line of out.lines.slice(1)) ctx.say(line);
  return out.code;
}

function usage(ctx, command) {
  ctx.say(`usage: ${USAGE[command]}`);
  return 2;
}

function version(ctx) {
  let plugin = "unknown";
  try {
    plugin = JSON.parse(fs.readFileSync(path.join(TOOL_ROOT, ".claude-plugin", "plugin.json"), "utf8")).version;
  } catch {
    try {
      plugin = JSON.parse(fs.readFileSync(path.join(TOOL_ROOT, "plugin-version.json"), "utf8")).version;
    } catch {
      plugin = "unknown";
    }
  }
  ctx.say(`tool: ${TOOL_VERSION}, plugin files ${plugin}, node ${process.versions.node}`);
  return 0;
}

function help(ctx, rest) {
  const which = rest[0] && Object.hasOwn(USAGE, rest[0]) ? [rest[0]] : Object.keys(USAGE);
  for (const name of which) ctx.say(`usage: ${USAGE[name]}`);
  return 0;
}

/** The modules that add their commands (`COMMANDS`), in this folder. */
export const COMMAND_MODULES = ["./account.mjs", "./setup.mjs", "./helper.mjs", "./agents.mjs"];

/**
 * The commands. `sign-in`, `sign-out`, `status` (`account.mjs`), `doctor`,
 * `install`, `update`, `remove`, `uninstall` (`setup.mjs`), `agents`
 * (`agents.mjs`) and the refusal of an undo of the helper (`helper.mjs`) are
 * added by their own modules, which the shell loads when a command needs
 * them.
 *
 * A module whose FILE is not there is passed over, and its command is a usage
 * line. A module that is there and does not load is a bug, and it goes up
 * (exit 10): its error code is the same `ERR_MODULE_NOT_FOUND` when one of its
 * own imports is gone, so the file is looked for, never the code.
 */
export async function loadCommands(files = COMMAND_MODULES) {
  const commands = { version, help, changes: changesCommand, undo: undoCommand };
  for (const file of files) {
    if (!fs.existsSync(new URL(file, import.meta.url))) continue;
    Object.assign(commands, (await import(file)).COMMANDS);
  }
  return commands;
}

/**
 * Run the tool. Answers the exit code. `deps` is for tests: `home`, `env`,
 * `platform`, `cwd`, `print`, `fetch`, `isTTY`, `answer(question)`,
 * `programPath(name)`, `runProgram(program, args)`, `isRunning(names)`,
 * `hostname`, `now`, `commands` (a command of the test's own), and the
 * sign-in's own seams.
 *
 * NO WORD AT ALL IS `agents` FOR A PERSON: `npx passerjack` opens the screen
 * when a terminal is on standard input AND standard output. A script gets the
 * usage line and exit 2, as before: the screen starts a program and asks.
 */
export async function run(argv, deps = {}) {
  const ctx = contextOf(deps);
  ctx.usageOf = (command) => USAGE[command];
  const parsed = parseArgs(argv.length === 0 && ctx.isTTY ? ["agents"] : argv);
  const wantsJson = !parsed.usage && !parsed.keyInArgument && parsed.flags.json === true;
  ctx.jsonMode = wantsJson;
  ctx.say = (text) => {
    const line = runnable(text, ctx.program);
    ctx.out.push(line);
    if (!wantsJson) ctx.print(line);
  };
  let code;
  try {
    if (parsed.keyInArgument) {
      ctx.say("key: refused, a key in an argument. Revoke it in Settings > Agents");
      code = 2;
    } else if (parsed.usage) {
      ctx.say(`usage: ${parsed.usage}`);
      code = 2;
    } else if (ctx.homeRefused && parsed.command !== "version" && parsed.command !== "help") {
      ctx.say("home: refused, the home folder is inside the current folder and is not this account's home folder");
      code = 3;
    } else {
      ctx.commands = { ...(await loadCommands()), ...deps.commands };
      const fn = ctx.commands[parsed.command];
      code = fn ? await fn(ctx, parsed.rest, parsed.flags) : usage(ctx, parsed.command);
    }
  } catch {
    // A bug. No message: it could quote a file.
    ctx.say("passerjack: stopped by an unexpected error");
    code = 10;
  }
  if (wantsJson) {
    const lines = ctx.out.map((line) => {
      const at = line.indexOf(": ");
      return at > 0 ? { subject: line.slice(0, at).trim(), state: line.slice(at + 2) } : { subject: "", state: line.trim() };
    });
    ctx.print(JSON.stringify({ tool: "passerjack", version: TOOL_VERSION, command: parsed.command, exit: code, lines, ...ctx.json.extra }));
  }
  return code;
}

export { cleanField };

/** Run as a program, not when a test imports it (real paths on both sides, as `connect.mjs` does). */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  if (Number(process.versions.node.split(".")[0]) < 18) {
    process.stdout.write("node: 18 or later is needed. needs you: install Node 18 or later\n");
    process.exitCode = 1;
  } else {
    run(process.argv.slice(2)).then(
      (code) => {
        process.exitCode = code;
      },
      () => {
        process.stdout.write("passerjack: stopped by an unexpected error\n");
        process.exitCode = 10;
      },
    );
  }
}
