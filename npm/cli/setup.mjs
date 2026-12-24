/**
 * INSTALL, UPDATE, REMOVE, DOCTOR AND UNINSTALL of the `passerjack` tool
 * (design sections 6, 7 and 11). Every change goes through the engine
 * (`setup/plan.mjs`) and the change records (`setup/changes.mjs`): a backup
 * of the exact bytes, the order of 5.2, and an undo.
 *
 * THE BRIDGE FILES ARE SHARED. One copy in `<PasserJack folder>/agent-bridge/`
 * serves the hooks of every harness, so a write of those files is a record
 * of its own (harness `bridge`), and its undo refuses while any harness has a
 * PasserJack hook that names the bridge. The hooks never point into the npm
 * or npx folder: the tool copies the bridge from its own tree.
 *
 * `doctor` changes nothing. `doctor --fix` does each fix that has one, as a
 * change record, after the person agrees (D9). A fix that only the person
 * can do is a `needs you` line. `--fix` never opens a browser.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { credentialsPath, leftoverTemps, readAccount, readCredentials, removeLeftoverTemps, withLock, LOCK_STALE_MS } from "../bin/credentials.mjs";
import { staleLinks, sweepLinks } from "../bin/session-link.mjs";
import { grokRuleText, pruneStates, staleStates } from "../bridge/bridge-core.mjs";
import { applyChange, fetchesPlugin, pluginUnprovedLine, changeLeftovers, changesSummary, importBackups, importedCopies, leftoverLine, leftoverLockHeld, listChanges, nothingToUndo, removeChangeLeftovers, removeChanges } from "../setup/changes.mjs";
import { ANTIGRAVITY_PLUGIN, GROK_PLUGIN_ADD, HARNESS_ORDER, PLUGIN_REPO, mcpFileOf } from "../setup/catalog.mjs";
import { codexMarketSource, codexTrustFromFile, entryThere, grokFoldersSource, grokPluginSource, mcpSignIn, nativePlugin, oneJson, pluginSource, pluginVersion, readsSignIn, trustVerdict, versionOf } from "../setup/native.mjs";
import { claudeUpdateParts, dryRunLines, isToolFile, mcpEntryAddress, mcpEntryPresent, mcpEntryState, nativePluginParts, planHarness } from "../setup/plan.mjs";
import { signInCheck, getJson } from "./account.mjs";
import { TOOL_ROOT, TOOL_VERSION, USER_AGENT, confirm } from "./passerjack.mjs";
import { cleanField, runnable } from "./words.mjs";

const require = createRequire(import.meta.url);
const { SetupStop, backupsBeside, readMaybe, sha, plainText } = require("../setup/files.cjs");
const { DEFAULT_ORIGIN, MARK, stableNode } = require("../setup/targets.cjs");
const { parseStrict, mergeStatus, stripped } = require("../setup/merge.cjs");
const { ownStatus, tomlStatus } = require("../setup/own.cjs");

/**
 * The bridge's files, by their path under the plugin folder: a copy of
 * `BRIDGE_FILES` in `src/lib/agent-bridge-script.ts`, which this plugin file
 * cannot import. `tests/unit/passerjack-cli-doctor.test.ts` pins the two.
 */
export const CLI_BRIDGE_FILES = [
  "bin/credentials.mjs",
  "bin/watch-core.mjs",
  "bin/programs.mjs",
  "bin/hook-core.mjs",
  "bin/ask-core.mjs",
  "bin/trace.mjs",
  "bin/connect.mjs",
  "bridge/bridge.mjs",
  "bridge/bridge-core.mjs",
  "bridge/harnesses.mjs",
  "bridge/opencode-plugin.js",
  "bridge/amp-plugin.ts",
];

/** The plugin version that the tool carries (its own `plugin.json`). */
export function carriedPluginVersion() {
  for (const rel of [".claude-plugin/plugin.json", "plugin-version.json"]) {
    try {
      return JSON.parse(fs.readFileSync(path.join(TOOL_ROOT, rel), "utf8")).version;
    } catch {
      // The next place.
    }
  }
  return null;
}

/** Is `version` at least `floor` (x.y.z)? */
export function atLeast(version, floor) {
  const parts = (v) => String(v).split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [a, b] = [parts(version), parts(floor)];
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

/** The plan context of this run (the engine's view of the computer). */
function planCtx(ctx) {
  const files = {};
  for (const rel of CLI_BRIDGE_FILES) files[rel] = fs.readFileSync(path.join(TOOL_ROOT, ...rel.split("/")), "utf8");
  const version = files["bridge/bridge.mjs"].match(/export const BRIDGE_VERSION = "([^"]+)"/)?.[1] ?? "0.0.0";
  const node = ctx.deps.node ?? stableNode({ execPath: process.execPath, env: ctx.env, platform: ctx.platform });
  return { home: ctx.home, platform: ctx.platform, env: ctx.env, cwd: ctx.cwd, origin: ctx.origin, node, files, version };
}

/** The bridge files as one own-file part each, under the PasserJack folder. */
function bridgeParts(ctx, pc) {
  const root = path.join(ctx.base, "agent-bridge");
  const wanted = Object.entries(pc.files).map(([rel, text]) => ({ path: path.join(root, ...rel.split("/")), text }));
  const origin = path.join(root, "origin.txt");
  if (ctx.origin !== DEFAULT_ORIGIN) wanted.push({ path: origin, text: `${ctx.origin}\n` });
  const parts = wanted.map((f) => ({
    kind: "file",
    path: f.path,
    label: "bridge files",
    compute: (before) => (before !== null && sha(before) === sha(Buffer.from(f.text)) ? null : { bytes: Buffer.from(f.text), mode: 0o644 }),
    check: (_before, after) => after.equals(Buffer.from(f.text)),
    describe: () => [`adds: ${path.basename(f.path)}, PasserJack's own file`],
  }));
  // For passerjack.com the bridge has no origin.txt. One from a run with a local origin (`--local-origin`)
  // would keep every hook on that address (`withInstalledOrigin` in bridge.mjs), so it goes, as a record.
  if (ctx.origin === DEFAULT_ORIGIN) {
    parts.push({
      kind: "file",
      path: origin,
      label: "bridge files",
      compute: (before) => (before === null ? null : { bytes: null }),
      describe: () => ["takes out: origin.txt, PasserJack's own file"],
    });
  }
  return parts;
}

/** "installed", "outdated" or "missing", by the sha256 of each file. */
function bridgeState(ctx, pc) {
  const parts = bridgeParts(ctx, pc);
  let present = 0;
  let same = 0;
  for (const part of parts) {
    let bytes = null;
    try {
      bytes = fs.readFileSync(part.path);
    } catch {
      bytes = null;
    }
    // A part is "same" when it has nothing to do: a file with the wanted bytes, or no origin.txt when none is wanted.
    if (part.compute(bytes) === null) same += 1;
    if (bytes !== null) present += 1;
  }
  if (same === parts.length) return "installed";
  return present ? "outdated" : "missing";
}

/** True when the bridge's folder is there: `update` brings it to this version, and doctor checks it. */
export const bridgeFolderThere = (ctx) => fs.existsSync(path.join(ctx.base, "agent-bridge"));

/** The bytes of a file, or null. */
function bytesOf(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/**
 * The status of the hooks that the TOOL added to a harness: "yes", "partly", "no", or a refusal line. The plugin of
 * Grok Build writes its rule at the path of the tool's rule (`ensureGrokRule` in `bridge-core.mjs`), and Grok reads
 * that file from no other place. A file there that is not the tool's is no part of the tool's hooks: `ownStatus`
 * counts each file that is there, so it answered "partly" for that rule alone, doctor said that each hook runs two
 * times, and no command cleared the line.
 */
function hooksStatus(plan) {
  const t = plan.target;
  if (!t) return null;
  try {
    if (t.kind === "own") {
      const status = ownStatus(t);
      if (status !== "partly" || !plan.facts.nativePlugin) return status;
      const tools = (f) => {
        const bytes = bytesOf(f.path);
        return bytes !== null && isToolFile(f, bytes);
      };
      return t.files().some(tools) ? "partly" : "no";
    }
    // A file that is there and cannot be read is a refusal of the engine ("file: cannot be read"), as for the files of
    // PasserJack's own (`ownStatus`): it read as "no hooks here", and a remove took the plugin out beside them (grok-B).
    const bytes = readMaybe(t.file());
    if (t.kind === "toml") return tomlStatus(t, bytes);
    return bytes === null ? "no" : mergeStatus(t, parseStrict(bytes));
  } catch (err) {
    if (err instanceof SetupStop) return { refusal: err.line };
    throw err;
  }
}

/** The harnesses of a command: the ones named, or with `--all` every one that this computer has. */
function harnessesOf(ctx, rest, flags, pc, { allIfNone = false } = {}) {
  const unknown = rest.filter((h) => !HARNESS_ORDER.includes(h));
  if (unknown.length) return { usage: true };
  if (rest.length && flags.all) return { usage: true };
  if (rest.length) return { list: rest };
  if (!flags.all && !allIfNone) return { usage: true };
  const list = HARNESS_ORDER.filter((h) => {
    try {
      return planHarness({ harness: h, command: "install", ctx: pc, programPath: ctx.programPath })?.present;
    } catch {
      return true;
    }
  });
  return { list };
}

/**
 * The entries of a program's JSON list (`claude plugin list --json`, `... marketplace list --json`), or null. THE ONE
 * TEST OF ITS SHAPE: a list of objects, each with the text that names it (`id` of a plugin, `name` of a marketplace). In
 * another shape PasserJack's entry can be there and not be found, so it is no answer, never "not added" (grok-P).
 */
async function listOf(ctx, program, args) {
  // One answer or none: a key two times, and an entry that is no object, are no list (the fourth outside review).
  const list = oneJson(await ctx.readProgram(program, args).catch(() => null));
  const key = args.includes("marketplace") ? "name" : "id";
  return Array.isArray(list) && list.every((e) => e && typeof e === "object" && !Array.isArray(e) && typeof e[key] === "string") ? list : null;
}

/** The ids and names in a program's JSON list, or null. */
async function listed(ctx, program, args, field) {
  const list = await listOf(ctx, program, args);
  return list ? list.map((e) => e[field]).filter((v) => typeof v === "string") : null;
}

/** PasserJack's marketplace: the public plugin repository on GitHub, `jackneil/passerjack-plugin` (`PLUGIN_REPO`). Claude Code reads `<plugin>@<marketplace>` by NAME only. */
const OUR_MARKET = { source: "github", repo: PLUGIN_REPO };
// ASCII first: a letter of another script can fold to an ASCII one (the Kelvin sign and `k`).
const isOurMarket = (m) => m.source === OUR_MARKET.source && typeof m.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(m.repo) && m.repo.toLowerCase() === OUR_MARKET.repo;

/** `otherMarket`'s answer when claude did not list its marketplaces. */
const MARKETS_UNREAD = Symbol("marketplaces unread");

/**
 * A marketplace of another source that is named `passerjack` (a repository's
 * `extraKnownMarketplaces`, or one that the person added): `claude plugin
 * install passerjack@passerjack` would install what IT serves. Answers the
 * words of its source (its kind, and the repository for GitHub only: a git
 * address can hold a token), null when there is none, or `MARKETS_UNREAD`
 * when the list does not read: then no one can say that there is none, and
 * install and update stop (the check failed open before, confirm row 9).
 */
async function otherMarket(ctx, program) {
  return otherOf(await listOf(ctx, program, ["plugin", "marketplace", "list", "--json"]));
}
function otherOf(list) {
  if (list === null) return MARKETS_UNREAD;
  // Claude Code can hold more than one entry of a name (user and project settings): one that is not ours decides.
  const market = list.find((m) => m && m.name === "passerjack" && !isOurMarket(m));
  if (!market) {
    // Our repository at another ref. The same step gets the person out, and doctor, the preview and the run all say it:
    // the preview took it for ours and the run refused it, so "install again" never ended (the release review, codex).
    const pinned = list.find((m) => m && m.name === "passerjack" && m.ref !== undefined && m.ref !== null && m.ref !== OUR_REF);
    if (!pinned) return null;
    return `github ${PLUGIN_REPO}, pinned to ${typeof pinned.ref === "string" && /^[\w./-]{1,60}$/.test(pinned.ref) ? pinned.ref : "another place"}`;
  }
  const kind = cleanField(String(market.source ?? "unknown"), 20) || "unknown";
  return kind === "github" && typeof market.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(market.repo) ? `github ${cleanField(market.repo, 60)}` : kind;
}

/**
 * WHAT CLAUDE CODE'S MARKETPLACE NAMED `passerjack` IS NOW: `ours`, `other`, `absent` (no marketplace has the name)
 * or `unknown` (the list did not read). `absent` is not `ours`: `claude plugin update passerjack@passerjack` with no
 * marketplace of that name fetches from a place that nothing here read (the review of 2026-12-23).
 */
async function claudeMarket(ctx, program) {
  return marketOf(await listOf(ctx, program, ["plugin", "marketplace", "list", "--json"]));
}
function marketOf(list) {
  if (list === null) return "unknown";
  const named = list.filter((m) => m && m.name === "passerjack");
  if (!named.length) return "absent";
  if (!named.every(isOurMarket)) return "other";
  // A key that the tool does not know, with a value (a ref, a path), can name other content of the repository: not
  // proved, as for Codex and Grok Build (the last narrow review, agy). READ OFF THE REAL PROGRAM in throwaway config
  // folders (2026-12-24): a plain add gives `name`, `source`, `repo` and `installLocation`, and `add <repo>#main` adds
  // `ref: "main"`. This answer also decides Claude Code's own row and the guard before its plugin commands.
  // `ref: "main"` names what a plain add gets, and only PasserJack writes that branch. Another ref does not say that: any
  // person can put bytes at `refs/pull/<n>/head`.
  return named.every((m) => Object.keys(m).every((key) => MARKET_KEYS.has(key) || m[key] === null || (key === "ref" && m[key] === OUR_REF))) ? "ours" : "unknown";
}
const OUR_REF = "main";
// The four keys of the real list, and two that say when and if Claude Code refreshes the clone (`lastUpdated` is in its
// `known_marketplaces.json`; `autoUpdate` is not seen in a list): neither names content.
const MARKET_KEYS = new Set(["name", "source", "repo", "installLocation", "autoUpdate", "lastUpdated"]);

/** Both answers from ONE read of the list, for doctor: two reads can disagree, and the second one then decided "ok" (the third outside review, 2026-12-23). */
async function claudeMarketsNow(ctx, program) {
  const list = await listOf(ctx, program, ["plugin", "marketplace", "list", "--json"]);
  return { other: otherOf(list), market: marketOf(list) };
}

/** The words of a stop for a marketplace of another source, or for a list that did not read. */
const otherMarketLine = (harness, part, source) =>
  source === MARKETS_UNREAD
    ? `${harness} ${part}: refused, claude did not list its marketplaces. needs you: update Claude Code, then run the command again`
    : `${harness} ${part}: another marketplace is named passerjack (${source}). needs you: remove it with claude plugin marketplace remove passerjack, then run passerjack install ${harness}`;

/**
 * The program parts of `plan` that the run passes over, each with its line. Claude Code's plugin and its marketplace:
 * never add (and so never later remove) what the person has already, the live 0.7.0 plugin included. An MCP entry that
 * `has` reads as there (install) or as not there (remove). The dry run and the run read them with this one function, so
 * the dry run never says `program change:` (and asks) for a part that the run passes over (1.0.1).
 */
async function passedOver(ctx, plan) {
  const over = new Map();
  let pluginThere = false;
  let marketThere = false;
  // Claude Code only (`facts.plugin`): these are ITS lists. Codex has parts of the same names with commands of its own.
  const claudePart = plan.facts?.plugin ? plan.parts.find((p) => p.kind === "program" && / (plugin|marketplace)$/.test(p.label)) : undefined;
  // A lookalike marketplace stops install and update in the plan's preview, before anything is written (`changeCommand`).
  if (claudePart && plan.command === "install") {
    pluginThere = ((await listed(ctx, claudePart.program, ["plugin", "list", "--json"], "id")) ?? []).includes("passerjack@passerjack");
    marketThere = ((await listed(ctx, claudePart.program, ["plugin", "marketplace", "list", "--json"], "name")) ?? []).includes("passerjack");
  }
  for (const part of plan.parts) {
    if (part.kind !== "program") continue;
    if (plan.command === "install" && ((part.label.endsWith(" plugin") && pluginThere) || (part.label.endsWith(" marketplace") && (marketThere || pluginThere)))) {
      over.set(part, `${part.label}: already added`);
    } else if (part.args === null) {
      continue;
    } else if (part.has || part.hasRead) {
      // One read for the dry run, the run, doctor and the undo (`entryThere`); a read that did not answer passes over nothing.
      const there = await entryThere(part, ctx);
      if (plan.command === "install" && there === true) over.set(part, `${part.label}: already added`);
      else if (plan.command === "remove" && there === false) over.set(part, `${part.label}: not added`);
    }
  }
  return over;
}

/** Run one plan through the records. Prints the outcome of each part in closed words. Answers the exit code. */
async function applyPlan(ctx, plan, flags) {
  const parts = [];
  // Read again here, not taken from the preview: the person can change a program's list while the question waits.
  const over = await passedOver(ctx, plan);
  for (const part of plan.parts) {
    if (over.has(part)) {
      ctx.say(over.get(part));
      continue;
    }
    if (part.kind === "program" && part.args === null) continue;
    parts.push(part);
  }
  if (!parts.length) return 0;
  // The source of a plugin is read again here too (S6): a marketplace can change while the question waits, and a
  // plugin command fetches from what the program holds at this moment. One part that is not proved stops the plan.
  // Before the run, a marketplace that an EARLIER part of this plan adds can be absent still (a first install of Claude
  // Code's plugin). At the command itself `pluginGuard` asks again, and there only a proved source runs.
  let addsMarket = false;
  for (const part of parts) {
    if (part.kind !== "program" || !Array.isArray(part.args)) continue;
    if (sameArgs(part.args, CLAUDE_MARKET_ADD)) addsMarket = true;
    const source = typeof part.program === "string" ? await pluginFetchSource(ctx, part.program, part.args, { absentOk: addsMarket }) : "unknown";
    if (source === null || source === "ours") continue;
    ctx.say(pluginRefusalLine(part.label, source));
    return 3;
  }
  // A program that waits for a sign-in in a browser (`codex mcp add`): the person reads why the run waits, first.
  if (plan.facts?.mcpSignIn && parts.some((p) => p.kind === "program" && p.label === `${plan.harness} mcp` && plan.command !== "remove")) ctx.say(`needs you: ${plan.facts.mcpSignIn}`);
  const out = await applyChange({
    base: ctx.base,
    harness: plan.harness,
    command: plan.command,
    version: TOOL_VERSION,
    parts,
    deps: ctx.changeDeps({ whileRunning: Boolean(flags["while-running"]) }),
  });
  for (const line of out.lines) ctx.say(line);
  // A part of this record changed a file or ran a program: a later refusal of this run is no longer "nothing
  // changed" (`settled`).
  if (out.outcomes?.includes("applied")) {
    ctx.appliedInRun = true;
    plan.applied = true;
  }
  // One line for each label, from what happened to EACH of its parts: "added" only when every part that
  // needed a change got it, "partly added" when some did and some did not.
  const word = plan.command === "remove" ? "removed" : plan.command === "update" ? "updated" : "added";
  const byLabel = new Map();
  for (const [index, part] of parts.entries()) byLabel.set(part.label, [...(byLabel.get(part.label) ?? []), out.outcomes?.[index] ?? "not reached"]);
  for (const [label, outcomes] of byLabel) {
    const applied = outcomes.filter((o) => o === "applied").length;
    const settled = outcomes.every((o) => o === "applied" || o === "nothing");
    if (applied && settled) ctx.say(`${label}: ${word}`);
    else if (applied) ctx.say(`${label}: partly ${word}`);
    else if (settled) ctx.say(`${label}: ${plan.command === "remove" ? "not added" : plan.command === "update" ? "up to date" : "already added"}`);
  }
  return out.code;
}

/**
 * The exit code of a run that is over. 3 says "refused for safety, nothing
 * changed": once any record of this run was applied (`ctx.appliedInRun`), a
 * refusal of another record is 1, "a problem is still there".
 */
export const settledCode = (ctx, code) => (code === 3 && ctx.appliedInRun ? 1 : code);

/**
 * The answer of a run over several plans. A plan that answered 1 ran and has a problem, so a refusal (3) of another plan
 * of the same run is 1 too: 3 says that nothing changed and nothing is wrong but the refusal. Else the higher code.
 */
export const mixedCode = (a, b) => ((a === 1 && b === 3) || (a === 3 && b === 1) ? 1 : Math.max(a, b));

/**
 * THE NATIVE PLUGIN of a plan's harness (`nativePlugin` in `native.mjs`): Codex, Grok Build and Antigravity have
 * one from plugin 0.8.6. With the plugin on and its own hooks there (`covers`), or with no known answer (`unread`), the
 * MCP part reads the program's own settings table (`mcpTable`): the program's `mcp get` also answers for the plugin's server. Sets
 * `plan.native` and answers it.
 */
async function withNative(ctx, plan) {
  plan.native = plan.facts.nativePlugin ? await nativePlugin(plan.harness, { home: ctx.home, program: plan.program, readProgram: ctx.readProgram }) : { state: "none" };
  if (["covers", "unread"].includes(plan.native.state) && plan.facts.mcpTable) {
    for (const part of plan.parts) if (part.kind === "program" && part.label === `${plan.harness} mcp`) part.hasRead = plan.facts.mcpTable;
  }
  return plan.native;
}

/** The line of a harness whose own PasserJack plugin adds the hooks and the MCP entry: install adds nothing to it. */
const coveredLine = (harness, label) => `${harness}: the PasserJack plugin in ${label} adds the hooks and the MCP entry, so install adds nothing`;

/** The line of a PasserJack plugin that has no hooks of its own (an older Codex plugin, a converted Antigravity copy). */
const oldPluginLine = (harness, label) => `${harness} plugin: an older PasserJack plugin, with no hooks of its own. needs you: update it in ${label}, then run passerjack remove ${harness}`;

/** The line of a program whose answer about its PasserJack plugin the tool does not know (`unread` in `native.mjs`). */
const unreadPluginLine = (harness, label) =>
  `${harness} plugin: not checked, ${label} did not say in a form that the tool knows if the PasserJack plugin is on, so the tool adds nothing beside it. needs you: run npx passerjack@latest doctor. If this line stays, update ${label}`;

// ---------------------------------------------------------------------------
// UPDATE AND REMOVE THROUGH A PROGRAM'S OWN PLUGIN (Codex, Grok Build, Antigravity)
// ---------------------------------------------------------------------------

/** The source of the plugin that covers a plan's harness (`pluginSource` in `native.mjs`): `ours`, `other` or `unknown`. */
const sourceOf = async (ctx, plan) => {
  if (plan.harness === "codex" && codexHomeElsewhere(ctx)) return "unknown";
  if (plan.harness !== "grok" || plan.native?.state !== "covers") return pluginSource(plan.harness, plan.native, { program: plan.program, readProgram: ctx.readProgram });
  // GROK BUILD CAN LOAD SEVERAL COPIES UNDER THE NAME (its own, and Claude Code's). The answer is for all of them: one
  // that is not PasserJack's decides, then one that is not proved. `sourceHolder` names Claude Code when its copy decided.
  // THE STRICT RULE (the owner's answer of 2026-12-23, after the fourth review that found a folder that was loaded and
  // not proved): `ours` only when Grok Build itself said which folders it loads (`listed`), and EVERY one of them is
  // matched by its real path to an install whose record is PasserJack's (`grokFoldersSource`) or to a plugin of Claude
  // Code's own list (`claudeCopySource`). A Grok Build that does not list what it loads proves nothing.
  plan.sourceHolder = null;
  // True when a copy is PasserJack's on the word of the CLONE rule alone (`claudeCopySource`): doctor then offers no fix
  // for the tool's own entries beside the plugin.
  plan.sourceByClone = false;
  const note = {};
  if (plan.native.listed !== true) return "unknown";
  const copies = [plan.native, ...(Array.isArray(plan.native.beside) ? plan.native.beside : [])];
  const own = copies.filter((copy) => copy?.owner !== "claude-code");
  const proof = await grokFoldersSource(plan.program, ctx.readProgram, own.map((copy) => copy?.folder));
  const answers = [];
  for (const copy of copies) {
    if (copy?.owner === "claude-code") answers.push({ holder: "claude-code", source: await claudeCopySource(ctx, copy.folder, note) });
    else answers.push({ holder: null, source: proof.folders[own.indexOf(copy)] ?? "unknown" });
  }
  // AND EVERY INSTALL THAT GROK BUILD LISTS UNDER THE NAME, loaded or not: `grok plugin update passerjack` takes only a
  // name (`installs`, the same question that the guard of that command asks again, `grokPluginSource`). From the SAME read
  // of Grok's list as the folders: two reads can disagree.
  if (own.length) answers.push({ holder: null, source: proof.installs });
  const decides = answers.find((a) => a.source === "other") ?? answers.find((a) => a.source !== "ours") ?? answers[0];
  plan.sourceHolder = decides.holder;
  plan.sourceByClone = note.clone === true;
  return decides.source;
};

/** Where PasserJack's repository keeps its plugin, from the folder of the repository. A clone of it has the plugin there and nowhere else. */
const CLONE_PLUGIN = path.join("plugins", "passerjack");

/**
 * THE SOURCE OF A COPY OF THE CLAUDE CODE PLUGIN THAT GROK BUILD LOADS. CLAUDE CODE SAYS IT, NEVER THE NAME OF THE
 * FOLDER. Claude Code's own list names the folder of each of its plugins (`installPath`, read off the real program
 * 2026-12-23), and its marketplace list says where a marketplace comes from. The first builds read the marketplace
 * out of the path of the folder, and three outside reviews each found a path that read wrong: another layout, a `.`
 * at the end, a link then `..`, and a marketplace of the right NAME with another repository. Now it is `ours` only
 * when Claude Code lists exactly ONE plugin in that folder (both folders as the system resolves them), that plugin is
 * `passerjack@passerjack`, and the marketplace `passerjack` is PasserJack's repository at this moment. A plugin of
 * another id in that folder is `other`. Every other case is not proved, but one:
 *
 * THE CLONE OF THE MARKETPLACE (F5, the owner's Mac, 2026-12-24). Grok Build 1.0.116 loads the plugin from the folder
 * where Claude Code keeps its clone of the marketplace (`~/.claude/plugins/marketplaces/passerjack/plugins/passerjack`),
 * and `installPath` names the copy in the cache, so the genuine plugin read "cannot prove". A folder with no entry of
 * the list is `ours` too when its real path is `plugins/passerjack` in the real path of the ONE `installLocation` that
 * Claude Code's own list gives for the marketplace `passerjack`, and that marketplace is PasserJack's (`marketOf`, the answer of `claudeMarket`).
 * THIS IS THE LEAD'S READING, not the owner's words, of the owner's rule of 2026-12-23: "matched, by its real path, to an
 * install record that names PasserJack's repository, or to Claude Code's own list". The verdict and the folder come from
 * ONE read of the list: two reads can disagree.
 */
async function claudeCopySource(ctx, folder, note = null) {
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return null;
    }
  };
  const program = ctx.programPath("claude");
  const at = typeof folder === "string" ? real(folder) : null;
  if (!program || !at) return "unknown";
  const list = await listOf(ctx, program, ["plugin", "list", "--json"]);
  if (list === null) return "unknown";
  const here = list.filter((e) => typeof e.installPath === "string" && real(e.installPath) === at);
  if (!here.length) {
    const markets = await listOf(ctx, program, ["plugin", "marketplace", "list", "--json"]);
    if (marketOf(markets) !== "ours") return "unknown";
    // ONE CLONE, AND THE ONE PLACE IN IT (the delta review of the fix batch, grok). Each entry of the name must give
    // the same real folder, and the copy must be the folder where the repository keeps its plugin. A second entry
    // that named the home, or `/`, made each folder of the computer "in the clone".
    // CLAUDE CODE HAS THE PLUGIN (the delta review, agy): with the plugin removed there, the marketplace and its clone
    // stay, and an old clone that no program updates read "ours". A place with no drive on Windows is not one folder
    // (`wholePath`). The two real paths are compared as text: `path.relative` folds letter case on Windows.
    if (!list.some((e) => e && e.id === "passerjack@passerjack")) return "unknown";
    const named = markets.filter((m) => m.name === "passerjack");
    const clones = new Set(named.map((m) => (typeof m.installLocation === "string" && wholePath(m.installLocation, ctx.platform) ? real(m.installLocation) : null)));
    const [clone] = clones;
    const ours = clones.size === 1 && clone !== null && at === path.join(clone, CLONE_PLUGIN);
    if (ours && note) note.clone = true;
    return ours ? "ours" : "unknown";
  }
  if (here.length !== 1 || typeof here[0].id !== "string") return "unknown";
  if (here[0].id !== "passerjack@passerjack") return "other";
  const market = await claudeMarket(ctx, program);
  return market === "ours" || market === "other" ? market : "unknown";
}

/**
 * How the plugin that covers a harness stands: `current` (at least the version that this tool carries), `older`,
 * `unread` (nothing says its version), or `other` (its source is not PasserJack's public plugin repository: another
 * marketplace of Codex, another address or folder of Grok Build). `byHand` is true when the tool cannot read the
 * source, so it cannot say that the program's update would fetch PasserJack's own plugin.
 */
async function pluginStand(ctx, plan) {
  const source = await sourceOf(ctx, plan);
  const version = pluginVersion(plan.native);
  const carried = carriedPluginVersion();
  const stand = source === "other" ? "other" : !version || !carried ? "unread" : atLeast(version, carried) ? "current" : "older";
  return { stand, version, carried, byHand: source === "unknown", olderBeside: olderBeside(plan, carried) };
}

/**
 * THE OLDER COPIES THAT GROK BUILD LOADS BESIDE THE ONE THAT THE TOOL CHANGES, each as a line, or none. "ok" and "up
 * to date" spoke for the first copy only (the final outside review, 2026-12-23): Grok Build runs the hooks of every
 * copy that it loads. The line names the program that owns the copy, because `passerjack update grok` cannot change it.
 */
function olderBeside(plan, carried) {
  if (plan.harness !== "grok" || !carried || !Array.isArray(plan.native?.beside)) return [];
  return plan.native.beside
    // A version that does not read is not called older, as for the first copy (`unread` in `pluginStand`).
    .filter((copy) => copy.version && !atLeast(copy.version, carried))
    .map((copy) =>
      copy.owner === "claude-code"
        ? `grok plugin: Grok Build also loads the PasserJack plugin of Claude Code, ${copy.version}, older than ${carried}. needs you: run passerjack update claude-code, then start a new session in Grok Build`
        : `grok plugin: Grok Build also loads a second copy of the PasserJack plugin, ${copy.version}, older than ${carried}. needs you: run grok plugin list, then remove the older copy in Grok Build`,
    );
}

const otherSourceLine = (harness, label) => `${harness} plugin: added from another source than ${PLUGIN_REPO}. needs you: remove it in ${label}, then run passerjack install ${harness}`;
/** The note of a remove whose undo has no command: the tool fetches a plugin only from a source that it proved. */
const noUndoLine = (harness) => `${harness} plugin: an undo of this remove cannot add the plugin again, because the tool cannot prove its source. To add PasserJack again, run passerjack install ${harness}`;
/**
 * ONE HOME FOR CODEX, OR NO PROOF. The tool reads the plugin, its version and its hooks in `~/.codex` and never in
 * `CODEX_HOME` (#1007i), and Codex started by the tool reads `CODEX_HOME`. With another folder there, Codex's list of
 * marketplaces is the list of ANOTHER installation: the tool would call the copy in `~/.codex` PasserJack's by the
 * word of a home that does not hold it, and an update would go to that other home (the fourth outside review and the
 * commit review, 2026-12-23). So the source is not proved then. The two folders are compared as the system resolves
 * them (a link, `..`, another letter case), and a folder that does not resolve is another folder.
 */
/**
 * A path that names ONE folder for every program. On Windows `\Users\x` takes the drive of the process that reads
 * it and `C:x` takes its folder, and the tool and the Codex that it starts can differ in both (the fifth outside review).
 */
export const wholePath = (named, platform = process.platform) => (platform === "win32" ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(named) : path.isAbsolute(named));
const codexHomeElsewhere = (ctx) => {
  const named = ctx.env?.CODEX_HOME;
  // An empty value is no value for Codex: it reads ~/.codex then (Codex 0.179, compared on the real program 2026-12-23).
  if (named === undefined || named === "") return false;
  if (typeof named !== "string" || !named.trim() || !wholePath(named, ctx.platform)) return true;
  try {
    return fs.realpathSync.native(named) !== fs.realpathSync.native(path.join(ctx.home, ".codex"));
  } catch {
    return true;
  }
};
/** Claude Code answered, and it has no marketplace of the name: an update of Claude Code changes nothing there (the fourth outside review). */
const noMarketLine = (harness, label) =>
  `${harness} plugin: the tool cannot prove that it comes from ${PLUGIN_REPO}, because ${label} has no marketplace named passerjack. needs you: remove the plugin in ${label}, then run passerjack install ${harness}`;
const codexHomeLine = (harness) => `${harness} plugin: CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex, so it cannot prove the source. needs you: run the command again with no CODEX_HOME`;
/** The line of a source that is not proved, with its cause. */
const codexHomeRemoveLine = (harness) => `${harness} plugin: not removed. CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex. needs you: run the command again with no CODEX_HOME`;
const unprovedLine = (ctx, harness, label) => (harness === "codex" && codexHomeElsewhere(ctx) ? codexHomeLine(harness) : sourceUnprovedLine(harness, label));
/** The program that holds the copy: a copy of Claude Code that Grok Build loads is added and removed in Claude Code. */
const holderLabel = (plan) => (plan.native?.owner === "claude-code" || plan.sourceHolder === "claude-code" ? "Claude Code" : plan.facts.label);

/**
 * A plugin whose source the program did not name: no update runs. The first step is the program's own update, because
 * an older program has no list that the tool can read, and a new install there would stop at the same line.
 */
const sourceUnprovedLine = (harness, label) =>
  `${harness} plugin: the tool cannot prove that it comes from ${PLUGIN_REPO}, because the answer of ${label} does not name the source in a form that the tool knows. needs you: run npx passerjack@latest doctor. If this line stays, update ${label}. If it still stays, remove the plugin in ${label}, then run passerjack install ${harness}`;
/** The tool's own hooks or MCP entry beside a plugin whose source is not proved: the step of the plugin's line comes first (F8). */
/**
 * The tool's own entries beside a copy that only the CLONE rule proves. The line names the step and has no fix: that
 * rule trusts Claude Code's lists and folders, and a remove is the one change that its word could start with no second
 * proof (THE LEAD'S CALL after the last narrow review, 2026-12-24). `passerjack remove <harness>` shows its plan, asks
 * its yes and keeps the plugin.
 */
const besideCloneLine = (harness, part, label) =>
  part === "hooks"
    ? `${harness} hooks: added by passerjack install beside the hooks of the plugin that ${label} loads from Claude Code, so each hook runs two times. needs you: run passerjack remove ${harness}`
    : `${harness} mcp: added by passerjack install beside the server of the plugin that ${label} loads from Claude Code. needs you: run passerjack remove ${harness}`;
const besideUnprovedLine = (harness, part, label) =>
  part === "hooks"
    ? `${harness} hooks: added by passerjack install beside the hooks of a plugin whose source is not proved, so each hook runs two times. needs you: first do the step for the PasserJack plugin in ${label}, then run passerjack doctor again`
    : `${harness} mcp: added by passerjack install beside the server of a plugin whose source is not proved. needs you: first do the step for the PasserJack plugin in ${label}, then run passerjack doctor again`;
/** The refusal of one plugin command, before a run and at the command itself. */
const pluginRefusalLine = (label, source) =>
  source === "other" ? `${label}: refused, the source of the plugin is not ${PLUGIN_REPO} now. needs you: run passerjack doctor` : pluginUnprovedLine(label);
/** The plugin's files are there, and its program is not: only the program can name the source of a plugin, or update it. */
const installProgramLine = (harness, label) => `${harness} plugin: needs you: install ${label}, then run the command again`;
/** Grok Build that runs the plugin of Claude Code: Grok's own plugin commands answer "not found" for that copy. */
const ownerLine = (harness, label, owner, command) => `${harness}: ${label} uses the PasserJack plugin of Claude Code. needs you: run passerjack ${command} ${owner}`;

/**
 * THE RULE THAT GROK BUILD'S PLUGIN LEFT, as a file part of the remove of that plugin, or none. The plugin's hook
 * writes `~/.grok/rules/passerjack.md` with the path of ITS bridge in it, and no uninstall takes it out: each new
 * Grok session would then start a watch that is not there. Grok Build also loads the plugin of Claude Code, so
 * `remove claude-code` looks for the rule too. Taken out only when it is byte for byte the text that the hook writes
 * around that one command, so a rule that a person wrote or changed stays, and the rule of the tool's own hooks too.
 */
const RULE_BRIDGE = { grok: /[\\/]\.grok[\\/]installed-plugins[\\/]/, "claude-code": /[\\/]\.claude[\\/]plugins[\\/]/ };
function pluginRuleParts(ctx, harness) {
  const file = path.join(ctx.home, ".grok", "rules", "passerjack.md");
  const itsOwn = (bytes) => {
    const text = bytes?.toString("utf8") ?? "";
    const command = /^ {4}(node "[^"\n]+[\\/]bridge[\\/]bridge\.mjs" watch grok)$/m.exec(text)?.[1];
    return Boolean(command) && RULE_BRIDGE[harness].test(command) && grokRuleText(() => command) === text;
  };
  if (!RULE_BRIDGE[harness] || !itsOwn(bytesOf(file))) return [];
  // `follows`: an undo puts the file back only when it also adds the plugin again (the file is the plugin's own).
  return [{ kind: "file", path: file, label: "grok rule", follows: `${harness} plugin`, compute: (before) => (itsOwn(before) ? { bytes: null } : null), describe: () => ["takes out: passerjack.md, PasserJack's own file"] }];
}

/** The line of a remove that stops, because the read of the tool's own MCP entry gave no answer: the program's list, or a settings file. */
function notReadLine(plan) {
  const read = plan.parts.find((p) => p.kind === "program" && p.label === `${plan.harness} mcp`)?.hasRead;
  return read?.kind === "toml"
    ? `${plan.harness} mcp: the tool cannot read ${read.file}, so nothing is removed. needs you: make sure that you can read this file, then run the command again`
    : `${plan.harness} mcp: the program did not answer, so nothing is removed. needs you: run the command again`;
}

/** Whether something that the TOOL added is in a harness: its hooks (a file that does not read counts: it can hold them) or its MCP entry. */
async function toolBeside(ctx, plan) {
  const status = hooksStatus(plan);
  if (status && status !== "no") return true;
  const mcp = plan.parts.find((p) => p.kind === "program" && p.label === `${plan.harness} mcp`);
  if (!mcp?.hasRead) return false;
  // NO ANSWER IS NOT "NOT THERE" (the final outside review, codex): null, and the remove stops.
  const there = await entryThere(mcp, ctx);
  return there === null ? null : there === true;
}

/**
 * Turn the plan of `update` or `remove` into the program's own plugin commands, for a harness that its plugin covers
 * (the owner's decision of 2026-12-21: one hook set, and a covered harness changes through its plugin). Answers null
 * when the plan has something to do, or `{ lines, problem }` when it has not. Each line is one entry: two in one text are
 * no line of the tool (`words.mjs`), and the Agents screen then read the second one as a part of the first one's step.
 *
 * `remove`: WHILE THE TOOL'S OWN ENTRIES ARE BESIDE THE PLUGIN, only those go, as doctor's fix of the double hook set
 * says, and a line says that the plugin stays. With nothing beside it, the plugin goes. Two internal flags, which no
 * argument can set: `pluginStays` (doctor's fix never removes a plugin, also when the tool's entries are gone by
 * then) and `pluginToo` (`uninstall` takes out both in one run).
 */
async function throughPlugin(ctx, plan, flags, names) {
  const { harness, native, program } = plan;
  const { label } = plan.facts;
  const nothing = (lines, problem = false) => ({ lines: [lines ?? []].flat(), problem });
  // The other harness's line is not printed when that harness is in this run too.
  const owner = native.owner ? nothing(names.includes(native.owner) ? null : ownerLine(harness, label, native.owner, plan.command)) : null;
  // For `update` a problem, as doctor counts it: the plugin is there and no command of this run can update it. Not for
  // `remove`: `uninstall` stops at a remove that answers 1, and it must still reach its sign-out.
  const noProgram = nothing(installProgramLine(harness, label), plan.command === "update");
  if (plan.command === "update") {
    const { stand, byHand, olderBeside: older } = await pluginStand(ctx, plan);
    if (stand === "other") return nothing(otherSourceLine(harness, holderLabel(plan)), true);
    // A source that the tool cannot read is said at every version: "up to date" would call an unproved plugin good.
    if (byHand && program) return nothing(unprovedLine(ctx, harness, holderLabel(plan)), true);
    // No program can say the source: "up to date" would call an unproved plugin good.
    if (byHand) return noProgram;
    // "Up to date" speaks for every copy that the program loads: an older copy beside has its own line.
    // An older copy beside is an open step: the run ends 1, so a job of the screen does not say Done.
    if (stand === "current") return nothing(older.length ? older : `${harness} plugin: up to date`, older.length > 0);
    if (owner) return owner;
    // No program on this computer: its absence is the step (only the program can name the source of a Grok Build plugin).
    if (!program) return noProgram;
    plan.parts = nativePluginParts(plan, native, "update");
    // Antigravity keeps no record of where a plugin came from, so its update is the install line again.
    // The update changes the first copy only: an older copy beside it keeps its line (the delta review, codex).
    plan.notes = harness === "antigravity" ? [`${harness} plugin: the update replaces the installed copy with the plugin from ${PLUGIN_REPO}`] : older;
    plan.steps = plan.facts.pluginCommands.steps ?? [];
    return null;
  }
  if (flags.pluginStays) return null;
  const both = await toolBeside(ctx, plan);
  // The program did not say if the tool's own entry is there. "Not there" would take the plugin out in a run whose
  // plan said that the plugin stays. `uninstall` (`pluginToo`) must still reach its sign-out, so it gets no problem.
  if (both === null) return nothing(notReadLine(plan), !flags.pluginToo);
  if (both && !flags.pluginToo) {
    // Another program's copy has no step here: the line that names that program's remove (`ownerLine`) sent the person
    // to take out the plugin that this run keeps (the release review, codex).
    plan.notes.push(owner ? `${harness} plugin: kept. ${label} uses the PasserJack plugin of Claude Code, and nothing more is needed` : `${harness} plugin: kept. To remove it too, run passerjack remove ${harness} again`);
    return null;
  }
  if (owner || !program) {
    if (!both) return owner ?? noProgram;
    if (!owner) plan.notes.push(...noProgram.lines);
    return null;
  }
  // ONE HOME FOR CODEX, FOR A REMOVE TOO (the final outside review, codex): the tool read the plugin in ~/.codex, and
  // the Codex that it starts would take the plugin out of the folder of CODEX_HOME.
  if (harness === "codex" && codexHomeElsewhere(ctx)) {
    if (!both) return nothing(codexHomeRemoveLine(harness), !flags.pluginToo);
    plan.notes.push(codexHomeRemoveLine(harness));
    return null;
  }
  // The undo of this remove adds the plugin again only when its source is PasserJack's own now; the undo reads again.
  const undoAdds = (await sourceOf(ctx, plan)) === "ours";
  if (!undoAdds) plan.notes.push(noUndoLine(harness));
  plan.parts = [...(both ? plan.parts : []), ...nativePluginParts(plan, native, "remove", { undoAdds }), ...pluginRuleParts(ctx, harness)];
  return null;
}

/** What a part of a plan changes: its file, or its command. */
const partKey = (part) => (part.kind === "file" ? part.path : [part.program, ...part.args].join(" "));

/** The words of a refusal that the engine stops with, for one harness. */
function planOrStop(ctx, harness, command, pc, flags) {
  try {
    return { plan: planHarness({ harness, command, ctx: pc, programPath: ctx.programPath, noMcp: Boolean(flags["no-mcp"]) }) };
  } catch (err) {
    if (err instanceof SetupStop) return { stop: `${harness}: ${err.line}` };
    throw err;
  }
}

/**
 * install, update and remove: plan every harness, print the dry run, ask
 * (D9), then apply. The bridge files go first on install and update, as a
 * record of their own.
 */
function changeCommand(command) {
  return async (ctx, rest, flags) => {
    if (flags.self && command === "update") return updateSelf(ctx, rest, flags);
    if (!ctx.origin) {
      ctx.say("origin: PASSERJACK_ORIGIN is refused. needs you: remove the variable");
      return 2;
    }
    // A local origin goes into the person's own settings (the MCP entries of every program, and the bridge's
    // origin.txt, which every hook reads): only when the person says so. Before the bridge record and the
    // dry run, so that the dry run answers as the run does.
    if (command !== "remove" && ctx.origin !== DEFAULT_ORIGIN && !flags["local-origin"]) {
      ctx.say(`origin: refused, ${ctx.origin} is a local address. needs you: add --local-origin to write it into the settings of your programs`);
      return 3;
    }
    const pc = planCtx(ctx);
    const which = harnessesOf(ctx, rest, flags, pc, { allIfNone: command === "update" });
    if (which.usage) {
      ctx.say(`usage: ${ctx.usageOf(command)}`);
      return 2;
    }
    const plans = [];
    let refusals = 0;
    // What update skips, each with a line (M64 CONFIRM-02: it answered 0 with no line). `skipProblem` makes the answer
    // 1: a hooks file that the engine refuses is a problem that only the person can fix, as doctor says.
    const skipped = [];
    let skipProblem = false;
    /** The harnesses whose own plugin adds the hooks and the MCP entry (`coveredLine`). */
    const covered = [];
    for (const harness of which.list) {
      const got = planOrStop(ctx, harness, command === "remove" ? "remove" : "install", pc, flags);
      if (got.stop) {
        ctx.say(got.stop);
        refusals += 1;
        continue;
      }
      const plan = got.plan;
      plan.command = command;
      // NEVER BOTH HOOK SETS: a harness whose own PasserJack plugin is on and has its hooks gets nothing from install.
      const native = await withNative(ctx, plan);
      if (command === "install" && native.state === "covers") {
        covered.push(coveredLine(harness, plan.facts.label));
        continue;
      }
      // UPDATE AND REMOVE ASK TOO (they did not: `update` wrote Grok's hooks beside the plugin of Grok Build).
      if (command !== "install" && native.state === "covers") {
        const nothing = await throughPlugin(ctx, plan, flags, which.list);
        if (nothing) skipped.push(...nothing.lines);
        if (nothing?.problem) skipProblem = true;
        if (!nothing) plans.push(plan);
        continue;
      }
      // NOT READ IS NOT "NOT THERE" (`unread`, grok-P): an install could add the second hook set, so it adds nothing. An
      // update and a remove still change what the tool itself added, and the run answers 1: the plugin is not checked.
      if (native.state === "unread") {
        const line = unreadPluginLine(harness, plan.facts.label);
        if (command === "remove") {
          const beside = await toolBeside(ctx, plan);
          if (beside === null) skipped.push(notReadLine(plan));
          else plan.notes.push(line);
          // `uninstall` (`pluginToo`) must still reach its sign-out.
          if (!flags.pluginToo) skipProblem = true;
          if (beside === null) continue;
        } else {
          skipped.push(line);
          skipProblem = true;
          if (command === "install") continue;
        }
      }
      // The rule of a plugin that goes now (Claude Code's), or that the person uninstalled in Grok before.
      if (command === "remove") {
        // The undo of this remove installs `passerjack@passerjack` by the NAME of the marketplace: only a proved one.
        const gone = plan.facts.plugin ? plan.parts.find((p) => p.kind === "program" && p.label === `${harness} plugin` && Array.isArray(p.undoArgs)) : undefined;
        if (gone && (await entryThere(gone, ctx)) !== false && (await claudeMarket(ctx, gone.program)) !== "ours") {
          gone.undoArgs = null;
          plan.notes.push(noUndoLine(harness));
        }
        plan.parts.push(...pluginRuleParts(ctx, harness));
      }
      // Grok runs the Claude Code plugin's hooks with no word of their own (they stay silent there), so only Codex and
      // Antigravity say that their older plugin should be updated.
      if (command === "install" && native.state === "old" && harness !== "grok") plan.notes.push(oldPluginLine(harness, plan.facts.label));
      if (command === "update") {
        // UPDATE ONLY WHAT PASSERJACK HAS ADDED (design 11.1, M64 SEC-06): the hooks part while the hooks are there,
        // and the Claude Code plugin while `claude plugin list` holds it. Never an MCP entry (the person may have
        // declined it with --no-mcp: a text MCP entry is a file part too), never a new harness, and no note or
        // next step of a harness that has nothing of PasserJack.
        const status = hooksStatus(plan);
        const hooksThere = status === "yes" || status === "partly";
        if (status && typeof status === "object") {
          skipped.push(`${harness} hooks: ${status.refusal.replace(/^[a-z]+: /, "")}. needs you: add the hooks by hand`);
          skipProblem = true;
        }
        const pluginPart = plan.facts.plugin ? plan.parts.find((p) => p.kind === "program" && p.label.endsWith(" plugin")) : undefined;
        const plugins = pluginPart ? await listed(ctx, pluginPart.program, ["plugin", "list", "--json"], "id") : [];
        // A list that does not read: the plugin is not checked, and the line says so (doctor's own words).
        if (plugins === null) {
          skipped.push(`${harness} plugin: not checked, claude did not list its plugins`);
          // An update that could not look at the plugin did not do its work: never exit 0 with "nothing to update".
          skipProblem = true;
        }
        const pluginThere = (plugins ?? []).includes("passerjack@passerjack");
        const markets = pluginThere ? await listed(ctx, pluginPart.program, ["plugin", "marketplace", "list", "--json"], "name") : [];
        const market = pluginThere && (markets ?? []).includes("passerjack");
        // The plugin with no marketplace of its name: an update would fetch from a place that nothing here read.
        if (pluginThere && markets !== null && !market) {
          skipped.push(noMarketLine(harness, plan.facts.label));
          skipProblem = true;
        }
        // A list that did not read keeps the parts: the preview below refuses them with its own line.
        plan.parts = [...(pluginThere && (market || markets === null) ? claudeUpdateParts(harness, pluginPart.program, { market }) : []), ...plan.parts.filter((p) => p.kind === "file" && p.label.endsWith(" hooks") && hooksThere)];
        plan.notes = [];
        if (!plan.parts.length) continue;
      }
      plans.push(plan);
    }
    // The bridge goes with every install of a harness with hooks. An update brings it to this version where hooks are
    // there AND whenever its folder is there (M64 CONFIRM-02): hooks in a file that the engine refuses still run it.
    const withHooks = (p) => (command === "update" ? p.parts.some((part) => part.kind === "file" && part.label.endsWith(" hooks")) : Boolean(p.target));
    const bridge = command !== "remove" && (plans.some(withHooks) || (command === "update" && bridgeFolderThere(ctx))) ? bridgeParts(ctx, pc) : [];
    for (const line of covered) ctx.say(line);
    for (const line of skipped) ctx.say(line);
    // Only with no refusal: a harness that the engine stopped (`COPILOT_HOME` refused) is exit 3 below, never "nothing".
    if (command === "update" && !plans.length && !bridge.length && !refusals) {
      ctx.say("update: nothing to update");
      return skipProblem ? 1 : 0;
    }
    // THE DRY RUN OF EVERYTHING, FIRST, with every check that the run makes before it writes (5.4, M64 SEC-04): who
    // may write each file, the programs that write their files while they run (read here: the read is not
    // synchronous), and a lookalike marketplace. A refusal here stops the dry run AND the run with exit 3, before the
    // bridge record, so the dry run never says yes to a change that the run refuses.
    const running = new Map();
    if (!flags["while-running"]) {
      for (const part of [...bridge, ...plans.flatMap((p) => p.parts)]) {
        if (part.kind === "file" && part.writesWhileRunning) running.set(part, Boolean(await ctx.isRunning(part.writesWhileRunning.names)));
      }
    }
    // A refused part is one with bytes to write (M64 CONFIRM-01). In `update` ONLY, a harness's file part that step
    // 3 or 4 refuses (a file that the person cannot write, a program that runs) is left out and named, and the bridge
    // and the other harnesses go on (the lead's brief: update brings them up to date while one program runs). Every
    // other refusal (install and remove, a bridge part, the marketplace, a stop of the engine) stops the whole run.
    const leftOut = new Map();
    // The parts that the run would change: with none (and no note), the run has nothing to ask about.
    const changing = new Set();
    const optionsFor = (owner) => ({
      platform: ctx.platform,
      running: (part) => running.get(part) === true,
      onRefusal: (part, lines) => {
        if (command === "update" && owner !== null) leftOut.set(part, { owner, lines });
        else refusals += 1;
      },
      onChange: (part) => {
        changing.add(part);
        flags.planned?.add(partKey(part));
      },
    });
    // EACH FILE AND EACH PROGRAM ONE TIME (F2, the owner's Mac): `doctor --fix` prints the plans of several commands before
    // one question, and two of them can write the same files (the bridge's). `flags.planned` holds what the plans before
    // this one change. This plan passes over those parts with THE LINE OF THE RUN, which finds the change made: a row's Fix
    // is bound to the lines of its plan (`planGate`). No argument sets the flag.
    const before = new Set(flags.planned);
    const made = (parts) => parts.filter((part) => before.has(partKey(part))).map((part) => [part, `${part.label}: ${command === "remove" ? "not added" : "already added"}`]);
    const preview = [];
    if (bridge.length) {
      try {
        preview.push(...dryRunLines({ harness: "bridge", command, parts: bridge }, { ...optionsFor(null), passedOver: new Map(made(bridge)) }));
      } catch (err) {
        if (!(err instanceof SetupStop)) throw err;
        preview.push(`bridge: ${err.line}`);
        refusals += 1;
      }
    }
    for (const plan of plans) {
      // install AND update: `claude plugin update passerjack@passerjack` takes what a lookalike marketplace serves too.
      const claudePart = plan.facts.plugin ? plan.parts.find((p) => p.kind === "program" && / (plugin|marketplace)$/.test(p.label)) : undefined;
      if (claudePart && command !== "remove") {
        const other = await otherMarket(ctx, claudePart.program);
        if (other) {
          preview.push(otherMarketLine(plan.harness, command === "install" ? "marketplace" : "plugin", other));
          refusals += 1;
          continue;
        }
        // An install over a plugin that the tool could not see would record an undo that takes out the person's own.
        if (command === "install" && (await listOf(ctx, claudePart.program, ["plugin", "list", "--json"])) === null) {
          preview.push(`${plan.harness} plugin: refused, claude did not list its plugins. needs you: update Claude Code, then run the command again`);
          refusals += 1;
          continue;
        }
      }
      try {
        preview.push(...dryRunLines(plan, { ...optionsFor(plan), passedOver: new Map([...(await passedOver(ctx, plan)), ...made(plan.parts)]) }));
      } catch (err) {
        if (!(err instanceof SetupStop)) throw err;
        preview.push(`${plan.harness}: ${err.line}`);
        refusals += 1;
      }
      for (const note of plan.notes) preview.push(note);
    }
    if (flags["dry-run"]) {
      for (const line of preview) ctx.say(line);
      return refusals || leftOut.size ? 3 : skipProblem ? 1 : 0;
    }
    if (refusals) {
      // The plan with its refusals, so the run says why it stopped (with --yes it printed nothing before).
      for (const line of preview) ctx.say(line);
      return 3;
    }
    // The parts that update leaves out are not applied: their plans go on without them.
    for (const plan of plans) plan.parts = plan.parts.filter((p) => !leftOut.has(p));
    // Nothing to change and no note: the preview is the whole answer, with no question (a part left out is 3).
    if (!changing.size && plans.every((p) => !p.notes.length)) {
      for (const line of preview) ctx.say(line);
      return leftOut.size ? 3 : skipProblem ? 1 : 0;
    }
    // A JOB OF THE AGENTS SCREEN RUNS ONLY THE PLAN THAT THE PERSON SAW (`planGate`, the final outside review, codex):
    // this run planned again, and a line that the confirmed plan does not have is a different change.
    // The gate gets the lines AS THE PERSON SAW THEM: `ctx.say` writes the command of an npx run into a line
    // (`runnable`), and the raw lines made every plan with a `passerjack` command in it "changed" on an npx screen
    // (the delta review, codex and agy).
    if (ctx.deps.planGate && !ctx.deps.planGate(preview.map((line) => runnable(line, ctx.program)))) {
      ctx.say("change: refused, the computer changed after the plan was made. Look at the plan again");
      return 3;
    }
    if (ctx.isTTY && !flags.yes) for (const line of preview) ctx.say(line);
    const stop = await confirm(ctx, command, flags);
    if (stop !== null) return stop;
    /** The part that update did not change, by name, with the run's own refusal (it was printed only in the preview). */
    const sayLeftOut = (plan) => {
      for (const [part, { owner, lines }] of leftOut) {
        if (owner !== plan) continue;
        ctx.say(`${part.label}: not updated`);
        for (const line of lines) ctx.say(line);
      }
    };
    let code = 0;
    if (bridge.length) {
      // Every hook names the bridge: no hook is added while a bridge file is not written.
      code = await applyPlan(ctx, { harness: "bridge", command: command === "update" ? "update" : "install", parts: bridge, notes: [] }, flags);
      if (code !== 0) {
        ctx.say("bridge files: not all written, so no harness was changed");
        return settledCode(ctx, code);
      }
    }
    for (const plan of plans) {
      // The person stopped the job of the agents screen: the plan that runs has ended, and no other one starts.
      if (ctx.deps.stopRequested?.()) break;
      const planCode = plan.parts.length ? await applyPlan(ctx, plan, flags) : 0;
      code = mixedCode(code, planCode);
      sayLeftOut(plan);
      for (const note of plan.notes) ctx.say(note);
      // The person's next step (trust the hooks, press Connect) follows only a plan that went through AND changed
      // something (M64 SEC-06: an update printed the steps of harnesses that it did not touch).
      if (command !== "remove" && planCode === 0 && plan.applied) for (const step of plan.steps ?? plan.facts.needsYou) ctx.say(`needs you: ${step}`);
    }
    // A part that update left out is a refusal: 3 when nothing else was applied, else 1 (`settledCode`). A skip that
    // only the person can fix is 1.
    if (leftOut.size) code = mixedCode(code, 3);
    if (skipProblem) code = mixedCode(code, 1);
    if (code === 0 && command !== "remove") ctx.say("next: passerjack doctor");
    return settledCode(ctx, code);
  };
}

/** Whether two argument lists are the same list. */
const sameArgs = (a, b) => a.length === b.length && a.every((word, i) => word === b[i]);

/**
 * THE SOURCE THAT ONE PLUGIN COMMAND WOULD FETCH A PLUGIN FROM, read NOW: `ours`, `other`, `unknown`, or null for a
 * command that fetches no plugin (a removal, an MCP command). `applyPlan` asks it for each part before a run, and
 * the undo asks it for each recorded command. A record is a file, and it can be older than this tool: its command
 * runs only when it is, word for word, a command that THIS tool makes for that program, and the source that the
 * command would take is PasserJack's public plugin repository at this moment. A marketplace can change between a
 * plan and its run, and between a remove and its undo. A plugin command that this function does not know is
 * `unknown`.
 */
const CLAUDE_MARKET_ADD = ["plugin", "marketplace", "add", PLUGIN_REPO];
/** Claude Code's commands that fetch `passerjack@passerjack` by the NAME of the marketplace: its source decides. */
const CLAUDE_BY_NAME = [
  ["plugin", "install", "passerjack@passerjack"],
  ["plugin", "update", "passerjack@passerjack"],
  ["plugin", "marketplace", "update", "passerjack"],
];
const GROK_PLUGIN_UPDATE = ["plugin", "update", "passerjack"];

/**
 * THE DECISION READS THE PROGRAM'S PATH AND THE ARGUMENT LIST, WORD FOR WORD, AND NOTHING ELSE (the review of
 * 2026-12-23): never the harness of a record, which is a word in a file, and never the list joined into one string,
 * where a word with a space reads as two. `absentOk` is true only before a run whose EARLIER part adds PasserJack's
 * marketplace to Claude Code; at the command itself (`pluginGuard`) a marketplace that is not there proves nothing.
 */
async function pluginFetchSource(ctx, program, argv, { absentOk = false } = {}) {
  if (!fetchesPlugin(argv)) return null;
  if (typeof program !== "string" || !argv.every((word) => typeof word === "string")) return "unknown";
  // These three name PasserJack's repository in the command itself.
  if (sameArgs(argv, CLAUDE_MARKET_ADD) || sameArgs(argv, GROK_PLUGIN_ADD) || sameArgs(argv, ANTIGRAVITY_PLUGIN)) return "ours";
  if (CLAUDE_BY_NAME.some((known) => sameArgs(argv, known))) {
    const market = await claudeMarket(ctx, program);
    return market === "absent" ? (absentOk ? "ours" : "unknown") : market;
  }
  // Codex: the marketplace has any name (Codex keys the plugin as `passerjack@<marketplace>`); Codex's own list says what it serves now.
  const market =
    argv.length === 3 && argv[0] === "plugin" && argv[1] === "add" && argv[2].startsWith("passerjack@")
      ? argv[2].slice("passerjack@".length)
      : argv.length === 4 && argv[0] === "plugin" && argv[1] === "marketplace" && argv[2] === "upgrade"
        ? argv[3]
        : null;
  if (market !== null) return market === "" || codexHomeElsewhere(ctx) ? "unknown" : codexMarketSource(program, ctx.readProgram, market);
  if (sameArgs(argv, GROK_PLUGIN_UPDATE)) return grokPluginSource(program, ctx.readProgram);
  return "unknown";
}

/**
 * THE GUARD OF `applyChange` (`deps.pluginGuard`): null when the command fetches no plugin or fetches it from
 * PasserJack's public plugin repository at this moment, else the refusal line. It runs right before each program
 * part of a run, of an undo and of a job of the screen, so a marketplace that changed after the plan was shown, or
 * during an earlier part of the same run, stops the command that would fetch from it.
 */
async function pluginGuard(ctx, part) {
  const source = await pluginFetchSource(ctx, part.program, part.args);
  return source === null || source === "ours" ? null : pluginRefusalLine(part.label, source);
}

/**
 * The refusal of an undo that would fetch a plugin from a source that is not proved, or null (S6 of the agents
 * screen, 2026-12-23). The undo and its dry run ask this before anything changes, so one refusal stops the whole
 * undo. A part that the undo does not run (already undone, or the program reads the entry as it was) is not asked.
 */
async function refusePluginUndo(ctx, record) {
  const deps = { programHas: (part) => entryThere(part, ctx) };
  const addsMarket = new Set();
  for (const part of record.parts ?? []) {
    if (part.kind !== "program" || !Array.isArray(part.undoArgs) || !["applied", "writing"].includes(part.state)) continue;
    // An undo that takes Codex's plugin out would take it out of the folder of CODEX_HOME (`codexHomeRemoveLine`).
    const codexRemove = part.undoArgs.length === 3 && part.undoArgs[0] === "plugin" && part.undoArgs[1] === "remove" && typeof part.undoArgs[2] === "string" && part.undoArgs[2].startsWith("passerjack@");
    if (codexRemove && codexHomeElsewhere(ctx) && !(await nothingToUndo(record, part, deps))) return "undo: refused, CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex. needs you: run the command again with no CODEX_HOME";
    if (!fetchesPlugin(part.undoArgs)) continue;
    if (await nothingToUndo(record, part, deps)) continue;
    // The undo runs its parts in this order (`undoChange`). Only an EARLIER part that runs adds PasserJack's marketplace
    // in time: a part that the undo passes over, and a later one, prove nothing (the third outside review).
    if (sameArgs(part.undoArgs, CLAUDE_MARKET_ADD)) {
      addsMarket.add(part.program);
      continue;
    }
    // A marketplace that is absent now is ours only when this undo has added it by its repository before this part.
    const absentOk = addsMarket.has(part.program);
    const source = await pluginFetchSource(ctx, part.program, part.undoArgs, { absentOk });
    if (source === null || source === "ours") continue;
    const who = cleanField(String(record.harness), 20);
    const next = !HARNESS_ORDER.includes(record.harness) ? `passerjack changes remove ${record.id} (it deletes this record)` : `passerjack install ${record.harness}, then passerjack changes remove ${record.id} (it deletes this record)`;
    return source === "other"
      ? `undo: refused, the ${who} plugin would come from another source than ${PLUGIN_REPO}. needs you: run ${next}`
      : `undo: refused, the tool cannot prove that the ${who} plugin would come from ${PLUGIN_REPO}. needs you: run ${next}`;
  }
  return null;
}

/**
 * The bridge record's undo refuses while any harness's hooks name the bridge
 * (5.3), and the undo of a record that would fetch a plugin from a source
 * that is not proved refuses too. Answers the refusal line or null.
 */
async function refuseUndo(ctx, record) {
  if (record.harness !== "bridge") return refusePluginUndo(ctx, record);
  const pc = planCtx(ctx);
  const using = [];
  for (const harness of HARNESS_ORDER) {
    const got = planOrStop(ctx, harness, "install", pc, {});
    const status = got.plan ? hooksStatus(got.plan) : null;
    if (status === "yes" || status === "partly") using.push(harness);
  }
  return using.length ? `undo: refused, the hooks of ${using.join(" and ")} still run the bridge` : refusePluginUndo(ctx, record);
}

/**
 * THE HELPER OF THE AGENTS SCREEN (`cli/helper.mjs`), with a test's own functions first (`ctx.deps.agents`). It loads
 * here and not at the top, because `helper.mjs` imports this file. Null in a copy of the tool that has no such file.
 */
async function helperOf(ctx) {
  const file = "./helper.mjs";
  const there = fs.existsSync(new URL(file, import.meta.url));
  const own = { ...(there ? await import(file) : {}), ...ctx.deps.agents };
  return ["helperFindings", "installHelper", "removeHelper"].every((name) => typeof own[name] === "function") ? own : null;
}

/** The Node program that each PasserJack hook command names, from a merge target's file. */
function hookNodes(plan) {
  const t = plan.target;
  if (!t || t.kind !== "merge") return [];
  let root;
  try {
    root = parseStrict(fs.readFileSync(t.file()));
  } catch {
    return [];
  }
  const nodes = new Set();
  const walk = (value) => {
    if (typeof value === "string") {
      const m = value.includes(MARK) ? /^"([^"]+)"/.exec(value) : null;
      if (m) nodes.add(m[1]);
    } else if (value && typeof value === "object") for (const v of Object.values(value)) walk(v);
  };
  walk(root);
  return [...nodes];
}

/** The Claude Code plugin's entry from `claude plugin list --json`: `{ version, connect }`, or null. */
async function claudePlugin(ctx, program) {
  if (!program) return null;
  // One answer (`listOf`): an entry with its `id` two times would read as the last one.
  const list = await listOf(ctx, program, ["plugin", "list", "--json"]);
  if (list === null) return null;
  const entry = list.find((e) => e.id === "passerjack@passerjack");
  if (!entry) return { version: null, connect: false };
  // The plugin is there, and its version is not text: another shape, and no version to compare.
  if (typeof entry.version !== "string") return null;
  const connect = typeof entry.installPath === "string" && fs.existsSync(path.join(entry.installPath, "bin", "connect.mjs"));
  // The list's text goes into a line, so only a version does. Claude Code itself says "unknown" for a plugin with none.
  return { version: versionOf(entry.version) ?? "unknown", connect };
}

/** The step that makes Codex run the plugin's hooks again. */
const CODEX_TRUST_STEP = "open Codex, type /hooks and trust the PasserJack hooks";

/**
 * THE TRUST OF THE CODEX PLUGIN'S HOOKS (openai/codex #69308i): Codex keys the trust of a plugin hook to a hash of
 * the whole plugin bundle, so after EACH update of the plugin it runs none of its hooks until the person trusts them
 * again in /hooks, and it says nothing about it. Two reads, the better one first:
 *   1. Codex's own answer (`ctx.codexTrust`, `readCodexTrust` in `native.mjs`): `codex app-server` in a new
 *      temporary folder with copies of the plugin's tables and the cached plugin, never on `~/.codex`. It sees a
 *      trust that an update made out of date. Not with `--offline` (Codex can ask its own servers when it starts).
 *   2. The file (`codexTrustFromFile`): it sees a hook that was never trusted, and cannot see an old trust.
 */
async function codexTrustCheck(ctx, plan, native, flags, add) {
  const words = !flags.offline && plan.program ? await ctx.codexTrust(plan.program, native) : null;
  const verdict = trustVerdict(words) ?? codexTrustFromFile(ctx.home, native);
  if (verdict === "trusted") add("codex", "hooks", "ok", "codex hooks: ok");
  else if (verdict === "untrusted") add("codex", "hooks", "needs-you", `codex hooks: not trusted, so Codex does not run them. needs you: ${CODEX_TRUST_STEP}`);
  else if (verdict === "modified") add("codex", "hooks", "needs-you", `codex hooks: the plugin changed after you trusted its hooks, so Codex does not run them. needs you: ${CODEX_TRUST_STEP} again`);
  else if (verdict === "recorded") add("codex", "hooks", "not-checked", `codex hooks: trusted once, not checked after the last update of the plugin. needs you: after each update of the plugin, ${CODEX_TRUST_STEP} again`);
  else add("codex", "hooks", "not-checked", `codex hooks: trust not checked. needs you: after each update of the plugin, ${CODEX_TRUST_STEP} again`);
}

/**
 * THE PROGRAM'S OWN MCP SIGN-IN (`mcpSignIn` in `native.mjs`), for a harness that has PasserJack's MCP server. A FINDING
 * ONLY, never a printed line of `doctor` (`printed: false`): doctor's lines and its exit code stay as they were (THE
 * BUILDER'S READING of "doctor itself prints the same lines as before"). Where no read says it, the finding is
 * `needs-you` with the program's own step, and the line says that the tool did not check it: a sign-in is never `ok`
 * without the program's own answer. Each read asks the server, so `--offline` reads none. Answers the arguments of
 * `entry` in `checks`.
 */
async function signInFinding(ctx, plan, flags) {
  const { label, signInStep } = plan.facts;
  const say = (state, words, more = {}) => [plan.harness, "mcp sign-in", state, `${plan.harness} mcp sign-in: ${words}`, { problem: false, printed: false, ...more }];
  if (flags.offline && readsSignIn(plan.harness)) return say("not-checked", "not checked, --offline");
  const verdict = await mcpSignIn(plan.harness, plan.program, ctx.readProgram);
  if (verdict === "ok") return say("ok", "ok");
  if (verdict === "needed") return say("needs-you", `not signed in. needs you: ${signInStep}`);
  // An answer that the tool does not know can be a new word for "signed in" or for "signed out". Its own line, and not
  // `unread`: that is the light of a program that has no such read, and here a newer tool can know the answer (grok-P).
  if (verdict === "other") return say("needs-you", `status not recognized, ${label} answered in a form that the tool does not know. needs you: run npx passerjack@latest doctor. If you are not signed in, ${signInStep}`);
  // `unread`: a step that the person may not need. The Agents screen keeps such a row from green and does not call it a problem.
  return say("needs-you", `not checked, ${label} does not say. needs you: if you are not signed in, ${signInStep}`, { unread: true });
}

/**
 * THE CHECKS OF SECTION 7, in order: what `doctor` prints and what `findings` answers. Each names its harness (null
 * for the computer), its part, its state (`ok`, `problem`, `needs-you`, `not-added`, `not-checked`) and its line. A
 * problem with a fix carries the function that does it (as change records where it changes another program's file).
 *
 * @param {{ signIns?: boolean }} [options] `signIns`: read each program's own MCP sign-in too (`signInFinding`).
 */
async function checks(ctx, flags, { signIns = false } = {}) {
  const out = [];
  /**
   * `problem` counts in doctor's total and its exit code: each state but `ok` and `not-checked`, or as the call says.
   * `fix`: `{ run, preview, key, command }`. `run` does it; `preview(planned)` prints what it would do (D9: the plan before
   * the question), less what the plans before it change (`planned`); `key` joins fixes that run one command; `command` is the command that the line names, `{ command, args }`.
   */
  // `button`: the button of the Agents screen's row that does the step of the line (`remove`), where the row has one.
  const entry = (harness, part, state, line, { problem = state !== "ok" && state !== "not-checked", fix = null, printed = true, unread = false, button = null } = {}) =>
    ({ harness, part, state, line, problem, printed, fix: fix?.run ?? null, preview: fix?.preview ?? null, key: fix?.key ?? null, command: fix?.command ?? null, ...(unread ? { unread: true } : {}), ...(button ? { button } : {}) });
  const add = (...finding) => out.push(entry(...finding));
  /** The sign-in reads that wait for a program, each with its place in `out`: they run side by side. */
  const waiting = [];
  /** A fix that `doctor --fix` does itself, with no command of its own. */
  const doctorFix = (run, preview) => ({ run, preview, key: null, command: { command: "doctor", args: ["--fix"] } });
  const pc = planCtx(ctx);
  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 18) add(null, "node", "ok", "node: ok");
  else add(null, "node", "needs-you", `node: ${process.versions.node}. needs you: install Node 18 or later`);
  if (!ctx.origin) add(null, "origin", "needs-you", "origin: PASSERJACK_ORIGIN is refused. needs you: remove the variable");
  else if (ctx.origin !== DEFAULT_ORIGIN) add(null, "origin", "needs-you", `origin: ${ctx.origin}, a local address, not ${DEFAULT_ORIGIN}. needs you: remove PASSERJACK_ORIGIN, unless this computer tests a local server`);
  else add(null, "origin", "ok", "origin: ok");
  if (!ctx.origin) return out;
  // The sign-in, the environment key, the file's mode.
  const sign = await signInCheck(ctx);
  // 5: the server did not answer. It counts as a problem, as before, and nobody can say that the sign-in is bad.
  add(null, "sign-in", sign.code === 0 ? "ok" : sign.code === 5 ? "not-checked" : "needs-you", sign.line, { problem: sign.code !== 0 });
  const file = credentialsPath({ home: ctx.home, platform: ctx.platform });
  const envKey = String(ctx.env.PASSERJACK_API_KEY ?? "").trim();
  const saved = readCredentials(file);
  if (envKey && saved && saved.origin === ctx.origin && sign.code === 0) {
    const [a, b] = await Promise.all([readAccount(ctx.origin, envKey, { fetchImpl: ctx.fetch, userAgent: USER_AGENT }), readAccount(ctx.origin, saved.kind === "oauth" ? saved.accessToken : saved.apiKey, { fetchImpl: ctx.fetch, userAgent: USER_AGENT })]);
    if (a.kind === "ok" && b.kind === "ok" && a.id !== b.id) add(null, "environment key", "needs-you", "environment key: another account than the saved sign-in. needs you: remove PASSERJACK_API_KEY or sign in as that account");
    else add(null, "environment key", "ok", "environment key: ok");
  }
  if (ctx.platform !== "win32" && fs.existsSync(file)) {
    const fileMode = fs.statSync(file).mode & 0o777;
    const dirMode = fs.statSync(path.dirname(file)).mode & 0o777;
    if (fileMode !== 0o600 || (dirMode & 0o077) !== 0) {
      add(null, "credentials file", "problem", "credentials file: wider than 0600 in a 0700 folder. fix: passerjack doctor --fix", {
        fix: doctorFix(
          async () => {
            fs.chmodSync(file, 0o600);
            fs.chmodSync(path.dirname(file), dirMode & 0o700);
            ctx.say("credentials file: updated");
          },
          () => ctx.say("credentials file: would be set to 0600, in a 0700 folder"),
        ),
      });
    } else add(null, "credentials file", "ok", "credentials file: ok");
  }
  // Leftovers of the plugin and the bridge.
  const leftovers = countLeftovers(ctx);
  if (leftovers.total) {
    add(null, "leftovers", "problem", `leftovers: ${leftovers.total} old files. fix: passerjack doctor --fix`, {
      fix: doctorFix(async () => {
        // UNDER THE SIGN-IN'S OWN LOCK: a watcher or a hook that renews the sign-in writes a temporary file
        // and holds the lock while it does. `withLock` takes a stale lock over atomically; the tool never
        // removes the lock file itself (a live lock removed lets two processes spend one refresh token).
        try {
          await withLock(
            file,
            async () => {
              // `removes:` only for a file that a sweep answers it removed (M64 CONFIRM-05). Never the lock file:
              // `withLock` took a stale one over, and a live one's holder removed it.
              ctx.appliedInRun = true;
              for (const p of removeLeftoverTemps(file)) ctx.say(`removes: ${p}`);
            },
            ctx.deps.lockWaitMs === undefined ? {} : { waitMs: ctx.deps.lockWaitMs },
          );
        } catch (err) {
          if (!(err instanceof Error) || err.message !== "credentials lock timeout") throw err;
          ctx.say("leftovers: not removed, a renewal of the sign-in holds its lock. needs you: run passerjack doctor --fix again");
          return 1;
        }
        const now = ctx.now().getTime();
        for (const p of sweepLinks(path.join(ctx.base, "sessions"), now)) ctx.say(`removes: ${p}`);
        for (const p of pruneStates(path.join(ctx.base, "agent-bridge-state"), now)) ctx.say(`removes: ${p}`);
        // Each under the tool's lock of its target: a run that writes that file now keeps its own files.
        const out = await removeChangeLeftovers(ctx.base, leftovers.beside, { platform: ctx.platform, lockWaitMs: ctx.deps.lockWaitMs });
        for (const p of out.removed) ctx.say(`removes: ${p}`);
        for (const item of out.kept) ctx.say(leftoverLine(item));
        return out.kept.length ? 1 : 0;
      }, () => {
        // A file whose lock a run holds now stays in the run, so the dry run says so (it said `would remove:`).
        const held = new Set(leftovers.beside.filter((item) => leftoverLockHeld(ctx.base, item)).map((item) => item.path));
        for (const p of leftovers.paths) ctx.say(held.has(p) ? leftoverLine({ path: p, why: "lock" }) : `would remove: ${p}`);
      }),
    });
  } else add(null, "leftovers", "ok", "leftovers: ok");
  // Each harness.
  const carried = carriedPluginVersion();
  const harnesses = flags.harness ?? HARNESS_ORDER;
  let bridgeUsed = false;
  for (const harness of harnesses) {
    const got = planOrStop(ctx, harness, "install", pc, {});
    if (got.stop) {
      add(harness, "settings", "needs-you", `${got.stop}. needs you: fix the variable, then run passerjack doctor again`);
      continue;
    }
    const plan = got.plan;
    if (!plan) {
      add(harness, "program", "needs-you", `${harness}: not a harness of the bridge. needs you: run passerjack help`);
      continue;
    }
    if (!plan.present) {
      if (flags.harness) add(harness, "program", "not-added", `${harness}: not on this computer`, { problem: false });
      continue;
    }
    /**
     * A fix that runs a change command for this harness, with its dry run as the preview. `named` is the command of the
     * line, where a flag of the fix is a word of the line (`install <harness> --no-mcp`).
     */
    const fixWith = (command, extra = {}, named = { command, args: [harness] }) => ({
      run: () => changeCommand(command)(ctx, [harness], { ...flags, ...extra, yes: true, "dry-run": false }),
      preview: (planned) => changeCommand(command)(ctx, [harness], { ...flags, ...extra, yes: false, "dry-run": true, planned }),
      key: `${command} ${harness} ${JSON.stringify(extra)}`,
      command: named,
    });
    /** Whether the program has PasserJack's MCP server, so that its own MCP sign-in is a question (`signInFinding`). */
    let mcpThere = false;
    // The engine stopped on the harness's MCP file: no fix of this harness may plan the MCP part (M64 FINAL-03).
    let mcpStopped = false;
    // The hooks, read before the MCP entry: an install plans the hooks part too and stops on a hooks file that the
    // engine refuses, and no flag leaves the hooks part out, so the MCP entry gets no install fix then (the mirror
    // of FINAL-03: `doctor --fix --yes` ended with exit 3 and `<harness>: file: does not parse`).
    const status = hooksStatus(plan);
    const hooksStopped = Boolean(status) && typeof status === "object";
    // With a plugin that can be there (`unread`), a missing part of the tool's is no finding: the plugin's line has the step.
    const mcpNotAdded = (why) => {
      if (native.state === "unread") return;
      if (hooksStopped) add(harness, "mcp", "needs-you", `${harness} mcp: not added${why}. needs you: fix the hooks file first, then run passerjack install ${harness}`);
      else add(harness, "mcp", "not-added", `${harness} mcp: not added${why}. fix: passerjack install ${harness}`, { fix: fixWith("install") });
    };
    // THE NATIVE PLUGIN (Codex, Grok Build, Antigravity): with the plugin's own hooks there, a missing hooks file or MCP
    // entry of the tool's is no problem and gets no install fix (`--fix` would add the second hook set); the tool's
    // own hooks or MCP entry BESIDE the plugin are the problem, and `passerjack remove <harness>` takes out only those.
    const native = await withNative(ctx, plan);
    const covered = native.state === "covers";
    if (covered) {
      mcpThere = true;
      // Its version, as for Claude Code: an older one has a fix, the program's own update. The copy of Claude Code that
      // Grok Build runs is checked where it is, at `claude-code plugin`.
      const { stand, version, carried: newest, byHand, olderBeside: older } = await pluginStand(ctx, plan);
      if (stand === "other") add(harness, "plugin", "needs-you", otherSourceLine(harness, holderLabel(plan)));
      else if (byHand && plan.program) add(harness, "plugin", "needs-you", unprovedLine(ctx, harness, holderLabel(plan)));
      // No program can say the source. That is the step at EVERY version, as for `update` (`throughPlugin`): "update it in
      // the program" for an older plugin named a program that is not there (the third outside review, all three).
      else if (byHand) add(harness, "plugin", "needs-you", installProgramLine(harness, plan.facts.label));
      else if (stand === "older" && !native.owner) {
        // Antigravity needs no program for the proof of its source, and the update needs it.
        if (!plan.program) add(harness, "plugin", "needs-you", installProgramLine(harness, plan.facts.label));
        else add(harness, "plugin", "problem", `${harness} plugin: ${version}, older than ${newest}. fix: passerjack update ${harness}`, { fix: fixWith("update") });
        // The fix changes the first copy only: an older copy beside it has its own line and its own step.
        for (const line of older) add(harness, "plugin", "needs-you", line);
      } else if (older.length) for (const line of older) add(harness, "plugin", "needs-you", line);
      else add(harness, "plugin", "ok", `${harness} plugin: ok`);
      // `pluginStays`: this fix takes out the second hook set and never the plugin (`throughPlugin`). ONLY BESIDE A PLUGIN
      // WHOSE SOURCE IS PROVED (F8, the owner's Mac): else it takes out PasserJack's own recorded install and keeps a
      // plugin that the tool said it cannot prove.
      const proved = stand !== "other" && !byHand;
      const both = fixWith("remove", { pluginStays: true });
      if (status === "yes" || status === "partly") {
        bridgeUsed = true;
        if (!proved) add(harness, "hooks", "needs-you", besideUnprovedLine(harness, "hooks", holderLabel(plan)));
        else if (plan.sourceByClone) add(harness, "hooks", "needs-you", besideCloneLine(harness, "hooks", plan.facts.label), { button: "remove" });
        else add(harness, "hooks", "problem", `${harness} hooks: added by passerjack install beside the hooks of the plugin, so each hook runs two times. fix: passerjack remove ${harness}`, { fix: both });
      }
      const mcpPart = plan.parts.find((p) => p.kind === "program" && p.label === `${harness} mcp`);
      if (mcpPart?.hasRead && (await entryThere(mcpPart, ctx)) === true) {
        if (!proved) add(harness, "mcp", "needs-you", besideUnprovedLine(harness, "mcp", holderLabel(plan)));
        else if (plan.sourceByClone) add(harness, "mcp", "needs-you", besideCloneLine(harness, "mcp", plan.facts.label), { button: "remove" });
        else add(harness, "mcp", "problem", `${harness} mcp: added by passerjack install beside the server of the plugin. fix: passerjack remove ${harness}`, { fix: both });
      }
      if (harness === "codex") await codexTrustCheck(ctx, plan, native, flags, add);
    } else if (native.state === "unread") add(harness, "plugin", "needs-you", unreadPluginLine(harness, plan.facts.label));
    else if (native.state === "old" && harness !== "grok") add(harness, "plugin", "needs-you", oldPluginLine(harness, plan.facts.label), { problem: false });
    // The MCP entry.
    const mcp = plan.facts.mcp;
    if (covered) {
      // The plugin's own server: checked above.
    } else if (mcp.kind === "program" && plan.program) {
      const mcpPart = plan.parts.find((p) => p.kind === "program" && p.label === `${harness} mcp`);
      const has = mcpPart ? await entryThere(mcpPart, ctx) : null;
      mcpThere = has === true;
      if (has === false) mcpNotAdded("");
      else if (has) add(harness, "mcp", "ok", `${harness} mcp: ok`);
      else add(harness, "mcp", "not-checked", `${harness} mcp: not checked, the program has no read of one entry`);
    } else if (mcp.kind === "text") {
      const holds = (text) => mcpEntryPresent(mcp, text);
      const { file: mcpFile, both } = mcpFileOf(
        mcp,
        (f) => {
          try {
            return fs.readFileSync(f, "utf8");
          } catch {
            return null;
          }
        },
        holds,
      );
      let present = false;
      let address = null;
      let stopLine = null;
      let bytes = null;
      try {
        bytes = fs.readFileSync(mcpFile);
      } catch {
        bytes = null;
      }
      if (bytes !== null) {
        // The engine's own answer, as install reads it (a pattern on the raw text took a commented-out entry), and
        // its own stop: a file that it cannot read is named, with no fix that the run would refuse (M64 CONFIRM-10).
        const state = mcpEntryState(mcp, bytes);
        if ("stop" in state) {
          stopLine = state.stop;
          mcpStopped = true;
        }
        else {
          present = state.present;
          address = present ? mcpEntryAddress(mcp, bytes.toString("utf8")) : null;
        }
      }
      const where = both ? `, in ${path.basename(mcpFile)} (both files are there)` : "";
      // An entry with another address (a local test server's, from --local-origin) is not "ok": the line names
      // this run's own origin, never the file's value.
      if (stopLine !== null) add(harness, "mcp", "needs-you", `${harness} mcp: ${stopLine.replace(/^[a-z]+: /, "")}${where}. needs you: add the entry by hand`);
      else if (present && address !== null && address !== mcp.entry.url) {
        add(harness, "mcp", "needs-you", `${harness} mcp: added, with another address than ${ctx.origin}. needs you: run passerjack remove ${harness}, then passerjack install ${harness}`);
      } else if (present) {
        mcpThere = true;
        add(harness, "mcp", "ok", both ? `${harness} mcp: added${where}` : `${harness} mcp: ok`);
      } else mcpNotAdded(where);
    }
    // The Claude Code plugin: the FILE, never the version alone.
    if (plan.facts.plugin) {
      const entry = await claudePlugin(ctx, plan.program);
      const { other, market } = plan.program ? await claudeMarketsNow(ctx, plan.program) : { other: null, market: null };
      // A lookalike marketplace first; a list that does not read is a problem only when the plugins list read.
      if (other && other !== MARKETS_UNREAD) add(harness, "plugin", "needs-you", otherMarketLine(harness, "plugin", other));
      else if (entry === null) add(harness, "plugin", "not-checked", `${harness} plugin: not checked, claude did not list its plugins`);
      else if (other === MARKETS_UNREAD) add(harness, "plugin", "needs-you", otherMarketLine(harness, "plugin", other));
      else if (!entry.version) add(harness, "plugin", "not-added", `${harness} plugin: not added. fix: passerjack install ${harness}`, { fix: fixWith("install") });
      // A plugin with no marketplace named passerjack: nothing says where it came from.
      else if (market !== null && market !== "ours") add(harness, "plugin", "needs-you", market === "absent" ? noMarketLine(harness, plan.facts.label) : sourceUnprovedLine(harness, plan.facts.label));
      else if (!entry.connect || (carried && !atLeast(entry.version, carried))) {
        add(harness, "plugin", "problem", `${harness} plugin: ${entry.version}, older than ${carried}. fix: passerjack update ${harness}`, { fix: fixWith("update") });
      } else add(harness, "plugin", "ok", `${harness} plugin: ok`);
    }
    // The hooks (their state is read above), their Node program, and the trust gate.
    if (covered) {
      // The plugin's own hooks: checked above.
    } else if (status && typeof status === "object") add(harness, "hooks", "needs-you", `${harness} hooks: ${status.refusal.replace(/^[a-z]+: /, "")}. needs you: add the hooks by hand`);
    else if (status === "yes" || status === "partly") {
      bridgeUsed = true;
      const nodes = hookNodes(plan);
      const missing = nodes.filter((n) => !fs.existsSync(n));
      const hooksFix = { fix: fixWith("update") };
      if (missing.length) add(harness, "hooks", "problem", `${harness} hooks: added, the node path does not exist. fix: passerjack update ${harness}`, hooksFix);
      else if (status === "partly") add(harness, "hooks", "problem", `${harness} hooks: partly added. fix: passerjack update ${harness}`, hooksFix);
      else add(harness, "hooks", "ok", `${harness} hooks: ok`);
      // Not checked: no read of the tool's says whether the person trusted these hooks, so it is a step to know, not an open one.
      for (const step of plan.facts.needsYou.filter((s) => /trust|Enable Hooks|allow/i.test(s))) add(harness, "hooks", "not-checked", `${harness} hooks: the program asks for trust. needs you: ${step}`);
    } else if (status === "no" && native.state !== "unread") {
      // With an MCP file that the engine stops on, the install that the fix runs leaves the MCP part out: `install`
      // planned it too, refused the file, and the hooks never came (M64 FINAL-03).
      if (mcpStopped) add(harness, "hooks", "not-added", `${harness} hooks: not added. fix: passerjack install ${harness} --no-mcp`, { fix: fixWith("install", { "no-mcp": true }, { command: "install", args: [harness, "--no-mcp"] }) });
      else add(harness, "hooks", "not-added", `${harness} hooks: not added. fix: passerjack install ${harness}`, { fix: fixWith("install") });
    }
    if (signIns && mcpThere && plan.facts.signInStep) {
      const at = out.push(null) - 1;
      waiting.push(signInFinding(ctx, plan, flags).then((finding) => (out[at] = entry(...finding))));
    }
    // The served setup script's old backups beside the hooks file, less each one that a record holds a true copy of: the
    // fix copies and never deletes, so with those in the count the line and its fix never went away (F7).
    const hookFile = plan.target && plan.target.kind !== "own" ? plan.target.file() : null;
    const beside = hookFile ? backupsBeside(hookFile) : [];
    const old = beside.length ? beside.filter(notCopied(ctx.base)) : beside;
    if (old.length) {
      add(harness, "backups", "problem", `${harness} backups: ${old.length} old setup backups beside the file. fix: passerjack doctor --fix (copies them into change records)`, {
        fix: doctorFix(async () => {
          const t = plan.target;
          const sameOthers = (backup, current) => {
            try {
              return JSON.stringify(stripped(t, parseStrict(backup))) === JSON.stringify(stripped(t, parseStrict(current)));
            } catch {
              return plainText(current).startsWith(plainText(backup));
            }
          };
          for (const line of importBackups({ base: ctx.base, harness, file: hookFile, backups: old, sameOthers, version: TOOL_VERSION, deps: ctx.changeDeps() })) ctx.say(line);
        }, () => {
          for (const p of old) ctx.say(`backup: ${p}, would be copied into a new change record`);
        }),
      });
    }
  }
  // The bridge files: where any hooks run them, and whenever their folder is there (the same test as update's, M64
  // CONFIRM-02: hooks in a file that the engine refuses still run the bridge, and doctor never offered its update).
  if (bridgeUsed || bridgeFolderThere(ctx)) {
    const state = bridgeState(ctx, pc);
    // THE FIX STAYS AT THE PROGRAMS THAT THIS RUN CHECKS (F2): with `--harness` it is the update of those programs, which
    // writes the bridge's files too. The whole `update` of a row's "Fix" changed each other program on the computer.
    const only = flags.harness ?? [];
    if (state === "installed") add(null, "bridge", "ok", "bridge: ok");
    else
      add(null, "bridge", "problem", `bridge: ${state}. fix: passerjack update`, {
        fix: {
          run: () => changeCommand("update")(ctx, only, { ...flags, yes: true, "dry-run": false }),
          preview: (planned) => changeCommand("update")(ctx, only, { ...flags, yes: false, "dry-run": true, planned }),
          key: only.length ? `update ${only.join(" ")} {}` : "update",
          command: { command: "update", args: [] },
        },
      });
  }
  // The change records.
  const summary = changesSummary(ctx.base);
  if (summary.count) {
    const wide = listChanges(ctx.base).filter((r) => ctx.platform !== "win32" && (fs.statSync(r.folder).mode & 0o077) !== 0);
    add(null, "changes", "ok", `changes: ${summary.count} records, ${Math.max(1, Math.round(summary.size / 1024))} KB, the oldest from ${String(summary.oldest).slice(0, 10)}`);
    if (wide.length)
      add(null, "changes", "problem", `changes: ${wide.length} records are wider than 0700. fix: passerjack doctor --fix`, {
        fix: doctorFix(
          async () => {
            for (const r of wide) {
              fs.chmodSync(r.folder, 0o700);
              for (const name of fs.readdirSync(r.folder)) fs.chmodSync(path.join(r.folder, name), 0o600);
            }
          },
          () => ctx.say(`changes: ${wide.length} records would be set to 0700, their files to 0600`),
        ),
      });
    // A record that did not finish (`writing`) or does not read: only the person can settle it.
    for (const r of listChanges(ctx.base)) {
      if (r.state === "writing") add(null, "changes", "needs-you", `changes: ${r.id} did not finish. needs you: passerjack undo ${r.id} --dry-run`);
      else if (r.state === "unreadable") add(null, "changes", "needs-you", `changes: ${r.id} cannot be read. needs you: look at the folder ${r.folder}, or delete it with passerjack changes remove ${r.id}`);
    }
  }
  // The network and the clock: one GET of /api/health.
  const health = await getJson(ctx, "/api/health", null);
  if (!health.status) add(null, "network", "needs-you", "network: the server did not answer. needs you: check the network, then run passerjack doctor again");
  else {
    add(null, "network", "ok", "network: ok");
    const skew = health.date ? Math.abs(Date.parse(health.date) - ctx.now().getTime()) : 0;
    if (skew > 5 * 60_000) add(null, "clock", "needs-you", "clock: more than 5 minutes from the server's clock. needs you: set the clock of this computer");
    else add(null, "clock", "ok", "clock: ok");
  }
  if ((ctx.env.HTTPS_PROXY || ctx.env.https_proxy) && ctx.env.NODE_USE_ENV_PROXY !== "1") {
    add(null, "proxy", "needs-you", "proxy: HTTPS_PROXY is set, and this Node does not use it. needs you: set NODE_USE_ENV_PROXY=1 when the network needs the proxy");
  }
  // WSL: the Windows programs read the Windows home folder.
  if (ctx.platform === "linux" && /microsoft/i.test(ctx.deps.osRelease ?? os.release())) {
    add(null, "wsl", "not-checked", "wsl: this is WSL. needs you: the Windows programs use the Windows home folder. Run passerjack doctor in PowerShell for them");
  }
  // THE HELPER OF THE AGENTS SCREEN, in the lines of `agents --status`. A helper that the person did not install is
  // their choice: no problem, no line in a terminal and no fix, because `doctor --fix` installs no program that
  // nobody asked for. INSIDE THE SCREEN (`insideScreen`, each run of the screen's engine) a problem of the helper has
  // no fix: the fix stops the server that runs it, and the screen refuses that while its change runs. The page shows
  // the command for a terminal.
  const helper = await helperOf(ctx);
  for (const f of helper ? await helper.helperFindings(ctx) : []) {
    const fix =
      f.fix && !ctx.deps.insideScreen
        ? { run: () => helper.installHelper(ctx, { yes: true }), preview: () => helper.installHelper(ctx, { "dry-run": true }), key: "agents --install", command: f.fix }
        : null;
    add(null, f.part, f.state, f.line, { problem: f.state !== "ok" && f.state !== "not-added", fix, printed: f.state !== "not-added" });
  }
  // The tool's own version: one GET of the npm registry (D15), not with --offline.
  if (!flags.offline) {
    const line = await toolVersionLine(ctx);
    add(null, "tool", line.startsWith("tool: not checked") ? "not-checked" : "ok", line);
  }
  await Promise.all(waiting);
  // INSIDE THE SCREEN, A PROGRAM WITH NOTHING OF PASSERJACK IS NO PROBLEM AND HAS NO FIX. Its row says "Not set up" and
  // has the Install button, which is the person's choice for that one program. In a terminal each such program is a
  // problem that `doctor --fix` ends with an install, after it printed the plan and asked. The screen's "Fix" must
  // not do that: one press would add PasserJack to each program that is on the computer, also to one with no row.
  // "Nothing" is the page's own test (`rowState`): no part that is ok, a problem or a step for the person.
  if (ctx.deps.insideScreen) {
    for (const harness of new Set(out.map((c) => c.harness).filter(Boolean))) {
      const parts = out.filter((c) => c.harness === harness);
      if (parts.some((c) => c.state === "ok" || c.state === "problem" || c.state === "needs-you")) continue;
      for (const c of parts) if (c.state === "not-added") Object.assign(c, { problem: false, fix: null, preview: null, key: null, command: null });
    }
  }
  return out;
}

/**
 * One finding, as `doctor --json` and the agents screen read it. `line` is the line that a terminal prints, with the
 * command that this person can run (`runnable`). `fix` is that command in parts, never a string to split: `passerjack
 * <command> <args...>` is what the line names after `fix: `. `needsYou` is the person's step, the words after `needs
 * you: `. `problem` says whether doctor counts it.
 */
function findingOf(ctx, { harness, part, state, line, command, problem, unread, button }) {
  const text = runnable(line, ctx.program);
  const at = state === "ok" ? -1 : text.indexOf("needs you: ");
  // `unread`: the program has no read that says it, so nobody knows (the Agents screen's "Sign-in not verified").
  return { harness, part, state, line: text, fix: command, needsYou: at < 0 ? null : text.slice(at + "needs you: ".length), problem, ...(unread ? { unread: true } : {}), ...(button ? { button } : {}) };
}

/**
 * THE FINDINGS OF THIS COMPUTER: each printed check of `doctor`, in its order, and for each harness that has
 * PasserJack's MCP server the program's own MCP sign-in, which `doctor` does not print (`signInFinding`). It changes
 * nothing. It takes doctor's flags `harness` and `offline`.
 *
 * @returns {Promise<Array<{ harness: string | null, part: string, state: "ok" | "problem" | "needs-you" | "not-added" | "not-checked",
 *   line: string, fix: { command: string, args: string[] } | null, needsYou: string | null, problem: boolean }>>}
 */
export async function findings(ctx, flags = {}) {
  return (await checks(ctx, flags, { signIns: true })).map((c) => findingOf(ctx, c));
}

/** The npm registry's newest version of the tool, or why it was not read. */
async function newestVersion(ctx) {
  try {
    const res = await ctx.fetch("https://registry.npmjs.org/passerjack", { headers: { accept: "application/vnd.npm.install-v1+json", "user-agent": USER_AGENT }, redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return { why: "the registry has no passerjack package" };
    if (!res.ok) return { why: `the registry answered ${res.status}` };
    const body = await res.json();
    const latest = body?.["dist-tags"]?.latest;
    return typeof latest === "string" && /^\d+\.\d+\.\d+$/.test(latest) ? { latest } : { why: "the registry answered no version" };
  } catch {
    return { why: "the registry did not answer" };
  }
}

/** The copy in the plugin's tree updates with the plugin, and never asks npm (Q1). */
const PLUGIN_COPY = "tool: not checked, this copy is the plugin's own, and it updates with the plugin";

async function toolVersionLine(ctx) {
  if (!ctx.fromPackage) return PLUGIN_COPY;
  const newest = await newestVersion(ctx);
  if (newest.why) return `tool: not checked, ${newest.why}`;
  if (atLeast(TOOL_VERSION, newest.latest)) return `tool: ${TOOL_VERSION}, up to date`;
  // npx keeps no installed copy to update: the newer version is the next command.
  return ctx.program === "passerjack"
    ? `tool: ${TOOL_VERSION}, the newest is ${newest.latest}. To update: passerjack update --self`
    : `tool: ${TOOL_VERSION}, the newest is ${newest.latest}. To use it: npx passerjack@${newest.latest} <command>`;
}

/**
 * THE LEFTOVERS, each kind by the same test as the sweep that the fix runs, so doctor never counts a file that its fix
 * does not remove (1.0.1): the sign-in's temporary files (`leftoverTemps`, which `removeLeftoverTemps` removes), the
 * session files (`staleLinks`, `sweepLinks`), the bridge's states (`staleStates`, `pruneStates`) and the files that a
 * change left beside its target (`changeLeftovers`, `removeChangeLeftovers`). 1.0.0 counted every `.json` file older
 * than two days in the sessions folder, so the helper's secret `helper.json`, a listen cursor and `answers-off.json`
 * were leftovers that no fix removed, and doctor answered 1 on every computer that ran the plugin.
 */
function countLeftovers(ctx) {
  const now = ctx.now().getTime();
  const file = credentialsPath({ home: ctx.home, platform: ctx.platform });
  const temps = leftoverTemps(file);
  // A stale lock of the sign-in: the fix's `withLock` takes it over atomically, and the tool never removes it itself.
  const locks = [];
  const lock = `${file}.lock`;
  try {
    if (now - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) locks.push(lock);
  } catch {
    // None.
  }
  const links = staleLinks(path.join(ctx.base, "sessions"), now);
  const states = staleStates(path.join(ctx.base, "agent-bridge-state"), now);
  // The temporary files and asides that a change left beside its target, by the paths that its record names
  // (M64 SEC-13: a killed run left both, and doctor said `leftovers: ok`).
  const beside = changeLeftovers(ctx.base);
  const paths = [...temps, ...locks, ...links, ...states, ...beside.map((l) => l.path)];
  return { total: paths.length, paths, beside };
}

async function doctor(ctx, rest, flags) {
  if (rest.length) {
    ctx.say(`usage: ${ctx.usageOf("doctor")}`);
    return 2;
  }
  if (flags.harness?.some((h) => !HARNESS_ORDER.includes(h))) {
    ctx.say(`usage: ${ctx.usageOf("doctor")}`);
    return 2;
  }
  ctx.say(`passerjack ${TOOL_VERSION}, node ${process.versions.node}, ${ctx.platform} ${os.arch()}`);
  // `--json` carries the findings beside the lines, with the programs' own MCP sign-ins; the lines do not change.
  const withSignIns = { signIns: Boolean(ctx.jsonMode) };
  const found = await checks(ctx, flags, withSignIns);
  const keep = (list) => {
    if (ctx.jsonMode) ctx.json.extra = { findings: list.map((c) => findingOf(ctx, c)) };
  };
  keep(found);
  for (const c of found) if (c.printed) ctx.say(c.line);
  const problems = found.filter((c) => c.problem);
  const fixable = problems.filter((c) => c.fix);
  ctx.say(problems.length ? `problems: ${problems.length}, of which ${fixable.length} have a fix` : "problems: none");
  if (!flags.fix) {
    if (fixable.length) ctx.say("next: passerjack doctor --fix --dry-run");
    return problems.length ? 1 : 0;
  }
  if (!fixable.length) return problems.length ? 1 : 0;
  // One fix for each command: two checks of one harness (its MCP entry and its hooks) share `install`, and a
  // whole `install` of a harness does what its `install --no-mcp` does. The bridge's fix updates each program that this
  // run checks, so the update of one of them is in it: both ran, and each plugin was updated two times (F2).
  const keys = new Set(fixable.map((c) => c.key).filter(Boolean));
  const seen = new Set();
  const bridgeFix = fixable.find((c) => c.part === "bridge");
  const fixes = fixable.filter((c) => {
    if (c.key === null) return true;
    if (bridgeFix && c !== bridgeFix && c.key === `update ${c.harness} {}`) return false;
    if (c.key.endsWith(' {"no-mcp":true}') && keys.has(c.key.replace(' {"no-mcp":true}', " {}"))) return false;
    return !seen.has(c.key) && seen.add(c.key);
  });
  // THE BRIDGE'S FIX GOES FIRST. `update` changes only what is there: after an install it would also update the plugin
  // that the install added a moment ago, and no line of the plan names that command.
  fixes.sort((a, b) => Number(b === bridgeFix) - Number(a === bridgeFix));
  // D9: what each fix would do is printed BEFORE the question, and is the whole answer of a dry run, with the highest
  // exit code of its previews (a preview that the run would refuse answers 3, M64 SEC-04).
  let previewCode = 0;
  if (flags["dry-run"] || (ctx.isTTY && !flags.yes)) {
    const planned = new Set();
    for (const c of fixes) {
      const got = await c.preview?.(planned);
      if (typeof got === "number") previewCode = Math.max(previewCode, got);
    }
  }
  if (flags["dry-run"]) return previewCode;
  const stop = await confirm(ctx, "fix", flags);
  if (stop !== null) return stop;
  let code = 0;
  for (const c of fixes) {
    // The person stopped the job of the agents screen: no other fix starts. The checks below still read.
    if (ctx.deps.stopRequested?.()) break;
    const got = await c.fix();
    if (typeof got === "number") code = Math.max(code, got);
    // A fix with no exit code of its own (a mode set, backups copied into records) changed something.
    else ctx.appliedInRun = true;
  }
  const again = await checks(ctx, { ...flags, offline: true }, withSignIns);
  keep(again);
  const left = again.filter((c) => c.problem);
  ctx.say(left.length ? `problems: ${left.length}, of which ${left.filter((c) => c.fix).length} have a fix` : "problems: none");
  return settledCode(ctx, left.length ? Math.max(code, 1) : code);
}

/**
 * npm on Windows as Node and npm's own script: `<Node folder>\node_modules\npm\bin\npm-cli.js`, which the Node
 * installer puts beside `node.exe`. Answers `[node, [script, ...args]]`, or null when the script is not there.
 */
export function windowsNpm(ctx, args) {
  const node = ctx.deps.nodeProgram ?? process.execPath;
  const script = path.win32.join(path.win32.dirname(node), "node_modules", "npm", "bin", "npm-cli.js");
  const isFile =
    ctx.deps.isFile ??
    ((file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    });
  return isFile(script) ? [node, [script, ...args]] : null;
}

/** `update --self`: npm by its absolute path, an exact version, never a range. */
async function updateSelf(ctx, rest) {
  if (rest.length) {
    ctx.say(`usage: ${ctx.usageOf("update")}`);
    return 2;
  }
  if (!ctx.fromPackage) {
    ctx.say(PLUGIN_COPY);
    ctx.say("next: passerjack update claude-code");
    return 0;
  }
  const newest = await newestVersion(ctx);
  if (newest.why) {
    ctx.say(`tool: not checked, ${newest.why}`);
    return 5;
  }
  if (atLeast(TOOL_VERSION, newest.latest)) {
    ctx.say(`tool: ${TOOL_VERSION}, up to date`);
    return 0;
  }
  const args = ["install", "--global", `passerjack@${newest.latest}`];
  // On Windows npm is `npm.cmd`, and Node refuses to start a .cmd or .bat file with no shell (spawn EINVAL, since
  // 18.20.2, 20.12.2 and 21.7.3): Node itself runs npm's own script, beside the Node program (M64 SEC-12). Never a shell.
  const command = ctx.platform === "win32" ? windowsNpm(ctx, args) : (() => {
    const npm = ctx.programPath("npm");
    return npm ? [npm, args] : null;
  })();
  if (!command) {
    ctx.say(`tool: ${TOOL_VERSION}, the newest is ${newest.latest}. To update: passerjack update --self`);
    ctx.say("needs you: install npm, or install the newest version by hand");
    return 1;
  }
  const out = await ctx.runProgram(command[0], command[1]);
  ctx.say(out.status === 0 ? `tool: ${newest.latest}, up to date` : `tool: not checked, npm answered exit ${out.status}`);
  return out.status === 0 ? 0 : 1;
}

/** `uninstall` (11.2): remove every harness, sign out, remove the PasserJack folders, keep the records. */
async function uninstall(ctx, rest, flags) {
  if (rest.length) {
    ctx.say(`usage: ${ctx.usageOf("uninstall")}`);
    return 2;
  }
  // `agents-seen.json` is the notes file of the Agents screen (`readNotes` in `agents-engine.mjs`): it goes with the session files that it is about.
  const folders = ["agent-bridge", "agent-bridge-state", "sessions", "locks", "agents-seen.json"].map((d) => path.join(ctx.base, d)).filter((d) => fs.existsSync(d));
  // --remove-changes deletes the records through `removeChanges`, never a bare delete of the folder: a record is the
  // only pointer to the files that its run left beside its target (M64 CONFIRM-04).
  const changesFolder = path.join(ctx.base, "changes");
  const withChanges = Boolean(flags["remove-changes"]) && fs.existsSync(changesFolder);
  const changeDeps = { platform: ctx.platform, lockWaitMs: ctx.deps.lockWaitMs };
  // The agents screen's helper starts at each sign-in to the computer: an uninstall that left it would leave a program.
  const helper = await helperOf(ctx);
  if (flags["dry-run"]) {
    const code = Math.max(await changeCommand("remove")(ctx, [], { ...flags, all: true, pluginToo: true, "dry-run": true }), helper ? await helper.removeHelper(ctx, { "dry-run": true, quiet: true }) : 0);
    ctx.say("needs you: passerjack sign-out ends the sign-in on the server");
    let recordsCode = 0;
    if (withChanges) {
      const records = await removeChanges({ base: ctx.base, all: true, dryRun: true, deps: changeDeps });
      for (const line of records.lines) ctx.say(line);
      recordsCode = records.code;
    }
    // The run keeps `locks` while it keeps a record, so the dry run says the same.
    for (const d of recordsCode !== 0 ? folders.filter((f) => path.basename(f) !== "locks") : folders) ctx.say(`removes: ${d}`);
    return Math.max(code, recordsCode);
  }
  const stop = await confirm(ctx, "uninstall", flags);
  if (stop !== null) return stop;
  const steps = [
    ["remove", () => changeCommand("remove")(ctx, [], { ...flags, all: true, pluginToo: true, yes: true })],
    ["agents screen", () => (helper ? helper.removeHelper(ctx, { yes: true, quiet: true }) : 0)],
    ["sign-out", () => (readCredentials(credentialsPath({ home: ctx.home, platform: ctx.platform })) ? ctx.commands["sign-out"](ctx, [], {}) : 0)],
  ];
  for (const [name, step] of steps) {
    const code = await step();
    if (code !== 0) {
      ctx.say(`uninstall: stopped at ${name}`);
      return 1;
    }
  }
  // The records first: their leftovers go under the locks of their targets, which live in `locks`.
  let recordsKept = false;
  if (withChanges) {
    const records = await removeChanges({ base: ctx.base, all: true, deps: changeDeps });
    for (const line of records.lines) ctx.say(line);
    recordsKept = records.code !== 0;
    if (!recordsKept) {
      ctx.say(`removes: ${changesFolder}`);
      fs.rmSync(changesFolder, { recursive: true, force: true });
    }
  }
  // A record that stays can be one whose run is still live and holds its lock: the locks stay with it, or a
  // second run could take that file at the same time.
  for (const d of recordsKept ? folders.filter((f) => path.basename(f) !== "locks") : folders) {
    ctx.say(`removes: ${d}`);
    fs.rmSync(d, { recursive: true, force: true });
  }
  if (recordsKept) {
    ctx.say("uninstall: stopped at changes remove");
    return 1;
  }
  // npx installed no global copy, so there is no npm step for its user.
  ctx.say(ctx.fromPackage && ctx.program === "passerjack" ? "uninstall: done. Last step for you: npm uninstall --global passerjack" : "uninstall: done");
  return 0;
}

/**
 * The test of a setup backup that NO record holds a true copy of (`importedCopies`): the record's `<n>.before` with the
 * recorded sha256, and the original with that same sha256. A backup that cannot be read has no proved copy.
 */
function notCopied(base) {
  const copies = importedCopies(base);
  return (file) => {
    const bytes = bytesOf(file);
    return bytes === null || !copies.some((c) => c.importedFrom === file && c.sha === sha(bytes));
  };
}

/** `changes remove --setup-backups`: the served script's old backups, each path printed first. */
async function setupBackups(ctx, flags) {
  const pc = planCtx(ctx);
  const found = [];
  for (const harness of HARNESS_ORDER) {
    const got = planOrStop(ctx, harness, "install", pc, {});
    const t = got.plan?.target;
    if (t && t.kind !== "own") found.push(...backupsBeside(t.file()));
  }
  // Deletable only while a record holds a true copy (its `<n>.before` with the recorded sha256) AND the original
  // still has that sha256: the original may be the last copy of the file from before PasserJack (D3, M64 SEC-09).
  const kept = notCopied(ctx.base);
  const deletable = found.filter((p) => !kept(p));
  for (const p of found) ctx.say(deletable.includes(p) ? `${flags["dry-run"] ? "would delete" : "deletes"}: ${p}` : `keeps: ${p}`);
  if (found.length > deletable.length) ctx.say("needs you: run passerjack doctor --fix first, which copies each backup into a change record");
  if (flags["dry-run"] || !deletable.length) return 0;
  const stop = await confirm(ctx, "changes remove", flags);
  if (stop !== null) return stop;
  for (const p of deletable) fs.rmSync(p, { force: true });
  ctx.say(`changes: ${deletable.length} deleted`);
  return 0;
}

export const COMMANDS = {
  doctor,
  install: changeCommand("install"),
  update: changeCommand("update"),
  remove: changeCommand("remove"),
  uninstall,
  setupBackups,
  refuseUndo,
  pluginGuard,
};
