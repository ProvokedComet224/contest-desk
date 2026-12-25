// Makes the app icons from the moonflower drawing: the bloom, in plaster on moss.
//
//   npm run icons
//
// Writes site/icons/favicon.svg, apple-touch-icon.png, icon-192.png, icon-512.png and
// icon-maskable-512.png. Run it again after changing scripts/moonflower.mjs.

import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const ICONS = new URL("../site/icons/", import.meta.url);
const source = readFileSync(new URL("moonflower.svg", ICONS), "utf8");
const bloom = /<g id="bloom"[^>]*>([\s\S]*?)<\/g>/.exec(source)[1].replace(/ vector-effect="non-scaling-stroke"/g, "");

const MOSS = "#39432f";
const PLASTER = "#f4efe5";

// The bloom is centred near (142, 112) with a radius of about 95.
const icon = (pad, stroke, rounded = false) => {
  const half = 95 + pad;
  const size = half * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${142 - half} ${112 - half} ${size} ${size}">
  <rect x="${142 - half}" y="${112 - half}" width="${size}" height="${size}"${rounded ? ` rx="${size * 0.18}"` : ""} fill="${MOSS}"/>
  <g fill="none" stroke="${PLASTER}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${bloom}</g>
</svg>
`;
};

writeFileSync(new URL("favicon.svg", ICONS), icon(26, 5, true));

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const shots = [
  ["apple-touch-icon.png", 180, icon(30, 3.6)],
  ["icon-192.png", 192, icon(30, 3.6)],
  ["icon-512.png", 512, icon(30, 3.2)],
  ["icon-maskable-512.png", 512, icon(62, 3.4)],
];
for (const [name, size, svg] of shots) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0">${svg.replace("<svg ", `<svg width="${size}" height="${size}" style="display:block" `)}</body>`);
  await page.screenshot({ path: new URL(name, ICONS).pathname, clip: { x: 0, y: 0, width: size, height: size } });
  console.log(`Wrote site/icons/${name}`);
}
await browser.close();
