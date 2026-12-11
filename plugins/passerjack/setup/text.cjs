/**
 * THE MCP TEXT INSERT of the setup engine: the PasserJack MCP entry added to
 * a program's settings file AS TEXT, so every byte of the old file stays,
 * comments included. JSON and JSONC are scanned (strings and comments
 * understood) to find the container's `{`; YAML is read line by line (there
 * is no YAML parser in Node.js), with comment lines skipped. It refuses what
 * it cannot be sure of: a file that does not parse, two containers, a
 * container that is not a map, a YAML container with an inline value.
 *
 * The served config setup script (`src/lib/setup-config-script.ts`, served at
 * `/setup/<slug>/passerjack-setup.cjs`) carries this file as its engine.
 * `src/lib/setup-text-engine.ts` is its text for the served script, made by
 * `node scripts/build-setup-engine.mjs` and pinned to this file by
 * `tests/unit/setup-text-engine.test.ts`.
 *
 * Pure: it takes text and gives text, and calls `spec.stop(line)` with one
 * fixed line when it refuses. It never prints. Plain Node 18 CommonJS with no
 * import, so it runs inside one downloaded file.
 */

"use strict";

/**
 * The engine for one client's entry.
 *
 * @param {{ format: "json" | "jsonc" | "yaml", container: string, name: string, mcpUrl: string,
 *   entry: unknown, lines: string[], list: boolean, stop: (line: string) => never }} spec
 */
function textEngine(spec) {
  const FORMAT = spec.format;
  const CONTAINER = spec.container;
  const NAME = spec.name;
  const MCP_URL = spec.mcpUrl;
  const ENTRY = spec.entry;
  const LINES = spec.lines;
  const LIST = spec.list;
  const stop = spec.stop;
  function eolOf(text) { return text.indexOf("\r\n") >= 0 ? "\r\n" : "\n"; }
  function plain(value) { return !!value && typeof value === "object" && !Array.isArray(value); }
  function same(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
  }
  function endOfString(t, i) { let j = i + 1; while (j < t.length && t[j] !== '"') j += t[j] === "\\" ? 2 : 1; return j + 1; }
  function skip(t, i) { while (i < t.length && /\s/.test(t[i])) i++; return i; }
  function clean(text) {
    const c = text.split("");
    const comments = [];
    // Where each comment starts: a remove takes a comment only when it is inside the PasserJack entry.
    const starts = [];
    // `mask[i]` is true for each character that was in a comment: a remove never takes one outside the entry.
    const mask = new Array(c.length).fill(false);
    let i = 0;
    while (i < c.length) {
      if (c[i] === '"') { i = endOfString(text, i); continue; }
      if (c[i] === "/" && c[i + 1] === "/") { const s = i; while (i < c.length && c[i] !== "\n") { mask[i] = true; c[i++] = " "; } comments.push(text.slice(s, i)); starts.push(s); continue; }
      if (c[i] === "/" && c[i + 1] === "*") {
        const e = text.indexOf("*/", i + 2);
        if (e < 0) return null;
        comments.push(text.slice(i, e + 2));
        starts.push(i);
        for (; i < e + 2; i++) { mask[i] = true; if (c[i] !== "\n") c[i] = " "; }
        continue;
      }
      if (c[i] === "\ufeff") c[i] = " ";
      i++;
    }
    let t = c.join("");
    for (i = 0; i < c.length; i++) {
      if (c[i] === '"') { i = endOfString(t, i) - 1; continue; }
      if (c[i] === ",") { const j = skip(t, i + 1); if (t[j] === "}" || t[j] === "]") c[i] = " "; }
    }
    t = c.join("");
    return { text: t, comments, mask, starts };
  }
  function parseJson(text) {
    const cleaned = clean(text);
    if (!cleaned) return null;
    try {
      const value = FORMAT === "json" ? JSON.parse(text.replace(/^\ufeff/, "")) : JSON.parse(cleaned.text);
      return { value, cleaned };
    } catch { return null; }
  }
  function locate(t) {
    let i = skip(t, 0);
    if (t[i] !== "{") return null;
    const top = i;
    let depth = 0, box = -1, count = 0, keyAt = -1;
    for (; i < t.length; i++) {
      const ch = t[i];
      if (ch === '"') {
        const e = endOfString(t, i);
        if (depth === 1 && t[skip(t, e)] === ":") {
          let key;
          try { key = JSON.parse(t.slice(i, e)); } catch { return null; }
          if (key === CONTAINER) { count++; keyAt = i; box = skip(t, skip(t, e) + 1); if (t[box] !== "{") return null; }
        }
        i = e - 1;
        continue;
      }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
    }
    return count > 1 ? null : { top, box: count ? box : -1, keyAt };
  }
  function urlOf(v) { return plain(v) ? v.url || v.serverUrl || v.uri : undefined; }
  function jsonState(text, who) {
    const parsed = parseJson(text);
    if (!parsed) stop(who + ": does not parse");
    const root = parsed.value;
    const at = locate(parsed.cleaned.text);
    const has = plain(root) && Object.prototype.hasOwnProperty.call(root, CONTAINER);
    if (!plain(root) || !at || (has && !plain(root[CONTAINER]))) stop(who + ": has an unexpected shape");
    const box = has ? root[CONTAINER] : undefined;
    const key = box ? Object.keys(box).find((k) => k.toLowerCase() === NAME || urlOf(box[k]) === MCP_URL) : undefined;
    return { root, at, cleaned: parsed.cleaned, key, entry: key === undefined ? undefined : box[key] };
  }
  function lineStart(t, i) { while (i > 0 && t[i - 1] !== "\n") i--; return i; }
  function unitOf(t) {
    const m = /\n([ \t]+)\S/.exec(t);
    return m ? (m[1][0] === "\t" ? "\t" : m[1]) : "  ";
  }
  function jsonAdd(text, state) {
    const t = state.cleaned.text;
    const eol = eolOf(text);
    const unit = unitOf(t);
    const body = (pad) => JSON.stringify(ENTRY, null, unit).split("\n").join(eol + pad);
    if (state.at.box >= 0) {
      const base = /^[ \t]*/.exec(t.slice(lineStart(t, state.at.keyAt)))[0];
      const pad = base + unit;
      const open = state.at.box + 1;
      const empty = t[skip(t, open)] === "}";
      const tail = !empty ? "," : t[open] === "}" ? eol + base : "";
      return text.slice(0, open) + eol + pad + JSON.stringify(NAME) + ": " + body(pad) + tail + text.slice(open);
    }
    const open = state.at.top + 1;
    const empty = t[skip(t, open)] === "}";
    const box = eol + unit + JSON.stringify(CONTAINER) + ": {" + eol + unit + unit + JSON.stringify(NAME) + ": " + body(unit + unit) + eol + unit + "}";
    return text.slice(0, open) + box + (empty ? eol : ",") + text.slice(open);
  }
  function lineList(text) {
    const raw = text.split(/(?<=\n)/);
    return { raw, lines: raw.map((l) => l.replace(/\r?\n$/, "").replace(/\r$/, "")) };
  }
  function indentOf(line) { return /^[ ]*/.exec(line)[0].length; }
  function content(line) { return line.trim() !== "" && !/^\s*#/.test(line); }
  function valueOf(line, keys) {
    const m = new RegExp("^\\s*(?:-\\s+)?(?:" + keys + ")\\s*:\\s*(.*?)\\s*(?:\\s#.*)?$").exec(line);
    return m ? m[1].replace(/^(["'])(.*)\1$/, "$2") : undefined;
  }
  function yamlState(text, who) {
    const { raw, lines } = lineList(text);
    const head = [];
    lines.forEach((l, n) => { const m = new RegExp("^" + CONTAINER + "\\s*:(.*)$").exec(l); if (m) head.push([n, m[1]]); });
    if (head.length > 1) stop(who + ": has an unexpected shape");
    if (head.length === 0) return { raw, lines, head: -1, items: [] };
    const [h, rest] = head[0];
    if (rest.replace(/(^|\s)#.*$/, "").trim() !== "") stop(who + ": has an unexpected shape");
    let end = h + 1;
    for (; end < lines.length; end++) {
      const l = lines[end];
      if (!content(l) || /^\s/.test(l) || (LIST && /^-(\s|$)/.test(l))) continue;
      break;
    }
    const body = [];
    for (let n = h + 1; n < end; n++) if (content(lines[n])) body.push(n);
    const first = body.length ? indentOf(lines[body[0]]) : 2;
    const starts = body.filter((n) => indentOf(lines[n]) === first && (!LIST || /^\s*-(\s|$)/.test(lines[n])));
    // Every entry sits at one indent, and a list holds items: anything else is not a shape to write into.
    if (body.some((n) => indentOf(lines[n]) < first)) stop(who + ": has an unexpected shape");
    if (body.length && LIST !== /^\s*-(\s|$)/.test(lines[body[0]])) stop(who + ": has an unexpected shape");
    const items = starts.map((s, k) => {
      const next = k + 1 < starts.length ? starts[k + 1] : end;
      let last = s;
      for (let n = s + 1; n < next; n++) if (content(lines[n])) last = n;
      const own = lines.slice(s, last + 1);
      const key = LIST
        ? own.filter((l) => content(l) && indentOf(l) <= first + 2).map((l) => valueOf(l, "name")).find((v) => v !== undefined)
        : (/^\s*(["']?)([^"'#:]+?)\1\s*:/.exec(own[0]) || [])[2];
      const url = own.map((l) => valueOf(l, "url|uri|serverUrl")).find((v) => v === MCP_URL);
      return { s, last, ours: (key !== undefined && key.toLowerCase() === NAME) || url !== undefined, text: own.join("\n") };
    });
    return { raw, lines, head: h, end, pad: " ".repeat(body.length ? first : 2), items };
  }
  function yamlAdd(text, state) {
    const eol = eolOf(text);
    const block = LINES.map((l) => state.pad + l);
    const at = state.raw.slice(0, state.head + 1).join("").length;
    const headLine = state.raw[state.head];
    if (/\n$/.test(headLine)) return text.slice(0, at) + block.join(eol) + eol + text.slice(at);
    return text.slice(0, at) + eol + block.join(eol) + text.slice(at);
  }
  function state(text, who) {
    if (FORMAT === "yaml") {
      const s = yamlState(text, who);
      const ours = s.items.find((item) => item.ours);
      return { s, present: !!ours, entryText: ours ? ours.text : "" };
    }
    const s = jsonState(text, who);
    return { s, present: s.key !== undefined, entryText: s.key === undefined ? "" : JSON.stringify(s.entry) };
  }
  function others(before, after) {
    if (FORMAT === "yaml") {
      const a = after.s, b = before.s;
      const ours = a.items.find((item) => item.ours);
      if (!ours) return [false, false];
      const lines = a.lines.slice(ours.s, ours.last + 1);
      const pad = a.pad;
      const entryOk = lines.length === LINES.length && lines.every((l, n) => l === pad + LINES[n]);
      const kept = a.lines.filter((l, n) => n < ours.s || n > ours.last);
      const old = b.lines.slice();
      while (kept.length && kept[kept.length - 1] === "") kept.pop();
      while (old.length && old[old.length - 1] === "") old.pop();
      return [kept.length === old.length && kept.every((l, n) => l === old[n]), entryOk];
    }
    const a = after.s, b = before.s;
    const entryOk = plain(a.root[CONTAINER]) && same(a.root[CONTAINER][NAME], ENTRY);
    const copy = JSON.parse(JSON.stringify(a.root));
    if (plain(copy[CONTAINER])) delete copy[CONTAINER][NAME];
    if (!Object.prototype.hasOwnProperty.call(b.root, CONTAINER) && plain(copy[CONTAINER]) && Object.keys(copy[CONTAINER]).length === 0) delete copy[CONTAINER];
    const comments = FORMAT === "json" || JSON.stringify(a.cleaned.comments) === JSON.stringify(b.cleaned.comments);
    return [same(copy, b.root) && comments, entryOk];
  }

  /** The end of the JSON value that starts at `i` in the cleaned text `t`. */
  function valueEnd(t, i) {
    if (t[i] === '"') return endOfString(t, i);
    if (t[i] !== "{" && t[i] !== "[") {
      let j = i;
      while (j < t.length && !/[,}\]\s]/.test(t[j])) j++;
      return j;
    }
    let depth = 0;
    for (let j = i; j < t.length; j++) {
      if (t[j] === '"') { j = endOfString(t, j) - 1; continue; }
      if (t[j] === "{" || t[j] === "[") depth++;
      else if (t[j] === "}" || t[j] === "]") { depth--; if (depth === 0) return j + 1; }
    }
    return t.length;
  }
  /**
   * The span of the PasserJack entry of a JSON or JSONC container: the key's first character `i`, the
   * value's end `end`, the first character after it that is not space or comment `after`, and `from`, the
   * start of the space before the key (never in a comment, never before the container's `{`). Null when the
   * container does not scan.
   */
  function entrySpan(st) {
    const t = st.cleaned.text;
    const mask = st.cleaned.mask;
    const open = st.at.box + 1;
    let i = skip(t, open);
    while (i < t.length && t[i] !== "}") {
      if (t[i] !== '"') return null;
      const e = endOfString(t, i);
      let key;
      try { key = JSON.parse(t.slice(i, e)); } catch { return null; }
      const colon = skip(t, e);
      const v = skip(t, colon + 1);
      const end = valueEnd(t, v);
      const after = skip(t, end);
      if (key === st.key) {
        let from = i;
        while (from > open && /\s/.test(t[from - 1]) && !mask[from - 1]) from--;
        return { open, i, end, after, from };
      }
      i = t[after] === "," ? skip(t, after + 1) : after;
    }
    return null;
  }
  /**
   * The text with the PasserJack entry of a JSON or JSONC container taken out, and ONE comma, and never a
   * character of a comment outside the entry: a comment on the line before the entry, or after the comma
   * before it, stays. A comment INSIDE the entry (between its key and the end of its value) goes with it.
   */
  function jsonRemove(text, st) {
    const span = entrySpan(st);
    if (!span) return null;
    const t = st.cleaned.text;
    const mask = st.cleaned.mask;
    const { open, end, after, from } = span;
    // The comma after the entry goes with it: a real one, or a trailing one (JSONC), which the cleaned text
    // shows as a space. What is between the value and that comma (a comment) stays.
    for (let k = end; k <= after; k++) {
      if (text[k] !== "," || mask[k]) continue;
      // A comment there keeps the line break before the key, so it cannot join a line comment above.
      const start = mask.slice(end, k).some(Boolean) ? span.i : from;
      return text.slice(0, start) + text.slice(end, k) + text.slice(k + 1);
    }
    // The last entry: the comma before it goes, and every comment between that comma and the entry stays.
    for (let c = from - 1; c >= open; c--) {
      if (mask[c] || /\s/.test(t[c])) continue;
      if (t[c] === ",") return text.slice(0, c) + text.slice(c + 1, from) + text.slice(end);
      break;
    }
    return text.slice(0, from) + text.slice(end);
  }
  /** How many lines of `text` the PasserJack entry touches (its own lines): 0 when it is not there. */
  function ownLines(text, st) {
    if (!st.present) return 0;
    if (FORMAT === "yaml") { const ours = st.s.items.find((item) => item.ours); return ours ? ours.last - ours.s + 1 : 0; }
    const span = entrySpan(st.s);
    if (!span) return 0;
    return text.slice(lineStart(text, span.i), span.end).split("\n").length;
  }
  /** The comments of a JSON or JSONC file that are inside the PasserJack entry's span, as indexes of `comments`. */
  function insideEntry(st) {
    const span = entrySpan(st);
    if (!span) return [];
    const out = [];
    st.cleaned.starts.forEach((at, n) => { if (at >= span.i && at < span.end) out.push(n); });
    return out;
  }
  /**
   * How many comments a remove takes out with the PasserJack entry: JSON and JSONC, the comments inside its
   * span; YAML, the comment lines among its own lines. 0 when it is not there.
   */
  function entryComments(st) {
    if (!st.present) return 0;
    if (FORMAT === "yaml") {
      const ours = st.s.items.find((item) => item.ours);
      return ours ? st.s.lines.slice(ours.s, ours.last + 1).filter((l) => /^\s*#/.test(l)).length : 0;
    }
    return FORMAT === "json" ? 0 : insideEntry(st.s).length;
  }
  /**
   * The engine's own check of a remove (D4): the file after it is the file before it with the PasserJack
   * entry taken out and nothing else. JSON and JSONC: the same value with that one key deleted, and the same
   * comments but the ones inside the entry (they go with it, and the tool's dry run counts them:
   * `entryComments`); YAML: the same lines but the entry's own.
   */
  function removedOthers(before, after) {
    if (after.present || !before.present) return false;
    if (FORMAT === "yaml") {
      const ours = before.s.items.find((item) => item.ours);
      const kept = before.s.lines.filter((l, n) => n < ours.s || n > ours.last);
      const now = after.s.lines.slice();
      while (kept.length && kept[kept.length - 1] === "") kept.pop();
      while (now.length && now[now.length - 1] === "") now.pop();
      return kept.length === now.length && kept.every((l, n) => l === now[n]);
    }
    const copy = JSON.parse(JSON.stringify(before.s.root));
    delete copy[CONTAINER][before.s.key];
    const inside = new Set(FORMAT === "json" ? [] : insideEntry(before.s));
    const kept = before.s.cleaned.comments.filter((_, n) => !inside.has(n));
    const comments = FORMAT === "json" || JSON.stringify(after.s.cleaned.comments) === JSON.stringify(kept);
    return same(copy, after.s.root) && comments;
  }
  /** The text with the PasserJack item of a YAML container taken out, line by line. */
  function yamlRemove(st) {
    const ours = st.items.find((item) => item.ours);
    if (!ours) return null;
    return st.raw.slice(0, ours.s).join("") + st.raw.slice(ours.last + 1).join("");
  }
  /** The text with the entry added (the state says it is not there). */
  function add(text, st) {
    return FORMAT === "yaml" ? yamlAdd(text, st.s) : jsonAdd(text, st.s);
  }
  /** The text with the entry taken out, or null when it is not there or cannot be found as text. */
  function remove(text, st) {
    if (!st.present) return null;
    return FORMAT === "yaml" ? yamlRemove(st.s) : jsonRemove(text, st.s);
  }
  return { eolOf, plain, same, parseJson, state, add, remove, others, removedOthers, ownLines, entryComments };
}

module.exports = { textEngine };
