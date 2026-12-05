/**
 * A QUESTION OF CLAUDE CODE, AS PURE RULES (slice B of
 * `docs/plans/2026-12-03-agents-like-being-there/index.html`, sections 5.2 to
 * 5.4): how the plugin reads the input of `AskUserQuestion`, builds the answer
 * that it prints, and reads an answer that came from Claude Code.
 *
 * TWO COPIES. `src/lib/agent-ask-rules.ts` is the server's half. One fixture
 * file, `tests/fixtures/agent-ask-cases.json`, pins the two:
 * `tests/unit/agent-ask-rules.test.ts` runs each half over each case. Change
 * both halves and the fixture in the same commit.
 *
 * NO IMPORTS, and no clock, file or network. A digest comes in as an argument
 * (`sha256`: the lower-case hex SHA-256 of a text in UTF-8). `hook-core.mjs`
 * takes `stableJson` and `codePoints` from here, so this file ships with the
 * agent bridge too (`BRIDGE_FILES` in `src/lib/agent-bridge-script.ts`).
 */

/** The tool that asks the person one to four questions. */
export const ASK_TOOL = "AskUserQuestion";
/**
 * The version of the question protocol. The hook sends it as `ask` in the
 * request post. A server that knows it answers `ask` there, and puts it in
 * `ASK_DOOR_HEADER` on each answer of the poll door.
 */
export const ASK_PROTOCOL = 1;
/** On each answer of `GET /api/sessions/<id>/permissions/<requestKey>`, the 401 too: the server knows questions. */
export const ASK_DOOR_HEADER = "x-passerjack-ask";
/** The longest input of a question that is sent, in code points. A longer one is NEVER cut: `inputTooLong`. */
export const MAX_ASK_INPUT_CHARS = 32_000;
/** The most questions of one call (Claude Code's own schema). */
export const MAX_ASK_QUESTIONS = 4;
/** The longest own words for one question, in code points, after a trim. */
export const MAX_OWN_WORDS_CHARS = 500;

/**
 * Each word that a hook can report at the close of a question, with the `by`
 * that goes with it. `released`: the hook let go of a background agent's
 * question that PasserJack cannot answer, so that Claude Code draws it. The
 * server writes the same word for the owner's "Show it in Claude Code".
 */
export const OUTCOME_BY = Object.freeze({
  used: "owner",
  program: "terminal",
  timeout: "terminal",
  "no-answer": "terminal",
  dismissed: "terminal",
  "not-used-program": "terminal",
  "not-used-timeout": "terminal",
  "not-used-dismissed": "terminal",
  rejected: "terminal",
  ended: "session",
  unseen: "session",
  "not-sent": "gone",
  lost: "gone",
  released: "gone",
});
/** The words that PostToolUse proves. One of them replaces a weak word for 2 minutes after the close. */
export const STRUCTURED_OUTCOMES = Object.freeze(["used", "program", "timeout", "not-used-program", "not-used-timeout"]);
/** The words with no proof of what closed the question. */
export const WEAK_OUTCOMES = Object.freeze(["no-answer", "dismissed", "not-used-dismissed", "ended", "unseen", "lost"]);

/**
 * THE VERSIONS OF CLAUDE CODE THAT WERE WALKED (2026-12-03: 2.1.332 and
 * 2.1.335, on the owner's setup; 2.1.333, 2.1.334 and 2.1.336 with plugin 0.6.0 itself on
 * the evening of 2026-12-03, `/tmp/pj-agents/walk/`). Below the first, a question shows and takes
 * no answer. Above the last, the hook takes part until that version refuses
 * one printed answer (`claudeAnswers`). Raise the last one with a new walk.
 */
export const ASK_CLAUDE_FROM = "2.1.332";
export const ASK_CLAUDE_WALKED = "2.1.336";

/**
 * The answer that Claude Code writes for a question that the person skipped
 * (its own reserved label, read from 2.1.335). It is no answer.
 */
export const SKIPPED_ANSWER = "[No preference]";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INPUT_KEYS = new Set(["questions"]);
const QUESTION_KEYS = new Set(["question", "header", "multiSelect", "options"]);
const OPTION_KEYS = new Set(["label", "description", "preview"]);
const UPDATED_KEYS = new Set(["questions", "answers", "annotations"]);

/**
 * @typedef {{ label: string, description: string | null, preview: string | null }} AskOption
 * @typedef {{ header: string, question: string, multiSelect: boolean, options: AskOption[] }} AskQuestion
 * @typedef {{ o: number[], own: string | null }} AskPick
 * @typedef {{ o: number[], own: boolean }} AskReportedPick
 * @typedef {{ questions: unknown, answers: Record<string, string>, annotations?: Record<string, { preview: string }> }} AskUpdatedInput
 */

/** The characters of a text as Postgres's `char_length` counts them: code points. */
export function codePoints(text) {
  return Array.from(text).length;
}

/** JSON with every object's keys in order, so two inputs compare equal however their keys were ordered. */
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.has(key));
}

function filled(value) {
  return typeof value === "string" && value.trim() !== "";
}

function textOrNone(value) {
  return value === undefined || typeof value === "string";
}

function distinct(values) {
  return new Set(values).size === values.length;
}

/**
 * What draws nothing, or what a font can draw as nothing: `UNSEEN_LABEL_CHARS`
 * of the server's `src/lib/unsafe-text-chars.ts`, which has the reasons. Global,
 * for `String.prototype.replace` only.
 */
export const UNSEEN_LABEL_CHARS =
  /(?! )[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\p{Z}\u2800\uFFF9-\uFFFC\u{13430}-\u{1345F}]/gu;

/** A label as a person sees it, to compare two of them. The label itself goes out as it is. */
function labelAsSeen(label) {
  return label.replace(UNSEEN_LABEL_CHARS, "").replace(/ +/g, " ").trim();
}

/**
 * THE QUESTIONS OF A TOOL INPUT, or null when its shape is not the one that
 * the card draws. It fails closed: the owner never approves a field that the
 * card did not draw, and the hook never prints an answer for such an input.
 *   - the input holds `questions` and no other key, with one to four entries;
 *   - a question holds `question`, `header`, `options` and `multiSelect`
 *     (absent is false) and no other key;
 *   - an option holds `label`, `description` and `preview` and no other key
 *     (an absent description or preview is null);
 *   - no question, header or label is blank, and each question has an option;
 *   - the question texts are distinct, because an answer is keyed by its
 *     question's text, and the labels of one question are distinct, also as a
 *     person sees them (`labelAsSeen`): the owner could not tell them apart.
 *
 * @param {unknown} toolInput
 * @returns {AskQuestion[] | null}
 */
export function askQuestions(toolInput) {
  if (!isRecord(toolInput) || !onlyKeys(toolInput, INPUT_KEYS)) return null;
  const { questions } = /** @type {{ questions?: unknown }} */ (toolInput);
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > MAX_ASK_QUESTIONS) return null;
  const out = [];
  for (const q of questions) {
    if (!isRecord(q) || !onlyKeys(q, QUESTION_KEYS) || !filled(q.question) || !filled(q.header)) return null;
    if (q.multiSelect !== undefined && typeof q.multiSelect !== "boolean") return null;
    if (!Array.isArray(q.options) || q.options.length < 1) return null;
    const options = [];
    for (const o of q.options) {
      if (!isRecord(o) || !onlyKeys(o, OPTION_KEYS) || !filled(o.label)) return null;
      if (!textOrNone(o.description) || !textOrNone(o.preview)) return null;
      options.push({ label: o.label, description: o.description ?? null, preview: o.preview ?? null });
    }
    const seen = options.map((o) => labelAsSeen(o.label));
    if (seen.includes("") || !distinct(seen)) return null;
    out.push({ header: q.header, question: q.question, multiSelect: q.multiSelect === true, options });
  }
  return distinct(out.map((q) => q.question)) ? out : null;
}

/**
 * The `toolInput` that the hook posts for a question: the JSON of the input
 * with its keys in order. Over `MAX_ASK_INPUT_CHARS` code points it is never
 * cut: none goes, and `inputTooLong` says so.
 *
 * @param {unknown} toolInput
 * @returns {{ toolInput: string | null, inputTooLong: boolean }}
 */
export function askInput(toolInput) {
  const text = stableJson(toolInput ?? null);
  return codePoints(text) > MAX_ASK_INPUT_CHARS ? { toolInput: null, inputTooLong: true } : { toolInput: text, inputTooLong: false };
}

/**
 * The text of a question's call digest, the same at PreToolUse,
 * PermissionRequest and PostToolUse. Only the name and the questions: the
 * input of PostToolUse also holds the answers.
 *
 * @param {unknown} toolInput
 */
export function askCallText(toolInput) {
  return stableJson([ASK_TOOL, { questions: isRecord(toolInput) ? (toolInput.questions ?? null) : null }]);
}

/** The text of the hash of an `answers` object: what the hook printed, or what Claude Code reports. */
export function answersText(answers) {
  return stableJson(answers ?? {});
}

/**
 * THE ONE STRING OF A MULTI-SELECT ANSWER, as Claude Code joins it (2.1.335):
 * a value with ", " or a double quote goes in as JSON text.
 *
 * @param {readonly string[]} values
 */
export function joinAnswer(values) {
  return values.map((v) => (v.includes(", ") || v.includes('"') ? JSON.stringify(v) : v)).join(", ");
}

/**
 * The values of a joined string, or null when it is not one that `joinAnswer`
 * makes. The reverse of the join, as Claude Code reads it (2.1.335).
 *
 * @param {string} joined
 * @returns {string[] | null}
 */
export function splitAnswer(joined) {
  const out = [];
  let rest = joined;
  for (;;) {
    if (rest.startsWith('"')) {
      const quoted = /^"(?:[^"\\]|\\.)*"/s.exec(rest);
      if (!quoted) return null;
      try {
        out.push(JSON.parse(quoted[0]));
      } catch {
        return null;
      }
      rest = rest.slice(quoted[0].length);
    } else {
      const at = rest.indexOf(", ");
      const value = at === -1 ? rest : rest.slice(0, at);
      if (value.includes('"')) return null;
      out.push(value);
      rest = at === -1 ? "" : rest.slice(at);
    }
    if (rest === "") return out;
    if (!rest.startsWith(", ")) return null;
    rest = rest.slice(2);
    if (rest === "") return null;
  }
}

/** Are these the option indexes of one question: whole numbers in range, each one once, in ascending order? */
function optionIndexes(question, o) {
  return Array.isArray(o) && o.every((n, i) => Number.isSafeInteger(n) && n >= 0 && n < question.options.length && (i === 0 || n > o[i - 1]));
}

/**
 * THE OWNER'S PICKS FROM THE POLL, checked against the hook's own questions,
 * or null. One pick for each question, in order. A single-select has one
 * option or own words and never both. A multi-select has one option or more,
 * or own words, or both.
 *
 * @param {readonly AskQuestion[]} questions
 * @param {unknown} raw
 * @returns {AskPick[] | null}
 */
export function ownerPicks(questions, raw) {
  if (!Array.isArray(raw) || raw.length !== questions.length) return null;
  const out = [];
  for (const [i, pick] of raw.entries()) {
    const question = questions[i];
    if (!isRecord(pick) || !optionIndexes(question, pick.o)) return null;
    const own = pick.own ?? null;
    if (own !== null && (!filled(own) || codePoints(own) > MAX_OWN_WORDS_CHARS)) return null;
    const given = pick.o.length + (own === null ? 0 : 1);
    if (given === 0 || (!question.multiSelect && given !== 1)) return null;
    out.push({ o: pick.o, own });
  }
  return out;
}

/**
 * The `answers` that the picks say, keyed by the question's text: for a
 * single-select the label or the own words, for a multi-select the one joined
 * string, with the own words last.
 *
 * @param {readonly AskQuestion[]} questions
 * @param {readonly AskPick[]} picks
 * @returns {Record<string, string>}
 */
export function askAnswers(questions, picks) {
  // `fromEntries` makes an own key of any text, `__proto__` too.
  return Object.fromEntries(
    questions.map((q, i) => {
      const values = [...picks[i].o.map((n) => q.options[n].label), ...(picks[i].own === null ? [] : [picks[i].own])];
      return [q.question, q.multiSelect ? joinAnswer(values) : values[0]];
    }),
  );
}

/**
 * THE CHECK BEFORE THE PRINT, on the object itself. A wrong shape is not
 * harmless: it closes the dialog with no answer, or it denies the call. The
 * object has no key other than `questions`, `answers` and `annotations`, and
 * `answers` has exactly one filled text for each question, under its own text.
 *
 * @param {readonly AskQuestion[]} questions
 * @param {unknown} updatedInput
 */
export function printable(questions, updatedInput) {
  if (!isRecord(updatedInput) || !onlyKeys(updatedInput, UPDATED_KEYS)) return false;
  const { answers } = updatedInput;
  if (!isRecord(answers) || Object.keys(answers).length !== questions.length) return false;
  return questions.every((q) => Object.hasOwn(answers, q.question) && filled(answers[q.question]));
}

/**
 * THE OWNER'S ANSWER AS THE HOOK PRINTS IT, or null when one rule of the
 * check fails: then the hook prints nothing, the dialog stays, and the row
 * closes as `not-sent`. The answer names the input by its hash, and the labels
 * come from the hook's OWN copy of the questions. The preview of a chosen
 * option of a single-select goes with it, as a pick in Claude Code carries it.
 * `hash` is what the hooks' state keeps as `handed.hash`.
 *
 * @param {{ toolInput: unknown, posted: string, answer: unknown, sha256: (text: string) => string }} args
 *   `toolInput`: the hook's own input. `posted`: the `toolInput` text that it
 *   posted. `answer`: the poll's answer.
 * @returns {{ decisionId: string, hash: string, updatedInput: AskUpdatedInput } | null}
 */
export function ownerAnswer({ toolInput, posted, answer, sha256 }) {
  if (!isRecord(answer) || answer.state !== "allowed") return null;
  if (typeof answer.decisionId !== "string" || !UUID_RE.test(answer.decisionId)) return null;
  if (answer.inputHash !== sha256(posted)) return null;
  const questions = askQuestions(toolInput);
  const picks = questions && ownerPicks(questions, answer.picks);
  if (!questions || !picks) return null;
  const previews = questions.flatMap((q, i) => {
    const preview = !q.multiSelect && picks[i].o.length === 1 ? q.options[picks[i].o[0]].preview : null;
    return preview ? [[q.question, { preview }]] : [];
  });
  const answers = askAnswers(questions, picks);
  const updatedInput = {
    questions: /** @type {{ questions: unknown }} */ (toolInput).questions,
    answers,
    ...(previews.length ? { annotations: Object.fromEntries(previews) } : {}),
  };
  return printable(questions, updatedInput) ? { decisionId: answer.decisionId, hash: sha256(answersText(answers)), updatedInput } : null;
}

/**
 * THE PICKS OF AN ANSWER THAT CLAUDE CODE REPORTS (`tool_response.answers` of
 * PostToolUse), for the close: option indexes, and whether own words were
 * given. Never a text. `{ o: [], own: false }` says that the hook read no
 * answer to that question: it has none (the timer, a skip), or its string is
 * not one that the join makes.
 *
 * A single-select is never split: its value is one label or the person's own
 * words, and a label can hold ", ".
 *
 * @param {readonly AskQuestion[]} questions
 * @param {unknown} answers
 * @returns {AskReportedPick[]}
 */
export function reportedPicks(questions, answers) {
  return questions.map((q) => {
    const value = isRecord(answers) && Object.hasOwn(answers, q.question) ? answers[q.question] : null;
    if (typeof value !== "string" || value === "" || value === SKIPPED_ANSWER) return { o: [], own: false };
    const values = q.multiSelect ? splitAnswer(value) : [value];
    if (!values) return { o: [], own: false };
    const found = values.map((v) => q.options.findIndex((o) => o.label === v));
    return { o: [...new Set(found.filter((n) => n !== -1))].sort((a, b) => a - b), own: found.includes(-1) };
  });
}

// ---------------------------------------------------------------------------
// The outcome of a question, from structure only (section 5.2). Claude Code's
// prose in `tool_response` is never read: another hook writes its own words
// there.

/** The `not-used` word of a plain one: an answer from PasserJack was there, and it was not used. Any other word stays. */
export function notUsedOutcome(word) {
  if (word === "program") return "not-used-program";
  if (word === "timeout") return "not-used-timeout";
  return word === "dismissed" || word === "no-answer" ? "not-used-dismissed" : word;
}

/**
 * WHAT A PostToolUse OF A QUESTION SAYS, as an outcome and its picks.
 *   - `afkTimeoutMs`: the timer ended the question. Its `answers` can hold a
 *     selection.
 *   - the reported answers are the printed ones (`handed.hash`): `used`.
 *     When both places gave the same answer this is still true.
 *   - an answer to one of the questions: somebody answered in Claude Code.
 *   - `answers` with none of them: Claude Code did not take what was printed
 *     (`rejected`), or the call ended with no answer.
 *   - no `answers` object at all, a shape that this code does not know:
 *     `unseen`, and never `rejected`, which would turn the answers off.
 *
 * @param {{ toolInput: unknown, response: unknown, handed: { hash: string } | null, sha256: (text: string) => string }} args
 * @returns {{ word: string, picks: AskReportedPick[] | null }}
 */
export function reportedOutcome({ toolInput, response, handed, sha256 }) {
  const answers = isRecord(response) && isRecord(response.answers) ? response.answers : null;
  const questions = askQuestions({ questions: isRecord(toolInput) ? toolInput.questions : null });
  const picks = questions && answers ? reportedPicks(questions, answers) : null;
  if (isRecord(response) && Number.isFinite(response.afkTimeoutMs)) return { word: handed ? "not-used-timeout" : "timeout", picks };
  if (!answers) return { word: "unseen", picks: null };
  if (handed && sha256(answersText(answers)) === handed.hash) return { word: "used", picks: null };
  const texts = questions ? questions.map((q) => q.question) : Object.keys(answers);
  const given = texts.some((text) => Object.hasOwn(answers, text) && typeof answers[text] === "string" && answers[text] !== "");
  if (given) return { word: handed ? "not-used-program" : "program", picks };
  return { word: handed ? "rejected" : "no-answer", picks: null };
}

/** The outcomes whose close carries the picks (`AskClosePost`). */
const OUTCOMES_WITH_PICKS = new Set(["program", "timeout", "not-used-program", "not-used-timeout"]);

/**
 * The hook's close of a question row, as `POST .../permissions/<requestKey>`
 * takes it.
 *
 * @param {{ word: string, picks?: AskReportedPick[] | null }} outcome
 * @param {string | null} [decisionId] The answer that Claude Code took, with `used`.
 */
export function askClose(outcome, decisionId = null) {
  return {
    action: "close",
    by: OUTCOME_BY[outcome.word],
    outcome: outcome.word,
    ...(outcome.word === "used" && decisionId ? { decisionId } : {}),
    ...(outcome.picks && OUTCOMES_WITH_PICKS.has(outcome.word) ? { picks: outcome.picks } : {}),
  };
}

/** The three numbers of a Claude Code version, or null for any other text (a name after the numbers is not walked). */
function versionNumbers(version) {
  const match = /^([0-9]{1,6})\.([0-9]{1,6})\.([0-9]{1,6})$/.exec(typeof version === "string" ? version : "");
  return match ? match.slice(1).map(Number) : null;
}

/** Is version `a` at least version `b`? Both must be three numbers. */
function atLeast(a, b) {
  const i = a.findIndex((n, at) => n !== b[at]);
  return i === -1 || a[i] > b[i];
}

/** Is this version of Claude Code at most the last one that was walked (and at least the first)? */
export function claudeWalked(version) {
  const v = versionNumbers(version);
  return Boolean(v && atLeast(v, versionNumbers(ASK_CLAUDE_FROM)) && atLeast(versionNumbers(ASK_CLAUDE_WALKED), v));
}

/**
 * THE VERSION GATE: does the hook answer questions of this Claude Code? A
 * walked version, yes. A newer one, until it refused one printed answer
 * (`off`, the versions in `answers-off.json`). An older one, and a version
 * that cannot be read, no: the question shows and cannot be answered.
 *
 * @param {string | null} version
 * @param {readonly string[]} off
 */
export function claudeAnswers(version, off) {
  if (claudeWalked(version)) return true;
  const v = versionNumbers(version);
  return Boolean(v && atLeast(v, versionNumbers(ASK_CLAUDE_FROM)) && !off.includes(/** @type {string} */ (version)));
}
