/**
 * EACH HARNESS, FOR THE `passerjack` TOOL (design section 6): its program,
 * where its MCP entry goes and how, which engine target holds its hooks,
 * whether the program writes its own settings file while it runs, and the
 * steps that only the person can do.
 *
 * Two kinds of change (D2). A PROGRAM CHANGE runs the program's own command
 * by its absolute path (`claude mcp add`, `codex mcp add`, `gemini mcp add`,
 * `grok mcp add`, `agy mcp add`); the program owns its format and its own concurrency, and
 * the undo is its own remove command. A FILE CHANGE is an edit by the engine
 * (the strict merge, the text insert, a file of PasserJack's own). The tool
 * NEVER edits `~/.claude.json` or `~/.claude/settings.json` by hand: Claude
 * Code writes the first while it runs.
 *
 * The MCP entries of a text insert carry the MCP address and never a key:
 * the tool writes no key into any program's file. Each entry is the server's
 * OAuth block for that client (`connectSnippets` in `src/lib/agent-snippets.ts`,
 * pinned by `tests/unit/passerjack-cli-dry-run.test.ts`), except Cursor,
 * whose page block carries a key placeholder: the tool writes its address
 * only, and Cursor asks for the sign-in (NOT VERIFIED on a live Cursor).
 *
 * THE PROGRAM'S OWN PASSERJACK PLUGIN (`pluginCommands`, Codex, Grok Build and
 * Antigravity): the argument lists that `update` and `remove` run while that
 * plugin covers the harness (`nativePlugin` in `native.mjs`), and the read
 * that says whether it is there (`entryThere`; plain data, kept in the change
 * record). `install` never runs one: `npx passerjack install` leads, and it
 * adds the tool's own hooks (the owner's decision of 2026-12-21). `add` is
 * the undo of a remove. Read from each program's `--help` on 2026-12-23
 * (codex-cli 0.179.0, grok 1.0.50, agy 1.6.3) and walked in throwaway homes on
 * 2026-12-21.
 *
 * `signInStep` is how a person signs in to PasserJack's MCP server in that
 * program; `mcpSignIn` in `native.mjs` reads whether they did, where a program
 * says it.
 */

import path from "node:path";

/** The bridge's own harness names (`bridge/harnesses.mjs`), plus Claude Code, which runs the plugin. */
export const HARNESS_ORDER = [
  "claude-code",
  "codex",
  "gemini",
  "cursor",
  "copilot",
  "opencode",
  "grok",
  "kilo",
  "goose",
  "junie",
  "devin",
  "continue",
  "windsurf",
  "antigravity",
  "amp",
  "cline",
  "vibe",
];

/** The one install line of the Antigravity plugin. agy has no `plugin update`: the same line replaces the copy. */
/**
 * PASSERJACK'S PUBLIC PLUGIN REPOSITORY on GitHub, the ONE source of each plugin that the tool fetches. Each address
 * and each test of a source is made from this name (`OUR_SOURCE` in `native.mjs`, the marketplace of Claude Code).
 */
export const PLUGIN_REPO = "jackneil/passerjack-plugin";
export const ANTIGRAVITY_PLUGIN = ["plugin", "install", `https://github.com/${PLUGIN_REPO}/tree/main/antigravity/passerjack`];
/**
 * The install of Grok Build's plugin, by the FULL ADDRESS of the repository and the plugin's folder in it. Never by
 * the bare name `passerjack`: Grok takes a name from any marketplace that it knows. `--trust` skips Grok's own
 * confirmation, which a command with no terminal cannot answer; the address in the same command is what makes that
 * safe (walked on Grok Build 1.0.50 in a throwaway home, 2026-12-23: the record's kind is `Git` with this address).
 */
export const GROK_PLUGIN_ADD = ["plugin", "install", `https://github.com/${PLUGIN_REPO}.git#plugins/passerjack`, "--trust"];

/** The read of a program's own JSON list: an entry whose `field` is `value`. */
const inList = (args, field, value, otherwise = null) => ({ has: args, hasRead: { kind: "json", field, value, ...(otherwise ? { otherwise } : {}) } });

/**
 * Claude Code's own lists of its plugins and its marketplaces. `claude plugin
 * uninstall` answers 1 when the plugin is not there, so `remove` reads the
 * list first.
 */
export const CLAUDE_PLUGIN_THERE = inList(["plugin", "list", "--json"], "id", "passerjack@passerjack");
export const CLAUDE_MARKET_THERE = inList(["plugin", "marketplace", "list", "--json"], "name", "passerjack");

/** The OAuth entry of opencode and Kilo Code: a remote server, enabled, with no key. */
const remoteEntry = (mcpUrl) => ({ type: "remote", url: mcpUrl, enabled: true });

/** Grok Build's table of the user's PasserJack server. */
const grokMcpTable = (home) => ({ kind: "toml", file: path.join(home, ".grok", "config.toml"), table: "mcp_servers.passerjack" });

/**
 * The facts of one harness for `origin`. `home` is the home folder;
 * `harnessHome(name, fallback)` resolves COPILOT_HOME behind the engine's
 * fence (CODEX_HOME is not read, as in the served script: #1007i).
 *
 * @param {string} harness
 * @param {{ home: string, origin: string, harnessHome: (name: string, fallback: string) => string }} ctx
 */
export function harnessFacts(harness, { home, origin, harnessHome }) {
  const mcpUrl = `${origin}/api/mcp`;
  const p = (...parts) => path.join(home, ...parts);
  switch (harness) {
    case "claude-code":
      return {
        label: "Claude Code",
        program: "claude",
        folders: [p(".claude")],
        mcp: {
          kind: "program",
          add: ["mcp", "add", "--scope", "user", "--transport", "http", "passerjack", mcpUrl],
          remove: ["mcp", "remove", "--scope", "user", "passerjack"],
          has: ["mcp", "get", "passerjack"],
        },
        plugin: true,
        hooks: null,
        needsYou: ["in Claude Code, press Connect for the MCP sign-in and for the plugin's sign-in, then type /reload-plugins"],
        signInStep: "run claude mcp login passerjack, then press Connect in the browser",
      };
    case "codex": {
      // NOT CODEX_HOME: the engine's Codex target is `~/.codex/hooks.json` (`makeTargets`), as in the served
      // script. The fence of `harnessHome` is anchored at the current folder, so from the home folder it would
      // take a CODEX_HOME that a project's settings point into the project (#1007i). The tool honours the
      // variable when that fence no longer depends on the current folder.
      const dir = p(".codex");
      return {
        label: "Codex",
        program: "codex",
        folders: [dir],
        mcp: { kind: "program", add: ["mcp", "add", "passerjack", "--url", mcpUrl], remove: ["mcp", "remove", "passerjack"], has: ["mcp", "get", "passerjack"] },
        // With the PasserJack plugin on, `codex mcp get passerjack` answers 0 for the plugin's own server: only this
        // table says whether `codex mcp add` added one (`entryThere` in `native.mjs`).
        mcpTable: { kind: "toml", file: path.join(dir, "config.toml"), table: "mcp_servers.passerjack" },
        hooks: "codex",
        nativePlugin: true,
        pluginCommands: {
          // Codex updates a plugin in two steps: the marketplace's copy, then the plugin from it (0.179.0 has no
          // `codex plugin update`). `add` puts the new version in the cache and deletes the folder of the old one.
          update: ({ id, market }) => [
            { part: "marketplace", args: ["plugin", "marketplace", "upgrade", market] },
            { part: "plugin", args: ["plugin", "add", id] },
          ],
          remove: ({ id }) => ["plugin", "remove", id],
          add: ({ id }) => ["plugin", "add", id],
          there: ({ id }) => ({ has: null, hasRead: { kind: "codex-plugin", home, id } }),
          // Codex ends the trust of a plugin's hooks at each update of the plugin (openai/codex #69308i).
          steps: ["open Codex, type /hooks and trust the PasserJack hooks again"],
        },
        needsYou: ["open Codex, type /hooks and trust the PasserJack hooks (again after each change to a hook)"],
        // `codex mcp add` writes the entry, then opens the MCP sign-in in a browser and waits for it (Codex 0.179.0,
        // read on 2026-12-21): the shell says so before it runs the command, because the command can wait minutes.
        mcpSignIn: "Codex opens a browser tab for the MCP sign-in now. Sign in there. If you do not, run codex mcp login passerjack later",
        signInStep: "run codex mcp login passerjack, then press Connect in the browser",
      };
    }
    case "gemini":
      return {
        label: "Gemini CLI",
        program: "gemini",
        // Antigravity makes ~/.gemini too (its ~/.gemini/config, ~/.gemini/antigravity), so the folder and the folder of
        // settings.json are no sign of Gemini CLI: `install --all` wrote Gemini CLI's hooks on a computer with agy only.
        // The signs are the files that Gemini CLI itself writes there (`installation_id` on each run, the sign-in files;
        // `Storage` in gemini-cli `packages/core/src/config/storage.ts`, read on 2026-12-21), or PasserJack's own hooks
        // in settings.json (`presentBy`, plan.mjs).
        folders: [p(".gemini", "installation_id"), p(".gemini", "google_accounts.json"), p(".gemini", "oauth_creds.json")],
        presentBy: "files",
        mcp: {
          kind: "program",
          add: ["mcp", "add", "--scope", "user", "--transport", "http", "passerjack", mcpUrl],
          remove: ["mcp", "remove", "--scope", "user", "passerjack"],
          has: null,
        },
        hooks: "gemini",
        writesWhileRunning: { program: "Gemini CLI", names: ["gemini"] },
        needsYou: ["in Gemini CLI, trust the PasserJack hook when it says that the hook is not trusted"],
        signInStep: "in Gemini CLI, type /mcp auth passerjack",
      };
    case "cursor":
      return {
        label: "Cursor",
        program: null,
        folders: [p(".cursor")],
        mcp: { kind: "text", file: p(".cursor", "mcp.json"), format: "json", container: "mcpServers", entry: { url: mcpUrl }, full: { mcpServers: { passerjack: { url: mcpUrl } } } },
        hooks: "cursor",
        writesWhileRunning: { program: "Cursor", names: ["cursor"] },
        needsYou: ["start Cursor again, then sign in to passerjack in its MCP settings"],
        signInStep: "sign in to passerjack in the MCP settings of Cursor",
      };
    case "copilot": {
      const dir = harnessHome("COPILOT_HOME", p(".copilot"));
      return {
        label: "Copilot",
        program: "copilot",
        folders: [dir],
        mcp: { kind: "none", why: `add the MCP entry from ${origin}/setup/copilot-cli` },
        hooks: "copilot",
        needsYou: ["in VS Code or Copilot CLI, allow the PasserJack hooks when Copilot asks"],
      };
    }
    case "opencode":
      return {
        label: "opencode",
        program: "opencode",
        folders: [p(".config", "opencode")],
        mcp: {
          kind: "text",
          files: [p(".config", "opencode", "opencode.json"), p(".config", "opencode", "opencode.jsonc")],
          format: "jsonc",
          container: "mcp",
          entry: remoteEntry(mcpUrl),
          full: { $schema: "https://opencode.ai/config.json", mcp: { passerjack: remoteEntry(mcpUrl) } },
        },
        hooks: "opencode",
        needsYou: ["press Connect when opencode asks for the PasserJack sign-in"],
        signInStep: "press Connect when opencode asks for the PasserJack sign-in",
      };
    case "grok":
      return {
        label: "Grok Build",
        program: "grok",
        folders: [p(".grok")],
        // `grok mcp remove` answers 1 when the entry is not there (Grok's guide 07-mcp-servers.md, and `run_remove` in
        // its `mcp_cmd.rs`), so a remove reads Grok's own list first; a Grok whose list has no `--json` leaves the file.
        mcp: {
          kind: "program",
          add: ["mcp", "add", "--transport", "http", "passerjack", mcpUrl],
          remove: ["mcp", "remove", "passerjack"],
          ...inList(["mcp", "list", "--json"], "name", "passerjack", grokMcpTable(home)),
        },
        // `grok mcp add` writes this table (read in a new home on 2026-12-21); with the plugin on, only it says whether
        // the tool's entry is there beside the plugin's server.
        mcpTable: grokMcpTable(home),
        hooks: "grok",
        nativePlugin: true,
        pluginCommands: {
          update: () => [{ part: "plugin", args: ["plugin", "update", "passerjack"] }],
          // NEVER `--confirm`: Grok then removes each plugin of a repository that holds more than this one.
          remove: () => ["plugin", "uninstall", "passerjack"],
          add: () => GROK_PLUGIN_ADD,
          there: () => inList(["plugin", "list", "--json"], "name", "passerjack"),
        },
        needsYou: ["run grok login, then sign in to passerjack from /mcps in Grok Build"],
        signInStep: "run grok login, then sign in to passerjack from /mcps in Grok Build",
      };
    case "kilo":
      return {
        label: "Kilo Code",
        program: "kilo",
        folders: [p(".config", "kilo")],
        mcp: {
          kind: "text",
          files: [p(".config", "kilo", "kilo.jsonc"), p(".config", "kilo", "kilo.json")],
          format: "jsonc",
          container: "mcp",
          entry: remoteEntry(mcpUrl),
          full: { mcp: { passerjack: remoteEntry(mcpUrl) } },
        },
        hooks: "kilo",
        writesWhileRunning: { program: "Kilo Code", names: ["kilo"] },
        needsYou: ["press Connect when Kilo Code asks for the PasserJack sign-in"],
        signInStep: "press Connect when Kilo Code asks for the PasserJack sign-in",
      };
    case "antigravity":
      // agy has no `mcp get`: `has` is its list, and `hasRead` reads the row of `passerjack` in it (`entryThere`).
      // Its settings are under `~/.gemini/config` (the hooks too, `makeTargets`), not Gemini CLI's `~/.gemini`.
      return {
        label: "Antigravity",
        program: "agy",
        folders: [p(".gemini", "config")],
        mcp: {
          kind: "program",
          add: ["mcp", "add", "passerjack", mcpUrl],
          remove: ["mcp", "remove", "passerjack"],
          has: ["mcp", "list"],
          hasRead: { kind: "list", name: "passerjack" },
        },
        hooks: "antigravity",
        nativePlugin: true,
        pluginCommands: {
          update: () => [{ part: "plugin", args: ANTIGRAVITY_PLUGIN }],
          remove: () => ["plugin", "uninstall", "passerjack"],
          add: () => ANTIGRAVITY_PLUGIN,
          there: () => inList(["plugin", "list", "--json"], "name", "passerjack"),
        },
        needsYou: ["in agy open /mcp (or /plugin), expand passerjack and choose Sign in"],
        // agy has no read of a server's sign-in (`agy mcp list` says enabled or disabled only).
        signInStep: "in agy open /mcp (or /plugin), expand passerjack and choose Sign in",
      };
    default:
      if (!HARNESS_ORDER.includes(harness)) return null;
      return {
        label: harness,
        program: harness === "continue" ? "cn" : harness,
        folders: [],
        mcp: { kind: "none", why: `add the MCP entry from the PasserJack setup page of ${harness}` },
        hooks: harness,
        needsYou: harness === "cline" ? ["in Cline, turn on Enable Hooks"] : [],
      };
  }
}

/**
 * The MCP file of a text target: when the program has two (opencode.json and
 * opencode.jsonc, kilo.jsonc and kilo.json), the one that holds the
 * PasserJack entry, else the first that exists, else the first name.
 * `both` says that two files exist (doctor names it). `holds(text)` is the
 * text engine's own answer (`mcpEntryPresent` in `plan.mjs`): a pattern on
 * the raw text took a commented-out entry, or a key of that name in another
 * place, for the entry (M64 SEC-07).
 *
 * @param {{ file?: string, files?: string[] }} mcp
 * @param {(file: string) => string | null} readText
 * @param {(text: string) => boolean} holds
 */
export function mcpFileOf(mcp, readText, holds) {
  const files = mcp.files ?? [mcp.file];
  const texts = files.map((file) => ({ file, text: readText(file) }));
  const present = texts.filter((t) => t.text !== null);
  const holding = present.find((t) => holds(t.text));
  return { file: (holding ?? present[0] ?? texts[0]).file, both: present.length > 1 };
}
