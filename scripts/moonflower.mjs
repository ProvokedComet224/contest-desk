// Draws the moonflower: one original line drawing, built from a little geometry so the
// star in the bloom stays true. Writes site/icons/moonflower.svg, which the page, the
// icons and the printed card all draw from.
//
//   node scripts/moonflower.mjs

import { writeFileSync } from "node:fs";

const round = (n) => Math.round(n * 10) / 10;
const rad = (deg) => (deg * Math.PI) / 180;
const polar = (cx, cy, r, deg) => [cx + r * Math.cos(rad(deg)), cy + r * Math.sin(rad(deg))];
const pt = ([x, y]) => `${round(x)} ${round(y)}`;

const CX = 142;
const CY = 112;
const R = 90;
const TOP = -96; // one star point leans a touch left of straight up, so it reads as drawn by hand

// The rim: nearly round, drawn out to five soft points, with a slight waver.
function rimRadius(deg) {
  const lobe = 0.046 * Math.cos(rad(5 * (deg - TOP)));
  const waver = 0.012 * Math.sin(rad(9 * deg + 40)) + 0.008 * Math.sin(rad(4 * deg + 200));
  return R * (1 + lobe + waver);
}
function rim() {
  const points = [];
  const steps = 40;
  for (let i = 0; i < steps; i += 1) {
    const deg = (360 / steps) * i;
    points.push(polar(CX, CY, rimRadius(deg), deg));
  }
  // Closed Catmull-Rom spline as cubic Beziers.
  let d = `M${pt(points[0])}`;
  for (let i = 0; i < steps; i += 1) {
    const p0 = points[(i - 1 + steps) % steps];
    const p1 = points[i];
    const p2 = points[(i + 1) % steps];
    const p3 = points[(i + 2) % steps];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${pt(c1)} ${pt(c2)} ${pt(p2)}`;
  }
  return `${d}Z`;
}

// The star: five slender bands from the throat to the rim's points.
function star() {
  const parts = [];
  for (let k = 0; k < 5; k += 1) {
    const deg = TOP + 72 * k;
    const tip = polar(CX, CY, R * 1.035, deg);
    const spread = 8.5 + (k % 2 ? 0.8 : -0.4);
    const a = polar(CX, CY, 10, deg - 24);
    const b = polar(CX, CY, 10, deg + 24);
    const ca = polar(CX, CY, R * 0.5, deg - spread);
    const cb = polar(CX, CY, R * 0.5, deg + spread);
    parts.push(`M${pt(a)}Q${pt(ca)} ${pt(tip)}Q${pt(cb)} ${pt(b)}`);
  }
  return parts.join("");
}

const throat = () => {
  const r = 4.6;
  return `M${round(CX - r)} ${CY}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
};

// A little frame for drawing along an axis: u runs from the start to the end, v across it.
function frame(from, to) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  return (u, v) => pt([from[0] + dx * u - dy * v, from[1] + dy * u + dx * v]);
}

// The vine: stem, one heart-shaped leaf, a twisted bud, a tendril.
// The stem leaves the bloom exactly on the rim, between two star points, and no line of
// the vine crosses another: the leaf and the bud each stand clear on their own stalk.
const STEM_FROM = polar(CX, CY, rimRadius(107), 107);
const STEM_UPPER = [STEM_FROM, [98, 230], [112, 256], [97, 292]];
const cubicAt = ([p0, p1, p2, p3], t) => {
  const u = 1 - t;
  const mix = (i) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i];
  return [mix(0), mix(1)];
};
const stem = `M${pt(STEM_UPPER[0])}C${pt(STEM_UPPER[1])} ${pt(STEM_UPPER[2])} ${pt(STEM_UPPER[3])}C90 310 78 322 80 344`;

function heartLeaf() {
  const notch = [63, 258];
  const tip = [19, 311];
  const f = frame(notch, tip);
  const side = (s) =>
    `M${f(0, 0)}C${f(-0.2, 0.13 * s)} ${f(-0.16, 0.45 * s)} ${f(0.1, 0.45 * s)}C${f(0.42, 0.45 * s)} ${f(0.74, 0.19 * s)} ${f(1, 0)}`;
  const midrib = `M${f(0, 0)}Q${f(0.5, 0.045)} ${f(0.93, 0.004)}`;
  const petiole = `M${pt(cubicAt(STEM_UPPER, 0.74))}C94 257 79 251 ${pt(notch)}`;
  return petiole + side(1) + side(-1) + midrib;
}

function twistedBud() {
  const base = [146, 272];
  const tip = [206, 232];
  const f = frame(base, tip);
  const outline = `M${f(0, 0)}C${f(0.1, 0.13)} ${f(0.45, 0.14)} ${f(1, 0)}C${f(0.5, -0.1)} ${f(0.14, -0.12)} ${f(0, 0)}Z`;
  const twists = [0.2, 0.42, 0.63]
    .map((u) => `M${f(u, -0.085 + u * 0.03)}C${f(u + 0.1, -0.04)} ${f(u + 0.16, 0.04)} ${f(u + 0.2, 0.1 - u * 0.07)}`)
    .join("");
  const stalk = `M101 282C116 288 132 284 ${pt(base)}`;
  const sepals = `M${f(0, 0)}Q${f(0.06, 0.12)} ${f(0.16, 0.15)}M${f(0, 0)}Q${f(0.04, -0.12)} ${f(0.15, -0.15)}`;
  return stalk + outline + twists + sepals;
}

const leaf = heartLeaf();
const bud = twistedBud();
const tendril = "M86 316C68 318 56 330 64 338C71 344 80 336 73 331";

export const paths = { rim: rim(), star: star(), throat: throat(), stem, leaf, bud, tendril };
export const viewBox = "0 0 244 348";

// The drawing is referenced from the page with <use href="icons/moonflower.svg#flower">,
// so its lines take the page's colour. Opened on its own, the file shows in brass.
// In the full flower every line is given a length of 1, so the page can draw each one on
// from its start with a single dash. The bloom on its own is left plain.
const line = (d) => `<path vector-effect="non-scaling-stroke" d="${d}"/>`;
const drawn = (d) => `<path vector-effect="non-scaling-stroke" pathLength="1" d="${d}"/>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" stroke="#9A7A3C" stroke-width="1.25">
  <title>Moonflower</title>
  <g id="flower" fill="none" stroke-linecap="round" stroke-linejoin="round">
    ${[paths.stem, paths.leaf, paths.bud, paths.tendril, paths.rim, paths.star, paths.throat].map(drawn).join("\n    ")}
  </g>
  <g id="bloom" fill="none" stroke-linecap="round" stroke-linejoin="round">
    ${[paths.rim, paths.star, paths.throat].map(line).join("\n    ")}
  </g>
</svg>
`;

if (process.argv[1] && process.argv[1].endsWith("moonflower.mjs")) {
  writeFileSync(new URL("../site/icons/moonflower.svg", import.meta.url), svg);
  console.log("Wrote site/icons/moonflower.svg");
}
