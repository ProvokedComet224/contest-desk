// Takes screenshots of the desk for design review, and measures what a screenshot cannot show.
//
//   npm run shots                                   both sizes, both themes, into shots/
//   npm run shots -- --at=2027-01-12T08:00:00-08:00 --name=live
//   npm run shots -- --state=novalue --name=novalue      seed made-up wins before the page loads
//   npm run shots -- --state=seed --do=form --only=wins  tap Add a win, shoot one section
//   npm run shots -- --sizes=320x568 --scale=130         a small phone with large text
//   npm run shots -- --measure                           tap targets and sideways scroll, no pictures
//
// Options
//   --name=<label>     file prefix (default "desk")
//   --at=<ISO time>    preview another moment
//   --state=<preset>   empty | novalue | hold | seed | cash   (made-up prizes only, see STATES)
//   --do=<action>      form | formyear | edit | arm | fold | folds
//   --sizes=WxH,...    default 390x844,430x932
//   --themes=a,b       default light,dark
//   --scale=<percent>  root font size, to stand in for a larger iPhone text size
//   --only=a,b         only these sections (today,coming,dial,board,wins,cheat,setup,foot)
//   --full             also write the full-page picture
//   --measure          print tap targets under 48px and any sideways scroll; write no pictures
//   --engine=webkit    use Safari's engine instead of Chromium
//
// Screenshots go to shots/, which is git-ignored. Nothing here is ever real win data.

import { mkdirSync } from "node:fs";
import { chromium, webkit } from "playwright";
import { startServer } from "./serve.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [key, ...rest] = a.replace(/^--/, "").split("=");
  return [key, rest.length ? rest.join("=") : true];
}));
const port = Number(args.port) || 4410;
const name = args.name || "desk";
const query = args.at ? `?at=${encodeURIComponent(args.at)}` : "";
const sizes = String(args.sizes || "390x844,430x932").split(",").map((s) => s.split("x").map(Number));
const themes = String(args.themes || "light,dark").split(",");
const out = new URL("../shots/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const SECTIONS = { today: "#today", coming: "#coming", dial: "#dial", board: "#board", wins: "#wins", cheat: "#cheat", setup: "#setup", foot: "footer.foot" };
const SLICE = 1100;
const only = args.only ? String(args.only).split(",") : Object.keys(SECTIONS);

// Made-up wins for looking at each state. Never put a real win in this file.
const win = (id, prize, station, date, value, more = {}) => ({ id, prize, station, date, value, confirm: false, ...more });
const STATES = {
  empty: [],
  novalue: [win("a", "Concert tickets", "now", "2026-12-18", null, { confirm: true })],
  hold: [win("a", "Concert tickets", "now", "2026-11-01", 250)],
  seed: [
    win("a", "Concert tickets", "now", "2026-12-10", 250),
    win("b", "Theme park tickets", "mix", null, null, { year: 2024 }),
  ],
  cash: [
    win("a", "Weekend getaway", "now", "2026-12-10", 650),
    win("b", "Movie passes", "knci", "2026-11-20", 40),
  ],
};
const seed = args.state ? { v: 1, wins: STATES[args.state] ?? [], checks: {}, starters: [], board: null, boardSavedAt: null } : null;

async function act(page, action) {
  if (action === "form") await page.click("[data-add]");
  else if (action === "formyear") await page.click("[data-add-year]");
  else if (action === "edit") await page.click("[data-edit]");
  else if (action === "arm") await page.click("[data-remove]");
  else if (action === "fold") await page.click("#cheat summary");
  else if (action === "folds") await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
  await page.waitForTimeout(250);
}

// Everything she can tap, with its size. Targets under 48 CSS px in either direction are listed.
function measure() {
  const seen = [];
  const small = [];
  for (const el of document.querySelectorAll("a[href], button, summary, select, input:not([type=hidden]):not([type=file]), label.check")) {
    if (el.closest("[hidden]") || el.closest(".sr") || el.classList.contains("skip")) continue;
    // A checkbox is tapped through its label, which is measured on its own.
    if (el.matches("input[type=checkbox]") && el.closest("label")) continue;
    const box = el.getBoundingClientRect();
    if (!box.width && !box.height) continue;
    const text = (el.getAttribute("aria-label") || el.textContent || el.name || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
    seen.push(text);
    if (box.height < 48 || box.width < 44) small.push(`${Math.round(box.width)}x${Math.round(box.height)}  ${el.tagName.toLowerCase()}.${el.className || "-"}  "${text}"`);
  }
  const root = document.documentElement;
  const wide = [];
  if (root.scrollWidth > innerWidth) {
    for (const el of document.querySelectorAll("body *")) {
      const box = el.getBoundingClientRect();
      if (box.right > innerWidth + 0.5 && box.width > 0 && !el.closest("svg") && getComputedStyle(el).position !== "absolute") wide.push(`${el.tagName.toLowerCase()}.${el.className || "-"} right=${Math.round(box.right)}`);
    }
  }
  // How far the words and controls sit from the edges of each full-width colour band.
  const bands = [];
  for (const band of document.querySelectorAll("#dial, #wins, footer.foot, #today.is-live")) {
    const edge = band.getBoundingClientRect();
    const boxes = [];
    const walker = document.createTreeWalker(band, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent.trim() || node.parentElement.closest("[hidden], .sr, noscript")) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      boxes.push(...range.getClientRects());
    }
    for (const el of band.querySelectorAll("a[href], button, summary, select, input:not([type=file])")) {
      if (!el.closest("[hidden]")) boxes.push(el.getBoundingClientRect());
    }
    const seenBoxes = boxes.filter((b) => b.width && b.height);
    if (!seenBoxes.length) continue;
    bands.push({
      band: band.id || band.className,
      left: Math.round((Math.min(...seenBoxes.map((b) => b.left)) - edge.left) * 10) / 10,
      right: Math.round((edge.right - Math.max(...seenBoxes.map((b) => b.right))) * 10) / 10,
      top: Math.round((Math.min(...seenBoxes.map((b) => b.top)) - edge.top) * 10) / 10,
      bottom: Math.round((edge.bottom - Math.max(...seenBoxes.map((b) => b.bottom))) * 10) / 10,
    });
  }
  return { targets: seen.length, small, scrollWidth: root.scrollWidth, innerWidth, wide: wide.slice(0, 12), bands };
}

const server = await startServer(port);
const browser = await (args.engine === "webkit" ? webkit : chromium).launch();
const errors = [];
for (const [width, height] of sizes) {
  for (const scheme of themes) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme, isMobile: true, hasTouch: true, reducedMotion: "reduce", serviceWorkers: "block" });
    const page = await context.newPage();
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    if (seed) await page.addInitScript((value) => localStorage.setItem("contest-desk", JSON.stringify(value)), seed);
    if (args.scale) await page.addInitScript((percent) => document.addEventListener("DOMContentLoaded", () => document.head.insertAdjacentHTML("beforeend", `<style>html{font-size:${percent}% !important}</style>`)), Number(args.scale));
    await page.goto(`http://127.0.0.1:${port}/contest-desk/${query}`);
    await page.waitForSelector("#countdown, .next", { timeout: 5000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    for (const action of args.do ? String(args.do).split(",") : []) await act(page, action);

    if (args.measure) {
      const result = await page.evaluate(measure);
      console.log(`\n${width} ${scheme}${args.scale ? ` at ${args.scale}%` : ""}: ${result.targets} targets, page ${result.scrollWidth} wide in a ${result.innerWidth} window${result.scrollWidth > result.innerWidth ? "  SIDEWAYS SCROLL" : ""}`);
      for (const line of result.small) console.log("  small  " + line);
      for (const line of result.wide) console.log("  wide   " + line);
      for (const b of result.bands) console.log(`  band   ${b.band}: left ${b.left}, right ${b.right}, top ${b.top}, bottom ${b.bottom}${b.left < 16 || b.right < 16 || b.top < 24 || b.bottom < 24 ? "  TOO CLOSE" : ""}`);
    } else {
      const base = `${out}${name}-${width}-${scheme}`;
      await page.evaluate(() => window.scrollTo(0, 0));
      if (!args.only) await page.screenshot({ path: `${base}-top.png` });
      if (args.full) await page.screenshot({ path: `${base}-full.png`, fullPage: true });
      for (const key of only) {
        const element = page.locator(SECTIONS[key]).first();
        if (!(await element.count())) continue;
        // A tall section is cut into pieces short enough to read at full size.
        const box = await element.evaluate((el) => { const r = el.getBoundingClientRect(); return { y: r.top + scrollY, height: r.height }; });
        const pieces = Math.ceil(box.height / SLICE);
        const each = Math.ceil(box.height / pieces);
        for (let i = 0; i < pieces; i += 1) {
          const y = box.y + i * each;
          await page.screenshot({ path: `${base}-${key}${pieces > 1 ? `-${i + 1}` : ""}.png`, fullPage: true, clip: { x: 0, y, width, height: Math.min(each, box.y + box.height - y) } });
        }
      }
    }
    await context.close();
  }
}
await browser.close();
server.close();
if (errors.length) console.log("Console errors:\n" + errors.join("\n"));
if (!args.measure) console.log(`Screenshots are in ${out}`);
