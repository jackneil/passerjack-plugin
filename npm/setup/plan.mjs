/**
 * THE PLAN OF ONE HARNESS: the parts that `install`, `update` and `remove`
 * apply (`changes.mjs`), each with the engine's own check, and the lines of
 * the dry run (design 5.4).
 *
 * THE DRY RUN PRINTS ONLY PASSERJACK'S OWN LINES (D4). A settings file can
 * hold the keys of other servers, and an agent's Bash tool sends every
 * printed line into a conversation. So for each file it prints the path, the
 * size, the mode, each PasserJack entry that it adds or takes out IN FULL
 * (these carry paths and the MCP address, never a key), the count of other
 * entries that stay and the count of other lines that change, and nothing
 * else: never a context line. The count of other lines must be zero (a text
 * insert) or spacing only (a strict JSON file written again). Anything else
 * is a bug: `check` answers false, and the tool stops with exit 10 before it
 * writes.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { linkOf, prepareFile, realPathOf } from "./changes.mjs";
import { CLAUDE_MARKET_THERE, CLAUDE_PLUGIN_THERE, PLUGIN_REPO, harnessFacts, mcpFileOf } from "./catalog.mjs";

/** The bridge in a hook command, in a settings file as written (a JSON string doubles each Windows backslash). */
const BRIDGE_IN_TEXT = /agent-bridge[\\/]+bridge[\\/]+bridge\.mjs/;

const require = createRequire(import.meta.url);
const { SetupStop, stop, plainText, inForm, textFormOf, roundTrips } = require("./files.cjs");
const { makeTargets, harnessHome } = require("./targets.cjs");
const { ours, parseStrict, containerOf, expectedOf, mergeStatus, stripped, merged, textOf } = require("./merge.cjs");
const { ownStatus, ownFileIsOurs, tomlStatus, tomlAdded, tomlRemoved } = require("./own.cjs");
const { textEngine } = require("./text.cjs");

const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const readMaybe = (file) => {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    return stop("file: cannot be read");
  }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const modeText = (file) => {
  try {
    return `0${(fs.statSync(file).mode & 0o777).toString(8)}`;
  } catch {
    return "none";
  }
};

/** How many lines of `before` are not lines of `after` (a multiset): the "other lines" count. */
export function changedLines(before, after) {
  const left = new Map();
  for (const line of after.split("\n")) left.set(line, (left.get(line) ?? 0) + 1);
  let changed = 0;
  for (const line of before.split("\n")) {
    const n = left.get(line) ?? 0;
    if (n > 0) left.set(line, n - 1);
    else changed += 1;
  }
  return changed;
}

/** True when `after` is `before` with characters taken out only: every character of `after` is one of `before`, in order. */
function onlyDeletes(before, after) {
  let j = 0;
  for (let i = 0; i < before.length && j < after.length; i += 1) if (before[i] === after[j]) j += 1;
  return j === after.length;
}

/** True when `after` is `before` with ONE span inserted (or, with `removed`, taken out): every other byte the same. */
function oneSpan(before, after) {
  const [short, long] = before.length <= after.length ? [before, after] : [after, before];
  let head = 0;
  while (head < short.length && short[head] === long[head]) head += 1;
  let tail = 0;
  while (tail < short.length - head && short[short.length - 1 - tail] === long[long.length - 1 - tail]) tail += 1;
  return head + tail >= short.length;
}

/**
 * The context of one computer that the plan needs.
 *
 * @typedef {{ home: string, platform: string, env: Record<string, string | undefined>, cwd: string, origin: string,
 *   node: string, files: Record<string, string>, version: string }} PlanContext
 */

/**
 * The text engine for one MCP text target.
 */
function textEngineFor(mcp) {
  return textEngine({
    format: mcp.format,
    container: mcp.container,
    name: "passerjack",
    mcpUrl: mcp.entry.url,
    entry: mcp.entry,
    lines: [],
    list: false,
    stop,
  });
}

/**
 * The address of the PasserJack entry in the text of an MCP file (`url`,
 * `serverUrl` or `uri`), or null when there is no entry, the file does not
 * read, or the format is YAML. Doctor compares it with this run's own
 * address; it never prints it (D4: the file's value is the person's).
 */
export function mcpEntryAddress(mcp, text) {
  if (mcp.format === "yaml") return null;
  try {
    const st = textEngineFor(mcp).state(text, "file");
    const entry = st.present ? st.s.entry : null;
    const url = entry && typeof entry === "object" ? (entry.url ?? entry.serverUrl ?? entry.uri) : undefined;
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Whether the text of an MCP file holds the PasserJack entry, as the text
 * engine reads it (`state`): a commented-out entry, or a key of that name
 * outside the container, is not the entry. False when the text does not read
 * (M64 SEC-07: doctor said `ok` for a commented-out entry while install
 * added one).
 */
export function mcpEntryPresent(mcp, text) {
  try {
    return textEngineFor(mcp).state(text, "file").present === true;
  } catch {
    return false;
  }
}

/**
 * The engine's answer for the text of an MCP file: `{ present }`, or `{ stop:
 * line }` when the engine stops on the file (a broken bracket elsewhere, a
 * container that is not a map) with its own fixed line. Doctor names the stop
 * as the hooks check does, with no fix: an install would refuse the same file
 * (M64 CONFIRM-10: doctor said `not added. fix: passerjack install <harness>`,
 * and `--fix` then ended with that refusal). Bytes that are not UTF-8 are the
 * install's own refusal (`file: has an unexpected shape`).
 *
 * @param {any} mcp
 * @param {Buffer} bytes
 * @returns {{ present: boolean } | { stop: string }}
 */
export function mcpEntryState(mcp, bytes) {
  if (!roundTrips(bytes)) return { stop: "file: has an unexpected shape" };
  try {
    return { present: textEngineFor(mcp).state(bytes.toString("utf8"), "file").present === true };
  } catch (err) {
    if (err instanceof SetupStop) return { stop: err.line };
    throw err;
  }
}

/** The MCP part of a text target, for `command` (install, update or remove). */
function textMcpPart(facts, command) {
  const mcp = facts.mcp;
  const T = textEngineFor(mcp);
  const { file } = mcpFileOf(
    mcp,
    (f) => {
      const b = readMaybe(f);
      return b === null ? null : b.toString("utf8");
    },
    (text) => mcpEntryPresent(mcp, text),
  );
  const label = `${facts.harness} mcp`;
  return {
    kind: "file",
    path: file,
    label,
    writesWhileRunning: facts.writesWhileRunning,
    compute(before) {
      if (before === null) {
        if (command === "remove") return null;
        return { bytes: Buffer.from(`${JSON.stringify(mcp.full, null, 2)}\n`), mode: 0o600 };
      }
      const text = before.toString("utf8");
      const st = T.state(text, "file");
      if (command === "remove") {
        if (!st.present) return null;
        const left = T.remove(text, st);
        if (left === null) return stop("file: has an unexpected shape");
        return { bytes: Buffer.from(left) };
      }
      if (st.present) return null;
      return { bytes: Buffer.from(T.add(text, st)) };
    },
    check(before, after) {
      const a = after.toString("utf8");
      if (before === null) return same(JSON.parse(a), mcp.full);
      const b = before.toString("utf8");
      const sb = T.state(b, "file");
      const sa = T.state(a, "file");
      // A remove takes out the entry and one comma (two spans when a comment sits between them): characters
      // are only deleted, and the value and the comments are the same but the entry.
      if (command === "remove") return onlyDeletes(b, a) && T.removedOthers(sb, sa);
      if (!oneSpan(b, a)) return false;
      const [others, entry] = T.others(sb, sa);
      return others && entry;
    },
    stillOurs(bytes) {
      const st = T.state(bytes.toString("utf8"), "file");
      return command === "remove" ? !st.present : st.present;
    },
    describe(before) {
      const verb = command === "remove" ? "takes out" : "adds";
      const sign = command === "remove" ? "-" : "+";
      const text = before === null ? "" : before.toString("utf8");
      const st = before === null ? null : T.state(text, "file");
      const box = st?.s.root?.[mcp.container];
      const others = box && typeof box === "object" ? Object.keys(box).filter((k) => k !== st.s.key).length : 0;
      // Lines of the person's part of the file that change: counted, never a constant. An add counts the
      // lines of before that the new text does not hold; a remove the same, less the entry's own lines.
      const next = this.compute(before);
      let changed = 0;
      if (before !== null && next?.bytes) {
        const b = plainText(before);
        const a = plainText(next.bytes);
        changed = command === "remove" ? Math.max(0, changedLines(b, a) - T.ownLines(b, T.state(b, "file"))) : changedLines(b, a);
      }
      // A comment inside the PasserJack entry goes with it (`entryComments`): counted, never printed.
      const gone = command === "remove" && st ? T.entryComments(st) : 0;
      return [
        `${verb}: ${mcp.container}.passerjack, 1 entry`,
        `${sign} ${JSON.stringify(mcp.entry)}`,
        ...(gone ? [`comments in the PasserJack entry: ${gone}, taken out with it`] : []),
        `other entries: ${others}, unchanged`,
        `other lines: ${changed} changed`,
      ];
    },
  };
}

/** The hooks part of a merge target. */
function mergePart(harness, t, command, writesWhileRunning) {
  return {
    kind: "file",
    path: t.file(),
    label: `${harness} hooks`,
    writesWhileRunning,
    compute(before) {
      const root = before === null ? JSON.parse(JSON.stringify(t.seed)) : parseStrict(before);
      const status = mergeStatus(t, root);
      if (command === "remove") {
        if (before === null || status === "no") return null;
        return { bytes: inForm(textOf(stripped(t, root), before), textFormOf(before)) };
      }
      if (status === "yes") return null;
      return { bytes: inForm(textOf(merged(t, root), before), textFormOf(before)), mode: 0o600 };
    },
    check(before, after) {
      const b = before === null ? JSON.parse(JSON.stringify(t.seed)) : parseStrict(before);
      const a = parseStrict(after);
      if (!same(stripped(t, a), stripped(t, b))) return false;
      return mergeStatus(t, a) === (command === "remove" ? "no" : "yes");
    },
    stillOurs(bytes) {
      let root;
      try {
        root = parseStrict(bytes);
      } catch {
        return false;
      }
      return mergeStatus(t, root) === (command === "remove" ? "no" : "yes");
    },
    describe(before) {
      const lines = [];
      const root = before === null ? JSON.parse(JSON.stringify(t.seed)) : parseStrict(before);
      const box = containerOf(root, t.container, false) ?? {};
      const prefix = t.container.length ? `${t.container.join(".")}.` : "";
      const verb = command === "remove" ? "takes out" : "adds";
      const sign = command === "remove" ? "-" : "+";
      // A remove prints the ENGINE'S OWN ENTRY (`expectedOf`), never a value of the file: a hook, a field or a
      // value that the person put in or beside a PasserJack entry can hold a key (D4). What the file holds
      // that is not the engine's entry is only counted (`ourPart`): the person's hooks in a PasserJack group
      // stay (`withoutOurs`), and the fields that differ go with the entry or stay with the group.
      const counts = { kept: 0, groupKept: 0, groupGone: 0, entry: 0 };
      for (const [name, entry] of Object.entries(expectedOf(t))) {
        let n = 1;
        if (command === "remove") {
          const found = ourPart(t, box[name], entry);
          n = found.n;
          for (const key of Object.keys(counts)) counts[key] += found[key];
        }
        if (!n) continue;
        lines.push(`${verb}: ${prefix}${name}, ${n} ${n === 1 ? "entry" : "entries"}`);
        lines.push(`${sign} ${JSON.stringify(entry)}`);
      }
      if (counts.kept) lines.push(`other hooks in the group: ${counts.kept}, kept`);
      if (counts.groupKept) lines.push(`other fields in the PasserJack group: ${counts.groupKept}, kept`);
      if (counts.groupGone) lines.push(`other fields in the PasserJack group: ${counts.groupGone}, taken out with it`);
      if (counts.entry) lines.push(`other fields in the PasserJack entry: ${counts.entry}, taken out with it`);
      const left = containerOf(stripped(t, root), t.container, false) ?? {};
      const others = Object.values(left).reduce((n, v) => n + (Array.isArray(v) ? v.length : 1), 0);
      lines.push(`other entries: ${others}, unchanged`);
      const next = this.compute(before);
      // Lines of the person's part of the file that the new text does not hold: only spacing can move (a strict JSON file is written again).
      const changed =
        before === null || !next || next.bytes === null
          ? 0
          : command === "remove"
            ? changedLines(plainText(next.bytes), plainText(before))
            : changedLines(plainText(before), plainText(next.bytes));
      lines.push(changed ? `other lines: ${changed} changed (spacing only)` : "other lines: 0 changed");
      return lines;
    },
  };
}

/** True for a JSON object that is not an array. */
const plainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * How many values of `actual` are not the engine's own (`expected`): a field
 * that `expected` does not have counts 1, a field of both counts what differs
 * in it, and two values that are not both objects or both lists count 1 when
 * they differ. Zero when `actual` is `expected`.
 */
export function fieldsNotOurs(actual, expected) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) return 0;
  if (plainObject(actual) && plainObject(expected)) {
    let n = 0;
    for (const [field, v] of Object.entries(actual)) n += Object.prototype.hasOwnProperty.call(expected, field) ? fieldsNotOurs(v, expected[field]) : 1;
    return n;
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    let n = 0;
    actual.forEach((v, i) => {
      n += i < expected.length ? fieldsNotOurs(v, expected[i]) : 1;
    });
    return n;
  }
  return 1;
}

/**
 * What a remove takes out of one event list (or one named group), as COUNTS
 * only: `n`, the PasserJack entries that go (PasserJack's inner hooks of a
 * group, a flat entry, or the named group); `kept`, the person's hooks in a
 * PasserJack group, which stay; `groupKept` and `groupGone`, the fields of a
 * PasserJack group that are not the engine's (the group stays while a hook
 * of the person's is in it, else it goes); `entry`, the fields of the
 * PasserJack entries that are not the engine's (they go with the entry).
 * The caller prints the engine's own entry, never one of these values.
 */
function ourPart(t, value, expected) {
  const counts = { n: 0, kept: 0, groupKept: 0, groupGone: 0, entry: 0 };
  if (value === undefined) return counts;
  if (t.key) {
    // The named group is PasserJack's, and it goes whole.
    counts.n = 1;
    counts.groupGone = fieldsNotOurs(value, expected);
    return counts;
  }
  const inner = plainObject(expected) && Array.isArray(expected.hooks) ? expected.hooks[0] : undefined;
  for (const entry of (Array.isArray(value) ? value : []).filter(ours)) {
    if (plainObject(entry) && Array.isArray(entry.hooks)) {
      const mine = entry.hooks.filter(ours);
      const theirs = entry.hooks.length - mine.length;
      counts.n += mine.length;
      counts.kept += theirs;
      for (const hook of mine) counts.entry += fieldsNotOurs(hook, inner);
      // The group's own fields: the engine writes only `hooks` (and what its expected group holds).
      let group = 0;
      for (const [field, v] of Object.entries(entry)) if (field !== "hooks") group += plainObject(expected) && Object.prototype.hasOwnProperty.call(expected, field) ? fieldsNotOurs(v, expected[field]) : 1;
      if (theirs) counts.groupKept += group;
      else counts.groupGone += group;
    } else {
      // A flat entry (Cursor, Windsurf) goes whole.
      counts.n += 1;
      counts.entry += fieldsNotOurs(entry, expected);
    }
  }
  return counts;
}

/**
 * Whether the bytes at a path of an own target are the TOOL'S: the engine's own answer (`ownFileIsOurs`), or a text
 * that names the tool's bridge with a doubled backslash, as JSON writes a Windows path (the engine's marker has one).
 * The rule that Grok Build's plugin writes at the tool's path names the PLUGIN'S bridge, so it is not the tool's.
 */
export const isToolFile = (f, bytes) => ownFileIsOurs(f, bytes) || BRIDGE_IN_TEXT.test(bytes.toString("utf8"));

/** The parts of an own target: one per file, written whole and removed whole. */
function ownParts(harness, t, command) {
  if (command !== "remove") ownStatus(t); // Stops on a file of that name that is not PasserJack's (Cline).
  return t.files().map((f) => ({
    kind: "file",
    path: f.path,
    label: `${harness} hooks`,
    compute(before) {
      if (command === "remove") return before !== null && isToolFile(f, before) ? { bytes: null } : null;
      if (before !== null && sha(before) === sha(Buffer.from(f.text))) return null;
      return { bytes: Buffer.from(f.text), mode: t.executable ? 0o700 : 0o600 };
    },
    check(before, after) {
      return after.equals(Buffer.from(f.text));
    },
    describe() {
      return [`${command === "remove" ? "takes out" : "adds"}: ${path.basename(f.path)}, PasserJack's own file`];
    },
  }));
}

/** The hooks part of Vibe's TOML. */
function tomlPart(harness, t, command) {
  return {
    kind: "file",
    path: t.file(),
    label: `${harness} hooks`,
    compute(before) {
      const status = tomlStatus(t, before);
      if (command === "remove") {
        if (before === null) return null;
        const left = tomlRemoved(t, before);
        return left === null ? null : { bytes: inForm(left, textFormOf(before)) };
      }
      if (status === "yes") return null;
      if (status === "partly") return stop("hooks: an older PasserJack block is in the file; restore it first");
      return { bytes: inForm(tomlAdded(t, before), textFormOf(before)), mode: 0o600 };
    },
    check(before, after) {
      const b = before === null ? "" : plainText(before);
      const a = plainText(after);
      return command === "remove" ? a === b.replace(t.block(), "") : a === `${b}${b && !b.endsWith("\n") ? "\n" : ""}${t.block()}`;
    },
    describe() {
      return [`${command === "remove" ? "takes out" : "adds"}: [[hooks]] passerjack-*, 5 tables`, "other lines: 0 changed"];
    },
  };
}

/**
 * The update of the Claude Code plugin. THE MARKETPLACE FIRST: `claude plugin update` reads the marketplace's copy on
 * this computer. A Claude Code before 2.1.97 did not refresh a git marketplace itself and answered "already at the
 * latest version" from the old copy, and one before 2.1.336 said the same when the refresh failed (its changelog;
 * anthropics/claude-code #29071i). The refresh changes nothing where the program does it too, and
 * `/setup/claude-code` runs the same two commands. With no marketplace in the list there is nothing to refresh.
 * Neither has an undo.
 */
export const claudeUpdateParts = (harness, program, { market = true } = {}) => [
  ...(market ? [{ kind: "program", label: `${harness} marketplace`, program, args: ["plugin", "marketplace", "update", "passerjack"], undoArgs: null }] : []),
  { kind: "program", label: `${harness} plugin`, program, args: ["plugin", "update", "passerjack@passerjack"], undoArgs: null },
];

/**
 * The program parts of `update` and `remove` for a harness whose own PasserJack plugin covers it: the program's own
 * plugin commands (`pluginCommands` in the catalog). `native` is `nativePlugin`'s answer. `undoAdds` (a remove): the
 * source of the plugin is PasserJack's own repository (`pluginSource`), so the undo can add it again. With another
 * source, or none that the tool can read, the remove has NO undo command: the tool never fetches such a plugin.
 */
export function nativePluginParts({ harness, facts, program }, native, command, { undoAdds = false } = {}) {
  const commands = facts.pluginCommands;
  if (command === "remove") {
    return [{ kind: "program", label: `${harness} plugin`, program, args: commands.remove(native), undoArgs: undoAdds ? commands.add(native) : null, ...commands.there(native), nothingToUndoWhen: "present" }];
  }
  return commands.update(native).map(({ part, args }) => ({ kind: "program", label: `${harness} ${part}`, program, args, undoArgs: null }));
}

/**
 * THE PLAN of `command` for `harness` on this computer. Answers `{ facts,
 * parts, present }`: the engine target and the catalog's facts, and the
 * parts that `applyChange` takes (a program part needs `programPath(name)`,
 * an absolute path or null).
 *
 * @param {{ harness: string, command: "install" | "update" | "remove", ctx: PlanContext,
 *   programPath: (name: string) => string | null, noMcp?: boolean }} options
 */
export function planHarness({ harness, command, ctx, programPath, noMcp = false }) {
  const { targets } = makeTargets({ home: ctx.home, platform: ctx.platform, node: ctx.node, env: ctx.env, cwd: ctx.cwd, files: ctx.files, version: ctx.version });
  const own = (name, fallback) => harnessHome(name, { env: ctx.env, home: ctx.home, cwd: ctx.cwd, platform: ctx.platform }) ?? fallback;
  const facts = harnessFacts(harness, { home: ctx.home, origin: ctx.origin, harnessHome: own });
  if (!facts) return null;
  facts.harness = harness;
  const program = facts.program ? programPath(facts.program) : null;
  const t = facts.hooks ? targets[facts.hooks] : null;
  const hookDir = t ? path.dirname(t.kind === "own" ? t.files()[0].path : t.file()) : null;
  // A harness whose folder another program makes too (`presentBy: "files"`, Gemini CLI's ~/.gemini) counts by its own
  // files, or by PasserJack's hooks in its hooks file, so `doctor` and `update` still see an install of before.
  const ourHooksThere = () => {
    try {
      return t.kind !== "own" && BRIDGE_IN_TEXT.test(fs.readFileSync(t.file(), "utf8"));
    } catch {
      return false;
    }
  };
  const present =
    Boolean(program) ||
    facts.folders.some((d) => fs.existsSync(d)) ||
    (facts.presentBy === "files" ? t !== null && ourHooksThere() : hookDir !== null && harness !== "claude-code" && fs.existsSync(hookDir));
  const parts = [];
  const notes = [];
  if (!noMcp) {
    if (facts.mcp.kind === "program") {
      if (!program) notes.push(`${harness} mcp: needs you: install ${facts.label}, then run the command again`);
      else {
        parts.push({
          kind: "program",
          label: `${harness} mcp`,
          program,
          args: command === "remove" ? facts.mcp.remove : facts.mcp.add,
          undoArgs: command === "remove" ? facts.mcp.add : facts.mcp.remove,
          has: facts.mcp.has,
          // How `has` is read (`entryThere` in `native.mjs`): Antigravity's list, by the row of `passerjack`.
          ...(facts.mcp.hasRead ? { hasRead: facts.mcp.hasRead } : {}),
          // The answer of `has` that leaves the undo nothing to do: a remove is undone by an add, which an entry that
          // is there again needs no more; an add by a remove, which an entry that is gone needs no more (M64 SEC-02).
          nothingToUndoWhen: command === "remove" ? "present" : "absent",
        });
      }
    } else if (facts.mcp.kind === "text") {
      parts.push(textMcpPart(facts, command));
    } else if (command !== "remove") {
      notes.push(`${harness} mcp: needs you: ${facts.mcp.why}`);
    }
  }
  if (facts.plugin) {
    if (!program) notes.push(`${harness} plugin: needs you: install ${facts.label}, then run the command again`);
    else if (command === "remove") {
      parts.push({ kind: "program", label: `${harness} plugin`, program, args: ["plugin", "uninstall", "passerjack@passerjack"], undoArgs: ["plugin", "install", "passerjack@passerjack"], ...CLAUDE_PLUGIN_THERE, nothingToUndoWhen: "present" });
    } else if (command === "update") {
      parts.push(...claudeUpdateParts(harness, program));
    } else {
      parts.push({ kind: "program", label: `${harness} marketplace`, program, args: ["plugin", "marketplace", "add", PLUGIN_REPO], undoArgs: ["plugin", "marketplace", "remove", "passerjack"], ...CLAUDE_MARKET_THERE, nothingToUndoWhen: "absent" });
      parts.push({ kind: "program", label: `${harness} plugin`, program, args: ["plugin", "install", "passerjack@passerjack"], undoArgs: ["plugin", "uninstall", "passerjack@passerjack"], ...CLAUDE_PLUGIN_THERE, nothingToUndoWhen: "absent" });
    }
  }
  if (t) {
    if (harness === "cline" && ctx.platform === "win32") notes.push("cline hooks: this program has no hooks on Windows");
    else if (t.kind === "merge") parts.push(mergePart(harness, t, command, facts.writesWhileRunning));
    else if (t.kind === "own") parts.push(...ownParts(harness, t, command));
    else parts.push(tomlPart(harness, t, command));
  }
  return { harness, command, facts, target: t, parts, notes, present, program };
}

/**
 * The lines of a dry run of `plan` (5.4): it writes nothing (no record, no
 * lock file). Each file: its REAL path (and the link that leads there), size
 * and mode, and `describe`; each program part: the exact argument list. A
 * part with nothing to do says so.
 *
 * It runs 5.2 steps 2 to 6 as the run does, through the run's own function
 * (`prepareFile`, M64 SEC-04 and CONFIRM-01): a part with nothing to write
 * says so, whatever runs; a part with bytes to write in a file that this user
 * cannot write, or whose program runs (`running(part)`, which the caller read
 * before, because the read is not synchronous), prints the run's own refusal
 * and calls `onRefusal(part)`, so the dry run never says yes to a change that
 * the run refuses. A file that cannot be read, bytes that are not UTF-8 and a
 * stop of the engine throw `SetupStop`, as the run stops on them: the caller
 * prints `<harness>: <line>` and counts a refusal.
 *
 * `onChange(part)` is called for each part that the run would change (a
 * program part, a file part with bytes to write), so the caller knows that
 * there is something to apply without reading the lines.
 *
 * `passedOver` holds the parts that the run passes over (a program part, or a
 * part that an earlier plan of the same `doctor --fix` changes), each with
 * the run's own line (`<label>: already added` or `not added`, read by the
 * caller with the run's own function): the dry run prints that line and no
 * `program change:` for them (1.0.1: `install claude-code` said it would run
 * `claude plugin install` and asked, and the run then passed over all of it).
 *
 * ONE LINE OF NOTHING FOR EACH LABEL, as the run prints one line for each
 * label: `<label>: already added` (or `not added`) only when no part of that
 * label changes or is refused (1.0.1: the bridge printed twelve `adds:` lines
 * and then `bridge files: already added` for its `origin.txt` part).
 *
 * @param {any} plan
 * @param {{ platform?: string, running?: (part: any) => boolean, onRefusal?: (part: any, lines: string[]) => void,
 *   onChange?: (part: any) => void, passedOver?: Map<any, string> }} [options]
 */
export function dryRunLines(plan, { platform = process.platform, running = () => false, onRefusal = () => {}, onChange = () => {}, passedOver = new Map() } = {}) {
  const lines = [];
  /** The one line of nothing of each label, by its index in `lines`, and the labels with a part that is not nothing. */
  const nothingAt = new Map();
  const busy = new Set();
  const nothing = (label, line) => {
    if (!nothingAt.has(label)) nothingAt.set(label, lines.push(line) - 1);
  };
  for (const part of plan.parts) {
    if (passedOver.has(part)) {
      nothing(part.label, passedOver.get(part));
      continue;
    }
    if (part.kind === "program") {
      busy.add(part.label);
      lines.push(`program change: ${part.label}, would run: ${[part.program, ...part.args].join(" ")}`);
      onChange(part);
      continue;
    }
    const real = realPathOf(part.path);
    const via = linkOf(part.path);
    const prepared = prepareFile(part, real, { platform, running: () => running(part) });
    if (prepared.refuse) {
      busy.add(part.label);
      lines.push(`change: ${part.label} (dry run, nothing written)`, `file: ${real}`);
      if (via) lines.push(`file: a link to ${real}, the change goes there`);
      lines.push(...prepared.refuse);
      onRefusal(part, prepared.refuse);
      continue;
    }
    if (prepared.nothing) {
      nothing(part.label, `${part.label}: ${plan.command === "remove" ? "not added" : "already added"}`);
      continue;
    }
    const { before, next } = prepared;
    // The engine's own check, as `applyChange` runs it: a dry run never says yes to a change that the run
    // stops with exit 10 (the shell answers a throw with exit 10 too).
    if (next.bytes && part.check && !part.check(before, next.bytes)) throw new Error("the engine's own check of a dry run failed");
    busy.add(part.label);
    onChange(part);
    lines.push(`change: ${part.label} (dry run, nothing written)`);
    lines.push(`file: ${real}, ${before === null ? 0 : before.length} bytes, mode ${modeText(real)}`);
    if (via) lines.push(`file: a link to ${real}, the change goes there`);
    if (before !== null) lines.push("backup: would be saved in a new change record");
    lines.push(...part.describe(before));
  }
  const drop = new Set([...nothingAt].filter(([label]) => busy.has(label)).map(([, at]) => at));
  return lines.filter((_, at) => !drop.has(at));
}
