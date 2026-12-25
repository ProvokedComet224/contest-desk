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
//
// Nothing here may answer "clear" on a guess. A win the desk cannot place in time (no date
// and no year, or only a year that has not ended yet) is reported as `undated` and holds
// the answer at "needs-value" until she gives it a date. The form never makes such a win;
// an edited backup file can.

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
/** The shortest wait any prize starts, in days: the first line of the table. */
export const SHORTEST_WAIT_DAYS = Math.min(...TIERS.filter((tier) => tier.days).map((tier) => tier.days));
export const CASH_WINDOW_DAYS = 60;
export const CASH_LIMIT = 600;
export const TAX_FORM_THRESHOLD = 600;

export const hasValue = (win) => typeof win.value === "number" && Number.isFinite(win.value) && win.value >= 0;
const counts = (win) => GROUP_STATIONS.includes(win.station);
// Money is added up in whole cents, so $182.42 + $296.28 + $121.30 is $600 and not $599.9999.
const cents = (value) => Math.round(value * 100);

/**
 * The wait a prize of this value starts. The rule lists whole-dollar ranges, so a value that
 * falls between two of them ($100.50, $499.99, $999.50) takes the longer wait.
 */
export function tierFor(value) {
  if (value <= 100) return TIERS[0];
  if (value <= 499) return TIERS[1];
  if (value <= 999) return TIERS[2];
  return TIERS[3];
}

/**
 * The day a win happened, for counting, or null when the desk cannot place it.
 * A win remembered only by its year is counted from the last day it could have been,
 * December 31 of that year. If that year has not ended, the last day it could have been is
 * today, and that moves every day, so no clock can be counted from it: it needs a date.
 */
export function winDay(win, today) {
  if (win.date) return win.date;
  if (win.year) {
    const end = `${win.year}-12-31`;
    return end > today ? null : end;
  }
  return null;
}

/** True for a win that needs a date before any rule can count from it. */
export function isUndated(win, today) {
  return winDay(win, today) === null;
}

/**
 * The day a wait counted in months ends. It ends on the same day of the month it began.
 * Where that month is too short to have such a day (six months from August 31), the wait
 * ends the day after that month does, March 1, and never a day early.
 */
export function waitEnd(day, months) {
  const end = addMonths(day, months);
  return Number(end.slice(8)) < Number(day.slice(8)) ? addDays(end, 1) : end;
}

/** The first day she can win again after this win, or null when the value is unknown. */
export function clearDate(win, today) {
  if (!hasValue(win)) return null;
  const day = winDay(win, today);
  if (!day) return null;
  const tier = tierFor(win.value);
  return tier.days ? addDays(day, tier.days) : waitEnd(day, tier.months);
}

/**
 * Can she win right now?
 *   { state: "clear", unknown: [], undated: [] }
 *   { state: "hold", until, daysLeft, win, tier, unknown: [wins], undated: [wins] }
 *   { state: "needs-value", unknown: [wins], undated: [wins] }
 * `unknown` lists every win that keeps the answer open: one with no value, or one with no
 * usable date. `undated` lists the ones among them that need a date, so the page can ask
 * for the right thing.
 */
export function eligibility(wins, today) {
  let hold = null;
  const unknown = [];
  const undated = [];
  for (const win of wins) {
    if (!counts(win)) continue;
    const day = winDay(win, today);
    if (!day) {
      // It could have been yesterday. Never call that clear.
      unknown.push(win);
      undated.push(win);
      continue;
    }
    if (!hasValue(win)) {
      // Without a value this win could carry any wait up to the longest one.
      if (waitEnd(day, LONGEST_WAIT_MONTHS) > today) unknown.push(win);
      continue;
    }
    const until = clearDate(win, today);
    if (until > today && (!hold || until > hold.until)) {
      hold = { until, win, tier: tierFor(win.value) };
    }
  }
  if (hold) {
    return { state: "hold", ...hold, daysLeft: daysBetween(today, hold.until), unknown, undated };
  }
  if (unknown.length) return { state: "needs-value", unknown, undated };
  return { state: "clear", unknown, undated };
}

/**
 * The cash contest rule: $600 or more from the three stations in the 60 days before
 * a prize award means she cannot take the $1,000.
 *   { state: "clear", total, unknown: [], undated: [] }
 *   { state: "hold", until, total, unknown: [wins], undated: [wins] }
 *   { state: "needs-value", total, unknown: [wins], undated: [wins] }
 * A win exactly 60 days old still counts, so the hold lifts on day 61.
 * `unknown` and `undated` mean what they mean in eligibility().
 */
export function cashRule(wins, today) {
  const recent = [];
  const unknown = [];
  const undated = [];
  for (const win of wins) {
    if (!counts(win)) continue;
    const day = winDay(win, today);
    if (!day) {
      // It could have been inside the 60 days. Never call that clear.
      unknown.push(win);
      undated.push(win);
      continue;
    }
    if (day > today) continue;
    if (daysBetween(day, today) > CASH_WINDOW_DAYS) continue;
    if (hasValue(win)) recent.push({ day, cents: cents(win.value) });
    else unknown.push(win);
  }
  const limit = cents(CASH_LIMIT);
  const totalCents = recent.reduce((sum, w) => sum + w.cents, 0);
  const total = totalCents / 100;
  if (totalCents >= limit) {
    // Walk forward: drop the oldest wins until what remains is under the limit.
    recent.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    let remaining = totalCents;
    let until = today;
    for (const w of recent) {
      remaining -= w.cents;
      until = addDays(w.day, CASH_WINDOW_DAYS + 1);
      if (remaining < limit) break;
    }
    return { state: "hold", until, total, unknown, undated };
  }
  if (unknown.length) return { state: "needs-value", total, unknown, undated };
  return { state: "clear", total, unknown, undated };
}

/**
 * True for a win whose longest possible wait is already over: a dated win more than twelve
 * months old, or one remembered by a year that ended more than twelve months ago. Its value
 * can no longer change when she is clear, so the page stops asking for it.
 */
export function waitOver(win, today) {
  const day = winDay(win, today);
  return Boolean(day) && waitEnd(day, LONGEST_WAIT_MONTHS) <= today;
}

/**
 * Both rules at once, for Today's headline.
 *   headline  "hold" when a prize wait holds her, "hold-at-least" when the only thing known
 *             is that a win with no value yet is inside the shortest wait, "cash-hold" when
 *             no prize wait holds her but the cash contest's rule does, otherwise
 *             "needs-value" or "clear"
 *   until     the later of the two hold dates, or null when neither rule holds her
 *   atLeast   for "hold-at-least": the day the shortest wait ends, counted from the newest
 *             win that has a date and no value. She is on hold until then whatever it was worth.
 *   prizes    what eligibility() says
 *   cash      what cashRule() says when it holds her, otherwise null
 * Pass `withCash` false when the board has no cash contest, and its rule is left out.
 */
export function standing(wins, today, withCash = true) {
  const prizes = eligibility(wins, today);
  const rule = withCash ? cashRule(wins, today) : null;
  const cash = rule && rule.state === "hold" ? rule : null;
  const dates = [prizes.state === "hold" ? prizes.until : null, cash ? cash.until : null].filter(Boolean).sort();
  // A win with a date and no value: every wait in the table is at least the shortest one.
  let atLeast = null;
  if (prizes.state === "needs-value" && !prizes.undated.length) {
    for (const win of prizes.unknown) {
      const least = addDays(winDay(win, today), SHORTEST_WAIT_DAYS);
      if (least > today && (!atLeast || least > atLeast)) atLeast = least;
    }
  }
  return {
    headline: atLeast ? "hold-at-least" : prizes.state === "clear" && cash ? "cash-hold" : prizes.state,
    until: dates.length ? dates[dates.length - 1] : null,
    atLeast,
    prizes,
    cash,
  };
}

/** Prize total for one calendar year, across every station she logs. */
export function yearTotal(wins, year) {
  let totalCents = 0;
  let count = 0;
  let unvalued = 0;
  for (const win of wins) {
    const winYear = win.date ? Number(win.date.slice(0, 4)) : win.year;
    if (winYear !== year) continue;
    count += 1;
    if (hasValue(win)) totalCents += cents(win.value);
    else unvalued += 1;
  }
  return { total: totalCents / 100, count, unvalued };
}

/** Newest first. Year-only wins sort after dated wins of the same year. */
export function sortWins(wins) {
  const key = (win) => (win.date ? win.date + "~" : win.year ? `${win.year}-00-00` : "0000");
  return [...wins].sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
}
