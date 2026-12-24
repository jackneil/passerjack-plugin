# The passerjack command-line tool

Quick start (Node.js 18 or later):

1. `npx passerjack@1.0.5 install --all --dry-run` shows what the tool would change for each program on this computer, and changes nothing.
2. `npx passerjack@1.0.5 install --all` makes those changes, after you agree.
3. `npx passerjack@1.0.5 sign-in` signs this computer in to PasserJack in a browser.

Then do the steps that only you can do, in each program:

- Codex: type `/hooks` and trust the PasserJack hooks. Do this again after each update of the PasserJack plugin, because Codex does not run a plugin's hooks after an update until you trust them again. `codex mcp add` opens a browser tab for the MCP sign-in: sign in there, or run `codex mcp login passerjack` later.
- Claude Code: press Connect for the MCP sign-in and for the plugin's sign-in, then type `/reload-plugins`.
- Grok Build: run `grok login`, then sign in to passerjack from `/mcps`.
- Antigravity: in `agy`, open `/mcp` (or `/plugin`), expand passerjack and choose Sign in.

Then run `npx passerjack@1.0.5 doctor`.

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
| `doctor [--harness <name>]... [--offline] [--json]` | Checks the setup and changes nothing. `--offline` does not ask the npm registry, and it does not start Codex to read the trust of the hooks. It still asks each program for its own lists (its plugins, its marketplaces, its MCP entries), which are reads of this computer. `--json` also gives each check in parts (`findings`). |
| `doctor --fix [--dry-run] [--yes]` | Checks, then does each fix that it can do. |
| `status [--json]` | Shows the sign-in and the sessions of this computer. |
| `sign-in [--relay <address>] [--port <n>] [--key-file <path>] [--key-stdin]` | Signs this computer in, in a browser or with a key. `--key-file` reads the key from a file. `--key-stdin` reads it from standard input. |
| `sign-out` | Ends the sign-in on the server, then deletes it here. |
| `install <harness>... \| --all [--no-mcp]` | Adds the MCP entry, the hooks and the bridge. |
| `update [<harness>...]` | Brings the bridge, the hooks and the plugin to the tool's version. |
| `remove <harness>... \| --all` | Takes out PasserJack's entries, or the PasserJack plugin of the program, and keeps all other entries. |
| `undo [<change id>]` | Puts back the exact bytes of one change. |
| `changes [--json]`, `changes remove <id>...` | Lists the change records, or deletes the records that you name. A deletion writes its time to `forgotten.json` in the records folder: the Agents screen then asks for a new session in each program. |
| `uninstall [--remove-changes]` | Removes PasserJack from this computer. |
| `agents` | Opens the page "Agents on this computer" in your browser. The first time, it installs a small helper program, and it asks you before that. In a terminal, `passerjack` with no command does the same. See THE AGENTS SCREEN below for each form. |
| `version`, `help [<command>]` | Shows the versions, or the usage of a command. `--version` and `-v` are the same as `version`. `--help` and `-h` are the same as `help`, also after a command (`install --help`). |

The harness names are `claude-code`, `codex`, `gemini`, `cursor`, `copilot`, `opencode`, `grok` (Grok Build), `kilo`, `goose`, `junie`, `devin`, `continue`, `windsurf`, `antigravity` (Antigravity, the `agy` program), `amp`, `cline` and `vibe`.

Each change makes a change record in the PasserJack folder (`~/.config/passerjack/changes/` on macOS and Linux, `<home>\AppData\Local\PasserJack\changes\` on Windows). A record keeps the exact bytes of each file before the change, so `undo` can put them back. The records stay until you delete them with `changes remove`. They are copies of settings files, which can hold keys: do not send them to anybody. `undo` refuses when a file changed after the change. Then use `remove`, which takes out only the PasserJack entries. The record of the bridge is not the record of a program, so `remove` does not take it: `update` writes the bridge files again, and `uninstall` removes the bridge with all of PasserJack. `changes remove` first removes the temporary files that a change left beside its target. It keeps a record while a file that the change left there is still there, and it names that file. It also deletes the record of a change that did not finish. When `undo <id>` refuses such a record, run `remove` for that program, then `changes remove <id>`.

Cursor, Gemini CLI and Kilo Code write their settings files while they run. Close the program before a change to its file. While the program runs, `install` and `remove` refuse when its file needs a change. `update` does not change that file: it changes the other files, and it names the file that it did not change. A file that needs no change is not refused.

THE PASSERJACK PLUGIN OF CODEX, GROK BUILD AND ANTIGRAVITY. From plugin 0.8.6 each of these programs can install PasserJack as a plugin of its own (`codex plugin add`, `grok plugin install`, `agy plugin install`). The plugin adds the hooks and the MCP entry. The tool never adds a second set of hooks beside the plugin:

- `install` reads first whether the plugin is there and on. For Codex it reads `~/.codex/config.toml` and the plugin's folder in `~/.codex/plugins/cache/`. For Grok Build it runs `grok inspect --json`, else it reads `~/.grok/installed-plugins/`. For Antigravity it runs `agy plugin list --json`, else it reads `~/.gemini/config/plugins/passerjack/`. When the plugin has hooks of its own, `install` adds nothing for that program and says so.
- An older plugin with no hooks of its own (a Codex plugin from before 0.8.6, or a copy that `agy plugin install` made from the Claude Code plugin) does not stop `install`. The tool adds its hooks and tells you to update the plugin.
- `doctor` names the hooks or the MCP entry that `install` added beside the plugin, with the fix `passerjack remove <harness>`. While these entries are beside the plugin, that command takes out only what the tool added. It keeps the plugin and says so.
- `update` and `remove` also read the plugin first. They use the plugin commands of the program, and they never add the hooks of the tool beside the plugin. `update` runs `codex plugin marketplace upgrade` and `codex plugin add`, `grok plugin update`, or the install line of the Antigravity plugin again. `remove` runs `codex plugin remove`, `grok plugin uninstall` or `agy plugin uninstall`, when no entry of the tool is beside the plugin. `undo` of that change installs the plugin again.
- `doctor` compares the version of the plugin with the version that the tool carries. For an older plugin the fix is `passerjack update <harness>`.
- The tool fetches a plugin only from `jackneil/passerjack-plugin`. It does not update a Codex or Grok Build plugin that has another source, and `doctor` names such a plugin. When the tool cannot read the source, it does not update the plugin. It tells you to remove the plugin in the program and to run `passerjack install <harness>`. `doctor` says this for a plugin of each version.
- The tool reads the source of a plugin again after you answer yes, and one more time immediately before each plugin command runs. The run stops when the source changed.
- The update of the Antigravity plugin is its install line again. It replaces the installed copy with the plugin from `jackneil/passerjack-plugin`, and the plan says so.
- An undo that adds a plugin again reads the source again. The undo stops when the source is not `jackneil/passerjack-plugin`, or when the tool cannot prove it.
- A remove of a plugin whose source the tool cannot prove has no undo command for the plugin. The plan says so. The undo of such a remove does not put back the Grok Build rule file of the plugin. To add PasserJack again, run `passerjack install <harness>`.
- The hook of the Grok Build plugin writes the file `~/.grok/rules/passerjack.md`. That file is a part of the plugin and not a second set of hooks. `remove` takes it out with the plugin, or after you uninstalled the plugin in Grok Build. It keeps a file that you changed.
- Grok Build also uses the PasserJack plugin that you installed in Claude Code. The tool then changes that plugin only with `update claude-code` and `remove claude-code`.

THE FINDINGS OF `doctor --json`. The object has `lines`, as before, and `findings`: one entry for each check. An entry has `harness` (or null), `part`, `state` (`ok`, `problem`, `needs-you`, `not-added` or `not-checked`), `line`, `fix` (`{ command, args }` or null), `needsYou` (your step, or null) and `problem` (true when `doctor` counts it).

The findings also have the MCP sign-in of each program (`mcp sign-in`). `doctor` does not print these lines. The tool says `ok` only when the program itself says it:

- Claude Code: `claude mcp get passerjack`.
- Codex: `codex mcp list --json`.
- Grok Build: `grok mcp doctor passerjack --json`. When that check fails, Grok Build does not say why, so the finding is `not checked`.
- Antigravity and the other programs have no such command. The finding then gives your step.

A sign-in finding that no command of the program can answer also has `unread: true`. Other findings do not have this key. The Agents screen shows such a row as "Sign-in not verified", and never as working.

These commands connect to the server, so `--offline` does not run them.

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
- `<harness> mcp: the program did not answer, so nothing is removed. needs you: run the command again`
- `<harness> plugin: not removed. CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex. needs you: run the command again with no CODEX_HOME`
- `undo: refused, CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex. needs you: run the command again with no CODEX_HOME`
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
- `<harness> plugin: <version>, older than <version>. fix: passerjack update <harness>`
- `<harness> plugin: not checked, <program> did not say in a form that the tool knows if the PasserJack plugin is on, so the tool adds nothing beside it. needs you: run npx passerjack@latest doctor. If this line stays, update <program>`
- `<harness> plugin: refused, claude did not list its plugins. needs you: update Claude Code, then run the command again`
- `<harness> mcp: the tool cannot read <path>, so nothing is removed. needs you: make sure that you can read this file, then run the command again`
- `<harness> plugin: added from another source than jackneil/passerjack-plugin. needs you: remove it in <program>, then run passerjack install <harness>`
- `grok plugin: Grok Build also loads the PasserJack plugin of Claude Code, <version>, older than <newest>. needs you: run passerjack update claude-code, then start a new session in Grok Build`
- `grok plugin: Grok Build also loads a second copy of the PasserJack plugin, <version>, older than <newest>. needs you: run grok plugin list, then remove the older copy in Grok Build`
- `<harness> hooks: added by passerjack install beside the hooks of a plugin whose source is not proved, so each hook runs two times. needs you: first do the step for the PasserJack plugin in <program>, then run passerjack doctor again`
- `<harness> mcp: added by passerjack install beside the server of a plugin whose source is not proved. needs you: first do the step for the PasserJack plugin in <program>, then run passerjack doctor again`
- `<harness> hooks: added by passerjack install beside the hooks of the plugin that <program> loads from Claude Code, so each hook runs two times. needs you: run passerjack remove <harness>`
- `<harness> mcp: added by passerjack install beside the server of the plugin that <program> loads from Claude Code. needs you: run passerjack remove <harness>`
- `<harness> plugin: an undo of this remove cannot add the plugin again, because the tool cannot prove its source. To add PasserJack again, run passerjack install <harness>`
- `<harness> plugin: the tool cannot prove that it comes from jackneil/passerjack-plugin, because the answer of <program> does not name the source in a form that the tool knows. needs you: run npx passerjack@latest doctor. If this line stays, update <program>. If it still stays, remove the plugin in <program>, then run passerjack install <harness>`
- `<harness> plugin: the tool cannot prove that it comes from jackneil/passerjack-plugin, because <program> has no marketplace named passerjack. needs you: remove the plugin in <program>, then run passerjack install <harness>`
- `<harness> plugin: CODEX_HOME names another folder than ~/.codex, and the tool reads ~/.codex, so it cannot prove the source. needs you: run the command again with no CODEX_HOME`
- `<harness> plugin: the update replaces the installed copy with the plugin from jackneil/passerjack-plugin`
- `<harness> <part>: refused, the tool cannot prove the source of the plugin now. needs you: run passerjack doctor`
- `<harness> <part>: refused, the source of the plugin is not jackneil/passerjack-plugin now. needs you: run passerjack doctor`
- `<harness> <part>: not put back, <harness> <part> has no undo command`
- `undo: refused, the <harness> plugin would come from another source than jackneil/passerjack-plugin. needs you: run passerjack install <harness>, then passerjack changes remove <id> (it deletes this record)`
- `undo: refused, the tool cannot prove that the <harness> plugin would come from jackneil/passerjack-plugin. needs you: run passerjack install <harness>, then passerjack changes remove <id> (it deletes this record)`
- `undo: refused, the <harness> plugin would come from another source than jackneil/passerjack-plugin. needs you: run passerjack changes remove <id> (it deletes this record)`
- `undo: refused, the tool cannot prove that the <harness> plugin would come from jackneil/passerjack-plugin. needs you: run passerjack changes remove <id> (it deletes this record)`
- `<harness> plugin: kept. To remove it too, run passerjack remove <harness> again`
- `<harness> plugin: kept. <program> uses the PasserJack plugin of Claude Code, and nothing more is needed`
- `<harness>: <program> uses the PasserJack plugin of Claude Code. needs you: run passerjack <command> claude-code`
- `<harness> mcp sign-in: ok`
- `<harness> mcp sign-in: not signed in. needs you: <what to do>`
- `<harness> mcp sign-in: status not recognized, <program> answered in a form that the tool does not know. needs you: run npx passerjack@latest doctor. If you are not signed in, <what to do>`
- `<harness> mcp sign-in: not checked, <program> does not say. needs you: if you are not signed in, <what to do>`
- `<harness> mcp sign-in: not checked, --offline`

THE HELPER OF THE AGENTS SCREEN. The screen is a page that this tool gives to your browser from your own computer. A program must run to give the page. That program is the helper: one small Node.js process for each person, which starts each time you sign in to the computer. `passerjack agents` installs it the first time, and asks you before that. `passerjack agents --install` installs it and opens no page.

What the install writes:

- A copy of the tool in the PasserJack folder, `tool/<version>/`. The helper runs this copy, because npm can delete the files that `npx` used. A new version goes beside the old copy. The old copy goes when the new helper answers. An older tool never replaces a newer copy: to go back, remove the helper first. When the copy of the same version has other bytes, `agents --install` replaces it and starts the helper again.
- `agents-screen.json` in the PasserJack folder, with mode 0600. It holds the key of the screen, its port (47274) and the `PATH` of the terminal that ran the install.
- On macOS, `~/Library/LaunchAgents/com.passerjack.agents.plist`. macOS can show a notice that a background item was added. The item has the name `node`.
- On Windows, `agents-start.js` in the PasserJack folder and the value `PasserJackAgents` in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`. Windows starts this file with `wscript.exe`, which opens no window. No administrator is necessary.
- On Linux there is no helper. Run `passerjack agents --serve` and keep the terminal open.

The start file and the Windows value are in a change record, as each change of the tool is. `undo` puts them back. When `undo` refuses, run `passerjack agents --install`.

The screen keeps its notes in `agents-seen.json` in the PasserJack folder, with mode 0600. The notes hold the session files that the screen saw, and for each program the first look of the screen after the last change. A light is green only for a session that came after that look. When the notes are lost, or when you delete a change record, each row asks for a new session. `uninstall` removes the file.

THE PATH. A program that starts at the sign-in gets a short `PATH`, on which `claude`, `codex`, `grok` and `agy` are not found. The helper uses the `PATH` that the install recorded, so it finds the programs that your terminal finds. Folders of a project and of one `npx` run are not recorded. If a program is not found, run `passerjack agents --install` in the terminal where the program works.

The helper runs again after a crash on macOS. On Windows it runs again at your next sign-in to the computer, or when you run `passerjack agents`.

ONE COMPUTER, MORE THAN ONE USER. The page has one port, so only one user of the computer can have the screen at a time. The screen of one user shows nothing to another user. When another user has the port, `passerjack agents` says so. Ask that user to sign out of the computer, then run `passerjack agents --install`.

The helper adds no line to a log file. `passerjack agents --remove` stops it and removes each of these files. It keeps the change records.

ON WINDOWS, npm installs a program as a `.cmd` file, such as `codex.cmd`. The tool finds a `.cmd` file that npm or pnpm wrote. It reads the name of the script in that file, and starts Node.js with the script. It never starts the `.cmd` file and never uses a shell. A `.cmd` file of another kind is not found.

The helper prints these lines:

- `agents screen: a small helper program starts each time you sign in to this computer, so the screen opens again after a restart`
- `agents screen: would copy the tool to <path>, <n> files`
- `agents screen: would replace the copy of the tool in <path>, <n> files, and start the helper again`
- `agents screen: would start the helper`
- `agents screen: would record the PATH of this terminal and start the helper again`
- `agents screen: on, port <port>`
- `agents screen: on, port <port>, version <version>, older than this tool. fix: passerjack agents --install`
- `agents screen: on, port <port>, but nothing starts it at the next sign-in. fix: passerjack agents --install`
- `agents screen: on, port <port>, but nothing starts it at the next sign-in. To keep it on: passerjack agents --install`
- `agents screen: not installed`
- `agents screen: not installed. To add it: passerjack agents --install`
- `agents screen: installed, not running. fix: passerjack agents --install`
- `agents screen: installed, not running. On Windows it starts again at your next sign-in, or when you run passerjack agents. fix: passerjack agents --install`
- `agents screen: installed, not running. needs you: run passerjack agents --serve and keep the terminal open`
- `agents screen: the start entry of Windows is taken out again, because the helper did not start`
- `agents screen: installed, the files that it starts are not there. fix: passerjack agents --install`
- `agents screen: the port is in use by another program. needs you: close the program that uses port <port>, then run passerjack agents --install`
- `agents screen: another user of this computer has the screen on port <port>. needs you: ask that user to sign out of this computer, then run passerjack agents --install`
- `agents screen: the program on port <port> did not answer. needs you: wait one minute, then run passerjack agents --install. If this line stays, sign out of this computer and sign in again`
- `agents screen: no helper for this system. needs you: run passerjack agents --serve and keep the terminal open`
- `agents screen: refused, the home folder is not this account's home folder. needs you: run passerjack agents --serve and keep the terminal open`
- `agents screen: refused, a path has a character that the start file cannot hold. needs you: run passerjack agents --serve and keep the terminal open`
- `agents screen: refused, the path of the PasserJack folder is too long for the start entry of Windows. needs you: run passerjack agents --serve and keep the terminal open`
- `agents screen: refused, the screen makes a change now. needs you: wait until the change ends, then run the command again`
- `agents screen: refused, the tool was not copied to <path>. needs you: make sure that the disk has space and that you can write to this folder, then run the command again`
- `agents screen: refused, <path> is a link`
- `agents screen: not stopped. needs you: sign out of this computer, sign in again, then run the command again`
- `agents screen: not stopped, the system still has the job that starts it. needs you: sign out of this computer, sign in again, then run the command again`
- `agents screen: not removed, the system did not answer if the start entry is there. needs you: run the command again`
- `agents screen: not removed, <path> was not deleted. needs you: make sure that you can write to this folder, then run the command again`
- `agents screen: refused, another run changed the helper while this one waited. needs you: run the command again`
- `agents screen: stopped`
- `agents screen: removed`
- `undo: refused, the start file of the agents screen changed after the change. next: passerjack agents --install`
- `undo: refused, the tool files that this change starts are not there. next: passerjack agents --install`
- `undo: refused, an undo of the agents screen cannot be undone. next: passerjack agents --install`
- `undo: refused, this change of the agents screen did not finish. next: passerjack agents --install, then passerjack changes remove <id>`

THE AGENTS SCREEN. `passerjack agents` opens a page on this computer, "Agents on this computer", at `http://127.0.0.1:47274/`. It has a row for Claude Code, Codex, Grok Build and Antigravity. A small server on this computer gives the page, and only this computer can connect to it. The page opens only in a browser that you connected with a number (see below). To use another browser, open the page in it and connect it too. `passerjack agents --forget-browsers` disconnects each browser.

Each button shows what it would change before you agree. The buttons run the same commands as this tool, so each change makes a change record.

CONNECT A BROWSER ONE TIME. The first time that a browser opens the page, the page shows a number of 6 digits. Run `passerjack agents` in a terminal and type that number. The browser is then connected, and the page opens by itself. Do this one time for each browser. Do it again after a browser clears its site data. The screen knows 8 browsers. One more takes the place of the browser that was used longest ago. No key is in the address of the page, and the browser holds no key of the tool. If you type no number and no page opens by itself, the command ends with exit code 1.

| Form | What it does |
| --- | --- |
| `agents [--dry-run] [--yes]` | Makes sure that the helper is installed and runs, then opens the page. If a page waits for its number, it asks for the number. |
| `agents --no-open [--dry-run] [--yes]` | Does the same and opens no page. |
| `agents --install [--dry-run] [--yes]` | Installs the helper only. |
| `agents --remove [--dry-run] [--yes]` | Removes the helper. |
| `agents --stop` | Stops the helper until you next sign in to this computer. |
| `agents --status [--json]` | Shows if the helper runs. |
| `agents --forget-browsers` | Forgets each browser. Each browser then shows a new number. |
| `agents --serve` | Runs the server in this terminal. The helper runs this form. |

Each form takes only the options that this table shows for it. With another option, the command shows its usage, changes nothing and ends with exit code 2.

The tool and the page also use these lines:

- `agents screen: on already, port <port>`
- `agents screen: opened in your browser, <address>`
- `agents screen: ready, <address>`
- `The page shows a number of 6 digits. Type it here, or press Enter for none:`
- `agents screen: this browser is connected. The page opens by itself in a moment`
- `agents screen: the list of browsers was full, so this browser took the place of the browser that was used longest ago`
- `agents screen: no page that waits shows that number`
- `agents screen: no browser was connected. needs you: run passerjack agents again, and type the number that the page shows`
- `agents screen: a browser waits for its number. needs you: run passerjack agents in a terminal, and type the number that the page shows`
- `agents screen: if the page shows a number, run passerjack agents again and type it`
- `agents screen: each browser is forgotten. A browser that opens the screen shows a new number`
- `agents screen: the browsers were not forgotten, the screen did not answer. needs you: run passerjack doctor`
- `agents screen: not open, the helper did not answer. needs you: run passerjack doctor`
- `agents screen: no page opens here, because this computer is remote or has no desktop. needs you: run passerjack agents on the computer itself`
- `agents screen: a request failed, status <status>`
- `the program <program> was not found on this computer`
- `PasserJack is not added to <program>`
- `a session started after the last change`
- `a session started after the last change, and <program> does not say if its sign-in to PasserJack is done`
- `the tool did not see a new session of <program> start. Start a new session in <program>`
- `start a session in <program> to finish the check`
- `this computer is not signed in to PasserJack, so its agents get no messages`
- `the tool cannot reach PasserJack now, so it cannot check a session of <program>`
- `sign this computer in to PasserJack, at the top of this page`
- `press Sign in again in <program>, and sign in on the browser tab that opens`
- `open More, then press Sign in again in <program>, and sign in on the browser tab that opens`
- `if <program> is on this computer, run passerjack agents --install in the terminal where <program> works`
- `if <program> is on this computer, run passerjack agents --stop, then run passerjack agents --serve in the terminal where <program> works and keep the terminal open`
- `the tool got no answer that it can read from <program>, so it cannot check PasserJack there`
- `press Check again. If this stays, make sure that <program> starts in a terminal and that it is up to date`
- `open More, then press Remove. The plan removes only the entries of the tool, and the plugin stays`
- `session notes: the tool cannot keep them, so a row can ask for a new session again. needs you: make sure that the disk has space and that you can write to the PasserJack folder, then press Check again`
- `sign-out: nothing to do, this computer has no sign-in`
- `bridge files: not added`
- `<program>: <command>, <state>`
- `sign-in: would open a browser tab, where you sign this computer in to PasserJack`
- `sign-in: would replace the sign-in that this computer has now`
- `sign-out: would end the sign-in of this computer on the server, then delete it here`
- `sign-out: the agents on this computer then get no messages until you sign in again`
- `<harness> mcp: would sign in again. <program> opens a browser tab, and you sign in there`
- `<harness> mcp: not signed in, <program> is not found`
- `<harness> mcp: not signed in, the program answered <status>`
- `<harness> mcp: the program says that the sign-in is done`
- `needs you: start a new session in <program>`
- `change: refused, another change runs now`
- `change: refused, the plan is more than 5 minutes old or was used. Look at the plan again`
- `change: refused, the computer changed after the plan was made. Look at the plan again`
- `change: refused <command>. It was not in the plan, because the computer changed. Look at the plan again`
- `change: stopped. No other program starts for it. What is done stays, and Undo can take it back`
