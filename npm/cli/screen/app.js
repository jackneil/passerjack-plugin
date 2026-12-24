/**
 * THE AGENTS SCREEN, IN THE BROWSER. `passerjack agents` serves this file on
 * 127.0.0.1 with `index.html`, `app.css` and `mark.svg`. There is no build
 * step and no dependency.
 *
 * TWO HALVES. (1) `screenOf(doc, model)` and the small functions above it are
 * a function of the model alone: no request, no clock, no storage. The test
 * (`tests/unit/agents-screen-page.test.ts`) walks each state through them.
 * (2) `start(win)` holds the model, asks the server and draws.
 *
 * THE SIGN-IN. This browser has a key pair of its own (`browserKeys`): ECDSA
 * P-256, made here, the private key not extractable, kept in IndexedDB. The
 * page never gets a key of the tool, and nothing is in the address, in
 * the web storage or in a cookie. The server knows a browser after a person typed
 * the number of this page in a terminal. A known browser signs a nonce and
 * gets a token, which lives in a variable of this page only and goes in the
 * Authorization header.
 *
 * THE YES. A change starts only from the button of a plan that is on the
 * screen: `confirm` sends the id of that plan, and nothing else sends one.
 *
 * Text from the server goes into the page as text (`el`), never as markup.
 */

/** The changes that the screen lists. It names the count of the rest. */
const CHANGES_SHOWN = 10;
const POLL_MS = 1000;
const RETRY_MS = 3000;
/** While the page shows its number, it asks this often if a person typed it. */
const NUMBER_POLL_MS = 2000;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const NUMBER_RE = /^[0-9]{6}$/;
/** A value of an answer is text of the form, and no other type that reads as that text. */
const isText = (form, value) => typeof value === "string" && form.test(value);
/** The line that the server says to run. It goes to a terminal, so only these two forms are taken. */
const RUN_RE = /^(?:npx passerjack@\d+\.\d+\.\d+|passerjack) agents$/;
/** A person who comes back from a step in another program sees the new state. This is the least time between two such reads. */
const RETURN_MS = 30_000;
/** How long a "ready" row counts as a setup that goes on. A check starts each program, and "ready" can be the state for weeks. */
const SETUP_MS = 15 * 60_000;
/** One lost answer is not a server that is gone: the helper can be busy with a file for some seconds. */
const LOST_AFTER = 3;
const COPIED_MS = 2000;

/**
 * The rows that the first load draws before the server answers, in the order of the answer. The rows of the computer
 * are there too: they came in above the programs, and the rows that a person read moved down.
 */
const COMPUTER = [
  ["computer", "PasserJack sign-in"],
  ["helper", "This screen"],
  ["fix-all", "All programs"],
];
const PROGRAMS = [
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
  ["grok", "Grok Build"],
  ["antigravity", "Antigravity"],
];

/** Each light: its word (color is never the only sign) and its dot. */
export const LIGHTS = new Map([
  ["working", { word: "Working", dot: "ok" }],
  // Set up, and no session since the last change. "Ready" read as done (the final outside review, agy).
  ["ready", { word: "Waiting for a session", dot: "ready" }],
  // A session started after the last change, and the program has no read of its own sign-in to PasserJack. Never green.
  ["not-verified", { word: "Sign-in not verified", dot: "ready" }],
  ["needs-you", { word: "Needs you", dot: "you" }],
  ["problem", { word: "Problem", dot: "bad" }],
  ["not-set-up", { word: "Not set up", dot: "none" }],
  ["not-installed", { word: "Not installed", dot: "none" }],
]);
const NOT_CHECKED = { word: "Not checked", dot: "none" };

/** What is wrong with the shared files, by the state that the tool names after `bridge: `. */
const SHARED_FILES = new Map([
  ["outdated", "the shared files are out of date"],
  ["missing", "the shared files are not there"],
]);

/** The dot of one part, by the closed states of the tool's findings. */
const PART_DOTS = new Map([
  ["ok", "ok"],
  ["problem", "bad"],
  ["needs-you", "you"],
]);

const listOf = (value) => (Array.isArray(value) ? value : []);
const textOf = (value) => (typeof value === "string" ? value.trim() : "");

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** The line to run in a terminal, from the server's answer: one of the two known forms, else the plain one. */
export function runLineOf(run) {
  return typeof run === "string" && RUN_RE.test(run) ? run : "passerjack agents";
}

/** The number as a person reads it: two groups of three. */
export function numberWords(number) {
  return `${number.slice(0, 3)} ${number.slice(3)}`;
}

const base64url = (bytes) => {
  let text = "";
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/**
 * What the page does with a key pair: its id (as the server computes it: the
 * first 16 bytes of the SHA-256 of the two coordinates), its public half, and
 * a signature of a text (r then s, 64 bytes, as base64url).
 *
 * @param {SubtleCrypto} subtle
 * @param {CryptoKeyPair} pair
 */
export async function keyHandle(subtle, pair) {
  const { x, y } = await subtle.exportKey("jwk", pair.publicKey);
  const hash = new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(`${x}.${y}`)));
  const id = [...hash.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    id,
    publicKey: { kty: "EC", crv: "P-256", x, y },
    sign: async (text) => base64url(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(text))),
  };
}

/**
 * THE KEY PAIR OF THIS BROWSER, in IndexedDB of this address and port. The
 * private key is made not extractable: a script can use it, and no script can
 * read it. `load()` answers the pair that is there, or null. `make()` makes
 * one, and keeps the pair of another tab when that tab was first. Each throws
 * in a browser that keeps no key (no IndexedDB, no WebCrypto).
 *
 * @param {Window} win
 */
export function browserKeys(win) {
  const STORE = "keys";
  const NAME = "browser";
  const inStore = (mode, work) =>
    new Promise((done, fail) => {
      const opening = win.indexedDB.open("passerjack-agents", 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      opening.onerror = () => fail(opening.error);
      opening.onsuccess = () => {
        const db = opening.result;
        let out;
        try {
          const tx = db.transaction(STORE, mode);
          work(tx.objectStore(STORE), (value) => {
            out = value;
          });
          tx.oncomplete = () => {
            db.close();
            done(out);
          };
          tx.onerror = tx.onabort = () => {
            db.close();
            fail(tx.error);
          };
        } catch (err) {
          db.close();
          fail(err);
        }
      };
    });
  const whole = (pair) => Boolean(pair?.privateKey && pair?.publicKey);
  return {
    async load() {
      const pair = await inStore("readonly", (store, answer) => {
        const got = store.get(NAME);
        got.onsuccess = () => answer(got.result);
      });
      return whole(pair) ? keyHandle(win.crypto.subtle, pair) : null;
    },
    async make() {
      const made = await win.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
      const kept = await inStore("readwrite", (store, answer) => {
        const got = store.get(NAME);
        got.onsuccess = () => {
          if (whole(got.result)) answer(got.result);
          else {
            store.put(made, NAME);
            answer(made);
          }
        };
      });
      return keyHandle(win.crypto.subtle, kept);
    },
  };
}

/** The rest of a summary after the word of its light, with no word two times ("ready: start ..." under "Ready"). */
function restOf(word, summary) {
  const text = textOf(summary);
  const same = text.slice(0, word.length).toLowerCase() === word.toLowerCase() && !/^[\w-]/.test(text.slice(word.length));
  return same ? text.slice(word.length).replace(/^[\s:.,]+/, "") : text;
}

/**
 * The state line of a row: the word of its light, then the tool's own line.
 * @param {string | undefined} light
 * @param {string | undefined} summary
 */
export function stateText(light, summary) {
  const { word } = LIGHTS.get(light ?? "") ?? NOT_CHECKED;
  const rest = restOf(word, summary);
  return rest ? `${word}: ${rest}` : word;
}

/**
 * The name of an act, as its confirm button says it.
 * @param {string} action
 * @param {string | null} [name] the program, as the row names it
 */
export function confirmWords(action, name) {
  switch (action) {
    case "install":
      return `Install for ${name}`;
    case "update":
      return `Update for ${name}`;
    case "remove":
      return `Remove from ${name}`;
    case "sign-in-again":
      return `Sign in again in ${name}`;
    case "fix-all":
      return name ? `Fix ${name}` : "Fix all problems";
    case "computer-sign-in":
      return "Sign in this computer";
    case "computer-sign-out":
      return "Sign out this computer";
    case "undo":
      return "Undo this change";
    default:
      return "Make this change";
  }
}

/** What the tool's exit code says about a change that did not finish well. */
const EXIT_WORDS = new Map([
  [1, "A problem is still there."],
  [2, "The tool did not take this request. Nothing changed."],
  [3, "Refused for safety. Nothing changed."],
  [4, "The sign-in is missing, or the server refused it."],
  [5, "The PasserJack server did not answer."],
  [10, "The tool stopped by an unexpected error."],
]);

/**
 * How a job stands, in one or two sentences.
 * @param {{ state?: string, exit?: number | null, lines?: unknown, needsYou?: unknown } | null | undefined} job
 */
export function jobWords(job) {
  const steps = listOf(job?.needsYou).length;
  const left = steps === 0 ? "" : steps === 1 ? " One step is left for you." : ` ${steps} steps are left for you.`;
  switch (job?.state) {
    case "done":
      return (job.exit ? (EXIT_WORDS.get(job.exit) ?? "The change did not finish.") : "Done.") + left;
    case "failed":
      return (EXIT_WORDS.get(job.exit ?? -1) ?? "The change did not finish.") + left;
    case "stopped":
      return `Stopped before the end. A part of the change can be there.${left}`;
    case "unknown":
      return "The server started again and does not know this change any more. The row shows the state now.";
    default:
      return "This change runs now.";
  }
}

/**
 * A line of the tool for the state line of a row, without the part that the
 * row shows in another form: the command of a fix (the row has its button) and
 * a step for the person (when the row lists its steps). The parts under More
 * keep the whole line.
 * @param {string | undefined} line
 * @param {unknown} steps
 */
export function shortLine(line, steps) {
  return withoutSteps(textOf(line).replace(/\.? fix: .*$/, ""), steps);
}

/** The same line with its command, for a place that has no button for the fix. */
const withoutSteps = (line, steps) => (listOf(steps).length ? textOf(line).replace(/\.? needs you: .*$/, "") : textOf(line));

/** A step for the person: the tool's exact words, without the mark in front. */
export function stepText(line) {
  return textOf(line).replace(/^needs you:\s*/, "");
}

/**
 * The steps of a row that the change in its open panel does not say. The lines of an ended change stay in view with
 * their own steps, and the row has the steps that are open now: one that is in no line of the change stays in view,
 * and no step shows two times. A line of the change can say more than the row ("... (again after each change to a
 * hook)"), and the row can put a condition in front ("if you are not signed in, ..."). Until the row is read again
 * (`old`), its steps are from before the change, and the change can have done them: then none shows.
 * @param {any} panel
 * @param {unknown} steps
 * @param {boolean} old
 */
function openSteps(panel, steps, old) {
  if (!panel?.open || panel.phase !== "ended") return listOf(steps);
  if (old) return [];
  const said = listOf(panel.job?.needsYou).map(stepText);
  return listOf(steps).filter((step) => !said.some((line) => line.includes(stepText(step).replace(/^if you are not signed in, /, ""))));
}

/**
 * @param {string | null | undefined} iso
 * @param {number} now
 * @returns {string | null}
 */
export function ageWords(iso, now) {
  const at = Date.parse(iso ?? "");
  if (Number.isNaN(at)) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  const [n, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 48 * 60 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

/** A date and a time in the form of this browser. */
function whenWords(iso) {
  const at = Date.parse(iso ?? "");
  return Number.isNaN(at) ? "" : new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * A command that a person can run in any terminal. `npx` with an exact version
 * needs no `passerjack` on the PATH. The version goes into a line that a person
 * copies to a terminal, so anything that is not a version gives the bare form.
 */
function commandOf(version, rest) {
  return /^\d+\.\d+\.\d+$/.test(version ?? "") ? `npx passerjack@${version} ${rest}` : `passerjack ${rest}`;
}

/**
 * Why no new change can start now, or null.
 * @param {any} model
 * @returns {string | null}
 */
export function busyReason(model) {
  for (const panel of Object.values(model.work)) {
    if (panel.phase !== "starting" && panel.phase !== "running") continue;
    return panel.slot === "other" ? "Another change runs now. Wait until it ends." : "A change runs now. Wait until it ends, or press Stop.";
  }
  return model.state?.job?.state === "running" ? "Another change runs now. Wait until it ends." : null;
}

/**
 * Is the light of this row from before a change that just ended? The change of
 * a program, or of the sign-in, touches its own row. Any other (all problems,
 * an undo, another tab's) can touch each row.
 */
function isOld(model, slot) {
  if (model.stale === null || model.stale === undefined) return false;
  const own = model.stale === "computer" || listOf(model.state?.harnesses).some((h) => h?.id === model.stale);
  return own ? model.stale === slot : true;
}

/** The place in the page where the plan and the job of an act show. */
function slotOf(spec) {
  if (spec.harness) return spec.harness;
  if (spec.action === "undo") return `undo:${spec.changeId}`;
  return spec.action === "fix-all" ? "fix-all" : "computer";
}

// ---------------------------------------------------------------------------
// The drawing: a function of the model
// ---------------------------------------------------------------------------

/** An element. A string child is text, `null` and `false` are nothing. */
function el(doc, tag, attributes, ...children) {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(name, value === true ? "" : String(value));
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

/**
 * A button. `about` is read with the label and does not show: "More" of four
 * rows is four different buttons for a screen reader. A label that says it
 * already gets no second one.
 */
function button(doc, { act, label, about = "", main = false, more = null, data = {}, waits = null, busy = false }) {
  const attributes = {
    type: "button",
    class: [main && "main", more && "more"].filter(Boolean).join(" ") || null,
    "data-do": act,
    "data-key": `${act}:${data.id ?? label}`,
    disabled: waits !== null,
    title: waits,
    "aria-disabled": busy ? "true" : null,
    "aria-expanded": more ? String(more.open) : null,
    "aria-controls": more ? more.id : null,
  };
  for (const [name, value] of Object.entries(data)) attributes[`data-${name}`] = value;
  return el(doc, "button", attributes, label, about ? el(doc, "span", { class: "only-read" }, ` ${about}`) : null);
}

const dotOf = (doc, dot) => el(doc, "span", { class: "dot", "data-dot": dot, "aria-hidden": "true" });

/** The state line: the dot, the word, the rest. `rest` starts with its own sign or space. */
function stateLine(doc, dot, word, rest = "") {
  return el(doc, "p", { class: "state" }, dotOf(doc, dot), el(doc, "span", null, el(doc, "span", { class: "word" }, word), rest));
}

const lightLine = (doc, light, summary) => {
  const { word, dot } = LIGHTS.get(light ?? "") ?? NOT_CHECKED;
  return stateLine(doc, dot, word, stateText(light, summary).slice(word.length));
};

/** A sentence starts with a capital. A step that starts with the name of a command stays as it is. */
const firstUpper = (step) => (/^(?:passerjack|npx|claude|codex|grok|agy)\b/.test(step) ? step : step.charAt(0).toUpperCase() + step.slice(1));

/** The person's steps, in order, in the tool's exact words. */
function stepsOf(doc, lines) {
  const steps = listOf(lines).map(stepText).filter(Boolean);
  if (!steps.length) return null;
  return el(
    doc,
    "div",
    { class: "steps", "data-key": "steps" },
    el(doc, "p", null, steps.length === 1 ? "Your step" : "Your steps"),
    // A plain list, in the order of the tool: no numbers (the steps of some rows are two ways, not one after the other).
    el(doc, "ul", null, steps.map((step) => el(doc, "li", null, firstUpper(step)))),
  );
}

/** One plain sentence above the lines of a plan: how many files it changes and how many programs it starts. */
export function countsOf(lines) {
  const all = listOf(lines).map(textOf);
  // An undo says each file that it writes back as `file: <path>, unchanged since the change` and has no `change:` line:
  // the sentence of an undo with one file and one program said only "It starts 1 program" (the delta review, agy).
  const files = all.filter((line) => /^change: /.test(line) || /^file: .*, (?:unchanged since|changed after) the change$/.test(line)).length;
  const programs = all.filter((line) => /^program change: /.test(line)).length;
  const say = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const parts = [files ? `changes ${say(files, "file", "files")}` : null, programs ? `starts ${say(programs, "program", "programs")}` : null].filter(Boolean);
  return parts.length ? `It ${parts.join(" and ")}. The lines say which.` : null;
}

const linesOf = (doc, lines) =>
  el(
    doc,
    "ul",
    { class: "lines", "data-key": "lines" },
    listOf(lines).map((line, i) => el(doc, "li", { "data-key": `line:${i}` }, String(line))),
  );

/** A part of a row that opens and closes. When it is closed it stays in the page and is inert. */
function fold(doc, { key, id = null, open, kind = "" }, children) {
  return el(doc, "div", { class: `fold ${kind}`.trim(), id, "data-key": key, "data-open": String(open), inert: !open }, el(doc, "div", { class: "in" }, children));
}

/** A line for a terminal, with a Copy button. */
function commandLine(doc, model, command) {
  const copied = model.copied?.text === command ? model.copied : null;
  return el(
    doc,
    "div",
    { class: "cmd" },
    el(doc, "code", null, command),
    button(doc, { act: "copy", label: copied ? (copied.ok ? "Copied" : "Not copied") : "Copy", data: { id: command, text: command } }),
  );
}

/** The words of a plan or a job, for its place in the page. */
function workOf(doc, model, slot) {
  const panel = model.work[slot];
  const key = `work:${slot}`;
  if (!panel) return fold(doc, { key, open: false, kind: "work" }, []);
  // The name of the "other" row says what runs, so its heading is for a screen reader and for the focus only.
  const title = el(doc, "h4", { tabindex: "-1", "data-key": "title", class: slot === "other" ? "only-read" : null }, panel.title);
  const say = (words, warn = false) => el(doc, "p", { class: warn ? "say warn" : "say" }, words);
  const close = (label) => button(doc, { act: "close", label, data: { slot, id: slot } });
  const inside = () => {
    switch (panel.phase) {
      case "planning":
        return [title, say("The tool reads what this changes. Nothing changes now."), el(doc, "div", { class: "acts" }, close("Cancel"))];
      case "plan": {
        const { lines, opensBrowser, canTakeMinutes } = panel.plan;
        if (!listOf(lines).length) return [title, say("The tool found nothing to change."), el(doc, "div", { class: "acts" }, close("Close"))];
        return [
          title,
          panel.note ? say(panel.note, true) : null,
          say(`This is the plan. Nothing changes until you press ${panel.title}.`),
          countsOf(lines) ? say(countsOf(lines)) : null,
          linesOf(doc, lines),
          panel.spec.action === "computer-sign-out" ? say("One sign-in serves the hooks of all programs on this computer. They stop until you sign in again.", true) : null,
          opensBrowser ? say("This opens a browser tab. Sign in there, then come back to this page.", true) : null,
          canTakeMinutes ? say("This can take some minutes.", true) : null,
          el(doc, "div", { class: "acts" }, button(doc, { act: "confirm", label: panel.title, main: true, data: { slot, id: slot }, waits: busyReason(model) }), close("Cancel")),
        ];
      }
      case "refused":
        return [title, say(panel.note ?? "", true), listOf(panel.lines).length ? linesOf(doc, panel.lines) : null, el(doc, "div", { class: "acts" }, close("Close"))];
      default: {
        const runs = panel.phase !== "ended";
        const seconds = panel.startedAt === null ? 0 : Math.floor((model.now - panel.startedAt) / 1000);
        return [
          title,
          el(
            doc,
            "div",
            { class: "head", "data-key": "job" },
            // The lines that arrive say that the change goes on. The seconds say it between two lines.
            el(doc, "p", { class: runs ? "say" : "say warn" }, runs ? `This change runs now.${seconds > 0 ? ` ${seconds} s.` : ""}` : jobWords(panel.job)),
            el(
              doc,
              "div",
              { class: "acts" },
              runs ? (panel.jobId === null ? null : button(doc, { act: "stop", label: panel.stopping ? "Stopping" : "Stop", busy: panel.stopping, data: { slot, id: slot } })) : close("Close"),
            ),
          ),
          linesOf(doc, panel.job?.lines),
          runs ? null : stepsOf(doc, panel.job?.needsYou),
        ];
      }
    }
  };
  return fold(doc, { key, open: panel.open, kind: "work" }, inside());
}

/** One row of the list. */
function row(doc, { key, name, state, actions = [] }, ...below) {
  return el(
    doc,
    "li",
    { class: "row", "data-key": `row:${key}` },
    el(doc, "div", { class: "head" }, el(doc, "div", null, el(doc, "h3", { class: "name", tabindex: "-1" }, name), state), actions.some(Boolean) ? el(doc, "div", { class: "acts" }, actions) : null),
    below,
  );
}

/** Is the plan of this act on the screen now? Its confirm button then has the name of the button that opened it. */
function planIsOpen(model, spec) {
  const panel = model.work[slotOf(spec)];
  return Boolean(panel?.open) && panel.spec.action === spec.action && ["planning", "plan", "refused"].includes(panel.phase);
}

const planButton = (doc, model, { label, about, main, spec }) =>
  button(doc, {
    act: "plan",
    label,
    about,
    main,
    waits: busyReason(model) ?? (planIsOpen(model, spec) ? "The plan of this change is open." : null),
    data: { id: `${spec.action}:${spec.harness ?? spec.changeId ?? ""}`, action: spec.action, harness: spec.harness, change: spec.changeId },
  });

/** The state line of the files that the hooks of all programs run. The tool calls them "bridge", and this page never does. */
function sharedFiles(doc, bridge) {
  const dot = PART_DOTS.get(bridge.state) ?? "none";
  if (bridge.state === "ok") return stateLine(doc, dot, "Shared files", ": up to date");
  // Only hooks run them, so a computer whose programs have their own PasserJack plugins needs none.
  if (bridge.state === "not-added") return stateLine(doc, dot, "Shared files", ": none, because no program uses them now");
  if (bridge.state !== "problem") return stateLine(doc, dot, NOT_CHECKED.word);
  const word = /^bridge: (\w+)/.exec(textOf(bridge.line))?.[1] ?? "";
  return stateLine(doc, dot, "Problem", `: ${SHARED_FILES.get(word) ?? "the shared files need a fix"}`);
}

/** The rows of the computer: the sign-in, the helper, the shared files, a new version, a change of another tab. */
function computerRows(doc, model) {
  const state = model.state ?? {};
  const rows = [];
  const other = model.work.other;
  if (other) rows.push(row(doc, { key: "other", name: other.phase === "ended" ? "A change ended on this computer" : "A change runs on this computer", state: null }, workOf(doc, model, "other")));

  const signIn = state.signIn ?? {};
  // The object is in the words of the button: the row of a program has a "Sign in again in <program>" of its own.
  const again = (label, action, main = false) => planButton(doc, model, { label: `${label} to PasserJack`, about: "", main, spec: { action } });
  const out = planButton(doc, model, { label: "Sign out", about: "", main: false, spec: { action: "computer-sign-out" } });
  const account = textOf(signIn.account);
  // The tool's line starts with the name of the row and with the word that this page has in front.
  const unknown = textOf(signIn.line).replace(/^sign-in: (?:not checked, )?/, "");
  const [line, acts] = {
    ok: [stateLine(doc, "ok", "Signed in", account ? ` as ${account}` : ""), [again("Sign in again", "computer-sign-in"), out]],
    none: [stateLine(doc, "none", "Not signed in"), [again("Sign in", "computer-sign-in", true)]],
    expired: [stateLine(doc, "bad", "The sign-in ended", ". Sign in again."), [again("Sign in", "computer-sign-in", true)]],
  }[signIn.state] ?? [stateLine(doc, NOT_CHECKED.dot, NOT_CHECKED.word, unknown ? `: ${unknown}` : ""), [again("Sign in", "computer-sign-in")]];
  rows.push(row(doc, { key: "computer", name: "PasserJack sign-in", state: isOld(model, "computer") ? stateLine(doc, "none", "Checking") : line, actions: acts }, workOf(doc, model, "computer")));

  const helper = state.helper ?? {};
  const version = state.tool?.version;
  const newer = textOf(state.tool?.newer);
  // A system with no login helper (Linux): `agents --install` ends with an error there, so no line names it.
  const installs = helper.supported !== false;
  if (helper.state === "foreground") {
    // One line for one act: with a newer version, its own row has the line, and that line keeps the screen here too.
    const line = installs && !newer ? commandLine(doc, model, commandOf(version, "agents --install")) : null;
    const words = `. This screen runs in a terminal and stops with it.${line ? " To keep it on this computer, run this line:" : installs ? "" : " Keep that terminal open."}`;
    rows.push(row(doc, { key: "helper", name: "This screen", state: stateLine(doc, "ready", "On for now", words) }, line));
  } else if (helper.state === "on") {
    rows.push(row(doc, { key: "helper", name: "This screen", state: stateLine(doc, "ok", "On", `, port ${helper.port}. It starts when you sign in to this computer.`) }));
  }

  if (newer) {
    const words = !installs
      ? ". To use it, press Control-C in the terminal of this screen, then run this line there:"
      : `. To use it${helper.state === "foreground" ? " and to keep the screen on this computer" : ""}, run this line in a terminal:`;
    rows.push(row(doc, { key: "newer", name: "New version", state: stateLine(doc, "ready", `Version ${newer} is available`, words) }, commandLine(doc, model, commandOf(newer, installs ? "agents --install" : "agents --serve"))));
  }

  // Each program uses the shared files, so their problem has a button of its own, and it takes the other problems too.
  const bridge = state.bridge ?? {};
  // What the tool found that is in no row of a program: old files, the clock, a change that did not finish.
  const computer = state.computer ?? {};
  const checks = listOf(computer.parts).filter((part) => textOf(part?.line));
  const steps = listOf(computer.needsYou);
  // The server says which part has a fix (`fixable`). A part that only the person can end gets no button. An engine from
  // before the field says that a fix exists (`computer.actions`), and names it in the line.
  const offered = listOf(computer.actions).some((a) => a?.action === "fix-all");
  const others = checks.filter((part) => part.fixable ?? (offered && (part.state === "problem" || / fix: /.test(part.line)))).length;
  const problems = listOf(state.harnesses).filter((h) => h?.light === "problem").length + (bridge.state === "problem" ? 1 : 0) + others;
  const panel = model.work["fix-all"];
  const fix = problems > 0 && (bridge.state === "problem" || others > 0 || problems > 1 || panel?.open);
  if (textOf(bridge.line) || fix || panel?.open || checks.length) {
    rows.push(
      row(
        doc,
        {
          key: "fix-all",
          name: "All programs",
          state: isOld(model, "fix-all") ? stateLine(doc, "none", "Checking") : sharedFiles(doc, bridge),
          actions: [fix ? planButton(doc, model, { label: "Fix all problems", about: "", main: true, spec: { action: "fix-all" } }) : null],
        },
        checks.length
          ? el(
              doc,
              "div",
              { class: "checks", "data-key": "checks" },
              el(doc, "p", { class: "say" }, "Other checks of this computer"),
              el(doc, "ul", null, checks.map((part) => el(doc, "li", { class: "part" }, dotOf(doc, PART_DOTS.get(part?.state) ?? "none"), el(doc, "span", null, fix ? shortLine(part.line, steps) : withoutSteps(part.line, steps))))),
            )
          : null,
        stepsOf(doc, openSteps(panel, steps, isOld(model, "fix-all"))),
        workOf(doc, model, "fix-all"),
      ),
    );
  }
  return rows;
}

/** The row of one program. */
function programRow(doc, model, harness) {
  const id = String(harness.id);
  const name = textOf(harness.name) || id;
  const about = `for ${name}`;
  const open = Boolean(model.more[id]);
  const actions = listOf(harness.actions).filter((a) => a && textOf(a.action) && textOf(a.label));
  const main = actions.find((a) => a.primary) ?? null;
  // A label that names the row ("Sign in again in Codex") says its object in view. Each other label has it for a screen reader.
  const act = (a, isMain) => planButton(doc, model, { label: textOf(a.label), about: textOf(a.label).endsWith(` ${name}`) ? "" : about, main: isMain, spec: { harness: id, action: a.action } });
  const rest = actions.filter((a) => a !== main);
  const seen = ageWords(harness.lastSeen, model.now);
  const parts = listOf(harness.parts);
  const more = rest.length > 0 || parts.length > 0 || seen !== null;
  const moreId = `more-${id}`;
  // "Waiting for a session" asks for a new session, and with a server that does not answer a new session changes nothing.
  // The row says it (`unreachable`). A helper of an older version does not, and then an unknown sign-in is the sign.
  const light = harness.light === "ready" && (harness.unreachable || model.state?.signIn?.state === "unknown") ? null : harness.light;
  return row(
    doc,
    {
      key: id,
      name,
      state: isOld(model, id) ? stateLine(doc, "none", "Checking") : lightLine(doc, light, shortLine(harness.summary, harness.needsYou)),
      actions: [
        main ? act(main, true) : null,
        !main && harness.light === "not-installed" ? button(doc, { act: "check", label: "Check again", about, data: { id: `look:${id}` }, busy: model.checking }) : null,
        more ? button(doc, { act: "more", label: "More", about, more: { open, id: moreId }, data: { id, harness: id } }) : null,
      ],
    },
    stepsOf(doc, openSteps(model.work[id], harness.needsYou, isOld(model, id))),
    more
      ? fold(doc, { key: "more", id: moreId, open }, [
          seen === null ? null : el(doc, "p", { class: "say" }, `The last session was ${seen}. ${harness.seenBy === "server" ? "PasserJack sees it." : "Only this computer saw it."}`),
          parts.length ? el(doc, "ul", null, parts.map((part) => el(doc, "li", { class: "part" }, dotOf(doc, PART_DOTS.get(part?.state) ?? "none"), el(doc, "span", null, textOf(part?.line))))) : null,
          rest.length ? el(doc, "div", { class: "acts" }, rest.map((a) => act(a, false))) : null,
        ])
      : null,
    workOf(doc, model, id),
  );
}

/** The last changes, each with its Undo. */
function changeRows(doc, model, changes) {
  return changes.slice(0, CHANGES_SHOWN).map((change) => {
    const line = textOf(change.line);
    const at = whenWords(change.when);
    const undo = change.canUndo ? planButton(doc, model, { label: "Undo", about: line, main: false, spec: { action: "undo", changeId: String(change.id) } }) : null;
    return row(doc, { key: `undo:${change.id}`, name: line, state: at ? el(doc, "p", { class: "say" }, el(doc, "time", { datetime: change.when }, at)) : null, actions: [undo] }, workOf(doc, model, `undo:${change.id}`));
  });
}

/** A page with one message: the number to connect this browser, no server, a server error, a browser that keeps no key. */
function messageOf(doc, model) {
  const open = commandLine(doc, model, "passerjack agents");
  // `npx` leaves no `passerjack` on the PATH, so the line with npx is the one that every computer can run. A page with
  // no server cannot ask which version runs: it names the version that it read last (the state, else the line of the
  // connect page). The newest version is another copy than the one that this page came from, so it is named only by a
  // page that never read one.
  const line = [commandOf(model.state?.tool?.version, "agents"), model.run].find((known) => known.startsWith("npx ")) ?? "npx passerjack@latest agents";
  const npx = [el(doc, "p", { class: "note" }, "If the terminal does not find passerjack, run this line:"), commandLine(doc, model, line)];
  const note = (words) => el(doc, "p", { class: "note" }, words);
  const heading = (words) => el(doc, "h2", { class: "message" }, words);
  const again = el(doc, "div", { class: "cmd" }, button(doc, { act: "retry", label: "Try again", busy: model.checking }));
  switch (model.mode) {
    case "connect":
      return [
        heading("Connect this browser"),
        // The number first: the terminal that opened this page waits for it (the final outside review, agy).
        note("This browser is not connected to the screen. Type this number in the terminal that asks for it:"),
        el(doc, "p", { class: "number", "data-key": "number" }, numberWords(model.number)),
        note("If no terminal asks for a number, run this line in a terminal:"),
        commandLine(doc, model, model.run),
        note("You do this one time for this browser. Then this page opens by itself."),
      ];
    case "no-keys":
      return [
        heading("This browser cannot connect to the screen"),
        note("The browser did not keep a key for this page. A private window, or a browser that keeps no data of a site, cannot connect. Open this page in a window that is not private, then press Try again."),
        again,
      ];
    case "lost":
      return [
        heading("The screen cannot reach its server"),
        note("The PasserJack helper does not run on this computer now, or it starts again. The screen tries again every 3 seconds. On Windows, the helper starts again only at your next sign-in to the computer. If this message stays, run this line in a terminal:"),
        open,
        ...npx,
        again,
      ];
    case "broken":
      return [heading("The server of this screen answered with an error"), note(`The error is ${model.status}. Press Try again. If the error stays, run this line in a terminal:`), open, ...npx, again];
    default:
      return [];
  }
}

/**
 * The whole screen for a model. It asks nothing and changes nothing.
 * @param {Document} doc
 * @param {any} model
 * @returns {HTMLElement}
 */
export function screenOf(doc, model) {
  const main = el(doc, "main", { id: "screen", "aria-busy": model.mode === "loading" || model.checking ? "true" : null });
  if (model.mode !== "ready" && model.mode !== "loading") {
    main.append(...messageOf(doc, model));
    return main;
  }
  const loading = model.mode === "loading";
  const checkedAt = model.readAt ? new Date(model.readAt).toLocaleTimeString(undefined, { timeStyle: "short" }) : null;
  const section = (id, title, rows, ...after) => [el(doc, "h2", { id, "data-key": `h:${id}` }, title), el(doc, "ul", { class: "rows", "aria-labelledby": id, "data-key": `rows:${id}` }, rows), ...after];
  main.append(
    el(
      doc,
      "div",
      { class: "top" },
      el(doc, "p", null, loading ? "The tool reads the programs on this computer. This can take some seconds." : model.checking ? "Checking now." : checkedAt ? `Checked at ${checkedAt}.` : ""),
      button(doc, { act: "check", label: "Check again", busy: loading || model.checking }),
    ),
  );
  if (loading) {
    const waits = (list) => list.map(([key, name]) => row(doc, { key, name, state: stateLine(doc, "none", "Checking") }));
    main.append(...section("computer", "This computer", waits(COMPUTER)), ...section("programs", "Programs", waits(PROGRAMS)));
    return main;
  }
  const state = model.state ?? {};
  const changes = listOf(state.changes).filter(Boolean);
  const rest = changes.length - CHANGES_SHOWN;
  main.append(
    ...section("computer", "This computer", computerRows(doc, model)),
    ...section("programs", "Programs", listOf(state.harnesses).filter(Boolean).map((harness) => programRow(doc, model, harness))),
    ...(changes.length
      ? section("changes", "Last changes", changeRows(doc, model, changes), rest > 0 ? el(doc, "p", { class: "note" }, `And ${rest} more. To see each one, run `, el(doc, "code", null, commandOf(state.tool?.version, "changes"))) : null).filter(Boolean)
      : [el(doc, "h2", { "data-key": "h:changes" }, "Last changes"), el(doc, "p", { class: "note" }, "No changes yet. The tool keeps the files from before each change, so you can undo it here.")]),
    ...(textOf(state.tool?.version) ? [el(doc, "p", { class: "foot" }, `PasserJack tool, version ${textOf(state.tool.version)}`)] : []),
  );
  return main;
}

/**
 * Brings `live` to the form of `next` and keeps each node that stays: the row
 * that grows, the button with the focus, the line that a screen reader reads.
 * Nodes meet by `data-key`, else by their place.
 * @param {Element} live
 * @param {Element} next
 */
export function patch(live, next) {
  for (const { name } of [...live.attributes]) if (!next.hasAttribute(name)) live.removeAttribute(name);
  for (const { name, value } of [...next.attributes]) if (live.getAttribute(name) !== value) live.setAttribute(name, value);
  const keyOf = (node) => (node.nodeType === 1 ? node.getAttribute("data-key") : null);
  let at = live.firstChild;
  for (const want of [...next.childNodes]) {
    const key = keyOf(want);
    const fits = (node) => node.nodeType === want.nodeType && node.nodeName === want.nodeName && keyOf(node) === key;
    let have = at;
    if (key !== null) while (have && !fits(have)) have = have.nextSibling;
    if (!have || !fits(have)) {
      live.insertBefore(want, at);
      continue;
    }
    if (have === at) at = at.nextSibling;
    else live.insertBefore(have, at);
    if (want.nodeType === 1) patch(have, want);
    else if (have.nodeValue !== want.nodeValue) have.nodeValue = want.nodeValue;
  }
  while (at) {
    const gone = at;
    at = at.nextSibling;
    gone.remove();
  }
}

// ---------------------------------------------------------------------------
// The page that runs
// ---------------------------------------------------------------------------

/**
 * Starts the screen in `win`. `deps` is for the test: its own `fetch`, clock and key store (`browserKeys`).
 * @param {Window} win
 * @param {{ fetch?: (url: string, init: any) => Promise<Response>, now?: () => number, keys?: { load: () => Promise<any>, make: () => Promise<any> } }} [deps]
 * @returns {{ stop: () => void }}
 */
export function start(win, deps = {}) {
  const doc = win.document;
  const now = deps.now ?? (() => Date.now());
  const ask = deps.fetch ?? ((url, init) => win.fetch(url, init));
  const timers = new Set();
  const listeners = [];
  const openedAt = now();
  let stopped = false;
  const keys = deps.keys ?? browserKeys(win);
  /** The token of this page's session. It is in this variable only. */
  let token = null;
  /** The key pair of this browser, after the first sign-in: `{ id, publicKey, sign }`. */
  let browser = null;
  /** The sign-in that runs now. One at a time. */
  let signing = null;
  /** How many times in a row the server said "known" and then gave no session. */
  let known = 0;
  /** How many requests of the screen wait for a sign-in now. Each one goes again by itself. */
  let held = 0;
  /** The timer of the next question "did a person type the number?". */
  let asking = null;
  let reads = 0;
  let retry = null;
  /** @type {any} */
  const model = { mode: "loading", number: "", run: "passerjack agents", status: null, state: null, checking: false, readAt: 0, stale: null, more: {}, work: {}, copied: null, now: now() };

  const later = (ms, fn) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!stopped) fn();
    }, ms);
    timers.add(timer);
    return timer;
  };
  const wait = (ms) => new Promise((done) => later(ms, () => done(undefined)));
  /**
   * THE LIVE REGION SAYS WHAT IS TRUE NOW. Each sentence comes with the question if it is still true, and each drawing
   * asks it: a person who reads the page with a screen reader meets the region too, long after it spoke.
   */
  let stillTrue = null;
  const say = (words, still) => {
    const said = doc.getElementById("said");
    if (said) said.textContent = words;
    stillTrue = still;
  };
  /** Is this panel in view, in this phase? */
  const inView = (panel, ...phases) => model.mode === "ready" && model.work[panel.slot] === panel && panel.open && phases.includes(panel.phase);
  const byKey = (scope, name) => [...scope.querySelectorAll("[data-key]")].find((node) => node.getAttribute("data-key") === name) ?? null;

  /**
   * Draws the model. The focus stays where it is. When its button goes away
   * with a phase, it moves to the heading of the same plan or job, never to
   * the top of the page.
   * @param {{ title?: string, opener?: string }} [focus]
   */
  function draw(focus) {
    const root = doc.getElementById("screen");
    if (stopped || !root) return;
    model.now = now();
    if (stillTrue && !stillTrue()) say("", null);
    const had = root.contains(doc.activeElement) ? doc.activeElement : null;
    const slot = had?.closest(".work")?.getAttribute("data-key") ?? null;
    patch(root, screenOf(doc, model));
    if (focus?.title) byKey(root, `work:${focus.title}`)?.querySelector("h4")?.focus();
    else if (focus?.opener) {
      const opener = byKey(root, `plan:${focus.opener.id}`);
      const usable = opener && !opener.disabled && !opener.closest("[inert]") ? opener : byKey(root, `row:${focus.opener.slot}`)?.querySelector("h3");
      (usable ?? byKey(root, "check:Check again"))?.focus();
    } else if (had && !had.isConnected && slot) byKey(root, slot)?.querySelector("h4")?.focus();
  }

  // The server ---------------------------------------------------------------

  async function request(method, path, body, bearer) {
    let res;
    try {
      res = await ask(path, {
        method,
        headers: { ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
      });
    } catch {
      return { kind: "lost", status: 0, data: null };
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      // An answer with no JSON: the status says enough.
    }
    const good = data !== null && typeof data === "object";
    const kind = res.status === 401 ? "locked" : res.status === 409 ? "conflict" : res.ok ? "ok" : "refused";
    return { kind, status: res.status, data: good ? data : {} };
  }

  /** A request of the screen, with the token. A token that the server forgot (15 minutes with no request) is made again one time. */
  async function call(method, path, body) {
    for (let tries = 0; ; tries += 1) {
      // The door has the screen (the number, or a browser with no key). It asks by itself, and a request waits for nothing.
      if (!token && (model.mode === "connect" || model.mode === "no-keys")) return { kind: "none", status: 0, data: {} };
      if (!token) {
        held += 1;
        try {
          await signIn();
        } finally {
          held -= 1;
        }
      }
      if (stopped || !token) return { kind: "none", status: 0, data: {} };
      const got = await request(method, path, body, token);
      if (got.kind !== "locked" || tries) return got;
      token = null;
    }
  }

  // The sign-in ----------------------------------------------------------------

  /** The whole screen is a message: the number, no key store, a server error. */
  function show(mode, more = {}) {
    reads += 1;
    Object.assign(model, { mode, checking: false }, more);
    draw();
  }

  /** An answer of a sign-in door that is no session and no number. A door that says "locked" has no key file: its server starts again or is removed. */
  function noDoor(got) {
    if (got.kind === "refused") show("broken", { status: got.status });
    else takesScreen({ kind: "lost" });
  }

  /**
   * THE DOOR. A browser that the screen knows signs a nonce and gets a token.
   * Any other browser shows its public key, gets a number, and shows it: a
   * person types it in a terminal. `number` skips the first step, for the
   * page that waits for its number.
   */
  function signIn(number = false) {
    signing ??= (async () => {
      try {
        if (!browser) {
          try {
            browser = (await keys.load()) ?? (await keys.make());
          } catch {
            if (!stopped) show("no-keys");
            return;
          }
        }
        if (stopped) return;
        if (!number) {
          const asked = await request("POST", "/api/session", { id: browser.id });
          if (stopped) return;
          if (asked.kind === "ok" && isText(TOKEN_RE, asked.data.nonce)) {
            let sig;
            try {
              sig = await browser.sign(`passerjack agents session ${win.location.port} ${asked.data.nonce}`);
            } catch {
              if (!stopped) show("no-keys");
              return;
            }
            const opened = await request("POST", "/api/session/open", { id: browser.id, nonce: asked.data.nonce, sig });
            if (stopped) return;
            if (opened.kind === "ok" && isText(TOKEN_RE, opened.data.token)) {
              token = opened.data.token;
              known = 0;
              // A request that waits for this token goes again by itself. To start the screen again here would
              // start a second request, and a server that refuses its own tokens would get them without end.
              if (!held) enter();
              return;
            }
            if (opened.kind !== "locked") return noDoor(opened);
          } else if (asked.kind !== "locked") return noDoor(asked);
        }
        const got = await request("POST", "/api/enroll", { publicKey: browser.publicKey });
        if (stopped) return;
        if (got.kind === "ok" && got.data.enrolled === true) {
          // A person typed the number. The next turn gets the session. A server that says "known" and then gives none is a server that starts again.
          known += 1;
          if (known > 2) {
            known = 0;
            takesScreen({ kind: "lost" });
          } else later(0, () => void signIn());
        } else if (got.kind === "ok" && isText(NUMBER_RE, got.data.number)) {
          known = 0;
          const fresh = model.mode !== "connect" || model.number !== got.data.number;
          show("connect", { number: got.data.number, run: runLineOf(got.data.run) });
          if (fresh) say(`This browser is not connected. Type the number ${numberWords(got.data.number)} in a terminal.`, () => model.mode === "connect" && model.number === got.data.number);
          // One poll at a time, also when two requests led here.
          if (asking) clearTimeout(asking);
          asking = later(NUMBER_POLL_MS, () => {
            if (model.mode === "connect" && !token) void signIn(true);
          });
        } else noDoor(got);
      } finally {
        signing = null;
      }
    })();
    return signing;
  }

  /** The server refused a token that was just made. The screen says that it has no server, and tries again. */
  function lock() {
    token = null;
    takesScreen({ kind: "lost" });
  }

  /** After a pause or a press of Try again: the state with a token, else the door. */
  const resume = () => (token ? read(false) : signIn());

  /** An answer that is about the whole screen and not about one request. True when it took the screen. */
  function takesScreen(got) {
    if (got.kind === "locked") lock();
    else if (got.kind === "lost") {
      if (model.mode !== "lost") say("The screen cannot reach its server.", () => model.mode === "lost");
      reads += 1;
      model.mode = "lost";
      model.checking = false;
      if (retry) clearTimeout(retry);
      retry = later(RETRY_MS, () => void resume());
      draw();
    } else return false;
    return true;
  }

  /** Reads the state. `fresh` makes the server look again. */
  async function read(fresh) {
    const turn = ++reads;
    model.checking = true;
    draw();
    const got = fresh ? await call("POST", "/api/recheck", {}) : await call("GET", "/api/state");
    if (stopped || turn !== reads) return;
    model.checking = false;
    // No token: the door took the screen (the number, or no server).
    if (got.kind === "none") return;
    model.stale = null;
    if (takesScreen(got)) return;
    if (got.kind === "ok") {
      model.mode = "ready";
      model.state = got.data;
      model.readAt = now();
      followOther();
    } else if (got.kind === "refused") {
      model.mode = "broken";
      model.status = got.status;
    }
    // A conflict says that a change runs now: the rows stay, and the job's own end reads them again.
    draw();
  }

  /** A token is there: the state, and each job that this page follows. */
  function enter() {
    reads += 1;
    model.mode = model.state ? "ready" : "loading";
    void read(false);
    for (const panel of Object.values(model.work)) if (panel.phase === "running") void follow(panel);
  }

  // A change -----------------------------------------------------------------

  const panelOf = (slot, spec, title) => ({ slot, spec, title, phase: "planning", open: true, note: null, plan: null, lines: [], jobId: null, job: null, startedAt: null, stopping: false, turn: 0 });

  async function openPlan(spec, note = null) {
    if (busyReason(model)) return;
    const slot = slotOf(spec);
    for (const other of Object.values(model.work)) if (other.phase !== "ended") other.open = false;
    const name = listOf(model.state?.harnesses).find((h) => h?.id === spec.harness)?.name ?? null;
    const panel = panelOf(slot, spec, confirmWords(spec.action, name));
    model.work[slot] = panel;
    draw({ title: slot });
    const got = await call("POST", "/api/plan", spec);
    // A plan that the person closed takes no late answer. Another plan in its place closed it (above).
    if (stopped || !panel.open) return;
    if (got.kind === "ok" && got.data.planId) {
      panel.phase = "plan";
      panel.plan = got.data;
      panel.note = note;
      say(note ?? "The plan is ready. Read it before you press the button.", () => inView(panel, "plan"));
    } else {
      panel.phase = "refused";
      panel.lines = listOf(got.data?.lines);
      panel.note =
        got.kind === "conflict"
          ? "Another change runs now. Wait until it ends, then try again."
          : got.kind === "lost"
            ? "The screen lost its server before the plan came. Nothing changed."
            : got.kind === "none"
              ? "This browser is not connected to the screen now. Nothing changed."
              : got.kind === "ok"
                ? // The tool answered, and its plan has no change to say yes to: a refusal, or nothing to do.
                  panel.lines.length
                  ? "There is nothing to apply. The lines say why. Nothing changed."
                  : "There is nothing to apply. Nothing changed."
                : `The server did not make a plan (${got.status}). Nothing changed.`;
      if (takesScreen(got)) return;
      say(panel.note, () => inView(panel, "refused"));
      if (got.kind === "conflict") void read(false);
    }
    draw();
  }

  async function confirm(slot) {
    const panel = model.work[slot];
    if (panel?.phase !== "plan" || !panel.open || !listOf(panel.plan.lines).length || busyReason(model)) return;
    panel.phase = "starting";
    draw({ title: slot });
    const got = await call("POST", "/api/apply", { planId: panel.plan.planId });
    if (stopped) return;
    if (got.kind === "ok" && got.data.jobId) {
      Object.assign(panel, { phase: "running", jobId: String(got.data.jobId), startedAt: now() });
      say(`${panel.title}. ${jobWords(null)}`, () => inView(panel, "running"));
      draw();
      void follow(panel);
      return;
    }
    panel.phase = "refused";
    if (got.kind === "conflict" && !got.data.jobId) {
      // The server names a change that runs, and this answer names none. A job of the last read is this refused one.
      if (model.state?.job) model.state.job = null;
      await openPlan(panel.spec, "That plan is out of date. This is the new plan. Read it before you press the button.");
      return;
    }
    panel.note =
      got.kind === "conflict"
        ? "Another change started first. Wait until it ends, then try again."
        : got.kind === "lost"
          ? "The screen lost its server when it sent this. Read the row before you try again."
          : got.kind === "none"
            ? "This browser is not connected to the screen now. Nothing changed."
            : `The server did not start this change (${got.status}). Nothing changed.`;
    if (takesScreen(got)) return;
    say(panel.note, () => inView(panel, "refused"));
    draw();
    if (got.kind === "conflict") void read(false);
  }

  /** Asks for the job once a second until it ends. */
  async function follow(panel) {
    const turn = ++panel.turn;
    let lost = 0;
    for (;;) {
      const got = await call("GET", `/api/job/${encodeURIComponent(panel.jobId)}`);
      if (stopped || panel.turn !== turn) return;
      if (got.kind === "none") return;
      if (got.kind === "locked") {
        lock();
        return;
      }
      if (got.kind === "ok" && got.data.state) {
        lost = 0;
        const fresh = listOf(got.data.lines).slice(listOf(panel.job?.lines).length);
        panel.job = got.data;
        if (got.data.state !== "running") {
          finish(panel);
          return;
        }
        if (fresh.length) say(fresh.join(". "), () => inView(panel, "running"));
      } else if (got.status === 404) {
        panel.job = { state: "unknown", exit: null, lines: listOf(panel.job?.lines), needsYou: [] };
        finish(panel);
        return;
      } else if (got.kind === "lost" && ++lost >= LOST_AFTER && model.mode === "ready") takesScreen(got);
      draw();
      await wait(model.mode === "ready" ? POLL_MS : RETRY_MS);
      if (stopped || panel.turn !== turn) return;
    }
  }

  function finish(panel) {
    panel.phase = "ended";
    if (model.state?.job?.id === panel.jobId) model.state.job = null;
    model.stale = panel.slot;
    say(`${panel.title}. ${jobWords(panel.job)}`, () => inView(panel, "ended"));
    void read(true);
  }

  /** A change that this page did not start (another tab, or this tab before a reload): its lines and its Stop show at the top. */
  function followOther() {
    const job = model.state?.job;
    if (job?.state !== "running") return;
    if (Object.values(model.work).some((panel) => panel.phase === "starting" || panel.jobId === String(job.id))) return;
    const panel = Object.assign(panelOf("other", {}, "The other change"), { phase: "running", jobId: String(job.id) });
    model.work.other = panel;
    void follow(panel);
  }

  async function stop(slot) {
    const panel = model.work[slot];
    if (panel?.phase !== "running" || panel.stopping) return;
    panel.stopping = true;
    draw();
    const got = await call("POST", `/api/job/${encodeURIComponent(panel.jobId)}/stop`, {});
    if (stopped || got.kind === "ok" || panel.phase !== "running") return;
    // The server did not take it: the button comes back.
    panel.stopping = false;
    if (got.kind === "locked") lock();
    else say("The server did not stop the change. Press Stop again.", () => inView(panel, "running") && !panel.stopping);
    draw();
  }

  function close(slot) {
    const panel = model.work[slot];
    if (!panel) return;
    panel.open = false;
    if (slot === "other") delete model.work.other;
    const { action, harness, changeId } = panel.spec;
    draw({ opener: { id: `${action}:${harness ?? changeId ?? ""}`, slot } });
  }

  async function copy(text) {
    let ok = true;
    try {
      await win.navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    if (stopped) return;
    const copied = { text, ok };
    model.copied = copied;
    say(ok ? "Copied." : "The browser did not copy the line. Select it, then copy it.", () => model.copied === copied);
    draw();
    later(COPIED_MS, () => {
      if (model.copied !== copied) return;
      model.copied = null;
      draw();
    });
  }

  // The person ----------------------------------------------------------------

  function press(event) {
    const target = event.target?.closest?.("button[data-do]");
    if (!target || target.disabled || target.getAttribute("aria-disabled") === "true") return;
    const { do: act, slot, harness, action, change, text } = target.dataset;
    if (act === "check") {
      say("Checking now.", () => model.checking);
      void read(true);
    } else if (act === "retry") void resume();
    else if (act === "more") {
      model.more[harness] = !model.more[harness];
      draw();
    } else if (act === "plan") void openPlan(harness ? { harness, action } : change ? { action, changeId: change } : { action });
    else if (act === "confirm") void confirm(slot);
    else if (act === "close") close(slot);
    else if (act === "stop") void stop(slot);
    else if (act === "copy") void copy(text);
  }

  /** The person did a step in Codex, in a terminal or in a sign-in tab, and comes back. Only a state that waits for that is read again. */
  function comeBack() {
    if (doc.visibilityState === "hidden" || model.mode !== "ready" || model.checking || busyReason(model)) return;
    if (Object.values(model.work).some((panel) => panel.open && panel.phase !== "ended")) return;
    const open = ["needs-you", "problem", "not-installed", ...(now() - openedAt < SETUP_MS ? ["ready"] : [])];
    const waits = model.state?.signIn?.state !== "ok" || listOf(model.state?.harnesses).some((h) => open.includes(h?.light));
    if (waits && now() - model.readAt >= RETURN_MS) void read(true);
  }

  const on = (target, name, fn) => {
    target.addEventListener(name, fn);
    listeners.push(() => target.removeEventListener(name, fn));
  };
  on(doc, "click", press);
  on(win, "focus", comeBack);
  on(doc, "visibilitychange", comeBack);

  // A link of an older tool put a key in the fragment. This page takes none, and the address shows none.
  if (win.location.hash) win.history.replaceState(null, "", win.location.pathname + win.location.search);
  draw();
  void signIn();
  return {
    stop() {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      for (const off of listeners) off();
    },
  };
}

if (typeof document !== "undefined" && document.body?.dataset.screen === "agents") start(window);
