/**
 * THE SETUP ENGINE'S FILE HELPERS: the one copy of the reads, the atomic
 * write, the backup beside a file and the words that stop a run. The served
 * bridge setup script (`bridge/install.cjs`, through
 * `src/lib/agent-bridge-script.ts`) uses them (`.claude/rules/agent-bridge.md`).
 *
 * CommonJS on purpose: the served script is ONE downloaded `.cjs` file, and
 * the route embeds each engine file in it as a module. Node 18 cannot
 * `require` an ES module, so no file in `setup/` imports `bin/`.
 *
 * NOTHING HERE PRINTS a line of a settings file, an error message or a
 * stack: a settings file can hold the keys of other servers. A failure is a
 * `SetupStop` with one fixed line, which the door prints.
 */

"use strict";

// A CommonJS file that a downloaded script embeds: require is its import.
/* eslint-disable @typescript-eslint/no-require-imports */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

/** A stop with one fixed line. The door prints the line and exits 1. */
class SetupStop extends Error {
  constructor(line) {
    super("setup stop");
    this.line = line;
  }
}

function stop(line) {
  throw new SetupStop(line);
}

const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/**
 * True when `bytes` are UTF-8 that decodes and encodes back to the same
 * bytes. The engine computes in text: a byte that is not UTF-8 (a Latin-1
 * letter in another entry's path) would be written back as EF BF BD, and the
 * engine's own check compares text, so it cannot see that. Such a file is
 * refused: `file: has an unexpected shape`.
 */
function roundTrips(bytes) {
  return Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes);
}

/** The bytes of `file`, or null when there is none. Stops on any other failure. */
function readMaybe(file) {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    return stop("file: cannot be read");
  }
}

/**
 * The text form of a file: whether it starts with a byte-order mark, and its
 * line ending (`\r\n` when the first line break is one, else `\n`). The
 * engine writes both back (design F3).
 */
function textFormOf(bytes) {
  if (bytes === null) return { bom: false, eol: "\n" };
  const text = bytes.toString("utf8");
  const bom = text.charCodeAt(0) === 0xfeff;
  const nl = text.indexOf("\n");
  return { bom, eol: nl > 0 && text[nl - 1] === "\r" ? "\r\n" : "\n" };
}

/** The text of `bytes` with no byte-order mark and `\n` line breaks: the form the engine computes in. */
function plainText(bytes) {
  return bytes.toString("utf8").replace(/^\ufeff/, "").replace(/\r\n/g, "\n");
}

/** `text` (with `\n` line breaks) in the form of `form`: its line ending and its byte-order mark. */
function inForm(text, form) {
  const body = form.eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text;
  return Buffer.from(form.bom ? `﻿${body}` : body);
}

/**
 * True when `file` holds `expected` now: the same bytes, or no file when
 * `expected` is null. A file that cannot be read is not `expected`.
 */
function holds(file, expected) {
  let now;
  try {
    now = fs.readFileSync(file);
  } catch (err) {
    if (!err || err.code !== "ENOENT") return false;
    now = null;
  }
  return expected === null ? now === null : now !== null && now.equals(expected);
}

/**
 * Write `bytes` to `target` in one step: a temporary file beside it, then a
 * rename. A link stays a link: the write goes to the file it points to. The
 * served setup script's write.
 *
 * `expected` is what the caller read and decided on: the file's bytes, or
 * null for no file. The file is read again just before the rename. When it
 * does not hold `expected` (another program saved, made or deleted it after
 * the caller's read), nothing is renamed, the temporary file goes, and the
 * run stops: `file: changed during the setup`. A caller that gives no
 * `expected` (undefined) writes with no compare: the bridge's own files, the
 * files of PasserJack's own, and a restore from a backup.
 */
function writeAtomic(target, bytes, mode, say, expected) {
  const real = fs.existsSync(target) ? fs.realpathSync(target) : target;
  const dir = path.dirname(real);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(real)}.passerjack-${crypto.randomBytes(6).toString("hex")}.tmp`);
  const dropTemp = () => {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      say(`cleanup: not complete: ${temp}`);
    }
  };
  let changed = false;
  try {
    const fd = fs.openSync(temp, "wx", mode);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    changed = expected !== undefined && !holds(real, expected);
    if (!changed) {
      fs.renameSync(temp, real);
      if (process.platform !== "win32") fs.chmodSync(real, mode);
    }
  } catch {
    dropTemp();
    stop("file: cannot be written");
  }
  if (changed) {
    dropTemp();
    stop("file: changed during the setup");
  }
}

/** The name shape of a backup that the served setup script made beside a file. */
const BACKUP_RE = /\.bak-passerjack-\d{8}T\d{6}Z-[0-9a-f]{8}$/;

/** A 0600 copy of `bytes` beside `file`, made with O_EXCL. Its path. */
function backUp(file, bytes, say) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const backup = `${file}.bak-passerjack-${stamp}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    const fd = fs.openSync(backup, "wx", 0o600);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    try {
      fs.rmSync(backup, { force: true });
    } catch {
      say(`cleanup: not complete: ${backup}`);
    }
    stop("backup: cannot be written");
  }
  return backup;
}

/** The backup named, when it is one that the served script made of this file. */
function backupOf(file, given) {
  if (!given) return null;
  const real = path.resolve(given);
  if (path.dirname(real) !== path.dirname(file) || !path.basename(real).startsWith(`${path.basename(file)}.bak-passerjack-`) || !BACKUP_RE.test(real)) {
    stop("backup: refused, it is not a backup of this file");
  }
  try {
    if (!fs.lstatSync(real).isFile()) throw new Error("not a file");
  } catch {
    stop("backup: refused, it is not a backup of this file");
  }
  return real;
}

/** Every backup that the served script made beside `file`, oldest first, by name. */
function backupsBeside(file) {
  let names;
  try {
    names = fs.readdirSync(path.dirname(file));
  } catch {
    return [];
  }
  const prefix = `${path.basename(file)}.bak-passerjack-`;
  return names
    .filter((name) => name.startsWith(prefix) && BACKUP_RE.test(name))
    .sort()
    .map((name) => path.join(path.dirname(file), name));
}

module.exports = { SetupStop, stop, sha, roundTrips, readMaybe, textFormOf, plainText, inForm, writeAtomic, BACKUP_RE, backUp, backupOf, backupsBeside };
