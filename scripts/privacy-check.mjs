// Searches everything that would be published for words that must never be public.
//
//   node scripts/privacy-check.mjs
//
// The words themselves are private, so they live in card/private-terms.txt (git-ignored),
// one per line. Run this before every push. It exits with an error if anything is found.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const termsFile = new URL("../card/private-terms.txt", import.meta.url);
if (!existsSync(termsFile)) {
  console.error("card/private-terms.txt is missing. Add one private word or phrase per line (last name, town, street, wins).");
  process.exit(2);
}
const terms = readFileSync(termsFile, "utf8").split("\n").map((t) => t.trim()).filter((t) => t && !t.startsWith("#"));

// Everything git would publish: tracked files plus untracked files that are not ignored.
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

let hits = 0;
for (const file of files) {
  let text;
  try {
    text = readFileSync(root + file).toString("latin1");
  } catch {
    continue;
  }
  const lower = text.toLowerCase();
  const nameLower = file.toLowerCase();
  for (const term of terms) {
    const needle = term.toLowerCase();
    if (nameLower.includes(needle)) {
      hits += 1;
      console.error(`FOUND in a file name: ${file}`);
    }
    let at = lower.indexOf(needle);
    while (at !== -1) {
      hits += 1;
      const line = text.slice(0, at).split("\n").length;
      console.error(`FOUND in ${file}:${line}`);
      at = lower.indexOf(needle, at + needle.length);
    }
  }
}
console.log(`Checked ${files.length} files for ${terms.length} private terms.`);
if (hits) {
  console.error(`${hits} match${hits === 1 ? "" : "es"}. Do not push until these are gone.`);
  process.exit(1);
}
console.log("Nothing private found.");
