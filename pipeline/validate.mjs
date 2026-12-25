// Stage 3: validate. Plain rules only. This is the safety net under the extractor.
//
// The extractor (a language model, in CI) reads station text and proposes facts. Station text is
// not trusted, and neither is the proposal: a page could carry words written to steer the
// extractor. So every fact has to prove itself against the saved text before it can
// reach the board:
//
//   - the file must match extraction.schema.json exactly, or all of it is refused
//   - every quote must be 3 to 14 words and sit in the saved text, word for word
//   - a date must be named by its quote (month, day, and a year or the right weekday)
//   - days and times must be exactly the days and times its quote names
//   - a phone number must be in the saved text or the verified list
//   - a sentence may not carry a number its own quote does not, a web address, or markup,
//     and at least half of its longer words must be words the station's text uses
//   - `closes` may not come before `opens`, nor a window's last day before its first
//
// A fact that fails is left out (null), never repaired, and is listed for a person to
// look at. A window is confirmed only when its days, its times and its dates all passed
// and it has a checked number to call or text.

import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";

import { paths, readJson } from "./config.mjs";
import { pacificIso, readRaw } from "./fetch.mjs";
import { basisOf, inboxFile, writeRecord } from "./records.mjs";
import { check } from "./schema.mjs";
import { dateProblem, digitRuns, findPhones, locate, parseDays, parseTimes, stripPhones, timesInOrder, wordCount } from "./text.mjs";

export const MIN_QUOTE_WORDS = 3;
export const MAX_QUOTE_WORDS = 14; // "under 15 words"
export const MAX_FILE_BYTES = 100 * 1024;
export const MAX_FINE = 560; // board.mjs refuses any string over 600 characters

const preview = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 160)}...` : text;
};
const sameSet = (a, b) => a.size === b.size && [...a].every((item) => b.has(item));

// Characters that have no place in a sentence on the board: markup, control characters,
// and the invisible marks that can reorder or hide text.
const UNSAFE = /[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
// A link of any kind, or anything shaped like a site name: words joined by dots and ending
// in letters ("bit.ly", "now100fm.com.example"). Only a station's own host is let through.
const WEB = /\b(?:https?|javascript|data|vbscript|file|ftp|mailto|tel|sms|blob):|:\/\/|\bwww\.|\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})\b/gi;

// Digits and number signs from outside plain ASCII ("９１６", "②", "½"). They read as
// numbers to a person, and would slip past every number check below.
const ODD_NUMBER = /[^\P{N}0-9]/u;
// Seven or more digits with only phone punctuation between them, however they are spaced.
const DIGIT_STRING = /(?:\d[\s().-]*){7,}/;

const stem = (word) => word.toLowerCase().replace(/(?:ing|ed|es|s)$/, "");
/** The longer words of a text, roughly stemmed, for comparing a sentence with its source. */
export const longWords = (text) => (String(text ?? "").match(/[A-Za-z]{4,}/g) || []).map(stem);

/**
 * What is wrong with a sentence, given the words of its own quotes. Null when nothing is.
 * `vocabulary`, when given, is the set of longer words the station's text uses.
 */
export function proseProblem(value, quoted, { verified, inSource, hosts, vocabulary }) {
  if (UNSAFE.test(value)) return "it contains markup or hidden characters";
  if (ODD_NUMBER.test(value)) return "it contains a number written in unusual characters";
  for (const match of value.matchAll(WEB)) {
    const domain = match[1]?.toLowerCase().replace(/^www\./, "");
    if (!domain || !hosts.includes(domain)) return "it contains a web address";
  }
  for (const phone of findPhones(value)) {
    if (!verified.has(phone.tel) && !inSource.has(phone.tel)) return `it has a phone number (${phone.raw}) that is not in the station's text or the verified list`;
  }
  const rest = stripPhones(value);
  if (DIGIT_STRING.test(rest)) return "it has a run of digits that could be read as a phone number";
  const allowed = new Set(digitRuns(stripPhones(quoted)));
  const extra = digitRuns(rest).filter((run) => !allowed.has(run));
  if (extra.length) return `it has a number (${extra.join(", ")}) that its quote does not`;
  // The sentence is the extractor's own wording, so it cannot be matched word for word.
  // But it has to be about this contest: at least half of its longer words must be words
  // the station's own text uses.
  if (vocabulary) {
    const words = longWords(value);
    const known = words.filter((word) => vocabulary.has(word)).length;
    if (words.length && known * 2 < words.length) return "most of its words are not in the station's text";
  }
  return null;
}

/**
 * Check one proposal against the saved text of its contest.
 *
 * `ctx` is { station, slug, title, link, rulesUrl, pageText, rulesText, phones, hosts }.
 * Returns { ok: false, rejected } when the whole file is refused, or
 * { ok: true, contest, windows, rejected } with only the facts that passed.
 */
export function validateExtraction(proposal, ctx) {
  const rejected = [];
  const reject = (field, reason, value) => {
    rejected.push(value === undefined ? { field, reason } : { field, reason, value: preview(value) });
    return null;
  };

  const shape = check(proposal);
  if (shape.length) return { ok: false, rejected: shape.slice(0, 10).map((reason) => ({ field: "file", reason })) };
  if (proposal.station !== ctx.station || proposal.slug !== ctx.slug) {
    return { ok: false, rejected: [{ field: "file", reason: `it says it is ${proposal.station}/${preview(proposal.slug)}, not this contest` }] };
  }

  const texts = { page: ctx.pageText, rules: ctx.rulesText };
  const urls = { page: ctx.link, rules: ctx.rulesUrl };
  const verified = new Set(Object.values(ctx.phones).map((phone) => phone.tel));
  const inSource = new Set(findPhones(`${ctx.pageText}\n${ctx.rulesText ?? ""}`).map((phone) => phone.tel));
  const vocabulary = new Set(longWords(`${ctx.pageText}\n${ctx.rulesText ?? ""}`));
  const sources = []; // { fields, url, quote }, one per quote, in the order facts passed

  const cite = (field, from, quotes) => {
    for (const quote of quotes) {
      const entry = sources.find((source) => source.url === urls[from] && source.quote === quote);
      if (!entry) sources.push({ fields: [field], url: urls[from], quote });
      else if (!entry.fields.includes(field)) entry.fields.push(field);
    }
  };

  // The quotes of a fact, in the station's own words, or null when one is missing.
  const quotesOf = (fact, field) => {
    const source = texts[fact.from];
    if (typeof source !== "string" || !source.trim() || !urls[fact.from]) return reject(field, `it cites the ${fact.from} text, which the pipeline does not have`, fact.value);
    const found = [];
    for (const quote of fact.quotes) {
      const words = wordCount(quote);
      if (words < MIN_QUOTE_WORDS || words > MAX_QUOTE_WORDS) return reject(field, `a quote must be ${MIN_QUOTE_WORDS} to ${MAX_QUOTE_WORDS} words; this one is ${words}`, quote);
      const verbatim = locate(source, quote);
      if (!verbatim) return reject(field, `its quote is not in the station's ${fact.from} text`, quote);
      found.push(verbatim);
    }
    return found;
  };

  // A fact of one kind. `problem` gets the value and the quoted words, and returns what is wrong or null.
  const take = (fact, field, problem, sourceField = field) => {
    if (fact === null || fact === undefined) return null;
    const quotes = quotesOf(fact, field);
    if (!quotes) return null;
    const wrong = problem(fact.value, quotes.join(" "));
    if (wrong) return reject(field, wrong, fact.value);
    cite(sourceField, fact.from, quotes);
    return fact.value;
  };

  const prose = (fact, field, sourceField) => {
    if (!fact) return null;
    const value = fact.value.replace(/\s+/g, " ").trim();
    return take({ ...fact, value }, field, (text, quoted) => (text ? proseProblem(text, quoted, { verified, inSource, hosts: ctx.hosts, vocabulary }) : "it is empty"), sourceField);
  };
  const date = (fact, field, sourceField) => take(fact, field, (ymd, quoted) => dateProblem(ymd, quoted), sourceField);

  // ---- the contest ----------------------------------------------------------

  const title = prose(proposal.title, "title") ?? ctx.title;
  const prize = prose(proposal.prize, "prize");
  const value = take(proposal.value, "value", (amount, quoted) => {
    if (!quoted.includes("$") && !/\bdollars?\b/i.test(quoted)) return "its quote does not state a dollar amount";
    return digitRuns(quoted).includes(String(amount)) ? null : "its quote does not contain that amount";
  });
  const methods = take(proposal.methods, "methods", (list, quoted) => {
    if (new Set(list).size !== list.length) return "a way to enter is listed twice";
    for (const method of list) {
      if (method !== "online" && !new RegExp(`\\b${method}`, "i").test(quoted)) return `its quotes do not say "${method}"`;
    }
    return null;
  }) ?? [];
  const steps = proposal.steps.map((fact, i) => prose(fact, `steps[${i}]`, "steps")).filter(Boolean);
  // The fine print is shown as one paragraph, so it is kept to a paragraph's length.
  const fine = [];
  proposal.fine.forEach((fact, i) => {
    const line = prose(fact, `fine[${i}]`, "fine");
    if (!line) return;
    if ([...fine, line].join(" ").length > MAX_FINE) reject(`fine[${i}]`, `left out: the fine print would run past ${MAX_FINE} characters`);
    else fine.push(line);
  });

  let opens = date(proposal.opens, "opens");
  let closes = date(proposal.closes, "closes");
  if (opens && closes && closes < opens) {
    reject("closes", `closes (${closes}) is before opens (${opens}); both are left out`, closes);
    for (const source of sources) source.fields = source.fields.filter((field) => field !== "opens" && field !== "closes");
    opens = null;
    closes = null;
  }
  const datesRefused = rejected.some((item) => item.field === "opens" || item.field === "closes");

  // ---- the on-air windows ----------------------------------------------------

  const windows = [];
  proposal.windows.forEach((win, i) => {
    const at = `windows[${i}]`;
    const says = (word, quoted) => (new RegExp(`\\b${word}`, "i").test(quoted) ? null : `its quote does not say "${word}"`);
    const action = take(win.action, `${at}.action`, says, "windows.action");
    if (!action) return reject(at, "left off the board: what to do when the moment comes (call or text) did not pass");

    const days = take(win.days, `${at}.days`, (list, quoted) => (sameSet(new Set(list), parseDays(quoted)) ? null : "the days are not exactly the days its quote names"), "windows.days");
    let times = null;
    let start = null;
    let end = null;
    if (win.times && (win.start || win.end)) {
      reject(`${at}.times`, "give listed times or a start and an end, not both");
    } else if (win.times) {
      times = take(win.times, `${at}.times`, (list, quoted) => (sameSet(new Set(list), parseTimes(quoted)) ? null : "the times are not exactly the times its quote names"), "windows.times");
    } else if (win.start && win.end) {
      // A span, such as "between 8:25 and 9:35 PM". It needs one quote that names the
      // start and then the end, so the two cannot be swapped into a different span. An
      // end earlier in the day than the start means the span runs past midnight.
      const startQuotes = quotesOf(win.start, `${at}.start`);
      const endQuotes = quotesOf(win.end, `${at}.end`);
      const shared = startQuotes && endQuotes ? startQuotes.find((quote) => {
        const order = timesInOrder(quote);
        const first = order.indexOf(win.start.value);
        return endQuotes.includes(quote) && first !== -1 && order.lastIndexOf(win.end.value) > first;
      }) : null;
      if (startQuotes && endQuotes && (!shared || win.start.value === win.end.value)) {
        reject(`${at}.start`, "a span needs one quote that names its start and then its end", [win.start.value, win.end.value]);
      } else if (shared) {
        start = win.start.value;
        end = win.end.value;
        cite("windows.times", win.start.from, [shared]);
      }
    }
    const timed = times !== null || (start !== null && end !== null);

    let from = date(win.from, `${at}.from`, "windows.from");
    let to = date(win.to, `${at}.to`, "windows.to");
    let datesOk = !rejected.some((item) => item.field === `${at}.from` || item.field === `${at}.to`);
    if (from && to && to < from) {
      reject(`${at}.to`, `the last day (${to}) is before the first (${from}); both are left out`, to);
      from = null;
      to = null;
      datesOk = false;
    }

    const phones = [];
    win.phones.forEach((fact, j) => {
      const field = `${at}.phones[${j}]`;
      const written = findPhones(fact.value);
      if (written.length !== 1 || written[0].raw.trim() !== fact.value.trim()) return reject(field, "it is not a phone number as a station writes one", fact.value);
      const { tel } = written[0];
      const good = take(fact, field, (_, quoted) => {
        if (!verified.has(tel) && !findPhones(quoted).some((phone) => phone.tel === tel)) return "the number is not in its quote and not in the verified list";
        return null;
      }, "windows.phones");
      if (!good) return null;
      const id = Object.keys(ctx.phones).find((key) => ctx.phones[key].tel === tel);
      if (!id) return reject(field, "the number is in the station's text but not in the desk's phone table (data/overlay.json), so it is not shown", fact.value);
      if (action === "text" && ctx.phones[id].text !== true) return reject(field, "the desk's phone table does not list that number as a text line", fact.value);
      if (!phones.includes(id)) phones.push(id);
      return null;
    });

    if (!days || !timed) return reject(at, "left off the board: its days or its times did not pass");
    // Confirmed means it can be counted down to: its dates passed, it has a last day,
    // and there is a checked number to call or text when it is live.
    const confirmed = datesOk && Boolean(to) && phones.length > 0;
    if (!datesOk) reject(at, "left unconfirmed: one of its dates did not pass");
    else if (!to) reject(at, "left unconfirmed: the text gives no last day for it");
    else if (!phones.length) reject(at, `left unconfirmed: no number to ${action} passed`);
    const shaped = { action, days: [...new Set(days)].sort((a, b) => a - b) };
    if (times !== null) shaped.times = [...new Set(times)].sort((a, b) => a - b);
    else Object.assign(shaped, { start, end });
    // Numbers in the phone table's own order, whatever order the extractor listed them in.
    windows.push({ ...shaped, from, to, phones: Object.keys(ctx.phones).filter((id) => phones.includes(id)), confirmed });
    return null;
  });

  // ---- is the contest itself confirmed? --------------------------------------
  // It needs a way to enter and clean dates. A contest that can only be entered on the
  // air (by calling or texting on a cue) also needs a confirmed window: with no schedule
  // it is shown as unconfirmed, with its link.
  const onAirOnly = methods.length > 0 && !methods.includes("online");
  const anyWindow = windows.some((win) => win.confirmed);
  const confirmed = methods.length > 0 && !datesRefused && (!onAirOnly || anyWindow);
  if (!methods.length) reject("contest", "left unconfirmed: no way to enter passed");
  else if (onAirOnly && !anyWindow) reject("contest", "left unconfirmed: it is entered on the air and no schedule could be confirmed");
  else if (datesRefused) reject("contest", "left unconfirmed: an entry date did not pass");
  if (!confirmed) for (const win of windows) win.confirmed = false;

  return {
    ok: true,
    contest: { title, prize, value, methods, steps, fine: fine.length ? fine.join(" ") : null, opens, closes, confirmed, sources: sources.filter((source) => source.fields.length) },
    windows,
    rejected,
  };
}

/**
 * Run the validator over the extractor's inbox. Each contest on the pending list that
 * has a file gets it checked and, if the file holds together, a fresh record. The inbox
 * file is removed either way. Returns one line per pending contest for the run summary.
 */
export function validateRun({ root, overlay, now = new Date(), log = console.log }) {
  const where = paths(root);
  const pending = readJson(where.pending, { contests: [] }).contests;
  const results = [];
  for (const item of pending) {
    const file = inboxFile(root, item.station, item.slug);
    const result = { station: item.station, slug: item.slug, reason: item.reason, status: "not extracted", problems: [] };
    results.push(result);
    if (!existsSync(file)) continue;
    try {
      const raw = readRaw(root, item.station, item.slug);
      if (!raw || JSON.stringify(basisOf(raw)) !== JSON.stringify(item.basis)) throw new Error("the station's text changed after the list for extraction was made");
      if (statSync(file).size > MAX_FILE_BYTES) throw new Error(`the file is larger than ${MAX_FILE_BYTES} bytes`);
      let proposal;
      try {
        proposal = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        throw new Error("the file is not valid JSON");
      }
      const checked = validateExtraction(proposal, {
        station: item.station,
        slug: item.slug,
        title: raw.meta.title,
        link: raw.meta.link,
        rulesUrl: raw.meta.rules?.url ?? null,
        pageText: raw.pageText,
        rulesText: raw.rulesText,
        phones: overlay.phones,
        hosts: overlay.hosts,
      });
      if (!checked.ok) {
        result.status = "refused";
        result.problems = checked.rejected;
      } else {
        writeRecord(root, { station: item.station, slug: item.slug, by: "pipeline", at: pacificIso(now).slice(0, 10), basis: item.basis, contest: checked.contest, windows: checked.windows, rejected: checked.rejected });
        result.status = "accepted";
        result.problems = checked.rejected;
      }
    } catch (error) {
      result.status = "refused";
      result.problems = [{ field: "file", reason: error.message }];
    }
    rmSync(file, { force: true });
    log(`  ${item.station}/${item.slug}: ${result.status}${result.problems.length ? `, ${result.problems.length} to review` : ""}`);
  }
  rmSync(where.extracted, { recursive: true, force: true });
  const run = readJson(where.lastRun, {});
  writeFileSync(where.lastRun, `${JSON.stringify({ ...run, extraction: results }, null, 2)}\n`);
  return results;
}
