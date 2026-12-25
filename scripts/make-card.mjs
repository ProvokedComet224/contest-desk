// Makes the printed card: one US Letter page with the desk's name, a QR code that opens
// it, and its address to type.
//
//   npm run card
//
// Writes print/contest-desk-card.pdf and a preview, print/contest-desk-card.png.
// Print the PDF at 100% (actual size), on one side.
//
// The script then reads the code back from the finished page and stops unless it returns
// the exact address. On a Mac it draws the PDF itself with CoreGraphics and reads it with
// Apple's Vision and CoreImage as well, the readers an iPhone's camera is built on.

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(ROOT, "print");
const SITE = join(ROOT, "site");
const PDF_FILE = join(OUT, "contest-desk-card.pdf");
const PNG_FILE = join(OUT, "contest-desk-card.png");

/* ---- the words: these three and nothing else ----------------------------- */

const LIVE_URL = "https://provokedcomet224.github.io/contest-desk/";
const TITLE = "Contest Desk";
const ADDRESS = "provokedcomet224.github.io/contest-desk";
const NOTE = "all small letters, no www";

/* ---- the materials ------------------------------------------------------- */

const WALNUT = "#33241a";
const STONE = "#5f564b";
const BRASS = "#9a7a3c";

// The code: level Q rebuilds the address with up to a quarter of the code gone. Plain
// black on white, four clear modules all round, 2.5 inches across.
const QR_LEVEL = "Q";
const QUIET = 4;
const QR_INCHES = 2.5;

// Nothing is printed closer than this to the edge of the page.
const SAFE_IN = 0.4;
const PROOF_DPI = 300;

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const dataUrl = async (file, type) => `data:${type};base64,${(await readFile(file)).toString("base64")}`;

/* ---- the QR code --------------------------------------------------------- */

/** A crisp SVG: one path of merged runs, with its quiet zone drawn in. */
function makeQr(text) {
  const qr = QRCode.create(text, { errorCorrectionLevel: QR_LEVEL });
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
    `<rect width="${full}" height="${full}" fill="#fff"/><path fill="#000" d="${path}"/></svg>`;
  return { svg, size, full, version: qr.version };
}

/* ---- the moonflower ------------------------------------------------------ */

/** The #flower group from the site's drawing, cropped to its drawn bounds so its foot can stand on the rule. */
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
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  });
  await page.close();

  const pad = 1.5;
  const box = { x: measured.x - pad, y: measured.y - pad, width: measured.width + pad * 2, height: measured.height + pad };
  return {
    paths,
    viewBox: `${box.x.toFixed(2)} ${box.y.toFixed(2)} ${box.width.toFixed(2)} ${box.height.toFixed(2)}`,
    ratio: box.width / box.height,
  };
}

/* ---- the page ------------------------------------------------------------ */

async function buildHtml({ qr, flower }) {
  const [serif, sans] = await Promise.all([
    dataUrl(join(SITE, "fonts", "newsreader.woff2"), "font/woff2"),
    dataUrl(join(SITE, "fonts", "hanken-grotesk.woff2"), "font/woff2"),
  ]);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(TITLE)}</title>
<style>
@font-face { font-family: "Newsreader"; src: url("${serif}") format("woff2"); font-weight: 200 800; font-style: normal; }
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
  --plate: 5in;                                  /* the band the title and the flower share */
  --qr: ${QR_INCHES}in;                          /* the code itself, without its quiet zone */
  --module: calc(var(--qr) / ${qr.size});
}

* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: #fff; }
body { color: var(--ink); font-family: var(--sans); -webkit-font-smoothing: antialiased; }

.sheet { width: 8.5in; height: 11in; padding: 0.85in var(--right) 0 var(--left); overflow: hidden; }

/* Thin brass rules, drawn as borders so they print with backgrounds turned off. */
.plate { position: relative; height: var(--plate); border-top: 0.75pt solid var(--brass); border-bottom: 0.75pt solid var(--brass); }
.flower {
  position: absolute; right: 0; bottom: 0;
  height: calc(var(--plate) - 0.34in); width: calc((var(--plate) - 0.34in) * ${flower.ratio.toFixed(5)});
  overflow: visible; fill: none; stroke: var(--brass); stroke-width: 1.15px; stroke-linecap: round; stroke-linejoin: round;
}
.title {
  position: absolute; left: 0; top: 0.34in; margin-left: -0.03em;
  font-family: var(--serif); font-weight: 300; font-size: 62pt; line-height: 0.98; letter-spacing: -0.022em;
}
.title span { display: block; }

/* The code's own left edge sits on the page's left margin; its quiet zone hangs outside. */
.qr {
  width: calc(var(--module) * ${qr.full}); height: calc(var(--module) * ${qr.full});
  margin: calc(0.45in - var(--module) * ${QUIET}) 0 0 calc(var(--module) * -${QUIET});
}
.qr svg { display: block; width: 100%; height: 100%; }

/* The address is the one thing that may be copied by eye: one line, upright, open
   letters, lining figures, never broken. */
.address {
  margin-top: calc(0.42in - var(--module) * ${QUIET});
  font-family: var(--sans); font-weight: 500; font-size: 23pt; line-height: 1.15; letter-spacing: 0.012em;
  font-variant-numeric: lining-nums; white-space: nowrap;
}
.note { margin-top: 0.1in; font-size: 13.5pt; line-height: 1.3; letter-spacing: 0.01em; color: var(--ink-2); }
</style>
</head>
<body>
  <main class="sheet">
    <section class="plate">
      <svg class="flower" viewBox="${flower.viewBox}" preserveAspectRatio="xMaxYMax meet" aria-hidden="true">${flower.paths}</svg>
      <h1 class="title">${TITLE.split(" ").map((word) => `<span>${escapeHtml(word)}</span>`).join("")}</h1>
    </section>
    <div class="qr">${qr.svg}</div>
    <p class="address">${escapeHtml(ADDRESS)}</p>
    <p class="note">${escapeHtml(NOTE)}</p>
  </main>
</body>
</html>
`;
}

/** Runs in the browser: where everything sits on the page, in inches. */
function measureInPage() {
  const inches = (r) => ({ left: r.left / 96, top: r.top / 96, right: r.right / 96, bottom: r.bottom / 96 });
  const ink = [];
  const words = [];
  const walker = document.createTreeWalker(document.querySelector(".sheet"), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.textContent.trim() || node.parentElement.closest("svg")) continue;
    words.push(node.textContent.trim());
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) ink.push({ what: node.textContent.trim(), ...inches(r) });
  }
  for (const el of document.querySelectorAll(".plate, .flower")) ink.push({ what: el.getAttribute("class"), ...inches(el.getBoundingClientRect()) });
  const address = document.querySelector(".address");
  const range = document.createRange();
  range.selectNodeContents(address);
  return {
    ink,
    words,
    quiet: inches(document.querySelector(".qr").getBoundingClientRect()),
    addressLines: range.getClientRects().length,
    addressFits: address.scrollWidth <= address.clientWidth,
    fonts: [...document.fonts].filter((font) => font.status === "loaded").map((font) => font.family.replace(/"/g, "")),
    spills: document.documentElement.scrollHeight > 1056 + 1 || document.documentElement.scrollWidth > 816 + 1,
  };
}

/* ---- Apple's own readers, on a Mac --------------------------------------- */

// A small Swift tool: it draws the PDF page with CoreGraphics, so the proof is made from
// the PDF itself by a different engine from the one that wrote it, and it reads QR codes
// with Vision and with CoreImage.
const APPLE_TOOL = String.raw`
import Foundation
import Vision
import CoreImage
import CoreGraphics
import ImageIO

func render(pdf: String, out: String, dpi: CGFloat) -> Int32 {
  guard let doc = CGPDFDocument(URL(fileURLWithPath: pdf) as CFURL), let page = doc.page(at: 1) else { return 1 }
  let media = page.getBoxRect(.mediaBox)
  let scale = dpi / 72
  let w = Int((media.width * scale).rounded()), h = Int((media.height * scale).rounded())
  guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 1 }
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.interpolationQuality = .high
  ctx.scaleBy(x: scale, y: scale)
  ctx.translateBy(x: -media.minX, y: -media.minY)
  ctx.drawPDFPage(page)
  guard let img = ctx.makeImage(),
        let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, "public.png" as CFString, 1, nil) else { return 1 }
  CGImageDestinationAddImage(dest, img, nil)
  guard CGImageDestinationFinalize(dest) else { return 1 }
  print("{\"pages\":\(doc.numberOfPages),\"mediaWidth\":\(media.width),\"mediaHeight\":\(media.height),\"rotation\":\(page.rotationAngle)}")
  return 0
}

func decode(_ path: String) -> Int32 {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return 1 }
  let request = VNDetectBarcodesRequest()
  request.symbologies = [.qr]
  try? VNImageRequestHandler(cgImage: img, options: [:]).perform([request])
  let vision = (request.results ?? []).compactMap { $0.payloadStringValue }
  let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])
  let core = (detector?.features(in: CIImage(cgImage: img)) ?? []).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
  let data = try! JSONSerialization.data(withJSONObject: ["vision": vision, "coreimage": core])
  print(String(data: data, encoding: .utf8)!)
  return 0
}

let args = CommandLine.arguments
if args.count >= 5, args[1] == "render" { exit(render(pdf: args[2], out: args[3], dpi: CGFloat(Double(args[4]) ?? 300))) }
if args.count >= 3, args[1] == "decode" { exit(decode(args[2])) }
exit(2)
`;

/** Builds the Swift tool. Returns no tool where there is no Mac or no Swift. */
async function buildAppleTool() {
  if (process.platform !== "darwin") return {};
  const dir = await mkdtemp(join(tmpdir(), "contest-desk-card-"));
  try {
    await writeFile(join(dir, "qrproof.swift"), APPLE_TOOL);
    execFileSync("swiftc", ["-O", join(dir, "qrproof.swift"), "-o", join(dir, "qrproof")], { stdio: "pipe" });
    return { tool: join(dir, "qrproof"), dir };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    return {};
  }
}

const readWithJsqr = (png) => jsQR(new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length), png.width, png.height)?.data ?? null;

/* ---- make it, then prove it ---------------------------------------------- */

assert.equal(new URL(LIVE_URL).hash + new URL(LIVE_URL).search, "", "the address must carry nothing after the last slash");
const qr = makeQr(LIVE_URL);

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const apple = await buildAppleTool();
try {
  const flower = await readFlower(browser);

  // 8.5in by 11in at 96 CSS pixels to the inch, drawn at twice the size for the preview.
  const context = await browser.newContext({ viewport: { width: 816, height: 1056 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.emulateMedia({ media: "print" });
  await page.setContent(await buildHtml({ qr, flower }));
  await page.evaluate(() => document.fonts.ready);

  const m = await page.evaluate(measureInPage);
  assert.ok(!m.spills, "the card does not fit on one page");
  for (const font of ["Newsreader", "Hanken Grotesk"]) assert.ok(m.fonts.includes(font), `the font ${font} did not load`);
  assert.deepEqual(m.words, [...TITLE.split(" "), ADDRESS, NOTE], "the card carries words it should not");
  assert.ok(m.addressLines === 1 && m.addressFits, "the address does not fit on one line");
  const module = QR_INCHES / qr.size;
  const code = { left: m.quiet.left + QUIET * module, top: m.quiet.top + QUIET * module, right: m.quiet.right - QUIET * module, bottom: m.quiet.bottom - QUIET * module };
  assert.ok(Math.abs(code.right - code.left - QR_INCHES) < 0.01, `the QR code is not ${QR_INCHES}in wide`);
  for (const piece of [...m.ink, { what: "the QR code", ...code }]) {
    assert.ok(
      piece.left >= SAFE_IN && piece.top >= SAFE_IN && piece.right <= 8.5 - SAFE_IN && piece.bottom <= 11 - SAFE_IN,
      `"${piece.what}" is closer than ${SAFE_IN}in to the edge of the page`,
    );
  }
  for (const piece of m.ink) {
    const apart = piece.right <= m.quiet.left || piece.left >= m.quiet.right || piece.bottom <= m.quiet.top || piece.top >= m.quiet.bottom;
    assert.ok(apart, `"${piece.what}" is inside the QR code's quiet zone`);
  }

  const shot = await page.screenshot({ path: PNG_FILE, fullPage: false });
  await page.pdf({
    path: PDF_FILE,
    width: "8.5in",
    height: "11in",
    printBackground: false,
    preferCSSPageSize: true,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  await context.close();

  const pdf = (await readFile(PDF_FILE)).toString("latin1");
  const pages = (pdf.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
  assert.equal(pages, 1, `the PDF has ${pages} pages; it must have exactly one`);

  // Read the code back from the finished page. Every reader must return the exact address.
  const readings = [["jsQR, from the preview picture", readWithJsqr(PNG.sync.read(shot))]];
  if (apple.tool) {
    const proof = join(apple.dir, "proof.png");
    const facts = JSON.parse(execFileSync(apple.tool, ["render", PDF_FILE, proof, String(PROOF_DPI)], { encoding: "utf8" }));
    assert.deepEqual([facts.pages, facts.mediaWidth, facts.mediaHeight, facts.rotation], [1, 612, 792, 0], "the PDF is not one plain US Letter page (612 by 792 points)");
    const png = PNG.sync.read(await readFile(proof));
    assert.deepEqual([png.width, png.height], [8.5 * PROOF_DPI, 11 * PROOF_DPI], "the proof of the PDF is not 8.5 by 11 inches");

    // In the PDF as drawn: nothing in the margin, and the quiet zone clear all the way round.
    const light = (x, y) => Math.min(png.data[(y * png.width + x) * 4], png.data[(y * png.width + x) * 4 + 1], png.data[(y * png.width + x) * 4 + 2]);
    const [edge, ring] = [Math.floor(SAFE_IN * PROOF_DPI) - 1, QUIET * module * PROOF_DPI];
    const box = { x: code.left * PROOF_DPI, y: code.top * PROOF_DPI, size: QR_INCHES * PROOF_DPI };
    for (let y = 0; y < png.height; y += 1) {
      for (let x = 0; x < png.width; x += 1) {
        if (light(x, y) >= 244) continue;
        assert.ok(x >= edge && y >= edge && x < png.width - edge && y < png.height - edge, `the PDF has ink closer than ${SAFE_IN}in to the edge of the page`);
        const inZone = x > box.x - ring + 1 && x < box.x + box.size + ring - 1 && y > box.y - ring + 1 && y < box.y + box.size + ring - 1;
        const inCode = x > box.x - 3 && x < box.x + box.size + 2 && y > box.y - 3 && y < box.y + box.size + 2;
        assert.ok(!inZone || inCode, "the QR code's quiet zone is not clear in the PDF");
      }
    }

    const read = JSON.parse(execFileSync(apple.tool, ["decode", proof], { encoding: "utf8" }));
    readings.push(
      [`jsQR, from the PDF drawn at ${PROOF_DPI}dpi`, readWithJsqr(png)],
      [`Apple Vision, from the PDF drawn at ${PROOF_DPI}dpi`, read.vision.length === 1 ? read.vision[0] : null],
      [`Apple CoreImage, from the PDF drawn at ${PROOF_DPI}dpi`, read.coreimage.length === 1 ? read.coreimage[0] : null],
    );
  }
  for (const [reader, text] of readings) {
    assert.ok(text !== null, `${reader}: the QR code could not be read back from the card`);
    assert.equal(text, LIVE_URL, `${reader}: the QR code reads back as something else`);
  }

  console.log("The card is ready.");
  console.log("  Print this:   print/contest-desk-card.pdf   (US Letter, one page, 612 by 792 points; print at 100%, one side)");
  console.log("  Preview:      print/contest-desk-card.png");
  console.log(`  QR code:      ${LIVE_URL}`);
  console.log(`                version ${qr.version}, ${qr.size} by ${qr.size} modules, error correction ${QR_LEVEL}, black on white, quiet zone ${QUIET} modules, ${QR_INCHES}in wide (${(module * 25.4).toFixed(2)}mm a module)`);
  for (const [reader, text] of readings) console.log(`  Read back:    ${reader}: ${text}`);
  console.log(`  Words:        ${m.words.join(" | ")}`);
} finally {
  await browser.close();
  if (apple.dir) await rm(apple.dir, { recursive: true, force: true });
}
