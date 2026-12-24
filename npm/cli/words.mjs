/**
 * THE CLOSED WORDS OF THE `passerjack` TOOL (design 4.2 and 4.3). Every line
 * that the tool prints matches ONE of these templates, where `<...>` is a
 * value that the tool fills in (a path, a count, an id, a harness name, a
 * fixed phrase of its own). A line never holds a line of a settings file, an
 * error message of the system, a stack, a token, a key or a code.
 * `tests/unit/passerjack-cli-words.test.ts` runs the commands and fails on a
 * printed line that no template matches, and on a template that the plugin
 * README does not name.
 */

export const LINE_TEMPLATES = [
  // Who and where.
  "passerjack <version>, node <version>, <system>",
  "tool: <version>, plugin files <version>, node <version>",
  "tool: <version>, the newest is <version>. To update: passerjack update --self",
  "tool: <version>, the newest is <version>. To use it: npx passerjack@<version> <command>",
  "tool: <version>, up to date",
  "tool: not checked, <cause>",
  // The sign-in.
  "sign-in: ok, <who> on <origin>",
  "sign-in: none. needs you: passerjack sign-in",
  "sign-in: refused. needs you: passerjack sign-in",
  "sign-in: not checked, the server did not answer",
  "sign-in: for <origin>, not for <origin>. needs you: passerjack sign-in",
  "sign-in: <the line of the plugin's sign-in>",
  "sign-in store: <store> (refresh token), file (access token)",
  "sign-in store: file (no store opens in this session: <cause>)",
  "sign-in store: file",
  "sign-in store: open, not used yet: <why>. fix: <command>",
  "sign-in: stopped, no Connect after 9 minutes",
  "key: refused, a key in an argument. Revoke it in Settings > Agents",
  "sign-out: <the line of the plugin's sign-out>",
  "sign-out: done",
  "sign-out: not finished, <cause>",
  "environment key: <state>",
  "origin: refused, <origin> is a local address. needs you: add --local-origin to write it into the settings of your programs",
  "origin: <origin>, a local address, not https://passerjack.com. needs you: remove PASSERJACK_ORIGIN, unless this computer tests a local server",
  "origin: <state>",
  "node: <state>",
  // Sessions.
  "sessions on this computer: <n>",
  "  <harness> <name> <folder> <connected> seen <age> <process>",
  "same host name, not found on this computer: <n>",
  "sessions: not read, <cause>",
  // Harnesses and parts.
  "<harness> <part>: added",
  "<harness> <part>: already added",
  "<harness> <part>: not added",
  "<harness> <part>: partly added",
  "<harness> <part>: partly removed",
  "<harness> <part>: partly updated",
  "<harness> <part>: removed",
  "<harness> <part>: updated",
  "<harness> <part>: up to date",
  "<harness> <part>: not updated",
  "<harness> <part>: not added, the program answered <status>",
  "<harness> mcp: the program did not answer, so nothing is removed. needs you: run the command again",
  "<harness> plugin: not removed. CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex. needs you: run the command again with no CODEX_HOME",
  "undo: refused, CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex. needs you: run the command again with no CODEX_HOME",
  "<harness> <part>: needs you: <what to do>",
  "<harness> <part>: <state>. fix: <command>",
  "<harness> <part>: <state>. needs you: <what to do>",
  "<harness> <part>: another marketplace is named passerjack (<source>). needs you: remove it with claude plugin marketplace remove passerjack, then run passerjack install <harness>",
  "bridge files: not all written, so no harness was changed",
  "<harness> <part>: refused, claude did not list its marketplaces. needs you: update Claude Code, then run the command again",
  "<harness> <part>: added, with another address than <origin>. needs you: run passerjack remove <harness>, then passerjack install <harness>",
  "<harness>: not on this computer",
  // The native plugin of Codex, Grok Build and Antigravity (plugin 0.8.6): never both hook sets.
  "<harness>: the PasserJack plugin in <program> adds the hooks and the MCP entry, so install adds nothing",
  "<harness> plugin: an older PasserJack plugin, with no hooks of its own. needs you: update it in <program>, then run passerjack remove <harness>",
  "<harness> hooks: added by passerjack install beside the hooks of the plugin, so each hook runs two times. fix: passerjack remove <harness>",
  "<harness> mcp: added by passerjack install beside the server of the plugin. fix: passerjack remove <harness>",
  "codex hooks: not trusted, so Codex does not run them. needs you: open Codex, type /hooks and trust the PasserJack hooks",
  "codex hooks: the plugin changed after you trusted its hooks, so Codex does not run them. needs you: open Codex, type /hooks and trust the PasserJack hooks again",
  "codex hooks: trusted once, not checked after the last update of the plugin. needs you: after each update of the plugin, open Codex, type /hooks and trust the PasserJack hooks again",
  "codex hooks: trust not checked. needs you: after each update of the plugin, open Codex, type /hooks and trust the PasserJack hooks again",
  "<harness>: <a line of the engine>",
  // A change.
  "change: <id>",
  "change: <harness> <part> (dry run, nothing written)",
  "file: <path>, <size> bytes, mode <mode>",
  "file: a link to <real path>, the change goes there",
  "adds: <path in the file>, <n> <entry or entries>",
  "takes out: <path in the file>, <n> <entry or entries>",
  "+ <PasserJack's own entry>",
  "- <PasserJack's own entry>",
  "adds: <file name>, PasserJack's own file",
  "takes out: <file name>, PasserJack's own file",
  "adds: [[hooks]] passerjack-*, 5 tables",
  "takes out: [[hooks]] passerjack-*, 5 tables",
  "comments in the PasserJack entry: <n>, taken out with it",
  "other entries: <n>, unchanged",
  "other hooks in the group: <n>, kept",
  "other fields in the PasserJack group: <n>, kept",
  "other fields in the PasserJack group: <n>, taken out with it",
  "other fields in the PasserJack entry: <n>, taken out with it",
  "other lines: <n> changed",
  "other lines: <n> changed (spacing only)",
  "program change: <harness> <part>, would run: <argument list>",
  "file: changed during the setup",
  "file: refused, <program> is running and can write this file. Close it, then run the command again.",
  "file: refused, another program holds the file open",
  "file: does not parse",
  "file: has an unexpected shape",
  "file: has a number that cannot be written back exactly (line <n>)",
  "file: has one key two times in one object (line <n>)",
  "file: read-only",
  "file: cannot be read",
  "file: cannot be written",
  "file: the other program's copy is kept at <path>",
  "file: the program wrote its own copy over the change. Close <program>, then run the command again.",
  "file: <path>",
  "file: <path>, unchanged since the change",
  "file: <path>, changed after the change",
  "node: the path has a character that a hook command cannot hold",
  "COPILOT_HOME: refused, it is not a folder in your home folder",
  "home: refused, the home folder is inside the current folder and is not this account's home folder",
  "hooks: a hook of that name exists and is not PasserJack's",
  "hooks: an older PasserJack block is in the file; restore it first",
  "lock: refused, another passerjack command changes this file now",
  "backup: <path>",
  "backup: would be saved in a new change record",
  "backup: <path>, not imported (the copy differs)",
  "backup: <path>, would be copied into a new change record",
  // Undo and the records.
  "undo: <id>",
  "undo: done",
  "undo: refused, the file changed after the change (sha256 is not the one that the change wrote)",
  "undo: refused, the hooks of <harnesses> still run the bridge",
  "undo: refused, the record has no copy of the file before the change",
  "undo: refused, the copy in the record is not the file from before the change",
  "undo: refused, no record has that id",
  "undo: refused, the record cannot be read",
  "undo: refused, the newest change <id> did not finish or cannot be read. To look at it: passerjack undo <id> --dry-run",
  "undo: refused, <harness> <part> did not finish, and the record cannot show what it changed",
  "undo: partly done, <n> parts left. Run passerjack undo <id> again",
  "undo: partly done, the file is not the copy from before the change",
  "undo: partly done, program parts not run: <n> (the lines above say why)",
  "undo: nothing to do, <cause>",
  "<harness> <part>: nothing to undo, <cause>",
  "changes: <n> records, <size>, the oldest from <date>",
  "changes: none",
  "  <id> <harness> <command> <state> <size>",
  "keeps: <id>",
  "keeps: <id>, a file that it left is still there: <path>. needs you: run passerjack doctor --fix, or look at the file and delete it",
  "deletes: <id>",
  "would delete: <id>",
  "changes: <n> deleted",
  "changes: <n> would be deleted",
  "changes: no record <id>",
  "changes: <n> records would be set to 0700, their files to 0600",
  "changes: <id> did not finish. needs you: passerjack undo <id> --dry-run",
  "changes: <id> cannot be read. needs you: look at the folder <path>, or delete it with passerjack changes remove <id>",
  // Doctor.
  "<check>: ok",
  "<check>: <state>. fix: <command>",
  "<check>: <state>. needs you: <what to do>",
  "<check>: <state>",
  "problems: <n>, of which <m> have a fix",
  "problems: none",
  // Uninstall.
  "removes: <path>",
  "would remove: <path>",
  "credentials file: would be set to 0600, in a 0700 folder",
  "leftovers: not removed, a renewal of the sign-in holds its lock. needs you: run passerjack doctor --fix again",
  "leftovers: not removed, <path>, a passerjack command holds the lock of its file. needs you: run passerjack doctor --fix",
  "leftovers: not removed, <path>, the system refused the delete. needs you: run passerjack doctor --fix",
  "update: nothing to update",
  "uninstall: stopped at <step>",
  "uninstall: done. Last step for you: <step>",
  "uninstall: done",
  // What comes next, and the person.
  "needs you: <what to do>",
  "next: <command>",
  "next: open <origin>/agents. If your agent does not show there, send it a message or start a new session",
  "Apply these changes? [y/N]",
  "<command>: not applied, no answer yes",
  "<command>: needs --yes, because no person can answer here",
  "usage: <the command's usage line>",
  "passerjack: stopped by an unexpected error",
  // LANE A, the engine gaps: update and remove through a program's own plugin, and the program's own MCP sign-in
  // (`findings` and `doctor --json` only; `doctor` prints no such line).
  "<harness> plugin: <version>, older than <version>. fix: passerjack update <harness>",
  "<harness> plugin: not checked, <program> did not say in a form that the tool knows if the PasserJack plugin is on, so the tool adds nothing beside it. needs you: run npx passerjack@latest doctor. If this line stays, update <program>",
  "<harness> plugin: refused, claude did not list its plugins. needs you: update Claude Code, then run the command again",
  "<harness> mcp: the tool cannot read <path>, so nothing is removed. needs you: make sure that you can read this file, then run the command again",
  "<harness> plugin: added from another source than jackneil/passerjack-plugin. needs you: remove it in <program>, then run passerjack install <harness>",
  "grok plugin: Grok Build also loads the PasserJack plugin of Claude Code, <version>, older than <newest>. needs you: run passerjack update claude-code, then start a new session in Grok Build",
  "grok plugin: Grok Build also loads a second copy of the PasserJack plugin, <version>, older than <newest>. needs you: run grok plugin list, then remove the older copy in Grok Build",
  "<harness> hooks: added by passerjack install beside the hooks of a plugin whose source is not proved, so each hook runs two times. needs you: first do the step for the PasserJack plugin in <program>, then run passerjack doctor again",
  "<harness> mcp: added by passerjack install beside the server of a plugin whose source is not proved. needs you: first do the step for the PasserJack plugin in <program>, then run passerjack doctor again",
  "<harness> hooks: added by passerjack install beside the hooks of the plugin that <program> loads from Claude Code, so each hook runs two times. needs you: run passerjack remove <harness>",
  "<harness> mcp: added by passerjack install beside the server of the plugin that <program> loads from Claude Code. needs you: run passerjack remove <harness>",
  "<harness> plugin: an undo of this remove cannot add the plugin again, because the tool cannot prove its source. To add PasserJack again, run passerjack install <harness>",
  "<harness> plugin: the tool cannot prove that it comes from jackneil/passerjack-plugin, because the answer of <program> does not name the source in a form that the tool knows. needs you: run npx passerjack@latest doctor. If this line stays, update <program>. If it still stays, remove the plugin in <program>, then run passerjack install <harness>",
  "<harness> plugin: the tool cannot prove that it comes from jackneil/passerjack-plugin, because <program> has no marketplace named passerjack. needs you: remove the plugin in <program>, then run passerjack install <harness>",
  "<harness> plugin: CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex, so it cannot prove the source. needs you: run the command again with no CODEX_HOME",
  "<harness> plugin: the update replaces the installed copy with the plugin from jackneil/passerjack-plugin",
  "<harness> <part>: refused, the tool cannot prove the source of the plugin now. needs you: run passerjack doctor",
  "<harness> <part>: refused, the source of the plugin is not jackneil/passerjack-plugin now. needs you: run passerjack doctor",
  "<harness> <part>: not put back, <harness> <part> has no undo command",
  "undo: refused, the <harness> plugin would come from another source than jackneil/passerjack-plugin. needs you: run passerjack install <harness>, then passerjack changes remove <id> (it deletes this record)",
  "undo: refused, the tool cannot prove that the <harness> plugin would come from jackneil/passerjack-plugin. needs you: run passerjack install <harness>, then passerjack changes remove <id> (it deletes this record)",
  "undo: refused, the <harness> plugin would come from another source than jackneil/passerjack-plugin. needs you: run passerjack changes remove <id> (it deletes this record)",
  "undo: refused, the tool cannot prove that the <harness> plugin would come from jackneil/passerjack-plugin. needs you: run passerjack changes remove <id> (it deletes this record)",
  "<harness> plugin: kept. To remove it too, run passerjack remove <harness> again",
  "<harness> plugin: kept. <program> uses the PasserJack plugin of Claude Code, and nothing more is needed",
  "<harness>: <program> uses the PasserJack plugin of Claude Code. needs you: run passerjack <command> claude-code",
  "<harness> mcp sign-in: ok",
  "<harness> mcp sign-in: not signed in. needs you: <what to do>",
  "<harness> mcp sign-in: status not recognized, <program> answered in a form that the tool does not know. needs you: run npx passerjack@latest doctor. If you are not signed in, <what to do>",
  "<harness> mcp sign-in: not checked, <program> does not say. needs you: if you are not signed in, <what to do>",
  "<harness> mcp sign-in: not checked, --offline",
  // LANE B: the helper of the agents screen (`helper.mjs`).
  "agents screen: a small helper program starts each time you sign in to this computer, so the screen opens again after a restart",
  "agents screen: would copy the tool to <path>, <n> files",
  "agents screen: would replace the copy of the tool in <path>, <n> files, and start the helper again",
  "agents screen: would start the helper",
  "agents screen: would record the PATH of this terminal and start the helper again",
  "agents screen: on, port <port>",
  "agents screen: on, port <port>, version <version>, older than this tool. fix: passerjack agents --install",
  "agents screen: on, port <port>, but nothing starts it at the next sign-in. fix: passerjack agents --install",
  "agents screen: on, port <port>, but nothing starts it at the next sign-in. To keep it on: passerjack agents --install",
  "agents screen: not installed",
  "agents screen: not installed. To add it: passerjack agents --install",
  "agents screen: installed, not running. fix: passerjack agents --install",
  "agents screen: installed, not running. On Windows it starts again at your next sign-in, or when you run passerjack agents. fix: passerjack agents --install",
  "agents screen: installed, not running. needs you: run passerjack agents --serve and keep the terminal open",
  "agents screen: the start entry of Windows is taken out again, because the helper did not start",
  "agents screen: installed, the files that it starts are not there. fix: passerjack agents --install",
  "agents screen: the port is in use by another program. needs you: close the program that uses port <port>, then run passerjack agents --install",
  "agents screen: another user of this computer has the screen on port <port>. needs you: ask that user to sign out of this computer, then run passerjack agents --install",
  "agents screen: the program on port <port> did not answer. needs you: wait one minute, then run passerjack agents --install. If this line stays, sign out of this computer and sign in again",
  "agents screen: no helper for this system. needs you: run passerjack agents --serve and keep the terminal open",
  "agents screen: refused, the home folder is not this account's home folder. needs you: run passerjack agents --serve and keep the terminal open",
  "agents screen: refused, a path has a character that the start file cannot hold. needs you: run passerjack agents --serve and keep the terminal open",
  "agents screen: refused, the path of the PasserJack folder is too long for the start entry of Windows. needs you: run passerjack agents --serve and keep the terminal open",
  "agents screen: refused, the screen makes a change now. needs you: wait until the change ends, then run the command again",
  "agents screen: refused, the tool was not copied to <path>. needs you: make sure that the disk has space and that you can write to this folder, then run the command again",
  "agents screen: refused, <path> is a link",
  "agents screen: not stopped. needs you: sign out of this computer, sign in again, then run the command again",
  "agents screen: not stopped, the system still has the job that starts it. needs you: sign out of this computer, sign in again, then run the command again",
  "agents screen: not removed, the system did not answer if the start entry is there. needs you: run the command again",
  "agents screen: not removed, <path> was not deleted. needs you: make sure that you can write to this folder, then run the command again",
  "agents screen: refused, another run changed the helper while this one waited. needs you: run the command again",
  "agents screen: stopped",
  "agents screen: removed",
  "undo: refused, the start file of the agents screen changed after the change. next: passerjack agents --install",
  "undo: refused, the tool files that this change starts are not there. next: passerjack agents --install",
  "undo: refused, an undo of the agents screen cannot be undone. next: passerjack agents --install",
  "undo: refused, this change of the agents screen did not finish. next: passerjack agents --install, then passerjack changes remove <id>",
  // LANE C: the agents screen (`agents.mjs`, `agents-server.mjs`, `agents-engine.mjs`).
  "agents screen: on already, port <port>",
  "agents screen: opened in your browser, <address>",
  "agents screen: ready, <address>",
  "The page shows a number of 6 digits. Type it here, or press Enter for none:",
  "agents screen: this browser is connected. The page opens by itself in a moment",
  "agents screen: the list of browsers was full, so this browser took the place of the browser that was used longest ago",
  "agents screen: no page that waits shows that number",
  "agents screen: no browser was connected. needs you: run passerjack agents again, and type the number that the page shows",
  "agents screen: a browser waits for its number. needs you: run passerjack agents in a terminal, and type the number that the page shows",
  "agents screen: if the page shows a number, run passerjack agents again and type it",
  "agents screen: each browser is forgotten. A browser that opens the screen shows a new number",
  "agents screen: the browsers were not forgotten, the screen did not answer. needs you: run passerjack doctor",
  "agents screen: not open, the helper did not answer. needs you: run passerjack doctor",
  "agents screen: no page opens here, because this computer is remote or has no desktop. needs you: run passerjack agents on the computer itself",
  "agents screen: a request failed, status <status>",
  "the program <program> was not found on this computer",
  "PasserJack is not added to <program>",
  "a session started after the last change",
  "a session started after the last change, and <program> does not say if its sign-in to PasserJack is done",
  "the tool did not see a new session of <program> start. Start a new session in <program>",
  "start a session in <program> to finish the check",
  "this computer is not signed in to PasserJack, so its agents get no messages",
  "the tool cannot reach PasserJack now, so it cannot check a session of <program>",
  "sign this computer in to PasserJack, at the top of this page",
  "press Sign in again in <program>, and sign in on the browser tab that opens",
  "open More, then press Sign in again in <program>, and sign in on the browser tab that opens",
  "if <program> is on this computer, run passerjack agents --install in the terminal where <program> works",
  "if <program> is on this computer, run passerjack agents --stop, then run passerjack agents --serve in the terminal where <program> works and keep the terminal open",
  "the tool got no answer that it can read from <program>, so it cannot check PasserJack there",
  "press Check again. If this stays, make sure that <program> starts in a terminal and that it is up to date",
  "open More, then press Remove. The plan removes only the entries of the tool, and the plugin stays",
  "session notes: the tool cannot keep them, so a row can ask for a new session again. needs you: make sure that the disk has space and that you can write to the PasserJack folder, then press Check again",
  "sign-out: nothing to do, this computer has no sign-in",
  "bridge files: not added",
  "<program>: <command>, <state>",
  "sign-in: would open a browser tab, where you sign this computer in to PasserJack",
  "sign-in: would replace the sign-in that this computer has now",
  "sign-out: would end the sign-in of this computer on the server, then delete it here",
  "sign-out: the agents on this computer then get no messages until you sign in again",
  "<harness> mcp: would sign in again. <program> opens a browser tab, and you sign in there",
  "<harness> mcp: not signed in, <program> is not found",
  "<harness> mcp: not signed in, the program answered <status>",
  "<harness> mcp: the program says that the sign-in is done",
  "needs you: start a new session in <program>",
  "change: refused, another change runs now",
  "change: refused, the plan is more than 5 minutes old or was used. Look at the plan again",
  "change: refused, the computer changed after the plan was made. Look at the plan again",
  "change: refused <command>. It was not in the plan, because the computer changed. Look at the plan again",
  "change: stopped. No other program starts for it. What is done stays, and Undo can take it back",
];

/** A template as a regular expression: `<...>` is any text, everything else is exact. */
function templateRe(template) {
  const parts = template.split(/<[^>]+>/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join(".+")}$`);
}

const COMPILED = LINE_TEMPLATES.map((template) => ({ template, re: templateRe(template) }));

/** The tool's own commands, as a line names them. */
const COMMAND_WORDS = "doctor|status|sign-in|sign-out|install|update|remove|undo|changes|uninstall|agents|version|help";
/** Where a line starts to say what the person runs. Before it, "added by passerjack install" is a fact. */
const RUN_FROM = /(?:fix|needs you|next|usage|To update|To look at it|To add it|To keep it on): |\b[Rr]un /;
const BARE_COMMAND = new RegExp(`(?<![\\w/@.-])passerjack (?=(?:${COMMAND_WORDS})\\b)`, "g");

/**
 * A line as THIS person can run it (#1200i item 12). `npx passerjack@1.0.3
 * install` puts no `passerjack` on the PATH, so "next: passerjack doctor" was
 * "command not found" for everybody who followed the web pages. `program` is
 * what starts the tool here: `passerjack`, or `npx passerjack@<version>`.
 */
export function runnable(line, program) {
  if (program === "passerjack") return line;
  const at = line.search(RUN_FROM);
  return at < 0 ? line : line.slice(0, at) + line.slice(at).replace(BARE_COMMAND, () => `${program} `);
}

/** The template that `line` matches, or null. A line of an npx run matches the template of the same bare command. */
export function templateOf(line) {
  const match = (text) => COMPILED.find(({ re }) => re.test(text))?.template ?? null;
  return match(line) ?? match(line.replace(/\bnpx passerjack@\d+\.\d+\.\d+ /g, "passerjack "));
}

/**
 * Text from the server (a session's name, folder or status) is data that
 * another agent typed: control and direction characters go, and the field is
 * cut to `max` characters, so a session name cannot move the terminal's
 * cursor (4.2).
 */
export function cleanField(value, max = 60) {
  if (typeof value !== "string") return "";
  // C0 and C1 controls, and the bidirectional overrides and isolates.
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
