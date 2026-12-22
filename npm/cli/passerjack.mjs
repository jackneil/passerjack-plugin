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
 *   passerjack version | help [<command>]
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
import { execFile } from "node:child_process";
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
export const TOOL_VERSION = "1.0.4";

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
  version: "passerjack version",
  help: "passerjack help [<command>]",
};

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
]);

/**
 * The words of `argv`: `{ command, rest: [...], flags: { name: true | [values] } }`,
 * or `{ usage }` for anything the tool does not know, or `{ keyInArgument }`.
 */
export function parseArgs(argv) {
  const args = argv.map(String);
  if (args.some((a) => keyIn(a).key || keyIn(a).several)) return { keyInArgument: true };
  const [command, ...words] = args;
  if (!command || !Object.hasOwn(USAGE, command)) return { usage: "passerjack doctor | status | sign-in | sign-out | install | update | remove | undo | changes | uninstall | version | help" };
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
    } else if (word.startsWith("-")) {
      return { usage: USAGE[command] };
    } else {
      rest.push(word);
    }
  }
  // --json only where the usage names it (doctor, status, changes): it holds every line back to the end, so a
  // change command that asks would ask with no plan in view (M64 SEC-08).
  if (flags.json && !USAGE[command].includes("--json")) return { usage: USAGE[command] };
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
 * Start `program` (an absolute path) with an argument list and no shell, in
 * a safe folder. Answers `{ status }` only: the program's output is never
 * printed, because it can quote a settings file.
 */
function defaultRunProgram(env, platform, home) {
  return (program, args) =>
    new Promise((resolve) => {
      execFile(program, args, { timeout: PROGRAM_TIMEOUT_MS, windowsHide: true, cwd: programCwd(platform, env, home), env, maxBuffer: 16 << 20 }, (err) => {
        resolve({ status: err ? (typeof err.code === "number" ? err.code : -1) : 0 });
      });
    });
}

/**
 * Start `program` and answer its standard output, or null. Used ONLY for a
 * program's own JSON list (`claude plugin list --json`, `claude plugin
 * marketplace list --json`), which the tool parses and never prints.
 */
function defaultReadProgram(env, platform, home) {
  return (program, args) =>
    new Promise((resolve) => {
      execFile(program, args, { timeout: 60_000, windowsHide: true, cwd: programCwd(platform, env, home), env, encoding: "utf8", maxBuffer: 16 << 20 }, (err, stdout) => {
        resolve(err ? null : String(stdout ?? ""));
      });
    });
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

/**
 * Did `npx` start this copy? npm keeps such a package in a folder named
 * `_npx` of its cache, on each system. The folder is the proof that does not
 * depend on the environment. The variables cover a copy that `npx` takes from
 * a project's `node_modules`. Each child of an `npx` run inherits them (Claude
 * Code that `npx` started, and an installed `passerjack` in it), so the script
 * that `npx` runs must be `passerjack` too.
 *
 * @param {{ file?: string, env?: Record<string, string | undefined> }} [from]
 */
export function startedByNpx({ file = TOOL_ROOT, env = process.env } = {}) {
  return file.split(/[\\/]/).includes("_npx") || (env.npm_command === "exec" && env.npm_lifecycle_event === "npx" && /(?:^|[\s"'\\/])passerjack(?:$|[\s"'@])/.test(env.npm_lifecycle_script ?? ""));
}

/**
 * A PROGRAM OF THE PERSON'S, FROM PATH (`claude`, `codex`, `gemini`, `grok`,
 * `npm`), never from a folder of the project (`outsideProject`). The tool
 * changes the person's own settings with it, and a change record keeps its
 * path for the undo, which can run from any folder later. A repository's
 * `.claude/settings.json` can put a project folder on PATH, and a program
 * there is the project's, not the person's.
 *
 * @param {string} name
 * @param {{ env: Record<string, string | undefined>, platform: string, cwd: string, home: string }} ctx
 */
export function userProgramPath(name, { env, platform, cwd, home }) {
  const isFile = isProgramFile(platform);
  const p = platform === "win32" ? path.win32 : path.posix;
  return findOnPath(name, { env, platform, isProgram: (file) => isFile(file) && outsideProject(p.dirname(file), { cwd, home, platform }) });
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
    programPath: deps.programPath ?? ((name) => (name === "powershell" || name === "rundll32" ? systemProgramPath(name, { env, platform }) : userProgramPath(name, { env, platform, cwd, home }))),
    runProgram: deps.runProgram ?? defaultRunProgram(env, platform, home),
    readProgram: deps.readProgram ?? defaultReadProgram(env, platform, home),
    fromPackage: deps.fromPackage ?? fromNpmPackage(),
    /** What starts this tool here, for each line that names a command (`runnable`). */
    program: (deps.npx ?? startedByNpx({ env })) ? `npx passerjack@${TOOL_VERSION}` : "passerjack",
    isRunning: deps.isRunning ?? ((names) => processRuns(names, { platform, env })),
    /** The trust of the Codex plugin's hooks, by Codex itself in a folder of its own (`readCodexTrust`), or null. */
    codexTrust: deps.codexTrust ?? ((program, plugin) => readCodexTrust({ program, home, plugin, env })),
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
        programHas: (part) => entryThere(part, { runProgram: this.runProgram, readProgram: this.readProgram }),
        refuseUndo: (record) => this.commands?.refuseUndo?.(this, record) ?? null,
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
    rl.once("line", (line) => {
      rl.close();
      resolve(line);
    });
    rl.once("close", () => resolve(null));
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

/**
 * The commands. `sign-in`, `sign-out`, `status` (`account.mjs`), and
 * `doctor`, `install`, `update`, `remove`, `uninstall` (`setup.mjs`) are
 * added by their own modules, which the shell loads when a command needs
 * them.
 */
async function loadCommands() {
  const commands = { version, help, changes: changesCommand, undo: undoCommand };
  for (const file of ["./account.mjs", "./setup.mjs"]) {
    try {
      Object.assign(commands, (await import(file)).COMMANDS);
    } catch (err) {
      if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
    }
  }
  return commands;
}

/**
 * Run the tool. Answers the exit code. `deps` is for tests: `home`, `env`,
 * `platform`, `cwd`, `print`, `fetch`, `isTTY`, `answer(question)`,
 * `programPath(name)`, `runProgram(program, args)`, `isRunning(names)`,
 * `hostname`, `now`, and the sign-in's own seams.
 */
export async function run(argv, deps = {}) {
  const ctx = contextOf(deps);
  ctx.usageOf = (command) => USAGE[command];
  const parsed = parseArgs(argv);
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
      ctx.commands = await loadCommands();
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
