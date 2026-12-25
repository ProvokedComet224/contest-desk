// End-to-end checks for the desk, in a real browser, at iPhone size.
//
//   npm run test:e2e                         Chromium and WebKit
//   E2E_ENGINES=webkit npm run test:e2e      one engine only
//
// Written with node:test and the Playwright library. The page is selected only by the ids
// and data- hooks in CONTRACT.md, by element name and by attribute, never by CSS class
// (`is-live` on #today is the one class the contract itself names).
//
// Every win in this file is made up.
//
// The board: most checks run against tests/e2e/fixtures/board.json, a frozen copy of the
// board as first shipped (last checked 2026-12-24 10:05 PM Pacific), so they keep meaning
// the same thing after the daily refresh rewrites site/board.json. Those pages run with the
// service worker blocked so the frozen board can be handed to them. Checks 1, 2a, 3, 3b and
// 17b use the real site/board.json and the service worker as committed, and take what to
// expect from that file. Checks 18a to 18d drive the worker as the deploy ships it, stamped,
// from a second host on the next port.
//
// Two links in the page are neither a web address nor a phone link: Get alerts, a webcal:
// link to this copy's own calendar.ics, and Send it to my computer, a mailto: link with no
// recipient that holds the desk's own address. The checks that police links name both exactly.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { extname, join } from "node:path";
import { chromium, webkit } from "playwright";
import { startServer } from "../../scripts/serve.mjs";
import { PLACEHOLDER, stamp } from "../../scripts/stamp-sw.mjs";

const PORT = 4403;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE = `${ORIGIN}/contest-desk/`;
const KEY = "contest-desk";
const FEED_PLAIN = `${BASE}calendar.ics`;
const FEED_WEBCAL = `webcal://127.0.0.1:${PORT}/contest-desk/calendar.ics`;
// "Send it to my computer", where there is no share sheet: an email to nobody, holding the desk's address.
const MAILTO = `mailto:?subject=Contest%20Desk&body=${encodeURIComponent(BASE)}`;
const SITE = fileURLToPath(new URL("../../site/", import.meta.url));
const AXE = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/board.json", import.meta.url), "utf8"));
const REAL = JSON.parse(readFileSync(join(SITE, "board.json"), "utf8"));
// The name of the worker's saved set, as site/sw.js has it right now.
const SW_VERSION = /^const VERSION = "([^"]+)";$/m.exec(readFileSync(join(SITE, "sw.js"), "utf8"))?.[1];
// The checks of the shipped worker (18a to 18d) serve stamped copies of the site from here.
const DEPLOY_PORT = 4404;

// An iPhone's root text size. The stylesheet takes it from the phone's Text Size setting
// (font: -apple-system-body): 17 px as the phone ships, 23 px at the largest ordinary
// setting. Desktop WebKit reports 13 px for the same keyword and Chromium ignores it, so
// the layout checks set the size themselves.
const TEXT_DEFAULT = 17;
const TEXT_LARGEST = 23;

const STATIONS = {
  "+19168661005": { name: "Now 100.5", show: "(916) 866-1005" },
  "+18008501051": { name: "New Country 105.1", show: "1-800-850-1051" },
  "+19169999696": { name: "Mix 96", show: "(916) 999-9696" },
};
const NUMBERS = Object.keys(STATIONS);

const IPHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
};

// Moments used with ?at=. The seed board was last checked 2026-12-24T22:05 Pacific.
const QUIET = "2026-12-24T12:00:00-08:00"; // a Thursday noon, nothing on the air
const LIVE = "2027-01-12T08:00:00-08:00"; // first name call of the cash contest
const MIN_TAP = 48;

const ENGINES = [
  { name: "chromium", type: chromium },
  { name: "webkit", type: webkit },
].filter((engine) => !process.env.E2E_ENGINES || process.env.E2E_ENGINES.split(",").includes(engine.name));

// ---- helpers -------------------------------------------------------------

const stateWith = (wins = [], extra = {}) => ({ v: 1, wins, checks: {}, starters: [], board: null, boardSavedAt: null, ...extra });

const win = (id, prize, station, date, value, extra = {}) => ({ id, prize, station, date, year: null, value, confirm: false, ...extra });

const urlFor = ({ at, hash = "" } = {}) => `${BASE}${at ? `?at=${encodeURIComponent(at)}` : ""}${hash}`;

const squash = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * Open the desk in a fresh iPhone-like context and wait until the board has drawn.
 *   at       preview moment (ISO), sent as ?at=
 *   hash     "#starter=..." or ""
 *   stored   value for the "contest-desk" localStorage key before the first load (object or raw string)
 *   context  extra Playwright context options
 *   init     a function (or [function, arg]) run in the page before any of its scripts
 *   setup    async (context, page) => {} run before navigation, for routes
 *   ready    false to skip waiting for the board
 *   real     true to use site/board.json and the real service worker; otherwise the frozen
 *            fixture board is served and service workers are blocked
 *   board    a board object to serve instead of the fixture
 */
async function open(browser, { at, hash, stored, context: extra = {}, init, setup, ready = true, real = false, board = FIXTURE } = {}) {
  const options = { ...IPHONE, ...(real ? {} : { serviceWorkers: "block" }), ...extra };
  if (stored !== undefined) {
    options.storageState = {
      cookies: [],
      origins: [{ origin: ORIGIN, localStorage: [{ name: KEY, value: typeof stored === "string" ? stored : JSON.stringify(stored) }] }],
    };
  }
  const context = await browser.newContext(options);
  context.setDefaultTimeout(8000);
  if (init) await context.addInitScript(...(Array.isArray(init) ? init : [init]));
  if (!real) await context.route("**/board.json*", (route) => route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify(board) }));
  const page = await context.newPage();
  const log = { console: [], page: [], failed: [], bad: [], requests: [], dialogs: [], navigations: [] };
  page.on("console", (message) => {
    if (message.type() === "error") log.console.push(message.text());
  });
  page.on("pageerror", (error) => log.page.push(String(error && error.stack ? error.stack : error)));
  page.on("dialog", (dialog) => {
    log.dialogs.push(`${dialog.type()}: ${dialog.message()}`);
    dialog.dismiss().catch(() => {});
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) log.navigations.push(frame.url());
  });
  context.on("request", (request) => log.requests.push({ url: request.url(), method: request.method(), sw: Boolean(request.serviceWorker && request.serviceWorker()) }));
  context.on("requestfailed", (request) => log.failed.push(`${request.method()} ${request.url()} (${request.failure()?.errorText || "failed"})`));
  context.on("response", (response) => {
    if (response.status() >= 400) log.bad.push(`${response.status()} ${response.url()}`);
  });
  if (setup) await setup(context, page);
  await page.goto(urlFor({ at, hash }));
  if (ready) await boardDrawn(page);
  return { context, page, log };
}

/**
 * The board says when it was last checked, so board.json has loaded and drawn. (Not "a
 * contest is in the page": on a quiet day the live board may hold no contest at all.)
 */
async function boardDrawn(page) {
  await page.waitForFunction(() => /last checked/i.test(document.getElementById("board-body")?.textContent || ""));
}

/** Waits for the service worker to be active and in charge of the page. */
const serviceWorkerState = (page) => page.evaluate(async () => {
  if (!("serviceWorker" in navigator)) return "no service worker support";
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await Promise.race([
      new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true })),
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
  }
  return navigator.serviceWorker.controller ? "controlled" : "active but not controlling this page";
});

const setTextSize = (page, px) => page.evaluate((size) => {
  document.documentElement.style.fontSize = `${size}px`;
}, px);

/** "December 24", the Pacific day an instant falls on, as the page words it. */
const pacificDay = (iso) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "long", day: "numeric" }).format(new Date(iso));

function assertQuiet(log, where) {
  assert.deepEqual(log.page, [], `${where}: uncaught page errors`);
  assert.deepEqual(log.console, [], `${where}: console errors`);
  assert.deepEqual(log.failed, [], `${where}: failed requests`);
  assert.deepEqual(log.bad, [], `${where}: responses with an error status`);
}

/** Requests that left the page's own origin. blob: and data: URLs never leave the phone. */
const offOrigin = (log) => log.requests.filter((r) => !r.url.startsWith(`${ORIGIN}/`) && !r.url.startsWith(`blob:${ORIGIN}/`) && !r.url.startsWith("data:")).map((r) => `${r.method} ${r.url}`);

const stored = (page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key)), KEY);

const winRows = (page) => page.locator('#wins-body [id^="win-"]');
const winTexts = async (page) => (await winRows(page).allTextContents()).map(squash);
const headline = async (page) => squash(await page.locator("#today-body h1").textContent());
const text = async (page, selector) => squash(await page.locator(selector).first().textContent());

async function fillForm(page, { prize, station, date, year, value }) {
  const form = page.locator("#winform");
  if (prize !== undefined) await form.locator('[name="prize"]').fill(prize);
  if (station !== undefined) await form.locator('[name="station"]').selectOption(station);
  if (date !== undefined) await form.locator('[name="date"]').fill(date);
  if (year !== undefined) await form.locator('[name="year"]').fill(String(year));
  if (value !== undefined) await form.locator('[name="value"]').fill(String(value));
}

const submitForm = (page) => page.locator('#winform [type="submit"]').click();

async function addWin(page, fields, { yearOnly = false } = {}) {
  await page.locator(yearOnly ? "[data-add-year]" : "[data-add]").click();
  await fillForm(page, fields);
  await submitForm(page);
  await page.waitForSelector("#winform", { state: "detached" });
}

/**
 * Every link in the page that is not a web address, an in-page jump, the desk's own
 * calendar feed or the one email to herself: the ones that can reach a phone.
 */
const phoneLinks = (page) => page.$$eval("a[href], area[href]", (links, known) => links.map((a) => a.getAttribute("href").trim()).filter((href) => !href.startsWith("#") && !/^https:\/\//i.test(href) && !known.includes(href)), [FEED_WEBCAL, MAILTO]);

function assertPhoneLinks(hrefs, where) {
  assert.ok(hrefs.length > 0, `${where}: expected at least one tel: link`);
  for (const href of hrefs) {
    const match = /^(tel|sms):(\+1\d{10})$/.exec(href);
    assert.ok(match, `${where}: "${href}" must be exactly tel:+1XXXXXXXXXX or sms:+1XXXXXXXXXX, with no body or query`);
    assert.ok(NUMBERS.includes(match[2]), `${where}: "${href}" is not one of the three verified numbers`);
  }
}

/** Runs in the page: every tap target the brief cares about, with its size. */
function measureTargets() {
  const visible = (el) => {
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const nodes = new Set(document.querySelectorAll('button, summary, a[data-jump], a[href^="tel:"], a[href^="sms:"], a[href^="webcal:"], a[href^="mailto:"]'));
  for (const box of document.querySelectorAll('input[type="checkbox"]')) {
    const label = box.closest("label") || (box.id && document.querySelector(`label[for="${box.id}"]`));
    nodes.add(label || box);
  }
  const out = [];
  for (const el of nodes) {
    if (!visible(el)) continue;
    let r = el.getBoundingClientRect();
    let note = "";
    // A skip link sits off the page until it has focus. Measure it as she would meet it.
    if (r.bottom + window.scrollY <= 0 || r.right + window.scrollX <= 0 || r.width <= 1 || r.height <= 1) {
      el.focus();
      r = el.getBoundingClientRect();
      note = " (measured with focus)";
      el.blur();
    }
    const section = el.closest("section[id], footer, header");
    out.push({
      tag: el.tagName.toLowerCase(),
      text: (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 70) + note,
      where: section ? section.id || section.tagName.toLowerCase() : "page",
      width: Math.round(r.width * 10) / 10,
      height: Math.round(r.height * 10) / 10,
      hook: [...el.attributes].filter((a) => a.name.startsWith("data-") || a.name === "href").map((a) => `${a.name}="${a.value.slice(0, 40)}"`).join(" "),
    });
  }
  return out;
}

/** Runs in the page: is there sideways scroll, and which elements stick out. */
function measureOverflow() {
  const width = window.innerWidth;
  const culprits = [];
  for (const el of document.body.querySelectorAll("*")) {
    if (el.checkVisibility && !el.checkVisibility()) continue;
    // Decoration that bleeds off the edge on purpose is not content.
    if (el.closest('[aria-hidden="true"]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > width + 0.5 || r.left < -0.5) {
      // Things parked off the page on purpose (a skip link, screen-reader text) do not count.
      if (r.right <= 0 || r.bottom + window.scrollY <= 0 || (r.width <= 1 && r.height <= 1)) continue;
      culprits.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} "${(el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40)}" left ${Math.round(r.left)} right ${Math.round(r.right)}`);
    }
  }
  return { scrollWidth: document.documentElement.scrollWidth, innerWidth: width, culprits: culprits.slice(0, 8) };
}

const SAMPLE_WINS = [
  win("w-a", "Concert tickets for two, lower bowl, with parking and a backstage tour", "now", "2026-12-10", 250),
  win("w-b", "Movie passes", "mix", "2026-11-20", null),
  { id: "w-c", prize: "Theme park day passes", station: "knci", date: null, year: 2019, value: 400, confirm: false },
];

// $650 and $40 inside 60 days: a 6-month prize wait, and the cash contest's 60-day rule.
const HOLD_TWICE = [
  win("h-a", "Weekend getaway", "now", "2026-12-10", 650),
  win("h-b", "Movie passes", "knci", "2026-11-20", 40),
];

/** A calendar file's content lines, unfolded, after checking the raw text is well formed. */
function calendarLines(text) {
  assert.ok(text.endsWith("\r\n"), "the calendar file ends with CRLF");
  const physical = text.slice(0, -2).split("\r\n");
  const lines = [];
  for (const line of physical) {
    assert.ok(!/[\r\n]/.test(line), "no bare CR or LF");
    assert.notEqual(line, "", "no blank line");
    assert.ok(Buffer.byteLength(line, "utf8") <= 75, `a line of ${Buffer.byteLength(line, "utf8")} octets`);
    if (line.startsWith(" ")) lines[lines.length - 1] += line.slice(1);
    else lines.push(line);
  }
  return lines;
}

/**
 * Her clear-to-win file must be exactly this and nothing more: one all-day event with one
 * display alert, the date, the stamp, and the desk's fixed words.
 */
function assertHoldFile(text, { until, next, uid, summary, stamp, wins }) {
  const lines = calendarLines(text);
  const description = lines.find((line) => line.startsWith("DESCRIPTION:By the desk"));
  assert.ok(description, "the event explains itself in the desk's own words");
  assert.deepEqual(lines, [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Contest Desk//Alerts 1.0//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${until}`,
    `DTEND;VALUE=DATE:${next}`,
    `SUMMARY:${summary}`,
    description,
    "TRANSP:TRANSPARENT",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${summary}`,
    "TRIGGER:PT9H",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
  // Nothing of hers is in it: not what she won, what it was worth, or where from. Every
  // line but the description is pinned exactly above, so the description is where to look.
  const all = lines.join("\n");
  for (const made of wins) {
    for (const word of String(made.prize).split(/\s+/)) assert.ok(!all.toLowerCase().includes(word.toLowerCase()), `the file must not hold "${word}" from her prize`);
  }
  assert.doesNotMatch(description.replace("60-day rule", ""), /\d/, "the words carry no number: no value, no count of wins");
  assert.doesNotMatch(all, /\$|Now 100|New Country|Mix 96|100\.5|105\.1|https?:|www\.|starter/i, "no amount, station, link or name");
}

// ---- a second host, for the worker as it ships ------------------------------
//
// site/sw.js as committed carries a placeholder version and fetches the shell network-first,
// so a local preview shows an edit at once. The deploy stamps it (scripts/stamp-sw.mjs), and
// only then does it answer the shell from its saved set. Checks 18a to 18d stamp copies of
// the site the way the deploy does and serve them from here, so what they drive is the
// worker her phone really gets.

const DEPLOY_BASE = `http://127.0.0.1:${DEPLOY_PORT}/contest-desk/`;
const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".woff2": "font/woff2", ".ics": "text/calendar; charset=utf-8", ".txt": "text/plain; charset=utf-8",
};

/**
 * Serves whichever folder `deploy.root` names under /contest-desk/, as Pages would after a
 * deploy. A path in `deploy.drop` dies on the wire, as on a weak signal. `deploy.down`
 * turns every answer into a 503. `deploy.asked` lists every path requested.
 */
function startDeployServer(port) {
  const deploy = { root: null, drop: new Set(), down: false, asked: [] };
  const host = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const rel = path.startsWith("/contest-desk/") ? path.slice("/contest-desk/".length) || "index.html" : null;
    deploy.asked.push(rel);
    if (rel !== null && deploy.drop.has(rel)) {
      request.socket.destroy();
      return;
    }
    if (deploy.down) {
      response.writeHead(503, { "content-type": "text/html" }).end("<h1>503 Service Unavailable</h1>");
      return;
    }
    const file = rel === null || !deploy.root || rel.includes("..") ? null : join(deploy.root, rel);
    if (!file || !existsSync(file)) {
      response.writeHead(404, { "content-type": "text/html" }).end("<h1>404</h1>");
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-cache" }).end(readFileSync(file));
  });
  return new Promise((resolve) => host.listen(port, "127.0.0.1", () => resolve({ host, deploy })));
}

/** A copy of the site in `folder/name`, changed by `change(dir)` and then stamped as the deploy stamps it. */
function makeDeploy(folder, name, change) {
  const dir = join(folder, name);
  cpSync(SITE, dir, { recursive: true });
  if (change) change(dir);
  return { dir, version: stamp(dir).version };
}

/** Marks a copy as "the new version" in two places that load separately: the page and its script. */
function markAsNew(dir) {
  const edit = (path, change) => writeFileSync(join(dir, path), change(readFileSync(join(dir, path), "utf8")));
  edit("index.html", (html) => html.replace("<body>", '<body data-deploy="2">'));
  edit("js/app.js", (js) => `${js}\ndocument.documentElement.dataset.script = "2";\n`);
  edit("css/desk.css", (css) => `${css}\n/* the new version */\n`);
}

/** Runs in the page: which version the page and its script each came from. A mix is a broken desk. */
const versionsSeen = (page) => page.evaluate(() => ({ page: document.body.dataset.deploy || "1", script: document.documentElement.dataset.script || "1" }));

/** Runs in the page: each saved set by name, with how many files it holds and which version of the page and script. */
const savedSets = (page) => page.evaluate(async (base) => {
  const out = {};
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    const read = async (path) => {
      const hit = await cache.match(`${base}${path}`);
      return hit ? hit.text() : null;
    };
    const html = await read("index.html");
    const js = await read("js/app.js");
    out[name] = {
      files: (await cache.keys()).length,
      page: html === null ? "missing" : /data-deploy="2"/.test(html) ? "2" : "1",
      script: js === null ? "missing" : /dataset\.script = "2"/.test(js) ? "2" : "1",
      feed: (await cache.keys()).some((request) => /calendar\.ics/.test(request.url)),
    };
  }
  return out;
}, DEPLOY_BASE);

/** Open the shipped desk in a fresh iPhone-like context and wait for its worker to take charge. */
async function openShipped(browser) {
  const context = await browser.newContext({ ...IPHONE });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error && error.stack ? error.stack : error)));
  await page.goto(`${DEPLOY_BASE}?at=${encodeURIComponent(QUIET)}`);
  await boardDrawn(page);
  assert.equal(await serviceWorkerState(page), "controlled", "the shipped worker controls the page on the first visit");
  await page.waitForLoadState("networkidle");
  return { context, page, errors };
}

/** Ask the browser to look for a new worker now, as it does by itself when she opens the desk. */
const checkForNewWorker = (page) => page.evaluate(async () => {
  const registration = await navigator.serviceWorker.getRegistration();
  try {
    await registration.update();
  } catch (error) {
    // No signal, or the worker file itself did not arrive. Nothing changes.
  }
});

/** Waits until the phone holds exactly one saved set, the named one, with the whole shell in it. */
async function onlySavedSet(page, name, timeout = 15000) {
  const until = Date.now() + timeout;
  let seen;
  for (;;) {
    seen = await page.evaluate(async () => {
      const out = {};
      for (const key of await caches.keys()) out[key] = (await (await caches.open(key)).keys()).length;
      return out;
    });
    if (Object.keys(seen).length === 1 && seen[name] >= 20) return;
    if (Date.now() > until) throw new Error(`expected one saved set, ${name}, holding the whole shell; the phone has ${JSON.stringify(seen)}`);
    await page.waitForTimeout(100);
  }
}

// ---- one server for the whole file ----------------------------------------

let server;
let shipped; // { host, deploy }
let siteDown = false; // check 3b flips this; the checks in this file run one at a time
before(async () => {
  shipped = await startDeployServer(DEPLOY_PORT);
  server = await startServer(PORT);
  // Lets one check make the host answer every request with an error, as a hosting hiccup would.
  const [serve] = server.listeners("request");
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    if (siteDown) {
      response.writeHead(503, { "content-type": "text/html" }).end("<h1>503 Service Unavailable</h1>");
      return;
    }
    serve(request, response);
  });
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => shipped.host.close(resolve));
});

// ---- checks that need no browser ------------------------------------------

describe("source", () => {
  test("2c. no script can reach anything but board.json", () => {
    const files = readdirSync(join(SITE, "js")).filter((name) => name.endsWith(".js")).map((name) => join(SITE, "js", name));
    assert.ok(files.length >= 5, "expected the scripts under site/js");
    for (const file of [...files, join(SITE, "sw.js")]) {
      const source = readFileSync(file, "utf8");
      for (const word of ["XMLHttpRequest", "sendBeacon", "WebSocket", "EventSource", "RTCPeerConnection", "window.open", ".submit(", "requestSubmit", "importScripts"]) {
        assert.ok(!source.includes(word), `${file} must not contain ${word}`);
      }
      assert.ok(!/https?:\/\/(?!now100fm\.com\/|kncifm\.com\/|mix96sac\.com\/)[^\s"'`]*["'`]\s*[,)]\s*\{?\s*(method|body)/.test(source), `${file} posts to a URL`);
      assert.ok(!/method\s*:\s*["'`](POST|PUT|PATCH|DELETE)/i.test(source), `${file} sends a non-GET request`);
      // No script sends the page anywhere. A call or a text starts only from a link she taps,
      // so nothing may set the address, to a tel: or sms: address or to anything else.
      assert.ok(!/\blocation\s*(\.\s*href\s*)?=(?!=)/.test(source), `${file} sets location`);
      assert.ok(!/\blocation\s*\.\s*(assign|replace|reload)\s*\(/.test(source), `${file} calls location.assign, replace or reload`);
      assert.ok(!/\b(history\s*\.\s*(pushState|replaceState)|navigation\s*\.\s*navigate)\s*\(/.test(source), `${file} rewrites the address`);
      // And a phone address appears only as the href of a link, written in the template.
      const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      for (const found of code.matchAll(/\b(tel|sms):(?=[+$\w])/g)) {
        assert.equal(code.slice(Math.max(0, found.index - 6), found.index), 'href="', `${file}: "${code.slice(Math.max(0, found.index - 30), found.index + 20)}" is a phone address outside a link's href`);
      }
    }
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const calls = [...source.matchAll(/\bfetch\s*\(([^)]*)/g)].map((m) => m[1].trim());
      for (const call of calls) {
        assert.match(call, /^[`"']board\.json[?`"']/, `${file}: fetch(${call} ...) is not a fetch of board.json`);
      }
    }
    // The service worker passes requests through; it must refuse to touch another origin.
    const sw = readFileSync(join(SITE, "sw.js"), "utf8");
    assert.match(sw, /origin\s*!==\s*self\.location\.origin\)\s*return/, "sw.js must ignore requests to other origins");
    assert.match(sw, /method\s*!==\s*"GET"\)\s*return/, "sw.js must ignore anything but GET");
    // The calendar feed is never saved or answered for by the service worker.
    assert.ok(!/["'`]calendar\.ics["'`]\s*,/.test(sw.slice(sw.indexOf("const SHELL"), sw.indexOf("];", sw.indexOf("const SHELL")))), "calendar.ics must not be in the saved shell");
    assert.match(sw, /keyFor\(request\) === new URL\(FEED, self\.registration\.scope\)\.href\) return;\s*event\.respondWith/, "sw.js must step aside for the feed before it answers anything");
    // The calendar code is text in, text out: it cannot fetch, store or read her wins.
    const ics = readFileSync(join(SITE, "js", "ics.js"), "utf8");
    for (const word of ["fetch", "localStorage", "navigator", "document", "window", "store.js", "rules.js"]) assert.ok(!ics.includes(word), `js/ics.js must not mention ${word}`);
    // One email link in the whole desk, built in one place, and never with a recipient.
    const everything = [...files, join(SITE, "sw.js"), join(SITE, "index.html")].map((file) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/<!--[\s\S]*?-->/g, "")).join("\n");
    // Asking the browser to keep her list: once, in one place, with the answer thrown away.
    assert.equal((everything.match(/\.persist\s*\(/g) || []).length, 1, "storage.persist() is called in exactly one place");
    assert.match(readFileSync(join(SITE, "js", "app.js"), "utf8"), /const asked = storage\.persist\(\);\n\s*if \(asked && typeof asked\.catch === "function"\) asked\.catch\(\(\) => \{\}\);/, "and its answer is not used");
    assert.doesNotMatch(everything, /\.persisted\s*\(|storage\.estimate|Notification\.requestPermission|permissions\.(query|request)/, "no other storage or permission question is asked");
    const mails = [...everything.matchAll(/mailto:[^`"'\s]*/gi)].map((found) => found[0]);
    assert.deepEqual(mails, ['mailto:?subject=${encodeURIComponent('], "the only mailto: in the code is Send it to my computer, with nothing before the question mark");
    assert.match(everything, /`mailto:\?subject=\$\{encodeURIComponent\("Contest Desk"\)\}&body=\$\{encodeURIComponent\(url\)\}`/, "its subject is the desk's name and its body is the address, and that is all");
    assert.equal([...everything.matchAll(/navigator\.share\(/g)].length, 3, "the share sheet is opened in three places: the backup file, the calendar file, and the desk's address");
    assert.match(everything, /navigator\.share\(\{ title: "Contest Desk", url: desk\.url \}\)/, "the address is shared with a title and nothing else");
    // The static page has no form at all, and nothing with an action.
    const html = readFileSync(join(SITE, "index.html"), "utf8");
    assert.ok(!/\saction\s*=/.test(html), "index.html has an action attribute");
    assert.ok(!/<form/i.test(html), "index.html has a static form");
    assert.ok(!/sms:[^"']*(\?|&|;|body)/i.test(html + readFileSync(join(SITE, "js", "app.js"), "utf8")), "an sms: link carries a body");
    // The station's number is written into the page itself, so it is there even if no script runs.
    const dial = /<div id="dial-body">([\s\S]*?)<\/div>/.exec(html);
    assert.ok(dial, "index.html has #dial-body");
    assert.match(dial[1], /<a [^>]*href="tel:\+19168661005"[^>]*>\(916\) 866-1005<\/a>/, "the static dial card holds the Now 100.5 number as a call link");
    // The other two stations are there too, for the day no board has ever loaded. Nothing else, and no sms: link.
    assert.deepEqual([...html.matchAll(/href="((?:tel|sms):[^"]*)"/g)].map((m) => m[1]), NUMBERS.map((number) => `tel:${number}`), "the only phone links written into index.html are the three verified numbers");
  });

  test("2d. the worker as committed is the un-stamped one, and its list matches the site folder", () => {
    const sw = readFileSync(join(SITE, "sw.js"), "utf8");
    // Stamped by an earlier deploy step, it would read desk-<ten hex digits>. Either is fine
    // here, but a stamp must be the right one for the files beside it.
    const result = stamp(SITE, { write: false });
    assert.ok(result.was === PLACEHOLDER || result.was === result.version, `sw.js says ${result.was}; expected ${PLACEHOLDER}, or ${result.version} if it has been stamped`);
    assert.equal(SW_VERSION, result.was);
    assert.match(sw, /const STAMPED = !VERSION\.endsWith\("-dev"\);/, "the placeholder turns on network-first for local preview");
  });
});

// ---- the browser checks, once per engine ------------------------------------

for (const engine of ENGINES) {
  describe(engine.name, () => {
    let browser;
    const isChromium = engine.name === "chromium";
    before(async () => {
      browser = await engine.type.launch();
    });
    after(async () => {
      await browser?.close();
    });

    // 1 ----------------------------------------------------------------------
    test("1. loads on an iPhone viewport with no errors and every section filled", async () => {
      const { context, page, log } = await open(browser, { real: true });
      try {
        await page.waitForLoadState("networkidle");
        assertQuiet(log, "first load");
        assert.equal(await page.locator("h1").count(), 1, "exactly one h1");
        assert.equal(await page.locator("#today-head").evaluate((el) => el.tagName), "H1", "#today-head is the h1");
        for (const id of ["today-body", "coming-body", "dial-body", "board-body", "wins-body"]) {
          assert.ok((await text(page, `#${id}`)).length > 20, `#${id} has content`);
        }
        await page.waitForFunction((count) => document.querySelectorAll('#board-body [id^="c-"]').length === count, REAL.contests.length);
        for (const id of ["today-body", "coming-body", "dial-body", "board-body"]) {
          const words = await text(page, `#${id}`);
          assert.match(words, /last checked \w+day, \w+ \d{1,2} at (\d{1,2}(:\d\d)? [AP]M|noon|midnight)/i, `#${id} says when the board was last checked`);
          assert.ok(words.includes(`${pacificDay(REAL.checked)} at`), `#${id} gives the day in site/board.json, ${pacificDay(REAL.checked)}`);
        }
        assert.match(await text(page, "#foot-checked"), /last checked/i);
        assert.match(await text(page, "#dateline"), /^\w+day, \w+ \d{1,2}$/, "dateline reads like a date");
        assert.equal(await page.title(), "Contest Desk");
        // A real load, at the real time, has no Preview notice.
        assert.doesNotMatch(await text(page, "#notices"), /Preview/);
        // Every contest in site/board.json is drawn, Now 100.5 first and sister stations after.
        const ids = await page.$$eval('#board-body [id^="c-"]', (els) => els.map((el) => el.id));
        const expected = [...REAL.contests.filter((c) => c.group !== "sister"), ...REAL.contests.filter((c) => c.group === "sister")].map((c) => `c-${c.id}`);
        // (However many that is today. The stations may be running one contest, or ten, or none.)
        assert.deepEqual(ids, expected);
        for (const contest of REAL.contests) {
          const entry = await text(page, `#c-${contest.id}`);
          assert.ok(entry.includes(squash(contest.title)), `${contest.id} shows its title`);
          assert.ok((await page.locator(`#c-${contest.id} a[href="${contest.link}"]`).count()) >= 1, `${contest.id} links to its station page`);
        }
        assert.deepEqual(log.dialogs, []);
      } finally {
        await context.close();
      }
    });

    test("1b. first visit with board.json unreachable still shows the station number and says so", async () => {
      const { context, page, log } = await open(browser, {
        setup: (ctx) => ctx.route("**/board.json*", (route) => route.fulfill({ status: 503, body: "down" })),
        ready: false,
      });
      try {
        await page.waitForFunction(() => /could not load/i.test(document.getElementById("notices").textContent));
        assert.deepEqual(log.page, [], "no uncaught errors");
        assert.match(await text(page, "#dial-body"), /\(916\) 866-1005/);
        assert.equal(await page.locator("h1").count(), 1);
        assertPhoneLinks(await phoneLinks(page), "fallback board");
        // With no board ever saved, the desk does not claim to know what is on, and all three numbers are there.
        const today = await text(page, "#today-body");
        assert.match(today, /The desk cannot tell what is on right now\. The station numbers below are still right\./);
        assert.doesNotMatch(today, /Nothing with a confirmed time/);
        assert.doesNotMatch(await text(page, "#coming-body"), /Nothing confirmed on the air|Nothing with a confirmed time/);
        assert.match(await text(page, "#notices"), /The station numbers below are still right\./);
        assert.deepEqual(await page.$$eval('#dial-body a[href^="tel:"]', (links) => links.map((a) => a.getAttribute("href"))), NUMBERS.map((number) => `tel:${number}`), "the dial card carries all three stations");
        const dial = await text(page, "#dial-body");
        for (const station of Object.values(STATIONS)) assert.ok(dial.includes(station.name) && dial.includes(station.show), `${station.name} and its number are on the dial card`);
      } finally {
        await context.close();
      }
    });

    test("1c. on a first visit over a slow connection, the page does not claim the board failed while it is still loading", async () => {
      const { context, page, log } = await open(browser, {
        setup: (ctx) => ctx.route("**/board.json*", async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE) });
        }),
        ready: false,
      });
      try {
        await page.waitForSelector("#today-body h1");
        await page.waitForTimeout(300);
        const early = await text(page, "#notices");
        const drawnEarly = await page.locator('#board-body [id^="c-"]').count();
        const earlyToday = await text(page, "#today-body");
        const earlyComing = await text(page, "#coming-body");
        const earlyDial = await page.$$eval('#dial-body a[href^="tel:"]', (links) => links.map((a) => a.getAttribute("href")));
        await boardDrawn(page);
        // Until the first board arrives the desk says it is loading, not what is or is not on, and all three numbers are there.
        assert.match(earlyToday, /Loading the contests\./, `while loading, Today says: "${earlyToday}"`);
        assert.doesNotMatch(`${earlyToday} ${earlyComing}`, /Nothing with a confirmed time|Nothing confirmed on the air/);
        assert.deepEqual(earlyDial, NUMBERS.map((number) => `tel:${number}`), "all three numbers while loading");
        assert.doesNotMatch(await text(page, "#today-body"), /Loading the contests/, "and once the board arrives it says what it knows");
        assert.equal(drawnEarly, 0, "the board had not arrived yet when the notices were read");
        assert.doesNotMatch(early, /could not load/i, `while board.json is still on its way the page says: "${early}"`);
        assert.doesNotMatch(early, /out of date/i, `while board.json is still on its way the page says: "${early}"`);
        assert.doesNotMatch(await text(page, "#notices"), /could not load/i, "and once it arrives the notice is gone");
        assert.deepEqual(log.page, []);
      } finally {
        await context.close();
      }
    });

    // 2 ----------------------------------------------------------------------
    test("2a. never contacts a station: every request during load and a full exercise is same-origin", async () => {
      const { context, page, log } = await open(browser, { at: QUIET, real: true });
      try {
        await page.waitForLoadState("networkidle");
        assertPhoneLinks(await phoneLinks(page), "normal state");

        // Open every fold.
        const folds = page.locator("summary");
        for (let i = 0; i < (await folds.count()); i += 1) await folds.nth(i).click();
        assert.ok((await page.locator("details:not([open])").count()) <= 1, "folds open on a tap (the one that starts open toggles shut)");
        // Copy, everywhere it is offered: the numbers, and the calendar's address in Setup.
        const copies = page.locator("[data-copy]");
        const copyCount = await copies.count();
        assert.ok(copyCount >= 2, "Copy buttons exist");
        for (let i = 0; i < copyCount; i += 1) await copies.nth(i).click();
        // Tick the personal checkboxes.
        const checks = page.locator("[data-check]");
        for (let i = 0; i < (await checks.count()); i += 1) await checks.nth(i).check();
        // In-page links.
        await page.evaluate(() => document.querySelectorAll("[data-jump]").forEach((el) => el.click()));

        // No form anywhere has an action, and saving a win neither navigates nor sends anything.
        await page.locator("[data-add]").click();
        assert.equal(await page.locator("form[action], [formaction]").count(), 0, "no form has an action");
        assert.equal(await page.locator("form").count(), 1);
        assert.equal(await page.locator("form").evaluate((form) => form.getAttribute("method")), null, "the win form has no method");
        const urlBefore = page.url();
        const requestsBefore = log.requests.length;
        const navigationsBefore = log.navigations.length;
        await fillForm(page, { prize: "Concert tickets", value: "80" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        await page.waitForTimeout(400);
        assert.equal(page.url(), urlBefore, "saving a win does not change the address");
        assert.equal(log.navigations.length, navigationsBefore, "saving a win does not navigate");
        assert.deepEqual(log.requests.slice(requestsBefore).map((r) => `${r.method} ${r.url}`), [], "saving a win sends no request");
        assert.equal(await winRows(page).count(), 1);

        // Pressing Enter in the last field saves too, and still sends nothing.
        await page.locator("[data-add]").click();
        await fillForm(page, { prize: "Movie passes", value: "30" });
        await page.locator('#winform [name="value"]').press("Enter");
        await page.waitForSelector("#winform", { state: "detached" });
        assert.equal(page.url(), urlBefore);
        assert.equal(await winRows(page).count(), 2);

        // Return in an earlier field moves on to the next one and saves nothing.
        await page.locator("[data-add]").click();
        assert.equal(await page.locator('#winform [name="value"]').getAttribute("inputmode"), "decimal", "the dollars field brings up the number keypad");
        for (const [name, hint] of [["prize", "next"], ["year", "next"], ["value", "done"]]) {
          assert.equal(await page.locator(`#winform [name="${name}"]`).getAttribute("autocomplete"), "off", name);
          assert.equal(await page.locator(`#winform [name="${name}"]`).getAttribute("enterkeyhint"), hint, name);
        }
        await fillForm(page, { prize: "Zoo passes" });
        await page.locator('#winform [name="prize"]').press("Enter");
        await page.waitForTimeout(200);
        assert.equal(await page.locator("#winform").count(), 1, "the form is still open");
        assert.equal(await page.evaluate(() => document.activeElement?.name), "station", "and she is in the next field");
        assert.equal(await winRows(page).count(), 2);
        await page.locator("#winform [data-cancel]").click();

        await page.waitForTimeout(300);
        assert.deepEqual(offOrigin(log), [], "requests that left this origin");
        const methods = [...new Set(log.requests.map((r) => r.method))];
        assert.deepEqual(methods, ["GET"], "only GET requests are ever made");
        const fetched = log.requests.filter((r) => /board\.json/.test(r.url));
        assert.ok(fetched.length >= 1, "board.json was fetched");
        assert.deepEqual(log.dialogs, []);
        assert.deepEqual(log.page, []);

        // Every outside link is https, opens only when she taps it, and nothing is prefetched.
        const outside = await page.$$eval("a[href]", (links, known) => links.map((a) => a.getAttribute("href")).filter((href) => !href.startsWith("#") && !/^(tel|sms):/.test(href) && !known.includes(href)), [FEED_WEBCAL, MAILTO]);
        for (const href of outside) assert.match(href, /^https:\/\/[^\s"'<>]+$/, `outside link ${href} must be https`);
        // The one other kind of link: Get alerts, to this copy's own calendar and nowhere else.
        assert.deepEqual(await page.$$eval('a[href^="webcal"]', (links) => links.map((a) => a.getAttribute("href"))), [FEED_WEBCAL]);
        // And the one email link: to nobody, about nothing but the desk's own address.
        assert.deepEqual(await page.$$eval('a[href^="mailto"]', (links) => links.map((a) => `${a.id}: ${a.getAttribute("href")}`)), [`computer-send: ${MAILTO}`, `computer-mail: ${MAILTO}`], "the one email, to nobody, on the button and on the link beside it");
        assert.ok(log.requests.every((r) => !/calendar\.ics/.test(r.url)), "the page itself never asks for the calendar feed");
        assert.equal(await page.locator('link[rel~="prefetch"], link[rel~="preconnect"], link[rel~="dns-prefetch"], iframe, img[src^="http"], script[src^="http"]').count(), 0);
      } finally {
        await context.close();
      }
    });

    test("2b. tel: and sms: links use only the three verified numbers, in normal and live states", async () => {
      // Live call window, as on the seed board.
      const live = await open(browser, { at: LIVE });
      try {
        assert.ok(await live.page.locator("#today.is-live").count(), "the cash contest window is live");
        const hrefs = await phoneLinks(live.page);
        assertPhoneLinks(hrefs, "live call state");
        assert.deepEqual([...new Set(hrefs.filter((h) => h.startsWith("tel:")).map((h) => h.slice(4)))].sort(), [...NUMBERS].sort(), "all three numbers are offered while names are read");
        for (const href of hrefs.filter((h) => h.startsWith("sms:"))) assert.equal(href, "sms:+19168661005", "only Now 100.5 has a text line");
        await live.page.waitForLoadState("networkidle");
        assert.deepEqual(offOrigin(live.log), []);
      } finally {
        await live.context.close();
      }

      // A live text window: the seed board's text contest, marked confirmed for this test only.
      const board = structuredClone(FIXTURE);
      board.windows.find((w) => w.id === "hb5").confirmed = true;
      const texting = await open(browser, { at: "2026-12-28T20:30:00-08:00", board });
      try {
        await texting.page.waitForSelector("#today.is-live");
        const inToday = await texting.page.$$eval("#today-body a[href]", (links) => links.map((a) => a.getAttribute("href")).filter((h) => /^(tel|sms):/.test(h)));
        assert.ok(inToday.includes("sms:+19168661005"), "a live text window offers a blank message to the station");
        assertPhoneLinks(await phoneLinks(texting.page), "live text state");
        assert.deepEqual(offOrigin(texting.log), []);
        assert.deepEqual(texting.log.page, []);
      } finally {
        await texting.context.close();
      }
    });

    // 3 ----------------------------------------------------------------------
    test("3. works offline after the first visit, and keeps a win added offline", async (t) => {
      const { context, page, log } = await open(browser, { at: QUIET, real: true });
      try {
        assert.equal(await serviceWorkerState(page), "controlled", "the service worker is active and controls the page on the first visit");
        await page.waitForLoadState("networkidle");
        const online = [...new Set(log.requests.filter((r) => r.method === "GET" && r.url.startsWith(BASE)).map((r) => r.url.replace(/\?.*$/, "")))];

        await context.setOffline(true);
        log.page.length = 0;
        log.console.length = 0;
        log.failed.length = 0;
        await page.reload();
        await boardDrawn(page);
        assert.deepEqual(log.page, [], "no uncaught errors offline");
        assert.equal(await page.locator("h1").count(), 1);
        assert.equal(await page.locator('#board-body [id^="c-"]').count(), REAL.contests.length, "the whole board is drawn offline");
        const dial = Object.values(REAL.phones).find((phone) => phone.text) || Object.values(REAL.phones)[0];
        assert.ok((await text(page, "#dial-body")).includes(STATIONS[dial.tel].show), `the dial number ${STATIONS[dial.tel].show} is there offline`);
        assertPhoneLinks(await phoneLinks(page), "offline");
        assert.ok((await text(page, "#today-body")).includes(`${pacificDay(REAL.checked)} at`), "the saved board still says when it was last checked");
        assert.doesNotMatch(await text(page, "#notices"), /could not load/i, "the saved board is used, not the fallback");

        // Styles and fonts came from the saved copy.
        const look = await page.evaluate(async () => {
          await document.fonts.ready;
          const faces = [...document.fonts].map((face) => `${face.family.replace(/["']/g, "")}: ${face.status}`);
          return { faces, sheets: [...document.styleSheets].map((sheet) => sheet.cssRules.length), bodyFont: getComputedStyle(document.body).fontFamily };
        });
        assert.ok(look.sheets.length >= 1 && look.sheets.every((rules) => rules > 20), "the stylesheet loaded offline");
        assert.ok(look.faces.some((face) => face.endsWith(": loaded")), `at least one web font loaded offline (${look.faces.join(", ")})`);
        assert.ok(!look.faces.some((face) => face.endsWith(": error")), `no web font failed offline (${look.faces.join(", ")})`);

        // Everything the page asked for online can be had again offline, plus the Home Screen icons.
        const wanted = [...new Set([...online, `${BASE}manifest.webmanifest`, `${BASE}icons/apple-touch-icon.png`, `${BASE}icons/icon-192.png`, `${BASE}icons/icon-512.png`])].filter((url) => !url.endsWith("/sw.js"));
        const missing = await page.evaluate(async (urls) => {
          const out = [];
          for (const url of urls) {
            try {
              const response = await fetch(url);
              if (!response.ok) out.push(`${response.status} ${url}`);
            } catch (error) {
              out.push(`unreachable ${url}`);
            }
          }
          return out;
        }, wanted);
        assert.deepEqual(missing, [], "files that cannot be had offline");

        // A win added offline survives another offline reload.
        await addWin(page, { prize: "Concert tickets", date: "2026-12-01", value: "80" });
        assert.equal(await winRows(page).count(), 1);
        await page.reload();
        await boardDrawn(page);
        assert.deepEqual(await winTexts(page).then((rows) => rows.length), 1, "the win is still listed after an offline reload");
        assert.match((await winTexts(page))[0], /Concert tickets/);
        assert.equal((await stored(page)).wins.length, 1);
        assert.deepEqual(log.page, [], "no uncaught errors offline");
        if (log.console.length) t.diagnostic(`console errors while offline (network failures are expected): ${[...new Set(log.console)].join(" | ")}`);

        // Back online it carries on as before.
        await context.setOffline(false);
        await page.reload();
        await boardDrawn(page);
        assert.equal(await winRows(page).count(), 1);
      } finally {
        await context.close();
      }
    });

    test("3b. when the host answers with an error page, the saved desk is shown instead", async () => {
      const { context, page, log } = await open(browser, { at: QUIET, real: true });
      try {
        assert.equal(await serviceWorkerState(page), "controlled");
        await page.waitForLoadState("networkidle");
        siteDown = true;
        log.page.length = 0;
        await page.reload();
        await page.waitForTimeout(500);
        const shown = squash(await page.locator("body").innerText()).slice(0, 80);
        assert.equal(await page.title(), "Contest Desk", `with the host answering 503 to everything, she sees: "${shown}"`);
        await boardDrawn(page);
        assert.equal(await page.locator('#board-body [id^="c-"]').count(), REAL.contests.length, "the saved board is drawn");
        assert.equal(await page.locator("h1").count(), 1);
        assert.deepEqual(log.page, []);
      } finally {
        siteDown = false;
        await context.close();
      }
    });

    // 4 ----------------------------------------------------------------------
    const BROKEN_STORAGE = {
      "window.localStorage throws": () => {
        Object.defineProperty(window, "localStorage", {
          configurable: true,
          get() {
            throw new DOMException("The operation is insecure.", "SecurityError");
          },
        });
      },
      "getItem and setItem throw": () => {
        const deny = () => {
          throw new DOMException("The operation is insecure.", "SecurityError");
        };
        Storage.prototype.getItem = deny;
        Storage.prototype.setItem = deny;
        Storage.prototype.removeItem = deny;
      },
      "only setItem throws (storage full)": () => {
        Storage.prototype.setItem = () => {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        };
      },
      "localStorage is null": () => {
        Object.defineProperty(window, "localStorage", { configurable: true, get: () => null });
      },
    };
    for (const [name, init] of Object.entries(BROKEN_STORAGE)) {
      test(`4. works with storage disabled: ${name}`, async () => {
        const { context, page, log } = await open(browser, { at: QUIET, init });
        try {
          await page.waitForLoadState("networkidle");
          assertQuiet(log, name);
          assert.match(await text(page, "#notices"), /not saving/i, "the page says it is not saving");
          assert.equal(await headline(page), "Clear to win.");
          await addWin(page, { prize: "Concert tickets", date: "2026-12-10", value: "250" });
          const rows = await winTexts(page);
          assert.equal(rows.length, 1, "the win shows in the list, held in memory");
          assert.match(rows[0], /Concert tickets/);
          assert.match(rows[0], /\$250/);
          assert.match(await text(page, "#wins-note"), /not saving|will not be kept/i, "saving a win repeats that it will not be kept");
          assert.equal(await headline(page), "On hold until March 10, 2027.", "the rules still run on the in-memory list");
          assert.match(await text(page, "#notices"), /not saving/i);
          // Edit and remove work in memory too.
          await page.locator('#wins-body [id^="win-"] [data-remove]').click();
          await page.locator('#wins-body [id^="win-"] [data-remove]').click();
          assert.equal(await winRows(page).count(), 0);
          assert.deepEqual(log.page, []);
          assert.deepEqual(log.dialogs, []);
        } finally {
          await context.close();
        }
      });
    }

    // 5 ----------------------------------------------------------------------
    test("5a. an update keeps existing wins: the old bare-array shape is migrated", async () => {
      const old = [
        { prize: "Concert tickets", station: "now", date: "2026-11-02", value: 80, note: "made-up extra field" },
        { id: "keep-me", prize: "Movie passes", station: "mix", date: null, year: 2019, value: null },
      ];
      const { context, page, log } = await open(browser, { at: QUIET, stored: old });
      try {
        const rows = await winTexts(page);
        assert.equal(rows.length, 2, "both wins are listed");
        assert.ok(rows.some((row) => /Concert tickets/.test(row) && /\$80/.test(row) && /Nov 2, 2026/.test(row)), rows.join(" | "));
        assert.ok(rows.some((row) => /Movie passes/.test(row) && /2019/.test(row)), rows.join(" | "));
        const now = await stored(page);
        assert.equal(Array.isArray(now), false, "storage is rewritten as an object");
        assert.equal(now.v, 1);
        assert.equal(now.wins.length, 2);
        const first = now.wins.find((w) => w.prize === "Concert tickets");
        assert.equal(first.note, "made-up extra field", "an unknown field on a win is kept");
        assert.equal(first.date, "2026-11-02");
        assert.equal(first.value, 80);
        assert.equal(typeof first.id, "string");
        assert.equal(now.wins.find((w) => w.prize === "Movie passes").id, "keep-me");
        assert.deepEqual(log.page, []);
        assert.doesNotMatch(await text(page, "#notices"), /not saving/i);
        // And it is stable: a second load changes nothing.
        await page.reload();
        await boardDrawn(page);
        const again = await stored(page);
        assert.deepEqual(again.wins, now.wins, "a reload leaves the wins exactly as they were");
      } finally {
        await context.close();
      }
    });

    test("5b. an update keeps existing wins: unknown fields in the current shape survive", async () => {
      const before = stateWith(
        [win("w-1", "Concert tickets", "now", "2026-11-02", 80, { seat: "made-up extra field" })],
        { checks: { cash: true }, starters: ["starter-0-2026-01-01"], futureThing: { keep: ["this", 1] } },
      );
      const { context, page, log } = await open(browser, { at: QUIET, stored: before });
      try {
        assert.equal(await winRows(page).count(), 1);
        assert.match((await winTexts(page))[0], /Concert tickets/);
        const now = await stored(page);
        assert.equal(now.v, 1);
        assert.deepEqual(now.wins, before.wins, "the win is unchanged, extra field included");
        assert.deepEqual(now.futureThing, before.futureThing, "an unknown top-level field is kept");
        assert.deepEqual(now.checks, { cash: true });
        assert.deepEqual(now.starters, ["starter-0-2026-01-01"]);
        assert.equal(await page.locator('[data-check="cash"]').isChecked(), true, "her checkbox is still ticked");
        // Adding and editing afterwards still keeps the unknown fields.
        await addWin(page, { prize: "Movie passes", date: "2026-12-01", value: "30" });
        await page.locator('#win-w-1 [data-edit]').click();
        await fillForm(page, { value: "95" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        const later = await stored(page);
        assert.deepEqual(later.futureThing, before.futureThing);
        assert.equal(later.wins.find((w) => w.id === "w-1").seat, "made-up extra field");
        assert.equal(later.wins.find((w) => w.id === "w-1").value, 95);
        assert.equal(later.wins.length, 2);
        assert.deepEqual(log.page, []);
      } finally {
        await context.close();
      }
    });

    test("5c. storage written by a newer desk, or damaged, never loses the list silently", async () => {
      // A list saved by a newer desk, in a shape this one has never seen: an extra field on the
      // list and on a win, and spacing this desk would not write.
      const newer = JSON.stringify({ ...stateWith([win("w-1", "Concert tickets", "now", "2026-11-02", 80, { newWinField: [1, 2] })]), v: 2, shinyNewField: true }, null, 3);
      const raw = (page) => page.evaluate((key) => window.localStorage.getItem(key), KEY);
      const a = await open(browser, { at: QUIET, stored: newer });
      try {
        assert.equal(await winRows(a.page).count(), 1, "wins from a newer version are still listed");
        assert.equal(await raw(a.page), newer, "and the saved list is left exactly as it was, byte for byte");
        const notices = await text(a.page, "#notices");
        assert.match(notices, /This copy of the desk is older than your list\./, "the page says why it is not saving");
        assert.match(notices, /Your wins are safe/);
        assert.doesNotMatch(notices, /Private browsing/, "and does not blame private browsing");
        // The rules still run on the list, and a change is held in memory and said not to be kept.
        assert.equal(await headline(a.page), "Clear to win.");
        await addWin(a.page, { prize: "Movie passes", date: "2026-12-20", value: "30" });
        assert.equal(await winRows(a.page).count(), 2);
        assert.match(await text(a.page, "#wins-note"), /older than your list, so the change will not be kept/);
        await a.page.locator('#win-w-1 [data-remove]').click();
        await a.page.locator('#win-w-1 [data-remove]').click();
        assert.match(await text(a.page, "#wins-note"), /Removed Concert tickets\. This copy of the desk is older/);
        await a.page.locator('[data-check="cash"]').check();
        await a.page.evaluate(() => window.dispatchEvent(new Event("online")));
        await a.page.waitForTimeout(500);
        assert.equal(await raw(a.page), newer, "adding, removing, ticking a box and a board refresh all leave the saved list untouched");
        assert.deepEqual(a.log.page, []);
      } finally {
        await a.context.close();
      }
      // Unreadable text in the key: the page must still open, keep that text aside untouched, say so once, and carry on saving.
      const b = await open(browser, { at: QUIET, stored: "{not json" });
      try {
        assert.deepEqual(b.log.page, []);
        assert.equal(await headline(b.page), "The desk cannot tell right now.", "a list that was lost may have held a wait");
        assert.equal(await b.page.locator("#today").getAttribute("data-state"), "needs-value");
        assert.match(await text(b.page, "#today-body .status-note"), /^Your saved list could not be read, so the desk does not know your waits\. Bring back a copy, or add your wins again\./);
        assert.doesNotMatch(await text(b.page, "#today-body"), /Clear to win|nothing is making you wait/);
        assert.equal(await b.page.evaluate(() => window.localStorage.getItem("contest-desk-kept")), "{not json", "the damaged text is kept aside exactly as it was");
        const notices = await text(b.page, "#notices");
        assert.match(notices, /Your saved list could not be read\. A copy of it was kept on this phone/, "and the page says so");
        assert.equal(notices.match(/could not be read/g).length, 1, "once");
        assert.doesNotMatch(notices, /not saving|!/i);
        await addWin(b.page, { prize: "Movie passes", date: "2026-10-20", value: "30" });
        assert.equal((await stored(b.page)).wins.length, 1, "a win added afterwards is saved");
        assert.equal(await headline(b.page), "Clear to win.", "once she has added a win the desk answers from her list again");
        assert.equal(await b.page.evaluate(() => window.localStorage.getItem("contest-desk-kept")), "{not json", "and saving never touches the kept copy");
        await b.page.reload();
        await boardDrawn(b.page);
        assert.equal(await winRows(b.page).count(), 1);
        assert.doesNotMatch(await text(b.page, "#notices"), /could not be read/, "the next open has a list it can read, and says nothing more");
        assert.deepEqual(b.log.page, []);
      } finally {
        await b.context.close();
      }
      // The right kind of thing with nothing readable in it is said too, and kept the same way.
      const c = await open(browser, { at: QUIET, stored: "[1,2]" });
      try {
        assert.match(await text(c.page, "#notices"), /Your saved list could not be read\./);
        assert.equal(await headline(c.page), "The desk cannot tell right now.");
        assert.equal(await c.page.evaluate(() => window.localStorage.getItem("contest-desk-kept")), "[1,2]");
        assert.deepEqual(c.log.page, []);
      } finally {
        await c.context.close();
      }
    });

    // 6 ----------------------------------------------------------------------
    test("6. Today's sentence: clear, needs a value, on hold", async () => {
      const clear = await open(browser, { at: QUIET });
      try {
        assert.equal(await headline(clear.page), "Clear to win.");
        assert.equal(await clear.page.locator("#today").getAttribute("data-state"), "clear");
        assert.equal(await clear.page.locator("#today-body [data-edit]").count(), 0);
      } finally {
        await clear.context.close();
      }

      const needs = await open(browser, { at: QUIET, stored: stateWith([win("w-1", "Concert tickets", "now", "2026-12-10", null)]) });
      try {
        const { page } = needs;
        // Fourteen days on, with no value: the shortest wait there is has not run out, and that much is known.
        assert.equal(await headline(page), "On hold until at least January 9, 2027.");
        assert.equal(await page.locator("#today").getAttribute("data-state"), "hold");
        assert.equal(squash(await page.locator("#today-head .status-until").textContent()), "until at least January 9, 2027.");
        assert.match(await text(page, "#today-body .status-note"), /^Add the prize value and the desk can give you the exact date\./);
        assert.equal(await page.locator("#today-body [data-hold]").count(), 0, "a day that is only a floor is not offered for her calendar");
        const button = page.locator("#today-body [data-edit]");
        assert.equal(squash(await button.textContent()), "Add the value");
        await button.click();
        await page.waitForSelector("#winform");
        const focus = await page.evaluate(() => ({ name: document.activeElement?.name, inForm: Boolean(document.activeElement?.closest("#winform")) }));
        assert.deepEqual(focus, { name: "value", inForm: true }, "the value field has focus");
        assert.equal(await page.locator('#winform [name="prize"]').inputValue(), "Concert tickets", "the form is the edit form for that win");
        assert.equal(await page.locator('#winform [name="date"]').inputValue(), "2026-12-10");
        // The form is on screen, not somewhere she has to hunt for.
        const inView = () => {
          const r = document.querySelector('#winform [name="value"]').getBoundingClientRect();
          return r.top >= 0 && r.bottom <= window.innerHeight;
        };
        await page.waitForFunction(inView, null, { timeout: 4000 }).catch(() => {});
        const box = await page.locator('#winform [name="value"]').boundingBox();
        assert.ok(await page.evaluate(inView), `the value field is scrolled into view (it is at y ${box?.y} in an 844 px window)`);

        await fillForm(page, { value: "250" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        assert.equal(await headline(page), "On hold until March 10, 2027.", "Dec 10, 2026 plus 90 days");
        assert.match(await text(page, "#today-body .status-note"), /may shorten a wait\. If you hear your name, call anyway\.$/, "with a name call coming up, the hold note ends by saying to call anyway");
        assert.deepEqual(await page.$$eval("#today-body .status-note .nb", (runs) => runs.map((run) => run.textContent)), ["90-day"], "the wait is kept on one line");
        assert.match(await text(page, "#today-body"), /\b76 days to go\b/, "days remaining, counted from Dec 24");
        assert.equal(await page.locator("#today").getAttribute("data-state"), "hold");
        assert.equal(await page.locator("#today-body [data-edit]").count(), 0, "nothing left to ask for");
        assert.equal(await winRows(page).count(), 1, "the win was edited, not duplicated");
        assert.equal((await stored(page)).wins[0].value, 250);
        assert.deepEqual(needs.log.page, []);
      } finally {
        await needs.context.close();
      }

      // Each tier, and wins that do not count.
      const cases = [
        [[win("w", "Concert tickets", "now", "2026-12-10", 100)], "On hold until January 9, 2027.", "$100 is 30 days"],
        [[win("w", "Concert tickets", "knci", "2026-08-31", 500)], "On hold until March 1, 2027.", "$500 is 6 months; February has no 31st, so the day after it ends"],
        [[win("w", "Concert tickets", "mix", "2026-12-10", 1000)], "On hold until December 10, 2027.", "$1,000 is 12 months"],
        [[win("w", "Concert tickets", "other", "2026-12-10", 1000)], "Clear to win.", "another station's prize starts no wait"],
        [[win("w", "Concert tickets", "now", "2026-11-24", 100)], "Clear to win.", "a 30-day wait that ended today"],
        [[win("w", "Concert tickets", "now", "2025-12-01", null)], "Clear to win.", "an unvalued win more than a year old cannot be holding her"],
      ];
      for (const [wins, expected, why] of cases) {
        const run = await open(browser, { at: QUIET, stored: stateWith(wins) });
        try {
          assert.equal(await headline(run.page), expected, why);
        } finally {
          await run.context.close();
        }
      }
    });

    test("6b. the cash contest hold appears at $600 in 60 days", async () => {
      const wins = [win("w-1", "Concert tickets", "now", "2026-12-10", 350), win("w-2", "Theme park passes", "mix", "2026-11-20", 250)];
      const { context, page } = await open(browser, { at: QUIET, stored: stateWith(wins) });
      try {
        // $600 total; the Nov 20 win leaves the window on Jan 20 (day 61), which brings it under.
        assert.match(await text(page, "#today-body"), /Cash contest: on hold until Wednesday, January 20, 2027/);
        assert.match(await text(page, "#c-cash"), /Cash contest: on hold until Wednesday, January 20, 2027/);
      } finally {
        await context.close();
      }
      // Only the cash rule holds her: six $100 prizes, every 30-day wait over. Today must not say "Clear to win."
      const six = ["2026-10-30", "2026-11-02", "2026-11-05", "2026-11-10", "2026-11-15", "2026-11-20"].map((date, i) => win(`c-${i}`, "Movie passes", "now", date, 100));
      const only = await open(browser, { at: QUIET, stored: stateWith(six) });
      try {
        assert.equal(await headline(only.page), "On hold for the cash contest until Wednesday, December 30.");
        assert.equal(await only.page.locator("#today").getAttribute("data-state"), "hold");
        assert.equal(squash(await only.page.locator("#today-head .status-until").textContent()), "until Wednesday, December 30.", "the date is set the way the prize wait's is");
        const today = await text(only.page, "#today-body");
        assert.doesNotMatch(today, /Clear to win|Nothing in your wins list is holding you back/);
        assert.equal(today.match(/You have logged \$600 from these three stations in the last 60 days, and the cash contest is closed to anyone at \$600 or more\./g).length, 1, "why, said once");
        assert.doesNotMatch(today, /Cash contest: on hold/, "the line under it is not a second copy");
        assert.equal(await only.page.locator('#today-body [data-hold="cash"][data-until="2026-12-30"]').count(), 1, "the day is still offered for her calendar");
        assert.match(await text(only.page, "#c-cash"), /Cash contest: on hold until Wednesday, December 30/, "the board card still says it");
        assert.deepEqual(only.log.page, []);
      } finally {
        await only.context.close();
      }
    });

    // 7 ----------------------------------------------------------------------
    test("7a. wins: add, add by year, edit, remove in two taps, validation, totals", async () => {
      const { context, page, log } = await open(browser, { at: QUIET });
      try {
        assert.equal(await winRows(page).count(), 0);
        assert.match(await text(page, "#wins-body"), /About 30 Disneyland tickets and a stack of concert tickets before this desk(?!\.)/);
        assert.match(await text(page, "#wins-body"), /\$600/, "the $600 sentence");
        assert.match(await text(page, "#wins-body"), /1099/);

        // Validation: nothing is saved until it is right, and the reason is said.
        await page.locator("[data-add]").click();
        assert.equal(await page.locator('#winform [name="date"]').inputValue(), "2026-12-24", "the date starts at today, Pacific");
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /what you won/i, "empty prize");
        assert.equal(await page.evaluate(() => document.activeElement?.name), "prize", "focus goes to the field that is wrong");
        const marked = () => page.$$eval("#winform [aria-invalid]", (fields) => fields.map((field) => `${field.name}:${field.getAttribute("aria-invalid")}:${field.getAttribute("aria-describedby")}`));
        assert.deepEqual(await marked(), ["prize:true:form-error"], "and that field is marked, and tied to the words that say why");
        const errorAfter = () => page.evaluate(() => {
          const before = document.getElementById("form-error").previousElementSibling;
          return before?.matches("input, select") ? `${before.name} itself` : before?.querySelector("input, select")?.name;
        });
        // The field at fault and its words are brought into view, whatever the browser does on focus.
        const faultInView = async (name) => {
          await page.waitForFunction((field) => {
            const box = document.querySelector(`#winform [name="${field}"]`).getBoundingClientRect();
            const words = document.getElementById("form-error").getBoundingClientRect();
            return box.top >= 0 && words.bottom <= window.innerHeight && words.height > 0;
          }, name, { timeout: 4000 });
        };
        await faultInView("prize");
        assert.equal(await errorAfter(), "prize", "the words sit right under the field they are about");
        assert.equal(await page.locator("#winform").getAttribute("aria-labelledby"), "winform-head", "the form has a name");
        assert.deepEqual(await page.$$eval('#winform [aria-required="true"]', (fields) => fields.map((field) => field.name)), ["prize", "date"]);
        assert.equal(await page.locator('#winform [name="value"]').getAttribute("aria-labelledby"), "value-label");
        assert.equal(squash(await page.locator("#value-label").textContent()), "Value in dollars", "the value field is named by its label alone");
        assert.equal(await page.locator('#winform [name="value"]').getAttribute("aria-describedby"), "value-hint", "and its help is tied to it as a description");
        assert.equal(squash(await page.locator("#value-hint").textContent()), "What the prize is worth. Use the station's figure if you have it. It sets how long you wait. Leave it blank if you don't know yet. The desk will not guess.");
        assert.equal(squash(await page.locator("#winform .winform-head").textContent()), "Add a win");
        await page.locator('#winform [name="prize"]').pressSequentially("C");
        assert.deepEqual(await marked(), [], "the mark comes off as soon as she changes the field");
        assert.equal(await text(page, "#form-error"), "", "and the words with it");
        await fillForm(page, { prize: "   " });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /what you won/i, "a prize of spaces is empty");
        await fillForm(page, { prize: "Concert tickets", date: "2027-06-01" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /ahead|today or earlier/i, "future date");
        await fillForm(page, { date: "2026-12-25" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /ahead|today or earlier/i, "tomorrow is still ahead");
        await fillForm(page, { date: "2026-11-02", value: "abc" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /number/i, "bad value");
        await fillForm(page, { value: "-5" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /number/i, "negative value");
        assert.deepEqual(await marked(), ["value:true:form-error value-hint"], "only the field at fault is marked, and it keeps its help");
        assert.equal(await errorAfter(), "value itself", "for the value the words come straight after the field, before its help");
        assert.equal(await page.evaluate(() => document.getElementById("form-error").nextElementSibling?.id), "value-hint");
        assert.equal(await page.locator("#form-error").count(), 1, "there is one error line, and it moves");
        await page.evaluate(() => window.scrollTo(0, 0));
        await submitForm(page);
        await faultInView("value");
        await fillForm(page, { value: "1.200,50" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /number/i, "a comma that is not between thousands is not guessed at");
        await fillForm(page, { value: "99999999999999999999999" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /\$1,000,000 or less/, "a value past a million dollars is refused");
        await fillForm(page, { date: "1900-06-01", value: "80" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /too far back/i, "a date before 1950 is refused");
        assert.deepEqual(await marked(), ["date:true:form-error"]);
        assert.equal(await errorAfter(), "date");
        assert.equal(await page.locator('#winform [name="value"]').getAttribute("aria-describedby"), "value-hint", "the value field keeps its help once its mark comes off");
        await fillForm(page, { date: "2026-11-02", value: "-5" });
        await submitForm(page);
        assert.equal(await page.locator("#form-error").getAttribute("role"), "alert");
        assert.equal(await page.locator("#winform").count(), 1, "the form stays open");
        assert.equal((await stored(page)).wins.length, 0, "nothing was saved while it was wrong");

        // Add, dated. A value typed with a dollar sign and a comma is understood.
        await fillForm(page, { value: "$1,080.50" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        let rows = await winTexts(page);
        assert.equal(rows.length, 1);
        assert.match(rows[0], /Concert tickets/);
        assert.match(rows[0], /Now 100\.5/);
        assert.match(rows[0], /Nov 2, 2026/);
        assert.match(rows[0], /\$1,080\.50/);
        assert.match(await text(page, "#wins-note"), /Added Concert tickets/);

        // Correct the value by editing.
        await page.locator('#wins-body [id^="win-"] [data-edit]').click();
        assert.equal(await page.locator('#winform [name="value"]').inputValue(), "1080.5");
        await fillForm(page, { prize: "Concert tickets, floor seats", value: "80" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        rows = await winTexts(page);
        assert.equal(rows.length, 1, "an edit does not add a row");
        assert.match(rows[0], /Concert tickets, floor seats/);
        assert.match(rows[0], /\$80/);
        assert.doesNotMatch(rows[0], /1,080/);

        // A second dated win on a sister station, then one remembered only by year.
        await addWin(page, { prize: "Theme park passes", station: "mix", date: "2026-06-15", value: "120" });
        await page.locator("[data-add-year]").click();
        assert.equal(await page.locator('#winform [name="year"]').isVisible(), true, "the year field shows");
        assert.equal(squash(await page.locator("#winform .winform-head").textContent()), "Add an old win", "the form says what she asked for");
        assert.equal(await page.locator('#winform [name="date"]').isVisible(), false, "the date field is hidden");
        await fillForm(page, { prize: "Movie passes", year: "2031" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /year/i, "a year in the future is refused");
        await fillForm(page, { year: "19" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /year/i, "a two-digit year is refused");
        await fillForm(page, { year: "1900" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /too far back/i, "a year before 1950 is refused");
        await fillForm(page, { year: "2019" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        rows = await winTexts(page);
        assert.equal(rows.length, 3);
        assert.match(rows[0], /Concert tickets, floor seats/, "newest first");
        assert.match(rows[1], /Theme park passes/);
        assert.match(rows[1], /Mix 96/);
        assert.match(rows[2], /Movie passes/);
        assert.match(rows[2], /2019/);
        assert.doesNotMatch(rows[2], /No value yet/i);
        assert.equal(squash(await page.locator('#wins-body [id^="win-"]').nth(2).locator(".win-value").textContent()), "No value", "and its value column does not say yet");
        assert.match(rows[2], /No value needed\. Its wait is over\./, "a win too old to hold her is not asked for its value");
        assert.equal(await page.locator('#wins-body [id^="win-"]').nth(2).locator(".win-flag").count(), 0);

        // Editing the year-only win opens on the year, and it can be given a real date instead.
        const byYear = page.locator('#wins-body [id^="win-"]').filter({ hasText: "Movie passes" });
        await byYear.locator("[data-edit]").click();
        assert.equal(await page.locator('#winform [name="yearOnly"]').isChecked(), true);
        assert.equal(await page.locator('#winform [name="year"]').inputValue(), "2019");
        await page.locator("#winform label").filter({ has: page.locator('[name="yearOnly"]') }).click();
        assert.equal(await page.locator('#winform [name="date"]').isVisible(), true, "unticking the box brings the date field back");
        assert.equal(await page.locator('#winform [name="year"]').isVisible(), false);
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /date/i, "a date is asked for once the box is unticked");
        await page.locator("#winform label").filter({ has: page.locator('[name="yearOnly"]') }).click();
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        // After the station and a comma the words run on in lower case. (Copy my list, check 7c, keeps the capital.)
        assert.match((await winTexts(page))[2], /Now 100\.5, sometime in 2019/, "ticking it again keeps the year");

        // Year total: $80 + $120 in 2026; the 2019 win is not in it.
        const body = await text(page, "#wins-body");
        assert.match(body, /\$200\b/, "this year's total");
        assert.match(body, /in 2026, across 2 wins/);
        assert.match(body, /Form 1099 when a calendar year's prizes total \$600 or more/);

        // On January 1 the total starts again, and last year's stays in sight until this year has one.
        const lastYear = [win("y-1", "Concert tickets", "now", "2026-03-02", 80), win("y-2", "Movie passes", "mix", "2026-06-15", 20), win("y-3", "Dinner for two", "knci", "2026-09-01", 15), win("y-4", "Fair tickets", "other", "2026-07-04", 500)];
        for (const [wins, empty] of [
          [lastYear, "No wins listed for 2027 yet."],
          [[...lastYear, win("y-5", "Raffle basket", "other", "2027-01-01", 60)], "No wins from these three stations listed for 2027 yet."],
        ]) {
          const newYear = await open(browser, { at: "2027-01-01T09:00:00-08:00", stored: stateWith(wins) });
          try {
            assert.deepEqual(await newYear.page.$$eval("#wins-body .year .year-label", (lines) => lines.map((line) => line.textContent.replace(/\s+/g, " ").trim())), [empty, "In 2026: $115 from these three stations, across 3 wins."]);
            assert.equal(await newYear.page.locator("#wins-body .year-total").count(), 0, "no big $0");
          } finally {
            await newYear.context.close();
          }
        }

        // What she types is shown as text, never run as markup.
        await addWin(page, { prize: '<img src=x onerror="window.__xss=1"> & "quotes"', date: "2026-03-03", value: "5" });
        assert.equal(await page.evaluate(() => window.__xss), undefined);
        assert.equal(await page.locator("#wins-body img, #today-body img").count(), 0);
        assert.ok((await winTexts(page)).some((row) => row.includes('<img src=x onerror="window.__xss=1"> & "quotes"')));

        // Remove takes two taps, and no browser dialog.
        const markup = page.locator('#wins-body [id^="win-"]').filter({ hasText: "<img" });
        await markup.locator("[data-remove]").click();
        assert.equal(await winRows(page).count(), 4, "one tap does not remove");
        assert.match(squash(await markup.locator("[data-remove]").textContent()), /again/i, "the button asks for a second tap");
        await markup.locator("[data-remove]").click();
        assert.equal(await winRows(page).count(), 3, "the second tap removes");
        assert.equal((await stored(page)).wins.length, 3);
        assert.match(await text(page, "#wins-note"), /Removed/);

        // Tapping Remove on one win and then on another must not remove the second on its first tap.
        const first = page.locator('#wins-body [id^="win-"]').filter({ hasText: "Theme park passes" });
        const second = page.locator('#wins-body [id^="win-"]').filter({ hasText: "Movie passes" });
        await first.locator("[data-remove]").click();
        await second.locator("[data-remove]").click();
        assert.equal(await winRows(page).count(), 3, "a first tap on a different win only arms it");
        await second.locator("[data-remove]").click();
        assert.equal(await winRows(page).count(), 2);
        assert.equal(await first.count(), 1, "the win that was armed first is still there");

        // Cancel leaves everything alone.
        await page.locator("[data-add]").click();
        await fillForm(page, { prize: "Never saved" });
        await page.locator("[data-cancel]").click();
        assert.equal(await page.locator("#winform").count(), 0);
        assert.equal(await winRows(page).count(), 2);

        assert.deepEqual(log.dialogs, [], "no alert, confirm or prompt at any point");
        assert.deepEqual(log.page, []);
        assert.deepEqual(log.console, []);
      } finally {
        await context.close();
      }
    });

    test("7b. Remove disarms itself after a few seconds", { skip: !isChromium && "timing only; run once, in Chromium" }, async () => {
      const { context, page } = await open(browser, { at: QUIET, stored: stateWith([win("w-1", "Concert tickets", "now", "2026-11-02", 80)]) });
      try {
        await page.locator("#win-w-1 [data-remove]").click();
        assert.match(squash(await page.locator("#win-w-1 [data-remove]").textContent()), /again/i);
        await page.waitForFunction(() => !/again/i.test(document.querySelector("#win-w-1 [data-remove]").textContent), null, { timeout: 7000 });
        await page.locator("#win-w-1 [data-remove]").click();
        assert.equal(await winRows(page).count(), 1, "a tap long after the first one only arms it again");
      } finally {
        await context.close();
      }
    });

    test("7c. Copy my list puts the list on the clipboard", async () => {
      const spy = () => {
        window.__copied = [];
        const clipboard = navigator.clipboard;
        if (clipboard && clipboard.writeText) {
          const real = clipboard.writeText.bind(clipboard);
          clipboard.writeText = (value) => {
            window.__copied.push(value);
            return real(value);
          };
        }
      };
      const { context, page, log } = await open(browser, {
        at: QUIET,
        stored: stateWith(SAMPLE_WINS),
        init: spy,
        context: isChromium ? { permissions: ["clipboard-read", "clipboard-write"] } : {},
      });
      try {
        await page.locator("[data-copy-list]").click();
        await page.waitForFunction(() => /copied|not available/i.test(document.getElementById("backup-note").textContent));
        assert.match(await text(page, "#backup-note"), /copied/i, "the page says the list is copied");
        assert.equal(await page.locator("#backup-note").getAttribute("role"), "status");
        assert.equal(await page.evaluate(() => document.querySelector(".backup-actions").nextElementSibling.id), "backup-note", "right under the buttons she tapped");
        assert.equal(await page.evaluate(() => {
          const box = document.getElementById("backup-note").getBoundingClientRect();
          return box.top >= 0 && box.bottom <= window.innerHeight;
        }), true, "and in view");
        assert.equal(await text(page, ".backup-tip"), "Save a copy after each win, so a new phone can bring your list back. Copy my list is only for reading.");
        assert.deepEqual(await page.$$eval(".backup-actions button", (buttons) => buttons.map((button) => button.textContent.trim())), ["Copy my list", "Save a copy", "Bring back a copy"]);
        const copied = isChromium ? await page.evaluate(() => navigator.clipboard.readText()) : await page.evaluate(() => window.__copied.at(-1));
        assert.ok(copied, "something reached the clipboard");
        const lines = copied.split("\n");
        assert.match(lines[0], /^Contest Desk wins, copied Dec 24, 2026$/);
        assert.equal(lines.length, 4, copied);
        assert.equal(lines[1], "Dec 10, 2026: Concert tickets for two, lower bowl, with parking and a backstage tour (Now 100.5), $250");
        assert.equal(lines[2], "Nov 20, 2026: Movie passes (Mix 96), no value yet");
        assert.equal(lines[3], "Sometime in 2019: Theme park day passes (New Country 105.1), $400");

        // Copy number on the dial card copies the number as she would read it.
        await page.locator("#dial-body [data-copy]").first().click();
        await page.waitForFunction(() => /copied/i.test(document.querySelector("#dial-body [data-copy]").textContent));
        const number = isChromium ? await page.evaluate(() => navigator.clipboard.readText()) : await page.evaluate(() => window.__copied.at(-1));
        assert.equal(number, "(916) 866-1005");
        assert.deepEqual(log.page, []);
      } finally {
        await context.close();
      }
    });

    test("7d. Export saves a file that Import reads into a fresh phone, without duplicates", async (t) => {
      // On this engine as it comes, which path would Export take?
      const probe = await open(browser, { at: QUIET });
      const native = await probe.page.evaluate(() => {
        try {
          return Boolean(navigator.canShare && navigator.canShare({ files: [new File(["{}"], "x.json", { type: "application/json" })] }));
        } catch (error) {
          return `canShare threw ${error.name}`;
        }
      });
      await probe.context.close();
      t.diagnostic(`${engine.name}: navigator.canShare({files}) is ${native}; both paths are driven below`);

      // Path one: no share sheet, so a download.
      const noShare = () => Object.defineProperty(navigator, "canShare", { configurable: true, value: undefined });
      const first = await open(browser, { at: QUIET, stored: stateWith(SAMPLE_WINS), init: noShare, context: { acceptDownloads: true } });
      const folder = mkdtempSync(join(tmpdir(), "contest-desk-e2e-"));
      t.after(() => rmSync(folder, { recursive: true, force: true }));
      let file;
      let exported;
      try {
        const [download] = await Promise.all([first.page.waitForEvent("download"), first.page.locator("[data-export]").click()]);
        assert.equal(download.suggestedFilename(), "contest-desk-wins-2026-12-24.json");
        file = join(folder, download.suggestedFilename());
        await download.saveAs(file);
        exported = JSON.parse(readFileSync(file, "utf8"));
        assert.equal(exported.app, "contest-desk");
        assert.equal(exported.v, 1);
        assert.deepEqual(exported.wins, SAMPLE_WINS, "the file holds exactly her wins");
        assert.deepEqual(Object.keys(exported).sort(), ["app", "exported", "starters", "v", "wins"], "and nothing else from storage: not the board, not her checkboxes");
        assert.deepEqual(exported.starters, [], "no starter link was ever opened on this phone");
        assert.match(await text(first.page, "#backup-note"), /contest-desk-wins-2026-12-24\.json/);
        assert.deepEqual(offOrigin(first.log), []);
        assert.deepEqual(first.log.page, []);
      } finally {
        await first.context.close();
      }

      // A fresh phone: import the file, twice.
      const fresh = await open(browser, { at: QUIET });
      try {
        const { page } = fresh;
        assert.equal(await winRows(page).count(), 0);
        await page.locator("#import-file").setInputFiles(file);
        await page.waitForFunction(() => document.querySelectorAll('#wins-body [id^="win-"]').length === 3);
        assert.match(await text(page, "#backup-note"), /Brought in 3 wins/);
        const rows = await winTexts(page);
        assert.match(rows[0], /Concert tickets for two/);
        assert.match(rows[0], /\$250/);
        assert.match(rows[1], /Movie passes/);
        assert.match(rows[2], /Theme park day passes/);
        assert.deepEqual((await stored(page)).wins, SAMPLE_WINS, "the imported list is the exported list");
        assert.equal(await headline(page), "On hold until March 10, 2027.", "the imported wins drive Today at once");

        await page.locator("#import-file").setInputFiles(file);
        await page.waitForFunction(() => /already here/i.test(document.getElementById("backup-note").textContent));
        assert.equal(await text(page, "#backup-note"), "Nothing new to bring in. 3 wins were already here or could not be read.");
        assert.equal(await winRows(page).count(), 3, "importing the same file again adds nothing");
        assert.equal((await stored(page)).wins.length, 3);

        // The same wins with different ids (a list retyped on another phone) are still recognised.
        const retyped = { ...exported, wins: exported.wins.map((w, i) => ({ ...w, id: `other-${i}` })) };
        await page.locator("#import-file").setInputFiles({ name: "retyped.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(retyped)) });
        await page.waitForFunction(() => /already here/i.test(document.getElementById("backup-note").textContent));
        assert.equal(await winRows(page).count(), 3);

        // A file that is not a backup is refused in words, and changes nothing.
        await page.locator("#import-file").setInputFiles({ name: "holiday.json", mimeType: "application/json", buffer: Buffer.from("not a backup") });
        await page.waitForFunction(() => /not a Contest Desk copy\. Pick the file you saved with Save a copy\./i.test(document.getElementById("backup-note").textContent));
        assert.equal(await winRows(page).count(), 3);
        assert.equal(await page.locator("#import-file").getAttribute("type"), "file");
        assert.deepEqual(fresh.log.page, []);
        assert.deepEqual(fresh.log.dialogs, []);
        assert.deepEqual(offOrigin(fresh.log), []);
      } finally {
        await fresh.context.close();
      }

      // Path two: the iPhone share sheet. The file handed to it is the same backup.
      const shareSheet = () => {
        window.__shared = [];
        Object.defineProperty(navigator, "canShare", { configurable: true, value: (data) => Boolean(data && data.files && data.files.length) });
        Object.defineProperty(navigator, "share", {
          configurable: true,
          value: async (data) => {
            if (window.__cancelShare) throw new DOMException("Share canceled", "AbortError");
            const shared = data.files[0];
            window.__shared.push({ name: shared.name, type: shared.type, text: await shared.text(), keys: Object.keys(data).sort() });
          },
        });
      };
      const shared = await open(browser, { at: QUIET, stored: stateWith(SAMPLE_WINS), init: shareSheet, context: { acceptDownloads: true } });
      try {
        const { page } = shared;
        let downloads = 0;
        page.on("download", () => {
          downloads += 1;
        });
        await page.locator("[data-export]").click();
        await page.waitForFunction(() => window.__shared.length === 1);
        const got = await page.evaluate(() => window.__shared[0]);
        assert.equal(got.name, "contest-desk-wins-2026-12-24.json");
        assert.equal(got.type, "application/json");
        assert.deepEqual(JSON.parse(got.text).wins, SAMPLE_WINS);
        assert.ok(!got.keys.includes("url") && !got.keys.includes("text"), "only the file is shared");
        // Closing the share sheet without saving is not an error and does not fall back to a download.
        await page.evaluate(() => {
          window.__cancelShare = true;
        });
        await page.locator("[data-export]").click();
        await page.waitForTimeout(400);
        assert.equal(downloads, 0, "cancelling the share sheet does not start a download");
        assert.deepEqual(shared.log.page, []);
      } finally {
        await shared.context.close();
      }
    });

    test("7e. a backup restores every win, including two that look alike", async () => {
      // She won the same thing twice in one year and logged both. Only the ids differ.
      const wins = [
        { id: "w-1", prize: "Theme park tickets", station: "now", date: null, year: 2019, value: null, confirm: false },
        { id: "w-2", prize: "Theme park tickets", station: "now", date: null, year: 2019, value: null, confirm: false },
        win("w-3", "Concert tickets", "now", "2026-11-02", 80),
        win("w-4", "Concert tickets", "now", "2026-11-02", 80),
      ];
      const source = await open(browser, { at: QUIET, stored: stateWith(wins) });
      let backup;
      try {
        assert.equal(await winRows(source.page).count(), 4);
        // The same text Export writes, taken from the page's own module.
        backup = await source.page.evaluate(async (key) => {
          const { exportWins } = await import("./js/store.js");
          return exportWins(JSON.parse(localStorage.getItem(key)), "2026-12-24");
        }, KEY);
      } finally {
        await source.context.close();
      }
      const fresh = await open(browser, { at: QUIET });
      try {
        await fresh.page.locator("#import-file").setInputFiles({ name: "contest-desk-wins-2026-12-24.json", mimeType: "application/json", buffer: Buffer.from(backup) });
        await fresh.page.waitForFunction(() => /Brought in/i.test(document.getElementById("backup-note").textContent));
        const note = await text(fresh.page, "#backup-note");
        assert.equal(await winRows(fresh.page).count(), 4, `a new phone should get all 4 wins from the backup; the page says "${note}"`);
        // Importing the same backup again still adds nothing.
        await fresh.page.locator("#import-file").setInputFiles({ name: "again.json", mimeType: "application/json", buffer: Buffer.from(backup) });
        await fresh.page.waitForFunction(() => /already here/i.test(document.getElementById("backup-note").textContent));
        assert.equal(await winRows(fresh.page).count(), 4);
      } finally {
        await fresh.context.close();
      }
    });

    // 8 ----------------------------------------------------------------------
    test("8. a starter link adds its win once, flagged to confirm, and never again", async () => {
      const starter = Buffer.from(JSON.stringify({ w: [["Concert tickets at the arena", "now", "2026-12-18"]] })).toString("base64url");
      const hash = `#starter=${starter}`;
      const { context, page, log } = await open(browser, { at: QUIET, hash });
      try {
        let rows = await winTexts(page);
        assert.equal(rows.length, 1, "the starter win is listed once");
        assert.match(rows[0], /Concert tickets at the arena/);
        assert.match(rows[0], /Now 100\.5/);
        assert.match(rows[0], /Dec 18, 2026/);
        assert.match(rows[0], /confirm/i, "flagged to confirm");
        let now = await stored(page);
        assert.equal(now.wins.length, 1);
        assert.equal(now.wins[0].confirm, true);
        assert.equal(now.wins[0].value, null, "no value is invented for it");
        assert.equal(await headline(page), "On hold until at least January 17, 2027.", "six days on, the shortest wait is still running");

        // In-page links never change the address she might add to her Home Screen.
        const address = page.url();
        const jumps = await page.locator("[data-jump]").count();
        assert.ok(jumps >= 3, `expected several in-page links, found ${jumps}`);
        const after = await page.evaluate(() => {
          const seen = [];
          for (const link of document.querySelectorAll("[data-jump]")) {
            link.click();
            seen.push(location.hash);
          }
          return seen;
        });
        assert.deepEqual([...new Set(after)], [hash], "location.hash is unchanged by every [data-jump] link");
        // And with a real tap, which also lands on the contest.
        await page.locator("#today-body [data-jump]").first().click();
        assert.equal(page.url(), address);
        const target = await page.locator("#today-body [data-jump]").first().getAttribute("data-jump");
        assert.equal(await page.evaluate(() => document.activeElement?.id), target, "focus moves to what the link points at");
        await page.keyboard.press("Tab");
        await page.locator("a[data-jump]").first().focus();
        await page.keyboard.press("Enter");
        assert.equal(page.url(), address, "the skip link leaves the address alone too");
        assert.equal(await page.evaluate(() => document.activeElement.id), "today", "and moves focus to Today, like every other jump link");

        // Reload: not duplicated.
        await page.reload();
        await boardDrawn(page);
        assert.equal(await winRows(page).count(), 1, "a reload does not add it again");
        assert.equal((await stored(page)).wins.length, 1);

        // Saving an edit is her confirming it.
        await page.locator('#wins-body [id^="win-"] [data-edit]').click();
        await fillForm(page, { value: "150" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        rows = await winTexts(page);
        assert.doesNotMatch(rows[0], /confirm/i, "the flag comes off once she has saved it");
        await page.reload();
        await boardDrawn(page);
        rows = await winTexts(page);
        assert.equal(rows.length, 1);
        assert.match(rows[0], /\$150/, "her edit survives a reload of the starter link");

        // Remove it: it stays gone.
        await page.locator('#wins-body [id^="win-"] [data-remove]').click();
        await page.locator('#wins-body [id^="win-"] [data-remove]').click();
        assert.equal(await winRows(page).count(), 0);
        await page.reload();
        await boardDrawn(page);
        assert.equal(await winRows(page).count(), 0, "a removed starter does not come back");
        now = await stored(page);
        assert.equal(now.wins.length, 0);
        assert.equal(page.url(), address);
        assert.deepEqual(log.page, []);
        assert.deepEqual(log.dialogs, []);
        // The fragment never went to the server.
        assert.ok(log.requests.every((r) => !r.url.includes("starter")), "the starter never appears in a request");
      } finally {
        await context.close();
      }

      // Two wins in one link, with letters outside ASCII and a value, read as UTF-8.
      const two = Buffer.from(JSON.stringify({ w: [["Dinner for two?? at a café — chef’s table", "mix", "2026-10-03", 120], ["Movie passes", "knci", "2026-09-01"]] })).toString("base64url");
      assert.match(two, /[-_]/, "this link exercises the URL-safe alphabet");
      const pair = await open(browser, { at: QUIET, hash: `#today&starter=${two}` });
      try {
        const rows = await winTexts(pair.page);
        assert.equal(rows.length, 2);
        assert.match(rows[0], /Dinner for two\?\? at a café — chef’s table/);
        assert.match(rows[0], /Mix 96/);
        assert.match(rows[0], /\$120/);
        assert.match(rows[1], /Movie passes/);
        assert.match(rows[1], /New Country 105\.1/);
        assert.deepEqual(pair.log.page, []);
      } finally {
        await pair.context.close();
      }

      // A damaged starter link is ignored quietly.
      const broken = await open(browser, { at: QUIET, hash: "#starter=%%%not-base64" });
      try {
        assert.equal(await winRows(broken.page).count(), 0);
        assert.deepEqual(broken.log.page, []);
      } finally {
        await broken.context.close();
      }
    });

    // 9 ----------------------------------------------------------------------
    test("9. live state: the cash contest takes over Today, with all three numbers", async () => {
      const { context, page, log } = await open(browser, { at: LIVE });
      try {
        assert.equal(await page.locator("#today.is-live").count(), 1, "#today has class is-live at 8:00 AM on Jan 12, 2027");
        assert.equal(await page.locator("h1").count(), 1, "still exactly one h1");
        assert.match(await headline(page), /Names are being read/);
        // A clock time and a phone number are each one run that cannot be split across two lines.
        const until = await page.$$eval("#today-body .live-until .nb", (runs) => runs.map((run) => run.textContent));
        assert.equal(until.length, 1, "the time the screen stays up until is kept together");
        assert.match(until[0], /^\d{1,2}(:\d\d)? [AP]M\.$/);
        const inSteps = await page.$$eval("#board-body .steps li .nb", (runs) => runs.map((run) => run.textContent));
        assert.ok(inSteps.includes("(916) 866-1005"), `a number inside a step is kept together; found ${JSON.stringify(inSteps)}`);
        assert.equal(await page.locator("#board-body .steps li .nb *").count(), 0, "and holds text only");
        const links = await page.$$eval('#today-body a[href^="tel:"]', (found) => found.map((a) => {
          // The largest box around this link that holds no other call link is its label and number.
          let node = a;
          while (node.parentElement && node.parentElement.id !== "today-body" && node.parentElement.querySelectorAll('a[href^="tel:"]').length === 1) node = node.parentElement;
          return { href: a.getAttribute("href"), around: node.textContent.replace(/\s+/g, " ").trim(), name: (a.getAttribute("aria-label") || a.textContent).trim() };
        }));
        assert.equal(links.length, 3, "three call links");
        assert.deepEqual(links.map((l) => l.href), ["tel:+19168661005", "tel:+18008501051", "tel:+19169999696"]);
        for (const link of links) {
          const station = STATIONS[link.href.slice(4)];
          assert.equal(link.name, `Call ${station.name}`, `${link.href} is named for its station`);
          assert.ok(link.around.startsWith(`Call ${station.name}`), `${link.href} says its station on the button itself: "${link.around}"`);
          assert.ok(link.around.includes(station.show), `${link.href} shows its number as text beside the link: "${link.around}"`);
        }
        assert.doesNotMatch(await text(page, "#today-body .live"), /read your name/, "the small label is gone: the button says it");
        // One block a station: the Call button, then the number and its Copy button on one line.
        const blocks = await page.$$eval("#today-body .live-phones.live-calls > .live-call", (found) => found.map((block) => ({
          button: block.querySelector("a.btn.live-call-btn").textContent.trim(),
          number: block.querySelector(".live-call-line .live-call-number").textContent.trim(),
          copy: block.querySelector(".live-call-line button[data-copy]").getAttribute("aria-label"),
          copies: block.querySelector(".live-call-line button[data-copy]").getAttribute("data-copy"),
          words: block.querySelector(".live-call-line button[data-copy]").textContent.trim(),
        })));
        assert.deepEqual(blocks, Object.values(STATIONS).map((station) => ({ button: `Call ${station.name}`, number: station.show, copy: `Copy number for ${station.name}`, copies: station.show, words: "Copy number" })));
        assert.equal(await page.locator("#today-body .live-hold").count(), 0, "with nothing holding her there is no hold line");
        const until8 = await text(page, "#today-body .live-until");
        assert.equal(until8, "Your time to call starts when your name is read. This screen stays up until about 8:15 AM. Call gets the number ready on your phone. You make the call yourself.");
        assert.equal(await page.locator('#today-body a[href^="sms:"]').count(), 0, "a call window offers no text link in Today");
        // On a hold, the first thing under the headline says to call anyway. The later date is the one given.
        const standaloneOff = () => Object.defineProperty(navigator, "standalone", { configurable: true, value: false });
        const heldWins = [win("h-1", "Concert tickets", "now", "2026-12-20", 350), win("h-2", "Theme park passes", "mix", "2026-12-28", 300)];
        const held = await open(browser, { at: LIVE, stored: stateWith(heldWins), init: standaloneOff });
        try {
          assert.equal(await text(held.page, "#today-body .live-hold"), "You are on hold until March 28. If you hear your name, call anyway. The station has the last word.", "Dec 28 plus 90 days; the cash rule would lift sooner");
          assert.ok(await held.page.evaluate(() => {
            const line = document.querySelector("#today-body .live-hold");
            const head = document.getElementById("today-head");
            const buttons = document.querySelector("#today-body .live-phones");
            return Boolean(head.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(line.compareDocumentPosition(buttons) & Node.DOCUMENT_POSITION_FOLLOWING);
          }), "under the headline and before the buttons");
          assert.match(await text(held.page, "#today-body .status-aside"), /Theme park passes started a 90-day wait at all three stations\. The station has the last word and may shorten a wait\./, "the fuller note stays below");
          // In a Safari tab the Home Screen notice moves below the band while it is live.
          assert.doesNotMatch(await text(held.page, "#notices"), /Home Screen/);
          assert.match(await text(held.page, "#notices-after"), /First, put this page on your Home Screen\./);
          assert.ok(await held.page.evaluate(() => {
            const after = document.getElementById("notices-after");
            return document.getElementById("today").nextElementSibling === after && after.getAttribute("aria-live") === "polite";
          }), "straight after Today");
          assert.match(await text(held.page, "#notices"), /may be out of date/i, "what she must know stays on top");
          assert.deepEqual(held.log.page, []);
        } finally {
          await held.context.close();
        }
        assert.match(await text(page, "#today-body"), /until about 8:15 AM/);
        assert.doesNotMatch(await text(page, "#today-body"), /\bwindow\b|dialer/i);

        // The countdown is to the next reading, 10 AM.
        const today = await text(page, "#today-body");
        assert.match(today, /Tuesday, January 12, about 10 AM/);
        const count = squash(await page.locator("#countdown").textContent());
        const parts = /^(\d+)\s*hr\s*(\d+)\s*min\s*(\d+)\s*sec$/.exec(count);
        assert.ok(parts, `countdown reads as hours, minutes, seconds: "${count}"`);
        assert.equal(Number(parts[1]), 1);
        assert.equal(Number(parts[2]), 59);
        // And it moves.
        await page.waitForFunction((was) => document.getElementById("countdown").textContent.replace(/\s+/g, " ").trim() !== was, count, { timeout: 3000 });
        assert.match(await text(page, "#today-body"), /last checked/i, "freshness is shown in the live state too");
        assert.match(await text(page, "#notices"), /may be out of date/i, "and a board last checked 18 days before is called out");
        assert.deepEqual(log.page, []);
        assert.deepEqual(log.console, []);
      } finally {
        await context.close();
      }
    });

    test("9b. live window edges, and an unconfirmed window is never live", async () => {
      const moments = [
        ["2027-01-12T07:54:00-08:00", false, "6 minutes before"],
        ["2027-01-12T07:55:30-08:00", true, "5 minutes before"],
        ["2027-01-12T08:14:30-08:00", true, "14 minutes after"],
        ["2027-01-12T08:16:00-08:00", false, "16 minutes after"],
        ["2027-01-13T08:00:00-08:00", false, "a Wednesday"],
        ["2027-01-07T08:00:00-08:00", false, "the Thursday before the contest starts"],
        ["2027-03-30T16:00:00-07:00", true, "the last reading, after the clocks change"],
        ["2027-03-16T08:00:00-07:00", true, "8 AM on the first Tuesday of daylight time"],
        ["2027-04-01T08:00:00-07:00", false, "after the contest ends"],
        ["2026-12-28T20:30:00-08:00", false, "weeknight 8:30 PM, the unconfirmed text window"],
        ["2027-01-12T20:30:00-08:00", false, "the unconfirmed window on a cash contest day"],
      ];
      for (const [at, live, why] of moments) {
        const { context, page } = await open(browser, { at });
        try {
          assert.equal(await page.locator("#today.is-live").count(), live ? 1 : 0, `${why} (${at}) should ${live ? "" : "not "}be live`);
          assert.equal(await page.locator("h1").count(), 1);
          if (!live) {
            assert.doesNotMatch(await text(page, "#today-body"), /on the air now/i, why);
            assert.equal(await page.locator('#today-body a[href^="sms:"], #today-body a[href^="tel:"]').count(), 0, `${why}: no call or text link in Today`);
          }
          if (/unconfirmed/.test(why)) {
            assert.match(await text(page, "#coming-body"), /Unconfirmed/, "the unconfirmed window is labelled in Coming up");
            assert.match(await text(page, "#c-hb5"), /Unconfirmed/);
            assert.doesNotMatch(await text(page, "#today-body"), /Hella Big 5/, "and never counted down to");
          }
        } finally {
          await context.close();
        }
      }
      // After the entry deadline, while names are still read, the card says both. After the last reading it is closed.
      for (const [at, words] of [
        ["2027-03-12T12:00:00-08:00", /^Open\. Entries close Friday, March 12\.$/],
        ["2027-03-15T12:00:00-07:00", /^Entries closed March 12\. Names are read through March 30\.$/],
        ["2027-03-31T12:00:00-07:00", /^Closed Friday, March 12\.$/],
      ]) {
        const { context, page } = await open(browser, { at });
        try {
          assert.match(await text(page, "#c-cash [data-status]"), words, at);
          if (/^2027-03-15/.test(at)) {
            assert.equal(await page.locator("#c-cash [data-status]").getAttribute("data-status"), "closed");
            // Names a screen reader would otherwise hear several times over say which contest they belong to.
            const title = squash(await page.locator("#c-cash .entry-title").textContent());
            assert.equal(await page.locator("#c-cash .entry-links a").first().getAttribute("aria-label"), `Station page for ${title}`);
            assert.equal(squash(await page.locator("#c-cash .entry-links a").first().textContent()), "Station page", "the words she sees are unchanged");
            assert.equal(await page.locator("#c-cash summary").getAttribute("aria-label"), `How to enter: ${title}`);
            const rules = page.locator("#c-cash .entry-links a", { hasText: "Official rules" });
            if (await rules.count()) assert.equal(await rules.first().getAttribute("aria-label"), `Official rules for ${title}`);
            // An agenda date is read out in its natural order, and the large numeral is for the eye only.
            const date = page.locator("#coming-body .agenda-date").first();
            assert.equal(squash(await date.locator(".sr").textContent()), "Tuesday, March 16");
            assert.deepEqual(await date.locator("[aria-hidden=true]").allTextContents(), ["16", "Tue Mar"]);
          }
        } finally {
          await context.close();
        }
      }
    });

    test("9c. the page goes live by itself while she is looking at it", async () => {
      const { context, page, log } = await open(browser, { at: "2027-01-12T07:54:55-08:00" });
      try {
        assert.equal(await page.locator("#today.is-live").count(), 0, "not live five seconds early");
        await page.evaluate(() => {
          window.__said = [];
          new MutationObserver(() => {
            const words = document.getElementById("say").textContent;
            if (words) window.__said.push(words);
          }).observe(document.getElementById("say"), { childList: true, characterData: true, subtree: true });
        });
        await page.waitForSelector("#today.is-live", { timeout: 9000 });
        assert.equal(await page.locator('#today-body a[href^="tel:"]').count(), 3);
        assert.equal(await page.locator("h1").count(), 1);
        // Going on the air is said once to a screen reader, and not again on each tick.
        await page.waitForFunction(() => window.__said.length > 0);
        await page.waitForTimeout(2500);
        assert.deepEqual(await page.evaluate(() => window.__said), ["On the air now. Names are being read about now."]);
        assert.deepEqual(log.page, []);
      } finally {
        await context.close();
      }
    });

    test("9d. two windows live at the same moment still give one h1 and no repeated id (cannot happen with tonight's board)", async () => {
      const board = structuredClone(FIXTURE);
      board.windows.push({ ...board.windows.find((w) => w.id === "cash-calls"), id: "second-window", label: "A second window", phones: ["now"], action: "text", live: "A second thing is on the air. Text when you hear the cue." });
      const { context, page, log } = await open(browser, { at: LIVE, board });
      try {
        assert.equal(await page.locator("#today.is-live").count(), 1);
        assert.match(await text(page, "#today-body"), /A second thing is on the air/, "both windows are shown");
        const repeated = await page.evaluate(() => {
          const seen = {};
          for (const el of document.querySelectorAll("[id]")) seen[el.id] = (seen[el.id] || 0) + 1;
          return Object.entries(seen).filter(([, n]) => n > 1).map(([id, n]) => `${id} x${n}`);
        });
        assert.equal(await page.locator("h1").count(), 1, "exactly one h1 when two windows are live");
        assert.deepEqual(repeated, [], "ids used more than once");
        assert.deepEqual(log.page, []);
      } finally {
        await context.close();
      }
    });

    test("16. the greeting follows the Pacific clock, and names nobody", async () => {
      for (const [at, words] of [
        ["2026-12-25T07:30:00-08:00", "Good morning."],
        ["2026-12-25T21:00:00-08:00", "Good evening."],
        ["2026-12-26T07:30:00-08:00", "Good morning."],
        ["2026-12-26T12:00:00-08:00", "Good afternoon."],
        ["2026-12-26T17:00:00-08:00", "Good evening."],
        ["2026-12-26T02:00:00-08:00", "Good evening."],
        ["2026-12-26T04:00:00-08:00", "Good morning."],
      ]) {
        const { context, page } = await open(browser, { at, context: { timezoneId: "Asia/Tokyo" } });
        try {
          assert.ok((await text(page, "#today-body")).startsWith(words), `${at}: Today opens with "${words}"`);
          assert.equal(await headline(page), "Clear to win.");
        } finally {
          await context.close();
        }
      }
    });

    // 10 ---------------------------------------------------------------------
    test("10. freshness: the out-of-date notice appears only after three days", async () => {
      for (const [at, old] of [["2026-12-25T09:00:00-08:00", false], ["2026-12-27T22:00:00-08:00", false], ["2026-12-27T22:10:00-08:00", true], ["2026-12-29T09:00:00-08:00", true]]) {
        const { context, page } = await open(browser, { at });
        try {
          const notices = await text(page, "#notices");
          if (old) {
            assert.match(notices, /These contests may be out of date/, at);
            assert.match(notices, /Thursday, December 24 at 10:05 PM/, "and says when it was last checked");
            assert.doesNotMatch(notices, /!/);
          } else {
            assert.doesNotMatch(notices, /out of date/i, at);
          }
          assert.match(notices, /Preview/, "a previewed moment is marked as a preview");
        } finally {
          await context.close();
        }
      }
      // A preview value that is not a usable moment is ignored: the whole desk, as of now.
      for (const at of ["275760-09-13", "1900-01-01T08:00:00-08:00", "9999-12-31", "tomorrow"]) {
        const { context, page, log } = await open(browser, { at });
        try {
          assert.doesNotMatch(await text(page, "#notices"), /Preview/, at);
          for (const id of ["today-body", "coming-body", "dial-body", "board-body", "wins-body"]) {
            assert.ok((await text(page, `#${id}`)).length > 20, `${at}: #${id} has content`);
          }
          assert.match(await text(page, "#board-body"), /last checked/i, at);
          assert.equal(await page.locator("[data-add]").count(), 1, `${at}: the wins list is there`);
          assert.equal(await text(page, "#dateline"), new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "long", day: "numeric" }).format(new Date()), `${at}: the date is today's`);
          assert.deepEqual(log.page, [], at);
        } finally {
          await context.close();
        }
      }
    });

    // 11 ---------------------------------------------------------------------
    test("11. Pacific time whatever zone the phone is in", async () => {
      // 11:30 PM Pacific on Dec 24 is already Dec 25 in New York and in Tokyo.
      const moments = ["2026-12-24T23:30:20-08:00", "2027-03-14T01:30:20-08:00", "2027-01-12T08:00:20-08:00"];
      for (const at of moments) {
        const seen = {};
        for (const [zone, locale] of [["America/Los_Angeles", "en-US"], ["Asia/Tokyo", "ja-JP"], ["America/New_York", "en-US"], ["Pacific/Kiritimati", "en-GB"]]) {
          const { context, page } = await open(browser, { at, context: { timezoneId: zone, locale } });
          try {
            assert.equal(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), zone, "the browser really is in that zone");
            const snap = {
              dateline: await text(page, "#dateline"),
              countdown: squash(await page.locator("#countdown").textContent()).replace(/\d+\s*sec$/, ""),
              headline: await headline(page),
              today: (await text(page, "#today-body")).replace(/(\d+)\s*sec/, "sec"),
              coming: await text(page, "#coming-body"),
              notices: await text(page, "#notices"),
              live: await page.locator("#today.is-live").count(),
            };
            await page.locator("[data-add]").click();
            snap.formDate = await page.locator('#winform [name="date"]').inputValue();
            snap.formMax = await page.locator('#winform [name="date"]').getAttribute("max");
            seen[zone] = snap;
          } finally {
            await context.close();
          }
        }
        const home = seen["America/Los_Angeles"];
        for (const zone of Object.keys(seen)) assert.deepEqual(seen[zone], home, `${zone} at ${at} shows what Los Angeles shows`);
        if (at.startsWith("2026-12-24")) {
          assert.equal(home.dateline, "Thursday, December 24");
          assert.equal(home.formDate, "2026-12-24");
          assert.equal(home.formMax, "2026-12-24");
          assert.match(home.countdown, /^18\s*days\s*8\s*hr\s*29\s*min$/, `countdown to 8 AM on Jan 12: "${home.countdown}"`);
        }
        if (at.startsWith("2027-03-14")) {
          assert.equal(home.dateline, "Sunday, March 14");
          // 1:30 AM PST on the day the clocks go forward; the next reading is Tuesday at 8 AM PDT.
          assert.match(home.countdown, /^2\s*days\s*5\s*hr\s*29\s*min$/, `countdown across the clock change: "${home.countdown}"`);
        }
        if (at.startsWith("2027-01-12")) assert.equal(home.live, 1);
      }
    });

    test("11b. the night the clocks go back, Sunday, November 7, 2027", async () => {
      // The seed board's name calls stop in March. For this check they run on.
      const board = structuredClone(FIXTURE);
      board.windows.find((w) => w.id === "cash-calls").to = null;
      const wins = [win("w-1", "Concert tickets", "now", "2027-10-20", 80)];
      // Half past midnight PDT; 1:30 AM PDT; the same wall time an hour later, now PST; then 8 AM Tuesday PST.
      const moments = [
        ["2027-11-07T00:30:20-07:00", /^2\s*days\s*8\s*hr\s*29\s*min$/, "a countdown across the change is an hour longer than the calendar says"],
        ["2027-11-07T01:30:20-07:00", /^2\s*days\s*7\s*hr\s*29\s*min$/, "1:30 AM, the first time"],
        ["2027-11-07T01:30:20-08:00", /^2\s*days\s*6\s*hr\s*29\s*min$/, "1:30 AM, the second time"],
        ["2027-11-07T23:59:40-08:00", /^1\s*day\s*8\s*hr\s*0\s*min$/, "the end of a 25-hour day"],
      ];
      for (const [at, countdown, why] of moments) {
        const seen = {};
        for (const [zone, locale] of [["America/Los_Angeles", "en-US"], ["Asia/Tokyo", "ja-JP"], ["Europe/London", "en-GB"]]) {
          const { context, page, log } = await open(browser, { at, board, stored: stateWith(wins), context: { timezoneId: zone, locale } });
          try {
            const snap = {
              dateline: await text(page, "#dateline"),
              countdown: squash(await page.locator("#countdown").textContent()).replace(/\s*\d+\s*sec$/, ""),
              headline: await headline(page),
              next: await text(page, "#today-body .next-when"),
              live: await page.locator("#today.is-live").count(),
            };
            await page.locator("[data-add]").click();
            snap.formDate = await page.locator('#winform [name="date"]').inputValue();
            seen[zone] = snap;
            assert.deepEqual(log.page, []);
          } finally {
            await context.close();
          }
        }
        const home = seen["America/Los_Angeles"];
        for (const zone of Object.keys(seen)) assert.deepEqual(seen[zone], home, `${zone} at ${at} shows what Los Angeles shows`);
        assert.equal(home.dateline, "Sunday, November 7", why);
        assert.equal(home.formDate, "2027-11-07", why);
        assert.match(home.countdown, countdown, `${why}: "${home.countdown}"`);
        assert.equal(home.headline, "On hold until November 19.", "a 30-day wait from October 20 still ends on the 30th day");
        assert.match(home.next, /Tuesday, November 9, about 8 AM/);
        assert.equal(home.live, 0);
      }
      // And the first reading after the change is live at 8 AM Pacific Standard Time, not at 7 or 9.
      for (const [at, live] of [["2027-11-09T08:00:00-08:00", 1], ["2027-11-09T07:00:00-08:00", 0], ["2027-11-09T09:00:00-08:00", 0], ["2027-11-04T08:00:00-07:00", 1]]) {
        const { context, page } = await open(browser, { at, board, context: { timezoneId: "Asia/Tokyo" } });
        try {
          assert.equal(await page.locator("#today.is-live").count(), live, at);
        } finally {
          await context.close();
        }
      }
    });

    // 12 ---------------------------------------------------------------------
    const STATES = {
      normal: { at: QUIET, prepare: async () => {} },
      live: { at: LIVE, prepare: async () => {} },
      "form open": { at: QUIET, prepare: async (page) => {
        await page.locator("[data-add]").click();
        await page.waitForSelector("#winform");
      } },
      "edit form with an error": { at: QUIET, prepare: async (page) => {
        await page.locator("#win-w-a [data-edit]").click();
        await fillForm(page, { value: "abc" });
        await submitForm(page);
        await page.waitForFunction(() => document.getElementById("form-error").textContent.length > 0);
      } },
      // Both holds at once, with the words that follow a tap on "Add ... to my calendar".
      "on hold twice, calendar note showing": { at: QUIET, wins: HOLD_TWICE, prepare: async (page) => {
        assert.equal(await page.locator("#today-body [data-hold]").count(), 2);
        await page.locator('#today-body [data-hold="cash"]').click();
        await page.waitForFunction(() => document.getElementById("hold-note").textContent.length > 0);
      } },
    };

    test("12a. no sideways scroll at 320, 390 and 430 wide, in normal, live and form-open states, at the iPhone's default and largest text size", async () => {
      const problems = [];
      for (const [name, state] of Object.entries(STATES)) {
        const { context, page } = await open(browser, { at: state.at, stored: stateWith(state.wins || SAMPLE_WINS), context: { reducedMotion: "reduce" } });
        try {
          await state.prepare(page);
          await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
          for (const size of [TEXT_DEFAULT, TEXT_LARGEST]) {
            await setTextSize(page, size);
            for (const width of [320, 390, 430]) {
              await page.setViewportSize({ width, height: 844 });
              await page.waitForTimeout(60);
              const result = await page.evaluate(measureOverflow);
              const where = `${name} at ${width} wide, ${size}px text`;
              if (result.scrollWidth > result.innerWidth) {
                problems.push(`${where}: page is ${result.scrollWidth} wide in a ${result.innerWidth} window. Sticking out: ${result.culprits.join("; ") || "(not found)"}`);
              } else if (result.culprits.length) {
                problems.push(`${where}: no scroll bar, but clipped at the edge: ${result.culprits.join("; ")}`);
              }
            }
          }
        } finally {
          await context.close();
        }
      }
      assert.deepEqual(problems, [], `sideways overflow:\n${problems.join("\n")}`);
    });

    test("12b. every tap target is at least 48 px high at the iPhone's default text size", async (t) => {
      const offenders = new Map();
      let measured = 0;
      for (const [name, state] of Object.entries(STATES)) {
        const { context, page } = await open(browser, { at: state.at, stored: stateWith(state.wins || SAMPLE_WINS), context: { reducedMotion: "reduce" } });
        try {
          await state.prepare(page);
          await setTextSize(page, TEXT_DEFAULT);
          // Fields under 16 px make iPhone Safari zoom the page when she taps into them.
          const small = await page.$$eval("input:not([type=checkbox]):not([type=file]), select, textarea", (fields) => fields.filter((f) => f.getClientRects().length).map((f) => `${f.name || f.id}: ${getComputedStyle(f).fontSize}`).filter((line) => parseFloat(line.split(": ")[1]) < 16));
          assert.deepEqual(small, [], `${name}: form fields with text under 16 px`);
          for (const width of [320, 390, 430]) {
            await page.setViewportSize({ width, height: 844 });
            await page.waitForTimeout(60);
            const targets = await page.evaluate(measureTargets);
            measured += targets.length;
            for (const target of targets) {
              if (target.height >= MIN_TAP) continue;
              const key = `${target.tag} "${target.text}" in #${target.where} [${target.hook}]`;
              const entry = offenders.get(key) || { sizes: new Set(), states: new Set() };
              entry.sizes.add(`${target.width}x${target.height} at ${width}`);
              entry.states.add(name);
              offenders.set(key, entry);
            }
          }
        } finally {
          await context.close();
        }
      }
      assert.ok(measured > 60, `measured ${measured} targets; expected the page's buttons, folds and links`);
      const lines = [...offenders].map(([key, entry]) => `${key}: ${[...entry.sizes].join(", ")} (${[...entry.states].join(", ")})`);
      for (const line of lines) t.diagnostic(`tap target under ${MIN_TAP}px: ${line}`);
      assert.equal(lines.length, 0, `${lines.length} tap targets are under ${MIN_TAP} CSS px high (width x height):\n${lines.join("\n")}`);
    });

    test("12c. axe finds no serious or critical problem, light and dark, in every state", { skip: !isChromium && "axe-core runs once, in Chromium" }, async (t) => {
      const found = new Map();
      const lesser = new Map();
      const unsureRules = new Map();
      for (const [name, state] of Object.entries(STATES)) {
        const { context, page } = await open(browser, { at: state.at, stored: stateWith(state.wins || SAMPLE_WINS), context: { reducedMotion: "reduce" } });
        try {
          await state.prepare(page);
          await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
          await setTextSize(page, TEXT_DEFAULT);
          await page.addScriptTag({ path: AXE });
          for (const scheme of ["light", "dark"]) {
            await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
            await page.waitForTimeout(80);
            const result = await page.evaluate(() => window.axe.run(document, { resultTypes: ["violations", "incomplete"] }));
            assert.ok(result.passes.length > 15, `axe really ran (${result.passes.length} rules passed)`);
            assert.ok([...result.passes, ...result.violations, ...result.incomplete].some((rule) => rule.id === "color-contrast"), "axe checked colour contrast");
            for (const unsure of result.incomplete) unsureRules.set(`${unsure.id} in ${name}/${scheme}`, unsure.nodes.map((node) => node.target.join(" ")).slice(0, 6).join(", ") + (unsure.nodes.length > 6 ? ` and ${unsure.nodes.length - 6} more` : ""));
            for (const violation of result.violations) {
              for (const node of violation.nodes) {
                const key = `${violation.id} (${violation.impact}) ${node.target.join(" ")}`;
                const detail = `${violation.help}. ${squashText(node.failureSummary)} ${contrastOf(node)}`;
                const bucket = ["serious", "critical"].includes(violation.impact) ? found : lesser;
                const entry = bucket.get(key) || { detail, where: new Set() };
                entry.where.add(`${name}/${scheme}`);
                bucket.set(key, entry);
              }
            }
          }
        } finally {
          await context.close();
        }
      }
      for (const [key, entry] of lesser) t.diagnostic(`axe, moderate or minor: ${key} in ${[...entry.where].join(", ")}: ${entry.detail}`);
      for (const [key, nodes] of unsureRules) t.diagnostic(`axe could not decide (needs a person's eye): ${key}: ${nodes}`);
      const lines = [...found].map(([key, entry]) => `${key}\n    in ${[...entry.where].join(", ")}\n    ${entry.detail}`);
      assert.equal(lines.length, 0, `axe serious or critical violations:\n${lines.join("\n")}`);
    });

    // 13 ---------------------------------------------------------------------
    test("13. reduced motion: nothing animates", async (t) => {
      for (const [name, at] of [["normal", QUIET], ["live", LIVE]]) {
        const { context, page } = await open(browser, { at, stored: stateWith(SAMPLE_WINS), context: { reducedMotion: "reduce" } });
        try {
          const describeAnimations = () => document.getAnimations().map((a) => `${a.animationName || a.transitionProperty || a.constructor.name} on ${a.effect?.target?.tagName?.toLowerCase()}${a.effect?.target?.id ? "#" + a.effect.target.id : ""}`);
          assert.deepEqual(await page.evaluate(describeAnimations), [], `${name}: running animations with reduced motion`);
          // Still none after the things that move the page.
          await page.locator("#today-body [data-jump]").first().click();
          await page.locator("[data-add]").click();
          await page.locator("[data-cancel]").click();
          await page.locator("summary").last().click();
          assert.deepEqual(await page.evaluate(describeAnimations), [], `${name}: animations after tapping around`);
          assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), "auto", "no smooth scrolling either");
        } finally {
          await context.close();
        }
        // For the record: with motion allowed, how much moves? (Not a failure either way.)
        const moving = await open(browser, { at });
        try {
          t.diagnostic(`${name}, motion allowed: ${await moving.page.evaluate(() => document.getAnimations().length)} animations running`);
        } finally {
          await moving.context.close();
        }
      }
    });

    // 17 ---------------------------------------------------------------------
    test("17a. Get alerts links to this copy's own feed with webcal, and shows the plain address to copy", async () => {
      const spy = () => {
        window.__copied = [];
        const clipboard = navigator.clipboard;
        if (clipboard && clipboard.writeText) {
          const real = clipboard.writeText.bind(clipboard);
          clipboard.writeText = (value) => {
            window.__copied.push(value);
            return real(value);
          };
        }
      };
      // The address she arrived on carries a preview moment and a starter. Neither may reach the feed's address.
      const starter = Buffer.from(JSON.stringify({ w: [["Concert tickets at the arena", "now", "2026-12-18"]] })).toString("base64url");
      const { context, page, log } = await open(browser, { at: QUIET, hash: `#starter=${starter}`, init: spy, context: isChromium ? { permissions: ["clipboard-read", "clipboard-write"] } : {} });
      try {
        const link = page.locator("#setup a#alerts-link");
        assert.equal(await link.count(), 1, "Get alerts is in Setup");
        assert.equal(squash(await link.textContent()), "Get alerts");
        assert.equal(await link.getAttribute("href"), FEED_WEBCAL, "webcal, this host, this path");
        assert.equal(await link.getAttribute("target"), null, "it opens in place, so the phone can hand it to Calendar");
        assert.equal(await link.getAttribute("download"), null);
        assert.deepEqual(await page.$$eval('a[href^="webcal"]', (links) => links.length), 1, "the only webcal link on the page");

        // It sits in a fold with her steps, and the steps name the switch that strips alerts.
        const fold = page.locator("#setup details#alerts");
        assert.equal(await fold.count(), 1);
        assert.equal(await link.isVisible(), false, "folded away until she opens it");
        await fold.locator("summary").click();
        assert.equal(await link.isVisible(), true);
        const words = await text(page, "#setup details#alerts");
        assert.match(words, /Remove Alarms/, "the guide names Remove Alarms");
        assert.match(words, /Remove Alarms should be off, if you see it\./);
        assert.match(words, /Subscribe is Apple's word for adding a calendar\. It costs nothing\./);
        assert.match(words, /When it is on, the iPhone drops every alert\./);
        assert.match(words, /Event Alerts/);
        assert.match(words, /One time only: check that the alerts will reach you\. Open Calendar, tap Calendars at the bottom, then the small i in a circle beside Contest Desk\./);
        assert.match(words, /Do this on your iPhone\./);
        assert.match(words, /paste it, and tap Subscribe\./, "the by-hand way ends with the tap that finishes it");
        assert.match(words, /Tap Unsubscribe, then Unsubscribe again\./);
        assert.ok(await page.evaluate(() => {
          const link = document.getElementById("alerts-link");
          const steps = document.querySelector("#alerts ol");
          return Boolean(link.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING);
        }), "the button comes before the steps");
        assert.match(words, /Subscribe/);
        assert.match(words, /Add Subscription Calendar/, "and the by-hand way in, for when webcal is blocked");
        assert.match(words, /Nothing about you or your wins/i);
        assert.doesNotMatch(words, /!/, "no exclamation marks");
        assert.ok((await fold.locator("ol > li").count()) >= 3, "her steps are a numbered list");

        // The plain address is there as text, whole, and can be copied.
        assert.equal(await text(page, "#alerts-address"), FEED_PLAIN);
        assert.equal(await page.locator("#alerts-address").isVisible(), true);
        assert.equal(await page.locator("#alerts-address a").count(), 0, "it is text to read and copy, not a second link");
        const copy = page.locator("#alerts-copy");
        assert.equal(await copy.getAttribute("data-copy"), FEED_PLAIN);
        await copy.click();
        await page.waitForFunction(() => /copied/i.test(document.getElementById("alerts-copy").textContent));
        const copied = isChromium ? await page.evaluate(() => navigator.clipboard.readText()) : await page.evaluate(() => window.__copied.at(-1));
        assert.equal(copied, FEED_PLAIN);
        for (const address of [await link.getAttribute("href"), copied]) assert.doesNotMatch(address, /starter|at=|[?#]/, "nothing from her own link is in the feed's address");

        // The feed really is at that address, served as a calendar.
        const feed = await page.evaluate(async (url) => {
          const response = await window.fetch(url, { cache: "no-store" });
          const body = await response.text();
          return { status: response.status, type: response.headers.get("content-type"), start: body.slice(0, 15), end: body.slice(-15), events: body.split("BEGIN:VEVENT").length - 1 };
        }, FEED_PLAIN);
        assert.equal(feed.status, 200);
        assert.match(feed.type, /^text\/calendar/);
        assert.equal(feed.start, "BEGIN:VCALENDAR");
        assert.equal(feed.end, "END:VCALENDAR\r\n");
        assert.ok(feed.events >= 1, "it has events in it");
        assert.deepEqual(log.page, []);
        assert.deepEqual(log.console, []);
      } finally {
        await context.close();
      }

      // The same desk on another host and path points at that host's feed, not this one's.
      const elsewhere = await browser.newContext({ ...IPHONE, serviceWorkers: "block" });
      try {
        await elsewhere.route("**/board.json*", (route) => route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify(FIXTURE) }));
        const page = await elsewhere.newPage();
        await page.goto(`http://localhost:${PORT}/contest-desk/index.html?at=${encodeURIComponent(QUIET)}`);
        await boardDrawn(page);
        assert.equal(await page.locator("#alerts-link").getAttribute("href"), `webcal://localhost:${PORT}/contest-desk/calendar.ics`);
        assert.equal(await text(page, "#alerts-address"), `http://localhost:${PORT}/contest-desk/calendar.ics`);
        const made = await page.evaluate(async () => {
          const { feedAddresses } = await import("./js/ics.js");
          return [feedAddresses("https://example.org/desk/?at=x#starter=y"), feedAddresses("https://provokedcomet224.github.io/contest-desk/")];
        });
        assert.deepEqual(made, [
          { webcal: "webcal://example.org/desk/calendar.ics", plain: "https://example.org/desk/calendar.ics" },
          { webcal: "webcal://provokedcomet224.github.io/contest-desk/calendar.ics", plain: "https://provokedcomet224.github.io/contest-desk/calendar.ics" },
        ]);
      } finally {
        await elsewhere.close();
      }
    });

    test("17b. the service worker never saves the feed and never answers for it", async () => {
      const { context, page, log } = await open(browser, { at: QUIET, real: true });
      try {
        assert.equal(await serviceWorkerState(page), "controlled");
        await page.waitForLoadState("networkidle");
        const online = await page.evaluate(async (url) => {
          const response = await window.fetch(url);
          return { status: response.status, start: (await response.text()).slice(0, 15) };
        }, FEED_PLAIN);
        assert.deepEqual(online, { status: 200, start: "BEGIN:VCALENDAR" }, "with a signal the feed comes from the network");
        await page.waitForTimeout(300);
        const saved = await page.evaluate(async (base) => {
          const out = { feed: [], ics: false, names: await caches.keys() };
          for (const name of out.names) {
            const cache = await caches.open(name);
            for (const request of await cache.keys()) if (/calendar\.ics/.test(request.url)) out.feed.push(request.url);
            if (await cache.match(`${base}js/ics.js`)) out.ics = true;
          }
          return out;
        }, BASE);
        assert.deepEqual(saved.feed, [], "no saved copy of the feed in any cache");
        assert.equal(saved.ics, true, "the calendar code is saved with the rest of the shell");
        assert.deepEqual(saved.names, [SW_VERSION], "one saved set, named for the worker's version");

        // Without a signal the feed is simply not there: no stale copy is served to anything that asks.
        await context.setOffline(true);
        const offline = await page.evaluate(async (url) => {
          try {
            const response = await window.fetch(url);
            return `answered ${response.status}`;
          } catch (error) {
            return "failed";
          }
        }, FEED_PLAIN);
        assert.equal(offline, "failed", "offline, a request for the feed fails; it is never answered from a saved copy");
        // The desk itself still opens offline, with its calendar code.
        await page.reload();
        await boardDrawn(page);
        assert.equal(await page.locator("#alerts-link").getAttribute("href"), FEED_WEBCAL, "Get alerts is still wired up offline");
        assert.deepEqual(log.page, []);
      } finally {
        await context.close();
      }
    });

    test("17c. her clear date is offered as a calendar file only when Today says on hold", async () => {
      const offers = (page) => page.$$eval("#today-body [data-hold]", (els) => els.map((el) => ({ kind: el.dataset.hold, until: el.dataset.until, text: el.textContent.replace(/\s+/g, " ").trim(), tag: el.tagName })));
      const sixSmall = [1, 2, 3, 4, 5, 6].map((n) => win(`s-${n}`, "Movie passes", "now", `2026-11-0${n}`, 100));
      const cases = [
        ["no wins", [], QUIET, "Clear to win.", []],
        ["a win with no value, inside the shortest wait", [win("w", "Concert tickets", "now", "2026-12-10", null)], QUIET, "On hold until at least January 9, 2027.", []],
        ["a win with no value, past the shortest wait", [win("w", "Concert tickets", "now", "2026-11-10", null)], QUIET, "Add a prize value.", []],
        ["another station's prize", [win("w", "Concert tickets", "other", "2026-12-10", 1000)], QUIET, "Clear to win.", []],
        ["a wait that ended today", [win("w", "Concert tickets", "now", "2026-11-24", 100)], QUIET, "Clear to win.", []],
        ["a prize wait", [win("w", "Concert tickets", "now", "2026-12-10", 250)], QUIET, "On hold until March 10, 2027.",
          [{ kind: "prizes", until: "2027-03-10", text: "Add March 10, 2027 to my calendar", tag: "BUTTON" }]],
        ["a prize wait and the cash contest's rule", HOLD_TWICE, QUIET, "On hold until June 10, 2027.",
          [{ kind: "prizes", until: "2027-06-10", text: "Add June 10, 2027 to my calendar", tag: "BUTTON" }, { kind: "cash", until: "2027-02-09", text: "Add February 9, 2027 to my calendar", tag: "BUTTON" }]],
        // Six $100 prizes in early November: every 30-day wait is over, but they still add up to $600 in 60 days.
        ["the cash contest's rule alone", sixSmall, QUIET, "On hold for the cash contest until Friday, January 1, 2027.",
          [{ kind: "cash", until: "2027-01-01", text: "Add January 1, 2027 to my calendar", tag: "BUTTON" }]],
      ];
      for (const [why, wins, at, head, expected] of cases) {
        const { context, page, log } = await open(browser, { at, stored: stateWith(wins) });
        try {
          assert.equal(await headline(page), head, why);
          assert.deepEqual(await offers(page), expected, why);
          assert.equal(await page.locator("[data-hold]").count(), expected.length, `${why}: offered in Today and nowhere else`);
          assert.equal(await page.locator("#hold-note").count(), expected.length ? 1 : 0, `${why}: the note's place exists only with an offer`);
          if (expected.length) assert.equal(await text(page, "#hold-note"), "", "and says nothing until she taps");
          assert.deepEqual(log.page, []);
        } finally {
          await context.close();
        }
      }
      // While a window is live, Today is for the call: the offer waits until it is over.
      const live = await open(browser, { at: LIVE, stored: stateWith(HOLD_TWICE) });
      try {
        assert.equal(await live.page.locator("#today.is-live").count(), 1);
        assert.match(await text(live.page, "#today-body"), /On hold until June 10/);
        assert.equal(await live.page.locator("[data-hold]").count(), 0);
        assert.equal(await live.page.locator("h1").count(), 1);
      } finally {
        await live.context.close();
      }
    });

    test("17d. in a browser tab the calendar file is made on the phone and saved: right day, nothing private, no request", async (t) => {
      const folder = mkdtempSync(join(tmpdir(), "contest-desk-e2e-"));
      t.after(() => rmSync(folder, { recursive: true, force: true }));
      const { context, page, log } = await open(browser, { at: QUIET, stored: stateWith(HOLD_TWICE), context: { acceptDownloads: true } });
      try {
        await page.waitForLoadState("networkidle");
        const save = async (kind) => {
          const before = log.requests.length;
          const navigations = log.navigations.length;
          const [download] = await Promise.all([page.waitForEvent("download"), page.locator(`#today-body [data-hold="${kind}"]`).click()]);
          const file = join(folder, download.suggestedFilename());
          await download.saveAs(file);
          await page.waitForTimeout(200);
          const asked = log.requests.slice(before).map((r) => r.url).filter((url) => !url.startsWith("data:text/calendar;charset=utf-8,"));
          assert.deepEqual(asked, [], `${kind}: making the file sends no request`);
          assert.equal(log.navigations.length, navigations, `${kind}: and the page stays where it is`);
          return { name: download.suggestedFilename(), text: readFileSync(file, "utf8"), url: download.url() };
        };

        const prizes = await save("prizes");
        assert.equal(prizes.name, "contest-desk-clear-2027-06-10.ics");
        assert.match(prizes.url, /^data:text\/calendar;charset=utf-8,BEGIN%3AVCALENDAR/, "the file is written out in the link itself");
        // The stamp is the previewed moment, noon Pacific on Dec 24, give or take the seconds the test took.
        assert.match(prizes.text, /\r\nDTSTAMP:20261224T2000\d\dZ\r\n/);
        const stampOf = (body) => /DTSTAMP:(\d{8}T\d{6}Z)/.exec(body)[1];
        assertHoldFile(prizes.text, { until: "20270610", next: "20270611", uid: "clear-20270610@contest-desk", summary: "Clear to win again", stamp: stampOf(prizes.text), wins: HOLD_TWICE });
        assert.match(await text(page, "#hold-note"), /calendar file for Thursday, June 10, 2027 is ready/);
        assert.match(await text(page, "#hold-note"), /by hand/, "and what to do if nothing opened");
        assert.equal(await page.locator("#hold-note").getAttribute("role"), "status");

        const cash = await save("cash");
        assert.equal(cash.name, "contest-desk-cash-clear-2027-02-09.ics");
        assertHoldFile(cash.text, { until: "20270209", next: "20270210", uid: "cash-clear-20270209@contest-desk", summary: "Cash contest: clear again", stamp: stampOf(cash.text), wins: HOLD_TWICE });
        assert.match(await text(page, "#hold-note"), /Tuesday, February 9, 2027/, "the note follows the last one she tapped");

        // No link to the file is left lying in the page, and nothing was shared or stored.
        assert.equal(await page.locator('a[href^="data:"], a[href^="blob:"], a[download]').count(), 0);
        assert.deepEqual((await stored(page)).wins, HOLD_TWICE, "her list is untouched");
        assert.deepEqual(offOrigin(log), []);
        assert.deepEqual(log.page, []);
        assert.deepEqual(log.dialogs, []);

        // The date in the file is the date Today shows, whatever zone the device is in.
        assert.equal(await headline(page), "On hold until June 10, 2027.");

        // When she edits the win and the day changes, the old note goes and the offer follows the new day.
        await page.locator("#win-h-a [data-edit]").click();
        await fillForm(page, { value: "90" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        assert.equal(await headline(page), "On hold until January 9, 2027.");
        assert.deepEqual(await page.$$eval("#today-body [data-hold]", (els) => els.map((el) => `${el.dataset.hold}:${el.dataset.until}`)), ["prizes:2027-01-09"]);
        assert.equal(await text(page, "#hold-note"), "", "a note about a day no longer on offer is dropped");
      } finally {
        await context.close();
      }

      // A phone in another time zone gets the same Pacific day.
      const tokyo = await open(browser, { at: "2026-12-24T23:30:00-08:00", stored: stateWith([win("w", "Concert tickets", "now", "2026-12-10", 250)]), context: { acceptDownloads: true, timezoneId: "Asia/Tokyo", locale: "ja-JP" } });
      try {
        const [download] = await Promise.all([tokyo.page.waitForEvent("download"), tokyo.page.locator('#today-body [data-hold="prizes"]').click()]);
        assert.equal(download.suggestedFilename(), "contest-desk-clear-2027-03-10.ics");
        const file = join(folder, "tokyo.ics");
        await download.saveAs(file);
        assert.match(readFileSync(file, "utf8"), /DTSTART;VALUE=DATE:20270310\r\nDTEND;VALUE=DATE:20270311\r\n/);
        assert.match(readFileSync(file, "utf8"), /DTSTAMP:20261225T0730\d\dZ/, "the stamp is the true moment, in UTC");
      } finally {
        await tokyo.context.close();
      }
    });

    test("17e. opened from the Home Screen, the file goes to the share sheet and nothing is downloaded or opened", async () => {
      const homeScreen = (canShare) => {
        Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
        window.__shared = [];
        window.__opened = [];
        Object.defineProperty(navigator, "canShare", { configurable: true, value: canShare ? (data) => Boolean(data && data.files && data.files.length) : undefined });
        Object.defineProperty(navigator, "share", {
          configurable: true,
          value: async (data) => {
            if (window.__cancelShare) throw new DOMException("Share canceled", "AbortError");
            if (window.__failShare) throw new DOMException("Not allowed", "NotAllowedError");
            const shared = data.files[0];
            window.__shared.push({ name: shared.name, type: shared.type, text: await shared.text(), keys: Object.keys(data).sort(), files: data.files.length });
          },
        });
        // Any link the page clicks for itself would show up here.
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function patched() {
          window.__opened.push(String(this.getAttribute("href")).slice(0, 30));
          return click.call(this);
        };
      };
      const shared = await open(browser, { at: QUIET, stored: stateWith(HOLD_TWICE), init: [homeScreen, true], context: { acceptDownloads: true } });
      try {
        const { page, log } = shared;
        await page.waitForLoadState("networkidle");
        let downloads = 0;
        page.on("download", () => {
          downloads += 1;
        });
        const before = log.requests.length;
        const navigations = log.navigations.length;
        await page.locator('#today-body [data-hold="prizes"]').click();
        await page.waitForFunction(() => window.__shared.length === 1);
        const got = await page.evaluate(() => window.__shared[0]);
        assert.equal(got.name, "contest-desk-clear-2027-06-10.ics");
        assert.equal(got.type, "text/calendar");
        assert.deepEqual(got.keys, ["files"], "only the file is shared: no title, words or address go with it");
        assert.equal(got.files, 1);
        assertHoldFile(got.text, { until: "20270610", next: "20270611", uid: "clear-20270610@contest-desk", summary: "Clear to win again", stamp: /DTSTAMP:(\d{8}T\d{6}Z)/.exec(got.text)[1], wins: HOLD_TWICE });
        assert.match(await text(page, "#hold-note"), /Save to Files/, "the note says what to do if Calendar is not in the share sheet");
        assert.match(await text(page, "#hold-note"), /Add to Calendar/);

        await page.locator('#today-body [data-hold="cash"]').click();
        await page.waitForFunction(() => window.__shared.length === 2);
        assert.equal(await page.evaluate(() => window.__shared[1].name), "contest-desk-cash-clear-2027-02-09.ics");

        // Closing the share sheet is not an error. A share the phone refuses is said in words.
        await page.evaluate(() => {
          window.__cancelShare = true;
        });
        await page.locator('#today-body [data-hold="prizes"]').click();
        await page.waitForTimeout(300);
        assert.doesNotMatch(await text(page, "#hold-note"), /could not/);
        await page.evaluate(() => {
          window.__cancelShare = false;
          window.__failShare = true;
        });
        await page.locator('#today-body [data-hold="prizes"]').click();
        await page.waitForFunction(() => /could not be handed over/.test(document.getElementById("hold-note").textContent));
        assert.match(await text(page, "#hold-note"), /Add Thursday, June 10, 2027 to your calendar by hand/);

        await page.waitForTimeout(300);
        assert.equal(downloads, 0, "nothing is downloaded from the Home Screen copy");
        assert.deepEqual(await page.evaluate(() => window.__opened), [], "and the page opens no link for itself, which would strand her on a file");
        assert.equal(log.navigations.length, navigations, "the desk stays on screen");
        assert.deepEqual(log.requests.slice(before).map((r) => r.url), [], "no request of any kind");
        assert.deepEqual(log.page, []);
        assert.deepEqual(log.console, []);
      } finally {
        await shared.context.close();
      }

      // A Home Screen copy that cannot share files says so, and still does not download or open anything.
      const stuck = await open(browser, { at: QUIET, stored: stateWith(HOLD_TWICE), init: [homeScreen, false], context: { acceptDownloads: true } });
      try {
        const { page, log } = stuck;
        let downloads = 0;
        page.on("download", () => {
          downloads += 1;
        });
        await page.locator('#today-body [data-hold="prizes"]').click();
        await page.waitForFunction(() => document.getElementById("hold-note").textContent.length > 0);
        assert.match(await text(page, "#hold-note"), /Add Thursday, June 10, 2027 by hand/);
        await page.waitForTimeout(300);
        assert.equal(downloads, 0);
        assert.deepEqual(await page.evaluate(() => [window.__shared.length, window.__opened.length]), [0, 0]);
        assert.deepEqual(log.page, []);
      } finally {
        await stuck.context.close();
      }
    });

    // 18 ---------------------------------------------------------------------
    // The worker as it ships: stamped copies of the site, served from the second host.
    describe("18. the shipped worker", () => {
      let folder;
      let v1;
      let v2;
      const deploy = () => shipped.deploy;
      const use = (version, { drop = [], down = false } = {}) => {
        deploy().root = version.dir;
        deploy().drop = new Set(drop);
        deploy().down = down;
        deploy().asked.length = 0;
      };
      const shellAsked = () => deploy().asked.filter((path) => path !== "sw.js" && path !== "board.json" && path !== "calendar.ics");
      const reloadOffline = async (run) => {
        await run.context.setOffline(true);
        run.errors.length = 0;
        await run.page.reload();
        await boardDrawn(run.page);
      };
      before(() => {
        folder = mkdtempSync(join(tmpdir(), "contest-desk-deploy-"));
        v1 = makeDeploy(folder, "v1");
        v2 = makeDeploy(folder, "v2", markAsNew);
      });
      after(() => {
        rmSync(folder, { recursive: true, force: true });
      });

      test("18a. stamped, it saves the whole desk at once and answers from that set; the board alone comes from the network", async () => {
        assert.match(v1.version, /^desk-[0-9a-f]{10}$/);
        assert.notEqual(v1.version, PLACEHOLDER);
        assert.notEqual(v2.version, v1.version, "a changed shell file gives a new version");
        use(v1);
        const run = await openShipped(browser);
        const { context, page, errors } = run;
        try {
          const shellSize = (await page.evaluate(async (name) => (await (await caches.open(name)).keys()).map((request) => request.url), v1.version)).length;
          assert.deepEqual(await savedSets(page), { [v1.version]: { files: shellSize, page: "1", script: "1", feed: false } });
          assert.ok(shellSize >= 20, `the saved set holds the whole shell (${shellSize} files)`);

          // With a signal, a reload asks the host for the board and nothing else of the desk.
          deploy().asked.length = 0;
          await page.reload();
          await boardDrawn(page);
          await page.waitForLoadState("networkidle");
          assert.deepEqual(shellAsked(), [], "the page, its scripts, styles, fonts and icons all came from the saved set");
          assert.ok(deploy().asked.includes("board.json"), "and the board was fetched fresh");
          assert.doesNotMatch(await text(page, "#notices"), /could not load|out of date/i);

          // The daily refresh changes board.json and calendar.ics only: same version, same worker, nothing fetched again.
          const refreshed = makeDeploy(folder, "v1-refreshed", (dir) => {
            const board = JSON.parse(readFileSync(join(dir, "board.json"), "utf8"));
            board.checked = "2026-12-24T11:30:00-08:00";
            writeFileSync(join(dir, "board.json"), JSON.stringify(board));
            writeFileSync(join(dir, "calendar.ics"), `${readFileSync(join(dir, "calendar.ics"), "utf8")}X-REFRESHED:1\r\n`);
          });
          assert.equal(refreshed.version, v1.version, "the daily refresh does not change the version");
          assert.equal(readFileSync(join(refreshed.dir, "sw.js"), "utf8"), readFileSync(join(v1.dir, "sw.js"), "utf8"), "so the worker file is the same, byte for byte");
          use(refreshed);
          await page.reload();
          await boardDrawn(page);
          await checkForNewWorker(page);
          await page.waitForLoadState("networkidle");
          assert.match(await text(page, "#today-body"), /last checked Thursday, December 24 at 11:30 AM/, "the refreshed board is shown on the very next open");
          assert.deepEqual(shellAsked(), [], "and no font, script or style was downloaded again");
          assert.deepEqual(Object.keys(await savedSets(page)), [v1.version]);

          // The feed is never saved and never answered for.
          const feed = await page.evaluate(async (url) => (await window.fetch(url)).status, `${DEPLOY_BASE}calendar.ics`);
          assert.equal(feed, 200);
          assert.equal((await savedSets(page))[v1.version].feed, false, "no saved copy of the feed");

          // The host answering 503 to everything: the saved desk and the saved board are shown.
          use(refreshed, { down: true });
          await page.reload();
          await boardDrawn(page);
          assert.equal(await page.title(), "Contest Desk");
          assert.equal(await page.locator('#board-body [id^="c-"]').count(), REAL.contests.length);
          assert.match(await text(page, "#today-body"), /at 11:30 AM/, "the board saved from the last good answer");

          // No signal at all: everything still opens, a win is kept, and the feed simply fails.
          use(refreshed);
          await reloadOffline(run);
          assert.equal(await page.locator('#board-body [id^="c-"]').count(), REAL.contests.length, "the whole board is drawn offline");
          assertPhoneLinks(await page.$$eval('a[href^="tel:"], a[href^="sms:"]', (links) => links.map((a) => a.getAttribute("href"))), "offline, shipped worker");
          const look = await page.evaluate(async () => {
            await document.fonts.ready;
            return { faces: [...document.fonts].map((face) => face.status), rules: [...document.styleSheets].map((sheet) => sheet.cssRules.length) };
          });
          assert.ok(look.faces.includes("loaded") && !look.faces.includes("error"), `fonts offline: ${look.faces.join(", ")}`);
          assert.ok(look.rules.every((count) => count > 20), "the stylesheet loaded offline");
          await addWin(page, { prize: "Concert tickets", date: "2026-12-01", value: "80" });
          await page.reload();
          await boardDrawn(page);
          assert.equal(await winRows(page).count(), 1, "a win added offline is still there after an offline reload");
          const offlineFeed = await page.evaluate(async (url) => {
            try {
              return `answered ${(await window.fetch(url)).status}`;
            } catch (error) {
              return "failed";
            }
          }, `${DEPLOY_BASE}calendar.ics`);
          assert.equal(offlineFeed, "failed", "offline, the feed is not answered from anywhere");
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      });

      test("18b. a new version that only half arrives changes nothing; once it arrives whole, it takes over on the next open", async () => {
        use(v1);
        const run = await openShipped(browser);
        const { context, page, errors } = run;
        try {
          assert.deepEqual(await versionsSeen(page), { page: "1", script: "1" });

          // The new version is deployed. On her weak signal one of its files dies on the wire.
          use(v2, { drop: ["js/rules.js"] });
          await page.reload();
          await boardDrawn(page);
          await checkForNewWorker(page);
          await page.waitForTimeout(1500);
          assert.deepEqual(await versionsSeen(page), { page: "1", script: "1" }, "she sees the complete old desk, not a mix");
          assert.ok(deploy().asked.includes("sw.js") && deploy().asked.includes("js/app.js"), "the new worker did try to fetch the new files");
          const sets = await savedSets(page);
          assert.deepEqual(Object.keys(sets), [v1.version], "the half-arrived version left no saved set behind, and the old one is intact");
          assert.deepEqual([sets[v1.version].page, sets[v1.version].script], ["1", "1"]);
          assert.deepEqual(errors, []);

          // Then no signal at all: the old desk still opens whole.
          await reloadOffline(run);
          assert.deepEqual(await versionsSeen(page), { page: "1", script: "1" });
          assert.equal(await page.locator('#board-body [id^="c-"]').count(), REAL.contests.length);
          assert.match(await text(page, "#dial-body"), /\(916\) 866-1005/);
          assert.deepEqual(errors, []);

          // A good signal again. This open still shows the old desk while the new one is saved, whole.
          await context.setOffline(false);
          use(v2);
          await page.reload();
          await boardDrawn(page);
          assert.deepEqual(await versionsSeen(page), { page: "1", script: "1" }, "a page never changes version under her");
          await checkForNewWorker(page);
          await onlySavedSet(page, v2.version);
          const after = await savedSets(page);
          assert.deepEqual([after[v2.version].page, after[v2.version].script], ["2", "2"], "the new set is complete, and the old one was dropped only then");

          // The next open is the new desk, with and without a signal.
          await page.reload();
          await boardDrawn(page);
          assert.deepEqual(await versionsSeen(page), { page: "2", script: "2" });
          await reloadOffline(run);
          assert.deepEqual(await versionsSeen(page), { page: "2", script: "2" });
          assert.equal(await page.locator('#board-body [id^="c-"]').count(), REAL.contests.length);
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      });

      test("18c. a signal that dies part-way through a new version never leaves a mix of old and new files", async () => {
        use(v1);
        const run = await openShipped(browser);
        const { context, page, errors } = run;
        try {
          // The new version is out, and most of it arrives: only a font and one script are lost.
          use(v2, { drop: ["fonts/newsreader-italic.woff2", "js/store.js"] });
          await checkForNewWorker(page);
          await page.waitForTimeout(1500);
          await page.reload();
          await boardDrawn(page);
          assert.deepEqual(await versionsSeen(page), { page: "1", script: "1" });
          const sets = await savedSets(page);
          assert.deepEqual(Object.keys(sets), [v1.version]);
          for (const [name, set] of Object.entries(sets)) assert.equal(set.page, set.script, `the saved set ${name} holds one version of the desk, not two`);

          // And then the signal goes. Every script the page needs is the old one, and it runs.
          await reloadOffline(run);
          assert.deepEqual(await versionsSeen(page), { page: "1", script: "1" });
          assert.equal(await headline(page), "Clear to win.");
          assert.equal(await page.locator('#board-body [id^="c-"]').count(), REAL.contests.length);
          await addWin(page, { prize: "Concert tickets", date: "2026-12-10", value: "250" });
          assert.equal(await headline(page), "On hold until March 10, 2027.", "the rules, the store and the page all still fit together");
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      });

      test("18d. if the phone clears the saved set, the worker fetches it again, whole", async () => {
        use(v1);
        const run = await openShipped(browser);
        const { context, page, errors } = run;
        try {
          await page.evaluate(async () => {
            for (const name of await caches.keys()) await caches.delete(name);
          });
          assert.deepEqual(await savedSets(page), {});
          await page.reload();
          await boardDrawn(page);
          assert.deepEqual(await versionsSeen(page), { page: "1", script: "1" }, "with a signal the desk still opens, from the network");
          await onlySavedSet(page, v1.version);
          await reloadOffline(run);
          assert.equal(await page.locator('#board-body [id^="c-"]').count(), REAL.contests.length, "and without one, it opens again from the set it saved");
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      });
    });

    // 19 ---------------------------------------------------------------------
    // A board the desk cannot read must never blank the page or cost her the list.
    const WIN_250 = win("w-1", "Concert tickets", "now", "2026-12-10", 250);
    const find = (list, id) => list.find((entry) => entry.id === id);
    const BAD_BOARDS = {
      "a closing date written as a date and a time": {
        change: (board) => { find(board.contests, "cash").closes = "2027-03-12T23:59:00-08:00"; },
        skipped: false,
        check: async (page) => {
          assert.match(await text(page, "#c-cash [data-status]"), /^Unconfirmed/, "a contest whose date cannot be read is never called open");
          assert.doesNotMatch(await text(page, "#today-body"), /Still to do/, "and is not put in front of her as something to do");
        },
      },
      "a call window with no list of numbers": {
        change: (board) => { delete find(board.windows, "cash-calls").phones; },
        skipped: false,
        liveCheck: async (page) => {
          assert.equal(await page.locator("#today.is-live").count(), 1, "the window still goes live");
          assert.match(await headline(page), /Names are being read/);
          assert.equal(await page.locator('#today-body a[href^="tel:"]').count(), 0, "with no number invented for it");
          assert.match(await text(page, "#dial-body"), /\(916\) 866-1005/, "the dial card still has the station's number");
        },
      },
      "a contest entry that is empty": { change: (board) => { board.contests.push(null); }, skipped: true },
      "a to-do that is a list, not words": {
        change: (board) => { find(board.contests, "cash").todo = ["Register"]; },
        skipped: false,
        check: async (page) => assert.doesNotMatch(await text(page, "#today-body"), /Still to do/),
      },
      "times written as words": {
        change: (board) => { find(board.windows, "cash-calls").times = ["8:00", "10:00"]; },
        skipped: true,
        liveCheck: async (page) => assert.equal(await page.locator("#today.is-live").count(), 0, "a window with no readable time is never live"),
      },
      "a last day that is not a date": {
        change: (board) => { find(board.windows, "cash-calls").to = "the end of March"; },
        skipped: true,
        liveCheck: async (page) => assert.equal(await page.locator("#today.is-live").count(), 0),
      },
      "a phone entry that is empty, and two contests with one id": {
        change: (board) => {
          board.phones.mix = null;
          board.contests.push({ ...find(board.contests, "cash"), title: "A second contest with the same id" });
        },
        skipped: true,
        check: async (page) => assert.equal(await page.locator('[id="c-cash"]').count(), 1, "one id, one place in the page"),
        liveCheck: async (page) => assert.deepEqual(await page.$$eval('#today-body a[href^="tel:"]', (links) => links.map((a) => a.getAttribute("href"))), ["tel:+19168661005", "tel:+18008501051", "tel:+19169999696"], "a known station missing from the board still gets its verified number"),
      },
    };
    for (const [name, bad] of Object.entries(BAD_BOARDS)) {
      test(`19a. a board with ${name} never blanks the desk, and the next good board puts it right`, async () => {
        const broken = structuredClone(FIXTURE);
        bad.change(broken);
        for (const at of [QUIET, LIVE]) {
          let serving = broken;
          const { context, page, log } = await open(browser, {
            at,
            // A good board from an earlier day is already saved on the phone, and so is a win.
            stored: stateWith([WIN_250], { board: FIXTURE }),
            setup: (ctx) => ctx.route("**/board.json*", (route) => route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify(serving) })),
            ready: false,
          });
          try {
            // Visit one: the day the bad board is published.
            await page.waitForFunction(() => /last checked/i.test(document.getElementById("board-body")?.textContent || ""));
            await page.waitForTimeout(500);
            assert.deepEqual(log.page, [], `${name}: no uncaught error`);
            assert.equal(await page.locator("h1").count(), 1);
            assert.notEqual(await headline(page), "Contest Desk", "Today is drawn, not left as the bare page");
            assert.match(await text(page, "#today-body"), /On hold until March 10/, "her win still drives Today");
            assert.equal(await winRows(page).count(), 1, "her win is listed");
            assert.match(await text(page, "#dial-body"), /\(916\) 866-1005/, "the station's number is there");
            assert.ok((await page.locator('#board-body [id^="c-"]').count()) >= 5, "the contests that can be read are drawn");
            assertPhoneLinks(await phoneLinks(page), name);
            const notices = await text(page, "#notices");
            if (bad.skipped) assert.match(notices, /Part of the contest board could not be read\./, "the page says part of the board is missing");
            else assert.doesNotMatch(notices, /could not be read/);
            assert.doesNotMatch(notices, /could not load/);
            if (at === QUIET && bad.check) await bad.check(page);
            if (at === LIVE && bad.liveCheck) await bad.liveCheck(page);
            assert.equal((await stored(page)).wins.length, 1, "her win is still in storage");

            // Visit two: the board has been put right.
            serving = FIXTURE;
            await page.reload();
            await boardDrawn(page);
            await page.waitForFunction(() => !/could not be read/.test(document.getElementById("notices").textContent));
            assert.deepEqual(log.page, []);
            assert.equal(await page.locator('#board-body [id^="c-"]').count(), FIXTURE.contests.length, "the whole board is back");
            assert.match(await text(page, "#c-cash [data-status]"), /^Open\./);
            assert.equal(await page.locator("#today.is-live").count(), at === LIVE ? 1 : 0);
            assert.equal(await winRows(page).count(), 1);
          } finally {
            await context.close();
          }
        }
      });
    }

    test("19b. a board that passes every check and still cannot be drawn is dropped for the last one that could", async () => {
      // Stands in for any fault the checks did not foresee: the board's first prize throws when it is turned into text.
      const poison = () => {
        const real = Response.prototype.json;
        Response.prototype.json = async function json() {
          const data = await real.call(this);
          if (!window.sessionStorage.getItem("board-is-fine") && data && Array.isArray(data.contests) && data.contests.length) {
            data.contests[0].prize = { toString() { throw new Error("this board cannot be drawn"); } };
          }
          return data;
        };
      };
      // With a good board already saved: the saved one is shown, and the bad one is never kept.
      const saved = await open(browser, { at: QUIET, stored: stateWith([WIN_250], { board: FIXTURE }), init: poison, ready: false });
      try {
        const { page, log } = saved;
        await page.waitForTimeout(900);
        assert.deepEqual(log.page, [], "no uncaught error");
        assert.equal(await headline(page), "On hold until March 10, 2027.");
        assert.equal(await page.locator('#board-body [id^="c-"]').count(), FIXTURE.contests.length, "the saved board is on the page");
        assert.equal(await winRows(page).count(), 1);
        assert.deepEqual((await stored(page)).board, FIXTURE, "the board that could not be drawn was not saved over the good one");
        // It is not there to trip her up on the next open either.
        await page.reload();
        await page.waitForTimeout(900);
        assert.equal(await page.locator('#board-body [id^="c-"]').count(), FIXTURE.contests.length);
        // When the board is right again, it is taken in as usual.
        await page.evaluate(() => {
          window.sessionStorage.setItem("board-is-fine", "1");
          window.dispatchEvent(new Event("online"));
        });
        await page.waitForTimeout(600);
        assert.equal(await page.locator('#board-body [id^="c-"]').count(), FIXTURE.contests.length);
        assert.deepEqual(log.page, []);
      } finally {
        await saved.context.close();
      }
      // On a first visit, with nothing saved: the built-in number, her list, and plain words.
      const first = await open(browser, { at: QUIET, init: poison, ready: false });
      try {
        const { page, log } = first;
        await page.waitForFunction(() => /could not load/i.test(document.getElementById("notices").textContent));
        assert.deepEqual(log.page, []);
        assert.equal(await headline(page), "Clear to win.");
        assert.match(await text(page, "#dial-body"), /\(916\) 866-1005/);
        assertPhoneLinks(await phoneLinks(page), "first visit, undrawable board");
        assert.equal((await stored(page)).board, null, "nothing undrawable was saved");
        await addWin(page, { prize: "Concert tickets", date: "2026-12-10", value: "250" });
        assert.equal(await headline(page), "On hold until March 10, 2027.", "and the desk still works");
      } finally {
        await first.context.close();
      }
    });

    test("19c. with scripts off, the page still gives the station's number", async () => {
      const { context, page } = await open(browser, { context: { javaScriptEnabled: false }, ready: false });
      try {
        assert.match(await text(page, "#dial-body"), /Now 100\.5 call and text line: \(916\) 866-1005/);
        assert.match(await text(page, "#dial-body"), /New Country 105\.1: 1-800-850-1051/);
        assert.match(await text(page, "#dial-body"), /Mix 96: \(916\) 999-9696/);
        assert.deepEqual(await page.$$eval('a[href^="tel:"], a[href^="sms:"]', (links) => links.map((a) => a.getAttribute("href"))), NUMBERS.map((number) => `tel:${number}`));
        assert.equal(await page.locator("#dial-body a").first().isVisible(), true);
        assert.match(await text(page, "#today-body"), /needs JavaScript/);
      } finally {
        await context.close();
      }
    });

    // 20 ---------------------------------------------------------------------
    test("20. two tabs: a win saved in one is never lost to the other", async () => {
      const context = await browser.newContext({ ...IPHONE, serviceWorkers: "block" });
      context.setDefaultTimeout(8000);
      await context.route("**/board.json*", (route) => route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify(FIXTURE) }));
      const errors = [];
      const tab = async (deaf) => {
        const page = await context.newPage();
        page.on("pageerror", (error) => errors.push(String(error)));
        // A "deaf" tab never hears that another tab saved something, as a tab asleep in the
        // background may not. It has to find out for itself before it saves anything.
        if (deaf) await page.addInitScript(() => window.addEventListener("storage", (event) => event.stopImmediatePropagation(), true));
        await page.goto(urlFor({ at: QUIET }));
        await boardDrawn(page);
        return page;
      };
      const prizes = async (page) => (await stored(page)).wins.map((made) => made.prize).sort();
      try {
        // Two tabs that hear each other: the second shows what the first saved, by itself.
        const one = await tab(false);
        const two = await tab(false);
        await addWin(two, { prize: "Concert tickets", date: "2026-12-10", value: "250" });
        await one.waitForFunction(() => document.querySelectorAll('#wins-body [id^="win-"]').length === 1);
        assert.equal(await headline(one), "On hold until March 10, 2027.", "the other tab's Today follows at once");
        await one.close();

        // A tab that does not hear. Its own routine save, the board refresh, must not undo the win.
        const old = await tab(true);
        assert.equal(await winRows(old).count(), 1);
        await addWin(two, { prize: "Movie passes", date: "2026-12-12", value: "40" });
        await old.waitForTimeout(300);
        assert.equal(await winRows(old).count(), 1, "the deaf tab has not heard about the second win");
        await old.evaluate(() => window.dispatchEvent(new Event("online")));
        await old.waitForFunction(() => document.querySelectorAll('#wins-body [id^="win-"]').length === 2);
        assert.deepEqual(await prizes(old), ["Concert tickets", "Movie passes"], "after the old tab refreshed its board, storage still holds both wins");

        // A tap in the old tab takes in the other tab's list first, then acts.
        await addWin(two, { prize: "Theme park passes", date: "2026-12-14", value: "60" });
        await addWin(old, { prize: "Dinner for two", date: "2026-12-16", value: "75" });
        assert.deepEqual(await prizes(old), ["Concert tickets", "Dinner for two", "Movie passes", "Theme park passes"], "a win added in the old tab is added to the list, not written over it");
        assert.equal(await winRows(old).count(), 4);
        await two.waitForFunction(() => document.querySelectorAll('#wins-body [id^="win-"]').length === 4);

        // Ticking a box in the old tab keeps a win the other tab added a moment before.
        await addWin(two, { prize: "Car wash", date: "2026-12-18", value: "20" });
        await old.locator("label").filter({ has: old.locator('[data-check="cash"]') }).click();
        assert.equal((await stored(old)).wins.length, 5);
        assert.deepEqual((await stored(old)).checks, { cash: true });
        assert.equal(await old.locator('[data-check="cash"]').isChecked(), true, "and the box she ticked still shows ticked after the redraw");
        assert.equal(await winRows(old).count(), 5);

        // A win open for editing in the old tab is removed in the other. Saving the form must not bring it back.
        const row = (page, prize) => page.locator('#wins-body [id^="win-"]').filter({ hasText: prize });
        await row(old, "Movie passes").locator("[data-edit]").click();
        await old.waitForSelector("#winform");
        await row(two, "Movie passes").locator("[data-remove]").click();
        await row(two, "Movie passes").locator("[data-remove]").click();
        assert.equal(await winRows(two).count(), 4);
        await fillForm(old, { value: "45" });
        await submitForm(old);
        await old.waitForSelector("#winform", { state: "detached" });
        assert.match(await text(old, "#wins-note"), /removed in another tab/);
        assert.equal(await winRows(old).count(), 4);
        assert.deepEqual(await prizes(old), ["Car wash", "Concert tickets", "Dinner for two", "Theme park passes"], "the removed win stays removed");

        // Coming back to a tab that was hidden shows the list as it now is.
        await addWin(two, { prize: "Zoo passes", date: "2026-12-19", value: "30" });
        await old.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await old.waitForFunction(() => document.querySelectorAll('#wins-body [id^="win-"]').length === 5);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    });

    // 21 ---------------------------------------------------------------------
    test("21a. Coming up lists what is still to come today, not what is over", async () => {
      const cases = [
        ["2027-01-12T07:00:00-08:00", "Today", /About 8 AM, 10 AM, noon, 2 PM and 4 PM/, "before the first reading"],
        ["2027-01-12T08:10:00-08:00", "Today", /About 8 AM, 10 AM, noon, 2 PM and 4 PM/, "while the 8 AM reading is still live"],
        ["2027-01-12T09:00:00-08:00", "Today", /About 10 AM, noon, 2 PM and 4 PM/, "after the 8 AM reading is over"],
        ["2027-01-12T16:10:00-08:00", "Today", /About 4 PM/, "during the last reading"],
        ["2027-01-12T17:00:00-08:00", null, /About 8 AM, 10 AM, noon, 2 PM and 4 PM/, "after the last reading of the day"],
      ];
      for (const [at, today, times, why] of cases) {
        const { context, page } = await open(browser, { at });
        try {
          const first = squash(await page.locator("#coming-body li").first().textContent());
          if (today) {
            assert.match(first, /^Tuesday, January 12\s*12\s*Tue Jan\s*Today/, `${why}: the first row is today, Tuesday the 12th: "${first}"`);
            assert.match(first, times, `${why}: "${first}"`);
            if (/^About 10 AM/.test(times.source)) assert.doesNotMatch(first, /8 AM/, "the reading that is over is gone");
            if (/^About 4 PM/.test(times.source)) assert.doesNotMatch(first, /noon|2 PM/);
          } else {
            assert.doesNotMatch(await text(page, "#coming-body"), /Today/, `${why}: nothing is left for today`);
            assert.match(first, /^Thursday, January 14\s*14\s*Thu Jan/, `${why}: the first row is Thursday the 14th: "${first}"`);
            assert.match(first, times);
            assert.match(await text(page, "#today-body"), /Thursday, January 14, about 8 AM/, "and Today's next reading agrees with it");
          }
        } finally {
          await context.close();
        }
      }
    });

    test("21b. a Copy button tapped twice goes back to its own words", async () => {
      const { context, page } = await open(browser, { at: QUIET, context: isChromium ? { permissions: ["clipboard-read", "clipboard-write"] } : {} });
      try {
        for (const selector of ["#dial-body [data-copy]", "#alerts-copy"]) {
          if (selector === "#alerts-copy") await page.locator("#setup details#alerts summary").click();
          const button = page.locator(selector).first();
          const label = squash(await button.textContent());
          await button.click();
          await page.waitForFunction(([sel, was]) => document.querySelector(sel).textContent.trim() !== was, [selector, label]);
          await page.waitForTimeout(700);
          await button.click();
          await page.waitForTimeout(1700);
          assert.notEqual(squash(await button.textContent()), label, `${selector}: the second tap starts its two seconds again`);
          await page.waitForFunction(([sel, was]) => document.querySelector(sel).textContent.trim() === was, [selector, label], { timeout: 4000 });
          await page.waitForTimeout(2500);
          assert.equal(squash(await button.textContent()), label, `${selector}: and it stays as "${label}"`);
        }
      } finally {
        await context.close();
      }
    });

    test("21c. a redraw does not drop her place: focus, the notices and the countdown are left alone", async () => {
      // Five seconds before a window goes live, with focus on the dial card's Call link.
      const live = await open(browser, { at: "2027-01-12T07:54:55-08:00" });
      try {
        const { page, log } = live;
        await page.locator('#dial-body a[href^="tel:"]').first().focus();
        await page.waitForSelector("#today.is-live", { timeout: 9000 });
        // From here on nothing the notices say changes. (The Preview notice names the minute, which has just turned.)
        await page.evaluate(() => {
          window.__notices = 0;
          new MutationObserver((records) => {
            window.__notices += records.length;
          }).observe(document.getElementById("notices"), { childList: true, subtree: true, characterData: true });
        });
        const where = () => page.evaluate(() => {
          const el = document.activeElement;
          return { tag: el.tagName, href: el.getAttribute("href"), jump: el.getAttribute("data-jump"), in: el.closest("[id$='-body']")?.id || el.id };
        });
        assert.deepEqual(await where(), { tag: "A", href: "tel:+19168661005", jump: null, in: "dial-body" }, "focus is on the same Call link after the page went live by itself");

        // Focus on a link in Today, then a board refresh redraws everything.
        await page.locator('#today-body [data-jump="c-cash"]').first().focus();
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await page.waitForTimeout(500);
        assert.deepEqual(await where(), { tag: "A", href: "#c-cash", jump: "c-cash", in: "today-body" }, "focus is on the same link after the board refreshed");

        // Saving a win redraws too. The Preview and out-of-date notices never changed, so they were never rewritten.
        await addWin(page, { prize: "Concert tickets", date: "2026-12-10", value: "250" });
        assert.match(await text(page, "#notices"), /Preview/);
        assert.equal(await page.evaluate(() => window.__notices), 0, "#notices is a live region; rewriting the same words would have them read out again");

        // The countdown (under two hours to the 10 AM reading, so it shows seconds) ticks by changing its numbers. Its parts are never thrown away and rebuilt.
        const ticking = await page.evaluate(async () => {
          const timer = document.getElementById("countdown");
          const parts = [...timer.children];
          const was = timer.textContent;
          let rebuilt = 0;
          const watch = new MutationObserver((records) => {
            rebuilt += records.length;
          });
          watch.observe(timer, { childList: true });
          await new Promise((resolve) => setTimeout(resolve, 3200));
          watch.disconnect();
          return { rebuilt, kept: parts.every((part) => part.isConnected), moved: timer.textContent !== was, role: timer.getAttribute("role") };
        });
        assert.deepEqual(ticking, { rebuilt: 0, kept: true, moved: true, role: "timer" });
        assert.deepEqual(log.page, []);
      } finally {
        await live.context.close();
      }

      // A control that is gone after the redraw: focus stays in its section, not at the top of the page.
      const context = await browser.newContext({ ...IPHONE, serviceWorkers: "block", storageState: { cookies: [], origins: [{ origin: ORIGIN, localStorage: [{ name: KEY, value: JSON.stringify(stateWith([win("w-1", "Concert tickets", "now", "2026-12-10", null)])) }] }] } });
      try {
        await context.route("**/board.json*", (route) => route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify(FIXTURE) }));
        const one = await context.newPage();
        await one.goto(urlFor({ at: QUIET }));
        await boardDrawn(one);
        const two = await context.newPage();
        await two.goto(urlFor({ at: QUIET }));
        await boardDrawn(two);
        await one.locator("#today-body [data-edit]").focus();
        assert.equal(squash(await one.locator("#today-body [data-edit]").textContent()), "Add the value");
        // The value is added in the other tab, so "Add the value" disappears from this one.
        await two.locator("#win-w-1 [data-edit]").click();
        await fillForm(two, { value: "250" });
        await submitForm(two);
        await one.waitForFunction(() => /On hold/.test(document.querySelector("#today-body h1").textContent));
        assert.equal(await one.locator("#today-body [data-edit]").count(), 0);
        assert.equal(await one.evaluate(() => document.activeElement.id), "today", "focus moved to the Today section");
      } finally {
        await context.close();
      }

      // After Import, focus goes to the note that says what happened.
      const fresh = await open(browser, { at: QUIET });
      try {
        const { page } = fresh;
        await page.locator("[data-import]").focus();
        const backup = JSON.stringify({ app: "contest-desk", v: 1, wins: [win("x-1", "Movie passes", "mix", "2026-11-20", 40)] });
        await page.locator("#import-file").setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(backup) });
        await page.waitForFunction(() => /Brought in 1 win\./.test(document.getElementById("backup-note").textContent));
        assert.equal(await page.evaluate(() => document.activeElement.id), "backup-note");
      } finally {
        await fresh.context.close();
      }
    });

    test("21d. the number she reads and copies is always the number the Call button dials", async () => {
      // A board whose display text has drifted from the number itself.
      const board = structuredClone(FIXTURE);
      board.phones.now.show = "(916) 555-0100";
      board.phones.knci.show = "1-800-555-0199";
      board.phones.mix.show = "call the front desk";
      for (const at of [QUIET, LIVE]) {
        const { context, page } = await open(browser, { at, board });
        try {
          const all = await text(page, "main");
          assert.doesNotMatch(all, /555-01|front desk/, "the drifted text is nowhere on the page");
          const pairs = await page.$$eval('a[href^="tel:"]', (links) => links.map((a) => {
            // The largest box around this link that holds no other call link is its number, label and Copy button.
            let box = a;
            while (box.parentElement && !/-body$/.test(box.parentElement.id) && box.parentElement.querySelectorAll('a[href^="tel:"]').length === 1) box = box.parentElement;
            return { href: a.getAttribute("href"), copies: [...box.querySelectorAll("[data-copy]")].map((b) => b.getAttribute("data-copy")), around: box.textContent.replace(/\s+/g, " ") };
          }));
          assert.ok(pairs.length >= 3);
          for (const pair of pairs) {
            const show = STATIONS[pair.href.slice(4)].show;
            assert.deepEqual([...new Set(pair.copies)], [show], `${pair.href} is copied as ${show}`);
            assert.ok(pair.around.includes(show), `${pair.href} is shown as ${show}: "${pair.around}"`);
          }
          if (at === QUIET) {
            // The dial card's buttons say which station they are for.
            const buttons = await page.$$eval("#dial-body .phone .actions > *", (found) => found.map((el) => `${el.textContent.trim()} | ${el.getAttribute("aria-label")}`));
            assert.deepEqual(buttons, ["Call Now 100.5 | Call Now 100.5", "Text | Text Now 100.5", "Copy number | Copy number for Now 100.5"]);
            assert.equal(await text(page, "#dial-body .callbacks-head"), "Cash contest: the numbers to call");
            assert.match(await text(page, "#dial-body .callbacks-lead"), /^Names are read starting Tuesday, January 12, 2027\./);
            assert.equal(await text(page, "#today-body .next-where"), "On Now 100.5, New Country 105.1 and Mix 96", "the stations the window itself lists");
          }
        } finally {
          await context.close();
        }
      }
      // A board whose numbers themselves are wrong, malformed or missing still dials only the verified three.
      const wrong = structuredClone(FIXTURE);
      wrong.phones.now.tel = "+19005550100";
      wrong.phones.knci.tel = "1-800 call now";
      delete wrong.phones.mix;
      for (const at of [QUIET, LIVE]) {
        const { context, page, log } = await open(browser, { at, board: wrong });
        try {
          const hrefs = await page.$$eval('a[href^="tel:"], a[href^="sms:"]', (links) => [...new Set(links.map((a) => a.getAttribute("href").replace(/^sms:/, "tel:")))]);
          assert.deepEqual(hrefs.sort(), NUMBERS.map((number) => `tel:${number}`).sort(), `${at}: the three verified numbers and no other`);
          assert.doesNotMatch(await text(page, "main"), /555-0100|call now/);
          if (at === LIVE) assert.equal(await page.locator('#today-body a[href^="tel:"]').count(), 3, "no station loses its Call button");
          assert.deepEqual(log.page, []);
        } finally {
          await context.close();
        }
      }
    });

    test("21e. a win with no date the rules can count from asks for its date, and is never read as clear", async () => {
      // Neither a date nor a year: only an edited backup file can make this.
      const none = await open(browser, { at: QUIET, stored: stateWith([{ id: "u-1", prize: "Concert tickets", station: "now", date: null, year: null, value: 80, confirm: false }]) });
      try {
        const { page, log } = none;
        assert.equal(await headline(page), "Add a date.");
        assert.equal(await page.locator("#today").getAttribute("data-state"), "needs-value");
        assert.match(await text(page, "#today-body"), /The desk needs a date for Concert tickets before it can say when you are clear to win again\./);
        assert.match(await text(page, "#win-u-1"), /Now 100\.5, date not set/);
        assert.match(await text(page, "#win-u-1"), /Add the date you won\./);
        const button = page.locator("#today-body [data-edit]");
        assert.equal(squash(await button.textContent()), "Add the date");
        await button.click();
        await page.waitForSelector("#winform");
        assert.equal(await page.evaluate(() => document.activeElement?.name), "date", "the date field has focus");
        assert.equal(await page.locator('#winform [name="value"]').inputValue(), "80");
        await fillForm(page, { date: "2026-12-10" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        assert.equal(await headline(page), "On hold until January 9, 2027.", "with its date it starts the 30-day wait it always should have");
        assert.doesNotMatch(await text(page, "#win-u-1"), /Add the date/);
        assert.deepEqual(log.page, []);
      } finally {
        await none.context.close();
      }

      // Only the year, and the year is not over: it could have been yesterday.
      const thisYear = await open(browser, { at: QUIET, stored: stateWith([{ id: "u-2", prize: "Movie passes", station: "mix", date: null, year: 2026, value: null, confirm: false }]) });
      try {
        const { page } = thisYear;
        assert.equal(await headline(page), "Add a date.");
        assert.match(await text(page, "#win-u-2"), /Mix 96, sometime in 2026/);
        assert.match(await text(page, "#win-u-2"), /Add the date you won, and the value when you know it\./);
        await page.locator("#today-body [data-edit]").click();
        await page.waitForSelector("#winform");
        assert.equal(await page.locator('#winform [name="yearOnly"]').isChecked(), false, "the form opens asking for the date, not the year");
        assert.equal(await page.locator('#winform [name="date"]').isVisible(), true);
        assert.equal(await page.evaluate(() => document.activeElement?.name), "date");
      } finally {
        await thisYear.context.close();
      }

      // On hold for one win while another has no date: the hold could be longer, and Today says which is missing.
      const both = await open(browser, { at: QUIET, stored: stateWith([WIN_250, { id: "u-3", prize: "Theme park passes", station: "knci", date: null, year: null, value: 300, confirm: false }]) });
      try {
        const { page } = both;
        assert.equal(await headline(page), "On hold until March 10, 2027.");
        assert.match(await text(page, "#today-body"), /Another win still needs a date, so this could be later\./);
        assert.equal(squash(await page.locator("#today-body [data-edit]").textContent()), "Add the date");
        assert.equal(await page.locator("#today-body [data-edit]").getAttribute("data-edit"), "u-3");
      } finally {
        await both.context.close();
      }

      // A year that is over is counted from its last day, as before, and asks for nothing.
      const old = await open(browser, { at: QUIET, stored: stateWith([{ id: "u-4", prize: "Movie passes", station: "now", date: null, year: 2019, value: 40, confirm: false }]) });
      try {
        assert.equal(await headline(old.page), "Clear to win.");
        assert.doesNotMatch(await text(old.page, "#win-u-4"), /Add the date/);
      } finally {
        await old.context.close();
      }
    });

    test("21f. a backup carries the starter links already offered, and a corrected starter replaces the one still waiting", async () => {
      const starter = Buffer.from(JSON.stringify({ w: [["Concert tickets at the arena", "now", "2026-12-18"], ["Movie passes", "mix", "2026-12-01"]] })).toString("base64url");
      const hash = `#starter=${starter}`;
      // Her first phone: she corrects one starter win, removes the other, and exports.
      const first = await open(browser, { at: QUIET, hash });
      let backup;
      try {
        const { page } = first;
        assert.equal(await winRows(page).count(), 2);
        const row = (prize) => page.locator('#wins-body [id^="win-"]').filter({ hasText: prize });
        await row("Concert tickets").locator("[data-edit]").click();
        await fillForm(page, { date: "2026-12-17", value: "150" });
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        await row("Movie passes").locator("[data-remove]").click();
        await row("Movie passes").locator("[data-remove]").click();
        assert.equal(await winRows(page).count(), 1);
        backup = await page.evaluate(async (key) => {
          const { exportWins } = await import("./js/store.js");
          return exportWins(JSON.parse(localStorage.getItem(key)), "2026-12-24", { starters: true });
        }, KEY);
        assert.equal(JSON.parse(backup).starters.length, 2, "the file lists both starters as already offered");
      } finally {
        await first.context.close();
      }
      // A new phone, opened from the same card: both starters arrive again, waiting to be confirmed.
      const next = await open(browser, { at: QUIET, hash });
      try {
        const { page, log } = next;
        assert.equal(await winRows(page).count(), 2);
        await page.locator("#import-file").setInputFiles({ name: "contest-desk-wins-2026-12-24.json", mimeType: "application/json", buffer: Buffer.from(backup) });
        await page.waitForFunction(() => /Updated 1 win from the file\./.test(document.getElementById("backup-note").textContent));
        assert.equal(await text(page, "#backup-note"), "Updated 1 win from the file.");
        const rows = await winTexts(page);
        const tickets = rows.find((row) => /Concert tickets/.test(row));
        assert.match(tickets, /Dec 17, 2026/, "her corrected date replaced the starter's");
        assert.match(tickets, /\$150/);
        assert.doesNotMatch(tickets, /confirm/i, "and it is no longer waiting to be confirmed");
        assert.equal(rows.length, 2, "Import never removes: the other starter on this phone is still here");
        assert.equal(await headline(page), "On hold until March 17, 2027.");
        assert.deepEqual(log.page, []);
      } finally {
        await next.context.close();
      }
      // A new phone restored from the file first, and only then opened from the card: the removed starter stays gone.
      const restored = await open(browser, { at: QUIET });
      try {
        const { page } = restored;
        await page.locator("#import-file").setInputFiles({ name: "contest-desk-wins-2026-12-24.json", mimeType: "application/json", buffer: Buffer.from(backup) });
        await page.waitForFunction(() => /Brought in 1 win\./.test(document.getElementById("backup-note").textContent));
        await page.goto(urlFor({ at: QUIET, hash }));
        await page.reload();
        await boardDrawn(page);
        const rows = await winTexts(page);
        assert.equal(rows.length, 1, "the starter she removed on her old phone does not come back");
        assert.match(rows[0], /Concert tickets at the arena/);
        assert.match(rows[0], /\$150/);
      } finally {
        await restored.context.close();
      }
    });

    test("21g. in a Safari tab on an iPhone the desk says the list is safer on the Home Screen, and nowhere else", async () => {
      const standalone = (value) => Object.defineProperty(navigator, "standalone", { configurable: true, value });
      const words = /First, put this page on your Home Screen\. Your wins list is only kept safe there\./;
      const tab = await open(browser, { at: QUIET, init: [standalone, false] });
      try {
        const { page, log } = tab;
        const notices = await text(page, "#notices");
        assert.match(notices, words);
        assert.doesNotMatch(notices, /!/, "no exclamation mark");
        assert.equal(await text(page, "#notices-after"), "", "nothing is drawn below Today while the desk is quiet");
        const link = page.locator('#notices a[data-jump="setup"]');
        assert.equal(squash(await link.textContent()), "Show me how");
        await setTextSize(page, TEXT_DEFAULT);
        const box = await link.boundingBox();
        assert.ok(box.height >= MIN_TAP, `the link in the notice is ${box.height} px high`);
        const address = page.url();
        await link.click();
        assert.equal(page.url(), address, "the link leaves the address alone");
        assert.equal(await page.evaluate(() => document.activeElement.id), "setup");
        assert.equal(await page.locator("#setup details").first().evaluate((fold) => fold.open), true, "and opens the Home Screen steps");
        assert.match(await text(page, "#setup details"), /Safari on its own can clear a saved list after a week without a visit/);
        assert.deepEqual(log.page, []);
      } finally {
        await tab.context.close();
      }
      // Opened from the Home Screen, or on a phone that has no Home Screen copy to speak of: no such notice.
      for (const init of [[standalone, true], [standalone, undefined]]) {
        const other = await open(browser, { at: QUIET, init });
        try {
          assert.doesNotMatch(await text(other.page, "#notices"), /Safari/);
        } finally {
          await other.context.close();
        }
      }
      // On a computer. Safari on a Mac is held to the same week, so once there is a list to lose
      // it says so, and points at Export. Any other browser, or an empty list, says nothing.
      const MAC = { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 };
      const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
      const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
      const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0";
      const one = [win("w-1", "Concert tickets", "now", "2026-11-02", 80)];
      for (const [why, userAgent, wins, value, expected] of [
        ["Safari on a Mac with a list", SAFARI, one, false, true],
        ["Safari on a Mac with nothing to lose", SAFARI, [], false, false],
        ["the desk added to the Dock on a Mac", SAFARI, one, true, false],
        ["Chrome on a Mac", CHROME, one, undefined, false],
        ["Edge on Windows", WINDOWS, one, undefined, false],
      ]) {
        const computer = await open(browser, { at: QUIET, stored: stateWith(wins), init: [standalone, value], context: { ...MAC, userAgent } });
        try {
          const notices = await text(computer.page, "#notices");
          assert.doesNotMatch(notices, /Home Screen/, `${why}: a computer has no Home Screen`);
          if (expected) {
            assert.match(notices, /Safari can clear a saved list after a week without a visit\. Your phone keeps its own list\. To keep this one too, use Save a copy now and then\./, why);
            await computer.page.locator('#notices a[data-jump="wins"]').click();
            assert.equal(await computer.page.evaluate(() => document.activeElement.id), "wins");
          } else {
            assert.doesNotMatch(notices, /Safari/, why);
          }
        } finally {
          await computer.context.close();
        }
      }
      // A tab that cannot save at all says that instead: one reason at a time.
      const blocked = await open(browser, {
        at: QUIET,
        init: () => {
          Object.defineProperty(navigator, "standalone", { configurable: true, value: false });
          Storage.prototype.setItem = () => {
            throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
          };
        },
      });
      try {
        const notices = await text(blocked.page, "#notices");
        assert.match(notices, /not saving/i);
        assert.doesNotMatch(notices, /Safari can clear/);
      } finally {
        await blocked.context.close();
      }
    });

    // 22 ---------------------------------------------------------------------
    // The iPhone's Larger Accessibility Sizes run the root text from 28 px to 53 px.
    test("22a. nothing is clipped at the iPhone's accessibility text sizes, 28 to 53 px", async () => {
      const problems = [];
      for (const [name, state] of Object.entries(STATES).filter(([key]) => ["normal", "live", "form open"].includes(key))) {
        const { context, page } = await open(browser, { at: state.at, stored: stateWith(state.wins || SAMPLE_WINS), context: { reducedMotion: "reduce" } });
        try {
          await state.prepare(page);
          await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
          for (const size of [28, 33, 40, 47, 53]) {
            await setTextSize(page, size);
            for (const width of [320, 390, 430]) {
              await page.setViewportSize({ width, height: 844 });
              await page.waitForTimeout(60);
              const result = await page.evaluate(measureOverflow);
              const where = `${name} at ${width} wide, ${size}px text`;
              if (result.scrollWidth > result.innerWidth) problems.push(`${where}: page is ${result.scrollWidth} wide in a ${result.innerWidth} window. Sticking out: ${result.culprits.join("; ") || "(not found)"}`);
              else if (result.culprits.length) problems.push(`${where}: clipped at the edge: ${result.culprits.join("; ")}`);
            }
          }
        } finally {
          await context.close();
        }
      }
      assert.deepEqual(problems, [], `clipped or overflowing at accessibility text sizes:\n${problems.join("\n")}`);
    });

    test("22b. form fields never go under 16 px, even at the iPhone's smallest text size", async () => {
      // The smallest Text Size setting gives a 14 px root. A field under 16 px makes Safari zoom the page on a tap.
      const { context, page } = await open(browser, { at: QUIET, stored: stateWith(SAMPLE_WINS) });
      try {
        await page.locator("[data-add-year]").click();
        await page.waitForSelector("#winform");
        for (const size of [14, 15, 16, TEXT_DEFAULT]) {
          await setTextSize(page, size);
          const fields = await page.$$eval("input:not([type=checkbox]):not([type=file]), select, textarea", (found) => found.map((field) => `${field.name || field.id}: ${getComputedStyle(field).fontSize}`));
          assert.ok(fields.length >= 5, "the win form's fields were measured, hidden ones included");
          assert.deepEqual(fields.filter((line) => parseFloat(line.split(": ")[1]) < 16), [], `fields under 16 px with a ${size} px root`);
        }
      } finally {
        await context.close();
      }
    });

    test("22c. no sideways scroll at 1024, 1280 and 1440 wide, in normal, live and form-open states, light and dark", async () => {
      const problems = [];
      for (const [name, state] of Object.entries(STATES).filter(([key]) => ["normal", "live", "form open"].includes(key))) {
        const { context, page } = await open(browser, { at: state.at, stored: stateWith(state.wins || SAMPLE_WINS), context: { reducedMotion: "reduce", viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 } });
        try {
          await state.prepare(page);
          await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
          await setTextSize(page, TEXT_DEFAULT);
          for (const scheme of ["light", "dark"]) {
            await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
            for (const width of [1024, 1280, 1440]) {
              await page.setViewportSize({ width, height: 900 });
              await page.waitForTimeout(80);
              const result = await page.evaluate(measureOverflow);
              const where = `${name} at ${width} wide, ${scheme}`;
              if (result.scrollWidth > result.innerWidth) problems.push(`${where}: page is ${result.scrollWidth} wide in a ${result.innerWidth} window. Sticking out: ${result.culprits.join("; ") || "(not found)"}`);
              else if (result.culprits.length) problems.push(`${where}: clipped at the edge: ${result.culprits.join("; ")}`);
              assert.equal(await page.locator("h1").count(), 1);
            }
          }
        } finally {
          await context.close();
        }
      }
      assert.deepEqual(problems, [], `sideways overflow on a wide screen:\n${problems.join("\n")}`);
    });

    // 23 ---------------------------------------------------------------------
    test("23. Open the desk on a computer: the desk's own address, and one way to send it to herself", async () => {
      // Runs in the page before its scripts. `sheet` is whether this phone has a share sheet.
      const phone = (sheet) => {
        window.__shared = [];
        window.__taps = [];
        Object.defineProperty(navigator, "share", {
          configurable: true,
          value: sheet
            ? async (data) => {
              window.__shared.push({ keys: Object.keys(data).sort(), title: data.title, url: data.url });
              if (window.__cancelShare) throw new DOMException("Share canceled", "AbortError");
              if (window.__failShare) throw new DOMException("Not allowed", "NotAllowedError");
            }
            : undefined,
        });
        window.__copied = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value) => { window.__copied.push(value); } } });
        // Runs after the page's own handler: was the link left to open its email? Either way
        // the email itself is not opened here; there is no mail program in a test browser.
        window.addEventListener("click", (event) => {
          if (!event.target.closest) return;
          if (event.target.closest("#computer-mail")) {
            window.__taps.push(event.defaultPrevented ? "nothing" : "email, from the link beside the button");
            event.preventDefault();
          }
          if (!event.target.closest("[data-send]")) return;
          window.__taps.push(event.defaultPrevented ? "share sheet" : "email");
          event.preventDefault();
        });
      };
      // She arrives on a link that carries a starter win and a preview moment. Neither may travel.
      const starter = Buffer.from(JSON.stringify({ w: [["Concert tickets at the arena", "now", "2026-12-18"]] })).toString("base64url");
      const shown = `127.0.0.1:${PORT}/contest-desk`;
      const fold = "#setup details#computer";
      const privateWords = /starter|at=|[?#]|Concert|arena|2026-12-18/;

      const sheet = await open(browser, { at: QUIET, hash: `#starter=${starter}`, init: [phone, true] });
      try {
        const { page, log } = sheet;
        assert.equal(await winRows(page).count(), 1, "the starter win is on this phone");
        // Where it is, and what it says.
        assert.deepEqual(await page.$$eval("#setup details", (folds) => folds.map((el) => el.querySelector("summary").textContent.trim())).then((titles) => titles.slice(0, 2)), ["Put the desk on your Home Screen", "Open the desk on a computer"], "the fold comes straight after the Home Screen one");
        const send = page.locator("#computer-send");
        assert.equal(await send.isVisible(), false, "folded away until she opens it");
        await page.locator(`${fold} summary`).click();
        const words = await text(page, fold);
        assert.match(words, /The desk works on a home computer too\. The computer shows the schedule, the board and the numbers\. Your wins stay on your phone\./);
        assert.deepEqual(await page.$$eval(`${fold} ol > li`, (steps) => steps.map((li) => li.textContent.replace(/\s+/g, " ").trim())), [
          "On your phone, tap Send it to my computer, just below these steps.",
          "Choose Mail or your email app, type your own address, and send it.",
          "On the computer, open that email and click the link.",
          "To find it again, keep that email, or bookmark the page: hold Ctrl and press D on Windows, or hold Command and press D on a Mac.",
        ], "her steps, as a numbered list");
        assert.match(words, /Or type this in the bar at the very top of the browser, all small letters, no spaces, no www:/);
        assert.match(words, /Your wins list lives on your phone\. The computer keeps its own separate list, so add wins on the phone\./, "the honest line");
        assert.doesNotMatch(words, /!/, "no exclamation marks");
        assert.equal(shown, shown.toLowerCase(), "the address really is all small letters");
        assert.doesNotMatch(shown, /www\./);

        // The address: this copy's own, as text to read and select, with nothing of hers in it.
        assert.equal(await text(page, "#computer-address"), shown);
        assert.equal(await page.locator("#computer-address a").count(), 0, "it is text to read and type, not a link");
        assert.doesNotMatch(await text(page, "#computer-address"), privateWords);
        assert.equal(await page.locator("#computer-copy").getAttribute("data-copy"), BASE, "Copy gives the whole address, ready to paste");
        assert.equal(await page.locator("#computer-copy").evaluate((el) => el.tagName), "BUTTON");
        await page.locator("#computer-copy").click();
        await page.waitForFunction(() => window.__copied.length === 1);
        assert.deepEqual(await page.evaluate(() => window.__copied), [BASE], "and what lands on the clipboard is the address and nothing else");
        assert.doesNotMatch((await page.evaluate(() => window.__copied[0])).replace(/^https?:/, ""), privateWords);

        // The other two ways are in plain sight beside the button from the start, not kept
        // back until the share sheet has let her down.
        const mailLink = page.locator("#computer-mail");
        assert.equal(await mailLink.isVisible(), true, "the email link is shown alongside the button");
        assert.equal(squash(await mailLink.textContent()), "Email it to myself instead");
        assert.equal(await mailLink.getAttribute("href"), MAILTO, "the same email, to nobody");
        assert.equal(await mailLink.getAttribute("target"), null);
        assert.equal(await page.locator("#computer-copy").isVisible(), true);
        assert.equal(await page.locator("#computer-address").isVisible(), true);
        const order = await page.$$eval(`${fold} [id]`, (els) => els.map((el) => el.id));
        assert.deepEqual(order, ["computer-send", "computer-note", "computer-mail-line", "computer-mail", "computer-address", "computer-copy"]);

        // One action. Under it sits an email to nobody, for a phone with no share sheet.
        assert.equal(squash(await send.textContent()), "Send it to my computer");
        assert.equal(await page.locator(`${fold} [data-send]`).count(), 1);
        assert.equal(await page.locator("[data-send]").count(), 1, "offered here and nowhere else");
        assert.equal(await send.getAttribute("href"), MAILTO);
        const mail = new URL(await send.getAttribute("href"));
        assert.equal(mail.pathname, "", "no recipient: she chooses who it goes to");
        assert.deepEqual([...mail.searchParams.keys()], ["subject", "body"], "no cc, no bcc, nothing else");
        assert.equal(mail.searchParams.get("subject"), "Contest Desk");
        assert.equal(mail.searchParams.get("body"), BASE, "the body is the address and only the address");
        assert.equal(await send.getAttribute("target"), null);

        // With a share sheet, her tap goes to it: a title and the address, and nothing else.
        const before = log.requests.length;
        const navigations = log.navigations.length;
        await send.click();
        await page.waitForFunction(() => window.__shared.length === 1);
        assert.deepEqual(await page.evaluate(() => window.__shared[0]), { keys: ["title", "url"], title: "Contest Desk", url: BASE }, "no text, no files: not her wins, not the starter");
        assert.deepEqual(await page.evaluate(() => window.__taps), ["share sheet"], "and the email is not opened as well");
        assert.equal(await text(page, "#computer-note"), "");

        // Closing the share sheet says nothing.
        await page.evaluate(() => {
          window.__cancelShare = true;
        });
        await send.click();
        await page.waitForFunction(() => window.__shared.length === 2);
        await page.waitForTimeout(200);
        assert.equal(await text(page, "#computer-note"), "", "a cancelled share is not an error");

        // A share the phone refuses is said in words, with the address to type, and the next tap emails instead.
        await page.evaluate(() => {
          window.__cancelShare = false;
          window.__failShare = true;
        });
        await send.click();
        await page.waitForFunction(() => document.getElementById("computer-note").textContent.length > 0);
        assert.equal(await text(page, "#computer-note"), `That did not go through. Tap Email it to myself instead, or type ${shown} into the computer's browser.`);
        assert.equal(await page.locator("#computer-note").getAttribute("role"), "status");
        await send.click();
        await page.waitForTimeout(200);
        assert.equal(await page.evaluate(() => window.__shared.length), 3, "the share sheet is not tried again");
        assert.deepEqual(await page.evaluate(() => window.__taps), ["share sheet", "share sheet", "share sheet", "email"]);
        assert.match(await text(page, "#computer-note"), /An email with the link in it should open\. Address it to yourself and send it\./);
        // The link beside the button is an ordinary link: the page does nothing with the tap.
        await mailLink.click();
        assert.equal(await page.evaluate(() => window.__taps.at(-1)), "email, from the link beside the button");
        assert.equal(await page.evaluate(() => window.__shared.length), 3, "it never opens the share sheet");

        // Nothing went anywhere by itself, and her list is as it was.
        assert.equal(log.navigations.length, navigations, "the desk stays on screen");
        assert.deepEqual(log.requests.slice(before).map((r) => r.url), [], "no request of any kind");
        assert.equal((await stored(page)).wins.length, 1);
        for (const said of [await send.getAttribute("href"), await mailLink.getAttribute("href"), await text(page, "#computer-note"), await text(page, fold), JSON.stringify(await page.evaluate(() => window.__shared)), JSON.stringify(await page.evaluate(() => window.__copied))]) {
          assert.doesNotMatch(decodeURIComponent(said).replace(/mailto:\?subject=/, "").replace(/&body=/, ""), /starter|at=|#|Concert|arena|2026-12-18/, "nothing of hers is in what is sent or said");
        }

        // Big enough to tap, and it fits a small phone at the largest ordinary text size.
        await setTextSize(page, TEXT_DEFAULT);
        for (const selector of ["#computer-send", "#computer-mail", "#computer-copy", `${fold} summary`]) {
          const box = await page.locator(selector).boundingBox();
          assert.ok(box.height >= MIN_TAP, `${selector} is ${box.height} px high`);
        }
        for (const size of [TEXT_DEFAULT, TEXT_LARGEST]) {
          await setTextSize(page, size);
          await page.setViewportSize({ width: 320, height: 844 });
          await page.waitForTimeout(60);
          const result = await page.evaluate(measureOverflow);
          assert.ok(result.scrollWidth <= result.innerWidth && result.culprits.length === 0, `at 320 wide and ${size}px text: ${result.scrollWidth} wide, sticking out: ${result.culprits.join("; ")}`);
        }
        assert.deepEqual(log.page, []);
        assert.deepEqual(log.console, []);
        assert.deepEqual(log.dialogs, []);
      } finally {
        await sheet.context.close();
      }

      // A phone or a computer with no share sheet: the link's own email opens, and the page says what to expect.
      const plain = await open(browser, { at: QUIET, hash: `#starter=${starter}`, init: [phone, false] });
      try {
        const { page, log } = plain;
        await page.locator(`${fold} summary`).click();
        await page.locator("#computer-send").click();
        await page.waitForFunction(() => window.__taps.length === 1);
        assert.deepEqual(await page.evaluate(() => window.__taps), ["email"], "the email link is left to do its work");
        assert.equal(await page.locator("#computer-mail").isVisible(), false, "the button is already the email here, so it is not offered twice");
        assert.equal(await page.locator("#computer-copy").isVisible(), true, "the address and Copy are there all the same");
        assert.equal(await text(page, "#computer-note"), `An email with the link in it should open. Address it to yourself and send it. If nothing opened, type ${shown} into the computer's browser.`);
        assert.deepEqual(log.page, []);
      } finally {
        await plain.context.close();
      }

      // The same desk on another host and path gives that host's address, not this one's.
      const elsewhere = await browser.newContext({ ...IPHONE, serviceWorkers: "block" });
      try {
        await elsewhere.route("**/board.json*", (route) => route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify(FIXTURE) }));
        const page = await elsewhere.newPage();
        await page.goto(`http://localhost:${PORT}/contest-desk/index.html?at=${encodeURIComponent(QUIET)}#starter=${starter}`);
        await boardDrawn(page);
        assert.equal(await text(page, "#computer-address"), `localhost:${PORT}/contest-desk`);
        assert.equal(await page.locator("#computer-copy").getAttribute("data-copy"), `http://localhost:${PORT}/contest-desk/`);
        assert.equal(await page.locator("#computer-send").getAttribute("href"), `mailto:?subject=Contest%20Desk&body=${encodeURIComponent(`http://localhost:${PORT}/contest-desk/`)}`);
        assert.equal(await page.locator("#computer-mail").getAttribute("href"), await page.locator("#computer-send").getAttribute("href"));
      } finally {
        await elsewhere.close();
      }
      // The starter link works because the manifest names no start page: the icon opens the
      // address it was added from. That is also why the address above is worked out afresh.
      const manifest = JSON.parse(readFileSync(join(SITE, "manifest.webmanifest"), "utf8"));
      assert.equal("start_url" in manifest, false, "manifest.webmanifest must not set start_url");
    });

    // 24 ---------------------------------------------------------------------
    const standaloneIs = (value) => Object.defineProperty(navigator, "standalone", { configurable: true, value });
    const COMPUTER = { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 };
    const UA = {
      macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
      macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
      windowsEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
      windowsFirefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0",
    };

    test("24a. an empty list is only called nothing-holding-you-back in the copy that holds her list", async () => {
      const warm = "You have no wins listed, so nothing is making you wait.";
      const here = "You have no wins listed here, so nothing is making you wait. If you keep your wins under the Home Screen icon, open Contest Desk from there.";
      const elsewhere = "No wins are listed on this computer. If your list is on your phone, the phone is the one to trust.";
      const cases = [
        ["her iPhone, opened from the Home Screen", {}, true, warm],
        ["her iPhone, in a Safari tab", {}, false, here],
        ["Safari on a Mac", { ...COMPUTER, userAgent: UA.macSafari }, false, elsewhere],
        ["Chrome on a Mac", { ...COMPUTER, userAgent: UA.macChrome }, undefined, elsewhere],
        ["Edge on Windows", { ...COMPUTER, userAgent: UA.windowsEdge }, undefined, elsewhere],
        ["Firefox on Windows", { ...COMPUTER, userAgent: UA.windowsFirefox }, undefined, elsewhere],
      ];
      for (const [where, extra, value, expected] of cases) {
        const { context, page, log } = await open(browser, { at: QUIET, init: [standaloneIs, value], context: extra });
        try {
          assert.equal(await headline(page), "Clear to win.", where);
          const today = await text(page, "#today-body");
          assert.ok(today.includes(expected), `${where}: Today says "${today.slice(0, 200)}"`);
          for (const other of [warm, here, elsewhere].filter((words) => words !== expected)) assert.ok(!today.includes(other), `${where}: only one of the three`);
          if (expected === elsewhere) assert.doesNotMatch(today, /nothing is (holding you back|making you wait)/i, `${where}: an empty copy on a computer does not answer for her list`);
          assert.doesNotMatch(today, /!/);
          // The moment a win is logged here, this copy has a list of its own and speaks for it.
          await page.locator("[data-add]").click();
          await page.locator('#winform [name="prize"]').fill("Movie passes");
          await page.locator('#winform [name="date"]').fill("2026-09-01");
          await page.locator('#winform [name="value"]').fill("40");
          await page.locator("#winform button[type=submit]").click();
          await page.waitForFunction(() => /Nothing in your wins list is holding you back\./.test(document.getElementById("today-body").textContent));
          const after = await text(page, "#today-body");
          for (const words of [warm, here, elsewhere]) assert.ok(!after.includes(words), `${where}: with a win logged the empty-list words are gone`);
          assert.deepEqual(log.page, []);
        } finally {
          await context.close();
        }
      }
      // The starter link is how the list normally starts on her phone, so the first open is not empty at all.
      const starter = Buffer.from(JSON.stringify({ w: [["Concert tickets at the arena", "now", "2026-12-18"]] })).toString("base64url");
      const first = await open(browser, { at: QUIET, hash: `#starter=${starter}`, init: [standaloneIs, true] });
      try {
        const today = await text(first.page, "#today-body");
        for (const words of [warm, here, elsewhere]) assert.ok(!today.includes(words));
      } finally {
        await first.context.close();
      }
    });

    test("24b. the Home Screen steps say to leave Open as Web App switched on", async () => {
      const { context, page } = await open(browser, { at: QUIET });
      try {
        const fold = page.locator("#setup details").first();
        assert.equal(squash(await fold.locator("summary").textContent()), "Put the desk on your Home Screen");
        await fold.locator("summary").click();
        const steps = await fold.locator("ol > li").evaluateAll((items) => items.map((li) => li.textContent.replace(/\s+/g, " ").trim()));
        assert.equal(steps.length, 5);
        assert.equal(steps[0], "Open this page in Safari, the blue compass. You are probably there already.");
        assert.equal(steps[1], "Tap the Share button, a square with an arrow pointing up. It is usually at the bottom of the screen. If you do not see it, tap the three dots, then Share. If the bar at the bottom has shrunk, tap it once and the buttons come back.");
        assert.match(squash(await fold.textContent()), /Tap Add\. If you already added wins in Safari, tap Save a copy there first\. Then open the desk from its icon and tap Bring back a copy\. From then on, open the desk from its icon\./, "what to do with wins already added in Safari, straight after the steps");
        assert.equal(steps[2], "Scroll down the list and tap Add to Home Screen. If it is not in the list, tap Edit Actions at the bottom and add it.");
        assert.equal(steps[3], "If you see Open as Web App, leave it switched on.");
        assert.equal(steps[4], "Tap Add.");
        await setTextSize(page, TEXT_LARGEST);
        await page.setViewportSize({ width: 320, height: 844 });
        await page.waitForTimeout(60);
        const result = await page.evaluate(measureOverflow);
        assert.ok(result.scrollWidth <= result.innerWidth && result.culprits.length === 0, `at 320 wide: ${result.culprits.join("; ")}`);
      } finally {
        await context.close();
      }
    });

    test("24c. the desk asks the browser to keep her list, once, and nothing depends on the answer", async () => {
      // Each stands in for navigator.storage before the page's scripts run.
      const storageIs = (kind) => {
        window.__asked = 0;
        const persist = {
          granted: async () => { window.__asked += 1; return true; },
          declined: async () => { window.__asked += 1; return false; },
          rejects: () => { window.__asked += 1; return Promise.reject(new DOMException("No.", "NotAllowedError")); },
          throws: () => { window.__asked += 1; throw new TypeError("persist is not available"); },
          "not a promise": () => { window.__asked += 1; return undefined; },
        }[kind];
        const value = kind === "no storage" ? undefined : kind === "no persist" ? {} : { persist };
        Object.defineProperty(navigator, "storage", { configurable: true, value });
      };
      const seen = {};
      for (const kind of ["granted", "declined", "rejects", "throws", "not a promise", "no persist", "no storage"]) {
        const { context, page, log } = await open(browser, { at: QUIET, stored: stateWith(SAMPLE_WINS), init: [storageIs, kind] });
        try {
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(300); // long enough for a rejected promise to be reported, if it were going to be
          const asked = await page.evaluate(() => window.__asked);
          assert.equal(asked, ["no persist", "no storage"].includes(kind) ? 0 : 1, `${kind}: asked once at the start, and not again`);
          assert.deepEqual(log.page, [], `${kind}: no error reaches the page`);
          assert.deepEqual(log.console, [], `${kind}: nothing in the console`);
          assert.deepEqual(log.dialogs, [], `${kind}: no question is put to her`);
          assert.deepEqual(log.failed, []);
          assert.deepEqual(offOrigin(log), [], `${kind}: nothing leaves this origin`);
          seen[kind] = {
            requests: [...new Set(log.requests.map((r) => `${r.method} ${r.url.replace(/\?.*$/, "")}`))].sort(),
            headline: await headline(page),
            wins: await winRows(page).count(),
            notices: (await text(page, "#notices")).replace(/Preview\..*?Pacific time\./, ""),
            saved: (await stored(page)).wins.length,
          };
          // A minute of the clock later it has still been asked only once.
          await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
          await page.waitForTimeout(1200);
          assert.equal(await page.evaluate(() => window.__asked), asked, `${kind}: never asked again`);
        } finally {
          await context.close();
        }
      }
      // Whatever the answer, the page made the same requests and looks the same.
      for (const kind of Object.keys(seen)) assert.deepEqual(seen[kind], seen["no storage"], `${kind} is no different from a browser that cannot be asked`);
      assert.equal(seen.granted.wins, SAMPLE_WINS.length);
      // Firefox would put a question to her before answering, so there it is not asked at all.
      const firefox = await open(browser, { at: QUIET, init: [storageIs, "granted"], context: { ...COMPUTER, userAgent: UA.windowsFirefox } });
      try {
        await firefox.page.waitForLoadState("networkidle");
        assert.equal(await firefox.page.evaluate(() => window.__asked), 0, "Firefox is never asked");
        assert.deepEqual(firefox.log.page, []);
      } finally {
        await firefox.context.close();
      }
    });

    // extra ------------------------------------------------------------------
    test("14. the personal checkbox is remembered and clears its reminder", async () => {
      const { context, page, log } = await open(browser, { at: QUIET });
      try {
        assert.match(await text(page, "#today-body"), /Still to do: see how to register for the cash contest\./i);
        const box = page.locator('[data-check="cash"]');
        assert.equal(await box.isChecked(), false);
        // Tap the words, as she would, not the little box.
        await page.locator("label").filter({ has: box }).click();
        assert.equal(await box.isChecked(), true);
        assert.doesNotMatch(await text(page, "#today-body"), /Still to do/i);
        assert.deepEqual((await stored(page)).checks, { cash: true });
        await page.reload();
        await boardDrawn(page);
        assert.equal(await page.locator('[data-check="cash"]').isChecked(), true, "still ticked after a reload");
        assert.doesNotMatch(await text(page, "#today-body"), /Still to do/i);
        assert.deepEqual(log.page, []);
      } finally {
        await context.close();
      }
    });

    test("15. a form she is filling in is not wiped when the clock or the board redraws the page", async () => {
      // Five seconds before a live window starts, with the form open.
      const { context, page, log } = await open(browser, { at: "2027-01-12T07:54:55-08:00" });
      try {
        await page.locator("[data-add]").click();
        await fillForm(page, { prize: "Concert tickets", value: "80" });
        await page.locator('#winform [name="value"]').focus();
        await page.waitForSelector("#today.is-live", { timeout: 9000 });
        assert.equal(await page.locator('#winform [name="prize"]').inputValue(), "Concert tickets", "what she typed is still there");
        assert.equal(await page.evaluate(() => document.activeElement?.name), "value", "and her cursor is where she left it");
        // Coming back to the tab refetches the board; the form must survive that too.
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await page.waitForTimeout(400);
        assert.equal(await page.locator('#winform [name="prize"]').inputValue(), "Concert tickets");
        assert.equal(await page.evaluate(() => document.activeElement?.name), "value");
        await submitForm(page);
        await page.waitForSelector("#winform", { state: "detached" });
        assert.equal(await winRows(page).count(), 1);
        assert.deepEqual(log.page, []);
      } finally {
        await context.close();
      }
    });
  });
}

// ---- small things used above ------------------------------------------------

function squashText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/** For a colour-contrast finding, the measured numbers. */
function contrastOf(node) {
  const data = [...(node.any || []), ...(node.all || [])].map((check) => check.data).find((d) => d && d.contrastRatio);
  return data ? `[ratio ${data.contrastRatio}, wants ${data.expectedContrastRatio}, ${data.fgColor} on ${data.bgColor}, ${data.fontSize}]` : "";
}
