// Stamps the service worker with a version made from the desk's own files.
//
//   node scripts/stamp-sw.mjs                 stamp site/sw.js in place
//   node scripts/stamp-sw.mjs --check         change nothing; only check SHELL against site/
//   node scripts/stamp-sw.mjs path/to/site    stamp a copy of the site somewhere else
//
// Where it runs: in the deploy, after the tests and before site/ is uploaded to Pages. The
// committed sw.js keeps its "desk-dev" placeholder; only the uploaded copy is stamped.
//
// What the version is: "desk-" and the first ten hex digits of a SHA-256 over every file the
// worker saves as the shell, path and contents, in path order. board.json is left out, so
// the daily refresh (which rewrites board.json and calendar.ics and nothing else) produces
// the same version and the same sw.js, byte for byte, and her phone downloads nothing again.
// A change to any other saved file produces a new version, and her phone fetches the whole
// new set before it lets go of the old one.
//
// What it refuses: a file in site/ that sw.js does not list, or a listed file that is not
// there. Either one would leave the desk broken without a signal, so the deploy stops.
// A file that should never be saved goes in NOT_SAVED below, with the reason.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PLACEHOLDER = "desk-dev";

/** Files in site/ that the worker must not save. */
export const NOT_SAVED = [
  "sw.js", // the worker itself; the browser checks it against the network on its own
  "calendar.ics", // the feed: an old copy is an alert at the wrong time
  "fonts/LICENSE.txt", // the fonts' licence, for people reading the repo; the page never asks for it
];

/** Saved with the shell, but changed by the daily refresh, so not part of the version. */
export const DATA = ["board.json"];

const VERSION_LINE = /^const VERSION = "(desk-[A-Za-z0-9]+)";$/m;

/** The SHELL list as written in sw.js. */
export function readShell(swText) {
  const match = /^const SHELL = \[\n([\s\S]*?)\n\];$/m.exec(swText);
  if (!match) throw new Error("sw.js has no SHELL list in the expected form");
  const lines = match[1].split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.map((line) => {
    const entry = /^"([^"\\]+)",$/.exec(line);
    if (!entry) throw new Error(`sw.js SHELL has a line that is not one quoted path: ${line}`);
    return entry[1];
  });
}

/** Every file under a folder, as forward-slash paths from it. Dot files are skipped. */
export function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), `${prefix}${entry.name}/`));
    else out.push(`${prefix}${entry.name}`);
  }
  return out.sort();
}

/**
 * Compare the SHELL list with the files really there. Returns a list of problems in words,
 * empty when the two agree.
 */
export function checkShell(shell, files) {
  const problems = [];
  const listed = shell.filter((path) => path !== "./");
  const seen = new Set();
  for (const path of listed) {
    if (seen.has(path)) problems.push(`${path} is in SHELL twice`);
    seen.add(path);
    if (NOT_SAVED.includes(path)) problems.push(`${path} is in SHELL, and it must never be saved`);
    else if (!files.includes(path)) problems.push(`${path} is in SHELL but not in the site folder`);
  }
  if (!shell.includes("./")) problems.push('"./" (the page itself) is not in SHELL');
  if (!seen.has("index.html")) problems.push("index.html is not in SHELL");
  for (const path of files) {
    if (!seen.has(path) && !NOT_SAVED.includes(path)) problems.push(`${path} is in the site folder but not in SHELL (add it there, or to NOT_SAVED in scripts/stamp-sw.mjs)`);
  }
  return problems;
}

/** "desk-" plus ten hex digits, from the paths and contents of the shell files. */
export function shellVersion(siteDir, shell) {
  const hash = createHash("sha256");
  const paths = [...new Set(shell)].filter((path) => path !== "./" && !DATA.includes(path)).sort();
  for (const path of paths) {
    const bytes = readFileSync(join(siteDir, path));
    hash.update(`${path}\0${bytes.length}\0`);
    hash.update(bytes);
  }
  return `desk-${hash.digest("hex").slice(0, 10)}`;
}

/**
 * Check a site folder and, unless `write` is false, stamp its sw.js.
 * Returns { version, was, changed, files }. Throws, with every problem listed, if SHELL
 * and the folder disagree or sw.js has no version line.
 */
export function stamp(siteDir, { write = true } = {}) {
  const swPath = join(siteDir, "sw.js");
  const text = readFileSync(swPath, "utf8");
  const current = VERSION_LINE.exec(text);
  if (!current) throw new Error(`${swPath} has no line of the form: const VERSION = "desk-...";`);
  const shell = readShell(text);
  const problems = checkShell(shell, listFiles(siteDir));
  if (problems.length) throw new Error(`The worker's SHELL list and the site folder disagree:\n  ${problems.join("\n  ")}`);
  const version = shellVersion(siteDir, shell);
  const stamped = text.replace(VERSION_LINE, `const VERSION = "${version}";`);
  const changed = stamped !== text;
  if (write && changed) writeFileSync(swPath, stamped);
  return { version, was: current[1], changed, files: shell.length };
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const dir = args.find((arg) => !arg.startsWith("--"));
  const siteDir = dir ? resolve(dir) : fileURLToPath(new URL("../site/", import.meta.url));
  try {
    const result = stamp(siteDir, { write: !check });
    if (check) console.log(`SHELL matches the site folder (${result.files} entries). The version would be ${result.version}; sw.js says ${result.was}.`);
    else console.log(`${result.changed ? "Stamped" : "Already stamped"} ${join(siteDir, "sw.js")}: ${result.version} (${result.files} entries, was ${result.was}).`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

const asScript = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch (error) {
    return false;
  }
})();
if (asScript) main();
