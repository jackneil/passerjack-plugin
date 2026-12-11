/**
 * FILES OF PASSERJACK'S OWN and VIBE'S TOML, in the setup engine. An `own`
 * target's files (Grok Build's hooks and rule, Copilot's hooks file, the
 * Goose plugin, the opencode, Kilo Code and Amp plugins, Cline's hook files)
 * are written whole and removed whole. Vibe gets `[[hooks]]` tables appended
 * to `~/.vibe/hooks.toml`, and only that block is taken out again.
 *
 * Pure but for reads: the doors write.
 */

"use strict";

// A CommonJS file that a downloaded script embeds: require is its import.
/* eslint-disable @typescript-eslint/no-require-imports */

const { plainText, readMaybe, roundTrips, sha, stop } = require("./files.cjs");

/** The text of a TOML file's bytes. Bytes that are not UTF-8 would be written back changed (`roundTrips`). */
function tomlText(bytes) {
  if (!roundTrips(bytes)) stop("file: has an unexpected shape");
  return plainText(bytes);
}
const { MARK } = require("./targets.cjs");

/** "yes" (every file is there with PasserJack's bytes), "partly" or "no". */
function ownStatus(t) {
  let present = 0;
  let same = 0;
  const files = t.files();
  for (const f of files) {
    const bytes = readMaybe(f.path);
    if (bytes === null) continue;
    present += 1;
    if (sha(bytes) === sha(Buffer.from(f.text))) same += 1;
    else if (t.noOverwrite && !bytes.toString("utf8").includes(MARK)) stop("hooks: a hook of that name exists and is not PasserJack's");
  }
  if (same === files.length) return "yes";
  return present === 0 ? "no" : "partly";
}

/** True when `bytes` at `f.path` are PasserJack's: the bytes the engine writes, or a file that names the bridge. */
function ownFileIsOurs(f, bytes) {
  return sha(bytes) === sha(Buffer.from(f.text)) || bytes.toString("utf8").includes(MARK);
}

/** The marker of a Vibe table that PasserJack added. */
const TOML_MARK = 'name = "passerjack-';

/**
 * The TOML functions compute in `plainText` (no byte-order mark, `\n` line
 * breaks); the door writes the answer back in the file's own form
 * (`inForm`, design F3).
 */
function tomlStatus(t, bytes) {
  if (bytes === null) return "no";
  const text = tomlText(bytes);
  if (text.includes(t.block())) return "yes";
  return text.includes(TOML_MARK) ? "partly" : "no";
}

/** The file's text with PasserJack's block appended. */
function tomlAdded(t, bytes) {
  const text = bytes === null ? "" : tomlText(bytes);
  return `${text}${text && !text.endsWith("\n") ? "\n" : ""}${t.block()}`;
}

/** The file's text with PasserJack's block taken out, or null when the block is not there as written. */
function tomlRemoved(t, bytes) {
  const text = tomlText(bytes);
  const block = t.block();
  return text.includes(block) ? text.replace(block, "") : null;
}

module.exports = { ownStatus, ownFileIsOurs, TOML_MARK, tomlStatus, tomlAdded, tomlRemoved };
