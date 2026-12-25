// The stations' standing rules, as arithmetic.
//
// Prize waits: Now 100.5 contest rules, rule 3.
//   https://now100fm.com/kzzo-now-100-5-contest-rules/
// Cash contest 60-day rule: the cash contest's official rules.
//
// A win looks like:
//   { id, prize, station: "now" | "knci" | "mix" | "other", date: "YYYY-MM-DD" | null,
//     year: 2019 | null, value: number | null, confirm: boolean }
// A win has either a full date or only a year. A win with no value never starts a clock.

import { addDays, addMonths, daysBetween } from "./time.js";

/** Stations whose prizes count toward the waits and the cash contest rule. */
export const GROUP_STATIONS = ["now", "knci", "mix"];

export const TIERS = [
  { upTo: 100, days: 30, words: "30 days", range: "up to $100" },
  { upTo: 499, days: 90, words: "90 days", range: "$101 to $499" },
  { upTo: 999, months: 6, words: "6 months", range: "$500 to $999" },
  { upTo: Infinity, months: 12, words: "12 months", range: "$1,000 or more" },
];

const LONGEST_WAIT_MONTHS = 12;
export const CASH_WINDOW_DAYS = 60;
export const CASH_LIMIT = 600;
export const TAX_FORM_THRESHOLD = 600;

export const hasValue = (win) => typeof win.value === "number" && Number.isFinite(win.value) && win.value >= 0;
const counts = (win) => GROUP_STATIONS.includes(win.station);

/** The wait a prize of this value starts. A value that falls between two listed ranges, such as $100.50, takes the longer wait. */
export function tierFor(value) {
  if (value <= 100) return TIERS[0];
  if (value < 500) return TIERS[1];
  if (value < 1000) return TIERS[2];
  return TIERS[3];
}

/**
 * The day a win happened, for counting. A win remembered only by its year is counted
 * from the last day it could have been: December 31 of that year, or today if that is still ahead.
 */
export function winDay(win, today) {
  if (win.date) return win.date;
  if (win.year) {
    const end = `${win.year}-12-31`;
    return end > today ? today : end;
  }
  return null;
}

/** The first day she can win again after this win, or null when the value is unknown. */
export function clearDate(win, today) {
  if (!hasValue(win)) return null;
  const day = winDay(win, today);
  if (!day) return null;
  const tier = tierFor(win.value);
  return tier.days ? addDays(day, tier.days) : addMonths(day, tier.months);
}

/**
 * Can she win right now?
 *   { state: "clear" }
 *   { state: "hold", until, daysLeft, win, tier, unknown: [wins] }
 *   { state: "needs-value", unknown: [wins] }
 */
export function eligibility(wins, today) {
  let hold = null;
  const unknown = [];
  for (const win of wins) {
    if (!counts(win)) continue;
    const day = winDay(win, today);
    if (!day) continue;
    if (!hasValue(win)) {
      // Without a value this win could carry any wait up to the longest one.
      if (addMonths(day, LONGEST_WAIT_MONTHS) > today) unknown.push(win);
      continue;
    }
    const until = clearDate(win, today);
    if (until > today && (!hold || until > hold.until)) {
      hold = { until, win, tier: tierFor(win.value) };
    }
  }
  if (hold) {
    return { state: "hold", ...hold, daysLeft: daysBetween(today, hold.until), unknown };
  }
  if (unknown.length) return { state: "needs-value", unknown };
  return { state: "clear", unknown };
}

/**
 * The cash contest rule: $600 or more from the three stations in the 60 days before
 * a prize award means she cannot take the $1,000.
 *   { state: "clear", total }
 *   { state: "hold", until, total }
 *   { state: "needs-value", total, unknown: [wins] }
 * A win exactly 60 days old still counts, so the hold lifts on day 61.
 */
export function cashRule(wins, today) {
  const recent = [];
  const unknown = [];
  for (const win of wins) {
    if (!counts(win)) continue;
    const day = winDay(win, today);
    if (!day || day > today) continue;
    if (daysBetween(day, today) > CASH_WINDOW_DAYS) continue;
    if (hasValue(win)) recent.push({ day, value: win.value });
    else unknown.push(win);
  }
  const total = recent.reduce((sum, w) => sum + w.value, 0);
  if (total >= CASH_LIMIT) {
    // Walk forward: drop the oldest wins until what remains is under the limit.
    recent.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    let remaining = total;
    let until = today;
    for (const w of recent) {
      remaining -= w.value;
      until = addDays(w.day, CASH_WINDOW_DAYS + 1);
      if (remaining < CASH_LIMIT) break;
    }
    return { state: "hold", until, total, unknown };
  }
  if (unknown.length) return { state: "needs-value", total, unknown };
  return { state: "clear", total, unknown };
}

/** Prize total for one calendar year, across every station she logs. */
export function yearTotal(wins, year) {
  let total = 0;
  let count = 0;
  let unvalued = 0;
  for (const win of wins) {
    const winYear = win.date ? Number(win.date.slice(0, 4)) : win.year;
    if (winYear !== year) continue;
    count += 1;
    if (hasValue(win)) total += win.value;
    else unvalued += 1;
  }
  return { total, count, unvalued };
}

/** Newest first. Year-only wins sort after dated wins of the same year. */
export function sortWins(wins) {
  const key = (win) => (win.date ? win.date + "~" : win.year ? `${win.year}-00-00` : "0000");
  return [...wins].sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
}
