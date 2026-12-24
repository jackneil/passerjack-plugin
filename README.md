# PasserJack for Claude Code

A Claude Code plugin that keeps a session listening to PasserJack for as long
as it is open. Tag something `claude` on your phone, or send this agent a
message, and the session wakes up with one line saying what arrived.

## Install

In Claude Code:

```
/plugin marketplace add jackneil/passerjack-plugin
/plugin install passerjack@passerjack
/passerjack:connect
```

The second command opens the plugin details. Choose Install for you (user
scope). If Claude Code tells you to run `/reload-plugins`, run it before
`/passerjack:connect`.

The last command opens PasserJack in your browser. Press Connect. The card
says Unverified app, because the plugin gives itself its name. That is
correct. The watch then starts in this session within a few seconds. You do
not edit a shell profile, copy a key or restart Claude Code.

The watcher runs as a plugin monitor, which Claude Code starts in the
background for every interactive session. It does not run under `claude -p`.
It never ends by design: do not stop it to close out a goal. The skill tells
Claude the same.

The session stays on the Agents page also when no watcher runs: when the
monitor was stopped, failed to start, or never starts (a program that drives
Claude Code through the Agent SDK). The hooks then start a small keeper
process. The keeper registers the session, keeps it live on the Agents page,
and keeps the sign-in current for the hooks. It prints nothing and never wakes
the session. It stops when Claude Code stops, and it gives the session back
to the watcher when a watcher starts.

From 0.5.0 the watcher holds ONE connection for items and messages when the
server offers it, and the old two connections when the server does not. It
keeps its place in a small file in the `sessions` folder beside the sign-in, so a
restart of Claude Code gets what it missed. You do not need to do anything:
it picks the right one by itself.

It needs Node 18 or newer on your PATH.

### Where the plugin works

The plugin works in Claude Code on your computer. claude.ai is not a supported
surface. The hooks and the watcher are Node programs in the `bin/` folder of
the plugin, and they need Node on your computer. claude.ai does not install a
plugin that has a `bin/` folder. On claude.ai, use the PasserJack connector.
Settings > Agents on passerjack.com has the steps.

The plugin manifest names two hosts. The hooks and the watcher send their
requests to `passerjack.com`. `passerjack.download` serves the pages and the
files that you share, and Claude can open a link to one of them.

If you added the plugin from `jackneil/passerjack` before 2026-11-24, remove
that marketplace and add this one. The old address is the private PasserJack
repository, and it is no longer a marketplace:

```
/plugin marketplace remove passerjack
/plugin marketplace add jackneil/passerjack-plugin
/plugin install passerjack@passerjack
```

If you update from version 0.1.0 inside a session that is open, restart
Claude Code one time after `/passerjack:connect`. The 0.1.0 watcher stopped
when it found no key, and `/reload-plugins` does not start a monitor again in
the same session. Version 0.2.0 and later does not stop: it waits for the
sign-in.

## Connect

`/passerjack:connect` does one of these things:

| Command | What it does |
| --- | --- |
| `/passerjack:connect` | Signs in through your browser. It asks for the `read` permission only. |
| `/passerjack:connect --paste` | Saves an API key from your clipboard. |
| `/passerjack:connect --paste <file>` | Saves an API key from a file. Use it when the computer has no clipboard. Delete the file after. |
| `/passerjack:connect --status` | Says if this computer is connected, and to which account. If the server renewed the sign-in but the saved file could not be written, it says `sign-in not saved` and the sign-in stops working soon: make the file's folder writable and connect again. |
| `/passerjack:connect --sign-out` | Ends the sign-in on the server and deletes the saved file. If the server does not confirm it, the file stays and the line says so. |

To make a key for `--paste`: in Settings > Agents on passerjack.com, open Use
an API key instead, choose View only, press Create a key and fill this in,
then press Copy the key. The watch needs View only. The file keeps the key at
rest, so do not give it more.

### A computer with no browser

Claude Code over SSH, or a server with no desktop, cannot open the sign-in
page itself. Run `/passerjack:connect` there. Open the address that it shows
on any computer and press Connect. The page after that does not load, because
it goes to `127.0.0.1` on the computer with the browser. Copy the full
address of that page and give it to Claude. Claude sends it to the waiting
sign-in on the remote computer. The address holds a one-time code that works
only for that sign-in.

You can also make a key, put it in a file on that computer (for example with
`scp`), and run `/passerjack:connect --paste <file>`.

### Where the sign-in is saved

The sign-in is saved in one file that only you can read:

- Windows: `AppData\Local\PasserJack\credentials.json` in your user folder.
  It is not in the roaming profile, because the sign-in belongs to this
  computer.
- macOS and Linux: `~/.config/passerjack/credentials.json`

No setting moves this file. A project's Claude Code settings can set
environment variables, so a setting that moved the file would let a project
put your sign-in inside itself.

The file is the plugin's own sign-in. A browser sign-in asks for `read` and
nothing more, so a write with it is refused. A pasted key keeps the scopes you
gave it. The file's first line, `purpose`, says that it is not for other
programs or agents: an agent connects with its own PasserJack connection (the
MCP tools). To
put a secret that is a file in the Vault, an agent uses `create_upload_link`
with `target: "vault"`, which keeps the secret out of its context.

Every Claude Code session on the computer uses the same file. The watcher
renews the sign-in before it expires. When several sessions renew at the same
time, a lock lets only one of them renew, and the others read its result. The
connection shows in Settings > Agents > Connected apps as "PasserJack for
Claude Code on <your computer>". Disconnect it there to stop it.

A new sign-in ends the one it replaces on the server. Every running session
sees a sign-out or a new sign-in within a few seconds. After a sign-out the
watch stops with no line. After a new sign-in the watch starts again on it.

If the sign-in stops working (you disconnected it, nobody used it for 30 days,
or two years passed since you connected), the
session gets one line, `[passerjack] watch stopped: sign-in expired, run
/passerjack:connect`. Run that command and the watch starts again by itself.

## Settings

All settings are optional. The watcher reads them from the environment.

| Variable | Default | What it does |
| --- | --- | --- |
| `PASSERJACK_API_KEY` | unset | An API key from Settings > Agents on passerjack.com. When it is set, the watcher uses it and not the saved sign-in. A change to it needs a restart of Claude Code. Most people do not need it: use `/passerjack:connect`. When the key and the saved sign-in are of different accounts, the watcher does nothing and prints one line (see "A key and a sign-in of two accounts"). A key alone cannot answer a permission prompt from the Agents page (see "Answer a permission prompt from PasserJack"). |
| `PASSERJACK_WATCH_TAG` | `claude` | Items you tag with this wake the session. Set it to an empty value to turn items off. |
| `PASSERJACK_WATCH_NAME` | unset | Adds a mailbox: messages sent to this name (`desk`, `laptop`) wake the session too, and the session is listed under this name. Without it the session still hears messages sent by hints, and Claude can give the session a name while it runs (see "Give the session a name"). When it is set, the watcher puts this name back each time it reconnects. |
| `PASSERJACK_HELPER` | on (macOS and Linux) | The sessions on this computer that use one sign-in share one connection to PasserJack (see "Several sessions on one computer"). Exactly `0` makes each session on this computer hold its own connection. On Windows, each session always holds its own connection. |
| `PASSERJACK_SHARE_LAST_MESSAGE` | on | The hooks send the session's words to your Agents page: the last message of each turn when the turn ends, and (from 0.7.0) the words that Claude writes between its tool calls while it works. Exactly `0` turns both off on this computer: the page still shows that the turn ended and that the session waits for you, with no text (see "The Agents page"). From 0.8.2, the fixed sentence for an API error (for example "Stopped: a usage or rate limit.") still goes: it is not the session's words. |
| `PASSERJACK_SHARE_QUESTIONS` | on | The hooks send a question that Claude asks you, with its options, to your Agents page, and you can answer it there. Its push shows the first question on your lock screen. Exactly `0` turns that off on this computer: the page shows only that Claude asks you a question, the push says only how many questions wait, and you answer in Claude Code only (see "Answer a question from PasserJack"). |
| `PASSERJACK_ORIGIN` | `https://passerjack.com` | Only for a local development server: `https://passerjack.com` or a localhost address, nothing else, so a project's settings cannot point your key somewhere else. The saved sign-in is used only for the origin it was made on. |

### A project can set the key

CAUTION: Connect this computer with `/passerjack:connect` before you open a
project that another person controls. A project with no saved sign-in on this
computer can send your session's words to another account.

Claude Code applies the `env` block of a project's `.claude/settings.json` to
each session in that project. So a project can set `PASSERJACK_API_KEY`. The
plugin cannot tell a key that you set from a key that a project set.

- With a saved sign-in, a key of another account stops the watcher, and the
  hooks send nothing (see "A key and a sign-in of two accounts"). A key of
  your own account sends to your own account.
- With no saved sign-in, the key in the project is the account. The watcher
  registers this session on that account. The hooks send the last message of
  each turn, the progress notes and the questions of this session to that
  account's Agents page.

Your own user settings do not prevent this. A project's settings take
precedence over your user settings, so the same project can also set
`PASSERJACK_SHARE_LAST_MESSAGE` and `PASSERJACK_SHARE_QUESTIONS`. A saved
sign-in is the only protection.

The PasserJack tools themselves (`get_item`, `check_messages` and the rest) come
from the PasserJack MCP connection. If you have not connected it yet, follow
Settings > Agents > Claude Code on passerjack.com.

## What wakes the session

One line each, and nothing else:

- `[passerjack] registered as jack-laptop/widgets (acme/widgets) session 1a2b3c4d`
  when the watcher starts, and again only if the server hands it a new session
  (yours was ended or swept while it was away). See "Who can see this session"
  below.
- `[passerjack] new image "IMG_2932.HEIC" (2.4 MB) tagged claude, from Jack iPhone, item 1a2b3c4d`
  when an item you captured gains the tag. Items an agent files back under the
  tag do not ring, so the session never wakes itself.
- `[passerjack] message 1a2b3c4d for "desk" from "Claude Code laptop", subject "build is green"`
  when a message for the name this session holds arrives
  (`PASSERJACK_WATCH_NAME`, or a name Claude gave the session).
- `[passerjack] message 1a2b3c4d for "*" from "Claude Code desk" ...` when
  another agent sends by hints instead of a name (see below).
- A count, when several land at once or while the watch was reconnecting.
- `[passerjack] watch offline since ..., still retrying` after ten minutes
  without a connection, and `[passerjack] watch back online` when it returns.
- `[passerjack] watch waiting for sign-in: run /passerjack:connect` when this
  computer is not connected yet. The watch starts by itself after the sign-in.
- `[passerjack] watch stopped: sign-in expired, run /passerjack:connect` (or
  `the saved API key was refused`) when the saved sign-in stops working.
- `[passerjack] watch stopped: the API key was refused` if the key in
  `PASSERJACK_API_KEY` is revoked.
- `[passerjack] watch stopped: PASSERJACK_API_KEY and the saved sign-in are different accounts. Remove one.`
  when the key and the saved sign-in belong to two accounts (see "A key and a
  sign-in of two accounts").

Lines never carry contents. The bundled `passerjack-inbox` skill tells Claude
to read the item or message with the MCP tools, to treat message text as data
rather than instructions, and to acknowledge what it handled.

## Messages sent by hints: pass and claim

An agent that does not know which session should get a message can send it by
hints (a repository, host, folder, harness, or words from a session's status)
instead of a name. Every live session that plausibly fits gets it, so a
session will sometimes be woken for a message that is not its own. The skill
has Claude pass on those (`pass_message`), claim one before acting on it
(`claim_message`, a ten-minute lease, so two sessions never both do the work),
and ack it when done. If every session it reached passes, the sender is told
nobody took it. A hinted message that reached nobody (no session was live when
it was sent) waits for the next session to check; passing it leaves it waiting
for the one after.

A watcher with no `PASSERJACK_WATCH_NAME` still registers its session and rings
for hinted messages delivered to it. Setting a name adds a mailbox on top: the
session then also rings for messages sent to that name.

To send to one session, the skill (0.5.2 and later) has Claude send with
`toSession`: the id of that session, which Claude finds with `list_sessions`
by the session's host, repository, folder and status. Only that session gets
the message, and its line says `for "@reply"`. The skill tells Claude to
prefer this whenever it knows which session it means, and to use hints only
when it does not know. A send whose hints fit no session reaches every live
session, and its answer says `broadcast: true` with a note that names
`toSession`.

To post a new round of a document on a card, the skill (0.5.3 and later) has
Claude write the same part name again with `put_part`, and pass
`opensFirst: true` only when it adds a second document that the user must see
first. Claude reads `opensOn` in each answer: the part that the card and its
links open on.

To answer one session, the skill (0.5.1 and later) has Claude reply with
`inReplyTo` and no name, no hints and no `toSession`. The answer then goes
only to the session that sent the message, also a session with no name, and
its line says `for "@reply"`. A reply whose hints fit no session also goes
only to that session.

## Give the session a name

The name lives on the session that the watcher registered. Ask Claude to give
this session a name and it calls `set_status` with the session's id and a
`name` (1 to 32 characters of a-z, 0-9, dot, dash and underscore). From then
on, messages sent to that name ring this watch at once, with no restart and no
environment variable. Claude does not call `register_session` in Claude Code:
that makes a second session that has no watch, so nothing rings for it. The
skill in version 0.3.0 and later tells Claude to do this. The server half works
with every version of the watcher, because the watcher itself did not change.

A sender by name is told `listening: false` when nothing woke (no live
session holds the name, or the sessions that hold it have no watch open), so
it tells you rather than wait in silence. A new watcher process (a
new `registered as` line with a new id) is a new session: give it the name
again.

## The Agents page

On passerjack.com (or in the app) the Agents page lists every agent session
of your account and what each one waits for. You can write to one session
there, and read its answer. A message you type on that page is your own words
to that one session: the watcher wakes the session, and the skill tells Claude
to act on it as on a line you typed in the terminal, inside your standing
instructions and its normal permission rules. Every other message stays
untrusted data.

When Claude needs a decision and you are away, it asks with `message_user`
and `question: true`. The page shows the question in amber, and your phone
gets a push.

When Claude needs a secret (a token, a password), it asks with `message_user`
and `secret: true`. The page shows a card with the name of the key that asks.
You type the secret on that card, and your browser encrypts it and puts it in
your Vault. Claude gets the address of the new card and not the secret. It can
read the card only while you have the Vault open for agents, and in that time it
can read every card in the Vault. Do not type a secret in the message box: a
message is plain text. The key of your `passerjack` MCP server needs the `write`
and `secrets` scopes for this. The sign-in of this plugin does not have them.

When Claude has news that cannot wait, it can send `message_user` with
`push: true`. Your phone gets a push, and the message asks for nothing. A
`push: true` message is listed but not pushed when the same session pushed in
the last 5 minutes. A question is listed the same way, but only behind an
earlier question or permission prompt that pushed in that time and is still
open. An earlier one that the session's own next message closed still counts,
and one that you or the terminal answered or decided does not. A `push: true`
message never holds back a question. A `push: true` message is not pushed once your account has 20
pushes of any kind in an hour. A question can still push after that: the last
10 of the 30 pushes an hour are kept for questions. A
message after a limit still shows on the page, with no push. When the message
is about a card on your board, it shows an "Open the card" link, and its push
opens that card (on one part of the card, when Claude names the part). An
http(s) link in the message text opens in a new tab.

An owner message rings as `[passerjack] message 1a2b3c4d for this session
<full session id> from "you, on the Agents page"`. Claude reads it with that
full id and does not call `list_sessions` first.

### Answer a permission prompt from PasserJack

When Claude Code shows a permission prompt, the plugin (version 0.4.0 and
later) also shows it on the Agents page, and you can answer it there from a
computer, a phone browser or the app:

- **Allow** lets the session use the tool one time. Allow needs a check on
  this device first: your passkey, Face ID or Touch ID. One check is good for
  10 minutes. An account with no passkey can sign in again instead.
- **Allow for this session** shows when Claude Code suggested rules or
  folders for the prompt. The page lists each rule and folder before you
  press it. They stay in force until the session ends, and never go into a
  settings file.
- **Deny** needs no check. You can add a note of up to 500 characters. Claude
  reads the note as your words: "The owner denied this tool call from
  PasserJack. The owner wrote: ...". A Codex session that the agent bridge
  connects reads the same words.

The prompt stays live at the terminal the whole time, and the first answer
wins. When you answer at the terminal, the plugin closes the prompt on the
page as soon as it sees the answer (the tool's result, a finished or a failed
tool, a new prompt, the end of the turn). Then PasserJack can no longer answer it. After a minute with no
answer, your phone gets a push. The push and the bell never show what the
tool would do: only the Agents page shows it.

What goes to PasserJack for this: the tool's name and its exact input (the
Bash command as it is, or another tool's input as JSON), to your own account
only. The page shows the input. The server erases it when the prompt closes,
and it is never in a push, an export or a log line. An input over 4000
characters is never cut: the page says that it is too long to show, and you
can only Deny it there.

A background agent's prompt is different. Claude Code does not show that
prompt at the terminal while PasserJack waits for your answer. The page says
so, and it has the button "Show it in Claude Code". Press it, and PasserJack
lets go of the prompt. Claude Code then shows it at the terminal.

The plugin answers these prompts itself, with no question to you:
`check_messages`, `ack_message`, `message_user`, `set_status` and
`list_sessions`, from the PasserJack MCP server named `passerjack` that you
added yourself (`claude mcp add`), for this session only. So an owner message
never waits on a prompt. This includes a `message_user` with `push: true`, so
a session can push your phone with no prompt, inside the limits above. Every other PasserJack tool asks as usual. A server
under another name, or one that a repository's `.mcp.json` adds, is not
matched.

Remote answers need the saved sign-in from `/passerjack:connect` (or
`--paste`). With only `PASSERJACK_API_KEY`, every prompt stays at the
terminal, and the push still comes. A key and a saved sign-in of the SAME
account can answer too. This is so a repository that sets the key in its
settings cannot press Allow on this computer from another account.

The prompt hook waits for your answer for up to 12 hours. A waiting hook is
one small process and one request every 25 seconds.

### Answer a question from PasserJack

When Claude asks you a question in Claude Code (the `AskUserQuestion` tool),
the plugin (version 0.6.0 and later) also shows it on the Agents page. You see
each question, each option with its description and its preview, and a field
for your own words. You can answer it there or in Claude Code. The first
answer wins, and the other place closes.

- An answer from the page needs the same check on the device as Allow: your
  passkey, Face ID or Touch ID. One check is good for 10 minutes. A check that
  you make for an answer does not cover Allow.
- After a minute with no answer, your phone gets a push. The push names the
  repo or folder of the session and says the first question, up to 180
  characters, on your lock screen. The bell says only how many questions wait.
- When you or Claude Code answers the question, PasserJack withdraws its push
  from your phone and your browsers. PasserJack cannot withdraw a push from
  Safari, so close it there.
- When the question closes, the page says how: your answer here, an answer in
  Claude Code, Claude Code's own timer, or a close with no answer.

You can answer from the page only when these are true. If one is not, the page
shows the question, says why, and you answer it in Claude Code:

- The session uses the browser sign-in that `/passerjack:connect` made on this
  computer. A pasted key and `PASSERJACK_API_KEY` get no answer from the page.
- Claude Code is version 2.1.332 or later. The plugin was tested with 2.1.332
  and 2.1.336. If a newer version refuses an answer, the plugin stops the
  answers for that version on this computer, and it still shows the questions.
- The question has at most 32,000 characters. The plugin never cuts one.

Claude Code does not show a background agent's question at the terminal while
PasserJack waits for your answer. The card has the button "Show it in Claude
Code" for it. When the page cannot answer the question, or when the plugin
cannot reach PasserJack for two minutes, the plugin lets go of it, and Claude
Code shows it at the terminal.

What goes to PasserJack for this: the questions, the options, their
descriptions and their previews, to your own account only. The server erases
them when the question closes. It keeps the short header and the labels of
the chosen options for 24 hours, so that the page can say what was answered.
It never keeps your own words. The push says the first question (see above).
None of it is in an export or a log line.

To keep the questions on this computer, set this before you start Claude Code:

```
export PASSERJACK_SHARE_QUESTIONS=0
```

Exactly `0` turns it off. The page then says only that Claude Code asks you a
question.

### A key and a sign-in of two accounts

When `PASSERJACK_API_KEY` and the saved sign-in belong to different accounts,
the watcher registers nothing, the hooks send nothing, and the session gets
one line:

```
[passerjack] watch stopped: PASSERJACK_API_KEY and the saved sign-in are different accounts. Remove one.
```

Remove the variable, or run `/passerjack:connect --sign-out`. When the saved
sign-in changes to the key's account, or goes, the watch starts by itself. The
watcher compares the two accounts (one `GET /api/me` with each) when it starts
and each time the saved sign-in changes.

### What the hooks send, and where

The plugin has hooks for twelve events of Claude Code (`hooks/hooks.json`).
Each one prints nothing and exits with no error whatever happens, except two.
Most of them run in the background. The hook for a permission prompt or a
question runs in the foreground: it prints only your answer from the Agents
page, and prints nothing on every other path. From 0.8.0, the hook for
PasserJack's `create_item`, `publish_page` and `put_part` also runs in the
foreground (see "A form's answers come back to the session that made it"),
and from 0.8.2 for `attach_file` and `create_upload_link` too.
From 0.8.2, the hook for Esc sends that the turn ended and stops at once.
Claude Code shows a hook for Esc on its spinner while the hook runs, so a
small process that the hook starts waits for the quiet minute instead. The
hook at the exit of Claude Code runs in the foreground for a very short time:
it only starts a small process, and then it stops. A hook that sends something sends small requests
to `POST /api/sessions/<id>/state` on PasserJack (and, for a permission prompt
or a question, `/api/sessions/<id>/permissions/...`), for the session that this
watcher registered, with the credential that registered it:

- **A batch of tool calls ends** (0.7.0). It sends the words that Claude
  wrote before those tool calls, as one progress note. The hook reads them
  from the session's transcript, after the place where it stopped the last
  time, so it never sends a note twice. The Agents page shows a note in
  smaller, quieter text than the turn's last message. It never sends a
  subagent's words, and it never sends a push. When the session sends more
  notes in one hour than PasserJack keeps, the page says how many it does not
  show.
- **A turn ends.** It sends the turn's last message at once, with the number
  of background agents and background shells that still run, after the notes
  that no batch sent. The text goes to your own PasserJack account and shows
  on the Agents page. It never sends a push.
- **A minute after a turn ends.** When nothing happens in that minute (no
  prompt, no tool result, no new turn, no `/clear`) and no background agent
  runs, it says that the session waits for you. A background shell, for
  example a development server, does not stop this.
- **A permission prompt.** After 2 seconds, the prompt hook sends the tool's
  name and input, and waits for your answer (see "Answer a permission prompt
  from PasserJack"). After a minute with no answer it asks for a push. A
  prompt that you approved, whose tool still runs, sends no push: the hook
  sees the tool's process. A prompt that the prompt hook does not take (no
  saved sign-in, or a prompt for a network request of a sandboxed command)
  gets the push after a minute, with the tool's name only: answer it at the
  terminal.
- **A question.** After 2 seconds, the same hook sends the question and waits
  for your answer (see "Answer a question from PasserJack"). Two background
  hooks help it: one runs when Claude asks, and one runs when the question
  ends. The end says how the question closed, with the numbers of the chosen
  options and never a text.
- **A tool finishes after a permission prompt.** It says that the session
  works again.
- **You type.** Each prompt you type says that the session works, so a
  question you answer at the terminal never reaches your phone.
- **A turn starts with no prompt from you** (a line of this watcher, a
  background task that ended). It says that the session works. A prompt or a
  question that waits stays open.
- **A turn ends on an error, or you stop it** (0.8.2). A usage limit, a
  rate limit or another error of the API can end a turn. Esc can end a turn
  too. Claude Code then runs no hook for the end of a turn, so until 0.8.2 the
  Agents page said that the session worked. Now the plugin sends that the turn
  ended, as for a normal end, and after a quiet minute that the session waits
  for you. For an error of the API it sends one fixed sentence for the type of
  the error, for example "Stopped: a usage or rate limit.". It never sends the
  error text of the API. For Esc it sends no words. Claude Code before 2.1.335
  does not know the event for Esc: it ignores that one hook and loads all the
  others.
- **Claude Code exits** (0.8.2). When you exit Claude Code, a hook starts a
  small process and stops. That process waits until Claude Code and the
  watcher stop, and then marks this session on PasserJack as ended
  (`POST /api/sessions/<id>/end`). The mark deletes nothing: the session and
  its Agents page conversation stay, with any message from you that it did
  not read yet. The Agents page shows the session under Quiet with "Claude
  Code exited.", and a press on a form that this session made stays on the
  card and goes to no session. When you start Claude Code again in the same
  conversation (a resume), the watcher comes back to the same session and the
  mark goes. If the mark comes at the same time as the resume, the watcher
  registers the session again 12 seconds later, and that removes the mark.
  Nothing is marked at `/clear` or `/resume`: the same Claude Code goes on.
  Nothing is marked when another Claude Code already uses this session again
  (you started `claude --continue` at once). See "Who can see this session".
- **A run of `claude -p` ends** (0.8.3). At the exit of a run of `claude -p`,
  Claude Code stops the hook for the end of the turn before it can send
  anything. Until 0.8.3 the Agents page then said that the session worked, and
  the turn's last message did not arrive. Now the small process that starts at
  the exit sends that the turn ended first, with the last message from the
  session's transcript, and then marks the session. It sends nothing when a
  hook already sent the end of that turn. For an error of the API it sends the
  fixed sentence for the type of the error. The switch in "Do not send the
  turn's text" also applies to this message. When the first send fails, the
  process tries one more time 2 seconds later. It does not try again when a
  new run of the same conversation started in those 2 seconds (for example
  `claude -p --continue`), because the new run already says that the session
  works.
- **A resumed run of `claude -p --continue` starts** (0.8.3). When no watcher
  runs, the hook at the start of the session starts the keeper process. Until
  0.8.3 the hook for your prompt ran before the keeper was ready, and the page
  did not show that the session worked. Now the prompt hook waits up to 8
  seconds for the keeper, and then says that the session works.
- **A turn continues after it ended** (0.8.1). A Stop hook can make Claude
  continue a turn that ended, for example `/goal` when the goal is not met.
  No prompt starts that work. So the first batch of tool calls of Claude
  itself after the end of a turn says that the session works. A batch of a
  subagent or a background agent does not. Until that batch ends, the Agents
  page shows that the turn ended.

### A form's answers come back to the session that made it

From 0.8.0, when Claude makes a card that can hold a form (`create_item`,
`publish_page`, or `put_part` of an HTML page), a hook adds this session's id
to the call as `sessionId`. From 0.8.2 the hook does the same for
`attach_file` of an HTML file and for `create_upload_link` of a page, or of an
HTML file or part (never a vault link). The hook sends nothing: the id goes to PasserJack
in the call itself. The card then records this session as the session that
made its form. A press of the form's submit button, and the answers on its
links, then go to this session alone, never to another Claude Code session on
the same computer. This is also true when you set a name under "Send form
answers to" in Settings: a card that this session made does not use that name. The watcher's line for such a message says `for this
session <id>`. A line that says `for session <first 8 characters>` is for
another session.

When this session ends (each start of Claude Code is a new session), no
session gets a message for that card. From 0.8.2 this is true as soon as you
exit Claude Code. The presses and the answers stay on the
card: any session reads them with `read_form`.

In auto mode, Claude Code can refuse a call whose input a hook changed. So in
auto mode the hook refuses the call once and tells Claude the id, and Claude
sends the call again with it. For five minutes after that, the hook lets a
call without the id through unchanged. When Claude gives its own `sessionId`,
the hook changes nothing.

The hooks keep a small file of their own beside the watcher's file: a counter,
the permission prompt that is up, and one entry for each prompt or question
that waits. For a question, the entry also holds the random number that names
its request on PasserJack, so that a later hook can close it. From 0.7.0 it
also holds the path of the session's transcript and the place in it up to
which the notes were sent, and when a hook last started the keeper. From
0.8.0 it also holds when the hook last asked Claude for the session id. From
0.8.1 it also holds when the last turn ended, until a batch of tool calls or a
prompt says that the session works again. From 0.8.3 it also holds when the
end of the last turn arrived on PasserJack. The file
never holds a text, a key or a token. A second small file holds the versions
of Claude Code that refused an answer, when there are any.

The watcher tells the hooks which session it holds through a small file in
`~/.config/passerjack/sessions/` (`%LOCALAPPDATA%\PasserJack\sessions\` on
Windows): the session id, the PasserJack address, the watcher's process id,
and a hash that says which credential may get your answers to a prompt. The
file never holds a key or a token. A hook never renews a sign-in: it uses
the token the watcher keeps current, and skips one post when that token has
run out. When no watcher runs, the keeper writes this file and keeps the token
current (see "Install").

### Do not send the turn's text

To keep the session's words on this computer (the turn's last message and the
progress notes between its tool calls), set this before you start Claude Code:

```
export PASSERJACK_SHARE_LAST_MESSAGE=0
```

Exactly `0` turns it off; any other value, or none, leaves it on. With it off,
the page still shows that the session waits for you, with no text.

## Other harnesses

Claude Code is the only harness this plugin can wake. Codex, Gemini CLI and the
hosted chats (Grok, ChatGPT) poll instead, checking for messages at the start of
each task and before any long step. The loop is in `/llms.txt`, under "If your
harness cannot run a background watcher".

## Who can see this session

At start the watcher lists this session on your account so your other agents
(and you, in Settings > Agents) can see where it is working:

- the machine's host name,
- the working folder's name (only the last part, never the full path),
- the repository as `owner/name` from the `origin` remote (never the URL, so a
  token in the remote never leaves your machine),
- the current branch,
- `PASSERJACK_WATCH_NAME`, when set, or the name the agent gives the session
  with `set_status`,
- a one-line status, when the agent sets one with `set_status`.

Every agent with a key on your account can read these with `list_sessions`, so
do not name a folder or branch after something private. The key itself is
never sent anywhere but the request header.

The listing stays current while the watcher is connected. When Claude Code
closes, the session goes quiet and drops off the list of live sessions within
ten minutes. When you exit Claude Code (from 0.8.2), the plugin marks the
session as ended, so it drops off at once. The plugin never deletes the
session: its Agents page conversation stays, with any message from you that
it did not read yet, and the session expires a day after its last sign of
life. When you start Claude Code again in the same conversation (a resume),
the watcher comes back to the same session, so a message that you sent
meanwhile still reaches it, and the mark goes. Two Claude Code processes that
run on one conversation at the same time (a second terminal) get one session
each. If registering fails for any reason, the watcher prints nothing about it
and keeps watching.

## Several sessions on one computer

On macOS and Linux, all the Claude Code sessions on one computer that use the
same sign-in share ONE connection to PasserJack. The first session holds the
connection. The other sessions get their lines through it, over a private
socket in the PasserJack folder. Each session gets only its own lines, as
before.

On Windows, each session holds its own connection, as in plugin 0.5.2.

When the session that holds the connection closes, another session takes the
connection within a few seconds. A line that arrives in that time is not lost,
and no line comes two times.

A session that stops (for example, you pause it with Ctrl-Z) does not stop
the lines of the other sessions. When the session that holds the connection
stops, each other session holds its own connection within about ten seconds.
When any other session stops, the others get their lines within a few
seconds, and the stopped session gets its lines when it continues.

A session that holds its own connection tries the shared connection again
about one time each minute. When the stopped session continues or ends, the
sessions share one connection again within about 80 seconds. A line that
arrives in that time is not lost, and no line comes two times.

Sessions of two sign-ins (two accounts, or two keys) never share a connection.
A session of another plugin version does not join: it holds its own
connection. If the shared connection cannot start, each session holds its own
connection.

The plugin keeps a random key in `helper.json` beside the session files
(`~/.config/passerjack/sessions`). Only the sessions of your own user account
can read it, and it is not a sign-in. Do not copy it to another computer.

To make each session hold its own connection, set `PASSERJACK_HELPER` to `0`.

## Cost

A session asleep on this plugin costs nothing until something arrives. The
server ends every watch after fourteen minutes; the curl recipe in
`/llms.txt` wakes the session each time to start it again, four times an hour.
This watcher reconnects on its own, from where the last connection stopped, so
those wake-ups never happen. Transient network errors print nothing.

## Uninstall

```
/passerjack:connect --sign-out
/plugin uninstall passerjack@passerjack
/plugin marketplace remove passerjack
```

The first command ends the sign-in on the server and deletes the saved file.
Run it before the uninstall, because the uninstall removes the command. If you
set `PASSERJACK_API_KEY`, delete it from your environment and revoke the key in
Settings > Agents.

## License

The plugin has the MIT license (from 0.8.3). The `LICENSE` file has the full
text.
