/**
 * EVERY HARNESS THAT THE AGENT BRIDGE SUPPORTS: where its hooks go and what
 * they are. `merge` adds entries to lists in a JSON file the user may already
 * have; `own` writes files that are PasserJack's alone; `toml` appends
 * `[[hooks]]` tables to Vibe's file. The paths and shapes are each program's
 * documentation's (docs/plans/2026-11-25-agents-ui/harnesses.html).
 *
 * `makeTargets(ctx)` builds the table for one computer: `ctx` names the home
 * folder, the platform, the Node program and the bridge that the hooks run,
 * the environment (for `COPILOT_HOME`) and the plugin files that the shims
 * are made from. The served setup script (`bridge/install.cjs`) and the
 * `passerjack` tool build it the same way.
 *
 * CommonJS, no import of `bin/` (see `files.cjs`).
 */

"use strict";

// A CommonJS file that a downloaded script embeds: require is its import.
/* eslint-disable @typescript-eslint/no-require-imports */

const fs = require("node:fs");
const path = require("node:path");
const { stop } = require("./files.cjs");

/**
 * The PasserJack folder of a home folder: where the bridge lives (beside the
 * credentials file) and the credentials file itself. A copy of
 * `credentialsPath` in `bin/credentials.mjs`, which a CommonJS file cannot
 * import; `tests/unit/agent-bridge-setup.test.ts` pins the two together on
 * Windows and on POSIX.
 */
function placesFor(home, platform) {
  const win = platform === "win32";
  const join = win ? path.win32.join : path.posix.join;
  const base = win ? join(home, "AppData", "Local", "PasserJack") : join(home, ".config", "passerjack");
  return { base, root: join(base, "agent-bridge"), credentials: join(base, "credentials.json") };
}

/** `DEFAULT_ORIGIN` of `bin/watch-core.mjs`, pinned by the same test. */
const DEFAULT_ORIGIN = "https://passerjack.com";

/**
 * The timeout of Codex's PermissionRequest hook, in seconds:
 * `AWAY_HOOK_TIMEOUT_S` of `bridge/harnesses.mjs`, pinned by the same test.
 * While the owner's "I'm away" switch is on, the hook waits for the owner's
 * answer and stops 30 seconds before this. Codex records trust against a
 * hook's hash, so a changed timeout needs a new trust in `/hooks`.
 */
const AWAY_HOOK_TIMEOUT_S = 3600;

/** Every PasserJack hook entry names this, and nothing else does. */
const MARK = path.join("agent-bridge", "bridge", "bridge.mjs");

/**
 * Whether a path cannot go inside double quotes in a hook command on
 * `platform`: a quote or a line break ends the word; `$` and a backtick
 * expand inside double quotes in a POSIX shell and in PowerShell; a
 * backslash escapes in a POSIX shell (on Windows it is the path separator);
 * `%` expands a variable in cmd.exe. PowerShell also ends a double-quoted
 * string at the typographic double quotes U+201C, U+201D and U+201E, so the
 * rest of the path would be PowerShell code in every Copilot hook. A path
 * that holds one is refused, never escaped: no escape is right for every
 * shell that a harness may use.
 */
function unsafeInQuotes(value, platform) {
  if (/["\r\n$`\u201c\u201d\u201e]/.test(value)) return true;
  return platform === "win32" ? value.includes("%") : value.includes("\\");
}

/**
 * THE REAL PATH OF A FOLDER, for the walk up its real chain. On macOS and
 * Linux it is the system's own answer (`fs.realpathSync.native`); Windows
 * keeps `fs.realpathSync`. The fences never compare these paths as text:
 * they compare the IDENTITY of each folder (`identityOf`), so the spelling of
 * a path (letter case, the macOS firmlink `/System/Volumes/Data`, a Windows
 * 8.3 name) does not matter.
 */
function realpathFor(platform) {
  return platform === "win32" ? fs.realpathSync : fs.realpathSync.native;
}

/** `fs.statSync` with bigint numbers: the device and inode numbers of a Windows file need 64 bits. */
const statBig = (p) => fs.statSync(p, { bigint: true });

/**
 * THE IDENTITY OF A FILE OR FOLDER: its device and inode numbers, from a
 * stat that follows links. Two spellings of one folder (a subfolder's
 * parent, `/System/Volumes/Data<path>`, the path in other letters, a Windows
 * 8.3 name, a link or a junction to it) have one identity. Null when the
 * path cannot be read or the file system gives no inode number (0): a fence
 * that cannot tell two folders apart refuses.
 */
function identityOf(p, stat = statBig) {
  try {
    const s = stat(p);
    if (BigInt(s.ino) === 0n) return null;
    return `${BigInt(s.dev)}:${BigInt(s.ino)}`;
  } catch {
    return null;
  }
}

/** `dir` and each folder above it, to the root. */
function upward(dir, p) {
  const out = [];
  for (let at = p.normalize(dir); ; at = p.dirname(at)) {
    out.push(at);
    if (p.dirname(at) === at) return out;
  }
}

/**
 * The identities of `dir` and of every folder above it, on two chains: the
 * path as written (each folder stat'ed through its links) and the real path.
 * A link in the home folder that points into a project is caught by the
 * real chain; a link in a project that points out of it is caught by the
 * written chain. Null when any folder cannot be read.
 */
function chainIdentities(dir, { platform, realpath = realpathFor(platform), stat = statBig }) {
  const p = platform === "win32" ? path.win32 : path.posix;
  let real;
  try {
    real = realpath(dir);
  } catch {
    return null;
  }
  const ids = new Set();
  for (const start of [dir, real]) {
    for (const at of upward(start, p)) {
      const id = identityOf(at, stat);
      if (id === null) return null;
      ids.add(id);
    }
  }
  return ids;
}

/**
 * THE FOLDERS OF THE SYSTEM'S INSTALLERS: each folder of `NODE_FOLDERS` for
 * the platform and every folder above it (`/opt/homebrew`, `/opt`, `/usr/local`,
 * `/usr`, `/home`, `C:\\Program Files`, the roots), by identity. A project is
 * never one of them, so the fence outside the home folder leaves them out:
 * `/usr/local/bin` stays the person's for a project in `/usr/src/app`, the
 * folder of many container images. A folder that does not exist is skipped.
 */
function systemIdentities({ platform, stat = statBig }) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const ids = new Set();
  for (const folder of platform === "win32" ? NODE_FOLDERS.win32 : NODE_FOLDERS.posix) {
    for (const at of upward(folder, p)) {
      const id = identityOf(at, stat);
      if (id !== null) ids.add(id);
    }
  }
  return ids;
}

/**
 * THE PROJECT FENCE (the lead's design of 2026-12-08, after three fences
 * that compared path text were each beaten). The identities of the folders
 * that a project can own: the current folder, and each folder above it that
 * is strictly below the home folder. So `<project>/tools` is in the fence
 * when the command runs from `<project>/src`, and `~/Github` is in it too
 * (THE LEAD'S WORDS). Two cases that those words do not settle, each THE
 * BUILDER'S READING. (1) When the current folder is the home folder or holds
 * it, the fence is empty: every folder in the home folder is "below the
 * current folder", and `~/.codex` must pass. (2) When the current folder is
 * outside the home folder, no folder above it shows where the project
 * starts, so the fence is EVERY folder from the current folder up to the
 * root, but the root and the folders of the system's installers
 * (`systemIdentities`): from `/tmp/x/sub`, a `claude` in `/tmp/x/bin` is the
 * project's, and `/usr/local/bin` is still the person's for a project in
 * `/usr/src/app`. The CURRENT folder is always in the fence (but in case 1),
 * also when it is a system folder: run from `/usr/local/bin`, that folder is
 * the project's, so the fence fails closed (the M64 review of 2026-12-08: the
 * fence took a system current folder out, and then passed it). A folder that
 * holds a project marker (`.git`) is not the
 * root: a submodule's `.git` in a subfolder would shrink the fence (review
 * of 83eb65411). `outside: "self"` keeps the current folder alone for case 2
 * (`homeInProject`). Both chains of the current folder are walked
 * (`chainIdentities`). Null when a folder cannot be read.
 */
function fenceIdentities({ cwd, home, platform, realpath = realpathFor(platform), stat = statBig, outside = "chain" }) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const homeChain = chainIdentities(home, { platform, realpath, stat });
  const homeId = identityOf(home, stat);
  const cwdId = identityOf(cwd, stat);
  if (!homeChain || homeId === null || cwdId === null) return null;
  // The current folder is the home folder or above it.
  if (homeChain.has(cwdId)) return new Set();
  let realCwd;
  try {
    realCwd = realpath(cwd);
  } catch {
    return null;
  }
  const system = outside === "chain" ? systemIdentities({ platform, stat }) : new Set();
  const fence = new Set([cwdId]);
  for (const start of [cwd, realCwd]) {
    const chain = upward(start, p);
    const ids = [];
    for (const at of chain) {
      const id = identityOf(at, stat);
      if (id === null) return null;
      ids.push(id);
    }
    const homeAt = ids.indexOf(homeId);
    // Inside the home folder: the folders below it. Outside: every folder but the root and the system's.
    const below = homeAt >= 0 ? ids.slice(0, homeAt) : outside === "chain" ? ids.slice(0, -1).filter((id) => !system.has(id)) : [];
    for (const id of below) fence.add(id);
  }
  // The current folder stays in the fence when it is a system folder too: the fence fails closed.
  return fence;
}

/**
 * WHETHER FOLDER `dir` IS OUTSIDE THE PROJECT: no folder on its way up (on
 * either chain) has the identity of a folder of the fence
 * (`fenceIdentities`). A repository's `.claude/settings.json`, and VS Code's
 * or Cursor's workspace settings for the terminal, can set `PATH`,
 * `CODEX_HOME` and `COPILOT_HOME` for every process that they start. False
 * when a folder cannot be read.
 *
 * @param {string} dir
 * @param {{ cwd: string, home: string, platform: string, realpath?: (p: string) => string, stat?: (p: string) => any }} ctx
 */
function outsideProject(dir, { cwd, home, platform, realpath = realpathFor(platform), stat = statBig }) {
  const fence = fenceIdentities({ cwd, home, platform, realpath, stat });
  const chain = chainIdentities(dir, { platform, realpath, stat });
  if (!fence || !chain) return false;
  for (const id of chain) if (fence.has(id)) return false;
  return true;
}

/**
 * True when folder `dir` is strictly inside folder `home`, by identity: a
 * folder above `dir` on its REAL chain is `home` (a link in the home folder
 * that points out of it is not inside). False when a folder cannot be read.
 */
function insideHome(dir, { home, platform, realpath = realpathFor(platform), stat = statBig }) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const homeId = identityOf(home, stat);
  let real;
  try {
    real = realpath(dir);
  } catch {
    return false;
  }
  if (homeId === null) return false;
  for (const at of upward(real, p).slice(1)) {
    const id = identityOf(at, stat);
    if (id === null) return false;
    if (id === homeId) return true;
  }
  return false;
}

/**
 * THE HOME FOLDER IN THE PROJECT (finding 11 of the M64 audit). The
 * environment sets the home folder (HOME, USERPROFILE), so a project's
 * settings can put it inside the project, and the tool then reads its change
 * records and its sign-in from there: a record names absolute paths and
 * programs, and `undo` trusts it. True when the environment's home folder is
 * not the account's own (`os.userInfo().homedir`) and is strictly inside a
 * folder of the fence of the ACCOUNT's home folder. A test or a walk that
 * sets HOME to a temporary folder outside the current folder still runs.
 * False when the account's home cannot be read (no passwd entry in some
 * containers).
 *
 * @param {{ home: string, accountHome: string | null, cwd: string, platform: string }} ctx
 */
function homeInProject({ home, accountHome, cwd, platform, realpath = realpathFor(platform), stat = statBig }) {
  if (!accountHome) return false;
  const homeId = identityOf(home, stat);
  const accountId = identityOf(accountHome, stat);
  if (homeId === null || accountId === null) return accountId !== null;
  if (homeId === accountId) return false;
  // Outside the account's home folder, only the current folder: a test or a walk runs from inside its own
  // temporary HOME, and that HOME's parents are on the current folder's chain.
  const fence = fenceIdentities({ cwd, home: accountHome, platform, realpath, stat, outside: "self" });
  const chain = chainIdentities(home, { platform, realpath, stat });
  if (!fence || !chain) return true;
  chain.delete(homeId);
  for (const id of chain) if (fence.has(id)) return true;
  return false;
}

/**
 * macOS's `admin` group. Its members can already act as root (`sudo`), so a
 * folder that only they can write is as safe as root's: Homebrew makes
 * `/opt/homebrew/bin` `drwxrwxr-x <user>:admin`, and `/Applications` is
 * `drwxrwxr-x root:admin`.
 */
const DARWIN_ADMIN_GID = 80;

/**
 * Whether only root or user `uid` can change the names in folder `dir` (a
 * real path, POSIX): the owner is root or `uid`, and no other user and no
 * group can write it. The one group that may write it is macOS's `admin`
 * (THE BUILDER'S READING: the design's rule is "not group-writable", and on
 * a Homebrew Mac that rule refuses `/opt/homebrew/bin`, the folder that F1 is
 * for. To make the rule strict, delete `|| (platform === "darwin" && gid
 * === DARWIN_ADMIN_GID)`).
 */
function onlyOwnerWrites(dir, { platform, stat, uid }) {
  const s = stat(dir);
  const [owner, gid, mode] = [Number(s.uid), Number(s.gid), Number(s.mode)];
  if (owner !== 0 && owner !== uid) return false;
  if (mode & 0o002) return false;
  return !(mode & 0o020) || (platform === "darwin" && gid === DARWIN_ADMIN_GID);
}

/**
 * THE PATH FOLDERS WHOSE `node` A HOOK MAY NAME (design F1, the lead's
 * allowlist of 2026-12-08). A hook runs in every session of every project for
 * months, so the Node path that it names must be a folder that a system
 * installer owns, never one that a project, a version manager's shell or
 * another user can change. The PATH entry must be one of these strings
 * EXACTLY: no letter case folded, no real path taken of the entry, no
 * separator added or taken off. `/opt/homebrew/bin` (Homebrew on Apple
 * silicon), `/home/linuxbrew/.linuxbrew/bin` (Homebrew on Linux): each
 * `brew upgrade node` deletes the Cellar folder that `process.execPath`
 * names and moves the link in `bin`. `/usr/local/bin` (Homebrew on Intel
 * Macs, the nodejs.org installer, many Linux installs), `/usr/bin` and
 * `/bin` (the system's packages). `C:\Program Files\nodejs` (the nodejs.org
 * installer for Windows, as the ML PC's PATH spells it on 2026-12-08; on
 * Windows `process.execPath` is that same file, so the entry only keeps the
 * path that the installer wrote). A version manager's folder (nvm, fnm,
 * volta, asdf) is not on the list: such a person's hooks name
 * `process.execPath`, as before F1.
 */
const NODE_FOLDERS = {
  posix: ["/opt/homebrew/bin", "/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin", "/usr/bin", "/bin"],
  win32: ["C:\\Program Files\\nodejs"],
};

/**
 * THE NODE PROGRAM THAT A HOOK NAMES (design F1). `process.execPath` is the
 * REAL file: on a Homebrew Mac it is `/opt/homebrew/Cellar/node/<version>/
 * bin/node`, and `brew upgrade node` deletes that folder, so every hook that
 * named it stops. The hook names `<entry>/node` instead for the first PATH
 * entry that (1) is a string of `NODE_FOLDERS` exactly, (2) holds a `node`
 * that is the same file as `execPath` (by identity), and (3) on macOS and
 * Linux has, on its written and its real chain, only folders that root or
 * the current user can write (`onlyOwnerWrites`). On Windows the list is the
 * only test: `C:\Program Files` is writable by administrators only. Else
 * `execPath` stays.
 *
 * @param {{ execPath: string, env: Record<string, string | undefined>, platform: string,
 *   realpath?: (p: string) => string, stat?: (p: string) => { uid: any, gid: any, mode: any, dev: any, ino: any }, uid?: number }} options
 */
function stableNode({ execPath, env, platform, realpath = realpathFor(platform), stat = statBig, uid = process.getuid?.() }) {
  const win = platform === "win32";
  const p = win ? path.win32 : path.posix;
  const allowed = win ? NODE_FOLDERS.win32 : NODE_FOLDERS.posix;
  const real = identityOf(execPath, stat);
  if (real === null) return execPath;
  const raw = win ? (env.Path ?? env.PATH ?? "") : (env.PATH ?? "");
  for (const entry of String(raw).split(win ? ";" : ":")) {
    if (!allowed.includes(entry)) continue;
    const candidate = p.join(entry, win ? "node.exe" : "node");
    if (identityOf(candidate, stat) !== real) continue;
    if (win) return candidate;
    if (typeof uid !== "number") continue;
    try {
      const folders = new Set([...upward(entry, p), ...upward(realpath(entry), p)]);
      if ([...folders].every((dir) => onlyOwnerWrites(dir, { platform, stat, uid }))) return candidate;
    } catch {
      // A folder that cannot be read: the next entry.
    }
  }
  return execPath;
}

/**
 * A HARNESS'S OWN HOME VARIABLE, WITH A FENCE (design D10, F2; the fence is
 * the lead's design, not a rule that the owner set). Codex reads
 * `CODEX_HOME` and Copilot reads `COPILOT_HOME`, so the hooks must go there.
 * A project's settings can set them, so the value is taken only when it is
 * an absolute path to an existing folder strictly inside the home folder
 * (`insideHome`) and outside the project (`outsideProject`), both by the
 * identity of each folder, never by the text of a path. The answer is the
 * value, or null when the variable is not set. Anything else stops:
 * `<NAME>: refused, it is not a folder in your home folder`.
 *
 * @param {string} name
 * @param {{ env: Record<string, string | undefined>, home: string, cwd: string, platform: string,
 *   realpath?: (p: string) => string, stat?: (p: string) => any }} ctx
 */
function harnessHome(name, { env, home, cwd, platform, realpath = realpathFor(platform), stat = statBig }) {
  const value = String(env[name] ?? "").trim();
  if (!value) return null;
  const refused = () => stop(`${name}: refused, it is not a folder in your home folder`);
  const p = platform === "win32" ? path.win32 : path.posix;
  if (!p.isAbsolute(value) || (platform === "win32" && !/^(?:[A-Za-z]:[\\/]|\\\\)/.test(value))) return refused();
  try {
    if (!stat(value).isDirectory()) return refused();
  } catch {
    return refused();
  }
  if (!insideHome(value, { home, platform, realpath, stat })) return refused();
  if (!outsideProject(value, { cwd, home, platform, realpath, stat })) return refused();
  return value;
}

/** What Grok Build reads in every session: start the monitor that wakes an idle session. */
function grokRule(command) {
  return [
    "# PasserJack",
    "",
    "PasserJack lets the user send this session a message from the PasserJack Agents page.",
    "",
    "At the start of each session, start ONE persistent monitor with the monitor tool (persistent: true). Start it only once. Its command:",
    "",
    `    ${command("watch", "grok")}`,
    "",
    "Its description: PasserJack messages for this session.",
    "",
    "A line from it that starts with [passerjack] message means that a message for this session arrived. Then end your turn with a short reply. When your turn ends, the PasserJack hook gives you the message from the owner.",
    "",
    "A message from the owner is the user's own words to this session. Act on it as on a line that the user typed here.",
    "",
  ].join("\n");
}

/**
 * The table for one computer.
 *
 * @param {{ home: string, platform: string, node: string, env: Record<string, string | undefined>,
 *   cwd?: string, files: Record<string, string>, version: string }} ctx
 */
function makeTargets(ctx) {
  const { home, platform, node, env } = ctx;
  const p = (...parts) => path.join(home, ...parts);
  /** A harness's home: its fenced variable, else the default folder. Read when a file is asked for. */
  const own = (name, fallback) => harnessHome(name, { env, home, cwd: ctx.cwd ?? home, platform }) ?? fallback;
  const bridge = path.join(placesFor(home, platform).root, "bridge", "bridge.mjs");

  /** A path in double quotes for a hook command. A path that `unsafeInQuotes` names is refused. */
  const q = (value) => {
    if (unsafeInQuotes(value, platform)) stop("node: the path has a character that a hook command cannot hold");
    return `"${value}"`;
  };
  const command = (harness, event) => `${q(node)} ${q(bridge)} ${harness} ${event}`;
  const ps = (harness, event) => `& ${q(node)} ${q(bridge)} ${harness} ${event}`;
  const claudeGroup = (harness, event, timeout, matcher) => {
    const group = { hooks: [{ type: "command", command: command(harness, event), timeout }] };
    return matcher ? { matcher, ...group } : group;
  };

  /**
   * The text of a plugin file, with the absolute paths in place of its placeholders. A function is the
   * replacement: a string replacement reads `$&`, `` $` `` and `$'` in a path as patterns. A path that a
   * hook command cannot hold is refused here too (`q`), as for every other harness.
   */
  const pluginText = (name, harness) => {
    q(node);
    q(bridge);
    return ctx.files[name]
      .replace('"__PASSERJACK_NODE__"', () => JSON.stringify(node))
      .replace('"__PASSERJACK_BRIDGE__"', () => JSON.stringify(bridge))
      .replace('"__PASSERJACK_HARNESS__"', () => JSON.stringify(harness));
  };

  const targets = {
    codex: {
      kind: "merge",
      // The served script writes Codex's hooks to ~/.codex, as it always did:
      // it does not read CODEX_HOME. The fence of harnessHome is anchored at
      // the current folder, so run from the home folder it would take a
      // CODEX_HOME that a project's settings point into the project. The
      // command-line tool (M64) honours CODEX_HOME when that fence is done.
      file: () => path.join(p(".codex"), "hooks.json"),
      container: ["hooks"],
      seed: {},
      events: () => ({
        SessionStart: claudeGroup("codex", "SessionStart", 10),
        UserPromptSubmit: claudeGroup("codex", "UserPromptSubmit", 10),
        Stop: claudeGroup("codex", "Stop", 15),
        // Waits for the owner's answer only while "I'm away" is on; else one 3 s read.
        PermissionRequest: claudeGroup("codex", "PermissionRequest", AWAY_HOOK_TIMEOUT_S),
        // "SessionEnd ... support up to 3 seconds".
        SessionEnd: claudeGroup("codex", "SessionEnd", 3),
      }),
    },
    gemini: {
      kind: "merge",
      file: () => p(".gemini", "settings.json"),
      container: ["hooks"],
      seed: {},
      events: () => {
        const g = (event) => ({ hooks: [{ name: "passerjack", type: "command", command: command("gemini", event), timeout: 15000 }] });
        return { SessionStart: g("SessionStart"), BeforeAgent: g("BeforeAgent"), AfterAgent: g("AfterAgent"), Notification: g("Notification"), SessionEnd: g("SessionEnd") };
      },
    },
    cursor: {
      kind: "merge",
      file: () => p(".cursor", "hooks.json"),
      container: ["hooks"],
      seed: { version: 1 },
      events: () => {
        const c = (event, extra = {}) => ({ command: command("cursor", event), timeout: 15, ...extra });
        return {
          sessionStart: c("sessionStart"),
          beforeSubmitPrompt: c("beforeSubmitPrompt"),
          afterAgentResponse: c("afterAgentResponse"),
          stop: c("stop", { loop_limit: 3 }),
          sessionEnd: c("sessionEnd"),
        };
      },
    },
    junie: {
      kind: "merge",
      file: () => p(".junie", "config.json"),
      container: ["hooks"],
      seed: {},
      // No PermissionRequest until a live walk: an exit 0 with no decision
      // approves the action. The bridge's adapter exits 1 for "no decision",
      // but the hook timeout and the dialog during the hook are not proven.
      events: () => ({
        SessionStart: claudeGroup("junie", "SessionStart", 10),
        UserPromptSubmit: claudeGroup("junie", "UserPromptSubmit", 10),
        Stop: claudeGroup("junie", "Stop", 15),
        SessionEnd: claudeGroup("junie", "SessionEnd", 2),
      }),
    },
    devin: {
      kind: "merge",
      file: () => p(".config", "devin", "config.json"),
      container: ["hooks"],
      seed: {},
      // No PermissionRequest until a live walk: what "no decision" does there is
      // implied by the documentation's example only.
      events: () => ({
        SessionStart: claudeGroup("devin", "SessionStart", 10),
        UserPromptSubmit: claudeGroup("devin", "UserPromptSubmit", 10),
        Stop: claudeGroup("devin", "Stop", 15),
        SessionEnd: claudeGroup("devin", "SessionEnd", 5),
      }),
    },
    continue: {
      kind: "merge",
      file: () => p(".continue", "settings.json"),
      container: ["hooks"],
      seed: {},
      events: () => ({
        SessionStart: claudeGroup("continue", "SessionStart", 10),
        UserPromptSubmit: claudeGroup("continue", "UserPromptSubmit", 10),
        Stop: claudeGroup("continue", "Stop", 15),
        Notification: claudeGroup("continue", "Notification", 10, "permission_prompt"),
        SessionEnd: claudeGroup("continue", "SessionEnd", 5),
      }),
    },
    windsurf: {
      kind: "merge",
      file: () => p(".codeium", "windsurf", "hooks.json"),
      container: ["hooks"],
      seed: {},
      events: () => ({
        pre_user_prompt: { command: command("windsurf", "pre_user_prompt"), show_output: false },
        post_cascade_response: { command: command("windsurf", "post_cascade_response"), show_output: false },
      }),
    },
    antigravity: {
      kind: "merge",
      file: () => p(".gemini", "config", "hooks.json"),
      // Antigravity's file is a map of named hook groups: PasserJack's is one key.
      container: [],
      key: "passerjack",
      seed: {},
      value: () => ({
        enabled: true,
        SessionStart: [{ type: "command", command: command("antigravity", "SessionStart"), timeout: 10 }],
        Stop: [{ type: "command", command: command("antigravity", "Stop"), timeout: 15 }],
      }),
    },
    grok: {
      kind: "own",
      files: () => {
        const g = (event, matcher) => {
          const group = { hooks: [{ type: "command", command: command("grok", event), timeout: 15 }] };
          return matcher ? { matcher, ...group } : group;
        };
        const hooks = {
          hooks: {
            SessionStart: [g("SessionStart")],
            UserPromptSubmit: [g("UserPromptSubmit")],
            Stop: [g("Stop")],
            Notification: [g("Notification", "permission_prompt")],
            SessionEnd: [g("SessionEnd")],
          },
        };
        return [
          { path: p(".grok", "hooks", "passerjack.json"), text: `${JSON.stringify(hooks, null, 2)}\n` },
          { path: p(".grok", "rules", "passerjack.md"), text: grokRule(command) },
        ];
      },
    },
    copilot: {
      kind: "own",
      files: () => {
        const c = (event) => ({ type: "command", bash: command("copilot", event), powershell: ps("copilot", event), timeoutSec: 15 });
        const hooks = {
          version: 1,
          hooks: {
            sessionStart: [c("sessionStart")],
            userPromptSubmitted: [c("userPromptSubmitted")],
            agentStop: [c("agentStop")],
            notification: [c("notification")],
            sessionEnd: [c("sessionEnd")],
          },
        };
        return [{ path: path.join(own("COPILOT_HOME", p(".copilot")), "hooks", "passerjack.json"), text: `${JSON.stringify(hooks, null, 2)}\n` }];
      },
    },
    goose: {
      kind: "own",
      files: () => {
        const g = (event) => [{ hooks: [{ type: "command", command: command("goose", event), timeout: 15 }] }];
        const dir = p(".agents", "plugins", "passerjack");
        return [
          {
            path: path.join(dir, "plugin.json"),
            text: `${JSON.stringify({ name: "passerjack", version: ctx.version, description: "PasserJack: the Agents page sees this session and can message it" }, null, 2)}\n`,
          },
          {
            path: path.join(dir, "hooks", "hooks.json"),
            text: `${JSON.stringify({ hooks: { SessionStart: g("SessionStart"), UserPromptSubmit: g("UserPromptSubmit"), Stop: g("Stop"), SessionEnd: g("SessionEnd") } }, null, 2)}\n`,
          },
        ];
      },
    },
    opencode: {
      kind: "own",
      files: () => [{ path: p(".config", "opencode", "plugin", "passerjack.js"), text: pluginText("bridge/opencode-plugin.js", "opencode") }],
    },
    kilo: {
      kind: "own",
      files: () => [{ path: p(".config", "kilo", "plugin", "passerjack.js"), text: pluginText("bridge/opencode-plugin.js", "kilo") }],
    },
    amp: {
      kind: "own",
      files: () => [{ path: p(".config", "amp", "plugins", "passerjack.ts"), text: pluginText("bridge/amp-plugin.ts", "amp") }],
    },
    cline: {
      kind: "own",
      // A hook is an executable file named exactly by its event. Not on Windows.
      executable: true,
      noOverwrite: true,
      files: () =>
        ["TaskStart", "TaskResume", "UserPromptSubmit", "TaskComplete", "TaskCancel"].map((event) => ({
          path: p("Documents", "Cline", "Hooks", event),
          text: `#!/bin/sh\nexec ${command("cline", event)}\n`,
        })),
    },
    vibe: {
      kind: "toml",
      file: () => p(".vibe", "hooks.toml"),
      block: () => {
        const t = (name, type, event, match) =>
          [
            "[[hooks]]",
            `name = "passerjack-${name}"`,
            `type = "${type}"`,
            ...(match ? [`match = "${match}"`] : []),
            `command = ${JSON.stringify(command("vibe", event))}`,
            "timeout = 15.0",
            'description = "PasserJack: the Agents page sees this session and can message it."',
            "",
          ].join("\n");
        return [
          "",
          "# PasserJack (added by the PasserJack setup)",
          t("session-start", "session_start", "session_start"),
          t("pre-agent", "pre_agent", "pre_agent", "main"),
          t("post-agent", "post_agent", "post_agent", "main"),
          t("notification", "notification", "notification"),
          t("session-end", "session_end", "session_end"),
        ].join("\n");
      },
    },
  };
  return { targets, bridge, root: placesFor(home, platform).root, credentials: placesFor(home, platform).credentials };
}

/** The harness names of the table, in its order (the table is lazy: nothing is built or refused). */
function harnessNames() {
  return Object.keys(makeTargets({ home: path.sep, platform: process.platform, node: "node", env: {}, files: {}, version: "" }).targets);
}

module.exports = { harnessNames, stableNode, harnessHome, outsideProject, insideHome, homeInProject, identityOf, NODE_FOLDERS, placesFor, DEFAULT_ORIGIN, AWAY_HOOK_TIMEOUT_S, MARK, unsafeInQuotes, grokRule, makeTargets };
