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
import { pruneStates, staleStates } from "../bridge/bridge-core.mjs";
import { applyChange, changeLeftovers, changesSummary, importBackups, importedCopies, leftoverLine, leftoverLockHeld, listChanges, removeChangeLeftovers, removeChanges } from "../setup/changes.mjs";
import { HARNESS_ORDER, mcpFileOf } from "../setup/catalog.mjs";
import { codexTrustFromFile, entryThere, nativePlugin, trustVerdict } from "../setup/native.mjs";
import { dryRunLines, mcpEntryAddress, mcpEntryPresent, mcpEntryState, planHarness } from "../setup/plan.mjs";
import { signInCheck, getJson } from "./account.mjs";
import { TOOL_ROOT, TOOL_VERSION, USER_AGENT, confirm } from "./passerjack.mjs";
import { cleanField } from "./words.mjs";

const require = createRequire(import.meta.url);
const { SetupStop, backupsBeside, sha, plainText } = require("../setup/files.cjs");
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

/** The status of a harness's hooks: "yes", "partly", "no", or a refusal line. */
function hooksStatus(plan) {
  const t = plan.target;
  if (!t) return null;
  try {
    if (t.kind === "own") return ownStatus(t);
    const file = t.file();
    let bytes = null;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      bytes = null;
    }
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

/** The entries of a program's JSON list (`claude plugin list --json`, `... marketplace list --json`), or null. */
async function listOf(ctx, program, args) {
  let list;
  try {
    list = JSON.parse((await ctx.readProgram(program, args)) ?? "");
  } catch {
    return null;
  }
  return Array.isArray(list) ? list.filter((e) => e && typeof e === "object") : null;
}

/** The ids and names in a program's JSON list, or null. */
async function listed(ctx, program, args, field) {
  const list = await listOf(ctx, program, args);
  return list ? list.map((e) => e[field]).filter((v) => typeof v === "string") : null;
}

/** PasserJack's marketplace: the public plugin repository on GitHub. Claude Code reads `<plugin>@<marketplace>` by NAME only. */
const OUR_MARKET = { source: "github", repo: "jackneil/passerjack-plugin" };
const isOurMarket = (m) => m.source === OUR_MARKET.source && String(m.repo ?? "").toLowerCase() === OUR_MARKET.repo;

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
  const list = await listOf(ctx, program, ["plugin", "marketplace", "list", "--json"]);
  if (list === null) return MARKETS_UNREAD;
  const market = list.find((m) => m.name === "passerjack");
  if (!market || isOurMarket(market)) return null;
  const kind = cleanField(String(market.source ?? "unknown"), 20) || "unknown";
  return kind === "github" ? `github ${cleanField(String(market.repo ?? ""), 60)}` : kind;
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
  const claudePart = plan.parts.find((p) => p.kind === "program" && / (plugin|marketplace)$/.test(p.label));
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
 * THE NATIVE PLUGIN of a plan's harness (`nativePlugin` in `native.mjs`): Codex, Grok Build and Antigravity have
 * one from plugin 0.8.6. With the plugin on and its own hooks there (`covers`), the MCP part reads the program's
 * own settings table (`mcpTable`): the program's `mcp get` also answers for the plugin's server. Sets
 * `plan.native` and answers it.
 */
async function withNative(ctx, plan) {
  plan.native = plan.facts.nativePlugin ? await nativePlugin(plan.harness, { home: ctx.home, program: plan.program, readProgram: ctx.readProgram }) : { state: "none" };
  if (plan.native.state === "covers" && plan.facts.mcpTable) {
    for (const part of plan.parts) if (part.kind === "program" && part.label === `${plan.harness} mcp`) part.hasRead = plan.facts.mcpTable;
  }
  return plan.native;
}

/** The line of a harness whose own PasserJack plugin adds the hooks and the MCP entry: install adds nothing to it. */
const coveredLine = (harness, label) => `${harness}: the PasserJack plugin in ${label} adds the hooks and the MCP entry, so install adds nothing`;

/** The line of a PasserJack plugin that has no hooks of its own (an older Codex plugin, a converted Antigravity copy). */
const oldPluginLine = (harness, label) => `${harness} plugin: an older PasserJack plugin, with no hooks of its own. needs you: update it in ${label}, then run passerjack remove ${harness}`;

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
        const pluginPart = plan.parts.find((p) => p.kind === "program" && p.label.endsWith(" plugin"));
        const plugins = pluginPart ? await listed(ctx, pluginPart.program, ["plugin", "list", "--json"], "id") : [];
        // A list that does not read: the plugin is not checked, and the line says so (doctor's own words).
        if (plugins === null) skipped.push(`${harness} plugin: not checked, claude did not list its plugins`);
        const pluginThere = (plugins ?? []).includes("passerjack@passerjack");
        plan.parts = plan.parts.filter((p) => (p.kind === "program" ? p === pluginPart && pluginThere : p.label.endsWith(" hooks") && hooksThere));
        for (const p of plan.parts) if (p.kind === "program") Object.assign(p, { args: ["plugin", "update", "passerjack@passerjack"], undoArgs: null });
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
      onChange: (part) => changing.add(part),
    });
    const preview = [];
    if (bridge.length) {
      try {
        preview.push(...dryRunLines({ harness: "bridge", command, parts: bridge }, optionsFor(null)));
      } catch (err) {
        if (!(err instanceof SetupStop)) throw err;
        preview.push(`bridge: ${err.line}`);
        refusals += 1;
      }
    }
    for (const plan of plans) {
      // install AND update: `claude plugin update passerjack@passerjack` takes what a lookalike marketplace serves too.
      const claudePart = plan.parts.find((p) => p.kind === "program" && / (plugin|marketplace)$/.test(p.label));
      if (claudePart && command !== "remove") {
        const other = await otherMarket(ctx, claudePart.program);
        if (other) {
          preview.push(otherMarketLine(plan.harness, command === "install" ? "marketplace" : "plugin", other));
          refusals += 1;
          continue;
        }
      }
      try {
        preview.push(...dryRunLines(plan, { ...optionsFor(plan), passedOver: await passedOver(ctx, plan) }));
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
      const planCode = plan.parts.length ? await applyPlan(ctx, plan, flags) : 0;
      code = Math.max(code, planCode);
      sayLeftOut(plan);
      for (const note of plan.notes) ctx.say(note);
      // The person's next step (trust the hooks, press Connect) follows only a plan that went through AND changed
      // something (M64 SEC-06: an update printed the steps of harnesses that it did not touch).
      if (command !== "remove" && planCode === 0 && plan.applied) for (const step of plan.facts.needsYou) ctx.say(`needs you: ${step}`);
    }
    // A part that update left out is a refusal: 3 when nothing else was applied, else 1 (`settledCode`). A skip that
    // only the person can fix is 1.
    if (leftOut.size) code = Math.max(code, 3);
    if (skipProblem) code = Math.max(code, 1);
    if (code === 0 && command !== "remove") ctx.say("next: passerjack doctor");
    return settledCode(ctx, code);
  };
}

/**
 * The bridge record's undo refuses while any harness's hooks name the bridge
 * (5.3). Answers the refusal line or null.
 */
function refuseUndo(ctx, record) {
  if (record.harness !== "bridge") return null;
  const pc = planCtx(ctx);
  const using = [];
  for (const harness of HARNESS_ORDER) {
    const got = planOrStop(ctx, harness, "install", pc, {});
    const status = got.plan ? hooksStatus(got.plan) : null;
    if (status === "yes" || status === "partly") using.push(harness);
  }
  return using.length ? `undo: refused, the hooks of ${using.join(" and ")} still run the bridge` : null;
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
  const text = await ctx.readProgram(program, ["plugin", "list", "--json"]);
  let list;
  try {
    list = JSON.parse(text ?? "");
  } catch {
    return null;
  }
  const entry = (Array.isArray(list) ? list : []).find((e) => e?.id === "passerjack@passerjack");
  if (!entry) return { version: null, connect: false };
  const connect = typeof entry.installPath === "string" && fs.existsSync(path.join(entry.installPath, "bin", "connect.mjs"));
  return { version: typeof entry.version === "string" ? entry.version : null, connect };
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
  if (verdict === "trusted") add("codex hooks: ok");
  else if (verdict === "untrusted") add(`codex hooks: not trusted, so Codex does not run them. needs you: ${CODEX_TRUST_STEP}`);
  else if (verdict === "modified") add(`codex hooks: the plugin changed after you trusted its hooks, so Codex does not run them. needs you: ${CODEX_TRUST_STEP} again`);
  else if (verdict === "recorded") add(`codex hooks: trusted once, not checked after the last update of the plugin. needs you: after each update of the plugin, ${CODEX_TRUST_STEP} again`, null, false);
  else add(`codex hooks: trust not checked. needs you: after each update of the plugin, ${CODEX_TRUST_STEP} again`, null, false);
}

/**
 * THE CHECKS OF SECTION 7, in order. Each answers `{ line, fix? }`; a
 * problem with a fix carries the function that does it (as change records
 * where it changes another program's file).
 */
async function checks(ctx, flags) {
  const out = [];
  /** `preview` prints what the fix would do (D9: the plan before the question); `key` joins fixes that run one command. */
  const add = (line, fix = null, problem = !/: ok$/.test(line), preview = null, key = null) => out.push({ line, fix, problem, preview, key });
  const pc = planCtx(ctx);
  const major = Number(process.versions.node.split(".")[0]);
  add(major >= 18 ? "node: ok" : `node: ${process.versions.node}. needs you: install Node 18 or later`);
  if (!ctx.origin) add("origin: PASSERJACK_ORIGIN is refused. needs you: remove the variable");
  else if (ctx.origin !== DEFAULT_ORIGIN) add(`origin: ${ctx.origin}, a local address, not ${DEFAULT_ORIGIN}. needs you: remove PASSERJACK_ORIGIN, unless this computer tests a local server`);
  else add("origin: ok");
  if (!ctx.origin) return out;
  // The sign-in, the environment key, the file's mode.
  const sign = await signInCheck(ctx);
  add(sign.line, null, sign.code !== 0);
  const file = credentialsPath({ home: ctx.home, platform: ctx.platform });
  const envKey = String(ctx.env.PASSERJACK_API_KEY ?? "").trim();
  const saved = readCredentials(file);
  if (envKey && saved && saved.origin === ctx.origin && sign.code === 0) {
    const [a, b] = await Promise.all([readAccount(ctx.origin, envKey, { fetchImpl: ctx.fetch, userAgent: USER_AGENT }), readAccount(ctx.origin, saved.kind === "oauth" ? saved.accessToken : saved.apiKey, { fetchImpl: ctx.fetch, userAgent: USER_AGENT })]);
    add(a.kind === "ok" && b.kind === "ok" && a.id !== b.id ? "environment key: another account than the saved sign-in. needs you: remove PASSERJACK_API_KEY or sign in as that account" : "environment key: ok");
  }
  if (ctx.platform !== "win32" && fs.existsSync(file)) {
    const fileMode = fs.statSync(file).mode & 0o777;
    const dirMode = fs.statSync(path.dirname(file)).mode & 0o777;
    if (fileMode !== 0o600 || (dirMode & 0o077) !== 0) {
      add(
        "credentials file: wider than 0600 in a 0700 folder. fix: passerjack doctor --fix",
        async () => {
          fs.chmodSync(file, 0o600);
          fs.chmodSync(path.dirname(file), dirMode & 0o700);
          ctx.say("credentials file: updated");
        },
        true,
        () => ctx.say("credentials file: would be set to 0600, in a 0700 folder"),
      );
    } else add("credentials file: ok");
  }
  // Leftovers of the plugin and the bridge.
  const leftovers = countLeftovers(ctx);
  if (leftovers.total) {
    add(
      `leftovers: ${leftovers.total} old files. fix: passerjack doctor --fix`,
      async () => {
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
      },
      true,
      () => {
        // A file whose lock a run holds now stays in the run, so the dry run says so (it said `would remove:`).
        const held = new Set(leftovers.beside.filter((item) => leftoverLockHeld(ctx.base, item)).map((item) => item.path));
        for (const p of leftovers.paths) ctx.say(held.has(p) ? leftoverLine({ path: p, why: "lock" }) : `would remove: ${p}`);
      },
    );
  } else add("leftovers: ok");
  // Each harness.
  const carried = carriedPluginVersion();
  const harnesses = flags.harness ?? HARNESS_ORDER;
  let bridgeUsed = false;
  for (const harness of harnesses) {
    const got = planOrStop(ctx, harness, "install", pc, {});
    if (got.stop) {
      add(`${got.stop}. needs you: fix the variable, then run passerjack doctor again`);
      continue;
    }
    const plan = got.plan;
    if (!plan) {
      add(`${harness}: not a harness of the bridge. needs you: run passerjack help`);
      continue;
    }
    if (!plan.present) {
      if (flags.harness) add(`${harness}: not on this computer`, null, false);
      continue;
    }
    /** A fix that runs a change command for this harness, with its dry run as the preview. */
    const fixWith = (command, extra = {}) => ({
      fix: () => changeCommand(command)(ctx, [harness], { ...flags, ...extra, yes: true, "dry-run": false }),
      preview: () => changeCommand(command)(ctx, [harness], { ...flags, ...extra, yes: false, "dry-run": true }),
      key: `${command} ${harness} ${JSON.stringify(extra)}`,
    });
    const fixInstall = (why) => ({ line: why, ...fixWith("install") });
    // The engine stopped on the harness's MCP file: no fix of this harness may plan the MCP part (M64 FINAL-03).
    let mcpStopped = false;
    // The hooks, read before the MCP entry: an install plans the hooks part too and stops on a hooks file that the
    // engine refuses, and no flag leaves the hooks part out, so the MCP entry gets no install fix then (the mirror
    // of FINAL-03: `doctor --fix --yes` ended with exit 3 and `<harness>: file: does not parse`).
    const status = hooksStatus(plan);
    const hooksStopped = Boolean(status) && typeof status === "object";
    const mcpNotAdded = (why) =>
      hooksStopped ? { line: `${harness} mcp: not added${why}. needs you: fix the hooks file first, then run passerjack install ${harness}` } : fixInstall(`${harness} mcp: not added${why}. fix: passerjack install ${harness}`);
    // THE NATIVE PLUGIN (Codex, Grok Build, Antigravity): with the plugin's own hooks there, a missing hooks file or MCP
    // entry of the tool's is no problem and gets no install fix (`--fix` would add the second hook set); the tool's
    // own hooks or MCP entry BESIDE the plugin are the problem, and `passerjack remove <harness>` takes out only those.
    const native = await withNative(ctx, plan);
    const covered = native.state === "covers";
    if (covered) {
      add(`${harness} plugin: ok`);
      const both = fixWith("remove");
      if (status === "yes" || status === "partly") {
        bridgeUsed = true;
        add(`${harness} hooks: added by passerjack install beside the hooks of the plugin, so each hook runs two times. fix: passerjack remove ${harness}`, both.fix, true, both.preview, both.key);
      }
      const mcpPart = plan.parts.find((p) => p.kind === "program" && p.label === `${harness} mcp`);
      if (mcpPart?.hasRead && (await entryThere(mcpPart, ctx)) === true) {
        add(`${harness} mcp: added by passerjack install beside the server of the plugin. fix: passerjack remove ${harness}`, both.fix, true, both.preview, both.key);
      }
      if (harness === "codex") await codexTrustCheck(ctx, plan, native, flags, add);
    } else if (native.state === "old" && harness !== "grok") add(oldPluginLine(harness, plan.facts.label), null, false);
    // The MCP entry.
    const mcp = plan.facts.mcp;
    if (covered) {
      // The plugin's own server: checked above.
    } else if (mcp.kind === "program" && plan.program) {
      const mcpPart = plan.parts.find((p) => p.kind === "program" && p.label === `${harness} mcp`);
      const has = mcpPart ? await entryThere(mcpPart, ctx) : null;
      if (has === false) {
        const f = mcpNotAdded("");
        add(f.line, f.fix, true, f.preview, f.key);
      } else add(`${harness} mcp: ${has ? "ok" : "not checked, the program has no read of one entry"}`, null, false);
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
      if (stopLine !== null) add(`${harness} mcp: ${stopLine.replace(/^[a-z]+: /, "")}${where}. needs you: add the entry by hand`);
      else if (present && address !== null && address !== mcp.entry.url) {
        add(`${harness} mcp: added, with another address than ${ctx.origin}. needs you: run passerjack remove ${harness}, then passerjack install ${harness}`);
      } else if (present) add(both ? `${harness} mcp: added${where}` : `${harness} mcp: ok`, null, false);
      else {
        const f = mcpNotAdded(where);
        add(f.line, f.fix, true, f.preview, f.key);
      }
    }
    // The Claude Code plugin: the FILE, never the version alone.
    if (plan.facts.plugin) {
      const entry = await claudePlugin(ctx, plan.program);
      const other = plan.program ? await otherMarket(ctx, plan.program) : null;
      // A lookalike marketplace first; a list that does not read is a problem only when the plugins list read.
      if (other && other !== MARKETS_UNREAD) add(otherMarketLine(harness, "plugin", other));
      else if (entry === null) add(`${harness} plugin: not checked, claude did not list its plugins`, null, false);
      else if (other === MARKETS_UNREAD) add(otherMarketLine(harness, "plugin", other));
      else if (!entry.version) {
        const f = fixInstall(`${harness} plugin: not added. fix: passerjack install ${harness}`);
        add(f.line, f.fix, true, f.preview, f.key);
      } else if (!entry.connect || (carried && !atLeast(entry.version, carried))) {
        const f = fixWith("update");
        add(`${harness} plugin: ${entry.version}, older than ${carried}. fix: passerjack update ${harness}`, f.fix, true, f.preview, f.key);
      } else add(`${harness} plugin: ok`);
    }
    // The hooks (their state is read above), their Node program, and the trust gate.
    if (covered) {
      // The plugin's own hooks: checked above.
    } else if (status && typeof status === "object") add(`${harness} hooks: ${status.refusal.replace(/^[a-z]+: /, "")}. needs you: add the hooks by hand`);
    else if (status === "yes" || status === "partly") {
      bridgeUsed = true;
      const nodes = hookNodes(plan);
      const missing = nodes.filter((n) => !fs.existsSync(n));
      const hooksFix = fixWith("install", { "no-mcp": true });
      if (missing.length) add(`${harness} hooks: added, the node path does not exist. fix: passerjack update ${harness}`, hooksFix.fix, true, hooksFix.preview, hooksFix.key);
      else if (status === "partly") add(`${harness} hooks: partly added. fix: passerjack update ${harness}`, hooksFix.fix, true, hooksFix.preview, hooksFix.key);
      else add(`${harness} hooks: ok`);
      for (const step of plan.facts.needsYou.filter((s) => /trust|Enable Hooks|allow/i.test(s))) add(`${harness} hooks: the program asks for trust. needs you: ${step}`, null, false);
    } else if (status === "no") {
      // With an MCP file that the engine stops on, the install that the fix runs leaves the MCP part out: `install`
      // planned it too, refused the file, and the hooks never came (M64 FINAL-03).
      const f = mcpStopped
        ? { line: `${harness} hooks: not added. fix: passerjack install ${harness} --no-mcp`, ...fixWith("install", { "no-mcp": true }) }
        : fixInstall(`${harness} hooks: not added. fix: passerjack install ${harness}`);
      add(f.line, f.fix, true, f.preview, f.key);
    }
    // The served setup script's old backups beside the hooks file.
    const hookFile = plan.target && plan.target.kind !== "own" ? plan.target.file() : null;
    const old = hookFile ? backupsBeside(hookFile) : [];
    if (old.length) {
      add(
        `${harness} backups: ${old.length} old setup backups beside the file. fix: passerjack doctor --fix (copies them into change records)`,
        async () => {
          const t = plan.target;
          const sameOthers = (backup, current) => {
            try {
              return JSON.stringify(stripped(t, parseStrict(backup))) === JSON.stringify(stripped(t, parseStrict(current)));
            } catch {
              return plainText(current).startsWith(plainText(backup));
            }
          };
          for (const line of importBackups({ base: ctx.base, harness, file: hookFile, backups: old, sameOthers, version: TOOL_VERSION, deps: ctx.changeDeps() })) ctx.say(line);
        },
        true,
        () => {
          for (const p of old) ctx.say(`backup: ${p}, would be copied into a new change record`);
        },
      );
    }
  }
  // The bridge files: where any hooks run them, and whenever their folder is there (the same test as update's, M64
  // CONFIRM-02: hooks in a file that the engine refuses still run the bridge, and doctor never offered its update).
  if (bridgeUsed || bridgeFolderThere(ctx)) {
    const state = bridgeState(ctx, pc);
    if (state === "installed") add("bridge: ok");
    else
      add(
        `bridge: ${state}. fix: passerjack update`,
        () => changeCommand("update")(ctx, [], { ...flags, yes: true, "dry-run": false }),
        true,
        () => changeCommand("update")(ctx, [], { ...flags, yes: false, "dry-run": true }),
        "update",
      );
  }
  // The change records.
  const summary = changesSummary(ctx.base);
  if (summary.count) {
    const wide = listChanges(ctx.base).filter((r) => ctx.platform !== "win32" && (fs.statSync(r.folder).mode & 0o077) !== 0);
    add(`changes: ${summary.count} records, ${Math.max(1, Math.round(summary.size / 1024))} KB, the oldest from ${String(summary.oldest).slice(0, 10)}`, null, false);
    if (wide.length)
      add(
        `changes: ${wide.length} records are wider than 0700. fix: passerjack doctor --fix`,
        async () => {
          for (const r of wide) {
            fs.chmodSync(r.folder, 0o700);
            for (const name of fs.readdirSync(r.folder)) fs.chmodSync(path.join(r.folder, name), 0o600);
          }
        },
        true,
        () => ctx.say(`changes: ${wide.length} records would be set to 0700, their files to 0600`),
      );
    // A record that did not finish (`writing`) or does not read: only the person can settle it.
    for (const r of listChanges(ctx.base)) {
      if (r.state === "writing") add(`changes: ${r.id} did not finish. needs you: passerjack undo ${r.id} --dry-run`);
      else if (r.state === "unreadable") add(`changes: ${r.id} cannot be read. needs you: look at the folder ${r.folder}, or delete it with passerjack changes remove ${r.id}`);
    }
  }
  // The network and the clock: one GET of /api/health.
  const health = await getJson(ctx, "/api/health", null);
  if (!health.status) add("network: the server did not answer. needs you: check the network, then run passerjack doctor again");
  else {
    add("network: ok");
    const skew = health.date ? Math.abs(Date.parse(health.date) - ctx.now().getTime()) : 0;
    add(skew > 5 * 60_000 ? "clock: more than 5 minutes from the server's clock. needs you: set the clock of this computer" : "clock: ok");
  }
  if ((ctx.env.HTTPS_PROXY || ctx.env.https_proxy) && ctx.env.NODE_USE_ENV_PROXY !== "1") {
    add("proxy: HTTPS_PROXY is set, and this Node does not use it. needs you: set NODE_USE_ENV_PROXY=1 when the network needs the proxy");
  }
  // WSL: the Windows programs read the Windows home folder.
  if (ctx.platform === "linux" && /microsoft/i.test(ctx.deps.osRelease ?? os.release())) {
    add("wsl: this is WSL. needs you: the Windows programs use the Windows home folder. Run passerjack doctor in PowerShell for them", null, false);
  }
  // The tool's own version: one GET of the npm registry (D15), not with --offline.
  if (!flags.offline) add(await toolVersionLine(ctx), null, false);
  return out;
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
  const found = await checks(ctx, flags);
  for (const c of found) ctx.say(c.line);
  const problems = found.filter((c) => c.problem);
  const fixable = problems.filter((c) => c.fix);
  ctx.say(problems.length ? `problems: ${problems.length}, of which ${fixable.length} have a fix` : "problems: none");
  if (!flags.fix) {
    if (fixable.length) ctx.say("next: passerjack doctor --fix --dry-run");
    return problems.length ? 1 : 0;
  }
  if (!fixable.length) return problems.length ? 1 : 0;
  // One fix for each command: two checks of one harness (its MCP entry and its hooks) share `install`, and a
  // whole `install` of a harness does what its `install --no-mcp` does.
  const keys = new Set(fixable.map((c) => c.key).filter(Boolean));
  const seen = new Set();
  const fixes = fixable.filter((c) => {
    if (c.key === null) return true;
    if (c.key.endsWith(' {"no-mcp":true}') && keys.has(c.key.replace(' {"no-mcp":true}', " {}"))) return false;
    return !seen.has(c.key) && seen.add(c.key);
  });
  // D9: what each fix would do is printed BEFORE the question, and is the whole answer of a dry run, with the highest
  // exit code of its previews (a preview that the run would refuse answers 3, M64 SEC-04).
  let previewCode = 0;
  if (flags["dry-run"] || (ctx.isTTY && !flags.yes)) {
    for (const c of fixes) {
      const got = await c.preview?.();
      if (typeof got === "number") previewCode = Math.max(previewCode, got);
    }
  }
  if (flags["dry-run"]) return previewCode;
  const stop = await confirm(ctx, "fix", flags);
  if (stop !== null) return stop;
  let code = 0;
  for (const c of fixes) {
    const got = await c.fix();
    if (typeof got === "number") code = Math.max(code, got);
    // A fix with no exit code of its own (a mode set, backups copied into records) changed something.
    else ctx.appliedInRun = true;
  }
  const again = await checks(ctx, { ...flags, offline: true });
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
  const folders = ["agent-bridge", "agent-bridge-state", "sessions", "locks"].map((d) => path.join(ctx.base, d)).filter((d) => fs.existsSync(d));
  // --remove-changes deletes the records through `removeChanges`, never a bare delete of the folder: a record is the
  // only pointer to the files that its run left beside its target (M64 CONFIRM-04).
  const changesFolder = path.join(ctx.base, "changes");
  const withChanges = Boolean(flags["remove-changes"]) && fs.existsSync(changesFolder);
  const changeDeps = { platform: ctx.platform, lockWaitMs: ctx.deps.lockWaitMs };
  if (flags["dry-run"]) {
    const code = await changeCommand("remove")(ctx, [], { ...flags, all: true, "dry-run": true });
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
    ["remove", () => changeCommand("remove")(ctx, [], { ...flags, all: true, yes: true })],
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
  const copies = importedCopies(ctx.base);
  const deletable = found.filter((p) => {
    let bytes;
    try {
      bytes = fs.readFileSync(p);
    } catch {
      return false;
    }
    const own = sha(bytes);
    return copies.some((c) => c.importedFrom === p && c.sha === own);
  });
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
};
