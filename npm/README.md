# passerjack

The `passerjack` command-line tool sets up PasserJack on one computer: the Claude Code plugin, the hooks and the MCP entry of each agent harness, and one sign-in for the computer. It also checks the setup and repairs it, with a backup and an undo for each change.

CAUTION: `--fix`, `install`, `update`, `remove`, `undo` and `uninstall` change the settings files of other programs. Do a dry run first (`--dry-run`). Read what it says before you agree.

It needs Node.js 18 or later. It has no dependencies and no install script. Use an exact version:

```
npx passerjack@<version> doctor
```

To see where a version came from, run `npm audit signatures` after an install. Each version is published from the public repository `jackneil/passerjack-plugin` by its workflow, with npm provenance.

On Windows, PowerShell can refuse the `passerjack.ps1` file that npm makes ("running scripts is disabled on this system"). Then run `passerjack.cmd doctor`, or run `npx passerjack@<version> doctor` from cmd.exe. The tool never changes an execution policy.

The commands, the change records, the exit codes and every line that the tool prints are in `cli/README.md` of this package.

The tool sends no usage data. Its only network calls go to the PasserJack server, and one read of the npm registry in `doctor` and `update` (not with `--offline`).
