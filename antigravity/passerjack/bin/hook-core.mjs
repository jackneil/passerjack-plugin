/**
 * THE PLUGIN'S HOOKS, as decisions with their inputs handed in (design
 * `docs/plans/2026-11-25-agents-ui/design.html`, section 6). `hook.mjs` is the
 * entry point Claude Code runs; this module takes the hook's stdin, the
 * environment, a clock, a sleep, the transcript's size, the hooks' state, the
 * Claude Code process's children and the network as arguments, so the unit
 * tests drive it with stubs.
 *
 * ONE MECHANISM, "post after a minute unless the session moved": a hook
 * records where the session is, waits until a minute has passed, and posts
 * only when nothing moved.
 *   - Stop: `turn_ended` is posted AT ONCE (0.6.0), with the turn's last
 *     message (`last_assistant_message`, unless
 *     `PASSERJACK_SHARE_LAST_MESSAGE` is exactly `0`) and the number of
 *     background agents and shells that still run. Then, when
 *     `background_tasks` lists a live AGENT, the session waits on that work
 *     and not on the person, so no `idle` is posted. A live shell (a
 *     development server) does not stop it. Else the hooks' turn counter is
 *     read at once and the transcript's size after a short settle (the
 *     transcript takes its last lines about a second after Stop, measured on
 *     2026-11-25), and `idle` is posted with the same message, only when the
 *     counter AND the size did not move. The counter is the hooks' own
 *     (`updateHookState` in `session-link.mjs`): every prompt and every
 *     session start (a `/clear`, a resume, a compaction) bumps it, so a late
 *     `idle` never overwrites the `working` of a turn that started inside the
 *     minute (the bridge's `waiterMayPost`, ported).
 *   - A TURN THAT GOES ON AFTER ITS STOP (0.8.1, the review of #1059i): a Stop
 *     hook that blocks (`/goal`'s "not yet met", any blocking Stop hook)
 *     continues the turn with no UserPromptSubmit, and the server reads a
 *     `turn_ended` as finished. So Stop writes its start time in the hooks'
 *     state (`endedAt`), and the first PostToolBatch of the MAIN agent (no
 *     `agent_id`) whose hook started after it posts `machine_turn` once
 *     (`turnWentOn`). A batch of a subagent or a background agent says
 *     nothing about the main turn. A batch that took the mark before the
 *     Stop's own post landed leaves the mark null, and the Stop then posts
 *     `machine_turn` again, so the last word that the server gets is the true
 *     one. Until that first batch ends (the model's first call of the new
 *     part of the turn, and its first tool), the page says that the turn ended.
 *   - THE TWO OTHER ENDS OF A TURN (0.8.2, #1068i): StopFailure (`failure`,
 *     an API error such as a usage or rate limit) and Interrupt
 *     (`interrupt`, Esc) fire INSTEAD of a Stop, so until 0.8.2 such a turn
 *     posted no `turn_ended` and the session stayed under "Working". Both
 *     take the Stop's path: `turn_ended` at once, then `idle` after the quiet
 *     minute. The words: a StopFailure posts ONE CLOSED SENTENCE for its
 *     error type (`failureSentence`), never the API's own error string; an
 *     interrupt posts none. Neither input carries `background_tasks`, so the
 *     counts go as null (unknown), and the request entries of background
 *     agents stay. THE INTERRUPT'S MINUTE IS NOT ITS OWN (the review of
 *     #1068i): Claude Code ignores `async` on Interrupt, so a hook that
 *     waited showed "running Interrupt hook" on the next turn's spinner for
 *     the whole minute. It posts `turn_ended` and hands the minute to a
 *     detached waiter (`deps.handOffIdle`, `runIdleWaiter`), which posts the
 *     `idle` with the same gates.
 *   - SessionEnd (0.8.2, #1045i, `end`): at a reason at which Claude Code
 *     exits (`sessionEndsRow`), the hook starts the detached ender
 *     (`runEnder`), which MARKS the session's row ended once Claude Code and
 *     its watcher are gone and no live link names it. It deletes nothing.
 *     Never at `/clear` or `/resume`. With the monitor, the link is gone by
 *     then (Claude Code stops the monitor first), so the row is the one that
 *     a hook kept in the hooks' state (`noteRow`, `row`). From 0.8.3
 *     (#1087i), before the mark, the ender posts the turn end that the
 *     transcript shows and that no hook posted (`exitTurnEnd`): `claude -p`
 *     kills the async Stop hook at its teardown, before it starts.
 *   - Notification `permission_prompt`: a MARK in the hooks' state
 *     (`pending`), then the minute, then `waiting_permission` with the tool's
 *     NAME only (never its input), from the transcript's one pending tool
 *     call. It posts only when (1) the transcript did not grow, (2) the mark
 *     is still this hook's (a finished tool, a prompt, a Stop or a session
 *     start clears it), and (3) no child process of Claude Code started after
 *     the prompt (an approved Bash tool runs as one; Bash calls of 77 s and
 *     111 s that wrote nothing to the transcript were seen on 2026-11-25).
 *   - Notification `idle_prompt` (Claude Code waits on the person for about a
 *     minute): while a mark is set and not posted, that is positive evidence
 *     that the prompt is still up, and `waiting_permission` is posted at once.
 *   - PostToolUse, and PostToolUseFailure (plugin 0.4.0: an approved tool that
 *     FAILS fires it and no PostToolUse; its input carries `tool_use_id` too,
 *     read from Claude Code 2.1.332 on 2026-11-26): a tool finished, so a
 *     permission prompt that was up was answered. Both run the `tool`
 *     event. ONLY while a mark is set: the mark is cleared and `working` is
 *     posted, which resolves the permission row. A tool call whose
 *     `tool_use_id` is not the marked one (a parallel tool, a subagent's)
 *     clears nothing. A request hook's entry goes only with its own call
 *     (`withoutFinished`), and nothing is posted for it. While a question
 *     waits, no `working` is posted: the server closes each open ask of the
 *     session by that word.
 *   - UserPromptSubmit: bump the counter, clear the mark, and post `working`
 *     for every prompt the person TYPED. A turn that a monitor line starts
 *     arrives as a `<task-notification>` prompt. It says nothing about the
 *     person, so it posts `machine_turn` (0.6.0), which closes no ask. EVERY
 *     typed prompt, not only one after a posted wait: a question
 *     the agent asked and the person answered at the terminal inside the
 *     minute has no posted wait, and without this post the next turn's `idle`
 *     would push that answered question to the phone (C9). The server answers
 *     a `working` that changes nothing with no frame. Only a typed prompt
 *     also bumps `requestTurn` and ends the request hooks.
 *   - SessionStart: bump the counter and clear the mark; every source but a
 *     compaction (`compact`) also bumps `requestTurn` and ends the request
 *     hooks.
 *   - PermissionRequest (plugin 0.4.0, design
 *     `docs/plans/2026-11-26-remote-permission/design.html`, section 7): the
 *     ONE SYNCHRONOUS HOOK. It runs while the dialog is up, and the dialog
 *     stays answerable at the terminal the whole time. It approves the
 *     plugin's five reply tools of the user's own PasserJack server at once
 *     (D3). For any other prompt it posts a request row with the tool's
 *     input (the only place the input goes), waits for the owner's answer on
 *     the Agents page, and prints that answer as its decision. Any sign that
 *     the prompt was answered at the terminal ends it with no output. It
 *     asks for the push itself after a minute, so the Notification waiter
 *     and `idle_prompt` do nothing while a request hook's row is accepted.
 *   - A QUESTION (`AskUserQuestion`, plugin 0.6.0, design
 *     `docs/plans/2026-12-03-agents-like-being-there/index.html`, section 5.2)
 *     takes the same hook on a path of its own (`runQuestion`). Two more
 *     events help it, both in the background: PreToolUse (`pretool`) writes
 *     the call's id, which PermissionRequest does not carry, and
 *     PostToolBatch (`batch`) sees the calls that end with no PostToolUse.
 *     PostToolUse and PostToolBatch say how the question closed. The processes
 *     agree through the hooks' state, and one write under its lock decides
 *     which of them closes the row (`closeQuestion`). SIGTERM (Esc, or the end
 *     of the session) is the last sign. Each hook also posts what a process
 *     that is gone left there (`flushQuestions`). The rules of the question
 *     itself are in `ask-core.mjs`.
 *
 * THE PRESENCE KEEPER (0.7.0, #973i, `ensureKeeper`): `start`, `prompt` and
 * each end of a turn (`stop`, and from 0.8.2 `failure` and `interrupt`) look
 * for a live link first. With none (the monitor was stopped, failed
 * at launch, or never started), they start `watch.mjs --keep`, detached, at
 * most once in `KEEPER_RESPAWN_MS`, and wait a little for its link. The keeper
 * keeps the session on the Agents page; the hooks never register or renew a
 * sign-in themselves.
 *
 * THE PROGRESS NOTES (0.7.0, #974i, `runProgress`): `batch` and `stop` send the
 * text blocks that the turn wrote between its tool calls, read from the
 * transcript after the offset in the hooks' state (`progress`), as ONE
 * `progress` post for each sweep. Only main-thread assistant text with
 * `stop_reason` `tool_use`: the turn's last text has `end_turn` and goes as
 * `turn_ended`, and a subagent's text (`isSidechain`) stays out.
 * `PASSERJACK_SHARE_LAST_MESSAGE=0` sends none, and the transcript is not
 * opened.
 *
 * SILENT ON EVERY FAILURE: nothing is ever printed (not the message, not a
 * question, not a credential), and the hook exits 0 whatever happened. The
 * one exception is the request hook's decision, ONE JSON object on stdout,
 * printed only when the owner answered from PasserJack (or for a reply tool).
 * A failure leaves the dialog to the person, and no hook may slow the terminal:
 * each wait, each lock and each request has a limit.
 */

import {
  ASK_PROTOCOL,
  ASK_TOOL,
  askCallText,
  askClose,
  askInput,
  claudeAnswers,
  claudeWalked,
  codePoints,
  notUsedOutcome,
  OUTCOME_BY,
  ownerAnswer,
  reportedOutcome,
  stableJson,
  STRUCTURED_OUTCOMES,
  WEAK_OUTCOMES,
} from "./ask-core.mjs";

export { codePoints, stableJson };

/** How long after Stop the transcript's size is taken as the baseline. */
export const SETTLE_MS = 5000;
/** How long a wait must last, from the hook's start, before it is posted. */
export const WAIT_MS = 60_000;
/** The most characters of a turn's last message sent; the server keeps 8000 and marks the cut. */
export const MAX_SENT_CHARS = 9000;
/** The longest any one post may take. */
export const POST_TIMEOUT_MS = 10_000;
/** How much of the transcript's end is read to find a pending tool call. */
export const TRANSCRIPT_TAIL_BYTES = 512 * 1024;

/** The server's `TOOL_NAME_RE` (`src/lib/agent-conversation-rules.ts`), pinned by the hooks test. */
export const TOOL_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * A child of Claude Code counts as "the approved tool runs" only when it
 * started at least this long after the prompt: the other hooks of the same
 * notification start with this one.
 */
export const CHILD_GRACE_MS = 1000;
/** The background task states that are live work (the bridge's Grok adapter uses them too). */
export const LIVE_TASK_STATES = new Set(["running", "pending", "starting", "queued", "in_progress"]);

// ---------------------------------------------------------------------------
// THE REQUEST HOOK (PermissionRequest, 0.4.0). The numbers that the server
// also has are COPIES of `src/lib/agent-conversation-rules.ts`, pinned by
// `tests/unit/passerjack-plugin-request.test.ts`.

/**
 * The PermissionRequest hook's `timeout` in `hooks/hooks.json`, in seconds:
 * 12 hours. Proven on Claude Code 2.1.332 (2026-11-26): a timeout over 600 s
 * is honored, and a hook alive at 615 s printed allow at 700 s and the tool
 * ran. The owner may answer hours later; a waiting hook costs one process
 * and one request every 25 s.
 */
export const REQUEST_TIMEOUT_S = 43_200;
/** The hook stops waiting at least this long before that timeout, and closes its row as `gone`. */
export const REQUEST_STOP_EARLY_MS = 30_000;
/** A prompt answered at the terminal inside this settle never reaches the page and spends no budget. */
export const REQUEST_SETTLE_MS = 2000;
/**
 * The server's `MAX_PERMISSION_WAIT_SECONDS` (`src/lib/agents-page-http.ts`),
 * pinned by the request test: the long poll holds up to this many seconds,
 * and a longer `wait` is a 400.
 */
export const POLL_WAIT_S = 25;
/** The longest one poll may take: the server's hold and a margin. */
export const POLL_TIMEOUT_MS = 35_000;
/** The margin of a poll over its hold: a poll that holds `waitS` seconds may take `waitS` seconds and this much more. */
export const POLL_MARGIN_MS = POLL_TIMEOUT_MS - POLL_WAIT_S * 1000;
/** How often the terminal signs are read while a poll is open. */
export const SIGN_TICK_MS = 2000;
/** The least time between two polls, when the server answers "open" early. */
export const POLL_MIN_GAP_MS = 2000;
/**
 * A poll that asked the server to hold, and got "open" back sooner than this,
 * was not held: the server's cap of waiting polls for one account answers so
 * (`MAX_PERMISSION_WAITS_PER_USER`), and so does a check that threw. The next
 * poll then waits 2, 4, 8 and then 16 s (`QUICK_BACKOFF_STEPS`), and a held
 * poll starts the count again.
 */
export const QUICK_OPEN_MS = 500;
/** The most doublings of the wait after quick "open" answers: 2 ** 4 = 16 s. */
export const QUICK_BACKOFF_STEPS = 4;
/**
 * The server's `PERMISSION_SWEEP_AFTER_MS` (`src/lib/agent-conversation-rules.ts`,
 * pinned by the request test): the sweep closes a row as `gone` when its hook
 * did not poll for this long. A `closed` answer after a run of failed polls
 * that lasted at least this long can be the sweep, and only then does a hook
 * post its prompt again (`askOwner`).
 */
export const PERMISSION_SWEEP_AFTER_MS = 120_000;
/** The longest wait after a failed poll or post (a `retry-after` is honored up to this). */
export const RETRY_MAX_MS = 30_000;
/** The tries of the request post on a transient failure (no answer, a 401 race, a 429, a 5xx). */
export const REQUEST_POST_TRIES = 4;
/** The server's `MAX_TOOL_INPUT_CHARS`: a longer input is NEVER cut; the hook sends none and `inputTooLong`. */
export const MAX_TOOL_INPUT_CHARS = 4000;
/** The server's `MAX_SESSION_GRANT_CHARS`: a longer grant is not sent, and "Allow for this session" is not offered. */
export const MAX_SESSION_GRANT_CHARS = 2000;
/** The server's `MAX_DENY_NOTE_CHARS`: the most of the owner's Deny note that the model reads. */
export const MAX_DENY_NOTE_CHARS = 500;
/** The server's `PERMISSION_PUSH_AFTER_MS`: a prompt with no sign of an answer for this long asks for a push, once. */
export const PERMISSION_PUSH_AFTER_MS = 60_000;
/** How often the Notification waiter looks for a request hook that took over its prompt. */
export const DEFER_CHECK_MS = 5000;

/**
 * D3: THE REPLY TOOLS that the plugin approves by itself, so an owner
 * message never stalls on a prompt. The names of PasserJack's MCP tools
 * (`src/lib/mcp/tools.ts`, pinned by the request test). Every other
 * PasserJack tool asks.
 */
export const REPLY_TOOLS = Object.freeze(["check_messages", "ack_message", "message_user", "set_status", "list_sessions"]);
/** The MCP server name that the setup installs (`claude mcp add ... passerjack`). */
export const PASSERJACK_MCP_NAME = "passerjack";
/**
 * The `mcp_server.source` values that are the user's own configuration
 * (proven live: a `claude mcp add` server is `user`). A repository's
 * `.mcp.json` is `project` and never matches; any other value (the claude.ai
 * connector's is not proven) does not match either.
 *
 * THE MAKER HOOK DOES NOT USE THIS LIST (#1039i; the Fable review of lane t4,
 * finding 6, which asked for the difference to be a decision): it matches the
 * server by its name alone, from any source. Why: (1) the reporter's shape is
 * a model key from a repository's `.mcp.json` (source `project`), a shape the
 * mailbox rule names as legitimate (#780i), so this list would turn the hook
 * off for the very sessions that #1039i fixes; no live run has proven which
 * source each real install reports, so a list of sources could also miss one;
 * (2) what the hook adds grants nothing: it gives a server named `passerjack`
 * this session's id, a server-made uuid that acts only with an account
 * credential, inside an input that server already gets whole. A reply-tool
 * APPROVAL is different, because it presses Allow, so it keeps this list.
 * Pinned by "adds the id for the passerjack server from every source" in
 * `tests/unit/passerjack-plugin-hooks.test.ts`.
 */
export const TRUSTED_MCP_SOURCES = Object.freeze(["user", "local"]);
/**
 * The permission modes that show no dialog: a hook that waited there would
 * hold the turn, so it exits at once and the mode decides. A `-p` run has no
 * monitor, so no link, and the hook exits at "no link".
 */
export const NO_DIALOG_MODES = Object.freeze(["dontAsk", "bypassPermissions"]);
/** The sign that the watcher's link is gone or names another session: the row closes as `gone`, never `terminal`. */
const LINK_GONE = "link-gone";
/**
 * Tools whose Allow needs an `updatedInput` that PasserJack cannot give: the
 * dialog decides. `AskUserQuestion` was here until 0.6.0. Its answers are such
 * an input, and the question path makes it (`runQuestion`).
 */
export const NEEDS_INPUT_TOOLS = Object.freeze(["ExitPlanMode"]);

// ---------------------------------------------------------------------------
// A QUESTION (AskUserQuestion, 0.6.0). Each number is a time limit: no path of
// a question may block the terminal.

/** The most request entries, shell claims and question calls that a hooks' state keeps. */
export const MAX_REQUEST_MARKS = 32;
/**
 * How long the entry of a question stays after a close with a weak word: a
 * later proof (a PostToolUse) then replaces the word. A copy of the server's
 * `PERMISSION_RERESOLVE_MS`, pinned by the request test.
 */
export const POSTED_KEPT_MS = 120_000;
/** How long an outcome that could not be posted stays. The server's sweep closed such a row long before. */
export const UNPOSTED_KEPT_MS = 600_000;
/** The request hook's wait for the outcome when the transcript holds the call's result first. */
export const RESULT_GRACE_MS = 1000;
/** PostToolBatch comes 10 to 100 ms after PostToolUse (walked): how long its hook waits for that one's outcome. Under `RESULT_GRACE_MS`. */
export const BATCH_SETTLE_MS = 500;
/** How much longer it waits before it says `rejected`, a word that the server never replaces. */
export const REJECTED_WAIT_MS = 2000;
/** The steps of these waits. */
const OUTCOME_STEP_MS = 100;
/** The longest one close of a question may take. With no answer, the next hook posts it again (the flush). */
export const CLOSE_TIMEOUT_MS = 4000;
/** The wait before the one retry of a close that got an answer which a later try can fix (a 401 race, a 429, a 5xx). */
const CLOSE_RETRY_MS = 500;
/** An outcome younger than this can still be in the post of the process that wrote it: a tool's hook leaves it alone. */
export const FLUSH_AFTER_MS = 10_000;
/** The wait before the one retry of `turn_ended`. */
export const TURN_ENDED_RETRY_MS = 2000;
/**
 * What a hook that SIGTERM stops may spend: Claude Code kills it 1.4 s after
 * the signal (walked). The state first, then one POST.
 */
export const STOP_LOCK_MS = 200;
export const STOP_POST_MS = 1000;
/** The wait of that hook for an outcome, when the transcript already holds the call's result. */
const STOP_GRACE_MS = 300;
/**
 * Claude Code's shell tools: their input shows as the command as it is
 * (`shownInput`). Every harness names its own (`shellTools` on each adapter
 * of `bridge/harnesses.mjs`); a name that no list holds shows as JSON.
 */
export const CLAUDE_SHELL_TOOLS = Object.freeze(["Bash", "PowerShell"]);
/**
 * THE CLOSED PLAIN LIST: the fields of a shell tool's input, beside the
 * command, that change nothing the owner must see. A shell input with any
 * other field (a sandbox switch, a working folder) shows as JSON, so the
 * owner sees that field. One list for every harness.
 */
export const PLAIN_SHELL_FIELDS = Object.freeze(["command", "description", "timeout", "run_in_background"]);
/** The Claude Code tool whose approved call runs as `eval '<command>'` in a child shell (`shellEvalPattern`). */
const EVAL_SHELL_TOOL = "Bash";

/**
 * The fixed sentence of a Deny from PasserJack, which the model reads as the
 * tool's denial. ONE COPY for every harness: the agent bridge's Tier A and
 * Tier B answers (`bridge/bridge.mjs`, `bridge/harnesses.mjs`) import
 * `denyMessage` from here, so a Claude Code session and a Codex session read
 * the same words.
 */
export const DENY_SENTENCE = "The owner denied this tool call from PasserJack.";

/**
 * Is a background task the PasserJack watcher itself? Its command runs
 * `bin/watch.mjs` of this plugin, or its description is the monitor's own.
 */
export function isOwnWatcher(task, pluginRoot) {
  const command = typeof task?.command === "string" ? task.command : "";
  const description = typeof task?.description === "string" ? task.description : "";
  if (description.startsWith("PasserJack inbox")) return true;
  if (!command.includes("watch.mjs")) return false;
  return Boolean(pluginRoot && command.includes(pluginRoot)) || /passerjack/i.test(command);
}

/**
 * The live background tasks of a Stop, this plugin's watcher left out: agents
 * and shells (0.6.0). A `shell` and a `monitor` are commands that run beside the
 * session, and both count as shells: a plugin's monitor runs for as long as the
 * session does. Each other type, and none, is an agent, so a kind that this code
 * does not know still holds the session in "Working" (walked on 2.1.335:
 * `subagent`, `shell` and `monitor`).
 */
export function backgroundWork(tasks, pluginRoot) {
  const live = (Array.isArray(tasks) ? tasks : []).filter((task) => {
    const status = typeof task?.status === "string" ? task.status.toLowerCase() : "";
    return LIVE_TASK_STATES.has(status) && !isOwnWatcher(task, pluginRoot);
  });
  const shells = live.filter((task) => task.type === "shell" || task.type === "monitor").length;
  return { agents: live.length - shells, shells };
}

/**
 * Does the session wait on live background work, and not on the person? Only
 * an agent holds it: it reports, and the session goes on. A dev server or a
 * log tail in a shell runs for days, and until 0.6.0 such a session read
 * "Working" with no end.
 */
export function waitsOnWork(tasks, pluginRoot) {
  return backgroundWork(tasks, pluginRoot).agents > 0;
}

/**
 * How the prompt of a turn that no person typed begins: a monitor line or a
 * finished task, the report of a background agent (auto mode hands it back as
 * `<agent-message`, walked on 2.1.332 to 2.1.336), a message of another
 * session or a teammate, a channel event. Claude Code's transcript has one more
 * line in front of such a message, and the hook's payload does not.
 */
const MACHINE_PROMPT_RE =
  /^\s*(?:Another Claude session sent a message:\s*)?<(?:task-notification|agent-message|cross-session-message|teammate-message|channel)[\s>]/;

/** A prompt the person typed, as opposed to a turn that a monitor line, a task or another agent started. */
export function typedPrompt(prompt) {
  return typeof prompt !== "string" || !MACHINE_PROMPT_RE.test(prompt);
}

/** At most `MAX_SENT_CHARS` characters, whole code points. */
export function clipText(text) {
  const points = Array.from(text);
  return points.length <= MAX_SENT_CHARS ? text : points.slice(0, MAX_SENT_CHARS).join("");
}

/** The tool named in a notification's message, when Claude Code names one. */
export function toolFromMessage(message) {
  if (typeof message !== "string") return null;
  const match = new RegExp(`permission to use (${TOOL_RE.source.slice(1, -1)})`).exec(message);
  return match ? match[1] : null;
}

/**
 * The tool call still waiting for its result in a transcript's JSONL tail:
 * the newest assistant entry's tool calls minus every one a later entry
 * answered. Exactly one left is `{ name, id }` (either may be null when it
 * is not a shape the server or the state takes); none or several is null.
 */
export function pendingToolCall(jsonl) {
  const calls = new Map();
  for (const line of String(jsonl).split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === "tool_use" && typeof block.id === "string") {
        if (entry.type === "assistant") calls.set(block.id, block.name);
      } else if (block?.type === "tool_result" && typeof block.tool_use_id === "string") {
        calls.delete(block.tool_use_id);
      }
    }
  }
  if (calls.size !== 1) return null;
  const [[id, name]] = [...calls.entries()];
  return {
    name: typeof name === "string" && TOOL_RE.test(name) ? name : null,
    id: /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null,
  };
}

/** The name of the one pending tool call, or null. */
export function pendingToolName(jsonl) {
  return pendingToolCall(jsonl)?.name ?? null;
}

/**
 * The `tool_use_id` of the call a PermissionRequest is for, from the
 * transcript's tail (the hook's input has no `tool_use_id`): the one pending
 * call with this name AND this input (keys in any order). None or several is
 * null. NEVER the one pending call of the name alone (/dcr wave 1 finding 8):
 * while this call's line has not landed, that is ANOTHER call, and its finish
 * would read as this one's. An entry with no id is cleared by its call's name
 * and input instead (`withoutFinished`).
 *
 * @param {string} jsonl
 * @param {string} toolName
 * @param {unknown} toolInput
 */
export function pendingCallFor(jsonl, toolName, toolInput) {
  const calls = new Map();
  for (const line of String(jsonl).split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === "tool_use" && typeof block.id === "string") {
        if (entry.type === "assistant") calls.set(block.id, block);
      } else if (block?.type === "tool_result" && typeof block.tool_use_id === "string") {
        calls.delete(block.tool_use_id);
      }
    }
  }
  const named = [...calls.entries()].filter(([, block]) => block.name === toolName);
  const wanted = stableJson(toolInput ?? null);
  const same = named.filter(([, block]) => stableJson(block.input ?? null) === wanted);
  const pick = same.length === 1 ? same[0] : null;
  return pick && /^[A-Za-z0-9_-]{1,128}$/.test(pick[0]) ? pick[0] : null;
}

/**
 * The text a call digest is made of: the tool's name and its input, keys in
 * order. `digest` (sha256 in `hook.mjs`) turns it into the `call` of a request
 * entry; the hooks' state never holds the input itself.
 */
export function callText(toolName, toolInput) {
  return stableJson([typeof toolName === "string" ? toolName : null, toolInput ?? null]);
}

/**
 * The digest of a call, or null when the hook has no digest (an earlier
 * build's deps). A question has a text of its own (`askCallText`): the input
 * of its PostToolUse also holds the answers.
 */
function callDigestOf(deps, toolName, toolInput) {
  if (typeof deps.digest !== "function") return null;
  try {
    return deps.digest(toolName === ASK_TOOL ? askCallText(toolInput) : callText(toolName, toolInput));
  } catch {
    return null;
  }
}

/**
 * THE REQUEST ENTRIES LEFT WHEN ONE TOOL CALL FINISHED (a PostToolUse or a
 * PostToolUseFailure with `tool_use_id` `id` and the call digest `call`;
 * /dcr wave 1 findings 8 and 43). An entry with an id goes only with that id.
 * An entry with NO id (the transcript did not hold the call in time, two
 * calls were the same, or a subagent's call went to another transcript) goes
 * only with a finished call of the same name AND input (`call`), and ONE such
 * entry for each finished call, the oldest: until 2026-11-26 any finished
 * tool of the session (a parallel subagent's Read) took it, and the page said
 * "answered at the terminal" while the dialog was still up. A finished call
 * whose id cleared its own entry clears no other. An entry with neither an id
 * nor a digest (a hooks' state that an earlier build wrote) goes with any
 * finished tool, the old rule. A QUESTION's entry never goes here: it stays
 * until the close of its row got an answer (`questionReported`).
 *
 * @param {{ toolUseId: string | null, call?: string | null, ask?: boolean }[]} requests
 * @param {string | null} id
 * @param {string | null} call
 */
export function withoutFinished(requests, id, call) {
  let spent = Boolean(id && requests.some((r) => r.toolUseId === id));
  return requests.filter((r) => {
    if (r.ask) return true;
    if (id && r.toolUseId === id) return false;
    if (r.toolUseId && id) return true;
    if (!r.toolUseId && !r.call) return false;
    if (spent || !call || r.call !== call) return true;
    spent = true;
    return false;
  });
}

/** Does the transcript's tail hold the result of tool call `id`? */
export function hasToolResult(jsonl, id) {
  if (!id) return false;
  for (const line of String(jsonl).split("\n")) {
    if (!line.includes(id)) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    if (Array.isArray(content) && content.some((b) => b?.type === "tool_result" && b.tool_use_id === id)) return true;
  }
  return false;
}

/**
 * D3: is this a reply tool of the user's own PasserJack server, for this
 * session? `tool_name` is `mcp__passerjack__<tool>` with `<tool>` one of
 * `REPLY_TOOLS`; `mcp_server` is `{ name: "passerjack", source: "user" |
 * "local" }`; and a `sessionId` in the input is the link's session. The match
 * is by the server's name and source, so a server added under another name
 * just asks.
 *
 * @param {Record<string, unknown>} input
 * @param {{ sessionId: string } | null} link
 */
export function replyToolApproved(input, link) {
  const name = input.tool_name;
  const prefix = `mcp__${PASSERJACK_MCP_NAME}__`;
  if (typeof name !== "string" || !name.startsWith(prefix) || !REPLY_TOOLS.includes(name.slice(prefix.length))) return false;
  const server = /** @type {any} */ (input.mcp_server);
  if (!server || typeof server !== "object" || server.name !== PASSERJACK_MCP_NAME || !TRUSTED_MCP_SOURCES.includes(server.source)) return false;
  const args = /** @type {any} */ (input.tool_input ?? {});
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  if (Object.hasOwn(args, "sessionId")) {
    if (typeof args.sessionId !== "string" || !link) return false;
    if (args.sessionId.trim().toLowerCase() !== link.sessionId.toLowerCase()) return false;
  }
  return true;
}

/**
 * The bare command of a shell tool's input, or null: only for a tool on the
 * harness's own `shellTools` list, only for a string `command`, and only when
 * every other field is on the closed plain list (`PLAIN_SHELL_FIELDS`).
 *
 * @param {unknown} toolName
 * @param {unknown} toolInput
 * @param {readonly string[]} [shellTools]
 */
export function shellCommandOf(toolName, toolInput, shellTools = CLAUDE_SHELL_TOOLS) {
  if (typeof toolName !== "string" || !shellTools.includes(toolName) || !isRecord(toolInput)) return null;
  const input = /** @type {Record<string, unknown>} */ (toolInput);
  if (typeof input.command !== "string") return null;
  return Object.keys(input).every((k) => PLAIN_SHELL_FIELDS.includes(k)) ? input.command : null;
}

/**
 * WHAT THE OWNER SEES OF A TOOL'S INPUT, THE ONE RULE FOR EVERY HARNESS (/dcr
 * wave 1 findings 62 and 66): the Claude Code hook, every adapter of the
 * agent bridge (`bridge/harnesses.mjs`, each with its own `shellTools`) and
 * the opencode shim's prompt all show an input by this function. The bare
 * command only for the harness's own shell tool whose other fields are all
 * on the closed plain list (`shellCommandOf`); EVERY other shape as compact
 * JSON, so the owner sees every field (a sandbox switch, the target of an MCP
 * tool's `command`). Until 2026-11-26 the bridge showed only `command` for ANY
 * tool, so an Allow could run a field the owner never saw. Over
 * `MAX_TOOL_INPUT_CHARS` code points it is NEVER cut:
 * `{ toolInput: null, inputTooLong: true }`, and the owner can only Deny.
 * Null when there is nothing to show (no input, an empty or blank command):
 * the caller then takes no part, because an Allow of an input that the owner
 * did not see is never offered.
 *
 * @param {unknown} toolName
 * @param {unknown} toolInput
 * @param {readonly string[]} [shellTools]
 * @returns {{ toolInput: string | null, inputTooLong: boolean } | null}
 */
export function shownInput(toolName, toolInput, shellTools = CLAUDE_SHELL_TOOLS) {
  if (toolInput === undefined || toolInput === null) return null;
  let text = shellCommandOf(toolName, toolInput, shellTools);
  if (text === null) {
    try {
      text = JSON.stringify(toolInput);
    } catch {
      return null;
    }
  }
  if (typeof text !== "string" || text.trim() === "") return null;
  return codePoints(text) > MAX_TOOL_INPUT_CHARS ? { toolInput: null, inputTooLong: true } : { toolInput: text, inputTooLong: false };
}

/** A regular expression that matches `text` as it is. */
function literal(text) {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

/**
 * THE ONE CALL-SPECIFIC SIGN OF A TERMINAL YES FOR A SHELL CALL (/dcr wave 1
 * finding 64). FACT, captured on Claude Code 2.1.332 at 13:35 on 2026-11-26
 * (`/tmp/agents-ui/research/terminal-yes-capture.log`): after a terminal Yes
 * on a long Bash call, the PermissionRequest hook stays alive, and NO
 * transcript line and NO hook event come until the tool ends. The one sign is
 * a child of the Claude Code process, the shell, whose command line holds
 * `eval '<the command>'`, the command single-quoted with each `'` written as
 * `'"'"'`. This is the pattern of that text, as `ps -ww` prints it under
 * `LC_ALL=C` (`childCommandsOf` in `programs.mjs`): a line feed as `\012` (or
 * `?`, procps), a tab as `\011` (or `?`). It is ANCHORED: a space or the start
 * before `eval`, and a space or the end after the closing quote, so a command
 * that is a prefix of another never matches. Null (no sign at all) for a
 * command with any other character that `ps` does not print as it is (a
 * control character, any character over 126). A Claude Code that quotes in
 * another way only turns the sign OFF, never on: the request hook then waits
 * as it did before.
 *
 * @param {string} command
 * @returns {RegExp | null}
 */
export function shellEvalPattern(command) {
  if (typeof command !== "string" || command.trim() === "") return null;
  let source = "";
  for (const ch of `eval '${command.replaceAll("'", `'"'"'`)}'`) {
    const code = /** @type {number} */ (ch.codePointAt(0));
    if (code >= 0x20 && code <= 0x7e) source += literal(ch);
    else if (ch === "\n") source += "(?:\\\\012|\\n|\\?)";
    else if (ch === "\t") source += "(?:\\\\011|\\t|\\?)";
    else return null;
  }
  return new RegExp(`(?:^|\\s)${source}(?=\\s|$)`);
}

/**
 * Did this child start AT OR AFTER `at`? `elapsedMs` is `ps`'s age in whole
 * seconds, taken at `now`, so the child started after `now - elapsedMs - 1000`.
 * No grace, unlike `startedAfter`: the other hooks of the same prompt are
 * never an `eval '<this command>'` shell, and a person who answers within a
 * second or two must still close the row.
 */
export function startedSince(child, at, now) {
  return Number.isFinite(child?.elapsedMs) && child.elapsedMs + 1000 <= now - at;
}

/**
 * Does the shell of THIS call run? A child of Claude Code that started at or
 * after the prompt (`startedSince`: an identical command that ran before the
 * prompt does not count) and whose command line matches `pattern`
 * (`shellEvalPattern`). A child that merely started after the prompt is NOT a
 * sign: a parallel subagent's or a background task's shell is such a child.
 *
 * @param {{ elapsedMs: number, command: string | null }[] | null} children
 * @param {RegExp | null} pattern
 * @param {number} at
 * @param {number} now
 */
export function shellCallRuns(children, pattern, at, now) {
  if (!pattern || !Array.isArray(children)) return false;
  return children.some((c) => isCallShell(c, pattern, at, now));
}

/** One child that `shellCallRuns` counts: its command line matches, and it started at or after `at`. */
function isCallShell(c, pattern, at, now) {
  return typeof c?.command === "string" && startedSince(c, at, now) && pattern.test(c.command);
}

/**
 * The pids of the children that `shellCallRuns` counts, in the table's order.
 *
 * @param {{ pid?: number, elapsedMs: number, command: string | null }[] | null} children
 * @param {RegExp | null} pattern
 * @param {number} at
 * @param {number} now
 * @returns {number[]}
 */
export function shellsOfCall(children, pattern, at, now) {
  if (!pattern || !Array.isArray(children)) return [];
  return children.filter((c) => Number.isSafeInteger(c?.pid) && isCallShell(c, pattern, at, now)).map((c) => /** @type {number} */ (c.pid));
}

/**
 * ONE SHELL CLOSES ONE ROW (/dcr wave 2): two prompts of one Claude Code
 * process can wait for the SAME command (parallel subagents), and one shell
 * that runs it matches both. Request `n` may count a shell only when no other
 * request of the process claimed it: the claim is written into the hooks'
 * state under its lock (`claims`, one `{ pid, n }` for each claimed shell)
 * and lives while the shell runs, so a claim outlives the hook that made it.
 * Claims of shells that exited are dropped first. Changes `state` in place
 * and answers whether `n` holds a shell of `runs` now. Which of two identical
 * prompts a shell belongs to cannot be read from outside; both rows show the
 * same command, so the count is what matters.
 *
 * @param {{ claims?: { pid: number, n: number }[] }} state
 * @param {number} n
 * @param {number[]} runs
 * @param {((pid: number) => boolean) | undefined} alive
 */
export function claimShell(state, n, runs, alive) {
  const claims = Array.isArray(state.claims) ? state.claims : (state.claims = []);
  const live = claims.filter((c) => !alive || alive(c.pid));
  claims.splice(0, claims.length, ...live);
  if (claims.some((c) => c.n === n && runs.includes(c.pid))) return true;
  const taken = new Set(claims.map((c) => c.pid));
  const free = runs.find((pid) => !taken.has(pid));
  if (free === undefined) return false;
  if (claims.length >= MAX_REQUEST_MARKS) claims.shift();
  claims.push({ pid: free, n });
  return true;
}

/*
 * THE SHAPE RULE OF A SESSION GRANT ENTRY, a copy of `sessionGrantEntries` in
 * the client-safe leaf `src/lib/agent-conversation-rules.ts` (the plugin ships
 * without `src`). The leaf is the rule that the server keeps a grant by, that the
 * decision door refuses "Allow for this session" by and that the page lists
 * the rules by. `tests/unit/passerjack-plugin-request.test.ts` runs the
 * captured shapes and more than twenty bad entries through this copy and the
 * leaf and expects the same verdict for each.
 */
/**
 * The keys an `addRules` entry may carry: the leaf's, and the `destination`
 * that the hook takes off. EXPORTED, with the two below, so the request test
 * compares the sets themselves with the leaf's (/dcr wave 1 finding 19): a key
 * added on one side only fails that test, not only a verdict on an example.
 */
export const ADD_RULES_KEYS = new Set(["type", "behavior", "rules", "destination"]);
/** The keys one rule may carry. */
export const GRANT_RULE_KEYS = new Set(["toolName", "ruleContent"]);
/** The keys an `addDirectories` entry may carry, the `destination` again included. */
export const ADD_DIRECTORIES_KEYS = new Set(["type", "directories", "destination"]);
/** The key that the hook takes off every entry, and puts back as `session` in its own copy. */
const GRANT_DESTINATION_KEY = "destination";

/** An object that is not a list. */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every key of `value` is one of `allowed`. */
function onlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.has(key));
}

/** A string with at least one character. */
function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

/** One rule of an `addRules` entry: a tool name, and no content or a non-empty one, and no other key. */
function grantRuleOk(rule) {
  return (
    isRecord(rule) &&
    onlyKeys(rule, GRANT_RULE_KEYS) &&
    nonEmptyString(rule.toolName) &&
    (rule.ruleContent === undefined || nonEmptyString(rule.ruleContent))
  );
}

/** A copy of `value` with every key of `allowed` that it carries, the destination left out. */
function keptKeys(value, allowed) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of Object.keys(value)) {
    if (key !== GRANT_DESTINATION_KEY && allowed.has(key)) out[key] = value[key];
  }
  return out;
}

/**
 * The entries of a session grant that pass the leaf's rule, each with its
 * `destination` taken off (`sessionGrantOf` below). Every key that the rule
 * allows is copied, never only the ones this code knows of today: a key added
 * to one side only then reaches the leaf, which refuses the grant, and is
 * never silently dropped (a dropped key that narrows a rule would grant more).
 *
 * @param {unknown} suggestions
 * @returns {Record<string, unknown>[]}
 */
function grantEntries(suggestions) {
  const entries = [];
  for (const s of Array.isArray(suggestions) ? suggestions : []) {
    if (!isRecord(s)) continue;
    if (s.type === "addRules") {
      if (!onlyKeys(s, ADD_RULES_KEYS) || s.behavior !== "allow" || !Array.isArray(s.rules)) continue;
      if (!s.rules.length || !s.rules.every(grantRuleOk)) continue;
      entries.push({ ...keptKeys(s, ADD_RULES_KEYS), rules: s.rules.map((r) => keptKeys(r, GRANT_RULE_KEYS)) });
    } else if (s.type === "addDirectories") {
      if (!onlyKeys(s, ADD_DIRECTORIES_KEYS) || !Array.isArray(s.directories)) continue;
      if (!s.directories.length || !s.directories.every(nonEmptyString)) continue;
      entries.push({ ...keptKeys(s, ADD_DIRECTORIES_KEYS), directories: [...s.directories] });
    }
  }
  return entries;
}

/**
 * D6: the session grant, from `permission_suggestions`. ONE list, filtered
 * once: every `addRules` entry with `behavior: "allow"` and every
 * `addDirectories` entry, each with its `destination` taken off. `json` is
 * what the page shows; `apply` is the hook's OWN copy, the same entries with
 * every destination forced to `session`, printed as `updatedPermissions`
 * only when the owner chose "Allow for this session". The hook never applies
 * what the server sends back. Null when there is no such entry or the JSON is
 * over `MAX_SESSION_GRANT_CHARS` (then neither copy exists, and the request
 * hook traces `grant-too-long`).
 *
 * IT FAILS CLOSED, ENTRY BY ENTRY, BY THE LEAF'S RULE (above). An entry that
 * the leaf would refuse is DROPPED here, whole, and never made into a
 * smaller or a larger one: a rule with no tool name, a `ruleContent` that is
 * not a non-empty string (an empty one is NEVER read as "any input", which
 * is what a rule with no content means), an empty list of rules or folders,
 * an empty folder, and a key that the rule does not know (a later Claude Code
 * could add a key that narrows a rule, and a copy without it would grant
 * more than was asked). The leaf refuses the WHOLE grant for one bad entry,
 * so a bad entry that got through would take "Allow for this session" away
 * from the good ones too.
 *
 * @param {unknown} suggestions
 */
export function sessionGrantOf(suggestions) {
  const entries = grantEntries(suggestions);
  if (!entries.length) return null;
  const json = JSON.stringify(entries);
  if (codePoints(json) > MAX_SESSION_GRANT_CHARS) return null;
  return { json, apply: entries.map((e) => ({ ...e, [GRANT_DESTINATION_KEY]: "session" })) };
}

/** Is there a grant that `sessionGrantOf` dropped only for its length? (The request hook's `grant-too-long` trace.) */
export function grantTooLong(suggestions) {
  const entries = grantEntries(suggestions);
  return entries.length > 0 && codePoints(JSON.stringify(entries)) > MAX_SESSION_GRANT_CHARS;
}

/**
 * The decision a request hook prints for Allow, with the session grant's entries for "Allow for this session".
 *
 * @param {Record<string, unknown>[] | null} [updatedPermissions]
 */
export function allowOutput(updatedPermissions = null) {
  const decision = { behavior: "allow" };
  if (Array.isArray(updatedPermissions) && updatedPermissions.length) decision.updatedPermissions = updatedPermissions;
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}

/**
 * The words the agent reads for a Deny from PasserJack: `DENY_SENTENCE`, and
 * the owner's own note after it, framed as the owner's words, when there is
 * one (no control character, no bidi override, at most
 * `MAX_DENY_NOTE_CHARS`). Never `interrupt`. The one copy: the Claude Code
 * hook, the agent bridge's waiting-first hooks and the opencode shim's reply
 * all print these words.
 */
export function denyMessage(note) {
  if (typeof note !== "string") return DENY_SENTENCE;
  const flat = note.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  const cut = Array.from(flat).slice(0, MAX_DENY_NOTE_CHARS).join("").trim();
  return cut ? `${DENY_SENTENCE} The owner wrote: ${cut}` : DENY_SENTENCE;
}

/** The decision a request hook prints for Deny. */
export function denyOutput(note) {
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: denyMessage(note) } } };
}

/**
 * THE SESSION THAT MADE A CARD'S FORM (0.8.0, #1039i): the PasserJack tools
 * whose `sessionId` makes the card record this session as the maker of its
 * form, so a press and the answers come back to THIS session and never to
 * another session on the same key (`src/lib/form-route.ts`). `put_part`
 * and `attach_file` count only for a page (`isPagePart` on the server);
 * `create_upload_link` (0.8.2, #1044i) only for a link whose bytes can be a
 * form: target `page`, or an HTML file or part (in a batch, any HTML part),
 * never `vault` (`upload-link-mint.ts`).
 */
export const MAKER_TOOLS = Object.freeze(["create_item", "publish_page", "put_part", "attach_file", "create_upload_link"]);
/**
 * In auto mode a changed input can be refused by the mode's own review
 * (Claude Code's hooks reference, "PreToolUse updatedInput in auto mode"), and
 * the input that then runs is the one that the model wrote. So in auto mode
 * the hook refuses the call once, with the session id in the reason, and the
 * model sends it again with the id; for this long after such a refusal it
 * lets a call without the id through unchanged, so a model that does not
 * take the hint is never held in a loop.
 */
export const MAKER_ASK_QUIET_MS = 5 * 60 * 1000;

/** Bytes that can hold a form: kind html, or an HTML file (its type, else its name). The server's `isPagePart`. */
function isPagePartInput(kind, name, contentType) {
  if (kind === "html") return true;
  if (kind !== "file") return false;
  const type = typeof contentType === "string" ? contentType.split(";")[0].trim().toLowerCase() : "";
  return type === "text/html" || (typeof name === "string" && /\.html?$/i.test(name));
}

/**
 * Whether this call's bytes can be a form, so its `sessionId` can name the
 * maker: always for `create_item` and `publish_page`; for `put_part` a page
 * part; for `attach_file` an HTML file; for `create_upload_link` a page link,
 * or a file or part link of an HTML document (a batch: any of its parts),
 * never a vault link. The same rules as the server's doors, so the hook adds
 * the id only where the server reads it.
 */
function makerCallCanHoldForm(tool, args) {
  if (tool === "put_part") return isPagePartInput(args.kind, args.name, args.contentType);
  if (tool === "attach_file") return isPagePartInput("file", args.filename, args.contentType);
  if (tool === "create_upload_link") {
    if (args.target === "page") return true;
    if (args.target === "vault") return false;
    if (Array.isArray(args.parts)) {
      return args.parts.some((part) => part !== null && typeof part === "object" && isPagePartInput("file", part.partName, part.contentType));
    }
    return isPagePartInput("file", args.target === "part" ? args.partName : args.filename, args.contentType);
  }
  return true;
}

/**
 * What the `maker` hook (PreToolUse) prints for one call, or null for nothing
 * (the call runs as the model wrote it). Pure: no clock, no file.
 *   - Only a call of the user's own PasserJack server (`mcp__passerjack__<tool>`
 *     with `mcp_server.name` passerjack; any source: the id grants nothing,
 *     and that server already gets the call's whole input) to one of
 *     `MAKER_TOOLS`, with an object input that names no `sessionId` (the
 *     model's own id always wins), and only for bytes that can be a form (`makerCallCanHoldForm`).
 *   - Only with this session's link (`readLink`: the watcher's live session).
 *   - Outside auto mode: the same input with `sessionId` added
 *     (`updatedInput`, which replaces the whole input). No decision, so the
 *     call takes the normal permission path.
 *   - In auto mode: a `deny` whose reason gives the model the id to send
 *     again, unless the hook already asked within `MAKER_ASK_QUIET_MS`
 *     (`askedAt`), and then nothing. `ask: true` on the answer tells the
 *     caller to stamp `makerAskedAt`.
 *
 * @param {Record<string, unknown>} input
 * @param {{ sessionId: string } | null} link
 * @param {{ askedAt: number | null, now: number }} clock
 * @returns {{ output: Record<string, unknown>, ask: boolean } | null}
 */
export function makerSessionDecision(input, link, { askedAt, now }) {
  if (!link || typeof link.sessionId !== "string") return null;
  const name = input.tool_name;
  const prefix = `mcp__${PASSERJACK_MCP_NAME}__`;
  if (typeof name !== "string" || !name.startsWith(prefix)) return null;
  const tool = name.slice(prefix.length);
  if (!MAKER_TOOLS.includes(tool)) return null;
  const server = /** @type {any} */ (input.mcp_server);
  // By name only, from any source: the reason is beside `TRUSTED_MCP_SOURCES`.
  if (!server || typeof server !== "object" || server.name !== PASSERJACK_MCP_NAME) return null;
  const args = /** @type {any} */ (input.tool_input);
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  if (Object.hasOwn(args, "sessionId")) return null;
  if (!makerCallCanHoldForm(tool, args)) return null;
  const sessionId = link.sessionId.toLowerCase();
  if (input.permission_mode === "auto") {
    if (askedAt !== null && now - askedAt < MAKER_ASK_QUIET_MS) return null;
    return {
      ask: true,
      output: {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            `PasserJack: send this ${tool} call again with sessionId "${sessionId}", the id of this session. ` +
            "The card then records this session as the one that made its form, so a press and the answers come back here.",
        },
      },
    };
  }
  return { ask: false, output: { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...args, sessionId } } } };
}

/** The decision a request hook prints for the owner's answer to a question (`ownerAnswer` made `updatedInput`). */
export function answerOutput(updatedInput) {
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", updatedInput } } };
}

/** The wait after the `attempt`-th failure (1 s doubling), or the server's `retry-after`, at most `RETRY_MAX_MS`. */
export function retryDelay(attempt, retryAfterMs = null) {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) return Math.min(retryAfterMs, RETRY_MAX_MS);
  return Math.min(1000 * 2 ** Math.max(0, attempt - 1), RETRY_MAX_MS);
}

/** A status that a later try can fix: no answer (0), a 401 while the watcher rotates the token, a 408, a 425, a 429, a 5xx. */
function transientStatus(status) {
  return status === 0 || status === 401 || status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * Is a live request hook in charge of this session's prompt push? A request
 * entry whose row the server ACCEPTED and whose hook still runs. While one
 * is, the Notification waiter and `idle_prompt` post nothing: the request
 * hook asks for the push itself after its minute.
 */
export function requestInCharge(state, alive) {
  return (state?.requests ?? []).some((r) => r.accepted && (alive ? alive(r.pid) : true));
}

/**
 * Did this child of Claude Code start at least `CHILD_GRACE_MS` after `at`?
 * `elapsedMs` is `ps`'s age in whole seconds, taken at `now`, so the child
 * started in `(now - elapsedMs - 1000, now - elapsedMs]`.
 */
export function startedAfter(child, at, now) {
  return Number.isFinite(child?.elapsedMs) && child.elapsedMs + 1000 <= now - at - CHILD_GRACE_MS;
}

/**
 * Wait until a minute has passed since `startedAt` and say whether the
 * transcript is the size it was at `baseline` (the session did not move).
 */
async function stillAfterMinute(deps, transcript, baseline, startedAt) {
  const left = startedAt + WAIT_MS - deps.now();
  if (left > 0) await deps.sleep(left);
  return stillSize(deps, transcript, baseline);
}

/** Is the transcript still the size it was at `baseline`? */
function stillSize(deps, transcript, baseline) {
  const size = deps.size(transcript);
  return size !== null && size === baseline;
}

/**
 * Sleep until a minute has passed since `startedAt`, in steps of
 * `DEFER_CHECK_MS`. True as soon as a request hook is in charge of the prompt
 * (`requestInCharge`), false at the minute.
 */
async function deferUntilMinute(deps, startedAt) {
  for (;;) {
    const left = startedAt + WAIT_MS - deps.now();
    if (left <= 0) return false;
    await deps.sleep(Math.min(left, DEFER_CHECK_MS));
    if (requestInCharge(deps.state(), deps.alive)) return true;
  }
}

/**
 * THE QUIET MINUTE AFTER A TURN'S END: settle, take the transcript's size,
 * wait until a minute has passed since `startedAt`, and post `idle` with the
 * turn's `words` only when the session did not move. A transcript that grew,
 * a prompt or a session start inside the minute (`turn` moved), or unknown
 * counts with a live request hook (`busy` null: `idle` resolves every open
 * permission row of the session) post nothing. So does a Claude Code that is
 * gone (`claudeAlive`): a session that exited does not wait for anybody. The
 * Stop, the StopFailure and the interrupt's detached waiter (`runIdleWaiter`)
 * share it. `link` is the link that the turn's end posted to; with none, the
 * link is read when the minute is over (the waiter). Resolves to `idle` or
 * null.
 */
async function idleAfterQuietMinute(deps, { link = null, transcript, startedAt, turn, busy, words }) {
  await deps.sleep(SETTLE_MS);
  const baseline = deps.size(transcript);
  if (baseline === null) return null;
  if (!(await stillAfterMinute(deps, transcript, baseline, startedAt))) return null;
  // A prompt or a session start inside the minute: that turn's `working` stands.
  if (turn !== null && deps.state()?.turn !== turn) return null;
  // Unknown counts and a live request hook: a background agent's prompt is up, and `idle` would close its row.
  if (busy === null && requestInCharge(deps.state(), deps.alive)) return null;
  if (deps.claudeAlive && !deps.claudeAlive()) return null;
  const target = link ?? deps.link();
  if (!target) return null;
  // The text again, for a server that does not know `turn_ended`. One that does writes no second entry for it.
  return (await deps.post(target, { state: "idle", ...words })) ? "idle" : null;
}

/**
 * The longest transcript path of a waiter's job: `PATH_MAX` on Linux (macOS
 * opens 1024 at most), so a longer path names no file that the waiter could
 * read, and the wait would post nothing anyway.
 */
const MAX_WAITER_PATH_CHARS = 4096;

/**
 * Is this a job of the interrupt's waiter (`runIdleWaiter`)? Version 1, the
 * event `interrupt`, the hook's start time, its turn (or null), the
 * transcript's path and unknown or no background work.
 */
function waiterJobOk(job) {
  if (!job || typeof job !== "object" || job.v !== 1 || job.event !== "interrupt") return false;
  if (!Number.isSafeInteger(job.startedAt) || job.startedAt <= 0) return false;
  if (job.turn !== null && !(Number.isSafeInteger(job.turn) && job.turn >= 0)) return false;
  if (job.busy !== null && job.busy !== false) return false;
  return typeof job.transcript === "string" && job.transcript.length > 0 && job.transcript.length <= MAX_WAITER_PATH_CHARS;
}

/**
 * THE INTERRUPT'S WAITER (0.8.2, the review of #1068i): `node hook.mjs
 * waiter`, started detached by the Interrupt hook with the job on its stdin
 * (`{ v: 1, event, startedAt, turn, transcript, busy }`), runs the quiet
 * minute of that turn's end (`idleAfterQuietMinute`) with the interrupt's
 * words (none). Resolves to `idle` or null. Never throws. A job that is not
 * whole posts nothing.
 */
export async function runIdleWaiter(job, deps) {
  try {
    if (!waiterJobOk(job)) {
      deps.trace?.("waiter", "bad-job");
      return null;
    }
    const words = turnEndWords(job.event, {}, deps.env ?? {});
    return await idleAfterQuietMinute(deps, { transcript: job.transcript, startedAt: job.startedAt, turn: job.turn, busy: job.busy, words });
  } catch (err) {
    try {
      deps.trace?.("waiter-threw", err instanceof Error ? err.name : "error");
    } catch {
      // The trace is best effort.
    }
    return null;
  }
}

/**
 * Run one hook. `event` is `stop`, `failure`, `interrupt`, `permission`,
 * `idle`, `tool`, `prompt`, `start`, `pretool`, `batch` or `request`; `input`
 * is the parsed stdin. (`end`, SessionEnd, is `sessionEndsRow` and
 * `runEnder`, not this.)
 * Resolves to the state word that was posted (`idle`, `waiting_permission`,
 * `working`, `machine_turn`) or null (a `turn_ended` is not answered); for
 * `request`, to the decision object to print, or null for no output. Never
 * throws.
 *
 * The request hook's own deps (`runRequest`): `pid`, `alive(pid)`,
 * `randomKey()`, `remote(link)` (D8: may this hook's bearer get remote
 * answers), `request(link, body)` (the request post), `poll(link, key,
 * signs, waitS, probe)` (the long poll, held at most `waitS` seconds; `signs`
 * is read every `SIGN_TICK_MS`, `probe` (async, may be null) one at a time,
 * and a truthy answer of either ends the poll as `{ sign }`), `action(link,
 * key, body)` (close and push; resolves to the status), `childCommands()`
 * (the children of Claude Code with their command lines, for the shell sign
 * only), `digest(text)` (sha256 hex of a call's text, `callText`) and
 * `trace(...words)`. The `tool` event uses `digest` too, and each end of a
 * turn (`stop`, `failure`, `interrupt`) uses `request` for `turn_ended` and
 * `alive` for the request hooks that hold a row. `interrupt` also uses
 * `handOffIdle(job)` when it is given (the detached waiter of its quiet
 * minute, `runIdleWaiter`; resolves whether the waiter started).
 *
 * A question's own deps: `claudeSession()` (`readClaudeSession` in
 * `session-link.mjs`: Claude Code's file of this session, or null),
 * `answersOff()` and `addAnswersOff(version)` (the versions that refused an
 * answer), and `onStop(fn)` (run `fn` at SIGTERM; it answers false when the
 * process must go on to print).
 *
 * @param {"stop" | "failure" | "interrupt" | "permission" | "idle" | "tool" | "prompt" | "start" | "pretool" | "batch" | "request"} event
 * @param {Record<string, unknown>} input
 * @param {{
 *   env: Record<string, string | undefined>,
 *   now: () => number,
 *   sleep: (ms: number) => Promise<void>,
 *   size: (file: string) => number | null,
 *   tail: (file: string) => string,
 *   link: () => { sessionId: string, origin: string } | null,
 *   post: (link: { sessionId: string, origin: string }, body: Record<string, unknown>) => Promise<boolean>,
 *   state: () => { turn: number, marks: number, pending: null | { n: number, at: number, tool: string | null, toolUseId: string | null, posted: boolean } } | null,
 *   update: <T>(fn: (state: { turn: number, marks: number, pending: any }) => T) => Promise<T | null>,
 *   children: () => Promise<{ pid: number, elapsedMs: number }[] | null>,
 *   claudeAlive?: () => boolean,
 * }} deps
 */
export async function runHook(event, input, deps) {
  try {
    const startedAt = deps.now();
    const transcript = typeof input.transcript_path === "string" ? input.transcript_path : null;
    // The floor of the turn ends (0.8.3, #1087i) is read FIRST: the lock of
    // `markProgress` can wait for seconds, and the transcript grows meanwhile.
    const floor = event === "start" && NEW_SESSION_SOURCES.has(input.source) ? turnEndFloor(input.source, transcript, deps, startedAt) : null;
    if (event === "start" || event === "prompt") await markProgress(deps, transcript);

    if (event === "start") {
      await deps.update((s) => {
        s.turn += 1;
        s.pending = null;
        // A COMPACTION keeps the request hooks (/dcr wave 1 finding 56): it
        // says nothing about a prompt that is up, and a background agent's
        // dialog can outlive it. `startup`, `resume`, `clear` and a source
        // this hook does not know end them, as before.
        if (input.source !== "compact") {
          s.requestTurn = (s.requestTurn ?? 0) + 1;
          endRequests(s, deps);
        }
        // A NEW SESSION (0.8.2, `noteRow`; a fork too from 0.8.3,
        // `NEW_SESSION_SOURCES`): a state file of an older process with the
        // same id names no row of this one. THE FLOOR OF THE TURN ENDS
        // (0.8.3, #1087i, `turnEndFloor`): the last turn end of an older
        // process in the transcript, so the exit of this one never posts it
        // again (`exitTurnEnd`: a `claude --continue` that exits with no new
        // turn found the last turn of the run before). Always written, null
        // too: an older floor of a reused id goes.
        if (NEW_SESSION_SOURCES.has(input.source)) {
          s.row = null;
          s.endPostedAt = floor;
        }
      });
      // Presence (0.7.0) AFTER the state: its wait must not hold back the reset.
      await ensureKeeper(event, input, deps);
      await noteRow(deps, deps.link());
      await flushQuestions(deps);
      return null;
    }

    if (event === "request") return await runRequest(input, deps, startedAt, transcript);

    if (event === "pretool") {
      await questionCalled(input, deps, startedAt);
      return null;
    }

    if (event === "batch") {
      // First: a session that works must not read "finished" for one post longer.
      const went = await turnWentOn(input, deps, startedAt);
      await runProgress(deps, transcript);
      // A "No" at the computer has no PostToolUse, so a released prompt can end here.
      if (deps.state()?.released?.length) {
        const calls = Array.isArray(input.tool_calls) ? input.tool_calls : [];
        await releasedAnswered(deps, calls.map((c) => ({ id: callId(c?.tool_use_id), call: callDigestOf(deps, c?.tool_name, c?.tool_input) })));
      }
      await questionBatch(input, deps);
      return went;
    }

    if (event === "prompt") {
      // Every prompt is a sign of life, a monitor's turn too: a Stop waiter of
      // the turn before must not post `idle` over the turn that started.
      // ONLY a prompt the person TYPED ends the request hooks (/dcr wave 1
      // finding 56): a turn that a monitor line starts (an owner message
      // from the Agents page, a tagged item) says nothing about a prompt that
      // is up, and the owner who came to answer it would lose the answer path.
      const typed = typedPrompt(input.prompt);
      await deps.update((s) => {
        s.turn += 1;
        s.pending = null;
        // The post below says that the session works: no batch says it again (0.8.1).
        s.endedAt = null;
        if (typed) {
          s.requestTurn = (s.requestTurn ?? 0) + 1;
          endRequests(s, deps);
          // The `working` below resolves what they left open on the page.
          s.released = [];
        }
      });
      // Before the state word: `working` closes every open ask of the session on
      // the server, and a question that has a better word must get it first.
      await flushQuestions(deps);
      // Presence (0.7.0) after the state and before the post, which needs a live link.
      await ensureKeeper(event, input, deps);
      const link = deps.link();
      if (!link) return null;
      await noteRow(deps, link);
      // A turn that no person typed (0.6.0): the session works, and a prompt that is up stays up.
      const state = typed ? "working" : "machine_turn";
      return (await deps.post(link, { state })) ? state : null;
    }

    if (event === "tool") {
      // Most PostToolUse fires find no mark: read first, lock only when there is one.
      const seen = deps.state();
      if (!seen?.pending && !seen?.requests?.length && !seen?.calls?.length && !seen?.released?.length) return null;
      if (seen.released?.length) await releasedAnswered(deps, [{ id: callId(input.tool_use_id), call: callDigestOf(deps, input.tool_name, input.tool_input) }]);
      const ours = input.tool_name === ASK_TOOL && (await questionReported(input, deps));
      await flushQuestions(deps, FLUSH_AFTER_MS);
      if (!seen.pending && !seen.requests?.some((r) => !r.ask)) return null;
      const id = typeof input.tool_use_id === "string" ? input.tool_use_id : null;
      const finished = seen.requests?.length ? callDigestOf(deps, input.tool_name, input.tool_input) : null;
      const cleared = await deps.update((s) => {
        // A request hook's entry for this call goes (its hook then closes its
        // own row as answered at the terminal, and posts nothing here: a
        // `working` would close every other open prompt's row too). By its
        // id, or for an entry with no id by the call's name and input.
        s.requests = withoutFinished(s.requests, id, finished);
        const p = s.pending;
        if (!p) return null;
        if (p.toolUseId && id && id !== p.toolUseId) return null;
        s.pending = null;
        // `working` closes every open ask of the session on the server, so it
        // never goes while a question waits, and never for a question whose own
        // close went (0.6.0): only for a prompt that the waiter posted.
        if (s.requests.some((r) => openQuestion(r) && (!deps.alive || deps.alive(r.pid)))) return null;
        return ours && !p.posted ? null : p;
      });
      if (!cleared) return null;
      const link = deps.link();
      if (!link) return null;
      return (await deps.post(link, { state: "working" })) ? "working" : null;
    }

    if (event === "idle") {
      if (input.notification_type !== undefined && input.notification_type !== "idle_prompt") return null;
      const link = deps.link();
      if (!link) return null;
      const seen = deps.state();
      // A request hook took this prompt: it asks for the push itself.
      if (requestInCharge(seen, deps.alive)) return null;
      const pending = seen?.pending;
      if (!pending || pending.posted) return null;
      // The same check as the permission waiter's (/dcr wave 2): `idle_prompt`
      // can fire a minute after the approval while the approved tool runs.
      const kids = await deps.children();
      const checkedAt = deps.now();
      if (kids && kids.some((child) => startedAfter(child, pending.at, checkedAt))) return null;
      const claimed = await deps.update((s) => {
        if (!s.pending || s.pending.n !== pending.n || s.pending.posted) return null;
        s.pending.posted = true;
        return { ...s.pending };
      });
      if (!claimed) return null;
      return postPermission(deps, link, claimed);
    }

    if (TURN_END_EVENTS.has(event)) {
      // The turn ended: a permission prompt that was up was answered (a denied
      // one runs no tool, so no PostToolUse clears it).
      // A request hook's entry goes too, but NOT while a background agent
      // runs: its prompt can still be up after the main turn ended, and its
      // hook must keep the owner's answer path.
      // With no live link the session is not on the page yet: the keeper
      // (0.7.0) is started AFTER this state is written, and the posts wait for it.
      // THE THREE ENDS OF A TURN (0.8.2, #1068i): `stop`, `failure`
      // (StopFailure: an API error, a usage or rate limit) and `interrupt`
      // (Interrupt: Esc, a denial, a rewind). The last two fire INSTEAD of a
      // Stop and carry no `background_tasks` (Claude Code's hooks reference),
      // so their counts are unknown (null): no request entry or released
      // prompt goes then, and no `idle` goes while a live request hook holds a
      // row (`idle` resolves every open permission row of the session).
      const known = event === "stop" || Array.isArray(input.background_tasks);
      const background = known ? backgroundWork(input.background_tasks, deps.env.CLAUDE_PLUGIN_ROOT) : null;
      const busy = known ? waitsOnWork(input.background_tasks, deps.env.CLAUDE_PLUGIN_ROOT) : null;
      const words = turnEndWords(event, input, deps.env);
      const turn = await deps.update((s) => {
        s.pending = null;
        if (busy === false) endRequests(s, deps);
        // The mark of a turn that may go on (0.8.1, `turnWentOn`): set before
        // any wait, so a batch of the turn that went on finds it.
        s.endedAt = startedAt;
        return s.turn;
      });
      if (busy === false) await releasedAnswered(deps, null);
      await flushQuestions(deps);
      await ensureKeeper(event, input, deps);
      const link = deps.link();
      if (!link) {
        // No session to post for: the range of notes is still taken, so it is never sent out of its turn.
        await runProgress(deps, transcript);
        return null;
      }
      // The notes of the turn that no batch sent yet go before its last words (0.7.0).
      await runProgress(deps, transcript);
      await noteRow(deps, link);
      // THE TURN'S WORDS, at once and at each turn end (0.6.0): before the gates
      // below, which decide only if the session waits for the person. Until
      // then, 92% of the turn-end texts never arrived.
      const ended = await postTurnEnded(deps, link, words, background);
      // THE MARK OF A TURN END THAT LANDED (0.8.3, #1087i): the SessionEnd
      // hook posts a turn end that the transcript shows and that no hook
      // posted (`exitTurnEnd`), because a headless run kills this hook first.
      if (ended >= 200 && ended < 300) {
        await deps.update((s) => {
          if (typeof s.endPostedAt !== "number" || s.endPostedAt < startedAt) s.endPostedAt = startedAt;
        });
      }
      // THE RACE (0.8.1): a batch of the turn that went on (or a prompt) took
      // the mark while this post was on its way, and its own post can have
      // landed BEFORE this `turn_ended`. Then the server reads finished, so the
      // true word goes again. Only when this hook's own mark was written
      // (`turn` is not null): an unread state file proves nothing.
      let went = null;
      if (turn !== null && deps.state()?.endedAt === null) went = (await deps.post(link, { state: "machine_turn" })) ? "machine_turn" : null;
      if (busy === true || !transcript) return went;
      // THE INTERRUPT'S MINUTE (the review of #1068i): Claude Code ignores
      // `async` on Interrupt, and a hook that waits here stays on the next
      // turn's spinner ("running Interrupt hook · 10s"). A detached waiter
      // waits instead; one that could not start leaves the wait here.
      if (event === "interrupt" && deps.handOffIdle) {
        const handed = await deps.handOffIdle({ event, startedAt, turn, transcript, busy });
        deps.trace?.("waiter", handed ? "started" : "not-started");
        if (handed) return went;
      }
      return (await idleAfterQuietMinute(deps, { link, transcript, startedAt, turn, busy, words })) ?? went;
    }

    const link = deps.link();
    if (!link) return null;
    if (!transcript) return null;

    if (event === "permission") {
      if (input.notification_type !== undefined && input.notification_type !== "permission_prompt") return null;
      // A request hook took this prompt (its row is on the server): it asks
      // for the push itself, so this waiter does nothing. A prompt that no
      // request hook saw (a sandboxed network request) keeps today's path.
      if (requestInCharge(deps.state(), deps.alive)) return null;
      // The mark goes up AT ONCE, so a quick approval's PostToolUse finds and
      // clears it, with the one pending call's name and `tool_use_id` when the
      // transcript already holds its line. The transcript lands late (about a
      // second at Stop), so when it did not, the tail is read again after the
      // settle and the mark gets its id then: a mark with no id lets any
      // PostToolUse (a parallel tool's, a subagent's) clear it (/dcr wave 2).
      const early = pendingToolCall(deps.tail(transcript));
      const mark = await deps.update((s) => {
        s.marks += 1;
        s.pending = { n: s.marks, at: startedAt, tool: toolFromMessage(input.message) ?? early?.name ?? null, toolUseId: early?.id ?? null, posted: false };
        return s.pending.n;
      });
      if (mark === null) return null;
      await deps.sleep(Math.min(SETTLE_MS, 2000));
      const late = early ? null : pendingToolCall(deps.tail(transcript));
      if (late) {
        await deps.update((s) => {
          if (s.pending?.n !== mark) return;
          if (s.pending.toolUseId === null) s.pending.toolUseId = late.id ?? null;
          if (s.pending.tool === null) s.pending.tool = late.name ?? null;
        });
      }
      const baseline = deps.size(transcript);
      if (baseline === null) return null;
      // The minute, in steps: a request hook whose row the server took in the
      // meantime (its post was slow) takes the prompt over, and this waiter
      // leaves well before that hook's own minute, so its child check never
      // counts this process as an approved tool.
      if (await deferUntilMinute(deps, startedAt)) {
        await deps.update((s) => {
          if (s.pending?.n === mark) s.pending = null;
        });
        return null;
      }
      if (!stillSize(deps, transcript, baseline)) {
        // The session moved: no later `idle_prompt` may post this mark either.
        await deps.update((s) => {
          if (s.pending?.n === mark) s.pending = null;
        });
        return null;
      }
      const after = deps.state();
      if (requestInCharge(after, deps.alive)) return null;
      const current = after?.pending;
      if (!current || current.n !== mark || current.posted) return null;
      // An approved tool that runs: a child of Claude Code that started after the prompt.
      const kids = await deps.children();
      const checkedAt = deps.now();
      if (kids && kids.some((child) => startedAfter(child, startedAt, checkedAt))) return null;
      const claimed = await deps.update((s) => {
        if (!s.pending || s.pending.n !== mark || s.pending.posted) return null;
        s.pending.posted = true;
        return { ...s.pending };
      });
      if (!claimed) return null;
      return postPermission(deps, link, claimed);
    }
    return null;
  } catch (err) {
    // A closed word for the throw (its class, never its message), so the
    // trace says which hook gave up (/dcr wave 1 finding 30): `request-threw`
    // for the 12-hour request hook.
    try {
      deps.trace?.(`${event}-threw`, err instanceof Error ? err.name : "error");
    } catch {
      // The trace is best effort.
    }
    return null;
  }
}

/** The first sign of the two kinds: the cheap synchronous ones, then the slow probe. */
async function anySign(io) {
  const sign = io.signs();
  if (sign) return sign;
  return io.probe ? await io.probe() : null;
}

/** The closed words a sign is traced with: `answered <sign>` for an answer at the terminal, else the sign alone. */
function signWords(io, sign) {
  return io.closeBy(sign) === "terminal" ? ["answered", sign] : [sign];
}

/**
 * THE REQUEST POST, with its retries: `waiting_permission` with the key, up
 * to `REQUEST_POST_TRIES` times on a status that a later try can fix (no
 * answer, a 401 while the watcher rotates the token, a 408, a 425, a 429, a
 * 5xx), honoring `retry-after`, with the same key (the server's insert is
 * idempotent by key), and the signs read before each try again. Anything but
 * `{ accepted: true }` is not accepted. A try with NO CLEAR ANSWER (none at
 * all, or a 5xx) may still have made the row, so when the post gives up
 * after one and no later try answered clearly, it closes the key: `terminal`
 * or `gone` by the sign that ended the tries (`io.closeBy`), `gone` when the
 * tries were spent. The door answers 404 for a key it does not know.
 */
async function postRequestRow(io, key, body) {
  let accepted = false;
  let mayHaveRow = false;
  let clear = false;
  let sign = null;
  let last = { status: 0, answer: null };
  for (let attempt = 1; attempt <= REQUEST_POST_TRIES; attempt += 1) {
    const res = await io.request({ ...body, requestKey: key });
    last = res;
    io.trace("request", res.status);
    if (res.status === 0 || res.status >= 500) mayHaveRow = true;
    if (res.status >= 200 && res.status < 300) {
      accepted = isRecord(res.answer) && res.answer.accepted === true;
      clear = true;
      break;
    }
    if (!transientStatus(res.status)) {
      clear = true;
      break;
    }
    if (attempt === REQUEST_POST_TRIES) break;
    await io.sleep(retryDelay(attempt, res.retryAfterMs));
    sign = await anySign(io);
    if (sign) break;
  }
  if (!accepted) {
    io.trace(...(sign ? ["not-accepted", ...signWords(io, sign)] : ["not-accepted"]));
    if (mayHaveRow && !clear) {
      const by = sign ? io.closeBy(sign) : "gone";
      if (io.finish) await io.finish(key, sign ?? "not-accepted");
      else io.trace(`close-${by}`, await io.action(key, { action: "close", by }));
    }
  }
  return { accepted, status: last.status, answer: last.answer ?? null, sign };
}

/**
 * THE WAIT FOR THE OWNER'S ANSWER, ONE COPY FOR EVERY HARNESS (/dcr wave 1
 * finding 61). The Claude Code request hook (`runRequest` below) and the
 * agent bridge's waiting hooks (`waitForOwner` in `bridge/bridge.mjs`) both
 * drive this loop, each with its own `io`: the requests, the signs, which
 * close a sign calls for. Until 2026-11-26 the bridge had its own copy of the
 * protocol, and a fix to one copy (the close of a lost-answer row, a 401 as a
 * transient failure, the retry of a push) missed the other.
 *
 * In order:
 *   1. The request post (`postRequestRow`). Not accepted ends it.
 *   2. The loop. The signs first (`io.signs`, then `io.probe`): any sign
 *      closes the row by `io.closeBy(sign)` and ends it.
 *   3. The deadline: no poll starts that could end after it (a poll may take
 *      its hold and `POLL_MARGIN_MS`); at the deadline the row closes as `gone`.
 *   4. The push, once, after `pushAfterMs` (the minute), when `io.mayPush`
 *      says so (the hook: no approved tool runs). A status that a later try
 *      can fix is tried again `retryDelay` later; any other answer ends the
 *      asking (/dcr wave 1 finding 9: the bridge asked once and dropped a
 *      lost push). The poll that holds across the push's time ends AT it.
 *   5. The long poll (`io.poll`), up to `POLL_WAIT_S` seconds, the signs read
 *      during it. `allowed` or `denied` is the take: the decision goes back to
 *      the caller, which prints it or closes the row as `terminal`. `closed`
 *      or `unknown` ends it, and so does `released` (0.6.0: the owner pressed
 *      "Show it in Claude Code", and the server closed the row), with ONE
 *      exception: a `closed` that follows a run
 *      of failed polls at least `PERMISSION_SWEEP_AFTER_MS` long can be the
 *      server's sweep (the hook could not stamp its poll), and the prompt is
 *      still up (no sign), so the prompt is posted again with a fresh key, at
 *      most once for each such gap (/dcr wave 1 finding 39: until then a
 *      two-minute network gap ended remote answers for a prompt the hook
 *      waits 12 hours on). The new request names the swept key (`replaces`), and
 *      the server resolves the swept row's entry as `session`, so the page
 *      draws one open row for the prompt.
 *   6. `open`: `io.openSign` may end it (the bridge: "I'm away" turned off).
 *      A poll that asked to wait and came back sooner than `QUICK_OPEN_MS`
 *      was not held (the server's cap of waiting polls for one account): the
 *      next poll waits 2, 4, 8, then 16 s (/dcr wave 1 finding 16). Else at
 *      least `POLL_MIN_GAP_MS` between two polls.
 *   7. A failed poll: a status that a later try can fix waits `retryDelay`
 *      (with `retry-after`); any other (a 403, a 404, a 400) ends it. The tries
 *      have no end of their own, because the terminal shows the prompt while
 *      the hook waits. A plan whose prompt shows NOWHERE while the hook waits (a
 *      background agent's question) has `letGoAfterMs`: that long with no
 *      answered poll ends the wait as `unreachable`.
 *
 * A QUESTION (`runQuestion`) gives two more: `refuses(answer)` reads the
 * server's answer to an accepted post and can name a sign that ends the wait,
 * and `finish(key, sign)` takes the place of the plain close, because the
 * close of a question says how it ended. It owns the hooks' state too.
 *
 * @param {{
 *   now: () => number,
 *   sleep: (ms: number) => Promise<void>,
 *   trace: (...words: unknown[]) => void,
 *   request: (body: Record<string, unknown>) => Promise<{ status: number, answer?: unknown, retryAfterMs?: number | null }>,
 *   poll: (key: string, waitS: number) => Promise<{ status: number, answer?: unknown, retryAfterMs?: number | null, sign?: string }>,
 *   action: (key: string, body: Record<string, unknown>) => Promise<number | string>,
 *   signs: () => string | null,
 *   probe?: (() => Promise<string | null>) | null,
 *   mayPush?: () => Promise<boolean>,
 *   openSign?: (answer: Record<string, unknown>) => string | null,
 *   closeBy: (sign: string) => "terminal" | "gone",
 *   accepted?: (key: string) => Promise<unknown>,
 *   refuses?: (answer: unknown) => string | null,
 *   finish?: (key: string, sign: string) => Promise<void>,
 *   rekey?: (oldKey: string, newKey: string) => Promise<unknown>,
 *   randomKey: () => string,
 * }} io
 * @param {{ key: string, body: Record<string, unknown>, startedAt: number, deadline: number, pushAfterMs?: number, letGoAfterMs?: number }} plan
 * @returns {Promise<
 *   | { kind: "decision", key: string, answer: Record<string, unknown> }
 *   | { kind: "not-accepted", key: string, status: number, answer: unknown, sign: string | null }
 *   | { kind: "ended", key: string, why: string }
 * >}
 */
export async function askOwner(io, plan) {
  let key = plan.key;
  const posted = await postRequestRow(io, key, plan.body);
  if (!posted.accepted) return { kind: "not-accepted", key, status: posted.status, answer: posted.answer, sign: posted.sign };
  await io.accepted?.(key);
  const close = async (by) => {
    io.trace(`close-${by}`, await io.action(key, { action: "close", by }));
  };
  const endOn = async (sign) => {
    io.trace(...signWords(io, sign));
    if (io.finish) await io.finish(key, sign);
    else await close(io.closeBy(sign));
    return /** @type {const} */ ({ kind: "ended", key, why: sign });
  };
  const refused = io.refuses?.(posted.answer) ?? null;
  if (refused) return endOn(refused);
  const pushAfter = plan.pushAfterMs ?? PERMISSION_PUSH_AFTER_MS;
  let pushed = false;
  // When the push is due: the minute, then `retryDelay` after each try that a later try can fix.
  let pushAt = plan.startedAt + pushAfter;
  let pushTries = 0;
  let failures = 0;
  let quick = 0;
  let lastOkAt = io.now();
  for (;;) {
    const sign = await anySign(io);
    if (sign) return endOn(sign);
    const left = plan.deadline - io.now();
    if (left < POLL_MARGIN_MS + 1000) {
      io.trace("deadline");
      if (io.finish) await io.finish(key, "deadline");
      else await close("gone");
      return { kind: "ended", key, why: "deadline" };
    }
    if (!pushed && io.now() >= pushAt && (!io.mayPush || (await io.mayPush()))) {
      const status = await io.action(key, { action: "push" });
      io.trace("push", status);
      // Once. The server's claim is idempotent, so a status that a later try
      // can fix is tried again, `retryDelay` later (the poll before it is cut
      // short); "unreachable" is no answer. Any other answer ends the asking.
      pushed = !transientStatus(Number(status) || 0);
      if (!pushed) {
        pushTries += 1;
        pushAt = io.now() + retryDelay(pushTries);
      }
    }
    let waitS = Math.min(POLL_WAIT_S, Math.floor((left - POLL_MARGIN_MS) / 1000));
    if (!pushed) {
      // The poll that holds across the push's time ends AT that time.
      const toPush = pushAt - io.now();
      if (toPush > 0) waitS = Math.max(1, Math.min(waitS, Math.ceil(toPush / 1000)));
    }
    const began = io.now();
    const res = await io.poll(key, waitS);
    if (res.sign) return endOn(res.sign);
    if (res.status === 200) {
      const answer = isRecord(res.answer) ? res.answer : {};
      if (answer.state === "allowed" || answer.state === "denied") return { kind: "decision", key, answer };
      if (answer.state === "closed" && failures > 0 && io.now() - lastOkAt >= PERMISSION_SWEEP_AFTER_MS) {
        const late = await anySign(io);
        if (late) return endOn(late);
        const next = io.randomKey();
        io.trace("row", "swept", "request-again");
        await io.rekey?.(key, next);
        // `replaces` names the swept key, so the server resolves its entry and
        // the page draws one open row for this prompt.
        const again = await postRequestRow(io, next, { ...plan.body, replaces: key });
        key = next;
        if (!again.accepted) return { kind: "not-accepted", key, status: again.status, answer: again.answer, sign: again.sign };
        await io.accepted?.(key);
        const stopped = io.refuses?.(again.answer) ?? null;
        if (stopped) return endOn(stopped);
        // The server resolved the swept entry, and that acknowledged its bell
        // row: a prompt that had pushed asks for the new entry's push at once,
        // so the bell and the Agents count still say that it waits (/dcr
        // wave 2). One that had not pushed keeps its minute.
        if (pushed) {
          pushed = false;
          pushTries = 0;
          pushAt = io.now();
        }
        failures = 0;
        quick = 0;
        lastOkAt = io.now();
        continue;
      }
      if (answer.state === "closed" || answer.state === "unknown" || answer.state === "released") {
        io.trace("row", answer.state);
        return { kind: "ended", key, why: String(answer.state) };
      }
      // "open", or a word this loop does not know: keep waiting.
      const stop = io.openSign?.(answer) ?? null;
      if (stop) return endOn(stop);
      failures = 0;
      // The server stamps `hook_polled_at` at the START of a poll (its first
      // check; the waiting rechecks are plain reads), so the gap that the
      // sweep measures starts there too (/dcr wave 2).
      lastOkAt = began;
      const spent = io.now() - began;
      if (spent < QUICK_OPEN_MS) {
        quick = Math.min(quick + 1, QUICK_BACKOFF_STEPS);
        await io.sleep(1000 * 2 ** quick);
      } else {
        quick = 0;
        if (spent < POLL_MIN_GAP_MS) await io.sleep(POLL_MIN_GAP_MS - spent);
      }
      continue;
    }
    io.trace("poll", res.status);
    // A 403 or a 404: the row or the session is gone for this bearer. A 400 too.
    if (!transientStatus(res.status)) return { kind: "ended", key, why: `poll-${res.status}` };
    failures += 1;
    const patience = (plan.letGoAfterMs ?? Infinity) - (io.now() - lastOkAt);
    if (patience <= 0) return endOn("unreachable");
    await io.sleep(Math.min(retryDelay(failures, res.retryAfterMs), patience));
  }
}

/**
 * THE REQUEST HOOK (PermissionRequest, design section 7). In order:
 *   1. D3: a reply tool of the user's own PasserJack server for this session
 *      is approved at once, with no rules added (every call is checked again).
 *   2. No part (no output, the dialog decides): no link (no watcher, a `-p`
 *      run), a mode with no dialog, a tool name the server cannot take
 *      (`TOOL_RE`: the page must say which tool gets the input, /dcr wave 1
 *      finding 68), a tool whose Allow needs an answer PasserJack cannot give
 *      (a plan; a QUESTION goes to `runQuestion` from here, 0.6.0),
 *      no input to show, a bearer with no remote answers (D8: an environment
 *      key that the watcher did not prove to be the saved sign-in's account),
 *      no token, Claude Code gone, or no hooks' state.
 *   3. An entry in the hooks' state at once (so a quick finish clears it),
 *      with the call's digest (`callText`), then the 2 s settle, then the
 *      call's `tool_use_id` from the transcript. A prompt answered in the
 *      settle never reaches the page.
 *   4. The request row (`askOwner`): `waiting_permission` with a random
 *      `requestKey` (in memory only), the tool, the input as `shownInput`
 *      makes it, and the session grant (`sessionGrantOf`).
 *   5. The wait (`askOwner`), with the terminal signs read during it and
 *      after each answer: Claude Code gone, the hooks' entry cleared (its own
 *      finished or failed call, a typed prompt, a Stop with no live
 *      background work, a session start that is not a compaction), the
 *      request counter moved, the call's result in the transcript, or (for a
 *      Bash call) its shell running (`shellCallRuns`, finding 64). Any of
 *      them closes the row as `terminal`. The watcher's link gone (or naming
 *      another session) closes it as `gone`. While the call has no
 *      `tool_use_id`, the transcript is read again when it grows, and the id
 *      is taken when the call's line (same name AND input) lands. After a
 *      minute with no sign, and no child of Claude Code that started after
 *      the prompt, it asks for the push.
 *   6. The owner's answer: the signs are read once more, and D8 once more
 *      (the link must still carry this bearer's mark). When either says no,
 *      the decision is NOT printed and the row closes as `terminal`
 *      (the server then re-resolves the taken row: the page says the prompt
 *      was answered at the terminal, never "Allowed here" for a decision that
 *      decided nothing). Else Allow (with the hook's OWN grant entries for
 *      "Allow for this session") or Deny with the owner's note.
 *   7. It stops `REQUEST_STOP_EARLY_MS` (or one poll) before Claude Code's
 *      timeout and closes the row as `gone`.
 * A terminal "No" that interrupts the turn KILLS this process (proven live):
 * the next prompt's `working` and the server's sweep close its row. A
 * terminal Yes on a tool that is not Bash gives no sign until the tool ends
 * (proven live for Bash; finding 64): until then the row stays answerable.
 */
async function runRequest(input, deps, startedAt, transcript) {
  const trace = deps.trace ?? (() => {});
  const first = deps.link();
  if (replyToolApproved(input, first)) {
    trace("reply-allowed");
    return allowOutput();
  }
  if (!first) return null;
  if (NO_DIALOG_MODES.includes(/** @type {string} */ (input.permission_mode))) {
    trace("no-dialog");
    return null;
  }
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  if (!TOOL_RE.test(tool)) {
    trace("bad-tool");
    return null;
  }
  if (NEEDS_INPUT_TOOLS.includes(tool)) {
    trace("needs-input");
    return null;
  }
  const shown = tool === ASK_TOOL ? null : shownInput(tool, input.tool_input);
  if (!shown && tool !== ASK_TOOL) {
    trace("no-input");
    return null;
  }
  if (!deps.remote(first)) return null;
  const alive = () => !deps.claudeAlive || deps.claudeAlive();
  if (!alive()) {
    trace("claude-gone");
    return null;
  }
  // An entry that an earlier hook could not close. This hook waits anyway, so it does not wait for that post.
  void flushQuestions(deps).catch(() => {});
  if (!shown) return runQuestion(input, deps, startedAt, transcript, first);

  const requestTurn = deps.state()?.requestTurn ?? null;
  const call = callDigestOf(deps, tool, input.tool_input);
  const n = await deps.update((s) => {
    s.requests = s.requests.filter((r) => r.ask || !deps.alive || deps.alive(r.pid));
    s.marks += 1;
    s.requests.push({ n: s.marks, pid: deps.pid, toolUseId: null, call, accepted: false });
    return s.marks;
  });
  // No hooks' state: the signs could not be read, so take no part.
  if (n === null) {
    trace("no-state");
    return null;
  }
  const drop = () =>
    deps.update((s) => {
      s.requests = s.requests.filter((r) => r.n !== n);
    });
  /** Write the call's id into this hook's entry, once it is known. */
  const keepId = (id) =>
    deps.update((s) => {
      const mine = s.requests.find((r) => r.n === n);
      if (mine && mine.toolUseId === null) mine.toolUseId = id;
    });

  await deps.sleep(REQUEST_SETTLE_MS);
  let toolUseId = transcript ? pendingCallFor(deps.tail(transcript), tool, input.tool_input) : null;
  if (toolUseId) await keepId(toolUseId);

  let seenSize = null;
  /**
   * Why the prompt is no longer up, or this hook can no longer answer it, or
   * null. Synchronous and cheap: a file read, a stat, a kill(0).
   * `LINK_GONE` (the watcher stopped, or its link names another session) is
   * read here too, so a held poll ends at the next tick and the row closes as
   * `gone` at once: the page stops offering a prompt that this hook would
   * no longer print an answer for (it checks the link before any print).
   */
  const signs = () => {
    if (!alive()) return "claude-gone";
    const now = deps.link();
    if (!now || now.sessionId !== first.sessionId) return LINK_GONE;
    const s = deps.state();
    if (!s) return null;
    if (requestTurn !== null && (s.requestTurn ?? 0) !== requestTurn) return "turn";
    if (!s.requests.some((r) => r.n === n)) return "cleared";
    if (transcript) {
      const size = deps.size(transcript);
      if (size !== null && size !== seenSize) {
        seenSize = size;
        const tail = deps.tail(transcript);
        if (!toolUseId) {
          // The call's line landed late (/dcr wave 1 finding 8): take its id
          // now, by name AND input, so another call's finish never reads as
          // this one's.
          const found = pendingCallFor(tail, tool, input.tool_input);
          if (found) {
            toolUseId = found;
            void keepId(found);
          }
        }
        if (toolUseId && hasToolResult(tail, toolUseId)) return "result";
      }
    }
    return null;
  };
  // THE SHELL OF THIS CALL (finding 64): only for Bash, the one tool whose
  // approved call is proven to run as `eval '<command>'`.
  const command = tool === EVAL_SHELL_TOOL && isRecord(input.tool_input) && typeof input.tool_input.command === "string" ? input.tool_input.command : null;
  const pattern = command !== null ? shellEvalPattern(command) : null;
  const probe =
    pattern && deps.childCommands
      ? async () => {
          const runs = shellsOfCall(await deps.childCommands(), pattern, startedAt, deps.now());
          if (!runs.length) return null;
          // One shell closes one row. No hooks' state (the lock failed): the
          // sign as it was, on the command alone.
          const mine = await deps.update((s) => claimShell(s, n, runs, deps.alive));
          return mine === false ? null : "shell-runs";
        }
      : null;

  /** @type {Parameters<typeof askOwner>[0]} */
  const io = {
    now: deps.now,
    sleep: deps.sleep,
    trace,
    request: (body) => deps.request(first, body),
    poll: (key, waitS) => deps.poll(first, key, signs, waitS, probe),
    action: (key, body) => deps.action(first, key, body),
    signs,
    probe,
    // An approved tool that runs: a child of Claude Code that started after the prompt.
    mayPush: async () => {
      const kids = await deps.children();
      const checkedAt = deps.now();
      return !(kids && kids.some((child) => startedAfter(child, startedAt, checkedAt)));
    },
    closeBy: (sign) => (sign === LINK_GONE ? "gone" : "terminal"),
    accepted: () =>
      deps.update((s) => {
        const mine = s.requests.find((r) => r.n === n);
        if (mine) mine.accepted = true;
      }),
    randomKey: deps.randomKey,
  };

  const settled = await anySign(io);
  if (settled) {
    trace("answered-in-settle", settled);
    await drop();
    return null;
  }

  // The request row. The key is in this process's memory and nowhere else.
  const grant = shown.inputTooLong ? null : sessionGrantOf(input.permission_suggestions);
  if (!grant && !shown.inputTooLong && grantTooLong(input.permission_suggestions)) trace("grant-too-long");
  const body = { state: "waiting_permission", tool };
  if (shown.toolInput !== null) body.toolInput = shown.toolInput;
  if (shown.inputTooLong) body.inputTooLong = true;
  if (grant) body.sessionGrant = grant.json;
  // Claude Code does not draw a background agent's prompt while this hook waits (walked), so the card must say so.
  if (fromAgent(input)) body.fromAgent = true;
  const out = await askOwner(io, {
    key: deps.randomKey(),
    body,
    startedAt,
    deadline: startedAt + REQUEST_TIMEOUT_S * 1000 - REQUEST_STOP_EARLY_MS,
  });
  if (out.kind !== "decision") {
    await deps.update((s) => {
      s.requests = s.requests.filter((r) => r.n !== n);
      if (out.kind === "ended" && out.why === "released") s.released = [...(s.released ?? []), { key: out.key, toolUseId, call }].slice(-MAX_REQUEST_MARKS);
    });
    return null;
  }

  // THE TAKE. The terminal signs again, and D8 again (the watcher may have
  // taken the mark out of the link during a wait of up to 12 hours), right
  // before the decision is printed. When either says no, nothing is printed,
  // and the row closes as `terminal`: the server re-resolves the taken row,
  // so the page says the prompt was answered at the terminal, and never that
  // the owner's decision decided it (contract of 2026-11-26).
  const answer = out.answer;
  let refused = await anySign(io);
  await drop();
  if (refused) trace("answered-before-print", refused);
  else {
    const now = deps.link();
    if (!now || now.sessionId !== first.sessionId || !deps.remote(now)) {
      refused = "no-remote";
      trace("no-remote-at-answer");
    }
  }
  if (refused) {
    trace("close-terminal", await deps.action(first, out.key, { action: "close", by: "terminal" }));
    return null;
  }
  trace(answer.state === "allowed" ? "decided-allow" : "decided-deny", answer.scope === "session" ? "session" : "once");
  if (answer.state === "denied") return denyOutput(answer.note);
  return allowOutput(answer.scope === "session" && grant ? grant.apply : null);
}

// ---------------------------------------------------------------------------
// THE PRESENCE KEEPER (0.7.0, #973i).

/** A hook starts the keeper at most once in this time. */
export const KEEPER_RESPAWN_MS = 60_000;
/** How long `prompt` and `stop` wait for a keeper's link before they post. */
export const KEEPER_LINK_WAIT_MS = 8000;
/** How long the `start` of a NEW session waits for its monitor's link first: the monitor starts at the same time. */
export const KEEPER_START_WAIT_MS = 15_000;
/** The step of those waits. */
const KEEPER_STEP_MS = 500;
/**
 * The events that look for presence: never `tool` or `batch`, which run for
 * every tool call. The two other ends of a turn (0.8.2) look as `stop` does,
 * so their posts land too.
 */
const KEEPER_EVENTS = new Set(["start", "prompt", "stop", "failure", "interrupt"]);

/**
 * Wait until `deadline` (a time of `deps.now`) for a live link. Answers it,
 * or null. The clock ends the wait, not a count of steps (the review of
 * release 30): a slow read of the link is inside the bound, and the last
 * pause is cut to the time that is left, so the wait ends at most one link
 * read after the deadline.
 */
async function linkUntil(deps, deadline) {
  for (;;) {
    const link = deps.link();
    if (link) return link;
    const left = deadline - deps.now();
    if (left <= 0) return null;
    await deps.sleep(Math.min(KEEPER_STEP_MS, left));
  }
}

/**
 * KEEP THIS SESSION ON THE AGENTS PAGE (#973i). Until 0.7.0 presence lived only
 * in the monitor: an agent's TaskStop, a monitor that failed at launch, and a
 * session of the Agent SDK (no monitor at all) left the session off the page,
 * while its hooks still ran every turn and found no link. Now `start`, `prompt`
 * and `stop` start the presence keeper (`deps.spawnKeeper`, `watch.mjs --keep`)
 * when no live process holds the link, Claude Code runs, and the computer has
 * a credential (`deps.canRegister`: the keeper renews an access token that ran
 * out, a hook never does). A keeper that runs is not started again
 * (`deps.keeperAlive`), and a hook starts one at most once in
 * `KEEPER_RESPAWN_MS` (`keeperAt`, under the state's lock, so two hooks that
 * race start one). The `start` of a new session gives its monitor
 * `KEEPER_START_WAIT_MS` first; `prompt` and `stop` wait up to
 * `KEEPER_LINK_WAIT_MS` for the keeper's link, so their own post lands.
 *
 * A KEEPER THAT ANOTHER HOOK STARTED A MOMENT AGO (#1091i). On a resume
 * (`claude -p --continue`) the `start` hook starts the keeper and does not
 * wait (its own post needs no link), and the `prompt` hook runs about 50 ms
 * later, before the keeper has claimed `<CLAUDE_PID>.keeper.json`: no link,
 * no live keeper, and `keeperAt` inside `KEEPER_RESPAWN_MS`. Until 0.8.3 the
 * hook left there, and the prompt's `working` was lost on every resume (0 of
 * 7 in the live walk of release 29). Now a hook that finds a keeper started
 * less than `KEEPER_LINK_WAIT_MS` ago waits for its link until
 * `keeperAt + KEEPER_LINK_WAIT_MS`: the same bound as the hook that started
 * it, never a new full wait, so a keeper that never links costs each later
 * hook at most the rest of that window (the Interrupt hook is synchronous).
 * The CLOCK ends that wait (`linkUntil`; the review of release 30): the wait
 * for the state's lock (up to `HOOK_LOCK_WAIT_MS`, 3 s) and slow reads of the
 * link are inside the bound, so the hook leaves at most one link read after it.
 * Answers `started`, `running`, `starting` or null. Never throws past its
 * caller's catch.
 */
export async function ensureKeeper(event, input, deps) {
  if (!KEEPER_EVENTS.has(event) || !deps.spawnKeeper) return null;
  if (deps.link()) return null;
  if (deps.claudeAlive && !deps.claudeAlive()) return null;
  if (deps.canRegister && !deps.canRegister()) return null;
  if (event === "start" && input.source === "startup" && (await linkUntil(deps, deps.now() + KEEPER_START_WAIT_MS))) return null;
  const waitForLink = async (deadline = deps.now() + KEEPER_LINK_WAIT_MS) => {
    if (event !== "start") await linkUntil(deps, deadline);
  };
  if (deps.keeperAlive?.()) {
    await waitForLink();
    return "running";
  }
  /** The `keeperAt` of a keeper that a hook started inside `KEEPER_RESPAWN_MS`, read under the lock. */
  let startedAt = null;
  const due = await deps.update((s) => {
    // The clock UNDER the lock: its wait can be `HOOK_LOCK_WAIT_MS` (3 s),
    // and another hook can have written `keeperAt` meanwhile.
    const now = deps.now();
    if (s.keeperAt !== null && s.keeperAt !== undefined && now - s.keeperAt < KEEPER_RESPAWN_MS && now >= s.keeperAt) {
      startedAt = s.keeperAt;
      return false;
    }
    s.keeperAt = now;
    return true;
  });
  if (!due) {
    // The clock again AFTER the lock: the window ends at `keeperAt +
    // KEEPER_LINK_WAIT_MS`, whatever the lock and the state's write took.
    if (due === false && startedAt !== null && deps.now() - startedAt < KEEPER_LINK_WAIT_MS) {
      await waitForLink(startedAt + KEEPER_LINK_WAIT_MS);
      return "starting";
    }
    return null;
  }
  const pid = deps.spawnKeeper();
  deps.trace?.("keeper", pid ? "started" : "not-started");
  if (!pid) return null;
  await waitForLink();
  return "started";
}

// ---------------------------------------------------------------------------
// THE END OF THE SESSION (0.8.2, #1045i).

/**
 * The SessionEnd reasons at which Claude Code EXITS (its hooks reference):
 * `prompt_input_exit` (the person left at the prompt), `logout`, and `other`
 * (every other exit). NOT `clear` or `resume`: at those the same Claude Code
 * process goes on, and its watcher keeps the row (a `/clear` keeps the
 * monitor's own row, #997i). A reason that this code does not know ends
 * nothing. `hooks/hooks.json` names the same three as the SessionEnd matcher,
 * so Claude Code does not even start the hook for the others.
 */
const ROW_ENDING_REASONS = new Set(["prompt_input_exit", "logout", "other"]);

/** Does this SessionEnd end the session's row? Only for a reason at which Claude Code exits (`ROW_ENDING_REASONS`). */
export function sessionEndsRow(input) {
  return typeof input?.reason === "string" && ROW_ENDING_REASONS.has(input.reason);
}

/**
 * KEEP THE ROW THAT THIS PROCESS HOLDS (0.8.2, the review of #1045i): the live
 * link's session, origin and watcher go into the hooks' state (`row`, see
 * `hookStatePath` in `session-link.mjs`), where the watcher's exit does not
 * remove them. Claude Code stops the monitor about 1.4 s BEFORE it runs
 * SessionEnd, and the watcher removes its link on its way out, so the
 * SessionEnd hook found no link and ended nothing (walked on Claude Code
 * 2.1.346 and 2.1.334). A session start, a prompt and each end of a turn call
 * this with the link that they read; it takes the state's lock only when the
 * row changed (the first time, a keeper that took the link over, a new row).
 */
async function noteRow(deps, link) {
  if (!link || typeof link.sessionId !== "string" || typeof link.origin !== "string") return;
  const seen = deps.state()?.row;
  if (seen && seen.sessionId === link.sessionId && seen.origin === link.origin && seen.watcherPid === link.watcherPid) return;
  await deps.update((s) => {
    s.row = { sessionId: link.sessionId, origin: link.origin, watcherPid: link.watcherPid };
  });
}

/** The ender looks this often whether Claude Code and the watcher are gone. */
export const ENDER_STEP_MS = 250;
/**
 * The longest the ender waits for them: past Claude Code's own exit, and past
 * the keeper's guard (`KEEPER_TICK_MS`, 3 s) and the watcher's way out
 * (`END_TIMEOUT_MS`, 2 s), with room. A process that still runs then did not
 * exit, and nothing is marked.
 */
export const ENDER_WAIT_MS = 15_000;

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A target the ender can act on: a session id, an http(s) origin, and two process ids. */
function enderTargetOk(target) {
  if (!target || typeof target !== "object") return false;
  if (typeof target.sessionId !== "string" || !SESSION_ID_RE.test(target.sessionId)) return false;
  if (!Number.isSafeInteger(target.watcherPid) || target.watcherPid <= 0) return false;
  if (!Number.isSafeInteger(target.claudePid) || target.claudePid <= 0) return false;
  try {
    const url = new URL(String(target.origin));
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * MARK THE ROW OF A SESSION THAT EXITED (0.8.2, #1045i; option (b) of the
 * release 29 review). The SessionEnd hook starts this, detached (`hook.mjs
 * ender`), with the row of this Claude Code process: the live link (the
 * keeper's), else the row that a hook kept (`noteRow`; the monitor is stopped
 * BEFORE SessionEnd runs, and its link goes with it). It leaves at once: the
 * budget of a plugin's SessionEnd hooks is 1.5 s, and Claude Code waits for
 * it before it exits. The ender waits until Claude Code (`claudePid`) AND the
 * process that held the link (`watcherPid`, a monitor or the keeper) are gone,
 * at most `ENDER_WAIT_MS`: a watcher that still runs registers the row again
 * at its next connect, and a registration clears the mark. When either one
 * still runs at the deadline, Claude Code did not exit (a reason that this
 * code reads wrong), and nothing is marked. THEN, BEFORE EACH TRY, it looks
 * for a live link of ANY process that names the session (`deps.linked`,
 * `sessionLinked` in `session-link.mjs`): `claude --continue` started at the
 * exit registers the SAME row (`sessionClientId`), and a mark after that
 * registration would stand on a live session. With one, nothing is marked
 * (`ender relinked`). Else it sends `POST /api/sessions/<id>/end` with the
 * watcher's credential (`deps.mark`). One more try after a status that a
 * later try can fix; a 404 (no such row, another credential registered it,
 * or a server from before release 29, which has no such door) is the end.
 * Resolves to the last status, or null when nothing more was sent. Never
 * throws. Silent: a closed-word trace only.
 *
 * WHAT THE MARK DOES (`markSessionEnded` on the server): NOTHING IS DELETED.
 * The row, its Agents page thread and any owner message that it did not read
 * stay for the day after its last sign of life, as before 0.8.2. The marked
 * session is not live, `sessionStanding` reads it as `ended`, so a form press
 * on a card of this session says that the press is kept on the card
 * (#1039i), and the Agents page lists it under Quiet with "Claude Code
 * exited.". A registration of the same session (a resume) CLEARS the mark,
 * and nothing else does, so a race with a resume costs nothing: a resume that
 * registers after the mark clears it, and the look above keeps a mark from
 * landing after a resume whose link is there. A resume whose registration
 * reaches the server in the moment between the look and the mark, before its
 * link is written, registers ONCE more `RESUME_SETTLE_MS` (12 s) later
 * (`Presence.settleLater` in `watch.mjs`, for a registration that came back
 * to an old row). This request stops at `POST_TIMEOUT_MS` (10 s), so its mark
 * has landed by then, and that registration clears it: such a resume reads as
 * ended for at most 12 s. Nothing is lost. THE RULE "THE ROW OUTLIVES THE
 * WATCHER" holds again in full: no part
 * of the plugin deletes a row (the review of release 29 took the delete back,
 * because it took the thread and an unread owner message seconds after an
 * exit).
 *
 * THE TURN END THAT THE EXIT TOOK (0.8.3, #1087i): `target.turnEnded`, the
 * words that the SessionEnd hook found in the transcript for a turn end that
 * no hook posted (`exitTurnEnd`), goes as `turn_ended` with unknown counts
 * (`background: null`), with one more try after a status that a later try
 * can fix (`postTurnEnded`), always BEFORE the mark. NO RETRY once a chained
 * resume links (the review of release 30): `claude -p a; claude -p --continue
 * b` starts run b while the retry of run a waits its 2 s, run b's prompt
 * posts `working`, and a retry after it would add run a's words as a second
 * entry and read run b as ended while it works. So before the retry the
 * ender looks for a live link of ANOTHER Claude Code process that names the
 * session (`deps.linked(sessionId, claudePid)`, which passes over this
 * process's own link: its keeper outlives it by up to one guard tick). With
 * one, the retry does not go (`turn-ended-dropped`). WHEN depends on the kind:
 * - A NORMAL END (the Stop hook that the exit killed) goes AT ONCE, before
 *   the wait: the Stop hook is dead by then, and no resume can have said
 *   `working` yet. After the wait a chained `claude -p --continue` (started
 *   at the exit) holds the same row with a live link, and a post gated on
 *   that link lost the last words of every run of a chain but the last
 *   (walked: 2 of 3).
 * - AN API ERROR (`target.turnFailed`) goes AFTER the wait, because a
 *   StopFailure hook can still be at work beside SessionEnd: the ender looks
 *   at the hooks' state again first (`deps.posted`, `endPostedAt` against the
 *   turn's time `target.turnAt`), and a turn end that landed in the meantime
 *   is not posted again (`ender turn-end-landed`). Not while a live link
 *   names the session (a resume): its `working` must stay the last word.
 *
 * @param {{ sessionId: string, origin: string, watcherPid: number, claudePid: number, turnEnded?: unknown, turnAt?: unknown, turnFailed?: unknown }} target
 * @param {{ now: () => number, sleep: (ms: number) => Promise<void>, alive: (pid: number) => boolean, mark: (link: { sessionId: string, origin: string }) => Promise<number>, linked: (sessionId: string, except?: number) => boolean, request?: (link: { sessionId: string, origin: string }, body: Record<string, unknown>) => Promise<{ status: number }>, posted?: (at: number | null) => boolean, trace?: (...words: unknown[]) => void }} deps
 */
export async function runEnder(target, deps) {
  try {
    if (!enderTargetOk(target)) {
      deps.trace?.("ender", "bad-target");
      return null;
    }
    const link = { sessionId: target.sessionId.toLowerCase(), origin: target.origin };
    const words = deps.request ? enderTurnEnd(target.turnEnded) : null;
    const failed = target.turnFailed === true;
    // The look before a RETRY of the turn end (the review of release 30): a
    // live link of ANOTHER Claude Code process that names the session is a
    // chained resume, and its prompt can have posted `working`. The link of
    // this process (`target.claudePid`) is passed over: its keeper outlives it
    // by up to one guard tick, and is no resume.
    const mayRetry = () => !deps.linked(link.sessionId, target.claudePid);
    if (words && !failed) await postTurnEnded(deps, link, words, null, mayRetry);
    const deadline = deps.now() + ENDER_WAIT_MS;
    while (deps.alive(target.claudePid) || deps.alive(target.watcherPid)) {
      if (deps.now() >= deadline) {
        deps.trace?.("ender", "kept");
        return null;
      }
      await deps.sleep(ENDER_STEP_MS);
    }
    if (words && failed && !deps.linked(link.sessionId)) {
      const at = Number.isSafeInteger(target.turnAt) ? target.turnAt : null;
      if (deps.posted?.(at)) deps.trace?.("ender", "turn-end-landed");
      else await postTurnEnded(deps, link, words, null, mayRetry);
    }
    /** One try, unless a live link names the session now: then null. */
    const tryMark = async () => {
      if (deps.linked(link.sessionId)) {
        deps.trace?.("ender", "relinked");
        return null;
      }
      return deps.mark(link);
    };
    let status = await tryMark();
    if (status !== null && transientStatus(status)) {
      await deps.sleep(TURN_ENDED_RETRY_MS);
      status = await tryMark();
    }
    if (status !== null) deps.trace?.("ender", status);
    return status;
  } catch (err) {
    try {
      deps.trace?.("ender-threw", err instanceof Error ? err.name : "error");
    } catch {
      // The trace is best effort.
    }
    return null;
  }
}

/**
 * The words of a turn end that the ender may post, from its job: `{}` (a turn
 * end with no words) or `{ lastMessage }` (a text that is not blank, cut to
 * `MAX_SENT_CHARS`). Anything else, a missing job included, is null: no post.
 */
export function enderTurnEnd(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length === 0) return {};
  if (keys.length !== 1 || typeof value.lastMessage !== "string" || !value.lastMessage.trim()) return null;
  return { lastMessage: clipText(value.lastMessage) };
}

/**
 * The `stop_reason` values of a main-thread assistant message that ends the
 * turn. `tool_use` goes on to a tool; a missing reason is a message that is
 * not whole. Anything else is not read as an end.
 */
const TURN_END_REASONS = new Set(["end_turn", "stop_sequence", "refusal"]);

/**
 * THE LAST TURN OF A TRANSCRIPT, IF IT ENDED (0.8.3, #1087i). `lines` are the
 * transcript's last lines (`tail`: the first one, cut, does not parse and is
 * passed over). From the end, the first main-thread record (not `isSidechain`)
 * of the type `user` or `assistant` decides:
 * - `user` (a prompt, or a tool's answer that the model did not read yet):
 *   the turn did not end. Null.
 * - an `assistant` error line (the `<synthetic>` model, `isApiErrorMessage`):
 *   the turn ended on an API error. `{ failed: true, error, text: null, at }`,
 *   where `error` is the line's `error` type (the word that StopFailure gets
 *   too, `failureSentence`). Its text is the API's own words, which never go
 *   (#1068i).
 * - an `assistant` message whose `stop_reason` ends the turn
 *   (`TURN_END_REASONS`): `{ failed: false, text, at }`, where `text` is the
 *   LAST text block of that message, or null with none. Claude Code writes
 *   one record for each block (a thinking block, then each text block), all
 *   with one `message.id` and the same `stop_reason`, and its Stop hook's
 *   `last_assistant_message` is that last text block (walked on 2.1.346: a
 *   thinking block and two text blocks gave the Stop hook the second text
 *   only), so a turn end that lands twice has the same words.
 * - any other `assistant` record (a tool call, a message that is not whole):
 *   null.
 * `at` is that record's `timestamp` in ms, or null. Never throws.
 *
 * @param {string[]} lines
 * @returns {{ failed: boolean, error?: unknown, text: string | null, at: number | null } | null}
 */
export function endedTurnOf(lines) {
  let found = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    // Most lines after a turn's end are attachments and system lines: parse only a candidate.
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!record || typeof record !== "object" || record.isSidechain === true) continue;
    if (record.type !== "user" && record.type !== "assistant") continue;
    if (record.type === "user") break;
    const message = record.message;
    if (!message || typeof message !== "object") break;
    if (found === null) {
      const stamp = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : Number.NaN;
      const at = Number.isFinite(stamp) ? stamp : null;
      if (message.model === "<synthetic>" || record.isApiErrorMessage === true) return { failed: true, error: record.error, text: null, at };
      if (!TURN_END_REASONS.has(message.stop_reason)) return null;
      found = { id: typeof message.id === "string" ? message.id : null, at };
    } else if (found.id === null || message.id !== found.id) {
      break;
    }
    // The newest text block of the message is its last words.
    const blocks = Array.isArray(message.content) ? message.content : [];
    for (let b = blocks.length - 1; b >= 0; b -= 1) {
      const block = blocks[b];
      if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) return { failed: false, text: block.text, at: found.at };
    }
    if (found.id === null) break;
  }
  return found === null ? null : { failed: false, text: null, at: found.at };
}

/**
 * Did a turn end at or after `at` land? `endPostedAt` is the start of the last
 * turn end whose `turn_ended` landed (`runHook`); a hook starts after the
 * transcript line of its turn's end. With no time to compare, a landed turn
 * end counts.
 */
export function turnEndLanded(endPostedAt, at) {
  return Number.isSafeInteger(endPostedAt) && (at === null || endPostedAt >= at);
}

/**
 * The SessionStart sources after which the hooks' state holds nothing of the
 * session that starts (the hooks reference, read 2026-12-13): a new session
 * (`startup`), a resume (`resume`: `--continue`, `--resume`, `/resume`) and a
 * fork (`fork`: `--fork-session`, `/fork`, `/branch`, a conversation moved to
 * the background). Not `clear` or `compact`: the same session goes on.
 */
const NEW_SESSION_SOURCES = new Set(["startup", "resume", "fork"]);

/**
 * THE FLOOR OF THE TURN ENDS of a new session (0.8.3, #1087i): the
 * `endPostedAt` that its start writes. The floor keeps out only the turn ends
 * of an OLDER process: an interactive `claude --continue` that exits with no
 * new turn finds the run before's last turn in the transcript, and must not
 * post it again. So it comes from the transcript, never from the hook's
 * clock: Claude Code does not wait for the async SessionStart hook before it
 * calls the API, and on a loaded computer a fast reply's line can be older
 * than the hook's start (the review of release 30). The floor is:
 * - null for `startup`: a new session's transcript holds no older turn, and
 *   a turn end that is in it already is this process's own.
 * - for `resume` and `fork`, the `at` of the last turn end that
 *   `endedTurnOf` finds at the transcript's end now (`deps.tail`), or null
 *   when the last turn did not end (the exit reads that tail in the same way).
 *   A turn end line with no time, or no transcript, gives the hook's clock:
 *   such a line never counts as new.
 * KNOWN LIMIT: a resume whose whole first turn is in the transcript before
 * this hook reads it takes that turn as the floor, and its exit posts no turn
 * end. Nothing in the transcript tells the two processes apart (a time from
 * this hook comes later still). Never throws past its caller's catch.
 *
 * @param {unknown} source
 * @param {string | null} transcript
 * @param {{ tail?: (file: string) => string }} deps
 * @param {number} startedAt
 * @returns {number | null}
 */
function turnEndFloor(source, transcript, deps, startedAt) {
  if (source === "startup") return null;
  if (!transcript || typeof deps.tail !== "function") return startedAt;
  const ended = endedTurnOf(String(deps.tail(transcript) ?? "").split("\n"));
  if (!ended) return null;
  return ended.at ?? startedAt;
}

/**
 * THE TURN END THAT A HEADLESS EXIT TOOK (0.8.3, #1087i). In `claude -p`,
 * Claude Code starts the async Stop hook at the end of the turn and kills it
 * about 20 ms later at its teardown, before node can even start (walked on
 * Claude Code 2.1.346: the shell line of a Stop hook got SIGTERM 19 ms after
 * it began; the hooks reference: "Claude Code kills any async hook still
 * running at teardown"). The StopFailure hook of an API error is lost in the
 * same way in some runs, and lands in others (two walks with a 400). So no
 * `turn_ended` went, the row stayed Working, and the turn's last words were
 * lost. The SessionEnd hook is synchronous and runs at that exit, so it reads
 * the transcript's end (`endedTurnOf`) and hands the ender a turn end that no
 * hook posted: one whose last line is newer than `endPostedAt`
 * (`turnEndLanded`; a later turn that a Stop hook's block continued is newer
 * too). The words are the hook's: the last message under
 * `PASSERJACK_SHARE_LAST_MESSAGE`, and for an API error the closed sentence of
 * the line's `error` type (`failureSentence`). The ender posts a normal end
 * at once and an API error's after a second look at the state (`runEnder`),
 * because a StopFailure hook can still be at work beside SessionEnd. A turn
 * end that lands twice with the same words is one entry on the server
 * (`turnAlreadyEnded`). Answers `{ words, at, failed }` (`at`, the time of the
 * turn's last line, or null; `failed`, an API error), or null when the last
 * turn did not end or its end landed. Never throws.
 *
 * @param {{ endPostedAt?: number | null } | null} state
 * @param {string} tailText
 * @param {Record<string, string | undefined>} env
 * @returns {{ words: { lastMessage?: string }, at: number | null, failed: boolean } | null}
 */
export function exitTurnEnd(state, tailText, env) {
  if (typeof tailText !== "string" || !tailText) return null;
  const ended = endedTurnOf(tailText.split("\n"));
  if (!ended || turnEndLanded(state?.endPostedAt, ended.at)) return null;
  if (ended.failed) return { words: { lastMessage: failureSentence(ended.error) }, at: ended.at, failed: true };
  return { words: wordsShared(env) && ended.text ? { lastMessage: clipText(ended.text) } : {}, at: ended.at, failed: false };
}

// ---------------------------------------------------------------------------
// THE PROGRESS NOTES (0.7.0, #974i).

/** `PASSERJACK_SHARE_LAST_MESSAGE` is exactly `0`: the session's words stay on this computer. */
function wordsShared(env) {
  return env.PASSERJACK_SHARE_LAST_MESSAGE !== "0";
}

/**
 * The text blocks of the transcript lines in `jsonl` that are progress notes:
 * a main-thread assistant record (not `isSidechain`, not the `<synthetic>`
 * model of an error line) whose message stopped for a tool call
 * (`stop_reason` `tool_use`), with a text block that is not blank. Claude Code
 * writes one block for each record (read off 2.1.336 transcripts, 2026-12-07).
 * The turn's last text stops with `end_turn` and is `turn_ended`'s.
 *
 * @param {string[]} lines
 * @returns {string[]}
 */
export function progressBlocks(lines) {
  const out = [];
  for (const line of lines) {
    // Most lines are tool results: the parse is only for an assistant's text.
    if (!line.includes('"assistant"') || !line.includes('"text"')) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!record || record.type !== "assistant" || record.isSidechain === true) continue;
    const message = record.message;
    if (!message || message.stop_reason !== "tool_use" || message.model === "<synthetic>" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) out.push(block.text.trim());
    }
  }
  return out;
}

/**
 * The transcript's progress mark at a turn's start (`start`, `prompt`): where
 * the next notes begin. A mark of another transcript (a `/clear`), a file that
 * shrank, or no mark at all starts at the file's end, never at 0: a resume or
 * a plugin reload must not send the whole transcript.
 */
async function markProgress(deps, transcript) {
  if (!wordsShared(deps.env) || !transcript || !deps.size) return;
  const size = deps.size(transcript);
  if (size === null) return;
  await deps.update((s) => {
    const mark = s.progress;
    if (!mark || mark.path !== transcript || size < mark.at) s.progress = { path: transcript, at: size };
  });
}

/**
 * SEND THE TURN'S WORDS BETWEEN ITS TOOL CALLS (`batch`, `stop`). The range from
 * the mark to the transcript's last whole line is taken under the state's lock
 * (`deps.readProgress`, a synchronous read in chunks with no cap: a range holds
 * megabytes of tool results, and a cut would drop notes in silence), and the
 * mark moves to its end before anything is posted, so two hooks never send one
 * block twice and a failed post is not tried again (an older server answers
 * 400). The blocks of one range go as ONE post, joined by a blank line. With
 * no link the range is still taken: the notes of a session that nothing
 * registers are not sent later out of their turn.
 *
 * @param {{ env: Record<string, string | undefined>, link: () => any, update: Function, readProgress?: (file: string, from: number) => { lines: string[], end: number } | null, request?: Function, trace?: Function }} deps
 */
export async function runProgress(deps, transcript = null) {
  if (!wordsShared(deps.env) || !deps.readProgress) return null;
  // Most batches find nothing new: they leave before the lock, and write nothing.
  const seen = deps.state()?.progress ?? null;
  const file = transcript ?? seen?.path ?? null;
  if (!file || (seen?.path === file && deps.size && deps.size(file) === seen.at)) return null;
  const blocks = await deps.update((s) => {
    const mark = s.progress;
    const file = transcript ?? mark?.path ?? null;
    if (!file) return null;
    if (!mark || mark.path !== file) {
      // A transcript that this state never marked: start at its end.
      const size = deps.size ? deps.size(file) : null;
      if (size !== null) s.progress = { path: file, at: size };
      return null;
    }
    const read = deps.readProgress(file, mark.at);
    if (!read) return null;
    s.progress = { path: file, at: read.end };
    return progressBlocks(read.lines);
  });
  if (!blocks?.length) return null;
  const link = deps.link();
  if (!link || !deps.request) return null;
  const { status } = await deps.request(link, { state: "progress", text: clipText(blocks.join("\n\n")) });
  deps.trace?.("progress", status);
  return status;
}

/** The turn's last message as a field, or no field: nothing to say, or `PASSERJACK_SHARE_LAST_MESSAGE` is exactly `0`. */
function lastMessageOf(input, env) {
  const text = input.last_assistant_message;
  return env.PASSERJACK_SHARE_LAST_MESSAGE !== "0" && typeof text === "string" && text.trim() ? { lastMessage: clipText(text) } : {};
}

/**
 * The events whose hook ends a turn (0.8.2, #1068i): `stop` (Stop),
 * `failure` (StopFailure, Claude Code 2.1.78 and later: the turn ended on an
 * API error) and `interrupt` (Interrupt, 2.1.335 and later: Esc, a denial, a
 * rewind, another session's stop). Claude Code fires exactly one of them for
 * a turn (its hooks reference: Stop "does not run if the stoppage occurred due
 * to a user interrupt", and StopFailure "runs instead of Stop").
 */
export const TURN_END_EVENTS = new Set(["stop", "failure", "interrupt"]);

/** The sentence of a StopFailure whose error type has none of its own. */
export const STOP_FAILURE_SENTENCE = "Stopped: an API error.";

/**
 * THE WORDS OF A TURN THAT AN API ERROR ENDED (0.8.2, #1068i): ONE CLOSED
 * SENTENCE FOR EACH ERROR TYPE, never the API's own words. StopFailure's
 * `last_assistant_message` is the error string itself ("API Error: Rate limit
 * reached"), and `error_details` is free text ("429 Too Many Requests"), so
 * neither is ever sent. THE LEAD'S READING of #1068i ("post it as the turn's
 * words or a fixed sentence, by the owner's word"): a fixed sentence by the
 * type, the lead's two ("Stopped: a usage or rate limit.", "Stopped: an API
 * error.") and three more of the builder's for the types that ask the person
 * for something other than a wait. The types are the hooks reference's list.
 */
const STOP_FAILURE_WORDS = Object.freeze({
  rate_limit: "Stopped: a usage or rate limit.",
  authentication_failed: "Stopped: a sign-in error of Claude Code.",
  oauth_org_not_allowed: "Stopped: a sign-in error of Claude Code.",
  cloud_credential_error: "Stopped: a sign-in error of Claude Code.",
  billing_error: "Stopped: a billing or account error.",
  account_on_hold: "Stopped: a billing or account error.",
  server_error: "Stopped: an API server error.",
});

/** The closed sentence of a StopFailure's `error` type (`STOP_FAILURE_WORDS`), else `STOP_FAILURE_SENTENCE`. */
export function failureSentence(error) {
  return typeof error === "string" && Object.hasOwn(STOP_FAILURE_WORDS, error) ? STOP_FAILURE_WORDS[error] : STOP_FAILURE_SENTENCE;
}

/**
 * The words of a turn's end, as a field or none: a Stop's last message (the
 * session's own words, under `PASSERJACK_SHARE_LAST_MESSAGE`); a StopFailure's
 * closed sentence, which is a fact of the plugin and not the session's words,
 * so it goes with the switch off too (THE BUILDER'S READING); an interrupt's
 * none (#1068i: "for `Interrupt` post no words").
 */
function turnEndWords(event, input, env) {
  if (event === "failure") return { lastMessage: failureSentence(input.error) };
  if (event === "interrupt") return {};
  return lastMessageOf(input, env);
}

/**
 * THE TURN'S WORDS (`turn_ended`, 0.6.0; section 5.6 of
 * `docs/plans/2026-12-03-agents-like-being-there/index.html`). The state word
 * closes nothing on the server, so it goes at each turn end. One retry on a
 * status that a later try can fix. An older server answers 400, and that is
 * not tried again. With `mayRetry` (the ender, `runEnder`), the retry goes
 * only when it answers true at the end of the pause. Each drop has a trace
 * word, so a live check can count them. Resolves to the last status.
 *
 * @param {(() => boolean) | null} [mayRetry]
 */
async function postTurnEnded(deps, link, words, background, mayRetry = null) {
  const trace = deps.trace ?? (() => {});
  const post = async () => {
    const { status } = await deps.request(link, { state: "turn_ended", ...words, background });
    trace("turn-ended", status);
    return status;
  };
  let status = await post();
  if (transientStatus(status)) {
    await deps.sleep(TURN_ENDED_RETRY_MS);
    if (!mayRetry || mayRetry()) status = await post();
  }
  if (status < 200 || status >= 300) trace("turn-ended-dropped");
  return status;
}

/**
 * DID THE TURN GO ON AFTER ITS STOP? (0.8.1, the review of #1059i.) A Stop
 * hook that blocks (`/goal`'s "not yet met"; Claude Code's `/goal` page, read
 * on 2026-12-11: "Claude keeps working and takes the reason as guidance for
 * the next turn")
 * continues the turn with no UserPromptSubmit, so no prompt hook posts
 * `working`. A tool batch of the MAIN agent whose hook started after the Stop
 * hook started (`endedAt`) proves it, and posts `machine_turn` once (it closes
 * no ask). A batch of a subagent or a background agent carries `agent_id`
 * (Claude Code's hooks reference, "common input fields") and proves nothing
 * about the main turn. The ended turn's own last batch started before the
 * Stop, so it never takes the mark. The mark is taken under the state's lock,
 * so two batches post once. Resolves to `machine_turn` when posted, else null.
 */
async function turnWentOn(input, deps, startedAt) {
  if (fromAgent(input)) return null;
  const seen = deps.state()?.endedAt;
  if (typeof seen !== "number" || startedAt <= seen) return null;
  const taken = await deps.update((s) => {
    if (typeof s.endedAt !== "number" || startedAt <= s.endedAt) return false;
    s.endedAt = null;
    return true;
  });
  if (taken !== true) return null;
  const link = deps.link();
  if (!link) return null;
  return (await deps.post(link, { state: "machine_turn" })) ? "machine_turn" : null;
}

/**
 * A RELEASED PROMPT (the owner pressed "Show it in Claude Code") has no process
 * any more: its hook had to leave, so that Claude Code draws the dialog. Its
 * call's end says that the dialog got its answer, and this posts it, so the
 * page stops saying that the session asks. Without it the row stays open for
 * as long as the agents of the session work (walked, 2026-12-03). One exact
 * row: `working` would close the prompt of each other agent too. `calls`: the
 * calls that ended, by id, else by name and input; null is each of them (a Stop
 * with no live agent). One try: the next `idle` or `working` says it too.
 */
async function releasedAnswered(deps, calls) {
  if (!deps.state()?.released?.length) return;
  const ended = await deps.update((s) => {
    const out = [];
    const take = (found) => {
      if (!found) return;
      s.released = s.released.filter((r) => r !== found);
      out.push(found.key);
    };
    if (calls === null) for (const r of [...s.released]) take(r);
    else for (const { id, call } of calls) take(s.released.find((r) => id && r.toolUseId === id) ?? s.released.find((r) => !r.toolUseId && call && r.call === call));
    return out;
  });
  const link = ended?.length ? deps.link() : null;
  for (const key of link ? ended : []) deps.trace?.("close-released", await deps.action(link, key, { action: "close", by: "terminal" }, { timeoutMs: CLOSE_TIMEOUT_MS }));
}

/** Did a background agent or a subagent ask? Its PermissionRequest carries `agent_id` (walked, 8 of 8). */
function fromAgent(input) {
  return typeof input.agent_id === "string" && input.agent_id !== "";
}

// ---------------------------------------------------------------------------
// A QUESTION OF CLAUDE CODE (`AskUserQuestion`, 0.6.0; section 5.2 of
// `docs/plans/2026-12-03-agents-like-being-there/index.html`). Five processes
// touch one question, and the hooks' state says which one posts its close:
//   pretool   PreToolUse: the call's id and digest (PermissionRequest has no id).
//   request   PermissionRequest: the row, the wait, the print.
//   tool      PostToolUse: what Claude Code reports.
//   batch     PostToolBatch: a question call that ended with no PostToolUse.
//   the flush, in each hook: what a process that is gone could not post.
// ONE OWNER AT A TIME, by one write under the state's lock. Until `handed` is
// in the entry, the request hook posts the close, and each other process only
// writes an outcome. From `handed` on, the process that sees the call's end
// posts it. The request hook writes `handed` only when there is no outcome, so
// an answer is never printed over an answer in Claude Code and then called
// "used". The door is idempotent, so a double post changes nothing.

/** A question's entry whose end no process saw yet. */
function openQuestion(r) {
  return Boolean(r.ask && !r.outcome && !r.posted);
}

function structured(word) {
  return STRUCTURED_OUTCOMES.includes(word);
}

/** The id of a tool call in the shape that the hooks' state keeps, or null. */
function callId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

/** Take a question's entry out of the state, with its call. */
function dropQuestion(s, n) {
  const entry = s.requests.find((r) => r.n === n);
  s.requests = s.requests.filter((r) => r.n !== n);
  s.calls = (s.calls ?? []).filter((c) => c.n !== n && c.id !== entry?.toolUseId);
}

/**
 * Change the hooks' state with the question entries tidied first: each write
 * of a question's hook takes out what has no reader any more.
 *   - A close with a weak word stays `POSTED_KEPT_MS`, for a later proof. One
 *     with a `gone` word stays to the next typed prompt: its dialog can still be
 *     open, and the answer in Claude Code then resolves the row.
 *   - A printed answer that Claude Code never reported goes after the same time:
 *     the server's sweep then says so.
 *   - An outcome that no post could bring goes after `UNPOSTED_KEPT_MS`.
 */
function updateQuestions(deps, fn, options) {
  return deps.update((s) => {
    const now = deps.now();
    for (const r of [...s.requests]) {
      if (!r.ask) continue;
      const old = r.posted
        ? OUTCOME_BY[r.posted.word] !== "gone" && now - r.posted.at > POSTED_KEPT_MS
        : r.outcome
          ? now - r.outcome.at > UNPOSTED_KEPT_MS
          : r.handed && now - r.handed.at > POSTED_KEPT_MS;
      if (old) dropQuestion(s, r.n);
    }
    return fn(s, now);
  }, options);
}

/**
 * A typed prompt, a session start that is not a compaction, or a Stop with no
 * live background agent: no prompt of the session is up. A permission prompt's
 * entry goes, and its hook reads that as an answer at the terminal. A
 * QUESTION's entry stays, because its hook has a better word to say: it gets
 * `unseen` when nobody wrote an outcome. One that was printed stays with its
 * reader, the PostToolUse.
 */
function endRequests(s, deps) {
  s.requests = s.requests.filter((r) => r.ask && !(r.posted && OUTCOME_BY[r.posted.word] === "gone"));
  for (const r of s.requests) {
    if (openQuestion(r) && !r.handed) r.outcome = { word: "unseen", picks: null, at: deps.now() };
  }
  s.calls = (s.calls ?? []).filter((c) => c.n !== null);
}

/**
 * The entry of a finished question call: by its id, else the oldest one with
 * its digest, no id and no proof yet. An entry with another id is never taken,
 * so an answer to one question never closes the card of another.
 */
function questionOf(s, id, call) {
  const asks = (s?.requests ?? []).filter((r) => r.ask);
  const own = id ? asks.find((r) => r.toolUseId === id) : null;
  return own ?? asks.find((r) => !r.toolUseId && call && r.call === call && !structured(r.outcome?.word)) ?? null;
}

/** `PreToolUse` of a question: the one event that gives its `tool_use_id` while the dialog is up. */
async function questionCalled(input, deps, startedAt) {
  const id = callId(input.tool_use_id);
  const call = input.tool_name === ASK_TOOL && id ? callDigestOf(deps, ASK_TOOL, input.tool_input) : null;
  // No watcher: the request hook takes no part, so nobody would read the call.
  if (!call || !deps.link()) return;
  const kept = await updateQuestions(deps, (s) => {
    const calls = (s.calls ??= []);
    if (calls.some((c) => c.id === id)) return true;
    if (calls.length >= MAX_REQUEST_MARKS) return false;
    calls.push({ id, call, at: startedAt, n: null });
    return true;
  });
  // The request hook then has the transcript's id, or the digest alone.
  if (kept === false) deps.trace?.("calls-full");
}

/**
 * Give entry `n` the id of its call: the oldest call with ITS digest that no
 * entry holds and that did not end (`ended(id)`). It never takes a call with
 * another digest.
 */
function claimCall(s, n, ended) {
  const mine = s.requests.find((r) => r.n === n);
  if (!mine || mine.toolUseId || !mine.call) return;
  const free = (s.calls ?? []).find((c) => c.n === null && c.call === mine.call && !s.requests.some((r) => r.toolUseId === c.id) && !ended(c.id));
  if (!free) return;
  free.n = n;
  mine.toolUseId = free.id;
}

/**
 * Post the close of one question entry, and settle the entry by the answer. A
 * close with no answer leaves the outcome in the state, and the next hook posts
 * it (the flush). After a weak word the entry stays (`posted`). When a
 * PostToolUse wrote its proof while the weak word was on its way, that goes
 * next: its process left the post to this one.
 *
 * @returns {Promise<boolean>} The server has the outcome.
 */
async function closeQuestion(deps, link, entry, { timeoutMs = CLOSE_TIMEOUT_MS, retry = true, lock = undefined } = {}) {
  const trace = deps.trace ?? (() => {});
  const post = async ({ key, outcome, handed }) => {
    const status = Number(await deps.action(link, key, askClose(outcome, handed?.decisionId ?? null), { timeoutMs })) || 0;
    trace(`close-${outcome.word}`, status);
    return status;
  };
  let next = entry;
  while (next) {
    const sent = next;
    let status = await post(sent);
    if (retry && status !== 0 && transientStatus(status)) {
      await deps.sleep(CLOSE_RETRY_MS);
      status = await post(sent);
    }
    if (transientStatus(status)) return false;
    const { word } = sent.outcome;
    next = await updateQuestions(
      deps,
      (s, now) => {
        const mine = s.requests.find((r) => r.n === sent.n);
        if (!mine) return null;
        if (!structured(word) && structured(mine.outcome?.word)) return structuredClone(mine);
        if (WEAK_OUTCOMES.includes(word) || OUTCOME_BY[word] === "gone") mine.posted = { word, at: now };
        else dropQuestion(s, sent.n);
        return null;
      },
      lock,
    );
  }
  return true;
}

/**
 * THE FLUSH: post what a question's entry holds when the process that owned
 * its close is gone. An entry with no outcome gets `unseen`. One whose answer
 * was printed waits for its PostToolUse. An entry with no key has no row.
 * `minAge` leaves an outcome alone that its own process can still be posting.
 * One try for each, side by side: a typed prompt waits for this.
 */
async function flushQuestions(deps, minAge = 0) {
  if (!deps.state()?.requests?.some((r) => r.ask)) return;
  const due = await updateQuestions(deps, (s, now) => {
    const out = [];
    for (const r of s.requests.filter((q) => q.ask && !q.posted && !(deps.alive && deps.alive(q.pid)))) {
      if (!r.outcome && r.handed) continue;
      r.outcome ??= { word: "unseen", picks: null, at: now - minAge };
      if (!r.key) dropQuestion(s, r.n);
      else if (now - r.outcome.at >= minAge) out.push(structuredClone(r));
    }
    return out;
  });
  const link = due?.length ? deps.link() : null;
  if (!link) return;
  await Promise.all(due.map((entry) => closeQuestion(deps, link, entry, { retry: false })));
}

/** The first answer that a version of Claude Code refused turns the answers off for it, unless the version was walked. */
async function answersRefused(deps) {
  const version = deps.claudeSession?.()?.version ?? null;
  if (!version || claudeWalked(version) || !deps.addAnswersOff) return;
  deps.trace?.("answers-off", await deps.addAnswersOff(version));
}

/**
 * PostToolUse OF A QUESTION. It writes the outcome into the entry under the
 * lock, always, and first: PostToolBatch comes 10 to 100 ms later and must see
 * it. It posts by itself when the answer was printed, when a weak word went
 * already, or when the request hook is gone. Else the request hook posts it at
 * its next tick. A twin closes at its PostToolBatch only.
 *
 * @returns {Promise<boolean>} This call has a question entry.
 */
async function questionReported(input, deps) {
  // A PostToolUseFailure has no answer: PostToolBatch closes that call.
  if (!Object.hasOwn(input, "tool_response")) return false;
  const id = callId(input.tool_use_id);
  const call = callDigestOf(deps, ASK_TOOL, input.tool_input);
  const found = await updateQuestions(deps, (s, now) => {
    s.calls = (s.calls ?? []).filter((c) => c.id !== id);
    const entry = questionOf(s, id, call);
    if (!entry) return null;
    if (entry.twin || structured(entry.outcome?.word)) return {};
    const outcome = { ...reportedOutcome({ toolInput: input.tool_input, response: input.tool_response, handed: entry.handed ?? null, sha256: deps.digest }), at: now };
    // After a weak close, only a proof goes.
    if (entry.posted && !structured(outcome.word)) return {};
    entry.toolUseId ??= id;
    entry.outcome = outcome;
    const mine = entry.handed || entry.posted || (deps.alive && !deps.alive(entry.pid));
    return mine && entry.key ? { post: structuredClone(entry) } : {};
  });
  if (!found) return false;
  const link = found.post ? deps.link() : null;
  if (link) await closeQuestion(deps, link, found.post);
  if (found.post?.outcome.word === "rejected") await answersRefused(deps);
  return true;
}

/**
 * PostToolBatch: a question call of the batch whose entry has no outcome ended
 * with no PostToolUse. That is "Chat about this" or another hook's deny, and
 * after a print it is a refusal of the printed answer. Its own payload cannot
 * say which calls were answered (`tool_response` is prose, also for an answer),
 * so it first waits for the outcome that PostToolUse writes. `rejected` waits
 * longer, because nothing replaces it.
 *
 * TWINS: two equal questions of one message were open at the same time, and no
 * event says which dialog a hook belongs to. Both close here, when the batch
 * lists both calls, as `unseen`.
 */
async function questionBatch(input, deps) {
  const asks = (Array.isArray(input.tool_calls) ? input.tool_calls : [])
    .filter((c) => c?.tool_name === ASK_TOOL)
    .map((c) => ({ id: callId(c.tool_use_id), call: callDigestOf(deps, ASK_TOOL, c.tool_input) }));
  if (asks.length) {
    const entryOf = ({ id, call }) => questionOf(deps.state(), id, call);
    await outcomeWithin(deps, BATCH_SETTLE_MS, () => asks.every((ask) => {
      const entry = entryOf(ask);
      return !entry || entry.twin || entry.outcome || entry.posted;
    }));
    const due = await updateQuestions(deps, (s, now) => {
      const ended = [];
      const end = (entry, word) => {
        entry.outcome = { word, picks: null, at: now };
        // The request hook posts it at its next tick, unless it printed or is gone.
        if (entry.key && (entry.handed || (deps.alive && !deps.alive(entry.pid)))) ended.push(structuredClone(entry));
      };
      for (const { id, call } of asks) {
        s.calls = (s.calls ?? []).filter((c) => c.id !== id);
        const entry = questionOf(s, id, call);
        if (entry && !entry.twin && openQuestion(entry)) end(entry, entry.handed ? "rejected" : "no-answer");
      }
      for (const twin of s.requests.filter((r) => r.twin && openQuestion(r))) {
        if (asks.filter((ask) => ask.call === twin.call).length > 1) end(twin, "unseen");
      }
      return ended;
    });
    const link = due?.length ? deps.link() : null;
    for (const entry of link ? due : []) {
      const refused = entry.outcome.word === "rejected";
      const now = () => deps.state()?.requests?.find((r) => r.n === entry.n);
      if (refused && (await outcomeWithin(deps, REJECTED_WAIT_MS, () => now()?.outcome?.word !== "rejected"))) continue;
      await closeQuestion(deps, link, entry);
      if (refused) await answersRefused(deps);
    }
  }
  await flushQuestions(deps, FLUSH_AFTER_MS);
}

/** Wait until `done()` says so, at most `ms`. Answers whether it did. */
async function outcomeWithin(deps, ms, done) {
  for (let left = ms; !done(); left -= OUTCOME_STEP_MS) {
    if (left <= 0) return false;
    await deps.sleep(OUTCOME_STEP_MS);
  }
  return true;
}

/** What each sign says when the entry holds no outcome. Any other sign is `unseen`. */
const SIGN_OUTCOMES = Object.freeze({
  "claude-gone": "ended",
  [LINK_GONE]: "lost",
  deadline: "lost",
  "not-accepted": "lost",
  unreachable: "lost",
  "not-sent": "not-sent",
  "shows-nowhere": "released",
});

/**
 * THE REQUEST HOOK OF A QUESTION. `runRequest` did the gates that a permission
 * prompt has. In order:
 *   1. An entry in the hooks' state at once, and the id of its call when
 *      PreToolUse's hook wrote it already. Else the signs take it at a later
 *      tick, from there or from the transcript. Two open entries with one
 *      digest are twins.
 *   2. The settle: an answer inside 2 s never reaches the page.
 *   3. The row (`askOwner`), with the input (`PASSERJACK_SHARE_QUESTIONS=0`
 *      sends none) and the hook's own reason to take no answer. A server that
 *      answers no `ask` is an old one: the row closes as `gone`, and the dialog
 *      decides. CLAUDE CODE DOES NOT DRAW A BACKGROUND AGENT'S PROMPT WHILE
 *      THIS HOOK WAITS (walked for Bash). So a background agent's question that
 *      the server does not take an answer for would show nowhere: the hook lets
 *      go of it at once, as `released`.
 *   4. The wait, as for a prompt. A background agent's question is also let go
 *      of, as `lost`, when no poll was answered for `PERMISSION_SWEEP_AFTER_MS`:
 *      the page cannot show it then, and Claude Code still does not. The signs never close a question by
 *      themselves: they say that it ended, and the entry says how (`finish`).
 *   5. The answer: the signs and D8 again, then the check before the print
 *      (`ownerAnswer`), then `handed` under the lock when the entry holds no
 *      outcome, then the print. From there the hook of PostToolUse posts.
 *   6. SIGTERM (Esc, and each session end): `stopped` below.
 * Each failure prints nothing and leaves the dialog to the person.
 */
async function runQuestion(input, deps, startedAt, transcript, first) {
  const trace = deps.trace ?? (() => {});
  const alive = () => !deps.claudeAlive || deps.claudeAlive();
  const call = callDigestOf(deps, ASK_TOOL, input.tool_input);
  if (!call) {
    trace("no-digest");
    return null;
  }
  const session = deps.claudeSession?.() ?? null;
  const shared = deps.env.PASSERJACK_SHARE_QUESTIONS !== "0";
  const tail = () => (transcript ? deps.tail(transcript) : "");
  const requestTurn = deps.state()?.requestTurn ?? null;
  const ended = (id) => hasToolResult(tail(), id);

  const n = await updateQuestions(deps, (s) => {
    s.requests = s.requests.filter((r) => r.ask || !deps.alive || deps.alive(r.pid));
    if (s.requests.length >= MAX_REQUEST_MARKS) return null;
    s.marks += 1;
    s.requests.push({
      n: s.marks, pid: deps.pid, toolUseId: null, call, accepted: false,
      ask: true, key: null, twin: false, handed: null, outcome: null, posted: null,
    });
    // An entry whose hook is gone is not an open dialog: the flush says `unseen` for it.
    const same = s.requests.filter((r) => openQuestion(r) && r.call === call && (r.handed || !deps.alive || deps.alive(r.pid)));
    if (same.length > 1) for (const r of same) r.twin = true;
    claimCall(s, s.marks, ended);
    return s.marks;
  });
  // No hooks' state (or a full one): the end of the question could not be read, so take no part.
  if (n === null) {
    trace("no-state");
    return null;
  }
  const mine = () => deps.state()?.requests?.find((r) => r.n === n) ?? null;
  const drop = () => deps.update((s) => dropQuestion(s, n));
  const change = (fn) =>
    updateQuestions(deps, (s, now) => {
      const entry = s.requests.find((r) => r.n === n);
      return entry ? fn(entry, now) : null;
    });

  /** The key of the row that this hook asked for, from the first try on: the server can hold it with its answer lost. */
  let rowKey = null;
  let finished = false;
  /** @type {Promise<boolean> | null} */
  let stopping = null;

  /**
   * SIGTERM. Claude Code sends it at Esc and at each session end, also to a hook
   * whose question was answered, and kills the process 1.4 s later. It says
   * `dismissed` or `ended` only when nothing else says how the question ended.
   * The state goes first, so a later hook can post what this one could not.
   * Answers false when the answer is handed out: the process must print.
   */
  const stopped = async () => {
    const lock = { waitMs: STOP_LOCK_MS };
    const word = !session ? "unseen" : deps.claudeSession() ? "dismissed" : "ended";
    const text = tail();
    const held = await updateQuestions(
      deps,
      (s, now) => {
        const entry = s.requests.find((r) => r.n === n);
        if (!entry || entry.handed) return { handed: Boolean(entry?.handed) };
        entry.key ??= rowKey;
        // Its PostToolUse ran: that hook is writing what happened.
        if (!entry.outcome && !entry.twin && hasToolResult(text, entry.toolUseId)) return { wait: true };
        entry.outcome ??= { word, picks: null, at: now };
        return { entry: structuredClone(entry) };
      },
      lock,
    );
    if (held?.handed) return false;
    if (held?.wait) await outcomeWithin(deps, STOP_GRACE_MS, () => Boolean(mine()?.outcome));
    const known = held?.entry ?? (held?.wait ? mine() : null);
    const entry = known?.outcome ? known : held ? null : { n, key: rowKey, handed: null, outcome: { word, picks: null, at: deps.now() } };
    trace("stopped", entry?.outcome.word ?? "answered");
    if (!entry || entry.posted) return true;
    if (entry.key) await closeQuestion(deps, first, entry, { timeoutMs: STOP_POST_MS, retry: false, lock });
    else await deps.update((s) => dropQuestion(s, n), lock);
    return true;
  };
  deps.onStop?.(() => (stopping ??= stopped()));

  /**
   * End the question on the server: with the outcome of the entry, else with
   * what the sign says. `answered`: the poll handed an answer out, and it is
   * not printed.
   */
  const finish = async (key, sign, answered = false) => {
    if (stopping) return;
    finished = true;
    if (sign === "old-server") {
      trace("close-gone", await deps.action(first, key, { action: "close", by: "gone" }, { timeoutMs: CLOSE_TIMEOUT_MS }));
      await drop();
      return;
    }
    // The transcript can hold the result before its PostToolUse hook wrote the outcome.
    if (sign === "result") await outcomeWithin(deps, RESULT_GRACE_MS, () => Boolean(stopping || mine()?.outcome));
    const word = SIGN_OUTCOMES[sign] ?? "unseen";
    const entry = await change((e, now) => {
      if (stopping) return null;
      e.key = key;
      e.outcome ??= { word, picks: null, at: now };
      if (answered) e.outcome.word = notUsedOutcome(e.outcome.word);
      return structuredClone(e);
    });
    if (stopping) return;
    await closeQuestion(deps, first, entry ?? { n, key, handed: null, outcome: { word, picks: null, at: deps.now() } });
  };

  let seen = "";
  const signs = () => {
    const s = deps.state();
    const entry = s?.requests?.find((r) => r.n === n);
    // What ended it comes before each sign that it ended.
    if (entry?.outcome) return "outcome";
    if (!alive()) return "claude-gone";
    const now = deps.link();
    if (!now || now.sessionId !== first.sessionId) return LINK_GONE;
    if (!s) return null;
    if (requestTurn !== null && (s.requestTurn ?? 0) !== requestTurn) return "turn";
    if (!entry) return "cleared";
    if (!entry.toolUseId && (s.calls ?? []).some((c) => c.n === null && c.call === call)) void deps.update((st) => claimCall(st, n, ended));
    if (transcript) {
      const read = `${deps.size(transcript)} ${entry.toolUseId}`;
      if (read !== seen) {
        seen = read;
        const text = tail();
        if (!entry.toolUseId) {
          const found = pendingCallFor(text, ASK_TOOL, input.tool_input);
          if (found) void change((e) => void (e.toolUseId ??= found));
        } else if (!entry.twin && hasToolResult(text, entry.toolUseId)) return "result";
      }
    }
    return null;
  };

  // A sleep that a sign ends: until this hook leaves, the terminal says that PermissionRequest hooks run.
  const nap = async (ms) => {
    for (let left = ms; left > 0 && !stopping && !signs(); left -= SIGN_TICK_MS) await deps.sleep(Math.min(left, SIGN_TICK_MS));
  };

  await deps.sleep(REQUEST_SETTLE_MS);
  const settled = signs();
  if (settled || stopping) {
    trace("answered-in-settle", settled ?? "stopped");
    if (stopping) await stopping;
    else await drop();
    return null;
  }

  const version = deps.claudeSession?.()?.version ?? session?.version ?? null;
  const readOnly = !shared ? "not-shared" : claudeAnswers(version, deps.answersOff?.() ?? []) ? null : "version";
  if (readOnly) trace("read-only", readOnly);
  const shown = shared ? askInput(input.tool_input) : { toolInput: null, inputTooLong: false };
  const body = { state: "waiting_permission", tool: ASK_TOOL, ask: ASK_PROTOCOL };
  if (shown.toolInput !== null) body.toolInput = shown.toolInput;
  if (shown.inputTooLong) body.inputTooLong = true;
  if (readOnly) body.readOnly = readOnly;
  if (fromAgent(input)) body.fromAgent = true;

  let answerable = false;
  const out = await askOwner(
    {
      now: deps.now,
      sleep: nap,
      trace,
      request: (post) => {
        rowKey = post.requestKey;
        return deps.request(first, post);
      },
      poll: (key, waitS) => deps.poll(first, key, signs, waitS, null),
      action: (key, post) => deps.action(first, key, post),
      signs,
      // A question starts no child process, so a child says nothing about it (section 5.8).
      mayPush: async () => true,
      closeBy: (sign) => ([LINK_GONE, "old-server", "shows-nowhere", "unreachable"].includes(sign) ? "gone" : "terminal"),
      // The key goes into the state now: from here, another process can have to close the row.
      accepted: (key) =>
        change((e) => {
          e.accepted = true;
          e.key = key;
        }),
      refuses: (answer) => {
        const ask = isRecord(answer) && isRecord(answer.ask) ? answer.ask : null;
        answerable = ask?.answerable === true;
        if (!ask) return "old-server";
        return body.fromAgent && !answerable ? "shows-nowhere" : null;
      },
      finish,
      randomKey: deps.randomKey,
    },
    {
      key: deps.randomKey(),
      body,
      startedAt,
      deadline: startedAt + REQUEST_TIMEOUT_S * 1000 - REQUEST_STOP_EARLY_MS,
      ...(body.fromAgent ? { letGoAfterMs: PERMISSION_SWEEP_AFTER_MS } : {}),
    },
  );

  const decision = async () => {
    if (stopping) return null;
    if (out.kind !== "decision") {
      if (finished) return null;
      // The server closed the row, and its dialog can still be up: a PostToolUse then brings what happened.
      const word = out.kind === "ended" ? { closed: "unseen", unknown: "unseen", released: "lost" }[out.why] : null;
      const late = word
        ? await change((e, now) => {
            if (!e.outcome) e.posted = { word, at: now };
            return Boolean(e.outcome);
          })
        : await drop();
      if (late) await finish(out.key, "outcome");
      return null;
    }
    const sign = signs();
    if (sign) {
      trace("answered-before-print", sign);
      await finish(out.key, sign, true);
      return null;
    }
    const link = deps.link();
    const refuse = async (why) => {
      trace(why);
      await finish(out.key, "not-sent", true);
      return null;
    };
    if (!link || link.sessionId !== first.sessionId || !deps.remote(link)) return refuse("no-remote-at-answer");
    if (out.answer.state === "denied") {
      await drop();
      trace("decided-deny", "once");
      return denyOutput(out.answer.note);
    }
    const answer = answerable && shown.toolInput !== null ? ownerAnswer({ toolInput: input.tool_input, posted: shown.toolInput, answer: out.answer, sha256: deps.digest }) : null;
    if (!answer) return refuse("bad-answer");
    const handed = await change((e, now) => {
      if (e.outcome || stopping) return false;
      e.key = out.key;
      e.handed = { decisionId: answer.decisionId, hash: answer.hash, at: now };
      return true;
    });
    if (stopping && !handed) return null;
    if (handed === false) {
      trace("answered-before-print", "outcome");
      await finish(out.key, "outcome", true);
      return null;
    }
    // The state could not be written, so no process could say what Claude Code did with the answer.
    if (!handed) return refuse("no-state-at-answer");
    trace("decided-answer");
    return answerOutput(answer.updatedInput);
  };
  const printed = await decision();
  if (stopping) await stopping;
  return printed;
}

/**
 * Post one claimed permission mark; a failed post gives the claim back, so
 * `idle_prompt` may try again. Nothing is posted when Claude Code or its
 * watcher has exited in the minute (`claudeAlive`, and the link read again,
 * which checks the watcher): a prompt of a closed session must not push
 * (/dcr wave 2).
 */
async function postPermission(deps, claimedLink, mark) {
  const link = deps.claudeAlive && !deps.claudeAlive() ? null : deps.link();
  if (!link || link.sessionId !== claimedLink.sessionId) return null;
  const body = { state: "waiting_permission" };
  if (mark.tool) body.tool = mark.tool;
  if (await deps.post(link, body)) return "waiting_permission";
  await deps.update((s) => {
    if (s.pending?.n === mark.n) s.pending.posted = false;
  });
  return null;
}

/**
 * NOT CLAUDE CODE: Grok Build loads Claude Code plugin hooks too (it lists this
 * plugin in `grok inspect`), and hands them its own camelCase payload. A Grok
 * session gets the agent bridge's own hooks from its setup page, so these
 * hooks stay silent there: `GROK_SESSION_ID` in the environment, or a
 * `hookEventName` field (Claude Code never sends one), means another harness.
 *
 * Codex (0.8.6) installs a Claude Code marketplace's plugin too, and runs
 * this `hooks/hooks.json` when no `.codex-plugin` overlay names its own
 * hooks file. Its payload is snake_case, as Claude Code's is, so two more
 * signals: `PLUGIN_ROOT` in the environment (Codex sets it for a plugin
 * hook; Claude Code sets only `CLAUDE_PLUGIN_ROOT`) or a `turn_id` field
 * (Codex sends it; Claude Code does not). A Codex session gets the agent
 * bridge's hooks from `codex/hooks.json` of this plugin, or from the setup.
 * The two environment signals count only inside their harness's plugin root
 * (`inRoot`, below); the payload signals always count.
 *
 * @param {Record<string, string | undefined>} env
 * @param {unknown} input
 * @param {(root: string | undefined) => boolean} [inRoot]
 */
export function notClaudeCode(env, input, inRoot = () => false) {
  // AN ENVIRONMENT VARIABLE ALONE SILENCES NOTHING (the review of 0.8.6): a
  // shell that exports `PLUGIN_ROOT`, a repository's `.claude/settings.json`
  // `env`, or a Grok shell that starts `claude` (it passes `GROK_SESSION_ID`
  // down) would turn every PasserJack hook off with no sign. The variable
  // counts only when this hook file lies inside the folder that the harness
  // names as its plugin root (`inRoot`, real paths, from `hook.mjs`); else
  // the payload decides.
  if ((env.GROK_SESSION_ID ?? "").trim() !== "" && inRoot(env.GROK_PLUGIN_ROOT)) return true;
  if (inRoot(env.PLUGIN_ROOT)) return true;
  return Boolean(input && typeof input === "object" && ("hookEventName" in input || "turn_id" in input));
}

/**
 * True when the file `self` lies inside the folder `root` (real paths on both
 * sides). A root that is not a string, is blank or does not exist is false.
 * Never throws. Built for `notClaudeCode`'s `inRoot`.
 *
 * @param {string} self
 * @param {unknown} root
 * @param {(p: string) => string} realpath
 */
export function fileInRoot(self, root, realpath) {
  try {
    if (typeof root !== "string" || !root.trim()) return false;
    const base = realpath(root);
    const own = realpath(self);
    const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
    return own.startsWith(base.endsWith(sep) ? base : base + sep);
  } catch {
    return false;
  }
}
