// Searches everything that would be published for words that must never be public.
//
//   node scripts/privacy-check.mjs
//
// Run this before every push. It exits with an error if anything is found. It cannot run
// in CI: the words themselves are private, so they live in card/private-terms.txt, which
// is git-ignored and exists only on the owner's machine.
//
// The terms file
//   One private word or phrase per line (last name, town, street, phone number, a win).
//   Blank lines and lines starting with # are ignored.
//
//   A line may start with "station-ok: ", for example
//       station-ok: Some Arena
//   Use it for a name that is private only because of her (a venue or an artist from one
//   of her wins) but that the stations also print in their own public contest posts. Such
//   a term is still forbidden everywhere else. It is allowed, and reported as a note and
//   not as a failure, only in the files the pipeline builds from the stations' own words:
//       data/   tests/fixtures/pipeline/   site/board.json   site/calendar.ics
//   Never use the marker for her last name, address, town or phone number.
//
// What is searched
//   - every tracked file, and every untracked file that git would not ignore
//   - their file names
//   - the whole git history of every branch and tag: each commit's changes, message,
//     author and committer, and the branch and tag names
//
// How a term is matched (so that formatting cannot hide it)
//   - files are read as UTF-8 (or UTF-16 when they say so)
//   - capitals, accents, apostrophes and all punctuation are ignored, and any run of
//     spaces, line breaks or punctuation counts as one space: "Some Arena", "some-arena",
//     "Some&nbsp;Arena" and "Some\nArena" are the same thing. A phrase of two or more
//     words is also matched with the spaces closed up ("SomeArena").
//   - HTML entities (&#110; &eacute;), JSON and JS escapes (\u006e) and percent-encoding
//     (%20) are decoded first
//   - a term made only of digits and phone punctuation is compared digit by digit, so
//     (916) 555-0142, 916.555.0142 and +19165550142 are the same number
//   - a "starter=" link payload is decoded and its contents searched
//
// What it cannot see: words drawn in the pixels of an image, text inside a compressed PDF,
// and anything the terms file does not list. Keep card/ and the brief out of git.
//
// Nothing here ever prints a term. A match is reported by the term's line number in the
// terms file, and a file or folder whose own name holds a term is shown as [hidden].

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Where a "station-ok" term is allowed: content the pipeline builds from station pages. */
export const STATION_PATHS = ["data/", "tests/fixtures/pipeline/", "site/board.json", "site/calendar.ics"];
export const isStationPath = (file) => STATION_PATHS.some((path) => (path.endsWith("/") ? file.startsWith(path) : file === path));

const STATION_MARK = /^station-ok:\s*/i;

// ---- reading text the way a person would read it ---------------------------

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
  rsquo: "'", lsquo: "'", sbquo: "'", rdquo: '"', ldquo: '"', bdquo: '"', prime: "'",
  ndash: "-", mdash: "-", hyphen: "-", minus: "-", hellip: "...", middot: " ", bull: " ", shy: "", zwnj: "", zwj: "",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", uuml: "ü", ouml: "ö", auml: "ä",
  agrave: "à", egrave: "è", ccedil: "ç", szlig: "ß",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", Uuml: "Ü", Ouml: "Ö", Auml: "Ä",
};

const fromCode = (code) => {
  try {
    return String.fromCodePoint(code);
  } catch {
    return " ";
  }
};

function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, hex) => fromCode(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});?/g, (_, dec) => fromCode(Number(dec)))
    .replace(/&([a-z]{2,8});/gi, (all, name) => (name in ENTITIES ? ENTITIES[name] : all));
}

function decodeEscapes(text) {
  return text
    .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (_, hex) => fromCode(parseInt(hex, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\[nrtfv]/g, " ")
    .replace(/\\([/"'\\])/g, "$1");
}

function decodePercent(text) {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** One line with its entities, escapes and percent-encoding undone. Twice, for "&amp;#110;". */
export function decodeLine(line) {
  let out = line;
  for (let pass = 0; pass < 2; pass += 1) {
    const next = decodePercent(decodeEntities(decodeEscapes(out)));
    if (next === out) break;
    out = next;
  }
  return out;
}

const DROPPED = new Set(["'", "\u2018", "\u2019", "\u02bc", "\u2032", "`", "\u00b4", "\u00ad", "\u200b", "\u200c", "\u200d", "\u2060", "\ufeff"]);
const LETTER = /[\p{L}\p{N}]/u;
const MARK = /\p{M}/u;

/** Lower case, no accents, no apostrophes, every other run of non-letters turned into one space. */
function plainChars(text, onChar, onGap) {
  for (const ch of text.normalize("NFKD")) {
    const code = ch.codePointAt(0);
    if (code < 128) {
      if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) onChar(ch);
      else if (code >= 65 && code <= 90) onChar(ch.toLowerCase());
      else if (code === 39 || code === 96) continue;
      else onGap();
    } else if (DROPPED.has(ch) || MARK.test(ch)) {
      continue;
    } else if (LETTER.test(ch)) {
      for (const lower of ch.toLowerCase()) onChar(lower);
    } else {
      onGap();
    }
  }
}

/** "Some-Arena, CA" becomes "some arena ca". */
export function plain(text) {
  const out = [];
  plainChars(decodeLine(String(text)), (ch) => out.push(ch), () => {
    if (out.length && out[out.length - 1] !== " ") out.push(" ");
  });
  return out.join("").trim();
}

const DIGIT_RUN = /\d(?:[ \t().+\-\u2013\u2014\u00a0/]{0,3}\d)*/g;

/**
 * A searchable copy of a text: its plain form with and without spaces, each character
 * remembering the line it came from, and the runs of digits on each line.
 */
export function prepare(text) {
  const spaced = [];
  const spacedLine = [];
  const squashed = [];
  const squashedLine = [];
  const digits = [];
  const lines = String(text).split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const decoded = decodeLine(raw);
    const units = decoded === raw ? [raw] : [decoded, raw];
    for (const unit of units) {
      plainChars(
        unit,
        (ch) => {
          spaced.push(ch);
          spacedLine.push(i + 1);
          squashed.push(ch);
          squashedLine.push(i + 1);
        },
        () => {
          if (spaced.length && spaced[spaced.length - 1] !== " ") {
            spaced.push(" ");
            spacedLine.push(i + 1);
          }
        },
      );
      if (spaced.length && spaced[spaced.length - 1] !== " ") {
        spaced.push(" ");
        spacedLine.push(i + 1);
      }
      for (const run of unit.match(DIGIT_RUN) || []) {
        const only = run.replace(/\D/g, "");
        if (only.length >= 7) digits.push({ line: i + 1, digits: only });
      }
    }
  }
  return { spaced: spaced.join(""), spacedLine, squashed: squashed.join(""), squashedLine, digits };
}

// ---- the terms ---------------------------------------------------------------

/** The terms file as [{ line, stationOk, numeric, spaced, squashed, digits }]. The text itself is not kept. */
export function parseTerms(fileText) {
  const terms = [];
  String(fileText).split("\n").forEach((rawLine, index) => {
    let text = rawLine.trim();
    if (!text || text.startsWith("#")) return;
    const stationOk = STATION_MARK.test(text);
    if (stationOk) text = text.replace(STATION_MARK, "").trim();
    if (!text) return;
    const spaced = plain(text);
    const onlyDigits = text.replace(/\D/g, "");
    const numeric = onlyDigits.length >= 7 && !/\p{L}/u.test(text);
    const needles = [];
    if (numeric) {
      needles.push(onlyDigits);
      // A US number with its country code is the same number without it.
      if (onlyDigits.length === 11 && onlyDigits.startsWith("1")) needles.push(onlyDigits.slice(1));
    }
    if (!numeric && !spaced) return;
    terms.push({ line: index + 1, stationOk, numeric, spaced, squashed: spaced.includes(" ") ? spaced.replace(/ /g, "") : null, digits: needles });
  });
  return terms;
}

/** Every line of a prepared text on which a term appears. */
export function linesWith(term, prepared) {
  const found = new Set();
  if (term.numeric) {
    for (const run of prepared.digits) {
      if (term.digits.some((needle) => run.digits.includes(needle))) found.add(run.line);
    }
    return [...found];
  }
  const sweep = (haystack, lineOf, needle) => {
    let at = haystack.indexOf(needle);
    while (at !== -1) {
      found.add(lineOf[at]);
      at = haystack.indexOf(needle, at + 1);
    }
  };
  sweep(prepared.spaced, prepared.spacedLine, term.spaced);
  if (term.squashed) sweep(prepared.squashed, prepared.squashedLine, term.squashed);
  return [...found];
}

const STARTER = /starter=([A-Za-z0-9_-]{8,})/g;

/**
 * Search one text for every term. Returns [{ term, line, starter }], where `starter` is true for a
 * match found only inside a decoded starter link.
 */
export function scanText(text, terms) {
  const hits = [];
  const prepared = prepare(text);
  for (const term of terms) {
    for (const line of linesWith(term, prepared)) hits.push({ term, line, starter: false });
  }
  const lines = String(text).split("\n");
  lines.forEach((line, index) => {
    for (const match of line.matchAll(STARTER)) {
      let inside;
      try {
        inside = Buffer.from(match[1], "base64url").toString("utf8");
      } catch {
        continue;
      }
      const payload = prepare(inside);
      for (const term of terms) {
        if (linesWith(term, payload).length && !hits.some((hit) => hit.term === term && hit.line === index + 1)) {
          hits.push({ term, line: index + 1, starter: true });
        }
      }
    }
  });
  return hits;
}

/** A path that is safe to print: a file or folder whose own name holds a term is shown as [hidden]. */
export function safePath(file, terms) {
  return String(file)
    .split("/")
    .map((part) => (scanText(part, terms).length ? "[hidden]" : part))
    .join("/");
}

/** The text of a file, as UTF-8 unless it starts with a UTF-16 mark. Binary files also give up their plain strings. */
export function fileTexts(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return [new TextDecoder("utf-16le").decode(buffer)];
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) return [new TextDecoder("utf-16be").decode(buffer)];
  const texts = [new TextDecoder("utf-8").decode(buffer)];
  // A binary file (an image, a font, a PDF) can hold names in its metadata, sometimes with a
  // zero byte between the letters. Read it once more with those taken out.
  if (buffer.subarray(0, 8000).includes(0)) texts.push(Buffer.from(buffer.filter((byte) => byte !== 0)).toString("latin1"));
  return texts;
}

// ---- the run ---------------------------------------------------------------------

function git(root, args) {
  return execFileSync("git", args, { cwd: root, maxBuffer: 2 ** 31 - 1, stdio: ["ignore", "pipe", "ignore"] });
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const termsFile = new URL("../card/private-terms.txt", import.meta.url);
  if (!existsSync(termsFile)) {
    console.error("card/private-terms.txt is missing. Add one private word or phrase per line (last name, town, street, wins).");
    process.exit(2);
  }
  const terms = parseTerms(readFileSync(termsFile, "utf8"));
  if (!terms.length) {
    console.error("card/private-terms.txt lists no terms, so nothing was checked.");
    process.exit(2);
  }

  const failures = new Set();
  const notes = new Map();
  const report = (term, where, path) => {
    if (term.stationOk && path && isStationPath(path)) {
      const key = `${term.line}\u0000${safePath(path, terms)}`;
      notes.set(key, (notes.get(key) || 0) + 1);
    } else {
      failures.add(`FOUND the term on line ${term.line} of the terms file in ${where}`);
    }
  };

  // 1. Everything git would publish: tracked files plus untracked files that are not ignored.
  const files = git(root, ["ls-files", "-co", "--exclude-standard", "-z"]).toString("utf8").split("\0").filter(Boolean);
  let read = 0;
  for (const file of files) {
    const shown = safePath(file, terms);
    for (const hit of scanText(file, terms)) report(hit.term, `a file or folder name: ${shown}`, null);
    let buffer;
    try {
      buffer = readFileSync(root + file);
    } catch {
      continue;
    }
    read += 1;
    const seen = new Set();
    for (const text of fileTexts(buffer)) {
      for (const hit of scanText(text, terms)) {
        const key = `${hit.term.line}:${hit.line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        report(hit.term, `${shown}:${hit.line}${hit.starter ? " (inside a starter link)" : ""}`, file);
      }
    }
  }

  // 2. The history: every commit on every branch and tag, with what it changed and what it says.
  let commits = 0;
  let history = true;
  try {
    const log = git(root, ["log", "--all", "-p", "-m", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--format=%x00%H%x01%an <%ae>%n%cn <%ce>%n%B%x01"]).toString("utf8");
    for (const chunk of log.split("\0")) {
      if (!chunk.trim()) continue;
      const [sha, words = "", patch = ""] = chunk.split("\u0001");
      commits += 1;
      const short = sha.trim().slice(0, 9);
      for (const hit of scanText(words, terms)) report(hit.term, `the message or author of commit ${short}`, null);
      for (const part of patch.split(/^diff --git /m)) {
        if (!part.trim()) continue;
        const name = /^a\/(.*?) b\/(.*)$/m.exec(part.split("\n", 1)[0]);
        const path = name ? name[2] : "";
        const hitTerms = new Set(scanText(part, terms).map((hit) => hit.term));
        for (const term of hitTerms) report(term, `history: commit ${short}, ${path ? safePath(path, terms) : "a changed file"}`, path);
      }
    }
    const refs = git(root, ["for-each-ref", "--format=%(refname)%00%(contents)%01"]).toString("utf8");
    for (const hit of scanText(refs, terms)) report(hit.term, "a branch or tag name, or a tag's message", null);
  } catch {
    history = false;
  }

  for (const [key, count] of notes) {
    const [line, path] = key.split("\u0000");
    console.log(`note: the station-ok term on line ${line} of the terms file appears in ${path} (on ${count} ${count === 1 ? "line" : "lines"}). Allowed there: it is the stations' own public text.`);
  }
  for (const line of [...failures].sort()) console.error(line);
  console.log(`Checked ${read} files${history ? ` and ${commits} ${commits === 1 ? "commit" : "commits"} of history` : ""} for ${terms.length} private terms.`);
  if (!history) console.log("The git history could not be read, so only the files were checked.");
  if (failures.size) {
    console.error(`${failures.size} ${failures.size === 1 ? "match" : "matches"}. Do not push until these are gone.`);
    process.exit(1);
  }
  console.log("Nothing private found.");
}

// Run only when called as a script, so the tests can import the matching without a terms file.
const calledAs = (() => {
  try {
    return process.argv[1] ? realpathSync(process.argv[1]) : "";
  } catch {
    return "";
  }
})();
if (calledAs && calledAs === realpathSync(fileURLToPath(import.meta.url))) main();
