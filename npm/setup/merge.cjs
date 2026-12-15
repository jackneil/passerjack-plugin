/**
 * THE STRICT JSON MERGE of the setup engine: PasserJack's hook entries added
 * to, or taken out of, a JSON settings file that the user may already have.
 * The file is parsed STRICTLY: one that does not parse (a comment, a
 * trailing comma) is refused and nothing changes, so the user adds the hooks
 * by hand (agent-bridge.md; D12 of the CLI design keeps that rule). Every
 * other entry, key and value stays; the file is written back with its own
 * indent.
 *
 * Pure: these functions take bytes or parsed values and give values or
 * bytes. The doors (`bridge/install.cjs`, the `passerjack` tool) read and
 * write the files.
 */

"use strict";

// A CommonJS file that a downloaded script embeds: require is its import.
/* eslint-disable @typescript-eslint/no-require-imports */

const { stop, roundTrips } = require("./files.cjs");
const { MARK } = require("./targets.cjs");

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const ours = (entry) => JSON.stringify(entry).includes(JSON.stringify(MARK).slice(1, -1));

/**
 * One event list with PasserJack's hooks taken out, and nothing else. A
 * group (`{ matcher?, hooks: [...] }`, the Claude Code shape) loses only the
 * INNER hooks that name the bridge: a hook of the user's own that was merged
 * into a PasserJack group stays, with the group around it. A group left with
 * no hook goes; a flat entry (`{ command }`, Cursor and Windsurf) goes when
 * it names the bridge.
 */
function withoutOurs(list) {
  const out = [];
  for (const entry of list) {
    if (isObject(entry) && Array.isArray(entry.hooks)) {
      const kept = entry.hooks.filter((hook) => !ours(hook));
      if (kept.length === entry.hooks.length) out.push(entry);
      else if (kept.length) out.push({ ...entry, hooks: kept });
    } else if (!ours(entry)) {
      out.push(entry);
    }
  }
  return out;
}

/**
 * A number token of JSON text as one canonical decimal (`<sign><digits>e<exponent>`, no leading or trailing
 * zero; zero has no sign), or null for a text that is not a JSON number. Two tokens with one canonical form are
 * one value: `1.0` and `1`, `1e2` and `100`, `-0` and `0`.
 */
function canonicalNumber(token) {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!m) return null;
  const fraction = m[3] ?? "";
  let digits = `${m[2]}${fraction}`.replace(/^0+/, "");
  if (!digits) return "0";
  let exponent = BigInt(m[4] ?? "0") - BigInt(fraction.length);
  const trailing = digits.length - digits.replace(/0+$/, "").length;
  digits = digits.slice(0, digits.length - trailing);
  exponent += BigInt(trailing);
  return `${m[1]}${digits}e${exponent}`;
}

/**
 * True when the number token `token` comes back the same after JSON.parse and
 * JSON.stringify. AN INTEGER TOKEN (an id) keeps DECIMAL identity, digit for
 * digit: above 2^53 a double loses its last digits. A token with a FRACTION OR
 * AN EXPONENT needs DOUBLE identity only: a finite value that reads as the
 * same double after the write, so every reader that uses doubles reads the
 * same value before and after (M64 CONFIRM-08: decimal identity refused
 * `0.10000000000000001` from a `%.17g` writer, and `4.9E-324`). `1e999` is
 * not finite and stays refused.
 */
function numberExact(token) {
  const n = Number(token);
  if (!Number.isFinite(n)) return false;
  if (/^-?\d+$/.test(token)) {
    const back = canonicalNumber(JSON.stringify(n));
    return back !== null && back === canonicalNumber(token);
  }
  return Number(JSON.stringify(n)) === n;
}

/**
 * What in the JSON text `text` (which JSON.parse took) would NOT come back the
 * same after JSON.parse and JSON.stringify, at every depth, or null when every
 * value does: `{ kind: "number", line }` for a number token that
 * `numberExact` refuses, `{ kind: "key", line }` for a key that occurs two
 * times in one object (JSON.parse keeps the last one; keys compare as decoded
 * strings, so `"a"` and `"\u0061"` are one key), `{ kind: "shape", line }`
 * for a nesting deeper than the stack. `line` counts from 1, at the token.
 * The write is the whole file again, so a value that does not come back would
 * change another program's setting with no line about it (M64 SEC-03: an id
 * lost its last digits, `1e999` became null, and the dry run called it
 * spacing).
 */
function jsonValueProblem(text) {
  let i = 0;
  const lineAt = (at) => {
    let n = 1;
    for (let k = 0; k < at; k += 1) if (text.charCodeAt(k) === 10) n += 1;
    return n;
  };
  const problem = (kind, at) => ({ kind, line: lineAt(at) });
  const space = () => {
    while (i < text.length && " \t\n\r".includes(text[i])) i += 1;
  };
  const string = () => {
    const start = i;
    for (i += 1; text[i] !== '"'; i += 1) if (text[i] === "\\") i += 1;
    i += 1;
    return JSON.parse(text.slice(start, i));
  };
  const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const value = () => {
    space();
    const c = text[i];
    if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      const keys = new Set();
      i += 1;
      space();
      if (text[i] === close) {
        i += 1;
        return null;
      }
      for (;;) {
        space();
        if (c === "{") {
          const at = i;
          const key = string();
          if (keys.has(key)) return problem("key", at);
          keys.add(key);
          space();
          i += 1; // The colon.
        }
        const inner = value();
        if (inner) return inner;
        space();
        const sep = text[i];
        i += 1;
        if (sep !== ",") return null;
      }
    }
    if (c === '"') {
      string();
      return null;
    }
    for (const word of ["true", "false", "null"]) {
      if (text.startsWith(word, i)) {
        i += word.length;
        return null;
      }
    }
    const at = i;
    NUMBER.lastIndex = i;
    const token = NUMBER.exec(text)?.[0];
    if (!token) return problem("shape", at);
    i += token.length;
    return numberExact(token) ? null : problem("number", at);
  };
  try {
    return value();
  } catch {
    // A nesting deeper than the stack: not a settings file that this engine writes again.
    return { kind: "shape", line: null };
  }
}

/** The fixed line of a `jsonValueProblem`: its cause and its line, never the value. */
function problemLine(found) {
  if (found.kind === "number") return `file: has a number that cannot be written back exactly (line ${found.line})`;
  if (found.kind === "key") return `file: has one key two times in one object (line ${found.line})`;
  return "file: has an unexpected shape";
}

function parseStrict(bytes) {
  if (bytes === null) return null;
  // Bytes that are not UTF-8 would be written back changed (`roundTrips`).
  if (!roundTrips(bytes)) return stop("file: has an unexpected shape");
  let text = bytes.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.trim()) return {};
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return stop("file: does not parse");
  }
  // A value that the write of the whole file would change: refused before any write (M64 SEC-03), with its cause
  // and its line (M64 CONFIRM-08).
  const found = jsonValueProblem(text);
  if (found) return stop(problemLine(found));
  return value;
}

function indentOf(bytes) {
  const m = bytes ? bytes.toString("utf8").match(/\n([ \t]+)"/) : null;
  return m ? m[1] : 2;
}

/** The container object at `keys` (made when `create`), or null. Stops on a shape it cannot be sure of. */
function containerOf(root, keys, create) {
  if (!isObject(root)) stop("file: has an unexpected shape");
  let node = root;
  for (const key of keys) {
    if (node[key] === undefined) {
      if (!create) return null;
      node[key] = {};
    }
    if (!isObject(node[key])) stop("file: has an unexpected shape");
    node = node[key];
  }
  return node;
}

/** The PasserJack part of a merge target: `{ event: entry }`, or `{ key: value }` for a named group. */
function expectedOf(t) {
  return t.key ? { [t.key]: t.value() } : t.events();
}

/** "yes" (every PasserJack entry is there, exactly), "partly" or "no". */
function mergeStatus(t, root) {
  const box = containerOf(root, t.container, false);
  if (!box) return "no";
  const want = expectedOf(t);
  let found = 0;
  let exact = 0;
  for (const [name, entry] of Object.entries(want)) {
    if (t.key) {
      if (box[name] === undefined) continue;
      found += 1;
      if (JSON.stringify(box[name]) === JSON.stringify(entry)) exact += 1;
      continue;
    }
    if (box[name] !== undefined && !Array.isArray(box[name])) stop("file: has an unexpected shape");
    const mine = (box[name] ?? []).filter(ours);
    if (!mine.length) continue;
    found += 1;
    if (mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(entry)) exact += 1;
  }
  const total = Object.keys(want).length;
  if (exact === total && found === total) return "yes";
  return found === 0 ? "no" : "partly";
}

/** `root` with every PasserJack entry taken out, and lists or containers left empty by that removed. */
function stripped(t, root) {
  const copy = JSON.parse(JSON.stringify(root));
  const box = containerOf(copy, t.container, false);
  if (!box) return copy;
  if (t.key) {
    delete box[t.key];
  } else {
    for (const name of Object.keys(expectedOf(t))) {
      if (!Array.isArray(box[name])) continue;
      const kept = withoutOurs(box[name]);
      if (kept.length) box[name] = kept;
      else delete box[name];
    }
  }
  // A container left empty compares as absent, on both sides of a verify.
  for (let depth = t.container.length; depth > 0; depth -= 1) {
    const parent = depth === 1 ? copy : containerOf(copy, t.container.slice(0, depth - 1), false);
    const key = t.container[depth - 1];
    if (parent && isObject(parent[key]) && Object.keys(parent[key]).length === 0) delete parent[key];
    else break;
  }
  return copy;
}

/** `root` with PasserJack's entries replaced by the expected ones, appended to each event's list. */
function merged(t, root) {
  const next = stripped(t, root);
  const box = containerOf(next, t.container, true);
  for (const [name, entry] of Object.entries(expectedOf(t))) {
    if (t.key) box[name] = entry;
    else box[name] = [...(Array.isArray(box[name]) ? box[name] : []), entry];
  }
  return next;
}

/** The text of `value` for a file whose old bytes are `bytes`: its indent, and a last line break. */
function textOf(value, bytes) {
  return `${JSON.stringify(value, null, indentOf(bytes))}\n`;
}

module.exports = { isObject, ours, withoutOurs, jsonValueProblem, parseStrict, indentOf, containerOf, expectedOf, mergeStatus, stripped, merged, textOf };
