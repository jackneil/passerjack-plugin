#!/usr/bin/env node
/**
 * `/passerjack:connect`: connect this machine's Claude Code to PasserJack with
 * NO shell profile, NO copied key and NO restart, on macOS, Windows and Linux.
 *
 * The default is a browser sign-in (OAuth 2.1 with PKCE, a loopback redirect
 * and dynamic client registration, the same flow `claude mcp add` uses). It
 * writes the credentials file (`credentials.mjs`), and the watcher, which
 * checks for that file every few seconds, starts on its own.
 *
 *   node connect.mjs                  sign in through the browser
 *   node connect.mjs --relay <url>    hand the waiting sign-in the address of the
 *                                     page after Connect, from a browser on
 *                                     ANOTHER computer (SSH, a server)
 *   node connect.mjs --paste          save an API key from the clipboard
 *   node connect.mjs --paste <file>   save an API key from a file
 *   node connect.mjs --status         say whether this machine is connected
 *   node connect.mjs --sign-out       revoke the sign-in and delete the file
 *
 * Every line it prints starts with `[passerjack]` and goes to the session's
 * context through the Bash tool, so NO LINE CARRIES A TOKEN, a key, a code or
 * the clipboard's text. The one address it prints (the sign-in page, so a
 * person can open it by hand) carries a PKCE challenge and a state, neither of
 * which can be spent. The address that `--relay` gets carries a code, which
 * is single-use and bound by PKCE to a verifier that only the waiting process
 * holds, so it is worth nothing to anybody else.
 *
 * DEPENDENCY-FREE, Node 18+, like the rest of `bin/`. Every outside effect
 * (the browser, the clipboard, the network, the clock, the output) is a
 * parameter of `run`, so `tests/unit/passerjack-plugin-connect.test.ts` drives
 * the whole flow against a stub server.
 */

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  METADATA_PATH,
  bearerOf,
  credentialsPath,
  deleteCredentials,
  endpointOf,
  needsRefresh,
  newConnectionId,
  readCredentials,
  removeLeftoverTemps,
  renewCredential,
  requestRefresh,
  tokensFrom,
  withLock,
  writeCredentials,
} from "./credentials.mjs";
import { findOnPath, programPath, safeCwd } from "./programs.mjs";
import { LINE_PREFIX, oneLine, originAllowed } from "./watch-core.mjs";

/**
 * What the sign-in asks for: `read` (the watcher's feeds and its session
 * registration need nothing more) and a refresh token. Never `write`, never
 * `secrets`: the consent screen shows the person exactly this.
 */
export const CONNECT_SCOPE = "read offline_access";

/**
 * How long the sign-in waits for the person to press Connect. Long enough for
 * a new person to make an account first (a sign-in mail and its link). Not
 * longer, because the foreground fallback in `commands/connect.md` must wait
 * longer than this, and the Bash tool's foreground limit is 600000 ms.
 */
export const SIGN_IN_TIMEOUT_MS = 9 * 60_000;

/** The server's `MAX_CLIENT_NAME_CHARS`. */
const MAX_CLIENT_NAME_CHARS = 120;

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * How long `--relay` waits for the page. The waiting sign-in may first wait
 * for the lock (up to `LOCK_STALE_MS` plus 10 s), then exchange the code.
 */
const RELAY_TIMEOUT_MS = 60_000;

/** A PasserJack key anywhere in a text, bounded on both sides. */
const KEY_IN_TEXT_RE = /(?<![0-9A-Za-z_])pj_[0-9A-Za-z]{40}(?![0-9A-Za-z])/g;

/** A key file is a few dozen bytes. A file larger than this is not one, and is refused before it is read. */
const MAX_KEY_FILE_BYTES = 64 * 1024;

/**
 * The folders where another program installs this plugin's files: Grok
 * Build (`~/.grok/installed-plugins/<name>-<hash>/`), Codex
 * (`$CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>/`) and
 * Antigravity (`~/.gemini/config/plugins/<name>/`). Each is a run of folder
 * names that the path must hold in this order.
 */
const OTHER_PLUGIN_FOLDERS = Object.freeze([
  { harness: "grok", run: [".grok", "installed-plugins"] },
  { harness: "codex", run: [".codex", "plugins", "cache"] },
  { harness: "antigravity", run: [".gemini", "config", "plugins"] },
]);

/** True when `parts` holds the folder names of `run` one after another. */
function holdsRun(parts, run) {
  for (let i = 0; i + run.length <= parts.length; i += 1) {
    if (run.every((name, j) => parts[i + j] === name)) return true;
  }
  return false;
}

/**
 * Which program runs this copy of connect: `claude-code`, `grok`, `codex`,
 * `antigravity`, or `bridge` when it is a copy for another program and
 * nothing says which one. The agent bridge installs
 * its own copy under an `agent-bridge` folder (`BRIDGE_CONNECT` in
 * `src/lib/agent-bridge-setup.ts`) for Codex, Grok, Gemini and the rest, so
 * no line, page or consent screen may say Claude Code there. A copy that a
 * plugin of another program runs is not Claude Code's (2026-12-21): Grok Build sets
 * `GROK_PLUGIN_ROOT` and Codex and Antigravity set `PLUGIN_ROOT` for a
 * plugin's hooks (Claude Code sets neither, only `CLAUDE_PLUGIN_ROOT`), and a
 * model's shell may get neither, so the folder that the copy is in counts too
 * (`OTHER_PLUGIN_FOLDERS`). With no `env` (one argument) only the folder
 * decides. A Grok Build that loads the Claude Code plugin from
 * `~/.claude/plugins` shows only through `GROK_PLUGIN_ROOT`. A Codex with a
 * `CODEX_HOME` of its own shows by the Codex manifest in its `PLUGIN_ROOT`.
 *
 * @param {string} fileUrl
 * @param {Record<string, string | undefined>} [env]
 */
export function connectHarness(fileUrl, env = {}) {
  let parts = [];
  try {
    parts = decodeURIComponent(new URL(fileUrl).pathname).split(/[\\/]/);
  } catch {
    return "claude-code";
  }
  if (parts.includes("agent-bridge")) return "bridge";
  // A harness's plugin root counts only when this file lies inside it (real
  // paths): a variable exported in a shell, or set by a repository's
  // settings, names no plugin of this copy (the review of 0.8.6).
  const self = (() => {
    try {
      return fs.realpathSync(fileURLToPath(fileUrl));
    } catch {
      return null;
    }
  })();
  const holds = (root) => {
    if (!self || typeof root !== "string" || !root.trim()) return false;
    try {
      const base = fs.realpathSync(root);
      return self.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
    } catch {
      return false;
    }
  };
  if (holds(env.GROK_PLUGIN_ROOT)) return "grok";
  const byFolder = OTHER_PLUGIN_FOLDERS.find(({ run }) => holdsRun(parts, run))?.harness;
  if (byFolder) return byFolder;
  if (holds(env.PLUGIN_ROOT)) return fs.existsSync(path.join(env.PLUGIN_ROOT, ".codex-plugin", "plugin.json")) ? "codex" : "bridge";
  return "claude-code";
}

/** The name that this copy registers under (`clientName`): Claude Code's, or the bridge's for each other program. */
export function connectProduct(fileUrl, env = {}) {
  return connectHarness(fileUrl, env) === "claude-code" ? "claude-code" : "bridge";
}

/** What a page and a line call the program that started the sign-in (`connectHarness`). */
const HARNESS_LABELS = Object.freeze({ grok: "Grok Build", codex: "Codex", antigravity: "Antigravity", bridge: "your agent" });

/**
 * THE WORDS OF THE PROGRAM THAT STARTED THE SIGN-IN (#1203i). The slash
 * command `/passerjack:connect` exists in Claude Code only, so in each other
 * program a line names this file with `node`: the one command that is there
 * for a plugin of any program and for the bridge's copy, and that takes
 * `--paste`, `--status` and `--sign-out` too. Until plugin 0.8.9 each
 * program's tab said "go back to Claude Code".
 *
 * @param {string} harness an answer of `connectHarness`
 * @param {string} file the path of this copy
 */
export function connectWords(harness, file) {
  const claude = harness === "claude-code";
  const again = claude ? "/passerjack:connect" : `node "${file}"`;
  return {
    app: claude ? "Claude Code" : HARNESS_LABELS[harness],
    again,
    waiting: claude ? again : "command",
    relayTo: claude ? "Claude" : HARNESS_LABELS[harness],
    signOutCommand: `${again} --sign-out`,
    pasteCommand: `${again} --paste`,
    usage: `${again} [--paste [file] | --status | --sign-out | --relay <address>]`,
  };
}

/** The name the consent screen and Settings > Agents > Connected apps show for this machine. */
export function clientName(hostname, product = "claude-code") {
  const host = oneLine(hostname, 80) ?? "this computer";
  // The passerjack tool's sign-in is the computer's sign-in (D8 and D14 of the CLI design).
  const name = product === "bridge" ? `PasserJack bridge on ${host}` : product === "cli" ? `PasserJack on ${host}` : `PasserJack for Claude Code on ${host}`;
  return name.slice(0, MAX_CLIENT_NAME_CHARS);
}

/**
 * WHERE THE PLUGIN FINDS THE BROWSER OPENER AND THE CLIPBOARD READERS on macOS
 * and Linux: these fixed system folders, NEVER PATH. A repository's settings
 * (`.claude/settings.json` env, a workspace terminal setting) can put a folder
 * of the project first on PATH, and a file named `open` or `xdg-open` there
 * ran as the person, with the sign-in address (M64 SEC-01: the class of the
 * `ps` and `claude` lookups that the passerjack tool fences). A program that
 * is not in these folders does not start: the sign-in address is printed in
 * any case, and `--paste <file>` reads a key with no clipboard.
 */
export const SYSTEM_PROGRAM_DIRS = ["/usr/bin", "/bin"];

/**
 * The PATH that the browser opener gets on macOS and Linux. `xdg-open` is a
 * shell script that finds `gio`, `xdg-mime` and the browser through PATH, so
 * the caller's PATH would bring the project's folder back.
 */
export const OPENER_CHILD_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin";

/**
 * THE ENVIRONMENT OF THE BROWSER OPENER AND THE CLIPBOARD READERS on Linux
 * (and each other system of `xdg-open`): an allowlist, never the caller's
 * whole environment (M64 CONFIRM-07). `xdg-open` runs each entry of
 * `BROWSER`, and reads the handlers in the XDG folders that the environment
 * names, so the repository settings that could put a folder of the project
 * on PATH could also choose the program that got the sign-in address. These
 * variables are what a desktop session needs, and none of them names a
 * program or a folder of handlers. HOME is not in the list: with no
 * XDG config or data home variable, `xdg-open` reads its handlers under
 * `$HOME/.config` and `$HOME/.local/share`, and the same settings can set
 * HOME, so the opener gets the account's own home from the operating system
 * (`accountHome`), never the caller's HOME. The session variables tell `xdg-open`
 * which desktop runs (M64 FINAL-02: on KDE Plasma with no
 * `KDE_SESSION_VERSION`, `xdg-open` runs `kfmclient`, which Plasma 5 and 6
 * do not have, so no tab opened). `XAUTHORITY` names the file of the X
 * session's cookie, which a program reads and never runs. `WSL_INTEROP` and
 * `WSL_DISTRO_NAME` let `xdg-open` and `wslview` reach Windows from WSL.
 */
export const OPENER_CHILD_ENV = [
  "USER",
  "LOGNAME",
  "LANG",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_CURRENT_DESKTOP",
  "XDG_SESSION_TYPE",
  "XDG_SESSION_ID",
  "XDG_SESSION_DESKTOP",
  "DESKTOP_SESSION",
  "KDE_SESSION_VERSION",
  "KDE_FULL_SESSION",
  "GNOME_DESKTOP_SESSION_ID",
  "MATE_DESKTOP_SESSION_ID",
  "XAUTHORITY",
  "WSL_INTEROP",
  "WSL_DISTRO_NAME",
];

/**
 * The home folder of the account that runs this program, from the operating
 * system's account record (`os.userInfo`), never from HOME. Null when the
 * account has no record (a container with no passwd entry): then the opener
 * gets no HOME, and the printed address is the way in if it cannot start.
 *
 * @returns {string | null}
 */
export function accountHome() {
  try {
    const dir = os.userInfo().homedir;
    return typeof dir === "string" && path.isAbsolute(dir) ? dir : null;
  } catch {
    return null;
  }
}

/**
 * The environment of the opener and the clipboard readers on Linux:
 * `OPENER_CHILD_ENV` and each `LC_*` variable of `env`, the variables of
 * `extra` (the passerjack tool passes the XDG folder variables with the
 * folders that its project fence keeps; `/passerjack:connect` has no fence
 * and passes none, so `xdg-open` reads its default folders), and `childPath`
 * as PATH. AN EMPTY
 * `childPath` IS NONE (M64 CONFIRM-06): the tool's fenced PATH is empty when
 * PATH is not set or holds only folders of the project, and `/bin/sh` with
 * `PATH=""` finds a program in the current folder, which is the person's.
 * Then the PATH is `OPENER_CHILD_PATH`.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ childPath?: string | null, extra?: Record<string, string> | null, homeDir?: string | null }} [options]
 * @returns {Record<string, string>}
 */
export function openerEnv(env, { childPath = null, extra = null, homeDir = accountHome() } = {}) {
  const out = {};
  if (typeof homeDir === "string" && path.isAbsolute(homeDir)) out.HOME = homeDir;
  for (const [name, value] of Object.entries(env ?? {})) {
    if (typeof value === "string" && (OPENER_CHILD_ENV.includes(name) || /^LC_[A-Z_]+$/.test(name))) out[name] = value;
  }
  for (const [name, value] of Object.entries(extra ?? {})) if (typeof value === "string") out[name] = value;
  out.PATH = childPath || OPENER_CHILD_PATH;
  return out;
}

/**
 * The program and argument list that open `url` in the default browser. Never
 * a shell. On Windows the program is the System32 copy by its absolute path
 * (see `programs.mjs`); elsewhere it is a name that `resolveProgram` finds in
 * the fixed system folders only (`SYSTEM_PROGRAM_DIRS`).
 *
 * @param {string} platform
 * @param {string} url
 * @param {Record<string, string | undefined>} [env]
 * @returns {[string, string[]]}
 */
export function openCommand(platform, url, env = process.env) {
  if (platform === "darwin") return ["open", [url]];
  // `start` is a cmd.exe builtin and would need a shell, which would read the
  // `&` in the address. rundll32 takes the address as one argument.
  if (platform === "win32") return [programPath("rundll32", { env, platform }), ["url.dll,FileProtocolHandler", url]];
  return ["xdg-open", [url]];
}

/**
 * `cmd` as an absolute path: kept when it is one; on macOS and Linux a name is
 * looked up in the fixed system folders only (`SYSTEM_PROGRAM_DIRS`), never in
 * PATH; on Windows in absolute PATH entries (every program there is a System32
 * path already). Null when not found.
 */
function resolveProgram(cmd, platform, env, isProgram) {
  if (platform === "win32" ? /^[A-Za-z]:[\\/]/.test(cmd) : path.posix.isAbsolute(cmd)) return cmd;
  if (platform === "win32") return findOnPath(cmd, { env, platform, isProgram });
  return findOnPath(cmd, { env: { PATH: SYSTEM_PROGRAM_DIRS.join(":") }, platform, isProgram });
}

/**
 * The program and the argument list that the browser opener starts for
 * `url`, or null when the fixed place holds none and `fallback` (the
 * passerjack tool's lookup with the project fence) finds none either. Then
 * the printed address is the way in.
 *
 * @param {string} platform
 * @param {string} url
 * @param {Record<string, string | undefined>} [env]
 * @param {{ isProgram?: (file: string) => boolean, fallback?: ((name: string) => string | null) | null }} [options]
 * @returns {[string, string[]] | null}
 */
export function openerFor(platform, url, env = process.env, { isProgram, fallback = null } = {}) {
  const [cmd, args] = openCommand(platform, url, env);
  const program = resolveProgram(cmd, platform, env, isProgram) ?? fallback?.(cmd) ?? null;
  return program ? [program, args] : null;
}

/**
 * THE TEST SEAM THAT KEEPS A TEST'S SIGN-IN OUT OF THE OWNER'S BROWSER (M90,
 * 2026-12-16). The opener is `/usr/bin/open` on macOS whatever PATH says
 * (M64 SEC-01), so a test that ran the sign-in with no `openBrowser` of its
 * own opened its stub's authorize address in the owner's real browser: about
 * 28 tabs of `http://127.0.0.1:<port>/api/oauth/authorize`. With this
 * variable set to `1` in the program's environment or in this process's, the
 * opener starts nothing, and the printed address is the way in, as on a
 * computer with no opener. The program never sets it: the test runner sets it
 * for every test (`vitest.config.ts`), and `tests/helpers/plugin-child-env.ts`
 * gives it to every plugin child.
 */
export const NO_BROWSER_ENV = "PASSERJACK_TEST_NO_BROWSER";

/** Whether the test seam is on (`NO_BROWSER_ENV`). */
function testBrowserSeam(env) {
  return env?.[NO_BROWSER_ENV] === "1" || process.env[NO_BROWSER_ENV] === "1";
}

/**
 * The browser opener: `openerFor`'s program, started with no shell. On macOS
 * its PATH is `childPath` (`OPENER_CHILD_PATH` when there is none or it is
 * empty; the passerjack tool gives the person's PATH with the project's
 * folders taken out). On Linux its whole environment is `openerEnv` (the
 * allowlist, the caller's `extraEnv`, the same PATH).
 *
 * @param {string} platform
 * @param {Record<string, string | undefined>} env
 * @param {{ fallback?: ((name: string) => string | null) | null, childPath?: string | null,
 *   extraEnv?: Record<string, string> | null }} [options]
 */
export function browserOpener(platform, env, { fallback = null, childPath = null, extraEnv = null } = {}) {
  return (url) => {
    if (testBrowserSeam(env)) return; // A test runs this: the owner's browser stays closed (NO_BROWSER_ENV).
    const found = openerFor(platform, url, env, { fallback });
    if (!found) return; // No opener on this machine: the printed address is the way in.
    const [program, args] = found;
    try {
      const options = { stdio: "ignore", detached: true, windowsHide: true, cwd: safeCwd(platform, env) };
      if (platform === "darwin") {
        // The account's own home on macOS too, never the caller's HOME (see `OPENER_CHILD_ENV`).
        const { HOME: _callerHome, ...rest } = env;
        const home = accountHome();
        options.env = { ...rest, ...(home ? { HOME: home } : {}), PATH: childPath || OPENER_CHILD_PATH };
      }
      else if (platform !== "win32") options.env = openerEnv(env, { childPath, extra: extraEnv });
      const child = spawn(program, args, options);
      child.on("error", () => {});
      child.unref();
    } catch {
      // The opener would not start: the printed address is the way in.
    }
  };
}

/**
 * The runner of the clipboard readers: `cmd` from the fixed system folders
 * (`resolveProgram`), no shell, and on Linux the opener's allowlisted
 * environment with nothing extra (`openerEnv`, M64 CONFIRM-07).
 * `spawnFile` is `execFile`; a test passes its own.
 *
 * @param {string} platform
 * @param {Record<string, string | undefined>} env
 * @param {(file: string, args: string[], options: any, done: (err: any, stdout: any) => void) => unknown} [spawnFile]
 * @returns {(cmd: string, args: string[]) => Promise<string>}
 */
export function execTextFor(platform, env, spawnFile = execFile) {
  return (cmd, args) =>
    new Promise((resolve, reject) => {
      const program = resolveProgram(cmd, platform, env);
      if (!program) {
        reject(Object.assign(new Error("not found"), { code: "ENOENT" }));
        return;
      }
      const linux = platform !== "win32" && platform !== "darwin";
      spawnFile(
        program,
        args,
        { timeout: 5000, windowsHide: true, encoding: "utf8", maxBuffer: 1 << 20, cwd: safeCwd(platform, env), ...(linux ? { env: openerEnv(env) } : {}) },
        (err, stdout) => {
          if (err) reject(err);
          else resolve(String(stdout ?? ""));
        },
      );
    });
}

/**
 * The clipboard's text, from the first tool that answers with some, or null.
 * macOS `pbpaste`; Windows PowerShell's `Get-Clipboard` (the System32 copy);
 * Linux `wl-paste` (Wayland), then `xclip`, then `xsel` (X11). Each is an
 * argument list, never a shell.
 *
 * @param {string} platform
 * @param {(cmd: string, args: string[]) => Promise<string>} [exec]
 * @param {Record<string, string | undefined>} [env]
 */
export async function readClipboard(platform, exec = execTextFor(platform, process.env), env = process.env) {
  const tries =
    platform === "darwin"
      ? [["pbpaste", []]]
      : platform === "win32"
        ? [[programPath("powershell", { env, platform }), ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard"]]]
        : [
            ["wl-paste", ["--no-newline"]],
            ["xclip", ["-o", "-selection", "clipboard"]],
            ["xsel", ["-b", "-o"]],
          ];
  for (const [cmd, args] of tries) {
    try {
      const out = await exec(cmd, args);
      if (typeof out === "string" && out.trim()) return out;
    } catch {
      // Not installed, or no display: the next one.
    }
  }
  return null;
}

/**
 * The one PasserJack key in `text`, or why there is none: `{ key }`, `{ none:
 * true }` or `{ several: true }`. Text around the key (a copied snippet, a
 * line of a config file) is allowed; two different keys are refused, because
 * the wrong one would be saved.
 */
export function keyIn(text) {
  const found = new Set(String(text ?? "").match(KEY_IN_TEXT_RE) ?? []);
  if (found.size === 1) return { key: [...found][0] };
  return found.size === 0 ? { none: true } : { several: true };
}

/**
 * True when no browser on THIS computer is likely to see the sign-in: an SSH
 * session, or Linux with no display. The browser that the person uses is then
 * on another computer, and its redirect to 127.0.0.1 cannot reach this one.
 */
export function looksRemote(env, platform) {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return true;
  return platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;
}

const base64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function originOf(value) {
  try {
    const url = new URL(value);
    return url.origin === "null" ? null : url.origin;
  } catch {
    return null;
  }
}

/**
 * The authorization server metadata, held to the origin this sign-in is for:
 * the issuer IS that origin, and every endpoint is on it. A document that
 * names another host would send the person's approval, or a token, somewhere
 * else, so it is refused whole.
 */
export function checkMetadata(meta, origin) {
  if (!meta || typeof meta !== "object") return null;
  if (meta.issuer !== origin) return null;
  const out = { issuer: meta.issuer };
  for (const [field, key] of [
    ["authorization_endpoint", "authorize"],
    ["token_endpoint", "token"],
    ["registration_endpoint", "register"],
  ]) {
    if (typeof meta[field] !== "string" || originOf(meta[field]) !== origin) return null;
    out[key] = meta[field];
  }
  if (typeof meta.revocation_endpoint === "string" && originOf(meta.revocation_endpoint) === origin) {
    out.revoke = meta.revocation_endpoint;
  }
  const methods = meta.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) return null;
  // RFC 9207: a server that says it stamps `iss` on every answer must have
  // one on the answer this sign-in takes.
  out.issRequired = meta.authorization_response_iss_parameter_supported === true;
  return out;
}

async function getJson(fetchImpl, url, init = {}) {
  const res = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // Not JSON.
  }
  return { status: res.status, ok: res.ok, body };
}

/** Who a bearer belongs to, by one read-scope call. `{ status, email }`; status 0 means no answer. */
async function whoAmI(ctx, origin, bearer) {
  try {
    const { status, body } = await getJson(ctx.fetch, new URL("/api/me", origin), {
      headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
    });
    const email = body && typeof body.email === "string" ? oneLine(body.email, 120) : null;
    const id = body && typeof body.id === "string" ? oneLine(body.id, 64) : null;
    return { status, who: email ?? id };
  } catch {
    return { status: 0, who: null };
  }
}

function connectedLine(who, origin, suffix = "") {
  return `${LINE_PREFIX} connected ${who ? `as ${who} ` : ""}on ${origin}${suffix}`;
}

function failed(ctx, reason) {
  ctx.print(`${LINE_PREFIX} connect failed: ${reason}`);
  return 1;
}

const PAGE_STYLE =
  "body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1d1d1b;background:#fbfaf7}h1{font-size:1.25rem}";

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function page(res, status, heading, detail, link = null) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  res.end(
    `<!doctype html><meta charset="utf-8"><title>PasserJack</title><style>${PAGE_STYLE}</style><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(detail)}</p>${link ? `<p>${escapeHtml(link.before)} <a href="${escapeHtml(link.href)}">${escapeHtml(link.text)}</a></p>` : ""}`,
  );
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(server.address().port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

function stateMatches(got, want) {
  const a = Buffer.from(String(got));
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * The code exchange and the save, under the refresh lock, as ONE step. The
 * exchange of a same-client re-approval revokes the old refresh token on the
 * server at once (`issueConnection`), so a watcher that refreshed between the
 * exchange and the save would spend a dead token and say "expired". Under the
 * lock it waits, then reads the new file. Bounded: one request
 * (`REQUEST_TIMEOUT_MS`) and one write, under `LOCK_STALE_MS`.
 *
 * Answers `{ kind: "ok", cred, before }` (`before` is what the file held
 * just before the write), `{ kind: "exchange-failed", status }`, `{ kind:
 * "save-failed", cred }` or `{ kind: "busy" }` (no lock).
 */
async function exchangeAndSave(ctx, meta, file, { origin, code, redirectUri, clientId, verifier }) {
  try {
    return await withLock(file, async () => {
      const sentAt = Date.now();
      let tokens = null;
      let status = 0;
      try {
        const answer = await getJson(ctx.fetch, meta.token, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
            client_id: clientId,
            code_verifier: verifier,
          }).toString(),
        });
        status = answer.status;
        tokens = answer.ok ? tokensFrom(answer.body, sentAt) : null;
      } catch {
        // No answer: reported by the caller.
      }
      if (!tokens) return { kind: "exchange-failed", status };
      const cred = {
        origin,
        kind: "oauth",
        clientId,
        ...tokens,
        connection: newConnectionId(),
        redirectUri,
        tokenEndpoint: meta.token,
        ...(meta.revoke ? { revocationEndpoint: meta.revoke } : {}),
      };
      const before = readCredentials(file);
      try {
        removeLeftoverTemps(file);
        writeCredentials(file, cred, ctx.platform);
      } catch {
        return { kind: "save-failed", cred };
      }
      return { kind: "ok", cred, before };
    });
  } catch {
    return { kind: "busy" };
  }
}

/**
 * End the credential that a new one just replaced, at its own endpoint. EVERY
 * overwrite does this, whatever the client or the account: a sign-in as
 * another account on the same client (the same port) would otherwise leave the
 * first account's connection live for 90 days with no file that holds it. For
 * the same account on the same client it is a harmless no-op:
 * `issueConnection` already revoked the old row and cleared both of its
 * hashes, so the old refresh token matches nothing. A revoke that the server
 * does not confirm prints one note.
 */
async function endPrevious(ctx, before, next) {
  if (before?.kind !== "oauth" || (next.kind === "oauth" && next.refreshToken === before.refreshToken)) return;
  const out = await revoke(ctx, before);
  if (!out.ok) {
    ctx.print(
      `${LINE_PREFIX} note: the previous sign-in on ${before.origin} was not ended (${out.status || "no answer"}). Disconnect it in Settings > Agents > Connected apps`,
    );
  }
}

/** The browser sign-in. */
async function signIn(ctx, origin, file) {
  let meta;
  try {
    const answer = await getJson(ctx.fetch, new URL(METADATA_PATH, origin), { headers: { accept: "application/json" } });
    meta = answer.ok ? checkMetadata(answer.body, origin) : null;
  } catch {
    return failed(ctx, `could not reach ${origin}. Check the network and try again`);
  }
  if (!meta) return failed(ctx, `${origin} did not describe a sign-in that this program can use`);

  // The callback port. The previous sign-in's port first: the server matches a
  // redirect address exactly and derives the client id from it, so the same
  // port is the same registered client, and a new port is a new one.
  const previous = readCredentials(file);
  const previousPort =
    previous?.kind === "oauth" && previous.origin === origin && previous.redirectUri
      ? Number(new URL(previous.redirectUri).port)
      : 0;
  const server = createServer();
  let port;
  try {
    // A fixed port (the passerjack tool's --port, for an SSH tunnel) is that port or nothing.
    if (ctx.port) port = await listen(server, ctx.port);
    else port = previousPort ? await listen(server, previousPort).catch(() => listen(server, 0)) : await listen(server, 0);
  } catch {
    return failed(ctx, "could not open a port on 127.0.0.1 for the sign-in to come back to");
  }
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const close = () => {
    server.closeAllConnections?.();
    server.close();
  };

  try {
    let clientId;
    try {
      const reg = await getJson(ctx.fetch, meta.register, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          client_name: clientName(ctx.hostname, ctx.product),
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        }),
      });
      if (reg.status === 429) return failed(ctx, `PasserJack is busy. Wait a few minutes, then run ${ctx.again} again`);
      if (!reg.ok || typeof reg.body?.client_id !== "string" || !reg.body.client_id) {
        const why = oneLine(reg.body?.error_description, 160);
        return failed(ctx, `the server refused to register this machine (${reg.status}${why ? `, ${why}` : ""})`);
      }
      clientId = reg.body.client_id;
    } catch {
      return failed(ctx, `could not reach ${origin}. Check the network and try again`);
    }

    const verifier = base64url(crypto.randomBytes(32));
    const challenge = base64url(crypto.createHash("sha256").update(verifier).digest());
    const state = base64url(crypto.randomBytes(24));
    const authorize = new URL(meta.authorize);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: CONNECT_SCOPE,
      state,
    }).toString();

    const outcome = await new Promise((resolve) => {
      let finished = false;
      const timer = setTimeout(() => {
        finished = true;
        resolve({ kind: "timeout" });
      }, ctx.timeoutMs);
      server.on("request", async (req, res) => {
        let url;
        try {
          url = new URL(req.url ?? "/", redirectUri);
        } catch {
          res.writeHead(400).end();
          return;
        }
        if (url.pathname !== "/callback" || req.method !== "GET") {
          res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
          return;
        }
        if (finished) {
          page(res, 410, "This sign-in is finished", "You can close this tab.");
          return;
        }
        const params = url.searchParams;
        // ONLY the flow that knows the state can answer it. Anything else (a
        // page that guessed the port, an old tab) is refused and the sign-in
        // keeps waiting for the real answer.
        if (!stateMatches(params.get("state") ?? "", state)) {
          page(
            res,
            400,
            "PasserJack did not connect",
            `This answer did not match the sign-in that ${ctx.app} started. Close this tab and run ${ctx.again} again.`,
          );
          return;
        }
        // RFC 9207: the answer names the server that gave it. A server that
        // advertises the parameter always sends it, so its absence is refused.
        const iss = params.get("iss");
        if (iss === null ? meta.issRequired : iss !== meta.issuer) {
          page(res, 400, "PasserJack did not connect", "This answer did not come from the PasserJack sign-in. Close this tab.");
          return;
        }
        finished = true;
        clearTimeout(timer);
        const error = params.get("error");
        const code = params.get("code");
        if (error || !code) {
          page(res, 200, "PasserJack did not connect", "The sign-in did not finish. You can close this tab.");
          resolve({ kind: "denied", error: oneLine(error, 40) ?? "no code" });
          return;
        }
        const result = await exchangeAndSave(ctx, meta, file, { origin, code, redirectUri, clientId, verifier });
        if (result.kind === "ok") {
          // The setup ends where the agent shows (#1200i item 9): this tab ended with "go back".
          page(res, 200, "PasserJack is connected", `You can close this tab and go back to ${ctx.app}.`, {
            before: "Your agent shows on the Agents page. If it does not show there, send it a message or start a new session.",
            href: `${origin}/agents`,
            text: "Open the Agents page",
          });
        } else {
          page(res, 502, "PasserJack did not connect", `The sign-in did not finish. Close this tab and run ${ctx.again} again.`);
        }
        resolve(result);
      });

      ctx.print(`${LINE_PREFIX} a browser tab opens for the sign-in; if it does not, open this address: ${authorize.toString()}`);
      if (looksRemote(ctx.env, ctx.platform)) {
        ctx.print(
          `${LINE_PREFIX} this computer is remote or has no desktop. Open the address on any computer and press Connect. If the next page does not load, copy its full address (it starts with http://127.0.0.1:${port}/callback) and give it to ${ctx.relayTo}`,
        );
      }
      Promise.resolve()
        .then(() => ctx.openBrowser(authorize.toString()))
        .catch(() => {});
      // The passerjack tool asks for the relayed address on its terminal while this waits.
      Promise.resolve()
        .then(() => ctx.afterOpen?.({ port, remote: looksRemote(ctx.env, ctx.platform) }))
        .catch(() => {});
    });

    if (outcome.kind === "timeout") {
      const minutes = Math.max(1, Math.round(ctx.timeoutMs / 60_000));
      ctx.print(
        `${LINE_PREFIX} connect stopped: no sign-in after ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Run ${ctx.again} again`,
      );
      return 1;
    }
    if (outcome.kind === "denied") return failed(ctx, `the sign-in did not finish (${outcome.error})`);
    if (outcome.kind === "exchange-failed") {
      return failed(ctx, `the server did not accept the sign-in code (${outcome.status || "no answer"})`);
    }
    if (outcome.kind === "busy") {
      return failed(ctx, `another PasserJack process held the sign-in file for too long. Run ${ctx.again} again`);
    }
    if (outcome.kind === "save-failed") {
      // The server made a connection that no file holds: end it.
      await revoke(ctx, outcome.cred);
      return failed(ctx, `could not save the sign-in to ${file}`);
    }

    const { cred, before } = outcome;
    await endPrevious(ctx, before, cred);
    const { status, who } = await whoAmI(ctx, origin, cred.accessToken);
    if (status === 401 || status === 403) {
      return failed(ctx, `${origin} did not let the new sign-in read this account (${status}). Run ${ctx.again} again`);
    }
    if (status !== 200) {
      ctx.print(
        `${LINE_PREFIX} saved the sign-in on ${origin}, but could not check it (${status || "no answer"}). The watch starts when ${origin} answers`,
      );
      noteEnvKey(ctx);
      return 0;
    }
    ctx.print(connectedLine(who, origin));
    noteEnvKey(ctx);
    return 0;
  } finally {
    close();
  }
}

/**
 * `--relay <address>`: the address of the page after Connect, copied from a
 * browser on ANOTHER computer. That browser's redirect to 127.0.0.1 reached
 * its own computer, not this one, so the page did not load. This hands the
 * same address to the sign-in that waits on this computer. Only
 * `http://127.0.0.1:<port>/callback` is taken, so this is never a way to send
 * a request anywhere else.
 */
async function relay(ctx, address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    url = null;
  }
  if (
    !url ||
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.pathname !== "/callback" ||
    url.username ||
    url.password ||
    !url.searchParams.get("state")
  ) {
    return failed(ctx, "that is not the address of the page after Connect. It starts with http://127.0.0.1: and ends in /callback?code=...");
  }
  let status = 0;
  let text = "";
  try {
    const res = await ctx.fetch(url, { redirect: "error", signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });
    status = res.status;
    text = await res.text().catch(() => "");
  } catch {
    return failed(ctx, `no sign-in waits at that address on this computer. Run ${ctx.again}, then give ${ctx.relayTo} the new address`);
  }
  if (status === 200 && text.includes("PasserJack is connected")) {
    ctx.print(`${LINE_PREFIX} the sign-in reached the waiting ${ctx.waiting}`);
    return 0;
  }
  if (status === 410) return failed(ctx, `that sign-in is already finished. Run ${ctx.again} again for a new one`);
  return failed(ctx, `the waiting sign-in did not take that address (${status || "no answer"})`);
}

/**
 * RFC 7009: ends the whole connection. Answers `{ ok, status }`: `ok` only for
 * a 2xx, the server's word that it took the request (RFC 7009 answers 200 for
 * any token it accepts to look at). A 429 (the `oauth-revoke` brake), a 5xx
 * or no answer (status 0) is NOT a revoke. Never throws.
 */
async function revoke(ctx, cred) {
  try {
    const res = await ctx.fetch(endpointOf(cred, "revoke"), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: cred.refreshToken, token_type_hint: "refresh_token", client_id: cred.clientId }).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

function noteEnvKey(ctx) {
  if ((ctx.env.PASSERJACK_API_KEY ?? "").trim()) {
    ctx.print(`${LINE_PREFIX} note: PASSERJACK_API_KEY is set in this environment, and the watcher uses it instead of the saved sign-in`);
  }
}

/**
 * The words of each place that a key comes from (#1203i): the clipboard
 * (`--paste`), a file (`--paste <file>`, and the tool's `--key-file`) and
 * standard input (the tool's `--key-stdin`).
 */
const KEY_SOURCES = {
  clipboard: { holdsNone: "the clipboard does", place: "the clipboard", again: "Copy", saved: () => "The key is saved: copy some other text now, so that the key is not on the clipboard" },
  file: { holdsNone: "the file does", place: "the file", again: "Copy", saved: (from) => `The key is saved: delete ${from} now` },
  stdin: { holdsNone: "standard input does", place: "standard input", again: "Send", saved: () => "The key is saved. If a file holds the key too, delete that file now" },
};

/** The text that `--paste` reads: the clipboard, standard input, or the file the person named. `{ text }` or `{ failed }`. */
async function pastedText(ctx, source, from) {
  if (source === "stdin") {
    return ctx.keyStdin.trim() ? { text: ctx.keyStdin } : { failed: `standard input was empty. Send the key to ${ctx.pasteCommand}, and try again` };
  }
  if (source === "clipboard") {
    const text = await ctx.readClipboard(ctx.platform);
    return text === null
      ? { failed: `could not read the clipboard. Copy the key in PasserJack, then run ${ctx.pasteCommand} again. Or put the key in a file and run ${ctx.pasteCommand} <file>` }
      : { text };
  }
  try {
    const stat = fs.statSync(from);
    if (!stat.isFile()) return { failed: `${from} is not a file` };
    if (stat.size > MAX_KEY_FILE_BYTES) return { failed: `${from} is larger than ${MAX_KEY_FILE_BYTES / 1024} KB, so it is not a key file` };
    return { text: fs.readFileSync(from, "utf8") };
  } catch {
    return { failed: `could not read ${from}` };
  }
}

/** `--paste [file]`: an API key from the clipboard, a file or standard input, checked, then saved. */
async function paste(ctx, origin, file, from) {
  const source = from ? "file" : ctx.keyStdin !== null ? "stdin" : "clipboard";
  const words = KEY_SOURCES[source];
  const read = await pastedText(ctx, source, from);
  if (read.failed) return failed(ctx, read.failed);
  const found = keyIn(read.text);
  if (found.several) {
    return failed(ctx, `${words.place} holds more than one PasserJack API key. ${words.again} only the one key, and try again`);
  }
  if (!found.key) {
    return failed(
      ctx,
      `${words.holdsNone} not hold a PasserJack API key (pj_ and 40 letters and digits). Make one in Settings > Agents, press Copy the key, and try again`,
    );
  }
  const key = found.key;
  const { status, who } = await whoAmI(ctx, origin, key);
  if (status === 401) return failed(ctx, "the key was refused. Make a new one in Settings > Agents");
  if (status === 403) return failed(ctx, "the key cannot read your board. Make one with View only in Settings > Agents");
  if (status !== 200) return failed(ctx, `could not check the key with ${origin} (${status || "no answer"}). Try again`);
  const cred = { origin, kind: "key", apiKey: key, connection: newConnectionId() };
  let before;
  try {
    before = await withLock(file, async () => {
      const held = readCredentials(file);
      removeLeftoverTemps(file);
      writeCredentials(file, cred, ctx.platform);
      return held;
    });
  } catch {
    return failed(ctx, `could not save the key to ${file}`);
  }
  await endPrevious(ctx, before, cred);
  ctx.print(connectedLine(who, origin, `. ${words.saved(from)}`));
  noteEnvKey(ctx);
  return 0;
}

/**
 * A live check of the saved credential, refreshing it first when it is due.
 * `unsaved` is true when the server rotated the pair and the file could not
 * take it: the file then holds a spent refresh token, and the new pair dies
 * with this process, so the caller must not say "connected".
 */
async function liveWho(ctx, file, cred) {
  let current = cred;
  /** A rotated pair that the file refused, as `refreshUnderLock` hands it back. */
  let unsaved = null;
  const recover = async (staleToken) => {
    const out = await renewCredential(file, {
      staleToken,
      refresh: (c) => requestRefresh(c, ctx.fetch),
      retryMs: ctx.refusedRetryMs,
      unsaved,
    });
    if (out.kind !== "ok") return out.kind;
    unsaved = out.saved === false ? { cred: out.cred, replaces: out.replaces } : null;
    return out.cred;
  };
  if (needsRefresh(current)) {
    const next = await recover(bearerOf(current));
    if (typeof next === "object") current = next;
    else if (next !== "transient") return { status: 401, who: null };
  }
  let answer = await whoAmI(ctx, cred.origin, bearerOf(current));
  if (answer.status === 401) {
    const next = await recover(bearerOf(current));
    if (typeof next !== "object") return answer;
    current = next;
    answer = await whoAmI(ctx, cred.origin, bearerOf(current));
  }
  return { ...answer, cred: current, unsaved: unsaved !== null };
}

async function status(ctx, origin, file) {
  const cred = readCredentials(file);
  if (!cred) {
    ctx.print(`${LINE_PREFIX} not connected: run ${ctx.again}`);
    noteEnvKey(ctx);
    return 1;
  }
  if (cred.origin !== origin) {
    ctx.print(`${LINE_PREFIX} not connected on ${origin}: the saved sign-in is for ${cred.origin}. Run ${ctx.again}`);
    return 1;
  }
  const how = cred.kind === "oauth" ? " (browser sign-in)" : " (saved API key)";
  const live = await liveWho(ctx, file, cred);
  if (live.unsaved) {
    // Never "connected": the setup page skips the sign-in on that word, and
    // the file holds a refresh token that the server already spent.
    ctx.print(
      `${LINE_PREFIX} sign-in not saved on ${origin}: the server renewed it, but the credentials file could not be written. Make the file and its folder writable, then run ${ctx.again}`,
    );
    return 1;
  }
  if (live.status === 200) {
    ctx.print(connectedLine(live.who, origin, how));
    noteEnvKey(ctx);
    return 0;
  }
  if (live.status === 401) {
    ctx.print(`${LINE_PREFIX} the saved sign-in on ${origin} no longer works: run ${ctx.again}`);
    return 1;
  }
  ctx.print(`${LINE_PREFIX} saved sign-in on ${origin}${how}, but ${origin} did not answer (${live.status || "no answer"})`);
  return 1;
}

/**
 * `--sign-out`. Under the lock, so a watcher cannot rotate the pair between
 * the read and the revoke: read the file again, revoke, delete. The file is
 * deleted ONLY when the server confirmed the revoke. Without the file the
 * refresh token that a revoke needs is gone, so a sign-out that deleted it
 * after a failed revoke would leave the 90-day connection live and tell the
 * person the opposite.
 */
async function signOut(ctx, origin, file) {
  let out;
  try {
    out = await withLock(file, async () => {
      const cred = readCredentials(file);
      if (!cred) {
        const removed = deleteCredentials(file);
        removeLeftoverTemps(file);
        return { kind: "none", removed };
      }
      if (cred.kind === "oauth") {
        const revoked = await revoke(ctx, cred);
        if (!revoked.ok) return { kind: "not-revoked", cred, status: revoked.status };
      }
      deleteCredentials(file);
      removeLeftoverTemps(file);
      return { kind: "done", cred };
    });
  } catch {
    return failed(ctx, `another PasserJack process held the sign-in file for too long. Run ${ctx.signOutCommand} again`);
  }
  if (out.kind === "none") {
    ctx.print(`${LINE_PREFIX} not connected: nothing to sign out${out.removed ? " (an unreadable file was removed)" : ""}`);
    return 0;
  }
  if (out.kind === "not-revoked") {
    ctx.print(
      `${LINE_PREFIX} sign-out not finished: ${out.cred.origin} did not confirm it (${out.status || "no answer"}). The connection is still live. Run ${ctx.signOutCommand} again, or disconnect it in Settings > Agents > Connected apps`,
    );
    return 1;
  }
  ctx.print(
    out.cred.kind === "oauth"
      ? `${LINE_PREFIX} signed out on ${out.cred.origin}`
      : `${LINE_PREFIX} signed out on ${out.cred.origin}. The API key still works until you revoke it in Settings > Agents`,
  );
  return 0;
}

/**
 * The arguments to a mode, or null for anything else. A KEY typed as an
 * argument is its own answer: it is now in the conversation, so it is never
 * used, and the person is told to revoke it.
 */
export function parseArgs(argv) {
  const args = argv.flatMap((a) => String(a).split(/\s+/)).filter(Boolean);
  if (args.some((a) => keyIn(a).key || keyIn(a).several)) return { mode: "key-in-argument" };
  if (args.length === 0) return { mode: "sign-in" };
  const [first, ...rest] = args;
  if (rest.length === 0 && ["--paste", "--status", "--sign-out"].includes(first)) return { mode: first };
  // A path may hold spaces: the shell split it, so join it again.
  if (first === "--paste") return { mode: "--paste", from: rest.join(" ") };
  if (first === "--relay" && rest.length === 1) return { mode: "--relay", address: rest[0] };
  return null;
}

/**
 * The command. Answers the exit status: 0 done, 1 failed, 2 a bad argument.
 *
 * `deps.credentialsFile` is for tests in the same process, so that a test
 * never reads or writes the person's real file. The program never sets it:
 * it is not an argument and not an environment variable, so neither a prompt
 * nor a repository's settings can reach it. Without it the file is
 * `credentialsPath()`, which only the home folder decides.
 *
 * @param {string[]} argv
 * @param {{ env?: Record<string, string | undefined>, platform?: string, hostname?: string,
 *   print?: (line: string) => void, openBrowser?: (url: string) => unknown,
 *   readClipboard?: (platform: string) => Promise<string | null>, fetch?: typeof fetch, timeoutMs?: number,
 *   credentialsFile?: string, refusedRetryMs?: number, product?: string, app?: string, again?: string, waiting?: string,
 *   relayTo?: string, signOutCommand?: string, pasteCommand?: string, usage?: string, keyFile?: string, keyStdin?: string,
 *   port?: number, afterOpen?: ((opened: { port: number, remote: boolean }) => unknown) | null }} [deps]
 */
export async function run(argv, deps = {}) {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  // The words of the program that runs this copy (#1203i): the slash command exists in Claude Code only.
  const words = connectWords(connectHarness(import.meta.url, env), fileURLToPath(import.meta.url));
  const ctx = {
    env,
    platform,
    hostname: deps.hostname ?? os.hostname(),
    print: deps.print ?? ((line) => process.stdout.write(`${line}\n`)),
    openBrowser: deps.openBrowser ?? browserOpener(platform, env),
    readClipboard: deps.readClipboard ?? ((p) => readClipboard(p, execTextFor(p, env), env)),
    fetch: deps.fetch ?? fetch,
    timeoutMs: deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
    refusedRetryMs: deps.refusedRetryMs,
    // The passerjack tool's own seams (CLI design D8, 8.3). The defaults are the words of the program that runs this copy.
    product: deps.product ?? connectProduct(import.meta.url, env),
    again: deps.again ?? words.again,
    waiting: deps.waiting ?? deps.again ?? words.waiting,
    app: deps.app ?? words.app,
    relayTo: deps.relayTo ?? words.relayTo,
    signOutCommand: deps.signOutCommand ?? words.signOutCommand,
    pasteCommand: deps.pasteCommand ?? words.pasteCommand,
    usage: deps.usage ?? words.usage,
    // The text of the tool's --key-stdin, read before this call; null for the clipboard.
    keyStdin: deps.keyStdin ?? null,
    port: deps.port ?? 0,
    afterOpen: deps.afterOpen ?? null,
  };
  const parsed = parseArgs(argv);
  if (!parsed) {
    ctx.print(`${LINE_PREFIX} usage: ${ctx.usage}`);
    return 2;
  }
  if (parsed.mode === "key-in-argument") {
    ctx.print(
      `${LINE_PREFIX} connect failed: a key was typed after the command, so it is now in this conversation. Revoke that key in Settings > Agents, make a new one, and save it with ${ctx.pasteCommand}`,
    );
    return 2;
  }
  // The relay talks to this computer only, so it needs no origin.
  if (parsed.mode === "--relay") return relay(ctx, parsed.address);
  let origin;
  try {
    const url = new URL(String(ctx.env.PASSERJACK_ORIGIN ?? "").trim() || "https://passerjack.com");
    if (!originAllowed(url)) {
      ctx.print(`${LINE_PREFIX} connect failed: PASSERJACK_ORIGIN may only be https://passerjack.com or a localhost address`);
      return 1;
    }
    origin = url.origin;
  } catch {
    ctx.print(`${LINE_PREFIX} connect failed: PASSERJACK_ORIGIN is not an address`);
    return 1;
  }
  const file = deps.credentialsFile ?? credentialsPath();
  if (parsed.mode === "--status") return status(ctx, origin, file);
  if (parsed.mode === "--sign-out") return signOut(ctx, origin, file);
  if (parsed.mode === "--paste") return paste(ctx, origin, file, deps.keyFile ?? parsed.from);
  return signIn(ctx, origin, file);
}

/**
 * Run as a program, not when a test imports it. Both sides are REAL paths: a
 * plugin root reached through a symlink (a dotfiles-managed `~/.claude`, or
 * macOS's `/tmp`) gives `argv[1]` the link and `import.meta.url` the target,
 * and a plain compare then skips the command and exits 0 with no line.
 */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  run(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      // Only a bug reaches here. Its class and nothing more: a message is free text.
      process.stdout.write(`${LINE_PREFIX} connect failed: unexpected ${err instanceof Error ? err.name : "error"}\n`);
      process.exitCode = 1;
    },
  );
}
