// Makes the printable card: one US Letter page with a QR code that opens the desk
// and one line from Tanner.
//
//   npm run card
//
// Writes card/card.html, card/card.pdf and card/card-preview.png.
//
// The card folder is private and git-ignored. If card/gift.json exists, the QR code
// carries it as a "#gift=" fragment, which is how a first win reaches her phone without
// being written into the public repo. Nothing from gift.json is written outside card/,
// and nothing from it is printed to the terminal.
//
// To use your own words, put them in card/line.txt and run this again. Line breaks in
// that file are kept.

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { chromium } from "playwright";
import { readGift } from "../site/js/store.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CARD = join(ROOT, "card");
const SITE = join(ROOT, "site");

const LIVE_URL = "https://provokedcomet224.github.io/contest-desk/";
const ADDRESS = "provokedcomet224.github.io/contest-desk";
const DEDICATION = "For Mom, from Tanner. Christmas 2026.";
const DEFAULT_LINE = "Mom, point your phone's camera at the square. Merry Christmas. Love, Tanner";
const STEPS = ["Point your camera at the square and tap the link.", "Tap Share, then Add to Home Screen."];

const WALNUT = "#33241a";
const STONE = "#5f564b";
const BRASS = "#9a7a3c";

// The printed size of the code itself, in inches. The quiet zone is added around it.
const QR_INCHES = 2.4;
const QUIET = 4;

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const dataUrl = async (file, type) => `data:${type};base64,${(await readFile(file)).toString("base64")}`;

/* ---- the link ------------------------------------------------------------ */

/** The live URL, plus the private gift fragment when card/gift.json exists. */
async function buildLink() {
  const file = join(CARD, "gift.json");
  if (!existsSync(file)) return { url: LIVE_URL, wins: 0 };

  const gift = JSON.parse(await readFile(file, "utf8"));
  assert.ok(Array.isArray(gift?.w) && gift.w.length > 0, "card/gift.json must look like {\"w\":[[prize, station, date]]}");
  const minified = JSON.stringify(gift);
  const url = `${LIVE_URL}#gift=${Buffer.from(minified, "utf8").toString("base64url")}`;

  // The desk must read back exactly what was put in.
  const read = readGift(new URL(url).hash);
  assert.equal(read.length, gift.w.length, "the desk did not read every win in card/gift.json");
  gift.w.forEach((row, index) => {
    const [prize, station, date, value] = row;
    const win = read[index];
    assert.equal(win.prize, String(prize).trim(), `win ${index + 1}: the prize did not survive the link`);
    assert.equal(win.station, station, `win ${index + 1}: the station must be one the desk knows (now, knci, mix, other)`);
    assert.equal(win.date, date ?? null, `win ${index + 1}: the date must be YYYY-MM-DD`);
    assert.equal(win.value, value ?? null, `win ${index + 1}: the value did not survive the link`);
  });
  return { url, wins: gift.w.length };
}

/* ---- the QR code --------------------------------------------------------- */

/** A crisp SVG: one path of merged runs, with a quiet zone of four modules. */
function qrSvg(text) {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const dark = (x, y) => qr.modules.data[y * size + x] === 1;
  let path = "";
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!dark(x, y)) continue;
      let run = 1;
      while (x + run < size && dark(x + run, y)) run += 1;
      path += `M${x + QUIET} ${y + QUIET}h${run}v1h-${run}z`;
      x += run;
    }
  }
  const full = size + QUIET * 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="QR code that opens the desk">` +
    `<rect width="${full}" height="${full}" fill="#fff"/><path fill="${WALNUT}" d="${path}"/></svg>`;
  return { svg, size, full, version: qr.version, level: "M" };
}

/* ---- the moonflower ------------------------------------------------------ */

/** The #flower group from the site's drawing, with its true bounds and the point where the stem meets the ground. */
async function readFlower(browser) {
  const source = await readFile(join(SITE, "icons", "moonflower.svg"), "utf8");
  const viewBox = /viewBox="([^"]+)"/.exec(source)?.[1];
  const group = /<g id="flower"[^>]*>([\s\S]*?)<\/g>/.exec(source)?.[1];
  assert.ok(viewBox && group, "site/icons/moonflower.svg has no #flower group");
  const paths = group.trim().replace(/\s*\n\s*/g, "");

  const page = await browser.newPage();
  await page.setContent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><g id="f" fill="none">${paths}</g></svg>`);
  const measured = await page.evaluate(() => {
    const box = document.getElementById("f").getBBox();
    let foot = { x: box.x, y: -Infinity };
    for (const path of document.querySelectorAll("#f path")) {
      const length = path.getTotalLength();
      for (let i = 0; i <= 400; i += 1) {
        const point = path.getPointAtLength((length * i) / 400);
        if (point.y > foot.y) foot = { x: point.x, y: point.y };
      }
    }
    return { x: box.x, y: box.y, width: box.width, height: box.height, footX: foot.x };
  });
  await page.close();
  return { paths, ...measured };
}

/* ---- the words ----------------------------------------------------------- */

/**
 * Tanner's line, as display lines. Line breaks in card/line.txt are kept. A single line is
 * broken after each sentence. A last line with no full stop is treated as the sign-off.
 */
async function readLine() {
  const file = join(CARD, "line.txt");
  const own = existsSync(file) ? (await readFile(file, "utf8")).trim() : "";
  const text = own || DEFAULT_LINE;
  const lines = text.includes("\n")
    ? text.split(/\s*\n\s*/).filter(Boolean)
    : text.split(/(?<=[.?])\s+/).filter(Boolean);
  const signed = lines.length > 1 && !/[.?!…]$/.test(lines.at(-1));
  return { text, lines, signed, own: Boolean(own) };
}

/* ---- the page ------------------------------------------------------------ */

async function buildHtml({ qr, flower, line }) {
  const [serif, italic, sans] = await Promise.all([
    dataUrl(join(SITE, "fonts", "newsreader.woff2"), "font/woff2"),
    dataUrl(join(SITE, "fonts", "newsreader-italic.woff2"), "font/woff2"),
    dataUrl(join(SITE, "fonts", "hanken-grotesk.woff2"), "font/woff2"),
  ]);

  // Longer words from Tanner are set a little smaller so the page still breathes.
  const length = line.text.length;
  const lineSize = length <= 90 ? 30 : length <= 150 ? 25 : length <= 230 ? 20 : 16.5;

  const lineHtml = line.lines
    .map((part, index) => {
      const last = index === line.lines.length - 1;
      return `<span class="${last && line.signed ? "part sign" : "part"}">${escapeHtml(part)}</span>`;
    })
    .join("\n        ");

  // The name of the menu item stays on one line, so "Screen." is never left alone.
  const stepsHtml = STEPS.map((step, index) => {
    const text = escapeHtml(step).replace("Add to Home Screen", '<span class="keep">Add to Home Screen</span>');
    return `<li><span class="n">${index + 1}.</span> <span class="t">${text}</span></li>`;
  }).join("\n        ");

  // The flower is cropped to its drawn bounds, so its foot can stand on the rule and
  // the steps can hang from the same vertical line as the stem.
  const pad = 1.5;
  const box = { x: flower.x - pad, y: flower.y - pad, width: flower.width + pad * 2, height: flower.height + pad };
  const ratio = box.width / box.height;
  const foot = (flower.footX - box.x) / box.width;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>A card for Mom</title>
<style>
@font-face { font-family: "Newsreader"; src: url("${serif}") format("woff2"); font-weight: 200 800; font-style: normal; }
@font-face { font-family: "Newsreader"; src: url("${italic}") format("woff2"); font-weight: 200 800; font-style: italic; }
@font-face { font-family: "Hanken Grotesk"; src: url("${sans}") format("woff2"); font-weight: 100 900; font-style: normal; }

@page { size: 8.5in 11in; margin: 0; }

:root {
  --ink: ${WALNUT};
  --ink-2: ${STONE};
  --brass: ${BRASS};
  --serif: "Newsreader", "Iowan Old Style", Palatino, Georgia, serif;
  --sans: "Hanken Grotesk", "Avenir Next", "Helvetica Neue", Arial, sans-serif;

  --left: 0.95in;
  --right: 0.8in;
  --content: calc(8.5in - var(--left) - var(--right));
  --plate: 5.55in;                                  /* height of the flower */
  --flower-w: calc(var(--plate) * ${ratio.toFixed(5)});
  --axis: calc(var(--content) - var(--flower-w) * ${(1 - foot).toFixed(5)});   /* where the stem stands */
  --qr: ${QR_INCHES}in;                             /* the code itself, without its quiet zone */
  --module: calc(var(--qr) / ${qr.size});
}

* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: #fff; }
body { color: var(--ink); font-family: var(--sans); -webkit-font-smoothing: antialiased; }

.sheet {
  width: 8.5in;
  height: 11in;
  padding: 0.8in var(--right) 0 var(--left);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* Thin brass rules, drawn as borders so they print with backgrounds turned off. */
.dateline {
  border-top: 0.75pt solid var(--brass);
  padding-top: 0.13in;
  height: 0.62in;
}
.dedication {
  font-family: var(--serif);
  font-style: italic;
  font-weight: 400;
  font-size: 12pt;
  line-height: 1.3;
  letter-spacing: 0.005em;
}

.plate {
  position: relative;
  height: var(--plate);
  flex: none;
}
.flower {
  position: absolute;
  right: 0;
  bottom: 0;
  width: var(--flower-w);
  height: var(--plate);
  overflow: visible;
  stroke: var(--brass);
  stroke-width: 1.15px;
  fill: none;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.line {
  position: absolute;
  left: 0;
  top: 0.5in;
  width: 3.15in;
  font-family: var(--serif);
  font-weight: 300;
  font-size: ${lineSize}pt;
  line-height: 1.14;
  letter-spacing: -0.012em;
  text-wrap: balance;
  hanging-punctuation: first;
}
.line .part { display: block; }
.line .part + .part { margin-top: 0.36em; }
.line .sign { font-style: italic; font-weight: 300; margin-top: 0.7em; }

.scan {
  position: relative;
  border-top: 0.75pt solid var(--brass);
  padding-top: 0.42in;
}
/* The code's own left edge sits on the page's left margin; its quiet zone hangs outside. */
.qr {
  width: calc(var(--module) * ${qr.full});
  height: calc(var(--module) * ${qr.full});
  margin: calc(var(--module) * -${QUIET}) 0 0 calc(var(--module) * -${QUIET});
}
.qr svg { display: block; width: 100%; height: 100%; }
.address {
  margin-top: calc(0.17in - var(--module) * ${QUIET});
  font-family: var(--sans);
  font-weight: 500;
  font-size: 9.5pt;
  letter-spacing: 0.035em;
  color: var(--ink);
}
.steps {
  position: absolute;
  top: 0.42in;
  left: var(--axis);
  right: 0;
  list-style: none;
  font-family: var(--sans);
  font-weight: 400;
  font-size: 12pt;
  line-height: 1.4;
  color: var(--ink);
  text-wrap: balance;
}
.steps li { display: grid; grid-template-columns: 0.27in 1fr; }
.steps li + li { margin-top: 0.19in; padding-top: 0.19in; border-top: 0.5pt solid var(--brass); }
.steps .keep { white-space: nowrap; }
.steps .n { font-weight: 500; font-variant-numeric: lining-nums tabular-nums; color: var(--ink-2); }

@media screen {
  html { background: #fff; }
}
</style>
</head>
<body>
  <main class="sheet">
    <header class="dateline">
      <p class="dedication">${escapeHtml(DEDICATION)}</p>
    </header>

    <section class="plate">
      <svg class="flower" viewBox="${box.x.toFixed(2)} ${box.y.toFixed(2)} ${box.width.toFixed(2)} ${box.height.toFixed(2)}" preserveAspectRatio="xMaxYMax meet" aria-hidden="true">${flower.paths}</svg>
      <p class="line">
        ${lineHtml}
      </p>
    </section>

    <section class="scan">
      <div class="qr">${qr.svg}</div>
      <p class="address">${escapeHtml(ADDRESS)}</p>
      <ol class="steps">
        ${stepsHtml}
      </ol>
    </section>
  </main>
</body>
</html>
`;
}

/* ---- make it, then prove it ---------------------------------------------- */

const link = await buildLink();
const qr = qrSvg(link.url);
const line = await readLine();

await mkdir(CARD, { recursive: true });
const browser = await chromium.launch();
try {
  const flower = await readFlower(browser);
  const html = await buildHtml({ qr, flower, line });
  const htmlFile = join(CARD, "card.html");
  await writeFile(htmlFile, html);

  // 8.5in by 11in at 96 CSS pixels to the inch, drawn at twice the size for the preview.
  const context = await browser.newContext({ viewport: { width: 816, height: 1056 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.emulateMedia({ media: "print" });
  await page.goto(pathToFileURL(htmlFile).href);
  await page.evaluate(() => document.fonts.ready);

  // Nothing may spill off the page or run into the flower.
  const layout = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
    const sheet = document.querySelector(".sheet");
    const fonts = [...document.fonts].filter((font) => font.status === "loaded").map((font) => `${font.family} ${font.style}`);
    const parts = [...document.querySelectorAll(".line .part")].map((part) => {
      const range = document.createRange();
      range.selectNodeContents(part);
      return Math.max(...[...range.getClientRects()].map((r) => r.right));
    });
    return {
      spills: sheet.scrollHeight > sheet.clientHeight + 1 || document.documentElement.scrollHeight > 1056 + 1,
      bottom: Math.max(rect(".address").bottom, rect(".steps").bottom) / 96,
      lineBottom: rect(".line").bottom,
      lineRight: Math.max(...parts),
      plateBottom: rect(".plate").bottom,
      fonts,
    };
  });
  assert.ok(!layout.spills, "the card does not fit on one page; shorten card/line.txt");
  assert.ok(layout.bottom <= 10.5, "the card runs into the bottom margin; shorten card/line.txt");
  assert.ok(layout.lineBottom <= layout.plateBottom - 24, "the line is too long for its space; shorten card/line.txt");
  for (const font of ["Newsreader normal", "Hanken Grotesk normal"]) {
    assert.ok(layout.fonts.some((name) => name.replace(/"/g, "") === font), `the font ${font} did not load`);
  }

  const previewFile = join(CARD, "card-preview.png");
  const shot = await page.screenshot({ path: previewFile, fullPage: false });

  await page.pdf({
    path: join(CARD, "card.pdf"),
    width: "8.5in",
    height: "11in",
    printBackground: false,
    preferCSSPageSize: true,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  await context.close();

  // Read the code back from the picture, as a phone would.
  const png = PNG.sync.read(shot);
  const found = jsQR(new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length), png.width, png.height);
  assert.ok(found, "the QR code could not be read back from the card");
  assert.ok(Buffer.from(found.data, "utf8").equals(Buffer.from(link.url, "utf8")), "the QR code reads back as something else");

  const pdf = await readFile(join(CARD, "card.pdf"));
  const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
  assert.equal(pages, 1, `the PDF has ${pages} pages; it must have exactly one`);

  console.log("The card is ready.");
  console.log(`  Print this:   card/card.pdf   (US Letter, one page, actual size)`);
  console.log(`  Preview:      card/card-preview.png`);
  console.log(`  Web page:     card/card.html`);
  console.log(`  QR code:      version ${qr.version}, ${qr.size} by ${qr.size} modules, error correction ${qr.level}, ${QR_INCHES} in square`);
  console.log(`  Scan check:   read back from the picture and matches, ${Buffer.byteLength(link.url)} bytes`);
  console.log(
    link.wins
      ? `  Link:         the live address plus a private gift (${link.wins} win${link.wins === 1 ? "" : "s"}) from card/gift.json`
      : `  Link:         ${LIVE_URL}   (no card/gift.json, so no gift is attached)`,
  );
  console.log(`  Words:        ${line.own ? "from card/line.txt" : "the default line; put your own in card/line.txt and run this again"}`);
} finally {
  await browser.close();
}
