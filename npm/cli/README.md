# The passerjack command-line tool

Quick start (Node.js 18 or later):

1. `npx passerjack@1.0.4 install --all --dry-run` shows what the tool would change for each program on this computer, and changes nothing.
2. `npx passerjack@1.0.4 install --all` makes those changes, after you agree.
3. `npx passerjack@1.0.4 sign-in` signs this computer in to PasserJack in a browser.

Then do the steps that only you can do, in each program:

- Codex: type `/hooks` and trust the PasserJack hooks. Do this again after each update of the PasserJack plugin, because Codex does not run a plugin's hooks after an update until you trust them again. `codex mcp add` opens a browser tab for the MCP sign-in: sign in there, or run `codex mcp login passerjack` later.
- Claude Code: press Connect for the MCP sign-in and for the plugin's sign-in, then type `/reload-plugins`.
- Grok Build: run `grok login`, then sign in to passerjack from `/mcps`.
- Antigravity: in `agy`, open `/mcp` (or `/plugin`), expand passerjack and choose Sign in.

Then run `npx passerjack@1.0.4 doctor`.

CAUTION: `--fix`, `install`, `update`, `remove`, `undo` and `uninstall` change the settings files of other programs. Do a dry run first (`--dry-run`). Read what it says before you agree.

The `passerjack` tool sets up PasserJack on one computer: the Claude Code plugin, the hooks and the MCP entry of each agent harness, and one sign-in for the computer. It also checks the setup and repairs it. It needs Node.js 18 or later, and it has no dependencies. Run it with Node from its folder (the npm package, or a copy of the plugin's source), or with npx and an exact version:

```
node "<folder>/cli/passerjack.mjs" doctor
npx passerjack@<version> doctor
```

`npx` puts no `passerjack` command on your computer. When `npx` starts the tool, each command in its lines starts with `npx passerjack@<version>`, so you can copy the line and run it. When an installed `passerjack` starts it, the same lines say `passerjack`.

When the sign-in is done, open the Agents page (`https://passerjack.com/agents`). If your agent does not show there, send it a message or start a new session.

The published Claude Code plugin does not carry the tool (`cli/` and `setup/*.mjs` stay out of its public tree).

| Command | What it does |
| --- | --- |
| `doctor [--harness <name>]... [--offline] [--json]` | Checks the setup and changes nothing. `--offline` does not ask the npm registry or Codex. |
| `doctor --fix [--dry-run] [--yes]` | Checks, then does each fix that it can do. |
| `status [--json]` | Shows the sign-in and the sessions of this computer. |
| `sign-in [--relay <address>] [--port <n>] [--key-file <path>] [--key-stdin]` | Signs this computer in, in a browser or with a key from a file. |
| `sign-out` | Ends the sign-in on the server, then deletes it here. |
| `install <harness>... \| --all [--no-mcp]` | Adds the MCP entry, the hooks and the bridge. |
| `update [<harness>...]` | Brings the bridge, the hooks and the plugin to the tool's version. |
| `remove <harness>... \| --all` | Takes out PasserJack's entries and keeps all other entries. |
| `undo [<change id>]` | Puts back the exact bytes of one change. |
| `changes [--json]`, `changes remove <id>...` | Lists the change records, or deletes the records that you name. |
| `uninstall [--remove-changes]` | Removes PasserJack from this computer. |
| `version`, `help [<command>]` | Shows the versions, or the usage of a command. |

The harness names are `claude-code`, `codex`, `gemini`, `cursor`, `copilot`, `opencode`, `grok` (Grok Build), `kilo`, `goose`, `junie`, `devin`, `continue`, `windsurf`, `antigravity` (Antigravity, the `agy` program), `amp`, `cline` and `vibe`.

Each change makes a change record in the PasserJack folder (`~/.config/passerjack/changes/` on macOS and Linux, `<home>\AppData\Local\PasserJack\changes\` on Windows). A record keeps the exact bytes of each file before the change, so `undo` can put them back. The records stay until you delete them with `changes remove`. They are copies of settings files, which can hold keys: do not send them to anybody. `undo` refuses when a file changed after the change. Then use `remove`, which takes out only the PasserJack entries. `changes remove` first removes the temporary files that a change left beside its target. It keeps a record while a file that the change left there is still there, and it names that file. It also deletes the record of a change that did not finish. When `undo <id>` refuses such a record, run `remove` for that program, then `changes remove <id>`.

Cursor, Gemini CLI and Kilo Code write their settings files while they run. Close the program before a change to its file. While the program runs, `install` and `remove` refuse when its file needs a change. `update` does not change that file: it changes the other files, and it names the file that it did not change. A file that needs no change is not refused.

THE PASSERJACK PLUGIN OF CODEX, GROK BUILD AND ANTIGRAVITY. From plugin 0.8.6 each of these programs can install PasserJack as a plugin of its own (`codex plugin add`, `grok plugin install`, `agy plugin install`). The plugin adds the hooks and the MCP entry. The tool never adds a second set of hooks beside the plugin:

- `install` reads first whether the plugin is there and on. For Codex it reads `~/.codex/config.toml` and the plugin's folder in `~/.codex/plugins/cache/`. For Grok Build it runs `grok inspect --json`, else it reads `~/.grok/installed-plugins/`. For Antigravity it runs `agy plugin list --json`, else it reads `~/.gemini/config/plugins/passerjack/`. When the plugin has hooks of its own, `install` adds nothing for that program and says so.
- An older plugin with no hooks of its own (a Codex plugin from before 0.8.6, or a copy that `agy plugin install` made from the Claude Code plugin) does not stop `install`. The tool adds its hooks and tells you to update the plugin.
- `doctor` names the hooks or the MCP entry that `install` added beside the plugin, with the fix `passerjack remove <harness>`. That command takes out only what the tool added. It does not touch the plugin.

THE TRUST OF THE CODEX PLUGIN'S HOOKS. Codex keeps the trust of a plugin hook against a hash of the whole plugin. After each update of the plugin, Codex runs none of its hooks until you trust them again in `/hooks`, and it does not tell you. `doctor` checks this in two ways:

- Without `--offline`, it asks Codex itself. It starts `codex app-server` in a new temporary folder that holds a copy of the plugin and of the plugin's trust entries from `~/.codex/config.toml`, and nothing else from that file. It reads the trust of each PasserJack hook, stops the program and deletes the folder. It never starts Codex on `~/.codex`. This read sees a hook that you did not trust, and a trust that an update made out of date. Codex can connect to its own servers when it starts, so `--offline` does not do this read.
- With `--offline`, or when Codex does not answer in 10 seconds, it reads `~/.codex/config.toml`. This read sees a hook that you never trusted. It cannot see a trust that an update made out of date, so `doctor` then tells you to trust the hooks again after each update.

With no terminal (an agent's Bash tool or a script), a command that changes files needs `--yes`. The tool never writes a key into the file of another program. It sends no usage data.

CAUTION: `PASSERJACK_ORIGIN` set to a local address (a test server on this computer) goes into the MCP entries of your programs and into the bridge, for every project. `install` and `update` refuse it unless you add `--local-origin`. `doctor` names it. To go back to passerjack.com, remove the variable, run `remove` for each program, then `install` again.

Exit codes: 0 done; 1 a problem is still there; 2 usage, or a key in an argument; 3 refused for safety, nothing changed; 4 no sign-in, or the server refused it; 5 the server did not answer; 10 a bug, nothing written after it.

The tool prints only these lines. A value in angle brackets is filled in:

- `passerjack <version>, node <version>, <system>`
- `tool: <version>, plugin files <version>, node <version>`
- `tool: <version>, the newest is <version>. To update: passerjack update --self`
- `tool: <version>, the newest is <version>. To use it: npx passerjack@<version> <command>`
- `tool: <version>, up to date`
- `tool: not checked, <cause>`
- `sign-in: ok, <who> on <origin>`
- `sign-in: none. needs you: passerjack sign-in`
- `sign-in: refused. needs you: passerjack sign-in`
- `sign-in: not checked, the server did not answer`
- `sign-in: for <origin>, not for <origin>. needs you: passerjack sign-in`
- `sign-in: <the line of the plugin's sign-in>`
- `sign-in store: <store> (refresh token), file (access token)`
- `sign-in store: file (no store opens in this session: <cause>)`
- `sign-in store: file`
- `sign-in store: open, not used yet: <why>. fix: <command>`
- `sign-in: stopped, no Connect after 9 minutes`
- `key: refused, a key in an argument. Revoke it in Settings > Agents`
- `sign-out: <the line of the plugin's sign-out>`
- `sign-out: done`
- `sign-out: not finished, <cause>`
- `environment key: <state>`
- `origin: refused, <origin> is a local address. needs you: add --local-origin to write it into the settings of your programs`
- `origin: <origin>, a local address, not https://passerjack.com. needs you: remove PASSERJACK_ORIGIN, unless this computer tests a local server`
- `origin: <state>`
- `node: <state>`
- `sessions on this computer: <n>`
- `  <harness> <name> <folder> <connected> seen <age> <process>`
- `same host name, not found on this computer: <n>`
- `sessions: not read, <cause>`
- `<harness> <part>: added`
- `<harness> <part>: already added`
- `<harness> <part>: not added`
- `<harness> <part>: partly added`
- `<harness> <part>: partly removed`
- `<harness> <part>: partly updated`
- `<harness> <part>: removed`
- `<harness> <part>: updated`
- `<harness> <part>: up to date`
- `<harness> <part>: not updated`
- `<harness> <part>: not added, the program answered <status>`
- `<harness> <part>: needs you: <what to do>`
- `<harness> <part>: <state>. fix: <command>`
- `<harness> <part>: <state>. needs you: <what to do>`
- `<harness> <part>: another marketplace is named passerjack (<source>). needs you: remove it with claude plugin marketplace remove passerjack, then run passerjack install <harness>`
- `bridge files: not all written, so no harness was changed`
- `<harness> <part>: refused, claude did not list its marketplaces. needs you: update Claude Code, then run the command again`
- `<harness> <part>: added, with another address than <origin>. needs you: run passerjack remove <harness>, then passerjack install <harness>`
- `<harness>: not on this computer`
- `<harness>: the PasserJack plugin in <program> adds the hooks and the MCP entry, so install adds nothing`
- `<harness> plugin: an older PasserJack plugin, with no hooks of its own. needs you: update it in <program>, then run passerjack remove <harness>`
- `<harness> hooks: added by passerjack install beside the hooks of the plugin, so each hook runs two times. fix: passerjack remove <harness>`
- `<harness> mcp: added by passerjack install beside the server of the plugin. fix: passerjack remove <harness>`
- `codex hooks: not trusted, so Codex does not run them. needs you: open Codex, type /hooks and trust the PasserJack hooks`
- `codex hooks: the plugin changed after you trusted its hooks, so Codex does not run them. needs you: open Codex, type /hooks and trust the PasserJack hooks again`
- `codex hooks: trusted once, not checked after the last update of the plugin. needs you: after each update of the plugin, open Codex, type /hooks and trust the PasserJack hooks again`
- `codex hooks: trust not checked. needs you: after each update of the plugin, open Codex, type /hooks and trust the PasserJack hooks again`
- `<harness>: <a line of the engine>`
- `change: <id>`
- `change: <harness> <part> (dry run, nothing written)`
- `file: <path>, <size> bytes, mode <mode>`
- `file: a link to <real path>, the change goes there`
- `adds: <path in the file>, <n> <entry or entries>`
- `takes out: <path in the file>, <n> <entry or entries>`
- `+ <PasserJack's own entry>`
- `- <PasserJack's own entry>`
- `adds: <file name>, PasserJack's own file`
- `takes out: <file name>, PasserJack's own file`
- `adds: [[hooks]] passerjack-*, 5 tables`
- `takes out: [[hooks]] passerjack-*, 5 tables`
- `comments in the PasserJack entry: <n>, taken out with it`
- `other entries: <n>, unchanged`
- `other hooks in the group: <n>, kept`
- `other fields in the PasserJack group: <n>, kept`
- `other fields in the PasserJack group: <n>, taken out with it`
- `other fields in the PasserJack entry: <n>, taken out with it`
- `other lines: <n> changed`
- `other lines: <n> changed (spacing only)`
- `program change: <harness> <part>, would run: <argument list>`
- `file: changed during the setup`
- `file: refused, <program> is running and can write this file. Close it, then run the command again.`
- `file: refused, another program holds the file open`
- `file: does not parse`
- `file: has an unexpected shape`
- `file: has a number that cannot be written back exactly (line <n>)`
- `file: has one key two times in one object (line <n>)`
- `file: read-only`
- `file: cannot be read`
- `file: cannot be written`
- `file: the other program's copy is kept at <path>`
- `file: the program wrote its own copy over the change. Close <program>, then run the command again.`
- `file: <path>`
- `file: <path>, unchanged since the change`
- `file: <path>, changed after the change`
- `node: the path has a character that a hook command cannot hold`
- `COPILOT_HOME: refused, it is not a folder in your home folder`
- `home: refused, the home folder is inside the current folder and is not this account's home folder`
- `hooks: a hook of that name exists and is not PasserJack's`
- `hooks: an older PasserJack block is in the file; restore it first`
- `lock: refused, another passerjack command changes this file now`
- `backup: <path>`
- `backup: would be saved in a new change record`
- `backup: <path>, not imported (the copy differs)`
- `backup: <path>, would be copied into a new change record`
- `undo: <id>`
- `undo: done`
- `undo: refused, the file changed after the change (sha256 is not the one that the change wrote)`
- `undo: refused, the hooks of <harnesses> still run the bridge`
- `undo: refused, the record has no copy of the file before the change`
- `undo: refused, the copy in the record is not the file from before the change`
- `undo: refused, no record has that id`
- `undo: refused, the record cannot be read`
- `undo: refused, the newest change <id> did not finish or cannot be read. To look at it: passerjack undo <id> --dry-run`
- `undo: refused, <harness> <part> did not finish, and the record cannot show what it changed`
- `undo: partly done, <n> parts left. Run passerjack undo <id> again`
- `undo: partly done, the file is not the copy from before the change`
- `undo: partly done, program parts not run: <n> (the lines above say why)`
- `undo: nothing to do, <cause>`
- `<harness> <part>: nothing to undo, <cause>`
- `changes: <n> records, <size>, the oldest from <date>`
- `changes: none`
- `  <id> <harness> <command> <state> <size>`
- `keeps: <id>`
- `keeps: <id>, a file that it left is still there: <path>. needs you: run passerjack doctor --fix, or look at the file and delete it`
- `deletes: <id>`
- `would delete: <id>`
- `changes: <n> deleted`
- `changes: <n> would be deleted`
- `changes: no record <id>`
- `changes: <n> records would be set to 0700, their files to 0600`
- `changes: <id> did not finish. needs you: passerjack undo <id> --dry-run`
- `changes: <id> cannot be read. needs you: look at the folder <path>, or delete it with passerjack changes remove <id>`
- `<check>: ok`
- `<check>: <state>. fix: <command>`
- `<check>: <state>. needs you: <what to do>`
- `<check>: <state>`
- `problems: <n>, of which <m> have a fix`
- `problems: none`
- `removes: <path>`
- `would remove: <path>`
- `credentials file: would be set to 0600, in a 0700 folder`
- `leftovers: not removed, a renewal of the sign-in holds its lock. needs you: run passerjack doctor --fix again`
- `leftovers: not removed, <path>, a passerjack command holds the lock of its file. needs you: run passerjack doctor --fix`
- `leftovers: not removed, <path>, the system refused the delete. needs you: run passerjack doctor --fix`
- `update: nothing to update`
- `uninstall: stopped at <step>`
- `uninstall: done. Last step for you: <step>`
- `uninstall: done`
- `needs you: <what to do>`
- `next: <command>`
- `next: open <origin>/agents. If your agent does not show there, send it a message or start a new session`
- `Apply these changes? [y/N]`
- `<command>: not applied, no answer yes`
- `<command>: needs --yes, because no person can answer here`
- `usage: <the command's usage line>`
- `passerjack: stopped by an unexpected error`
