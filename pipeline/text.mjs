// Reading station text carefully: turning HTML into plain text, finding a quote in it,
// and pulling out the few kinds of fact the validator checks by itself (phone numbers,
// times of day, days of the week, dates).
//
// Nothing here guesses. Each parser returns what the words say, and the validator then
// asks whether the extractor's value is in that set.

import { dowOf, isYmd } from "../site/js/time.js";

// ---- HTML to text ----------------------------------------------------------

const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", bull: "\u2022", middot: "\u00b7",
  reg: "\u00ae", copy: "\u00a9", trade: "\u2122", deg: "\u00b0", cent: "\u00a2", frac12: "\u00bd",
};

/** Turn &amp;, &#8217; and &#x2019; into the characters they stand for. Unknown names are left alone. */
export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});/gi, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || code === 0) return whole;
      return String.fromCodePoint(code);
    }
    return Object.hasOwn(NAMED, body.toLowerCase()) ? NAMED[body.toLowerCase()] : whole;
  });
}

const BLOCK = "p|div|h[1-6]|li|ul|ol|tr|table|section|article|blockquote|header|footer|figure|figcaption";

/**
 * The words a person would read on the page, one block per line. Scripts, styles and
 * comments are dropped whole; tags are dropped; entities are decoded last, so an encoded
 * "&lt;script&gt;" comes out as harmless text and is never read as a tag.
 */
export function htmlToText(html) {
  const text = String(html ?? "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(new RegExp(`</?(?:${BLOCK})\\b[^>]*>`, "gi"), "\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[\s\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

// ---- finding a quote -------------------------------------------------------

// The only differences a quote is forgiven: the kind of quote mark or dash, and how much
// white space sits between words. Letters, digits, case and punctuation must match.
const SAME = {
  "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u2032": "'", "\u00b4": "'", "`": "'",
  "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u2033": '"',
  "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-", "\u2212": "-",
};
const isSpace = (ch) => /[\s\u00a0\u200b\u200c\u200d\ufeff]/.test(ch);

/** The text with quote marks, dashes and white space made uniform, and a map back to where each character came from. */
function squash(text) {
  let out = "";
  const from = [];
  let gap = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (isSpace(ch)) {
      gap = out.length > 0;
      continue;
    }
    if (gap) {
      out += " ";
      from.push(i - 1);
      gap = false;
    }
    out += SAME[ch] ?? ch;
    from.push(i);
  }
  return { out, from };
}

export const normalize = (text) => squash(String(text ?? "")).out;

/**
 * Find a quote in a source text. Returns the source's own words for it (so what gets
 * stored is verbatim), or null when the quote is not there.
 */
export function locate(source, quote) {
  const needle = normalize(decodeEntities(quote));
  if (!needle) return null;
  const { out, from } = squash(String(source ?? ""));
  const at = out.indexOf(needle);
  if (at === -1) return null;
  const slice = String(source).slice(from[at], from[at + needle.length - 1] + 1);
  return slice.replace(/[\s\u00a0]+/g, " ").trim();
}

export const wordCount = (text) => normalize(text).split(" ").filter(Boolean).length;

// ---- numbers ---------------------------------------------------------------

// A North American phone number as people write it: (916) 866-1005, 916-866-1005,
// 1-800-850-1051, 1 (800) 850-1051, 916.866.1005. Only phone punctuation may sit between
// the groups, so digits scattered through a sentence never add up to a number.
const PHONE = /(?<![\d$.,-])(?:\+?1[\s.-]{0,2})?(?:\(\d{3}\)|\d{3})[\s.-]{0,2}\d{3}[\s.-]{1,2}\d{4}(?![\d-])|(?<![\d$.,-])\+?1?\d{10}(?!\d)/g;

/** Every phone number written in a text, as { raw, tel } with tel in +1XXXXXXXXXX form. */
export function findPhones(text) {
  const found = [];
  for (const match of String(text ?? "").matchAll(PHONE)) {
    const digits = match[0].replace(/\D/g, "");
    const ten = digits.length === 11 && digits[0] === "1" ? digits.slice(1) : digits;
    if (ten.length === 10) found.push({ raw: match[0], tel: `+1${ten}` });
  }
  return found;
}

/** The text with every phone number taken out, so its digits are not counted twice. */
export const stripPhones = (text) => String(text ?? "").replace(PHONE, " ");

/** The numbers written in a text, as plain digit strings: "$1,000 at 6AM" gives ["1000", "6"]. */
export function digitRuns(text) {
  return (String(text ?? "").replace(/(\d),(?=\d{3}\b)/g, "$1").match(/\d+/g) || []).map((run) => run.replace(/^0+(?=\d)/, ""));
}

// ---- times of day ----------------------------------------------------------

const toMinutes = (hour, minute, half) => {
  const h = Number(hour);
  const m = Number(minute || 0);
  if (h < 1 || h > 12 || m > 59) return null;
  return ((h % 12) + (half === "p" ? 12 : 0)) * 60 + m;
};

/**
 * Every time of day written in a text, in minutes past midnight, in the order written.
 * "8:00am", "4 p.m.", "6AM", "noon" and "midnight" are read as written. In "8:25 and
 * 9:35 PM" or "2 to 7 PM" the first time borrows the AM or PM of the second. A bare
 * number with no AM or PM near it is not a time.
 */
export function timesInOrder(text) {
  const s = normalize(text).toLowerCase();
  const found = []; // [position in the text, minutes]
  const half = "(a|p)\\.?\\s?m\\b\\.?";
  for (const m of s.matchAll(new RegExp(`(?<![\\d:$.])(\\d{1,2})(?::(\\d{2}))?\\s?${half}`, "g"))) {
    const t = toMinutes(m[1], m[2], m[3]);
    if (t !== null) found.push([m.index, t]);
  }
  for (const m of s.matchAll(new RegExp(`(?<![\\d:$.])(\\d{1,2})(?::(\\d{2}))?\\s?(?:-|to|and|until|through)\\s?(\\d{1,2})(?::(\\d{2}))?\\s?${half}`, "g"))) {
    const t = toMinutes(m[1], m[2], m[5]);
    if (t !== null) found.push([m.index, t]);
  }
  for (const m of s.matchAll(/\bnoon\b/g)) found.push([m.index, 720]);
  for (const m of s.matchAll(/\bmidnight\b/g)) found.push([m.index, 0]);
  return found.sort((a, b) => a[0] - b[0]).map(([, minutes]) => minutes);
}

/** The times of day a text names, as a set of minutes past midnight. */
export const parseTimes = (text) => new Set(timesInOrder(text));

// ---- days of the week ------------------------------------------------------

// Full names in any case. Short forms only with a capital, as a station writes them
// ("Mon-Fri"), so that ordinary words like "sat" and "sun" are not read as days.
const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_SHORT = { Sun: 0, Mon: 1, Tue: 2, Tues: 2, Wed: 3, Thu: 4, Thur: 4, Thurs: 4, Fri: 5, Sat: 6 };
const dayNumber = (word) => (Object.hasOwn(DAY_SHORT, word) ? DAY_SHORT[word] : DAY_NAMES.indexOf(word.toLowerCase().replace(/s$/, "")));

/**
 * The days of the week a text names, as a set of 0 to 6 (0 is Sunday).
 * "Tuesdays and Thursdays" is {2, 4}. "Monday to Friday", "Monday through Friday",
 * "weekdays" and "weeknights" are {1..5}. "Every day" and "daily" are all seven.
 */
export function parseDays(text) {
  const raw = normalize(text);
  const out = new Set();
  const read = (word) => {
    const n = dayNumber(word);
    return n >= 0 ? n : null;
  };
  const one = new RegExp(`\\b(${DAY_NAMES.map((d) => `[${d[0].toUpperCase()}${d[0]}]${d.slice(1)}s?`).join("|")}|${Object.keys(DAY_SHORT).join("|")})\\b`, "g");
  const range = new RegExp(`${one.source}\\.?\\s?(?:-|to|through|thru)\\s?${one.source}`, "g");
  for (const m of raw.matchAll(range)) {
    const a = read(m[1]);
    const b = read(m[2]);
    if (a === null || b === null) continue;
    for (let d = a; ; d = (d + 1) % 7) {
      out.add(d);
      if (d === b) break;
    }
  }
  for (const m of raw.matchAll(one)) {
    const n = read(m[1]);
    if (n !== null) out.add(n);
  }
  const s = raw.toLowerCase();
  if (/\bweek(?:day|night)s?\b/.test(s)) for (const d of [1, 2, 3, 4, 5]) out.add(d);
  if (/\bweekends?\b/.test(s)) for (const d of [0, 6]) out.add(d);
  if (/\b(?:every ?day|each day|daily|seven days a week|7 days a week)\b/.test(s)) for (let d = 0; d < 7; d += 1) out.add(d);
  return out;
}

// ---- dates -----------------------------------------------------------------

const MONTHS = ["jan(?:uary)?", "feb(?:ruary)?", "mar(?:ch)?", "apr(?:il)?", "may", "june?", "july?", "aug(?:ust)?", "sep(?:t|tember)?", "oct(?:ober)?", "nov(?:ember)?", "dec(?:ember)?"];

/**
 * Do these words state this date? Returns null when they do, or the reason they do not.
 *
 * The words must name the month and the day of the month. They must also pin the year:
 * either the year is written, or a weekday is written and it is the right weekday for
 * that date. A written year or weekday that disagrees with the date is a refusal, so
 * "Friday, December 31, 2026" does not pass (that day is a Thursday).
 */
export function dateProblem(ymd, text) {
  if (!isYmd(ymd)) return "not a real calendar date";
  const [year, month, day] = ymd.split("-").map(Number);
  const raw = normalize(text);
  const s = raw.toLowerCase();
  const numbers = digitRuns(s).map(Number);
  // "may" is also an ordinary word, so the month of May has to be written with its capital.
  const named = month === 5 ? /\bMay\b/.test(raw) : new RegExp(`\\b${MONTHS[month - 1]}\\b\\.?`).test(s);
  const slashed = new RegExp(`(?<!\\d)0?${month}/0?${day}(?!\\d)`).test(s);
  if (!named && !slashed) return "the quote does not name the month";
  if (!slashed && !numbers.includes(day)) return "the quote does not give the day of the month";
  const years = numbers.filter((n) => n >= 1990 && n <= 2100);
  const weekdays = parseDays(raw);
  if (years.length && !years.includes(year)) return `the quote gives a different year (${years.join(", ")})`;
  if (weekdays.size && !weekdays.has(dowOf(ymd))) return "the weekday in the quote is not the weekday of that date";
  if (!years.length && !weekdays.size) return "the quote gives no year and no weekday, so the year would be a guess";
  return null;
}

// ---- what a page names -------------------------------------------------------

// Words a station uses when a contest's plan changes. A page that starts to use one is
// not passed as a harmless edit, even if no number on it moved.
const NOTICE = /\b(cancel\w*|postpon\w*|suspend\w*|reschedul\w*|delay\w*|extend\w*|no longer|new dates?|new times?|new deadline|has ended|have ended|is over|is closed|are closed|changed?|changes|instead|correction)\b/g;

/**
 * Everything in a text that reads as a hard fact, by kind: the numbers written in it, the
 * phone numbers, the days of the week, the times of day and the months, and any word of
 * notice that a plan has changed ("postponed", "new dates"). Each is a sorted list with
 * no repeats, so saying a thing twice, or in another place, changes nothing.
 *
 * It is kept with a contest's checked record. When the station saves the page again, the
 * new page's lists are compared with these: a page that names a time, a date, an amount
 * or a phone number it did not name before, or has stopped naming one, is not the page
 * the facts were checked against.
 */
export function pageFacts(text) {
  const raw = normalize(text);
  const lower = raw.toLowerCase();
  const sorted = (list, order) => [...new Set(list)].sort(order);
  return {
    numbers: sorted(digitRuns(stripPhones(raw)), (a, b) => Number(a) - Number(b) || a.localeCompare(b)),
    phones: sorted(findPhones(raw).map((phone) => phone.tel)),
    days: sorted(parseDays(raw), (a, b) => a - b),
    times: sorted(timesInOrder(raw), (a, b) => a - b),
    // As in dateProblem(): "may" is also an ordinary word, so May counts only with its capital.
    notices: sorted([...lower.matchAll(NOTICE)].map((match) => match[1])),
    months: MONTHS.map((month, i) => (i === 4 ? /\bMay\b/.test(raw) : new RegExp(`\\b${month}\\b`).test(lower)) ? i + 1 : 0).filter(Boolean),
  };
}
