/**
 * THE `agents` VERB: "Agents on this computer", a local page with a row for
 * Claude Code, Codex, Grok Build and Antigravity.
 *
 *   passerjack agents               the helper is installed and runs, the page opens, and a browser that waits is connected
 *   passerjack agents --no-open     the same, and no page opens
 *   passerjack agents --install     install the helper only
 *   passerjack agents --remove      remove the helper
 *   passerjack agents --stop        stop the helper until the next sign-in to this computer
 *   passerjack agents --status      say if the helper runs
 *   passerjack agents --forget-browsers   forget each browser, so each one must show its number again
 *   passerjack agents --serve       run the server here (what the helper runs)
 *
 * The page's server is `agents-server.mjs`, and what its buttons do is
 * `agents-engine.mjs`. The helper (the program that starts at sign-in, the
 * stable copy of the tool, the state file) is `helper.mjs`, and doctor's
 * findings are `setup.mjs`: a test gives its own functions for both (`wired`).
 *
 * THE KEY IS THE TOOL'S OWN. No line prints it, and no browser gets it: the
 * address that this verb opens has no key in it. The key proves that the
 * program on the port is the screen (`probeScreen`) before a browser opens, and
 * it signs each request of this verb to the screen (`callTool`).
 *
 * A BROWSER GETS IN BY A NUMBER THAT A PERSON TYPES HERE. A page that the
 * screen does not know shows a number of six digits. This verb asks the screen
 * if a browser waits (`/tool/pending`), asks the person for the number, and
 * approves it (`/tool/approve`). The person does this one time for each
 * browser, and again after the browser clears its storage. A browser that the
 * screen knows gets in by itself.
 */

import path from "node:path";
import { browserOpener, looksRemote } from "../bin/connect.mjs";
import { createEngine } from "./agents-engine.mjs";
import { SCREEN_HOST, SCREEN_PORT, callTool, createAgentsServer, listenOnLoopback, newScreenKey, probeScreen, screenPort } from "./agents-server.mjs";
import { applyRecordedPath, helperFindings, helperState, installHelper, readBrowsersFile, readScreenFile, removeBrowsersFile, removeHelper, takenLine, writeBrowsersFile, writeScreenFile } from "./helper.mjs";
import { TOOL_ROOT, TOOL_VERSION, ask, fencedPath, fitsUsage, openerFolderEnv } from "./passerjack.mjs";
import { findings } from "./setup.mjs";

export { SCREEN_PORT, screenPort };

/** What this verb and its engine take from the helper and from doctor, a test's own functions first (`ctx.deps.agents`). */
export const wired = (ctx) => ({ findings, helperState, helperFindings, installHelper, removeHelper, readScreenFile, writeScreenFile, applyRecordedPath, readBrowsersFile, writeBrowsersFile, removeBrowsersFile, ...ctx.deps.agents });

const address = (port) => `http://${SCREEN_HOST}:${port}/`;

/** The person's own browser, as `sign-in` opens it (`connectDeps` in `account.mjs`). */
function openerOf(ctx) {
  const where = { env: ctx.env, platform: ctx.platform, cwd: ctx.cwd, home: ctx.home };
  return ctx.deps.openBrowser ?? browserOpener(ctx.platform, ctx.env, { fallback: (name) => ctx.programPath(name), childPath: fencedPath(where), extraEnv: openerFolderEnv(where) });
}

/** `--serve`: the server in this process, until a signal or `agents --stop`. */
async function serve(ctx, deps) {
  // The helper starts with the system's short PATH, and every program of a row is found by PATH.
  await deps.applyRecordedPath(ctx);
  let screen = await deps.readScreenFile(ctx);
  const port = screenPort(ctx.env, screen);
  if (!screen) {
    // `path` empty: this run has the PATH of its terminal, and only the install records one for the helper.
    screen = { v: 1, key: newScreenKey(), port, path: "", toolDir: null, installedAt: null };
    await deps.writeScreenFile(ctx, screen);
  }
  let end = () => {};
  const ended = new Promise((resolve) => {
    end = resolve;
  });
  const engine = createEngine({ ctx, deps: { ...deps, port } });
  const server = createAgentsServer({
    engine,
    readKey: async () => (await deps.readScreenFile(ctx))?.key ?? null,
    browsers: { read: async () => deps.readBrowsersFile(ctx), write: async (list) => void (await deps.writeBrowsersFile(ctx, list)) },
    // The helper runs from its own copy of the tool, so the line names the form that works in every terminal.
    runLine: `npx passerjack@${TOOL_VERSION} agents`,
    screenDir: ctx.deps.screenDir ?? path.join(TOOL_ROOT, "cli", "screen"),
    say: ctx.say,
    quit: () => {
      if (engine.busy()) return false;
      // After the answer went out.
      setTimeout(end, 50);
      return true;
    },
  });
  const open = await listenOnLoopback(server, port, { waitMs: ctx.deps.portWaitMs });
  if (open === null) {
    const who = await probeScreen({ port, key: screen.key });
    // "none": nobody listens on 127.0.0.1, so a program has the port of `[::1]`.
    ctx.say(who === "ours" ? `agents screen: on already, port ${port}` : (takenLine(who, port) ?? takenLine("other", port)));
    // THE CODE IS FOR launchd, which starts a helper that answered another code than 0 again, each ten seconds. The
    // screen of this home folder answers already, or another user has the port for as long as that user is signed in:
    // the helper then stays off until the next sign-in or the next `passerjack agents` (0). Any other program can
    // leave the port soon, so the system tries again (1).
    return who === "ours" || who === "another" ? 0 : 1;
  }
  ctx.say(`agents screen: on, port ${open}`);
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.once(signal, end);
  await (ctx.deps.untilStopped ? Promise.race([ended, ctx.deps.untilStopped]) : ended);
  for (const signal of signals) process.off(signal, end);
  await engine.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  ctx.say("agents screen: stopped");
  return 0;
}

/** Wait until the helper that was just started proves that it is ours. */
async function waitForScreen(ctx, deps, waitMs = ctx.deps.screenWaitMs ?? 15_000) {
  const until = Date.now() + waitMs;
  for (;;) {
    const screen = await deps.readScreenFile(ctx);
    const port = screenPort(ctx.env, screen);
    if (screen && (await probeScreen({ port, key: screen.key })) === "ours") return { port, key: screen.key };
    if (Date.now() >= until) return null;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** How long this verb waits for the page that it opened, and how often it asks. */
const CONNECT_WAIT_MS = 20_000;
const CONNECT_STEP_MS = 500;

/** How many numbers a person can type before the verb ends. */
const NUMBER_TRIES = 3;
/** `--forget-browsers` asks a port that somebody has, and that is not proved to be the screen, this many times, with this pause. */
const FORGET_TRIES = 3;
const FORGET_RETRY_MS = 1000;

/** The screen's answer on the browsers that wait, or null when it gave none. */
async function waiting(ctx, live) {
  const got = await (ctx.deps.callTool ?? callTool)({ port: live.port, key: live.key, door: "pending" });
  return got.status === 200 && got.body ? { pending: Number(got.body.pending) || 0, opened: Number(got.body.opened) || 0 } : null;
}

const NOT_CONNECTED = "agents screen: no browser was connected. needs you: run passerjack agents again, and type the number that the page shows";

/**
 * ASK FOR THE NUMBER OF THE PAGE THAT WAITS, and approve it. Answers "in" (a
 * browser is connected), "skipped" (the person gave no number) or "out" (three
 * numbers that fit no page, or the screen gave no answer).
 */
async function connectBrowser(ctx, live) {
  for (let tries = 0; tries < NUMBER_TRIES; tries += 1) {
    const typed = await ask(ctx, "The page shows a number of 6 digits. Type it here, or press Enter for none:");
    const number = String(typed ?? "").replace(/[\s-]/g, "");
    if (number === "") return "skipped";
    const got = /^[0-9]{6}$/.test(number) ? await (ctx.deps.callTool ?? callTool)({ port: live.port, key: live.key, door: "approve", number }) : { status: 404, body: null };
    if (got.status === 200) {
      if (got.body?.replaced) ctx.say("agents screen: the list of browsers was full, so this browser took the place of the browser that was used longest ago");
      ctx.say("agents screen: this browser is connected. The page opens by itself in a moment");
      return "in";
    }
    if (got.status !== 404) break;
    ctx.say("agents screen: no page that waits shows that number");
  }
  ctx.say(NOT_CONNECTED);
  return "out";
}

async function agents(ctx, rest, flags) {
  const forms = ["install", "remove", "stop", "status", "serve", "forget-browsers"].filter((name) => flags[name]);
  if (rest.length || !fitsUsage("agents", flags)) {
    ctx.say(`usage: ${ctx.usageOf("agents")}`);
    return 2;
  }
  const deps = wired(ctx);
  const form = forms[0] ?? "open";
  if (form === "serve") return serve(ctx, deps);
  // The helper asks its own question (D9), prints its own plan, and answers the exit code.
  if (form === "install") return deps.installHelper(ctx, flags);
  if (form === "remove") return deps.removeHelper(ctx, flags);
  if (form === "stop") return deps.removeHelper(ctx, { ...flags, stopOnly: true });
  if (form === "status") {
    // Doctor's own lines, so the two never disagree. None is a system with no helper.
    const found = await deps.helperFindings(ctx);
    for (const f of found) ctx.say(f.line);
    if (!found.length) ctx.say("agents screen: no helper for this system. needs you: run passerjack agents --serve and keep the terminal open");
    return found.length && found.every((f) => f.state === "ok") ? 0 : 1;
  }
  if (form === "forget-browsers") {
    // The screen is the only writer of the list while it runs, so it does the change. With no screen, the file goes.
    const screen = await deps.readScreenFile(ctx);
    const at = { port: screenPort(ctx.env, screen), key: screen?.key };
    // ONLY A PORT THAT NOBODY LISTENS ON IS "NO SCREEN". An answer that is not the screen's own proof can be the
    // screen at a bad moment (a slow computer), and its sessions would stay open after the file is gone. So that
    // answer is tried again, and then the command stops with a problem and changes nothing.
    let state = screen === null ? "none" : await probeScreen(at);
    const unsure = () => state !== "ours" && state !== "none";
    for (let i = 0; unsure() && i < FORGET_TRIES - 1; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, ctx.deps.forgetRetryMs ?? FORGET_RETRY_MS));
      state = await probeScreen(at);
    }
    const got = state === "ours" ? await (ctx.deps.callTool ?? callTool)({ ...at, door: "forget" }) : null;
    if (unsure() || (got !== null && got.status !== 200)) {
      ctx.say("agents screen: the browsers were not forgotten, the screen did not answer. needs you: run passerjack doctor");
      return 1;
    }
    if (state === "none") await deps.removeBrowsersFile(ctx);
    ctx.say("agents screen: each browser is forgotten. A browser that opens the screen shows a new number");
    return 0;
  }

  // The page. `ensure`: a helper of this version that runs stays as it is, with no question.
  const screen = await deps.readScreenFile(ctx);
  const up = screen !== null && (await probeScreen({ port: screenPort(ctx.env, screen), key: screen.key })) === "ours";
  const helper = await deps.helperState(ctx);
  // A system with no helper has the screen of a terminal (`--serve`) only.
  if (!(up && helper?.supported === false) || flags["dry-run"]) {
    const code = await deps.installHelper(ctx, { ...flags, ensure: true });
    if (code || flags["dry-run"]) return code;
  }
  const live = await waitForScreen(ctx, deps);
  if (!live) {
    ctx.say("agents screen: not open, the helper did not answer. needs you: run passerjack doctor");
    return 1;
  }
  const where = address(live.port);
  const noPerson = "agents screen: a browser waits for its number. needs you: run passerjack agents in a terminal, and type the number that the page shows";
  // A page that a link opened can wait already (the website, the Mac app). Then no second page opens.
  const before = await waiting(ctx, live);
  if (before?.pending) {
    if (!ctx.isTTY) {
      ctx.say(noPerson);
      return 0;
    }
    const how = await connectBrowser(ctx, live);
    if (how !== "skipped") return how === "in" ? 0 : 1;
    // No number for that page: the person can want another browser, so a page opens. With `--no-open` none does.
    if (flags["no-open"]) {
      ctx.say(NOT_CONNECTED);
      return 1;
    }
  }
  if (flags["no-open"]) {
    ctx.say(`agents screen: ready, ${where}`);
    return 0;
  }
  if (looksRemote(ctx.env, ctx.platform)) {
    ctx.say("agents screen: no page opens here, because this computer is remote or has no desktop. needs you: run passerjack agents on the computer itself");
    return 1;
  }
  await openerOf(ctx)(where);
  ctx.say(`agents screen: opened in your browser, ${where}`);
  // A browser that the screen knows gets in by itself. A new one shows its number in a moment.
  const until = Date.now() + (ctx.deps.connectWaitMs ?? CONNECT_WAIT_MS);
  for (;;) {
    const now = await waiting(ctx, live);
    if (now === null || now.opened > (before?.opened ?? 0)) return 0;
    if (now.pending > (before?.pending ?? 0)) {
      if (!ctx.isTTY) {
        ctx.say(noPerson);
        return 0;
      }
      const how = await connectBrowser(ctx, live);
      // The page that this run opened still shows its number: "done" (0) would be false.
      if (how === "skipped") ctx.say(NOT_CONNECTED);
      return how === "in" ? 0 : 1;
    }
    if (Date.now() >= until) {
      ctx.say("agents screen: if the page shows a number, run passerjack agents again and type it");
      return 0;
    }
    await new Promise((resolve) => setTimeout(resolve, ctx.deps.connectStepMs ?? CONNECT_STEP_MS));
  }
}

export const COMMANDS = { agents };
