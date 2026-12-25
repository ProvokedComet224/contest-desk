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
// service worker blocked so the frozen board can be handed to them. Checks 1, 2a, 3 and 3b
// use the real site/board.json and the real service worker, and take what to expect from
// that file.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { startServer } from "../../scripts/serve.mjs";

const PORT = 4403;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE = `${ORIGIN}/contest-desk/`;
const KEY = "contest-desk";
const SITE = fileURLToPath(new URL("../../site/", import.meta.url));
const AXE = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/board.json", import.meta.url), "utf8"));
const REAL = JSON.parse(readFileSync(join(SITE, "board.json"), "utf8"));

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

const stateWith = (wins = [], extra = {}) => ({ v: 1, wins, checks: {}, gifts: [], board: null, boardSavedAt: null, ...extra });

const win = (id, prize, station, date, value, extra = {}) => ({ id, prize, station, date, year: null, value, confirm: false, ...extra });

const urlFor = ({ at, hash = "" } = {}) => `${BASE}${at ? `?at=${encodeURIComponent(at)}` : ""}${hash}`;

const squash = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * Open the desk in a fresh iPhone-like context and wait until the board has drawn.
 *   at       preview moment (ISO), sent as ?at=
 *   hash     "#gift=..." or ""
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

/** A board entry is in the page, so board.json has loaded and drawn. */
async function boardDrawn(page) {
  await page.waitForSelector('#board-body [id^="c-"]', { state: "attached" });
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

/** Every link in the page that is not a web address or an in-page jump: the ones that can reach a phone. */
const phoneLinks = (page) => page.$$eval("a[href], area[href]", (links) => links.map((a) => a.getAttribute("href").trim()).filter((href) => !href.startsWith("#") && !/^https:\/\//i.test(href)));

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
  const nodes = new Set(document.querySelectorAll('button, summary, a[data-jump], a[href^="tel:"], a[href^="sms:"]'));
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

// ---- one server for the whole file ----------------------------------------

let server;
let siteDown = false; // check 3b flips this; the checks in this file run one at a time
before(async () => {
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
    // The static page has no form at all, and nothing with an action.
    const html = readFileSync(join(SITE, "index.html"), "utf8");
    assert.ok(!/\saction\s*=/.test(html), "index.html has an action attribute");
    assert.ok(!/<form/i.test(html), "index.html has a static form");
    assert.ok(!/sms:[^"']*(\?|&|;|body)/i.test(html + readFileSync(join(SITE, "js", "app.js"), "utf8")), "an sms: link carries a body");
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
        assert.ok(expected.length > 0, "site/board.json has contests");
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
        await boardDrawn(page);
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

        // Copy number, everywhere it is offered.
        const copies = page.locator("[data-copy]");
        const copyCount = await copies.count();
        assert.ok(copyCount >= 1, "a Copy number button exists");
        for (let i = 0; i < copyCount; i += 1) await copies.nth(i).click();
        // Open every fold.
        const folds = page.locator("summary");
        for (let i = 0; i < (await folds.count()); i += 1) await folds.nth(i).click();
        assert.ok((await page.locator("details:not([open])").count()) <= 1, "folds open on a tap (the one that starts open toggles shut)");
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

        await page.waitForTimeout(300);
        assert.deepEqual(offOrigin(log), [], "requests that left this origin");
        const methods = [...new Set(log.requests.map((r) => r.method))];
        assert.deepEqual(methods, ["GET"], "only GET requests are ever made");
        const fetched = log.requests.filter((r) => /board\.json/.test(r.url));
        assert.ok(fetched.length >= 1, "board.json was fetched");
        assert.deepEqual(log.dialogs, []);
        assert.deepEqual(log.page, []);

        // Every outside link is https, opens only when she taps it, and nothing is prefetched.
        const outside = await page.$$eval("a[href]", (links) => links.map((a) => a.getAttribute("href")).filter((href) => !href.startsWith("#") && !/^(tel|sms):/.test(href)));
        for (const href of outside) assert.match(href, /^https:\/\/[^\s"'<>]+$/, `outside link ${href} must be https`);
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
        assert.ok((await text(page, "#dial-body")).includes(dial.show), `the dial number ${dial.show} is there offline`);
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
        { checks: { cash: true }, gifts: ["gift-0-2026-01-01"], futureThing: { keep: ["this", 1] } },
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
        assert.deepEqual(now.gifts, ["gift-0-2026-01-01"]);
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
      const newer = { ...stateWith([win("w-1", "Concert tickets", "now", "2026-11-02", 80)]), v: 2, shinyNewField: true };
      const a = await open(browser, { at: QUIET, stored: newer });
      try {
        assert.equal(await winRows(a.page).count(), 1, "wins from a newer version are still listed");
        const now = await stored(a.page);
        assert.equal(now.shinyNewField, true);
        assert.equal(now.wins.length, 1);
        assert.deepEqual(a.log.page, []);
      } finally {
        await a.context.close();
      }
      // Unreadable text in the key: the page must still open, and must not overwrite it with an empty list.
      const b = await open(browser, { at: QUIET, stored: "{not json" });
      try {
        assert.deepEqual(b.log.page, []);
        assert.equal(await headline(b.page), "Clear to win.");
        assert.equal(await b.page.evaluate((key) => window.localStorage.getItem(key), KEY), "{not json", "damaged storage is left for a person to recover");
        assert.match(await text(b.page, "#notices"), /not saving/i, "and the page says it is not saving");
      } finally {
        await b.context.close();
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
        assert.equal(await headline(page), "Add a prize value.");
        assert.equal(await page.locator("#today").getAttribute("data-state"), "needs-value");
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
        [[win("w", "Concert tickets", "knci", "2026-08-31", 500)], "On hold until February 28, 2027.", "$500 is 6 months, clamped"],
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
    });

    // 7 ----------------------------------------------------------------------
    test("7a. wins: add, add by year, edit, remove in two taps, validation, totals", async () => {
      const { context, page, log } = await open(browser, { at: QUIET });
      try {
        assert.equal(await winRows(page).count(), 0);
        assert.match(await text(page, "#wins-body"), /About 30 Disneyland tickets and a stack of concert tickets/);
        assert.match(await text(page, "#wins-body"), /\$600/, "the $600 sentence");
        assert.match(await text(page, "#wins-body"), /1099/);

        // Validation: nothing is saved until it is right, and the reason is said.
        await page.locator("[data-add]").click();
        assert.equal(await page.locator('#winform [name="date"]').inputValue(), "2026-12-24", "the date starts at today, Pacific");
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /what you won/i, "empty prize");
        assert.equal(await page.evaluate(() => document.activeElement?.name), "prize", "focus goes to the field that is wrong");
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
        assert.equal(await page.locator('#winform [name="date"]').isVisible(), false, "the date field is hidden");
        await fillForm(page, { prize: "Movie passes", year: "2031" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /year/i, "a year in the future is refused");
        await fillForm(page, { year: "19" });
        await submitForm(page);
        assert.match(await text(page, "#form-error"), /year/i, "a two-digit year is refused");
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
        assert.match(rows[2], /No value yet/i);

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
        assert.match((await winTexts(page))[2], /Sometime in 2019/, "ticking it again keeps the year");

        // Year total: $80 + $120 in 2026; the 2019 win is not in it.
        const body = await text(page, "#wins-body");
        assert.match(body, /\$200\b/, "this year's total");
        assert.match(body, /in 2026, across 2 wins/);
        assert.match(body, /Form 1099 when a calendar year's prizes total \$600 or more/);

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
        await page.waitForFunction(() => /copied|not available/i.test(document.getElementById("wins-note").textContent));
        assert.match(await text(page, "#wins-note"), /copied/i, "the page says the list is copied");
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
        assert.deepEqual(Object.keys(exported).sort(), ["app", "exported", "v", "wins"], "and nothing else from storage");
        assert.match(await text(first.page, "#wins-note"), /contest-desk-wins-2026-12-24\.json/);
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
        assert.match(await text(page, "#wins-note"), /Brought in 3 wins/);
        const rows = await winTexts(page);
        assert.match(rows[0], /Concert tickets for two/);
        assert.match(rows[0], /\$250/);
        assert.match(rows[1], /Movie passes/);
        assert.match(rows[2], /Theme park day passes/);
        assert.deepEqual((await stored(page)).wins, SAMPLE_WINS, "the imported list is the exported list");
        assert.equal(await headline(page), "On hold until March 10, 2027.", "the imported wins drive Today at once");

        await page.locator("#import-file").setInputFiles(file);
        await page.waitForFunction(() => /already here/i.test(document.getElementById("wins-note").textContent));
        assert.equal(await winRows(page).count(), 3, "importing the same file again adds nothing");
        assert.equal((await stored(page)).wins.length, 3);

        // The same wins with different ids (a list retyped on another phone) are still recognised.
        const retyped = { ...exported, wins: exported.wins.map((w, i) => ({ ...w, id: `other-${i}` })) };
        await page.locator("#import-file").setInputFiles({ name: "retyped.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(retyped)) });
        await page.waitForFunction(() => /already here/i.test(document.getElementById("wins-note").textContent));
        assert.equal(await winRows(page).count(), 3);

        // A file that is not a backup is refused in words, and changes nothing.
        await page.locator("#import-file").setInputFiles({ name: "holiday.json", mimeType: "application/json", buffer: Buffer.from("not a backup") });
        await page.waitForFunction(() => /not a Contest Desk backup/i.test(document.getElementById("wins-note").textContent));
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
        await fresh.page.waitForFunction(() => /Brought in/i.test(document.getElementById("wins-note").textContent));
        const note = await text(fresh.page, "#wins-note");
        assert.equal(await winRows(fresh.page).count(), 4, `a new phone should get all 4 wins from the backup; the page says "${note}"`);
        // Importing the same backup again still adds nothing.
        await fresh.page.locator("#import-file").setInputFiles({ name: "again.json", mimeType: "application/json", buffer: Buffer.from(backup) });
        await fresh.page.waitForFunction(() => /already here/i.test(document.getElementById("wins-note").textContent));
        assert.equal(await winRows(fresh.page).count(), 4);
      } finally {
        await fresh.context.close();
      }
    });

    // 8 ----------------------------------------------------------------------
    test("8. a gift link adds its win once, flagged to confirm, and never again", async () => {
      const gift = Buffer.from(JSON.stringify({ w: [["Concert tickets at the arena", "now", "2026-12-18"]] })).toString("base64url");
      const hash = `#gift=${gift}`;
      const { context, page, log } = await open(browser, { at: QUIET, hash });
      try {
        let rows = await winTexts(page);
        assert.equal(rows.length, 1, "the gifted win is listed once");
        assert.match(rows[0], /Concert tickets at the arena/);
        assert.match(rows[0], /Now 100\.5/);
        assert.match(rows[0], /Dec 18, 2026/);
        assert.match(rows[0], /confirm/i, "flagged to confirm");
        let now = await stored(page);
        assert.equal(now.wins.length, 1);
        assert.equal(now.wins[0].confirm, true);
        assert.equal(now.wins[0].value, null, "no value is invented for it");
        assert.equal(await headline(page), "Add a prize value.");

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
        assert.match(rows[0], /\$150/, "her edit survives a reload of the gift link");

        // Remove it: it stays gone.
        await page.locator('#wins-body [id^="win-"] [data-remove]').click();
        await page.locator('#wins-body [id^="win-"] [data-remove]').click();
        assert.equal(await winRows(page).count(), 0);
        await page.reload();
        await boardDrawn(page);
        assert.equal(await winRows(page).count(), 0, "a removed gift does not come back");
        now = await stored(page);
        assert.equal(now.wins.length, 0);
        assert.equal(page.url(), address);
        assert.deepEqual(log.page, []);
        assert.deepEqual(log.dialogs, []);
        // The fragment never went to the server.
        assert.ok(log.requests.every((r) => !r.url.includes("gift")), "the gift never appears in a request");
      } finally {
        await context.close();
      }

      // Two wins in one link, with letters outside ASCII and a value, read as UTF-8.
      const two = Buffer.from(JSON.stringify({ w: [["Dinner for two?? at a café — chef’s table", "mix", "2026-10-03", 120], ["Movie passes", "knci", "2026-09-01"]] })).toString("base64url");
      assert.match(two, /[-_]/, "this link exercises the URL-safe alphabet");
      const pair = await open(browser, { at: QUIET, hash: `#today&gift=${two}` });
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

      // A damaged gift link is ignored quietly.
      const broken = await open(browser, { at: QUIET, hash: "#gift=%%%not-base64" });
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
          assert.ok(link.around.includes(`If ${station.name} read your name`), `${link.href} is labelled with its station: "${link.around}"`);
          assert.ok(link.around.includes(station.show), `${link.href} shows its number as text beside the link: "${link.around}"`);
        }
        assert.equal(await page.locator('#today-body a[href^="sms:"]').count(), 0, "a call window offers no text link in Today");
        assert.match(await text(page, "#today-body"), /until about 8:15 AM/);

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
    });

    test("9c. the page goes live by itself while she is looking at it", async () => {
      const { context, page, log } = await open(browser, { at: "2027-01-12T07:54:55-08:00" });
      try {
        assert.equal(await page.locator("#today.is-live").count(), 0, "not live five seconds early");
        await page.waitForSelector("#today.is-live", { timeout: 9000 });
        assert.equal(await page.locator('#today-body a[href^="tel:"]').count(), 3);
        assert.equal(await page.locator("h1").count(), 1);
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

    test("16. the greeting follows the Pacific clock, and Christmas morning says so", async () => {
      for (const [at, words] of [
        ["2026-12-25T07:30:00-08:00", "Merry Christmas, Mom."],
        ["2026-12-25T21:00:00-08:00", "Merry Christmas, Mom."],
        ["2026-12-26T07:30:00-08:00", "Good morning, Mom."],
        ["2026-12-26T12:00:00-08:00", "Good afternoon, Mom."],
        ["2026-12-26T17:00:00-08:00", "Good evening, Mom."],
        ["2026-12-26T02:00:00-08:00", "Good evening, Mom."],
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
            assert.match(notices, /This board may be out of date/, at);
            assert.match(notices, /Thursday, December 24 at 10:05 PM/, "and says when it was last checked");
          } else {
            assert.doesNotMatch(notices, /out of date/i, at);
          }
          assert.match(notices, /Preview/, "a previewed moment is marked as a preview");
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
    };

    test("12a. no sideways scroll at 320, 390 and 430 wide, in normal, live and form-open states, at the iPhone's default and largest text size", async () => {
      const problems = [];
      for (const [name, state] of Object.entries(STATES)) {
        const { context, page } = await open(browser, { at: state.at, stored: stateWith(SAMPLE_WINS), context: { reducedMotion: "reduce" } });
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
        const { context, page } = await open(browser, { at: state.at, stored: stateWith(SAMPLE_WINS), context: { reducedMotion: "reduce" } });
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
        const { context, page } = await open(browser, { at: state.at, stored: stateWith(SAMPLE_WINS), context: { reducedMotion: "reduce" } });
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

    // extra ------------------------------------------------------------------
    test("14. the personal checkbox is remembered and clears its reminder", async () => {
      const { context, page, log } = await open(browser, { at: QUIET });
      try {
        assert.match(await text(page, "#today-body"), /Still to do: register for the cash contest/i);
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
