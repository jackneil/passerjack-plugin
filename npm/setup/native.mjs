/**
 * THE NATIVE PASSERJACK PLUGIN OF CODEX, GROK BUILD AND ANTIGRAVITY, for the
 * `passerjack` tool (plugin 0.8.6, tool 1.0.2). From 0.8.6 the public plugin
 * repository ships a manifest for each of the three programs
 * (`.codex-plugin/plugin.json`, `.grok-plugin/plugin.json`,
 * `.antigravity-plugin/plugin.json`), and the program's own plugin install
 * adds the hooks and the MCP entry. NEVER BOTH HOOK SETS: when the plugin is
 * there, `install` adds no hooks and no MCP entry of its own, and `doctor`
 * names the hooks that `install` added beside the plugin as a problem whose
 * fix is `passerjack remove <harness>`. `update` and `remove` of a covered
 * harness go through the program's own plugin commands (`pluginCommands` in
 * `catalog.mjs`), never through the tool's hooks.
 *
 * `nativePlugin` answers one of four states:
 *   - `none`: no PasserJack plugin in that program (or one that is turned off,
 *     or that has no files there): install goes on as before.
 *   - `covers`: the plugin is on and has hooks of its own: install adds nothing.
 *   - `old`: a PasserJack plugin is on, but it has no hooks of its own (an
 *     Antigravity copy that `agy plugin install` converted from the Claude Code
 *     plugin, a Codex plugin from before 0.8.6): install goes on, and says to
 *     update the plugin.
 *   - `unread`: the program answered in a form that this file does not know (a
 *     list of another shape, an `enabled` that is no boolean, a config that
 *     cannot be read). NOT READ IS NOT "NOT THERE", AND NOT "ON" (grok-P,
 *     scenario 2, 2026-12-24): the tool adds nothing beside a plugin that can
 *     be there, and never says that it is ok.
 * With `covers` it also answers `version` when the program or the plugin's
 * own manifest says one (Codex: the name of its cache folder, `pluginVersion`),
 * and `owner: "claude-code"` when Grok Build runs the copy that Claude Code
 * installed: Grok's plugin commands know only what Grok installed.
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
 *     plugin, `claude-code` for a converted one). With NO answer (never with
 *     an answer of another form: a folder that is left is no live plugin), the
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
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PLUGIN_REPO } from "./catalog.mjs";
import { processListPlaces } from "./running.mjs";

const { jsonValueProblem } = createRequire(import.meta.url)("./merge.cjs");

/** The harnesses that have a native PasserJack plugin, and the words of each program. */
export const NATIVE_HARNESSES = { codex: "Codex", grok: "Grok Build", antigravity: "Antigravity" };

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
/** The text of a settings file, "" when there is none, or null when it is there and cannot be read: that is no "not there" (grok-B). */
const textOf = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    return err?.code === "ENOENT" ? "" : null;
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

/**
 * `value` when the WHOLE of it is a version (x.y.z, with a short pre-release or build word), else undefined. The value
 * is text that others wrote (a plugin's manifest, a folder name, a program's list), and doctor and the agents screen
 * print it inside a line of the tool.
 */
export const versionOf = (value) => (typeof value === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][0-9A-Za-z.-]{1,40})?$/.test(value) ? value : undefined);

/** The version of a plugin that covers, or null when nothing says one. Codex names its cache folder by it. */
export const pluginVersion = (native) => native.version ?? versionOf(native.root ? path.basename(native.root) : null) ?? null;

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

/** The word of a TOML boolean as a value, and null for any other text. */
const boolOf = (word) => (word === "true" ? true : word === "false" ? false : null);

/** `key = ...` in the lines of one table: true, false, null for a value that is no boolean, or undefined when the key is not there. */
function boolIn(lines, key) {
  for (const line of lines) {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*(true|false)?(.*)$`).exec(line);
    if (m) return /^\s*(?:#.*)?$/.test(m[2]) ? boolOf(m[1]) : null;
  }
  return undefined;
}

/**
 * WHAT AN `enabled` SAYS: true (also with no such key, as each program reads it), false, or null for any other value.
 * Only the boolean false was "off", so `"false"` and each later word for it read as on (grok-P, scenario 2).
 */
const isOn = (enabled) => (enabled === undefined || enabled === true ? true : enabled === false ? false : null);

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
  // EVERY entry, not the first (the review of 0.8.6): a config with two
  // `passerjack@<market>` entries whose first is off, has no cache or has no
  // hooks file read as `none` or `old`, so `install` wrote the hooks beside a
  // live plugin of the second, and Codex ran both sets.
  const entries = codexEntries(dir);
  if (entries === null) return { state: "unread" };
  const seen = entries.map((entry) => codexEntry(dir, entry));
  return ["covers", "unread", "old"].map((state) => seen.find((s) => s.state === state)).find(Boolean) ?? { state: "none" };
}

/** Each `passerjack@<market>` entry of Codex's config, `{ id, enabled }` (`enabled` as `boolIn` answers it), or null for a config that cannot be read. */
function codexEntries(dir) {
  const text = textOf(path.join(dir, "config.toml"));
  if (text === null) return null;
  const tables = tomlTables(text);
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
      const on = /\benabled\s*=\s*([^\s,]*)/.exec(m[3]);
      found.push({ id: m[1] ?? m[2], enabled: on ? boolOf(on[1]) : undefined });
    }
  }
  return found;
}

/** Whether Codex holds the plugin `id`, on or off: its config table and its cache (`codex plugin remove` deletes both). Null when the config cannot be read. */
const codexHolds = (home, id) => codexEntries(codexFolder(home))?.some((e) => e.id === id && codexEntry(codexFolder(home), { ...e, enabled: true }).state !== "none") ?? null;

/** The public plugin repository (`jackneil/passerjack-plugin`), as Codex writes a GitHub source (`parse_marketplace_source`, rust-v0.179.0) or a person types it. */
export const OUR_SOURCE = new RegExp(
  // Three forms, each whole: an https address, an ssh address (port 22 or none), and git's own `git@github.com:`
  // form. `git@github.com/<repo>` is a relative path for git and `ssh://git@github.com:<repo>` is a port, so
  // neither is the repository (the review of 2026-12-23).
  `^(?:https://github\\.com/|ssh://git@github\\.com(?::22)?/|git@github\\.com:)${PLUGIN_REPO.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?:\\.git)?/?$`,
  "i",
);
/** True for an address of that repository. Only printable ASCII is read: a letter of another script can fold to an ASCII one. */
const isOurAddress = (text) => typeof text === "string" && /^[\x21-\x7e]+$/.test(text) && OUR_SOURCE.test(text);

/** The read commands that the tool itself writes into `has`. A record is a file, so its `has` can hold any command:
 * `entryThere` runs only these. */
const READ_ONLY_HAS = [
  ["mcp", "list"],
  ["mcp", "list", "--json"],
  ["plugin", "list"],
  ["plugin", "list", "--json"],
  ["plugin", "marketplace", "list"],
  ["plugin", "marketplace", "list", "--json"],
];
export function readOnlyHas(has) {
  if (!has.every((word) => typeof word === "string")) return false;
  // `mcp get` only for PasserJack's own entry: for another name the program calls that other server (the last narrow review, agy).
  if (has.length === 3 && has[0] === "mcp" && has[1] === "get") return has[2] === "passerjack";
  // The login helper's reads: `launchctl print <job>` and `reg query <key> /v <name>`.
  if (has.length === 2 && has[0] === "print") return !has[1].startsWith("-");
  // The key is a key of THIS computer (`\\<computer>\HKLM` makes Windows sign in to that computer), and the name is
  // a name (`/s` in its place reads the whole key): the delta review of the fix batch, agy.
  if (has.length === 4 && has[0] === "query" && has[2] === "/v") return /^HK(?:CU|LM|CR|U|CC)(?:\\|$)/i.test(has[1]) && !/^[/-]/.test(has[3]);
  return READ_ONLY_HAS.some((known) => known.length === has.length && known.every((word, i) => word === has[i]));
}

/** The reads of the system that `readOnlyHas` knows, each with its own program: the words say nothing for another one. */
// ON ITS OWN SYSTEM ONLY (the last narrow review, agy): on a Mac the text `C:\\Windows\\System32\\reg.exe` is a file of that
// name on the PATH, and on Windows `/bin/launchctl` is a path on the drive of now. PLAIN ASCII ONLY: the Kelvin sign folds to `k`.
const plainText = (program) => typeof program === "string" && /^[\x20-\x7e]+$/.test(program);
const SYSTEM_READS = {
  print: (program, env, platform) => platform === "darwin" && program === "/bin/launchctl",
  query: (program, env, platform) => platform === "win32" && plainText(program) && regPrograms(env).includes(program.toLowerCase()),
};

/** Windows' own `reg.exe`, in the folder of the system's list program, as the helper names it. A `reg.exe` of another folder is any program. */
const regPrograms = (env) => processListPlaces({ platform: "win32", env }).map((place) => path.win32.join(path.win32.dirname(place), "reg.exe").toLowerCase());

/**
 * A read-only command of the tool's own, WITH ITS PROGRAM: the words of `readOnlyHas`, and for a read of the system
 * (`print`, `query`) the system's own program. ONE RULE for a job of the screen (`isRead` in `cli/agents-engine.mjs`)
 * and for the `has` of a change record (`entryThere`): the record check looked at the words only, so a record could
 * name any program for `print <file>` (the delta review of the fix batch, agy).
 *
 * @param {string} program
 * @param {string[]} has
 * @param {Record<string, string | undefined>} [env] the environment that names the Windows folder
 * @param {string} [platform] the system of this run
 */
export const readOnlyCommand = (program, has, env = process.env, platform = process.platform) =>
  readOnlyHas(has) && (!Object.hasOwn(SYSTEM_READS, has[0]) || SYSTEM_READS[has[0]](program, env, platform));

/**
 * WHERE A CODEX MARKETPLACE TAKES ITS PLUGINS FROM, BY CODEX'S OWN WORD: `ours`, `other` or `unknown`. The tool asks
 * `codex plugin marketplace list --json` and reads no file for it. Each of three outside reviews found a text that a
 * reader of `config.toml` made by hand took for PasserJack's (2026-12-23), so no such reader is left: the list is
 * what Codex resolved, in the home that Codex reads (`CODEX_HOME` too, because the list runs with the environment and
 * the folder of the fetch that it guards).
 *
 * THE SHAPE, read off Codex 0.179 in a throwaway home: `{ marketplaces: [{ name, root, marketplaceSource:
 * { sourceType: "git", source: "<address>" } }] }`. A marketplace that Codex carries has no `marketplaceSource`.
 * FAIL CLOSED, `unknown`: no program, no answer (an older Codex has no `--json`), an answer of another shape, no
 * entry or two entries of the name, an entry with no source, and a source with a key that is not one of those two.
 * `codex plugin add` installs what that source serves, so the tool runs it for `ours` only. The source itself is
 * never printed: an address can hold a token. NOT IN THE LIST: the `ref` of a marketplace (#1220i).
 *
 * @param {string | null} program
 * @param {(program: string, args: string[]) => Promise<string | null>} readProgram
 * @param {string} market
 */
export async function codexMarketSource(program, readProgram, market) {
  if (!program || typeof market !== "string" || !market) return "unknown";
  const answer = oneJson(await answerOf(readProgram, program, ["plugin", "marketplace", "list", "--json"]));
  const rows = answer && typeof answer === "object" && !Array.isArray(answer) ? answer.marketplaces : null;
  if (!namedRows(rows)) return "unknown";
  const named = rows.filter((row) => row.name === market);
  if (named.length !== 1) return "unknown";
  const from = named[0].marketplaceSource;
  if (!from || typeof from !== "object" || Array.isArray(from)) return "unknown";
  // A key that the tool does not know says something only when it has a value (a ref, a folder): `"ref": null` says nothing.
  if (typeof from.sourceType !== "string" || typeof from.source !== "string" || Object.keys(from).some((key) => key !== "sourceType" && key !== "source" && from[key] !== null)) return "unknown";
  return from.sourceType === "git" && isOurAddress(from.source) ? "ours" : "other";
}

/** True for a list of a program's marketplaces in which each entry is an object with a name: with one entry of another kind, the tool cannot say which entry is which. */
const namedRows = (rows) => Array.isArray(rows) && rows.every((row) => row && typeof row === "object" && !Array.isArray(row) && typeof row.name === "string");

/**
 * WHERE THE GROK BUILD MARKETPLACE OF ONE NAME TAKES ITS PLUGINS FROM, BY GROK BUILD'S OWN WORD: `ours`, `other` or
 * `unknown`. `grok plugin marketplace list --json`, read off Grok Build 1.0.50 in a throwaway home: `[{ name, kind:
 * "git", source: { url, branch: null }, gitUrl, scope }]`. Grok Build can hold more than one entry of a name: one
 * that is not ours decides, then one that does not read. FAIL CLOSED, `unknown`: no answer, another shape, no entry
 * of the name, an address that is not text, two addresses in one entry, and a branch.
 */
const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

async function grokMarketSource(listMarkets, name) {
  const rows = oneJson(await listMarkets());
  if (!namedRows(rows)) return "unknown";
  const named = rows.filter((row) => row.name === name);
  if (!named.length) return "unknown";
  const verdicts = named.map((row) => {
    if (typeof row.kind !== "string") return "unknown";
    if (row.kind !== "git") return "other";
    const from = row.source;
    if (!plainObject(from) || typeof from.url !== "string") return "unknown";
    if (!isOurAddress(from.url)) return "other";
    // A branch, and each key that the tool does not know, says something only when it has a value.
    if (Object.keys(from).some((key) => key !== "url" && from[key] !== null)) return "unknown";
    // The second address of the entry is PasserJack's too: the two can differ in `.git` and in letter case only.
    return isOurAddress(row.gitUrl) ? "ours" : "unknown";
  });
  return verdicts.includes("other") ? "other" : verdicts.includes("unknown") ? "unknown" : "ours";
}

/** One `passerjack@<market>` entry of Codex's config, read from its cache. An entry whose `enabled` does not read is not on and not off. */
function codexEntry(dir, found) {
  const on = isOn(found.enabled);
  if (on === false) return { state: "none" };
  if (on === null) return codexEntry(dir, { ...found, enabled: true }).state === "none" ? { state: "none" } : { state: "unread" };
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
/** A copy that Claude Code installed (`~/.claude/plugins/`), which Grok Build loads too. */
const claudeCopy = (folder) => /[\\/]\.claude[\\/]plugins[\\/]/.test(folder);

// `folder` goes with a copy of Claude Code: Claude Code's own list says whose copy that folder is (`claudeCopySource` in `cli/setup.mjs`).
// EVERY COPY HAS ITS FOLDER: the source of a copy is proved for the folder that Grok Build loads (`grokFoldersSource`).
const grokCovers = (folder) => ({
  state: "covers",
  version: versionOf(readJson(path.join(folder, ".grok-plugin", "plugin.json"))?.version),
  folder,
  ...(claudeCopy(folder) ? { owner: "claude-code" } : {}),
});
/** A folder as the system resolves it, or null. */
const realOf = (folder) => {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return null;
  }
};

/** The PasserJack plugin of Grok Build: `grok inspect --json`, else the folders of `~/.grok/installed-plugins/`. */
export async function grokPlugin(home, program, readProgram) {
  if (program) {
    const answer = oneJson(await answerOf(readProgram, program, ["inspect", "--json"]));
    // EVERY entry has a name, or Grok Build did not say in a form that the tool knows what it loads: an entry that the
    // tool left out could be a copy that Grok Build loads (the delta review, agy). The folders are asked then, and
    // they prove no source.
    if (answer && typeof answer === "object" && namedRows(answer.plugins)) {
      const ours = answer.plugins.filter((p) => p.name === "passerjack" && isOn(p.enabled) !== false);
      if (ours.some((p) => isOn(p.enabled) === null)) return { state: "unread" };
      // Grok's own install first: its commands change that one, and not the copy of Claude Code beside it.
      const native = ours.map((p) => p.path).filter(grokNative);
      if (native.length) {
        const main = native.find((folder) => !claudeCopy(folder)) ?? native[0];
        // EVERY OTHER COPY THAT GROK BUILD LOADS UNDER THE NAME goes with the answer (`beside`): the source of the
        // plugin is the source of all of them. Only the first copy was read, and a copy of another marketplace
        // beside PasserJack's own read as `ours` (the sixth outside review).
        // Each has its folder and the version of its own manifest (null for a copy with no manifest of Grok's).
        const beside = ours
          .filter((p) => p.path !== main)
          .map((p) => {
            const folder = typeof p.path === "string" ? p.path : null;
            // A copy from before the Grok manifest (0.8.6) has its version in Claude Code's own manifest: with no
            // version it was never called older (the delta review, agy). The one that reads as a version only (`versionOf`):
            // the raw text became a line of the tool, and a "needs you:" in it became the person's step (grok-D, opus-S L1).
            const version = !folder ? null : grokNative(folder) ? grokCovers(folder).version : versionOf(readJson(path.join(folder, ".claude-plugin", "plugin.json"))?.version);
            return { owner: folder && claudeCopy(folder) ? "claude-code" : null, folder, version };
          });
        // `listed`: Grok Build itself said which folders it loads. Only then can a source be proved (`sourceOf` in `cli/setup.mjs`).
        return { ...grokCovers(main), listed: true, ...(beside.length ? { beside } : {}) };
      }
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
  // A direct install keeps the repository in its folder and the plugin in `plugins/passerjack` of it (`grokRowFolder`).
  const roots = names.map((n) => path.join(dir, n));
  const native = [...roots, ...roots.map((root) => path.join(root, "plugins", "passerjack"))].find(grokNative);
  // No `listed`: the folders say that a plugin is there, and not what Grok Build loads, so its source is not proved.
  return native ? grokCovers(native) : { state: "none" };
}

/**
 * THE RECORD OF ONE ROW OF GROK'S LIST, with the folder of the row as the system resolves it, or null. The record is the
 * entry of the row's key in the `registry.json` BESIDE THE REAL FOLDER: a path with a link and then `..` names one
 * folder as text and another to the system, and the text gave the record of another home (the delta review of
 * 2026-12-23, codex). The entry's own `path` is that same folder (the real file has it, read off Grok Build 1.0.116):
 * an entry of the key that names another install proves nothing about this one.
 */
function grokRowRecord(row) {
  if (typeof row.path !== "string" || !path.isAbsolute(row.path) || typeof row.repo_key !== "string") return null;
  const real = realOf(row.path);
  if (real === null) return null;
  const registry = oneJson(readText(path.join(path.dirname(real), "registry.json")));
  if (!plainObject(registry) || registry.version !== 1 || !plainObject(registry.repos)) return null;
  const entry = Object.hasOwn(registry.repos, row.repo_key) ? registry.repos[row.repo_key] : null;
  if (!plainObject(entry) || !plainObject(entry.kind)) return null;
  if (typeof entry.path !== "string" || !path.isAbsolute(entry.path) || realOf(entry.path) !== real) return null;
  return { entry, real };
}

/** The keys of a direct install's origin, read off Grok Build 1.0.116 in a throwaway home on 2026-12-23. */
const GIT_KIND = ["type", "url", "commit", "subdir"];

/** Where one row of `grok plugin list --json` came from, by the record beside its folder (`grokRowRecord`). */
async function grokRowSource(row, listMarkets) {
  const record = grokRowRecord(row);
  if (!record) return "unknown";
  const { entry } = record;
  const { kind } = entry;
  // Two origins in one record are two answers (the fourth outside review): a direct install names no marketplace.
  // The same holds for the row of Grok's list: a row that names a marketplace for a direct install is two answers (the fifth).
  if (kind.type === "Git") {
    if ((entry.marketplace ?? null) !== null || (row.marketplace ?? null) !== null || typeof kind.url !== "string") return "unknown";
    if (!isOurAddress(kind.url)) return "other";
    // A key that the tool does not know says something only when it has a value (a ref, a branch), as in Codex's list and
    // in Grok's marketplaces: the install then holds what that ref serves.
    return Object.keys(kind).some((key) => !GIT_KIND.includes(key) && kind[key] !== null) ? "unknown" : "ours";
  }
  if (kind.type !== "Local") return "unknown";
  // A folder of this computer. Only a marketplace's copy can be PasserJack's: the record names the marketplace.
  const market = entry.marketplace;
  if (market === undefined || market === null) return "other";
  if (!plainObject(market)) return "unknown";
  if (!isOurAddress(market.source_url_or_path)) return "other";
  // `grok plugin update` refreshes the marketplace of that NAME: the address that Grok Build lists for it now decides,
  // too. A record with no name proves nothing, and a row of the list that names another marketplace is two answers.
  if (typeof market.source_display_name !== "string" || !market.source_display_name) return "unknown";
  if (row.marketplace !== undefined && row.marketplace !== market.source_display_name) return "unknown";
  return grokMarketSource(listMarkets, market.source_display_name);
}

/**
 * The folder that Grok Build loads for one row of its list, or null when the record does not say. A marketplace
 * install loads the row's own folder. A direct install keeps the whole repository there and loads the `subdir` of its
 * record (`kind.subdir`). Both were read off Grok Build in throwaway homes on 2026-12-23: `grok inspect --json` named
 * `<row.path>` for the marketplace install and `<row.path>/plugins/passerjack` for the direct one.
 */
function grokRowFolder(row) {
  const record = grokRowRecord(row);
  if (!record) return null;
  const { kind } = record.entry;
  const sub = kind.type === "Git" ? kind.subdir : undefined;
  if (sub === undefined || sub === null || sub === "") return record.real;
  // A `subdir` that leaves the install's folder names no folder of the install.
  if (typeof sub !== "string" || path.isAbsolute(sub) || sub.split(/[\\/]/).some((part) => part === "..")) return null;
  return path.join(record.real, sub);
}

/**
 * THE SOURCE OF EACH FOLDER THAT GROK BUILD LOADS UNDER THE NAME, one answer for each folder, in order (the owner's
 * rule of 2026-12-23, "One strict rule, then stop"). THE HISTORY: the tool proved the install that `grok plugin list`
 * names and never asked if that install is the folder that Grok Build LOADS, and four outside reviews each found a
 * folder that was loaded and not proved. NOW a loaded folder is `ours` only when exactly ONE row of Grok's own list
 * is that folder (both as the system resolves them), that row is `passerjack`, and its record is PasserJack's
 * (`grokRowSource`). A row of another name in the folder is `other`. No program, no list, a folder that does not
 * resolve, no row or two rows for it: not proved. `installs` is the answer of `grokPluginSource`, from the same one read
 * of the list and one read of the marketplaces.
 *
 * @param {string | null} program
 * @param {(program: string, args: string[]) => Promise<string | null>} readProgram
 * @param {(string | null | undefined)[]} folders
 */
export async function grokFoldersSource(program, readProgram, folders) {
  const none = { folders: folders.map(() => "unknown"), installs: "unknown" };
  if (!program || !folders.length) return none;
  const { rows, listMarkets } = await grokInstalls(program, readProgram);
  if (rows === null) return none;
  const loaded = rows.map((row) => {
    const folder = grokRowFolder(row);
    return { row, at: folder === null ? null : realOf(folder) };
  });
  const answers = [];
  for (const folder of folders) {
    const at = typeof folder === "string" ? realOf(folder) : null;
    const here = at === null ? [] : loaded.filter((l) => l.at === at);
    if (here.length !== 1) answers.push("unknown");
    else if (here[0].row.name !== "passerjack") answers.push("other");
    else answers.push(await grokRowSource(here[0].row, listMarkets));
  }
  return { folders: answers, installs: await installsSource(rows, listMarkets) };
}

/**
 * WHERE GROK BUILD TOOK ITS PASSERJACK PLUGIN FROM: `ours`, `other` or `unknown`. Grok Build keeps an origin for
 * each install in `registry.json` of its `installed-plugins` folder (read off Grok Build 1.0.50 in throwaway homes
 * on 2026-12-23): `kind.type` `Git` with the address for `grok plugin install <address>`, or `Local` with a
 * `marketplace` block for an install from a marketplace. The record is found beside the folder that Grok's own
 * `plugin list --json` names, so it is the record of the home that Grok's commands change. `grok plugin update
 * passerjack` takes only a name, so the tool runs it for `ours` only. FAIL CLOSED: no list, no record, a record of
 * another version or shape, and no entry for the install are `unknown`. With two installs, `other` wins, then
 * `unknown`. An address is never printed: it can hold a token.
 */
export async function grokPluginSource(program, readProgram) {
  if (!program) return "unknown";
  const { rows, listMarkets } = await grokInstalls(program, readProgram);
  return installsSource(rows, listMarkets);
}

/** Grok Build's own list of its installs (null when it does not read), with one read of its marketplaces for all the rows. */
async function grokInstalls(program, readProgram) {
  const rows = oneJson(await answerOf(readProgram, program, ["plugin", "list", "--json"]));
  let listed;
  const listMarkets = () => (listed ??= answerOf(readProgram, program, ["plugin", "marketplace", "list", "--json"]));
  return { rows: namedRows(rows) ? rows : null, listMarkets };
}

/** The source of every install of the name `passerjack` in that list: one that is not PasserJack's decides, then one that is not proved. */
async function installsSource(rows, listMarkets) {
  const ours = (rows ?? []).filter((r) => r.name === "passerjack");
  if (!ours.length) return "unknown";
  const sources = [];
  for (const row of ours) sources.push(await grokRowSource(row, listMarkets));
  return sources.includes("other") ? "other" : sources.includes("unknown") ? "unknown" : "ours";
}

/**
 * THE SOURCE OF A HARNESS'S OWN PASSERJACK PLUGIN, before the tool runs a command of the program that FETCHES it by
 * a name: `ours`, `other` or `unknown`. Codex: its own list of its marketplaces (`codexMarketSource`). Grok Build: the
 * install's record (`grokPluginSource`); the copy of Claude Code that Grok runs (`owner`) is never changed through
 * Grok, so it has no source to prove here. ANTIGRAVITY KEEPS NO ORIGIN RECORD (agy 1.6.1: `source` in its list is a
 * kind, and `repository` in a plugin's manifest is the plugin's own claim), and it has no update by a name: the one
 * fetch is `agy plugin install <the address of PasserJack's repository>` (`ANTIGRAVITY_PLUGIN`), so the command
 * itself names the source.
 *
 * @param {string} harness
 * @param {{ market?: string, owner?: string, folder?: string }} native `nativePlugin`'s answer
 * @param {{ program: string | null, readProgram: (program: string, args: string[]) => Promise<string | null> }} io
 */
export async function pluginSource(harness, native, { program, readProgram }) {
  if (harness === "codex") return codexMarketSource(program, readProgram, native.market);
  if (harness === "grok") {
    // A copy of ANOTHER program's plugin (Claude Code's, which Grok Build also loads) is not Grok Build's to prove:
    // the program that owns it says where it comes from (`claudeCopySource` in `cli/setup.mjs`).
    return native.owner ? "unknown" : grokPluginSource(program, readProgram);
  }
  if (harness === "antigravity") return "ours";
  // EVERY OTHER PATH IS "NOT PROVED": `ours` comes only from a match that this file names.
  return "unknown";
}

// ---------------------------------------------------------------------------
// ANTIGRAVITY
// ---------------------------------------------------------------------------

/** The PasserJack plugin of Antigravity: `agy plugin list --json`, else its folder and `config.json`. */
export async function antigravityPlugin(home, program, readProgram) {
  if (program) {
    const text = await answerOf(readProgram, program, ["plugin", "list", "--json"]);
    if (text !== null) {
      const list = oneJson(text);
      const ours = namedRows(list) ? list.filter((p) => p.name === "passerjack" && isOn(p.enabled) !== false) : null;
      if (ours === null || ours.some((p) => isOn(p.enabled) === null)) return { state: "unread" };
      const native = ours.find((p) => p.source === "antigravity");
      if (native) return { state: "covers", version: versionOf(native.version) };
      return ours.length ? { state: "old" } : { state: "none" };
    }
  }
  const config = path.join(home, ".gemini", "config");
  const folder = path.join(config, "plugins", "passerjack");
  const on = isOn(readJson(path.join(config, "config.json"))?.plugins?.passerjack?.enabled);
  if (on === false || !fs.existsSync(folder)) return { state: "none" };
  if (on === null) return { state: "unread" };
  // A copy that `agy plugin install` converted from the Claude Code plugin keeps its `.claude-plugin` folder beside
  // the `plugin.json` that agy made; a native plugin has `plugin.json` at its root or in `.antigravity-plugin`.
  if (fs.existsSync(path.join(folder, ".claude-plugin"))) return { state: "old" };
  const manifest = [path.join(folder, "plugin.json"), path.join(folder, ".antigravity-plugin", "plugin.json")].find(isFile);
  if (manifest) return { state: "covers", version: versionOf(readJson(manifest)?.version) };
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

/** A program's answer to a read, or null (it did not start, it answered not 0, or it said nothing). */
async function answerOf(readProgram, program, args) {
  try {
    const text = await readProgram(program, args);
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}


/**
 * JSON that says ONE thing, for an answer that proves a source: null for a text in which an object has a key two
 * times. `JSON.parse` keeps the last one, so `{"source": "<another>", "source": "<ours>"}` would read as ours (the
 * fourth outside review, 2026-12-23). `jsonValueProblem` is the checker of the config merges (`merge.cjs`).
 */
export function oneJson(text) {
  if (typeof text !== "string") return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  // ANY problem is no answer. The checker stops at its first one, so a number that JavaScript cannot hold, put before
  // a key that is there two times, hid that key while a `number` problem was let through (the fifth outside review).
  return jsonValueProblem(text) ? null : value;
}

// ---------------------------------------------------------------------------
// WHETHER A PROGRAM'S MCP ENTRY OR PLUGIN IS THERE (`has`)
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
 *     configured.`. Any other text is no answer.
 *   - `hasRead: { kind: "toml", file, table }`: the file holds the table
 *     (Codex's `[mcp_servers.passerjack]`). No file is "not there"; a file that
 *     cannot be read is no answer. With the Codex plugin on,
 *     `codex mcp get passerjack` answers 0 for the plugin's own server, so
 *     only the file says whether `codex mcp add` added one.
 *   - `hasRead: { kind: "json", field, value, otherwise? }`: the program's
 *     JSON list (`has`, read with `readProgram`) holds an entry whose `field`
 *     is exactly `value` (`grok mcp list --json`, and each program's plugin
 *     list). The list can hold the settings of other servers, so nothing of
 *     it is kept or printed. With no list in the answer (an older program),
 *     `otherwise` is the read in its place.
 *   - `hasRead: { kind: "codex-plugin", home, id }`: Codex's files hold that
 *     plugin (`codex plugin list` can wait on the network).
 *   - otherwise `has` is a command whose exit 0 says "there".
 * A record keeps `has` and `hasRead`, so both are plain data.
 *
 * @param {{ program: string, has?: string[] | null, hasRead?: any }} part
 * @param {{ runProgram: Function, readProgram: Function, env?: Record<string, string | undefined>, platform?: string }} io the runners, and the environment and the system of this run (a system read needs both)
 */
export async function entryThere(part, { runProgram, readProgram, env = process.env, platform = process.platform }) {
  const read = part.hasRead;
  if (read?.kind === "toml") {
    const text = textOf(read.file);
    if (text === null) return null;
    const wanted = String(read.table).split(".");
    return tomlTables(text).some((t) => {
      const words = t.header.split(/\s*\.\s*/).map((w) => w.replace(/^"(.*)"$|^'(.*)'$/, "$1$2"));
      return words.length === wanted.length && words.every((w, i) => w === wanted[i]);
    });
  }
  if (read?.kind === "codex-plugin") return codexHolds(read.home, read.id);
  if (!Array.isArray(part.has) || !part.has.length) return null;
  // A record is a file, so `has` can hold any command: the tool runs only a read-only command of its own.
  if (!readOnlyCommand(part.program, part.has, env, platform)) return null;
  if (read?.kind === "json") {
    const list = oneJson(await answerOf(readProgram, part.program, part.has));
    if (!Array.isArray(list)) return read.otherwise ? entryThere({ ...part, hasRead: read.otherwise }, { runProgram, readProgram, env, platform }) : null;
    return list.some((entry) => entry && typeof entry === "object" && entry[read.field] === read.value);
  }
  if (read?.kind === "list") {
    const text = await answerOf(readProgram, part.program, part.has);
    if (text === null) return null;
    const first = text.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[0]).filter(Boolean);
    if (first.includes(read.name)) return true;
    // "Not there" needs a form that the tool knows: the table with its head, or the sentence for no server (both read off
    // agy on 2026-12-24). In a list of another form, the entry can be in another place (grok-P, scenario 2).
    return first[0] === "NAME" || text.trim() === "No MCP servers configured." ? false : null;
  }
  // A program that did not start, or that was stopped at its time limit, answered nothing: null, never "not there"
  // (the final outside review, codex: a remove that failed, read that way, was a remove that worked).
  const { status } = await runProgram(part.program, part.has);
  return status === 0 ? true : typeof status === "number" && status > 0 ? false : null;
}

// ---------------------------------------------------------------------------
// THE PROGRAM'S OWN MCP SIGN-IN
// ---------------------------------------------------------------------------

/**
 * THE READS OF A PROGRAM'S OWN MCP SIGN-IN TO PASSERJACK, where the program
 * has one. Each is the program's own answer, parsed and never printed, and
 * each asks the server, so none runs with `--offline`:
 *   - Claude Code: `claude mcp get passerjack` checks the server and says it
 *     in a `Status:` line (`Connected`, `Needs authentication`).
 *   - Codex: `codex mcp list --json` carries `auth_status` for each server
 *     (`McpAuthStatus`, rust-v0.179.0: `not_logged_in`, `bearer_token` and
 *     `o_auth`; `unknown` and `unsupported` say nothing). `codex mcp get
 *     --json` does not carry it.
 *   - Grok Build: `grok mcp doctor passerjack --json` connects as Grok does and
 *     lists the tools. PasserJack's server lists no tools without a sign-in, so
 *     `healthy: true` is the proof. A server that failed makes the command
 *     answer 1 for each cause, so that says nothing. The command opens no
 *     browser: only `force_reauth` starts Grok's browser sign-in, and only a
 *     tool call that failed calls it (`servers.rs` and `oauth.rs` of
 *     xai-org/grok-build, 1.0.45); `mcp_doctor.rs` starts, shakes hands and
 *     lists the tools. It can renew an expired token, as each Grok session does.
 * Antigravity has none: `agy mcp list` says enabled or disabled only (1.6.3).
 *
 * A verdict is `ok`, `needed`, null for a KNOWN word that says nothing about the
 * sign-in (the program could not reach the server, or did not ask it), or
 * `other` for each word and form that is not one of these. A program that gives
 * its "signed in" a new name read as null, the answer of a program that has no
 * such read, and nobody saw why the row never went green (grok-P, scenario 2).
 */
const SIGN_IN_READS = {
  "claude-code": {
    args: ["mcp", "get", "passerjack"],
    verdict: (text) => {
      const status = /^\s*Status:[^A-Za-z\n]*(.*?)\s*$/m.exec(text)?.[1] ?? "";
      if (status === "Connected") return "ok";
      if (/^Needs authentication\b/.test(status)) return "needed";
      return /^Failed to connect\b/.test(status) ? null : "other";
    },
  },
  codex: {
    args: ["mcp", "list", "--json"],
    verdict: (text) => {
      const list = oneJson(text);
      if (!Array.isArray(list)) return "other";
      const status = list.find((s) => s?.name === "passerjack")?.auth_status;
      if (["o_auth", "oauth", "bearer_token"].includes(status)) return "ok";
      if (status === "not_logged_in") return "needed";
      return status === undefined || ["unknown", "unsupported"].includes(status) ? null : "other";
    },
  },
  grok: {
    args: ["mcp", "doctor", "passerjack", "--json"],
    verdict: (text) => {
      const servers = oneJson(text)?.servers;
      const said = Array.isArray(servers) ? servers.filter((s) => s?.name === "passerjack").map((s) => s.healthy) : [];
      if (said.includes(true)) return "ok";
      return said.length && said.every((healthy) => healthy === false) ? null : "other";
    },
  },
};

/** Whether `harness` has a read of its own MCP sign-in. */
export const readsSignIn = (harness) => Object.hasOwn(SIGN_IN_READS, harness);

/** The program's own MCP sign-in to PasserJack: `ok`, `needed`, `other` for an answer that the tool does not know, or null when no read says it. */
export async function mcpSignIn(harness, program, readProgram) {
  if (!readsSignIn(harness) || !program) return null;
  const text = await answerOf(readProgram, program, SIGN_IN_READS[harness].args);
  return text === null ? null : SIGN_IN_READS[harness].verdict(text);
}
