/**
 * WHICH PROGRAMS RUN NOW, by name only (design 5.2 step 4). A program that
 * writes its own settings file while it runs (Gemini CLI's /settings,
 * Cursor's MCP screen, Kilo Code's settings) can save its copy over a change,
 * so the tool refuses to edit that file while the program runs.
 *
 * THE PROCESS LIST IS READ BY NAME ONLY: `ps -axo comm=` on macOS and Linux,
 * `tasklist /fo csv /nh` on Windows (its first column, the image name).
 * NEVER a command line: another program's arguments can hold its keys. A
 * name is compared case-insensitively, as the last part of the path with
 * `.exe` taken off.
 *
 * THE LIST PROGRAM COMES FROM A FIXED SYSTEM PATH, NEVER FROM PATH
 * (`processListProgram`). A project's settings can put a folder of the
 * project first on PATH; a `ps` there could answer "not running" (and the
 * tool would then write a file that its program saves over) or run the
 * project's code. So: `/bin/ps`, else `/usr/bin/ps`; on Windows
 * `System32\tasklist.exe` of the Windows folder. The Windows folder is
 * `SystemRoot` only when that value is a folder named `Windows` directly at
 * the root of a drive, else `C:\Windows`: the environment sets `SystemRoot`,
 * so any other value is not taken. When no such program is there, the list
 * cannot be read: the check answers "running", the tool refuses, and
 * `--while-running` lets the person go on.
 *
 * NOT VERIFIED: a program that runs under Node (Gemini CLI) can show as
 * `node`, and then this check does not see it.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** The names in a process list's text. */
export function processNames(text, platform) {
  const names = new Set();
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const name = platform === "win32" ? (/^"([^"]*)"/.exec(line)?.[1] ?? line.split(",")[0]) : line;
    const base = (platform === "win32" ? path.win32 : path.posix).basename(name).toLowerCase().replace(/\.exe$/, "");
    if (base) names.add(base);
  }
  return names;
}

/** A file that this user can run (on Windows: a file). The tool's one copy of this test (`bin/programs.mjs` keeps its own). */
export function isProgramFile(platform) {
  return (file) => {
    try {
      if (!fs.statSync(file).isFile()) return false;
      if (platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * The places of the list program, in order: fixed system paths only.
 *
 * @param {{ platform?: string, env?: Record<string, string | undefined> }} [options]
 */
export function processListPlaces({ platform = process.platform, env = process.env } = {}) {
  if (platform !== "win32") return ["/bin/ps", "/usr/bin/ps"];
  // Windows keeps the environment's names in any letter case.
  const key = Object.keys(env).find((k) => k.toLowerCase() === "systemroot");
  const named = key === undefined ? "" : String(env[key] ?? "").trim();
  const roots = /^[A-Za-z]:\\Windows$/i.test(named) ? [named, "C:\\Windows"] : ["C:\\Windows"];
  // One place once: Windows folds letter case in a path.
  const places = new Map();
  for (const root of roots) {
    const file = path.win32.join(root, "System32", "tasklist.exe");
    if (!places.has(file.toLowerCase())) places.set(file.toLowerCase(), file);
  }
  return [...places.values()];
}

/**
 * The list program (an absolute path), or null when none of its fixed places
 * holds one.
 *
 * @param {{ platform?: string, env?: Record<string, string | undefined>, isProgram?: (file: string) => boolean }} [options]
 */
export function processListProgram({ platform = process.platform, env = process.env, isProgram = isProgramFile(platform) } = {}) {
  return processListPlaces({ platform, env }).find((file) => isProgram(file)) ?? null;
}

/**
 * The running program names, or null when the list cannot be read (then the
 * check cannot answer, and the caller refuses to guess).
 *
 * @param {{ platform?: string, env?: Record<string, string | undefined>, isProgram?: (file: string) => boolean }} [options]
 */
export function runningNames({ platform = process.platform, env = process.env, isProgram } = {}) {
  const program = processListProgram({ platform, env, isProgram });
  if (!program) return Promise.resolve(null);
  const args = platform === "win32" ? ["/fo", "csv", "/nh"] : ["-axo", "comm="];
  // It starts in its own folder (System32) or in the root: never in the project, and never in a folder that the
  // environment names.
  const cwd = platform === "win32" ? path.win32.dirname(program) : "/";
  return new Promise((resolve) => {
    execFile(program, args, { timeout: 5000, windowsHide: true, encoding: "utf8", maxBuffer: 4 << 20, cwd, env: { ...env, LC_ALL: "C" } }, (err, stdout) => {
      resolve(err ? null : processNames(stdout, platform));
    });
  });
}

/**
 * True when one of `names` runs. A list that cannot be read counts as
 * running: the tool then refuses, and `--while-running` lets the person go on.
 */
export async function isRunning(names, options) {
  const running = await runningNames(options);
  if (running === null) return true;
  return names.some((name) => running.has(name.toLowerCase()));
}
