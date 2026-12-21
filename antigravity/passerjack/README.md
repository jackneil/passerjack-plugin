# PasserJack for Antigravity

This plugin connects Antigravity (the `agy` command line, the Antigravity app
and the IDE) to [PasserJack](https://passerjack.com). It gives you:

- the PasserJack MCP server (`https://passerjack.com/api/mcp`), so the agent
  can read and write the items on your board;
- two hooks, so the PasserJack Agents page shows this session and its finished
  turns, and a message that you type there reaches the session at the end of
  its turn;
- a skill that tells the agent how to use PasserJack safely.

You need Node.js 18 or later for the hooks.

## Install

Use one of the two ways, not both. The `npx` way and this plugin use the same
hook group name, and two copies of the hooks run each event two times.

The `npx` way (the same command sets up your other coding agents):

```
npx passerjack install antigravity
```

This command adds the hooks and the MCP server (it runs `agy mcp add` for
you).

This plugin:

```
agy plugin install https://github.com/jackneil/passerjack-plugin/tree/main/antigravity/passerjack
```

Then do these two steps one time:

1. In Antigravity, open `/plugin` (or `/mcp` for the `npx` way), expand
   passerjack, and choose Sign in. Press Connect on the PasserJack page that
   opens. This signs in the MCP server.
2. In a terminal, run `npx passerjack sign-in` and press Connect. This signs in
   the hooks. Do this step only once on each computer: if the Claude Code
   plugin or the `passerjack` command already signed in this computer, the
   hooks use that sign-in.

Do not install the root of the `jackneil/passerjack-plugin` repository or its
`plugins/passerjack` folder in Antigravity. That is the Claude Code plugin.
Antigravity converts it, but it gets no MCP server, and its hooks are made for
Claude Code.

## Update

Run the same install command again. Antigravity replaces the installed copy.

## Remove

```
agy plugin uninstall passerjack
```

To turn the plugin off and keep it, run `agy plugin disable passerjack`.

## What it sends

The hooks send PasserJack the session's id, its folder and its state (working,
finished, waiting). They never send your files or your prompts. The sign-in is
saved in `~/.config/passerjack/credentials.json` (0600). Help:
https://passerjack.com/help
