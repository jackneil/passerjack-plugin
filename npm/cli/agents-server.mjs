/**
 * THE LOCAL SERVER OF THE AGENTS SCREEN ("Agents on this computer"). It gives
 * one page to this computer's own browser, and a small API with a closed set
 * of actions to that page. `agents-engine.mjs` does the work; this file is
 * the door.
 *
 * WHY EACH RULE IS HERE. The port is fixed, so every page that a browser on
 * this computer shows can send requests to it, and so can every program of
 * every user of this computer. A button of the screen writes the settings of
 * other programs and starts them. So:
 *
 *   - THE ADDRESS is 127.0.0.1 and nothing else.
 *   - THE HOST must be exactly `127.0.0.1:<port>`, else 421 with no body: a
 *     DNS name that an attacker points at 127.0.0.1 is a page of the
 *     attacker's origin that could read each answer. `localhost:<port>` is
 *     ANOTHER ORIGIN, and on many systems it is `::1` first, a port that
 *     another user of this computer can take. A page there could show the
 *     number of that user's own browser, and the person would type it. So the
 *     screen has ONE origin: a GET of `/` for `localhost` gets a redirect to
 *     the 127.0.0.1 address and opens nothing, and the server also holds
 *     `[::1]:<port>` with a listener that does only that (`guardLoopback6`).
 *   - THE KEY of the state file is THE TOOL'S SECRET. It is 32 random bytes in
 *     a 0600 file. It never goes to a browser, never goes on the wire, and is
 *     never in a line or an answer (`send` checks). It proves two things, each
 *     with an HMAC: that this server is the screen (`/proof/<nonce>`), and
 *     that a request to a door of the tool comes from the tool (`/tool/...`).
 *     The file is read for each request: a file that is gone locks everything.
 *   - A BROWSER HAS ITS OWN KEY PAIR (ECDSA P-256, made in the page, private
 *     key not extractable). The page sends the public key (`/api/enroll`) and
 *     gets a number of six digits. A person types that number in a terminal
 *     (`passerjack agents`), and the tool approves it at `/tool/approve`. Only
 *     then is the browser in the list (`agents-browsers.json`, at most
 *     `MAX_BROWSERS`). A page of the list signs a nonce (`/api/session`,
 *     `/api/session/open`) and gets a token that this process keeps in memory
 *     for `SESSION_IDLE_MS` after its last request. Each other `/api/`
 *     request sends the token as a bearer. Nothing is in a cookie (a cookie
 *     of 127.0.0.1 goes to every port) or in an address (a request with a
 *     query is 404).
 *   - NO REQUEST LOCKS THE DOOR FOR THE NEXT ONE. There is no count of wrong
 *     tries: every program of this computer could then lock the person out.
 *     Each refusal of a sign-in is the same 401.
 *   - A POST needs `application/json`, which no form and no simple request of
 *     another origin can send, and an `Origin` that is the page's own. The
 *     sign-in doors need the `Origin` to be there. No CORS header is ever
 *     sent, and OPTIONS is 405, so no preflight passes.
 *   - A DOOR OF THE TOOL (`/tool/...`) refuses each request that has an
 *     `Origin` or a `Sec-Fetch-Site`: a browser sends them, the tool does
 *     not. So no page reaches such a door, the screen's own page included.
 *     The request has a new nonce, its time and an HMAC of both under the
 *     key. The server keeps no nonce that a caller with no key sent: it
 *     remembers only the nonces of good requests, for `TOOL_NONCE_MS`.
 *   - A FILE is served by an exact name from a table, never by a path that is
 *     made from the request.
 *
 * WHAT STAYS OPEN. A program that takes the port while the helper is off can
 * serve its own script on this page's origin. That script can USE the
 * browser's key (it cannot read it) while its tab is open, also after the
 * real helper is back. The helper starts at each sign-in and listens alone on
 * the port, the tool asks for the proof before it opens a browser, and doctor
 * names another program on the port. A user of this computer who is not the
 * person can fill the list of browsers that wait (`MAX_PENDING`): the page
 * then shows a new number, and no browser of that user gets in without the
 * person's own typed number.
 *
 * It prints fixed words, counts and status codes only.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

/** The one address that the server listens on. */
export const SCREEN_HOST = "127.0.0.1";

/**
 * THE ONE PORT. A website can only link to the page, and it cannot ask which
 * port the page has, so the port is the same on each computer. Another
 * program that has it is a finding, never a reason for a second port.
 */
export const SCREEN_PORT = 47274;

/** Is `port` a port that the screen can have? */
export const isScreenPort = (port) => Number.isInteger(port) && port >= 1024 && port <= 65535;

/** `PASSERJACK_AGENTS_PORT` (for tests), else the port of the state file, else the one port. */
export function screenPort(env, screen = /** @type {{ port?: unknown } | null} */ (null)) {
  return [env.PASSERJACK_AGENTS_PORT, screen?.port].map(Number).find(isScreenPort) ?? SCREEN_PORT;
}

/** A key of the screen: 32 random bytes as hex. */
export const SCREEN_KEY_RE = /^[0-9a-f]{64}$/;

/** How many browsers the screen knows. One more takes the place of the browser that was used longest ago. */
export const MAX_BROWSERS = 8;

/** A browser that waits for its number: how many at one time, and how long after its last request. */
export const MAX_PENDING = 8;
export const PENDING_MS = 5 * 60_000;

/** The nonce of one sign-in: how long it is good, and how many are open at one time. */
export const NONCE_MS = 60_000;
export const MAX_NONCES = 64;

/** The token of a page: how long it is good after its last request, and how many at one time. */
export const SESSION_IDLE_MS = 15 * 60_000;
export const MAX_SESSIONS = 16;

/** A request of the tool: how far its time can be from this clock, and how long its nonce is kept (twice that). */
export const TOOL_SKEW_MS = 60_000;
export const TOOL_NONCE_MS = 2 * TOOL_SKEW_MS;

/** The doors of the tool. */
export const TOOL_DOORS = ["pending", "approve", "forget", "quit"];

/**
 * HOW LONG THE TOOL WAITS FOR AN ANSWER OF THE PORT, in each request. Windows waits about 2 s before it says that
 * nobody listens, so a shorter time reads a port with no listener as a program that does not answer.
 */
export const ANSWER_MS = 5000;

/** A body is one small object of closed words. */
export const MAX_BODY_BYTES = 4096;

/** On every answer, also an error. */
export const SCREEN_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  // Another site cannot load a file of the screen to find out that it is here, and holds no handle on its window.
  "cross-origin-resource-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
};

/** THE FILES OF THE PAGE, by the exact request target. */
export const SCREEN_FILES = new Map([
  ["/", { name: "index.html", type: "text/html; charset=utf-8" }],
  ["/app.js", { name: "app.js", type: "text/javascript; charset=utf-8" }],
  ["/app.css", { name: "app.css", type: "text/css; charset=utf-8" }],
  ["/mark.svg", { name: "mark.svg", type: "image/svg+xml" }],
]);

const JOB_RE = /^\/api\/job\/([0-9a-f]{32})(\/stop)?$/;
const PROOF_RE = /^\/proof\/([0-9a-f]{64})$/;
const TOOL_RE = new RegExp(`^/tool/(${TOOL_DOORS.join("|")})$`);
const SIGN_IN = new Set(["/api/enroll", "/api/session", "/api/session/open"]);
const HEX64_RE = /^[0-9a-f]{64}$/;
const BROWSER_ID_RE = /^[0-9a-f]{32}$/;
const NUMBER_RE = /^[0-9]{6}$/;
/** A coordinate of a P-256 point (32 bytes) and a signature (64 bytes, r then s), as base64url with no padding. */
const COORD_RE = /^[A-Za-z0-9_-]{43}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;

/** Is `b` a whole entry of the list of browsers: `{ id, x, y, addedAt, usedAt }`? */
export const wholeBrowser = (b) =>
  b !== null && typeof b === "object" && BROWSER_ID_RE.test(b.id) && COORD_RE.test(b.x) && COORD_RE.test(b.y) && Number.isSafeInteger(b.addedAt) && Number.isSafeInteger(b.usedAt);

export const newScreenKey = () => crypto.randomBytes(32).toString("hex");

const digest = (text) => crypto.createHash("sha256").update(text).digest();

/** Are two keys the same? By their digests, so the time does not say where they differ, and a length never throws. */
export function sameKey(a, b) {
  return crypto.timingSafeEqual(digest(String(a)), digest(String(b)));
}

/** The proof that a server holds `key`: it names this use and the port, so it is no answer to anything else. */
export function screenProof(key, port, nonce) {
  return crypto.createHmac("sha256", Buffer.from(key, "hex")).update(`passerjack agents screen ${port} ${nonce}`).digest("hex");
}

/**
 * WHO ANSWERS ON THE PORT. The key never goes on the wire.
 *   - "ours": it proved that it holds `key`.
 *   - "another": it is a screen of PasserJack with another key, so another
 *     user of this computer has it.
 *   - "other": a program answered, and the answer is no proof.
 *   - "silent": a program listens and gave no answer (the time limit, or a
 *     connection that ended). It can be this screen on a slow computer.
 *   - "none": nothing listens.
 *
 * @param {{ port: number, key: string, timeoutMs?: number }} options
 * @returns {Promise<"ours" | "another" | "other" | "silent" | "none">}
 */
export function probeScreen({ port, key, timeoutMs = ANSWER_MS }) {
  const nonce = crypto.randomBytes(32).toString("hex");
  return new Promise((resolve) => {
    const req = http.get({ host: SCREEN_HOST, port, path: `/proof/${nonce}`, agent: false, timeout: timeoutMs }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        text += chunk;
        if (text.length > 1024) {
          resolve("other");
          req.destroy();
        }
      });
      res.on("error", () => resolve("silent"));
      res.on("end", () => {
        let proof = null;
        try {
          proof = JSON.parse(text).proof;
        } catch {
          proof = null;
        }
        if (typeof proof !== "string" || !HEX64_RE.test(proof)) resolve("other");
        else resolve(SCREEN_KEY_RE.test(key) && sameKey(proof, screenProof(key, port, nonce)) ? "ours" : "another");
      });
    });
    req.on("timeout", () => {
      resolve("silent");
      req.destroy();
    });
    req.on("error", (err) => {
      const { code = "" } = /** @type {{ code?: string }} */ (err);
      // `HPE_...`: the program answered, and not in HTTP.
      resolve(code === "ECONNREFUSED" ? "none" : code.startsWith("HPE_") ? "other" : "silent");
    });
  });
}

/** The HMAC of one request of the tool. It names the door, the port, the nonce, the time and the number. */
export function toolMac(key, port, door, nonce, at, number = "") {
  return crypto.createHmac("sha256", Buffer.from(key, "hex")).update(`passerjack agents tool ${port} ${door} ${nonce} ${at} ${number}`).digest("hex");
}

/** The words that a browser signs to open a session. They name this use and the port. */
export const sessionText = (port, nonce) => `passerjack agents session ${port} ${nonce}`;

/**
 * The public key of a browser, from its JWK: a point of P-256 and nothing
 * else. Answers `{ id, x, y, key }`, or null. `id` is the first 16 bytes of
 * the SHA-256 of the two coordinates, as hex.
 *
 * @param {unknown} jwk
 */
export function browserKey(jwk) {
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) return null;
  const { kty, crv, x, y } = /** @type {Record<string, unknown>} */ (jwk);
  if (kty !== "EC" || crv !== "P-256" || typeof x !== "string" || typeof y !== "string" || !COORD_RE.test(x) || !COORD_RE.test(y)) return null;
  try {
    // Node refuses a point that is not on the curve.
    const key = crypto.createPublicKey({ key: { kty, crv, x, y }, format: "jwk" });
    return { id: digest(`${x}.${y}`).subarray(0, 16).toString("hex"), x, y, key };
  } catch {
    return null;
  }
}

/**
 * ONE REQUEST OF THE TOOL to a server that `probeScreen` proved. The key signs
 * it and never goes on the wire. Answers the status (0 for no answer) and the
 * body as an object, or null.
 *
 * @param {{ port: number, key: string, door: string, number?: string, timeoutMs?: number, now?: () => number }} options
 * @returns {Promise<{ status: number, body: Record<string, any> | null }>}
 */
export function callTool({ port, key, door, number, timeoutMs = ANSWER_MS, now = Date.now }) {
  const nonce = crypto.randomBytes(32).toString("hex");
  const at = now();
  const text = JSON.stringify({ nonce, at, ...(number === undefined ? {} : { number }), mac: toolMac(key, port, door, nonce, at, number ?? "") });
  return new Promise((resolve) => {
    const none = () => resolve({ status: 0, body: null });
    const req = http.request(
      { host: SCREEN_HOST, port, path: `/tool/${door}`, method: "POST", agent: false, timeout: timeoutMs, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(text) } },
      (res) => {
        let got = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          got += chunk;
          if (got.length > MAX_BODY_BYTES) {
            none();
            req.destroy();
          }
        });
        res.on("error", none);
        res.on("end", () => {
          let value = null;
          try {
            value = JSON.parse(got);
          } catch {
            value = null;
          }
          resolve({ status: res.statusCode ?? 0, body: value && typeof value === "object" && !Array.isArray(value) ? value : null });
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", none);
    req.end(text);
  });
}

/** A list of browsers that is kept in this process only (a test, or a server with no file). */
function memoryBrowsers() {
  let list = [];
  return { read: async () => list, write: async (next) => void (list = next) };
}

/** An answer of the server that is not 200. `body` null sends no body. */
class Refusal extends Error {
  constructor(status, body = null, headers = {}) {
    super("refused");
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}

/** The body of a POST as an object, or a refusal. */
async function readBody(req) {
  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY_BYTES) throw new Refusal(413, { error: "too-large" }, { connection: "close" });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Refusal(413, { error: "too-large" }, { connection: "close" });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Refusal(400, { error: "request" });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Refusal(400, { error: "request" });
  return value;
}

/**
 * THE SERVER. `engine` answers `{ status, body }` from each of `state(fresh)`,
 * `plan(input)`, `apply(input)`, `job(id)` and `stop(id)`. `readKey()` answers
 * the key now, or null. `browsers` reads and writes the list of browsers
 * (`[{ id, x, y, addedAt, usedAt }]`); this server is its only writer.
 * `runLine` is the command that a page tells the person to run. `quit()`
 * answers whether the server may stop.
 *
 * @param {{ engine: any, readKey: () => (string | null | undefined | Promise<string | null | undefined>), screenDir: string,
 *   browsers?: { read: () => Promise<any[]>, write: (list: any[]) => Promise<void> }, runLine?: string,
 *   quit?: () => boolean, now?: () => number, say?: (line: string) => void }} options
 */
export function createAgentsServer({ engine, readKey, screenDir, browsers = memoryBrowsers(), runLine = "passerjack agents", quit = () => false, now = Date.now, say = () => {} }) {
  /** The browsers that wait for their number, by id: `{ id, x, y, number, seenAt }`. */
  const pending = new Map();
  /** The nonces of the sign-ins that are open: nonce to `{ id, at }`, the oldest first. */
  const nonces = new Map();
  /** The pages that are in: the SHA-256 of the token to `{ id, usedAt }`. */
  const sessions = new Map();
  /** The nonces of the tool's good requests, each with the time until which it is kept. */
  const toolNonces = new Map();
  /** How many sessions opened since the start. The tool reads it to see that the page it opened got in. */
  let opened = 0;

  /** One change of the list at a time: each reads the file, then writes it. */
  let tail = Promise.resolve();
  function alone(work) {
    const run = tail.then(work);
    tail = run.catch(() => {});
    return run;
  }

  const locked = () => new Refusal(401, { error: "locked" });
  const usable = (key) => typeof key === "string" && SCREEN_KEY_RE.test(key);
  const tokenId = (token) => digest(token).toString("hex");

  /** Take out what is too old, then the one that was used longest ago while the map is full. */
  function makeRoom(map, max, at, age, stamp) {
    for (const [name, value] of map) if (at - value[stamp] >= age) map.delete(name);
    while (map.size >= max) {
      let first = null;
      for (const [name, value] of map) if (first === null || value[stamp] < map.get(first)[stamp]) first = name;
      map.delete(first);
    }
  }

  function newNumber() {
    for (;;) {
      const number = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
      if (![...pending.values()].some((entry) => entry.number === number)) return number;
    }
  }

  /** `/api/enroll`: a browser shows its public key. The same key gets the same number until a person approves it. */
  function enroll(body) {
    const shown = browserKey(body.publicKey);
    if (!shown) throw new Refusal(400, { error: "request" });
    return alone(async () => {
      if ((await browsers.read()).some((b) => b.id === shown.id)) return { status: 200, body: { id: shown.id, enrolled: true } };
      const at = now();
      let entry = pending.get(shown.id);
      if (entry && at - entry.seenAt >= PENDING_MS) entry = undefined;
      pending.delete(shown.id);
      makeRoom(pending, MAX_PENDING, at, PENDING_MS, "seenAt");
      entry = { id: shown.id, x: shown.x, y: shown.y, number: entry?.number ?? newNumber(), seenAt: at };
      pending.set(entry.id, entry);
      return { status: 200, body: { id: entry.id, enrolled: false, number: entry.number, run: runLine } };
    });
  }

  /** `/api/session`: a browser of the list asks for a nonce to sign. */
  async function sessionNonce(body) {
    const id = typeof body.id === "string" && BROWSER_ID_RE.test(body.id) ? body.id : null;
    if (id === null || !(await browsers.read()).some((b) => b.id === id)) throw locked();
    const at = now();
    makeRoom(nonces, MAX_NONCES, at, NONCE_MS, "at");
    const nonce = crypto.randomBytes(32).toString("hex");
    nonces.set(nonce, { id, at });
    return { status: 200, body: { nonce } };
  }

  /** `/api/session/open`: the signature of the nonce, by the key of that browser, gives a token. A nonce has one use. */
  function sessionOpen(body, port) {
    const { id, nonce, sig } = body;
    const held = typeof nonce === "string" ? nonces.get(nonce) : undefined;
    if (held) nonces.delete(nonce);
    if (!held || held.id !== id || now() - held.at >= NONCE_MS || typeof sig !== "string" || !SIG_RE.test(sig)) throw locked();
    return alone(async () => {
      const list = await browsers.read();
      const browser = list.find((b) => b.id === id);
      const shown = browser ? browserKey({ kty: "EC", crv: "P-256", x: browser.x, y: browser.y }) : null;
      let good = false;
      try {
        // WebCrypto signs as r then s (64 bytes), not as DER.
        good = shown !== null && shown.id === id && crypto.verify("sha256", Buffer.from(sessionText(port, nonce)), { key: shown.key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"));
      } catch {
        good = false;
      }
      if (!good) throw locked();
      const at = now();
      try {
        await browsers.write(list.map((b) => (b.id === id ? { ...b, usedAt: at } : b)));
      } catch {
        // The time of the last use only chooses which browser a new one replaces. The session opens without it.
      }
      makeRoom(sessions, MAX_SESSIONS, at, SESSION_IDLE_MS, "usedAt");
      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(tokenId(token), { id, usedAt: at });
      opened += 1;
      return { status: 200, body: { token } };
    });
  }

  /** Every other `/api/` request: the token of a session that is not too old, while the state file has its key. */
  async function checkSession(req) {
    const sent = req.headers.authorization;
    const token = typeof sent === "string" ? (/^Bearer ([0-9a-f]{64})$/.exec(sent)?.[1] ?? null) : null;
    const key = await readKey();
    const name = token === null ? null : tokenId(token);
    const session = name === null ? undefined : sessions.get(name);
    const at = now();
    if (session && at - session.usedAt >= SESSION_IDLE_MS) sessions.delete(name);
    if (!usable(key) || !session || at - session.usedAt >= SESSION_IDLE_MS) throw locked();
    // A session is good only while its browser is in the list: a list that lost the browser (the tool forgot it, the
    // file is gone) ends each session of that browser, whoever changed the list.
    if (!(await browsers.read()).some((b) => b.id === session.id)) {
      sessions.delete(name);
      throw locked();
    }
    session.usedAt = at;
  }

  /**
   * A DOOR OF THE TOOL. The body is `{ nonce, at, number?, mac }`. The HMAC is
   * compared before anything is kept, so a caller with no key leaves nothing
   * in this process.
   */
  async function tool(req, port, door) {
    if (req.method !== "POST") throw new Refusal(405, { error: "method" }, { allow: "POST" });
    const body = await readBody(req);
    const key = await readKey();
    const number = body.number === undefined ? "" : body.number;
    const shaped = typeof body.nonce === "string" && HEX64_RE.test(body.nonce) && Number.isSafeInteger(body.at) && typeof body.mac === "string" && HEX64_RE.test(body.mac) && (number === "" || (typeof number === "string" && NUMBER_RE.test(number)));
    // With no key in the file nothing opens: the compare still runs, against a new random key.
    const good = shaped && sameKey(body.mac, toolMac(usable(key) ? key : newScreenKey(), port, door, body.nonce, body.at, number)) && usable(key);
    const at = now();
    if (!good || Math.abs(at - body.at) > TOOL_SKEW_MS) throw locked();
    for (const [nonce, until] of toolNonces) if (until <= at) toolNonces.delete(nonce);
    if (toolNonces.has(body.nonce)) throw locked();
    toolNonces.set(body.nonce, at + TOOL_NONCE_MS);

    if (door === "quit") return quit() ? { status: 200, body: { ok: true } } : { status: 409, body: { error: "busy" } };
    if (door === "pending") {
      for (const [id, entry] of pending) if (at - entry.seenAt >= PENDING_MS) pending.delete(id);
      return { status: 200, body: { pending: pending.size, opened, browsers: (await browsers.read()).length } };
    }
    if (door === "forget") {
      return alone(async () => {
        const forgot = (await browsers.read()).length;
        await browsers.write([]);
        pending.clear();
        nonces.clear();
        sessions.clear();
        return { status: 200, body: { ok: true, forgot } };
      });
    }
    // approve
    if (number === "") throw new Refusal(400, { error: "request" });
    return alone(async () => {
      const entry = [...pending.values()].find((e) => e.number === number && at - e.seenAt < PENDING_MS);
      if (!entry) return { status: 404, body: { error: "number" } };
      const list = (await browsers.read()).filter((b) => b.id !== entry.id);
      let replaced = false;
      while (list.length >= MAX_BROWSERS) {
        const oldest = list.reduce((a, b) => (b.usedAt < a.usedAt ? b : a));
        list.splice(list.indexOf(oldest), 1);
        for (const [name, session] of sessions) if (session.id === oldest.id) sessions.delete(name);
        replaced = true;
      }
      list.push({ id: entry.id, x: entry.x, y: entry.y, addedAt: at, usedAt: at });
      await browsers.write(list);
      pending.delete(entry.id);
      return { status: 200, body: { ok: true, replaced } };
    });
  }

  /** The Host that the request names, when it is the ONE host of this server, else 421 (`localhost`: a redirect of `/`). */
  function checkHost(req, port) {
    const hosts = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === "host");
    const host = req.headers.host;
    if (hosts.length === 1 && host === `${SCREEN_HOST}:${port}`) return host;
    throw hosts.length === 1 && otherLoopbackHome(req, port) ? new Refusal(308, null, { location: `http://${SCREEN_HOST}:${port}/` }) : new Refusal(421);
  }

  /** The routes of the API, after every check. */
  async function api(req, target) {
    const post = req.method === "POST";
    const only = (method) => {
      if (req.method !== method) throw new Refusal(405, { error: "method" }, { allow: method });
    };
    if (target === "/api/state") {
      only("GET");
      return engine.state(false);
    }
    if (target === "/api/recheck") {
      only("POST");
      await readBody(req);
      return engine.state(true);
    }
    if (target === "/api/plan" || target === "/api/apply") {
      only("POST");
      const body = await readBody(req);
      return target === "/api/plan" ? engine.plan(body) : engine.apply(body);
    }
    const job = JOB_RE.exec(target);
    if (job) {
      only(job[2] ? "POST" : "GET");
      if (post) await readBody(req);
      return job[2] ? engine.stop(job[1]) : engine.job(job[1]);
    }
    throw new Refusal(404, { error: "not-found" });
  }

  /** The three doors of a browser's sign-in. They take no token: they are how a page gets one. */
  async function signIn(req, port, target) {
    if (req.method !== "POST") throw new Refusal(405, { error: "method" }, { allow: "POST" });
    // A browser names its page on each POST. A request with no `Origin` is no page.
    if (req.headers.origin === undefined) throw new Refusal(403, { error: "origin" });
    const body = await readBody(req);
    if (target === "/api/enroll") return enroll(body);
    return target === "/api/session" ? sessionNonce(body) : sessionOpen(body, port);
  }

  async function answer(req, port) {
    const host = checkHost(req, port);
    if (req.method !== "GET" && req.method !== "POST") throw new Refusal(405, { error: "method" }, { allow: "GET, POST" });
    // The exact target: no query, no other spelling of a path. A key in an address opens nothing.
    const target = String(req.url);
    const isApi = target.startsWith("/api/");
    const door = TOOL_RE.exec(target)?.[1] ?? null;
    const { origin } = req.headers;
    const site = req.headers["sec-fetch-site"];
    if (door !== null) {
      // A browser sends at least one of the two on each POST, and the tool sends neither.
      if (origin !== undefined || site !== undefined) throw new Refusal(403, { error: "origin" });
    } else if (isApi || req.method === "POST") {
      // A page of another origin: `Origin` on a POST and on a read across origins, `Sec-Fetch-Site` on every request
      // of a current browser.
      if ((origin !== undefined && origin !== `http://${host}`) || (site !== undefined && site !== "same-origin" && site !== "none")) throw new Refusal(403, { error: "origin" });
    }
    if (req.method === "POST" && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(req.headers["content-type"] ?? ""))) throw new Refusal(415, { error: "content-type" });
    if (door !== null) return tool(req, port, door);
    if (isApi) {
      if (SIGN_IN.has(target)) return signIn(req, port, target);
      await checkSession(req);
      return api(req, target);
    }
    if (req.method !== "GET") throw new Refusal(404, { error: "not-found" });
    const proof = PROOF_RE.exec(target);
    if (proof) {
      const key = await readKey();
      if (!usable(key)) throw new Refusal(404, { error: "not-found" });
      return { status: 200, body: { proof: screenProof(key, port, proof[1]) } };
    }
    const file = SCREEN_FILES.get(target);
    if (!file) throw new Refusal(404, { error: "not-found" });
    try {
      return { status: 200, bytes: fs.readFileSync(path.join(screenDir, file.name)), type: file.type };
    } catch {
      throw new Refusal(404, { error: "not-found" });
    }
  }

  /** THE ONE PLACE THAT WRITES AN ANSWER: every header, and no key in any body. */
  async function send(res, { status, body = null, bytes = null, type = "application/json; charset=utf-8", headers = {} }) {
    let out = bytes ?? (body === null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body)));
    let code = status;
    let key = null;
    try {
      key = await readKey();
    } catch {
      key = null;
    }
    if (typeof key === "string" && key && out.includes(key)) {
      code = 500;
      out = Buffer.from('{"error":"internal"}');
    }
    if (code >= 500) say(`agents screen: a request failed, status ${code}`);
    if (res.headersSent || res.destroyed) return;
    res.writeHead(code, { ...SCREEN_HEADERS, ...headers, ...(out.length ? { "content-type": type } : {}), "content-length": out.length });
    res.end(out);
  }

  // `requireHostHeader`: a request with no Host gets this file's 421, not Node's own answer with none of the headers.
  const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000, keepAliveTimeout: 5000, requireHostHeader: false }, async (req, res) => {
    let out;
    try {
      const port = /** @type {import("node:net").AddressInfo} */ (server.address())?.port ?? req.socket.localPort;
      out = await answer(req, port);
    } catch (err) {
      out = err instanceof Refusal ? { status: err.status, body: err.body, headers: err.headers } : { status: 500, body: { error: "internal" } };
    }
    await send(res, out).catch(() => res.destroy());
  });
  // The answers that Node writes by itself get the same headers.
  const raw = Object.entries(SCREEN_HEADERS).map(([name, value]) => `${name}: ${value}\r\n`).join("");
  server.on("clientError", (_err, socket) => {
    if (socket.writable) socket.end(`HTTP/1.1 400 Bad Request\r\n${raw}connection: close\r\ncontent-length: 0\r\n\r\n`);
    else socket.destroy();
  });
  server.on("checkExpectation", (_req, res) => void send(res, { status: 417, body: { error: "request" }, headers: { connection: "close" } }));
  return server;
}

/** A GET of `/` that names the port by another loopback name (`localhost`, `[::1]`): the one request that gets a redirect. */
function otherLoopbackHome(req, port) {
  const host = req.headers.host;
  return req.method === "GET" && req.url === "/" && (host === `localhost:${port}` || host === `[::1]:${port}`);
}

/** The errors of a bind that say that this computer has no IPv6 loopback. Each other error is a port that is not ours. */
const NO_IPV6 = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);

/**
 * THE GUARD OF `[::1]:<port>`. `localhost` is `::1` first on many systems, and
 * a port of `::1` that the screen does not hold is a port that another user
 * of this computer can take: that user's page at `http://localhost:<port>/`
 * would show the number of that user's own browser, and the person would type
 * it into the tool. So the screen takes the port itself. The guard opens no
 * door: a GET of `/` gets a redirect to the 127.0.0.1 address, and each other
 * request 421 with no body. It closes with `server`.
 *
 * @param {http.Server} server the screen, which listens on 127.0.0.1 and `port`
 * @param {number} port
 * @returns {Promise<"on" | "none" | "taken">} `none`: no IPv6 loopback here. `taken`: another program has the port.
 */
function guardLoopback6(server, port) {
  const guard = http.createServer({ requestTimeout: 5000, headersTimeout: 5000, keepAliveTimeout: 1, requireHostHeader: false }, (req, res) => {
    const home = otherLoopbackHome(req, port);
    res.writeHead(home ? 308 : 421, { ...SCREEN_HEADERS, ...(home ? { location: `http://${SCREEN_HOST}:${port}/` } : {}), connection: "close", "content-length": 0 });
    res.end();
  });
  const raw = Object.entries(SCREEN_HEADERS).map(([name, value]) => `${name}: ${value}\r\n`).join("");
  guard.on("clientError", (_err, socket) => {
    if (socket.writable) socket.end(`HTTP/1.1 400 Bad Request\r\n${raw}connection: close\r\ncontent-length: 0\r\n\r\n`);
    else socket.destroy();
  });
  return new Promise((resolve) => {
    guard.once("error", (err) => resolve(NO_IPV6.has(/** @type {{ code?: string }} */ (err).code ?? "") ? "none" : "taken"));
    guard.listen({ host: "::1", port, ipv6Only: true, exclusive: true }, () => {
      guard.removeAllListeners("error");
      guard.on("error", () => {});
      server.once("close", () => {
        // Node has it from 18.2, and the tool runs on each Node 18.
        guard.closeAllConnections?.();
        guard.close();
      });
      resolve("on");
    });
  });
}

/**
 * Listen on 127.0.0.1 and `port` (0 takes a free one, for a test), and hold `[::1]:<port>` with the guard. A helper
 * that starts again can come before the old one left the port, so a port in use (either one) is tried again for
 * `waitMs`. Answers the port, or null when it stays in use: the screen never runs while another program has its
 * port on either loopback address.
 *
 * @param {http.Server} server
 * @param {number} port
 * @param {{ waitMs?: number, stepMs?: number }} [options]
 * @returns {Promise<number | null>}
 */
export async function listenOnLoopback(server, port, { waitMs = 5000, stepMs = 250 } = {}) {
  const until = Date.now() + waitMs;
  for (;;) {
    let code = await new Promise((resolve) => {
      const failed = (err) => resolve(err.code ?? "error");
      server.once("error", failed);
      server.listen({ host: SCREEN_HOST, port, exclusive: true }, () => {
        server.off("error", failed);
        resolve(null);
      });
    });
    if (code === null) {
      const got = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
      if ((await guardLoopback6(server, got)) !== "taken") return got;
      await new Promise((resolve) => server.close(resolve));
      // A free port that the system chose (a test) and that another program has on `::1`: the next one, with no wait.
      if (port === 0) continue;
      code = "EADDRINUSE";
    }
    if (code !== "EADDRINUSE" || Date.now() >= until) return null;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}
