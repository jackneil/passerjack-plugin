/**
 * THE NATIVE PASSERJACK PLUGIN OF CODEX, GROK BUILD AND ANTIGRAVITY, for the
 * `passerjack` tool (plugin 0.8.6, tool 1.0.2). From 0.8.6 the public plugin
 * repository ships a manifest for each of the three programs
 * (`.codex-plugin/plugin.json`, `.grok-plugin/plugin.json`,
 * `.antigravity-plugin/plugin.json`), and the program's own plugin install
 * adds the hooks and the MCP entry. NEVER BOTH HOOK SETS: when the plugin is
 * there, `install` adds no hooks and no MCP entry of its own, and `doctor`
 * names the hooks that `install` added beside the plugin as a problem whose
 * fix is `passerjack remove <harness>`.
 *
 * `nativePlugin` answers one of four states:
 *   - `none`: no PasserJack plugin in that program (or one that is turned off,
 *     or that has no files there): install goes on as before.
 *   - `covers`: the plugin is on and has hooks of its own: install adds nothing.
 *   - `old`: a PasserJack plugin is on, but it has no hooks of its own (an
 *     Antigravity copy that `agy plugin install` converted from the Claude Code
 *     plugin, a Codex plugin from before 0.8.6): install goes on, and says to
 *     update the plugin.
 *
 * WHAT EACH READ IS (read on this Mac on 2026-12-21 with Codex 0.179.0, Grok
 * Build and agy, in new temporary homes):
 *   - Codex: the FILES only, no program. `~/.codex/config.toml` holds
 *     `[plugins."passerjack@<marketplace>"]` with `enabled` (no `enabled`
 *     key is on, as Codex reads it; `false` is off), and the cache
 *     `~/.codex/plugins/cache/<marketplace>/passerjack/<version>/` holds the
 *     plugin. Its `.codex-plugin/plugin.json` names the hooks file
 *     (`"hooks": "./codex/hooks.json"`). `codex plugin list` can wait on the
 *     network, so it is not read. The folder is `~/.codex`, never
 *     `CODEX_HOME`, as for the hooks file (#1007i).
 *   - Grok Build: `grok inspect --json` (about 0.15 s, no network), whose
 *     `plugins[]` lists the plugins that Grok loads, also the Claude Code
 *     plugin that Claude Code installed. A plugin folder that holds
 *     `.grok-plugin/plugin.json` has hooks of its own for Grok; a Claude Code
 *     plugin without it runs hooks that stay silent in Grok. With no answer,
 *     the read falls back to the folders of `~/.grok/installed-plugins/`.
 *     `~/.grok/config.toml` is not read: an uninstall leaves its `enabled`.
 *   - Antigravity: `agy plugin list --json` (about 0.27 s), whose entries
 *     carry `name`, `enabled` and `source` (`antigravity` for a native
 *     plugin, `claude-code` for a converted one). With no answer, the
 *     folder `~/.gemini/config/plugins/passerjack/` and the `enabled` of
 *     `~/.gemini/config/config.json`. `agy mcp list` lists only the servers
 *     of `~/.gemini/config/mcp_config.json` (what `agy mcp add` writes), never
 *     a plugin's server.
 *
 * Every read is the program's own answer or a file that the program writes,
 * never a guess from a version number.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The harnesses that have a native PasserJack plugin, and the words of each program. */
export const NATIVE_HARNESSES = { codex: "Codex", grok: "Grok Build", antigravity: "Antigravity" };

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** Version folder names, newest first, compared as numbers (`0.8.10` after `0.8.9`). */
function newestFirst(names) {
  const parts = (v) => v.split(/[.-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  return [...names].sort((a, b) => {
    const x = parts(a);
    const y = parts(b);
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
      if (x[i] === y[i]) continue;
      if (x[i] === undefined) return 1;
      if (y[i] === undefined) return -1;
      if (typeof x[i] === "number" && typeof y[i] === "number") return y[i] - x[i];
      return String(y[i]).localeCompare(String(x[i]));
    }
    return 0;
  });
}

// ---------------------------------------------------------------------------
// A SMALL READ OF TOML: only the table headers, and `key = value` lines of a
// table. Enough for the tables that Codex writes; a file that does not read
// this way gives no table, never a throw.
// ---------------------------------------------------------------------------

/** The header of a `[table]` line (not `[[array]]`), with a comment after it allowed, or null. */
function headerOf(line) {
  const m = /^\s*\[(?!\[)\s*(.+?)\s*\]\s*(?:#.*)?$/.exec(line);
  return m ? m[1] : null;
}

/**
 * The tables of a TOML text: `[{ header, start, end, lines }]`, where `lines`
 * are the lines after the header up to the next header. Lines before the first
 * header are left out.
 */
export function tomlTables(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const tables = [];
  for (const [i, line] of lines.entries()) {
    const header = headerOf(line);
    if (header !== null) tables.push({ header, start: i, lines: [] });
    else if (tables.length && !/^\s*\[\[/.test(line)) tables[tables.length - 1].lines.push(line);
    else if (/^\s*\[\[/.test(line)) tables.push({ header: null, start: i, lines: [] });
  }
  return tables.filter((t) => t.header !== null);
}

/** `key = true|false` in the lines of one table: true, false, or null when the key is not there. */
function boolIn(lines, key) {
  for (const line of lines) {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*(true|false)\\s*(?:#.*)?$`).exec(line);
    if (m) return m[1] === "true";
  }
  return null;
}

/** The quoted key of a header such as `plugins."passerjack@market"`, or null. */
function quotedKey(header, prefix) {
  const m = new RegExp(`^${prefix.replace(/\./g, "\\s*\\.\\s*")}\\s*\\.\\s*(?:"([^"\\\\]*)"|'([^']*)')$`).exec(header);
  return m ? (m[1] ?? m[2]) : null;
}

// ---------------------------------------------------------------------------
// CODEX
// ---------------------------------------------------------------------------

/** The Codex folder (never `CODEX_HOME`, #1007i). */
export const codexFolder = (home) => path.join(home, ".codex");

/**
 * The PasserJack plugin of Codex, from its files: `{ state, id, market,
 * root, hooksRel }` (`root` and `hooksRel` only for `covers`).
 */
export function codexPlugin(home) {
  const dir = codexFolder(home);
  const tables = tomlTables(readText(path.join(dir, "config.toml")));
  // EVERY entry, not the first (the review of 0.8.6): a config with two
  // `passerjack@<market>` entries whose first is off, has no cache or has no
  // hooks file read as `none` or `old`, so `install` wrote the hooks beside a
  // live plugin of the second, and Codex ran both sets.
  const found = [];
  for (const table of tables) {
    const key = quotedKey(table.header, "plugins");
    if (key && /^passerjack@[^@\s]+$/.test(key)) found.push({ id: key, enabled: boolIn(table.lines, "enabled") });
  }
  // The inline form, `[plugins]` with `"passerjack@market" = { enabled = true }`.
  for (const table of tables.filter((t) => t.header === "plugins")) {
    for (const line of table.lines) {
      const m = /^\s*(?:"(passerjack@[^"@\s]+)"|'(passerjack@[^'@\s]+)')\s*=\s*\{(.*)\}\s*(?:#.*)?$/.exec(line);
      if (!m) continue;
      const on = /\benabled\s*=\s*(true|false)\b/.exec(m[3]);
      found.push({ id: m[1] ?? m[2], enabled: on ? on[1] === "true" : null });
    }
  }
  let old = null;
  for (const entry of found) {
    const seen = codexEntry(dir, entry);
    if (seen.state === "covers") return seen;
    if (seen.state === "old" && !old) old = seen;
  }
  return old ?? { state: "none" };
}

/** One `passerjack@<market>` entry of Codex's config, read from its cache. */
function codexEntry(dir, found) {
  if (found.enabled === false) return { state: "none" };
  const market = found.id.slice("passerjack@".length);
  const cache = path.join(dir, "plugins", "cache", market, "passerjack");
  let versions = [];
  try {
    versions = fs.readdirSync(cache, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    versions = [];
  }
  if (!versions.length) return { state: "none" };
  const root = path.join(cache, newestFirst(versions)[0]);
  const manifest = readJson(path.join(root, ".codex-plugin", "plugin.json"));
  const hooks = manifest && typeof manifest.hooks === "string" ? manifest.hooks : null;
  if (!hooks) return { state: "old", id: found.id, market };
  const hooksRel = path.posix.normalize(hooks.replace(/\\/g, "/")).replace(/^\.\//, "");
  if (hooksRel.startsWith("../") || path.isAbsolute(hooksRel) || !isFile(path.join(root, hooksRel))) return { state: "old", id: found.id, market };
  return { state: "covers", id: found.id, market, root, hooksRel };
}

/** `SessionStart` to `session_start`: the event word of Codex's trust keys. */
const snake = (event) => event.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/**
 * The trust keys of the plugin's hooks, as Codex writes them in
 * `[hooks.state."<key>"]`: `<plugin id>:<hooks file>:<event>:<group>:<hook>`
 * (read off Codex 0.179.0: `passerjack@passerjack:codex/hooks.json:session_start:0:0`).
 */
export function codexHookKeys(plugin) {
  const file = readJson(path.join(plugin.root, plugin.hooksRel));
  const events = file && typeof file.hooks === "object" && file.hooks !== null ? file.hooks : {};
  const keys = [];
  for (const [event, groups] of Object.entries(events)) {
    if (!Array.isArray(groups)) continue;
    for (const [g, group] of groups.entries()) {
      const hooks = Array.isArray(group?.hooks) ? group.hooks : [];
      for (const h of hooks.keys()) keys.push(`${plugin.id}:${plugin.hooksRel}:${snake(event)}:${g}:${h}`);
    }
  }
  return keys;
}

/**
 * THE FILE READ OF THE TRUST (the offline rung). Codex keeps the trust of a
 * hook in `[hooks.state."<key>"]` with `trusted_hash` (the hash of the hook's
 * declaration) and `trusted_content_hash` (the hash of the whole plugin
 * bundle, openai/codex #69308i). The file read CAN say that a hook was never
 * trusted (no table for its key, or no `trusted_hash` in it). It CANNOT say
 * that a trust is out of date after an update of the plugin: the bundle hash
 * is Codex's own, and this tool does not compute it. Answers `untrusted`,
 * `recorded` (each hook has a trust, which can be out of date) or `unknown`
 * (the plugin's hooks file names no hook that this read knows).
 */
export function codexTrustFromFile(home, plugin) {
  const keys = codexHookKeys(plugin);
  if (!keys.length) return "unknown";
  const trusted = new Set();
  for (const table of tomlTables(readText(path.join(codexFolder(home), "config.toml")))) {
    const key = quotedKey(table.header, "hooks.state");
    if (key && table.lines.some((l) => /^\s*trusted_hash\s*=/.test(l))) trusted.add(key);
  }
  return keys.every((k) => trusted.has(k)) ? "recorded" : "untrusted";
}

/**
 * The tables of `config.toml` that the trust read copies into its own
 * folder: the plugin's own table and the trust tables of its hooks, verbatim.
 * Never the whole file: it can hold tokens and the settings of other servers.
 */
export function trustTables(text, id) {
  const lines = String(text ?? "").split(/\r?\n/);
  const out = [];
  for (const table of tomlTables(text)) {
    const plugin = quotedKey(table.header, "plugins");
    const state = quotedKey(table.header, "hooks.state");
    if (plugin === id || (state && state.startsWith(`${id}:`))) out.push(lines[table.start], ...table.lines.filter((l) => /^\s*[A-Za-z_]+\s*=/.test(l)), "");
  }
  return out.join("\n");
}

/** How long the trust read may take, at most (it answered in 50 to 400 ms on this Mac). */
export const CODEX_TRUST_TIMEOUT_MS = 10_000;

/**
 * THE PROGRAM READ OF THE TRUST (the reliable rung, NOT with `--offline`).
 * Codex answers the trust of each hook itself (`hooks/list` of `codex
 * app-server`, `trustStatus`: `trusted`, `untrusted`, `modified` or
 * `managed`), so this read also sees a trust that an update of the plugin
 * made out of date. It never starts Codex on `~/.codex`: Codex writes its
 * logs and checks its marketplaces there when it starts. It makes a new
 * temporary folder, writes into it the plugin's table and the trust tables
 * (`trustTables`) and a copy of the cached plugin at the same place, starts
 * `codex app-server` with that folder as `CODEX_HOME`, HOME and current
 * folder, and a small environment (no key of any program), asks
 * `hooks/list`, stops the program by its process, and deletes the folder.
 * Answers the list of the plugin hooks' `trustStatus` words, or null (no
 * answer in `timeoutMs`, a program that does not know the method).
 *
 * @param {{ program: string, home: string, plugin: any, env?: Record<string, string | undefined>,
 *   timeoutMs?: number, spawnImpl?: typeof spawn }} options
 */
export async function readCodexTrust({ program, home, plugin, env = process.env, timeoutMs = CODEX_TRUST_TIMEOUT_MS, spawnImpl = spawn }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "passerjack-codex-trust-")));
  let child = null;
  try {
    fs.writeFileSync(path.join(dir, "config.toml"), trustTables(readText(path.join(codexFolder(home), "config.toml")), plugin.id), { mode: 0o600 });
    const copy = path.join(dir, "plugins", "cache", plugin.market, "passerjack", path.basename(plugin.root));
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.cpSync(plugin.root, copy, { recursive: true, dereference: false });
    const childEnv = { CODEX_HOME: dir, HOME: dir, USERPROFILE: dir };
    for (const name of ["PATH", "Path", "SystemRoot", "LANG"]) if (typeof env[name] === "string") childEnv[name] = env[name];
    return await new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      try {
        child = spawnImpl(program, ["app-server"], { cwd: dir, env: childEnv, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      } catch {
        finish(null);
        return;
      }
      child.on("error", () => finish(null));
      child.on("exit", () => finish(null));
      const send = (message) => {
        try {
          child.stdin.write(`${JSON.stringify(message)}\n`);
        } catch {
          finish(null);
        }
      };
      let buffer = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buffer += chunk;
        if (buffer.length > 4 << 20) finish(null);
        let at;
        while ((at = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (message?.id === 1) {
            send({ method: "initialized" });
            send({ id: 2, method: "hooks/list", params: { cwds: [dir] } });
          } else if (message?.id === 2) {
            const data = Array.isArray(message.result?.data) ? message.result.data : null;
            if (!data) {
              finish(null);
              continue;
            }
            const words = [];
            for (const entry of data) {
              for (const hook of Array.isArray(entry?.hooks) ? entry.hooks : []) {
                if (hook?.pluginId === plugin.id && typeof hook.trustStatus === "string") words.push(hook.trustStatus);
              }
            }
            finish(words.length ? words : null);
          }
        }
      });
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "passerjack", version: "1" } } });
    });
  } catch {
    return null;
  } finally {
    // Stop OUR child by its process; never a pattern.
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        // gone already
      }
    }
    // The program can still hold a file there for a moment (Windows): a delete that fails is tried again once.
    for (let tries = 0; tries < 2; tries += 1) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        break;
      } catch {
        // try once more
      }
    }
  }
}

/**
 * The trust of the plugin's hooks in Codex: `trusted`, `untrusted`,
 * `modified` or `unknown`, and which read said it (`codex` or `file`).
 * `untrusted` wins over `modified`, and both win over `trusted` (one hook
 * that Codex does not run is a problem).
 */
export function trustVerdict(words) {
  if (!Array.isArray(words) || !words.length) return null;
  if (words.includes("untrusted")) return "untrusted";
  if (words.includes("modified")) return "modified";
  if (words.every((w) => w === "trusted" || w === "managed")) return "trusted";
  return null;
}

// ---------------------------------------------------------------------------
// GROK BUILD
// ---------------------------------------------------------------------------

/** A Grok plugin folder with Grok's own manifest: its hooks are for Grok. */
const grokNative = (folder) => typeof folder === "string" && isFile(path.join(folder, ".grok-plugin", "plugin.json"));

/** The PasserJack plugin of Grok Build: `grok inspect --json`, else the folders of `~/.grok/installed-plugins/`. */
export async function grokPlugin(home, program, readProgram) {
  if (program) {
    let answer = null;
    try {
      answer = JSON.parse((await readProgram(program, ["inspect", "--json"])) ?? "");
    } catch {
      answer = null;
    }
    if (answer && typeof answer === "object" && Array.isArray(answer.plugins)) {
      const ours = answer.plugins.filter((p) => p && p.name === "passerjack" && p.enabled !== false);
      if (ours.some((p) => grokNative(p.path))) return { state: "covers" };
      return ours.length ? { state: "old" } : { state: "none" };
    }
  }
  const dir = path.join(home, ".grok", "installed-plugins");
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^passerjack-[A-Za-z0-9]+$/.test(n));
  } catch {
    names = [];
  }
  return names.some((n) => grokNative(path.join(dir, n))) ? { state: "covers" } : { state: "none" };
}

// ---------------------------------------------------------------------------
// ANTIGRAVITY
// ---------------------------------------------------------------------------

/** The PasserJack plugin of Antigravity: `agy plugin list --json`, else its folder and `config.json`. */
export async function antigravityPlugin(home, program, readProgram) {
  if (program) {
    let list = null;
    try {
      list = JSON.parse((await readProgram(program, ["plugin", "list", "--json"])) ?? "");
    } catch {
      list = null;
    }
    if (Array.isArray(list)) {
      const ours = list.filter((p) => p && p.name === "passerjack" && p.enabled !== false);
      if (ours.some((p) => p.source === "antigravity")) return { state: "covers" };
      return ours.length ? { state: "old" } : { state: "none" };
    }
  }
  const config = path.join(home, ".gemini", "config");
  const folder = path.join(config, "plugins", "passerjack");
  if (readJson(path.join(config, "config.json"))?.plugins?.passerjack?.enabled === false) return { state: "none" };
  // A copy that `agy plugin install` converted from the Claude Code plugin keeps its `.claude-plugin` folder beside
  // the `plugin.json` that agy made; a native plugin has `plugin.json` at its root or in `.antigravity-plugin`.
  if (fs.existsSync(path.join(folder, ".claude-plugin"))) return { state: "old" };
  if (isFile(path.join(folder, "plugin.json")) || isFile(path.join(folder, ".antigravity-plugin", "plugin.json"))) return { state: "covers" };
  return { state: "none" };
}

/**
 * THE NATIVE PLUGIN of `harness` on this computer, or `{ state: "none" }` for
 * a harness that has none.
 *
 * @param {string} harness
 * @param {{ home: string, program: string | null, readProgram: (program: string, args: string[]) => Promise<string | null> }} io
 */
export async function nativePlugin(harness, { home, program, readProgram }) {
  if (harness === "codex") return codexPlugin(home);
  if (harness === "grok") return grokPlugin(home, program, readProgram);
  if (harness === "antigravity") return antigravityPlugin(home, program, readProgram);
  return { state: "none" };
}

// ---------------------------------------------------------------------------
// WHETHER A PROGRAM'S MCP ENTRY IS THERE (`has`)
// ---------------------------------------------------------------------------

/**
 * WHETHER THE MCP ENTRY OF A PROGRAM PART IS THERE: true, false, or null
 * when the read did not answer (null: the part has no read). One function
 * for the dry run, the run, doctor and the undo, so they never disagree.
 *   - `hasRead: { kind: "list", name }`: the program's list (`has`, read with
 *     `readProgram`) holds a row whose first word is exactly `name`.
 *     Antigravity has no `mcp get`: `agy mcp list` prints a table
 *     (`NAME TYPE STATUS COMMAND/URL`, a row such as `passerjack  http
 *     enabled  https://passerjack.com/api/mcp`), or `No MCP servers
 *     configured.`.
 *   - `hasRead: { kind: "toml", file, table }`: the file holds the table
 *     (Codex's `[mcp_servers.passerjack]`). With the Codex plugin on,
 *     `codex mcp get passerjack` answers 0 for the plugin's own server, so
 *     only the file says whether `codex mcp add` added one.
 *   - otherwise `has` is a command whose exit 0 says "there".
 *
 * @param {{ program: string, has?: string[] | null, hasRead?: any }} part
 * @param {{ runProgram: Function, readProgram: Function }} io
 */
export async function entryThere(part, { runProgram, readProgram }) {
  const read = part.hasRead;
  if (read?.kind === "toml") {
    const text = readText(read.file);
    if (text === null) return false;
    const wanted = String(read.table).split(".");
    return tomlTables(text).some((t) => {
      const words = t.header.split(/\s*\.\s*/).map((w) => w.replace(/^"(.*)"$|^'(.*)'$/, "$1$2"));
      return words.length === wanted.length && words.every((w, i) => w === wanted[i]);
    });
  }
  if (!Array.isArray(part.has) || !part.has.length) return null;
  if (read?.kind === "list") {
    let text;
    try {
      text = await readProgram(part.program, part.has);
    } catch {
      text = null;
    }
    if (typeof text !== "string") return null;
    return text.split(/\r?\n/).some((line) => line.trim().split(/\s+/)[0] === read.name);
  }
  return (await runProgram(part.program, part.has)).status === 0;
}
