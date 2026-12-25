// The daily update, one stage at a time.
//
//   npm run pipeline                  fetch, diff, validate, build (no extraction: what
//                                     changed is listed and shown without details)
//   npm run pipeline -- fetch         read the three stations into data/raw/
//   npm run pipeline -- diff          list what is new or changed into data/pending.json
//   npm run pipeline -- validate      check the extractor's files in data/extracted/
//   npm run pipeline -- build         write site/board.json and data/needs-review.md
//   npm run pipeline -- rules <station> <slug> <file.pdf>
//                                     read a rules PDF you saved from your browser
//   npm run pipeline -- accept <station> <slug>
//                                     after reading a page the station changed: keep the
//                                     record in data/contests/ as the checked facts for it
//   npm run pipeline -- prompt        print the instructions the extractor is given
//
// In GitHub Actions the stages run separately, with the extraction step between diff
// and validate (see .github/workflows/refresh.yml and pipeline/extract-prompt.md).
//
// The pipeline only reads the stations' public pages. It cannot send a text, place a
// call or submit a form: http.mjs has no way to do anything but GET.

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ROOT, fileKey, loadOverlay, paths, readJson } from "./config.mjs";
import { buildRun } from "./build.mjs";
import { fetchAll, pacificIso, readRaw, sha256 } from "./fetch.mjs";
import { createClient } from "./http.mjs";
import { pdfToText } from "./pdf.mjs";
import { basisOf, diffRun, readRecord, stillStands, writeRecord } from "./records.mjs";
import { locate } from "./text.mjs";
import { validateRun } from "./validate.mjs";

/** Tell a later workflow step something, when running in GitHub Actions. */
function output(name, value) {
  if (!process.env.GITHUB_OUTPUT) return;
  // A value of several lines is written between two copies of a marker no text can contain.
  const mark = `END-${randomUUID()}`;
  appendFileSync(process.env.GITHUB_OUTPUT, String(value).includes("\n") ? `${name}<<${mark}\n${value}\n${mark}\n` : `${name}=${value}\n`);
}

/**
 * Everything the extractor is told: extract-prompt.md, then the schema it refers to. The
 * extractor can read nothing outside data/, so the schema travels inside its instructions.
 */
export function extractionPrompt() {
  const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8").trim();
  return `${read("./extract-prompt.md")}\n\n## The schema\n\n\`\`\`json\n${read("./extraction.schema.json")}\n\`\`\`\n`;
}

const stages = {
  async fetch({ root, overlay }) {
    console.log("Fetch");
    const client = createClient({ hosts: overlay.hosts, log: console.log });
    const run = await fetchAll({ root, overlay, client, pdfToText });
    console.log(`  ${client.requests.length} requests, all GET. ${run.stale.length ? `Could not read: ${run.stale.join(", ")}.` : "All stations read."}`);
    output("stale", run.stale.length);
  },
  async diff({ root, overlay }) {
    console.log("Diff");
    output("pending", diffRun({ root, overlay }).length);
  },
  async validate({ root, overlay }) {
    console.log("Validate");
    validateRun({ root, overlay });
  },
  async build({ root, overlay }) {
    console.log("Build");
    const { review } = buildRun({ root, overlay });
    output("review", review.length);
  },
};

/** Read a rules PDF saved by hand into data/raw/, for when the station turns the pipeline away. */
async function importRules(root, overlay, [station, slug, file]) {
  if (!station || !slug || !file || !existsSync(file)) throw new Error("usage: npm run pipeline -- rules <station> <slug> <file.pdf>");
  const raw = readRaw(root, station, slug);
  if (!raw?.meta.rules?.url) throw new Error(`data/raw/ has no contest ${station}/${slug} with a rules link. Run the fetch stage first.`);
  const bytes = new Uint8Array(readFileSync(file));
  const { text, pages } = await pdfToText(bytes);
  if (!text.trim()) throw new Error("That PDF has no readable text.");
  const dir = join(paths(root).raw, station);
  const meta = { ...raw.meta, rules: { url: raw.meta.rules.url, sha256: sha256(bytes), bytes: bytes.length, pages, read: pacificIso().slice(0, 10) } };
  writeFileSync(join(dir, `${fileKey(slug)}.json`), `${JSON.stringify(meta, null, 2)}\n`);
  writeFileSync(join(dir, `${fileKey(slug)}.rules.txt`), `${text}\n`);
  console.log(`Saved the rules for ${station}/${slug} (${pages} pages). Make sure the file came from ${raw.meta.rules.url}`);
}

/**
 * A person has read a page the station changed, corrected the record in data/contests/
 * where it needed it, and says its facts are right for the page as it now stands. The
 * record is tied to that page. Run the fetch stage first, so the page is in data/raw/.
 */
function acceptRecord(root, [station, slug]) {
  const record = station && slug ? readRecord(root, station, slug) : null;
  const raw = record ? readRaw(root, station, slug) : null;
  if (!record || !raw) throw new Error("usage: npm run pipeline -- accept <station> <slug>  (needs a record in data/contests/ and the page in data/raw/: run the fetch stage first)");
  // Every line the record quotes from the page must be on the page it is being tied to.
  const quotes = [...record.contest.sources.filter((source) => source.url === raw.meta.link && source.quote).map((source) => source.quote), ...(record.supports || [])];
  for (const quote of quotes) if (!locate(raw.pageText, quote)) throw new Error(`The record quotes a line that is not on the page: "${quote}". Correct the record first.`);
  const why = stillStands(record, raw);
  const basis = basisOf(raw);
  // A rules file that could not be read keeps the hash it was checked with, while its address is the same.
  if (basis.rulesSha256 === null && basis.rulesUrl === record.basis.rulesUrl) basis.rulesSha256 = record.basis.rulesSha256;
  writeRecord(root, { ...record, by: "hand", at: pacificIso().slice(0, 10), basis });
  console.log(`Accepted ${station}/${slug} against the page as saved ${raw.meta.modified}.${why ? ` What had changed: ${why}.` : ""} Now run: npm run pipeline -- build, npm run calendar, npm test`);
  return null;
}

export async function main(args = process.argv.slice(2), root = ROOT) {
  const overlay = loadOverlay(root);
  const [command = "all", ...rest] = args;
  if (command === "rules") return importRules(root, overlay, rest);
  if (command === "accept") return acceptRecord(root, rest);
  if (command === "prompt") {
    const text = extractionPrompt();
    output("text", text);
    if (!process.env.GITHUB_OUTPUT) console.log(text);
    return null;
  }
  const order = command === "all" ? ["fetch", "diff", "validate", "build"] : [command];
  for (const name of order) {
    if (!stages[name]) throw new Error(`Unknown stage "${name}". Use fetch, diff, validate, build, rules, accept or prompt.`);
    await stages[name]({ root, overlay });
  }
  if (command === "all") {
    const pending = readJson(paths(root).pending, { contests: [] }).contests.length;
    if (pending) console.log(`${pending} contest${pending === 1 ? "" : "s"} still to be extracted. See pipeline/extract-prompt.md.`);
  }
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
