// Pacific time, always. Nothing in here reads the device's time zone.
//
// Two kinds of value are used:
//   - an instant (a Date), for "now" and for countdown targets
//   - a civil day, as a "YYYY-MM-DD" string, for everything a rule counts in days or months
// Civil-day math runs on UTC midnights, so no zone or daylight saving change can shift it.

export const TZ = "America/Los_Angeles";

const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
});

const pad = (n) => String(n).padStart(2, "0");

/** The Pacific calendar date, weekday and clock time of an instant. */
export function pacificParts(date = new Date()) {
  const out = {};
  for (const part of partsFormat.formatToParts(date)) out[part.type] = part.value;
  const y = Number(out.year);
  const m = Number(out.month);
  const d = Number(out.day);
  const h = Number(out.hour) % 24;
  const min = Number(out.minute);
  const s = Number(out.second);
  return { y, m, d, h, min, s, dow: DOW[out.weekday], ymd: `${y}-${pad(m)}-${pad(d)}`, minutes: h * 60 + min };
}

// ---- civil days ---------------------------------------------------------

export function isYmd(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

const toUtc = (ymd) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};

const fromUtc = (ms) => {
  const t = new Date(ms);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
};

export function addDays(ymd, n) {
  return fromUtc(toUtc(ymd) + n * 86400000);
}

/** Add calendar months, clamping to the last day of a short month (Aug 31 + 6 months = Feb 28 or 29). */
export function addMonths(ymd, n) {
  const [y, m, d] = ymd.split("-").map(Number);
  const index = m - 1 + n;
  const year = y + Math.floor(index / 12);
  const month = ((index % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${pad(month + 1)}-${pad(Math.min(d, lastDay))}`;
}

/** Whole days from a to b. Positive when b is later. */
export function daysBetween(a, b) {
  return Math.round((toUtc(b) - toUtc(a)) / 86400000);
}

/** Day of week of a civil day, 0 = Sunday. */
export function dowOf(ymd) {
  return new Date(toUtc(ymd)).getUTCDay();
}

// ---- Pacific wall time to an instant ------------------------------------

function offsetAt(ms) {
  const p = pacificParts(new Date(ms));
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(ms / 1000) * 1000;
}

/** The instant at which Pacific clocks read `minutes` past midnight on `ymd`. */
export function pacificInstant(ymd, minutes = 0) {
  const wall = toUtc(ymd) + minutes * 60000;
  let guess = wall - offsetAt(wall);
  guess = wall - offsetAt(guess);
  return new Date(guess);
}

// ---- words ---------------------------------------------------------------

const civilFormat = (options) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options });
const longDay = civilFormat({ weekday: "long", month: "long", day: "numeric" });
const longDayYear = civilFormat({ weekday: "long", month: "long", day: "numeric", year: "numeric" });
const shortDay = civilFormat({ month: "short", day: "numeric" });
const shortDayYear = civilFormat({ month: "short", day: "numeric", year: "numeric" });
const weekdayShort = civilFormat({ weekday: "short" });
const weekdayLong = civilFormat({ weekday: "long" });
const monthShort = civilFormat({ month: "short" });

const noon = (ymd) => new Date(toUtc(ymd) + 12 * 3600000);

/** "Tuesday, January 12", with the year added when it is not `thisYear`. */
export function sayDay(ymd, thisYear) {
  const year = Number(ymd.slice(0, 4));
  return (thisYear && year !== thisYear ? longDayYear : longDay).format(noon(ymd));
}

/** "Jan 12", or "Jan 12, 2027" when the year differs. */
export function sayShortDay(ymd, thisYear) {
  const year = Number(ymd.slice(0, 4));
  return (thisYear && year !== thisYear ? shortDayYear : shortDay).format(noon(ymd));
}

export const sayWeekdayShort = (ymd) => weekdayShort.format(noon(ymd));
export const sayWeekday = (ymd) => weekdayLong.format(noon(ymd));
export const sayMonthShort = (ymd) => monthShort.format(noon(ymd));

/** Minutes past midnight as "8 AM", "8:25 PM", "noon". */
export function sayTime(minutes) {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  if (h === 12 && m === 0) return "noon";
  if (h === 0 && m === 0) return "midnight";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}${m ? ":" + pad(m) : ""} ${h < 12 ? "AM" : "PM"}`;
}

/** An instant as Pacific words: "Thursday, December 24 at 9:40 PM". */
export function sayInstant(date) {
  const p = pacificParts(date);
  return `${sayDay(p.ymd)} at ${sayTime(p.minutes)}`;
}

/** "Good morning." from 4 AM, "Good afternoon." from noon, "Good evening." from 5 PM, by the Pacific hour. */
export function greeting(hour) {
  if (hour >= 4 && hour < 12) return "Good morning.";
  if (hour >= 12 && hour < 17) return "Good afternoon.";
  return "Good evening.";
}

// Runs that must not be split across two lines: a phone number, a clock time, "90-day".
const RUNS = /(?:\(\d{3}\) ?|\b(?:1-)?\d{3}-)\d{3}-\d{4}\b|\b\d{1,2}(?::\d{2})? ?[AaPp]\.?[Mm]\b\.?|\b\d+-(?:day|month)\b/g;

/**
 * Text as a list of parts, each { text, keep }. `keep` is true for a run that has to stay
 * on one line. The parts joined together are always the text that came in.
 */
export function keepRuns(text) {
  const value = String(text ?? "");
  const parts = [];
  let from = 0;
  for (const match of value.matchAll(RUNS)) {
    if (match.index > from) parts.push({ text: value.slice(from, match.index), keep: false });
    parts.push({ text: match[0], keep: true });
    from = match.index + match[0].length;
  }
  if (from < value.length) parts.push({ text: value.slice(from), keep: false });
  return parts;
}

// ---- a preview moment ------------------------------------------------------

const PREVIEW_FROM = Date.UTC(2020, 0, 1);
const PREVIEW_TO = Date.UTC(2101, 0, 1);

/**
 * The instant named by ?at= in the address, in milliseconds, or null. Anything that is not
 * a plain date or date and time between 2020 and 2100 is ignored, so a mistyped or absurd
 * value shows the desk as of now and never a page that cannot be drawn.
 */
export function previewMoment(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time < PREVIEW_FROM || time >= PREVIEW_TO) return null;
  return time;
}

/** Split a span of milliseconds into days, hours, minutes and seconds. Never negative. */
export function splitSpan(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}
