// On-air windows: when to listen, and whether one is live right now.
//
// A window looks like:
//   { id, contestId, label, days: [0-6, 0 = Sunday], from, to, confirmed,
//     times: [minutes past midnight, ...], early, late        <- a "times" window
//     start, end                                              <- or a "range" window
//     action: "call" | "text", phones: [station ids], live, how, tip }
//
// A "times" window is live from `early` minutes before each listed time to `late` minutes
// after it (announcement drift plus the 10-minute callback). A "range" window is live from
// start to end. A window that is not confirmed is never live.
//
// A span belongs to the day its listed time falls on, and is measured in minutes from that
// day's midnight. It may reach past either end of the day: a midnight time starts at -5,
// an 11:50 PM time ends at 1445, and a range from 11:30 PM to 12:30 AM runs 1410 to 1470.
// liveNow() and nextUp() look at the neighbouring days for that reason. They count in clock
// minutes, which is exact except for a span that runs through 2 AM on one of the two nights
// a year the clocks change.

import { addDays, dowOf, isYmd, pacificInstant, sayTime } from "./time.js";

export const DEFAULT_EARLY = 5;
export const DEFAULT_LATE = 15;
const DAY = 24 * 60;

// ---- a board that is safe to draw -------------------------------------------

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const isDateOrNone = (value) => value === null || value === undefined || isYmd(value);
const isMinute = (value, max) => Number.isFinite(value) && value >= 0 && value <= max;

function cleanContest(raw) {
  if (!isObject(raw) || !isText(raw.id) || !isText(raw.title)) return null;
  const contest = { ...raw };
  // A date the desk cannot read is not a date it may act on. Without it the desk cannot say
  // whether the contest is open, so it says "Unconfirmed" and never "Open".
  for (const field of ["opens", "closes"]) {
    if (!isDateOrNone(contest[field])) {
      contest[field] = null;
      contest.confirmed = false;
    }
  }
  for (const field of ["todo", "track"]) if (!isText(contest[field])) delete contest[field];
  contest.steps = Array.isArray(raw.steps) ? raw.steps.filter(isText) : [];
  if (Array.isArray(raw.names)) contest.names = raw.names.filter((n) => isObject(n) && isText(n.name) && isText(n.station));
  else delete contest.names;
  return contest;
}

function cleanWindow(raw) {
  if (!isObject(raw) || !isText(raw.id) || !isText(raw.label)) return null;
  // A window is a time to be by the radio. One whose days, dates or times cannot be read is
  // left out whole: the desk does not guess at when to listen.
  if (!Array.isArray(raw.days) || !raw.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return null;
  if (!isDateOrNone(raw.from) || !isDateOrNone(raw.to)) return null;
  if (Array.isArray(raw.times)) {
    if (!raw.times.length || !raw.times.every((t) => isMinute(t, DAY - 1))) return null;
  } else if (!isMinute(raw.start, DAY - 1) || !isMinute(raw.end, DAY)) {
    return null;
  }
  return { ...raw, phones: Array.isArray(raw.phones) ? raw.phones.filter(isText) : [] };
}

/**
 * A board as fetched or saved, made safe to draw: a copy with every entry the page could
 * trip over left out or made harmless, or null when it is not a board at all. Nothing is
 * filled in or guessed. `skipped` counts the contests, windows and phones left out, so the
 * page can say that part of the board is missing.
 */
export function cleanBoard(raw) {
  if (!isObject(raw) || !isObject(raw.phones) || !Array.isArray(raw.contests) || !Array.isArray(raw.windows)) return null;
  let skipped = 0;
  const phones = {};
  for (const [id, phone] of Object.entries(raw.phones)) {
    if (isObject(phone) && isText(phone.name) && isText(phone.tel)) phones[id] = phone;
    else skipped += 1;
  }
  const contests = [];
  const ids = new Set();
  for (const entry of raw.contests) {
    const contest = cleanContest(entry);
    // Two contests with one id would share one place in the page and one checkbox.
    if (!contest || ids.has(contest.id)) {
      skipped += 1;
      continue;
    }
    ids.add(contest.id);
    contests.push(contest);
  }
  const windows = [];
  for (const entry of raw.windows) {
    const win = cleanWindow(entry);
    if (win) windows.push(win);
    else skipped += 1;
  }
  // For the three stations the desk knows, the number it dials is the verified one, whatever
  // the board holds: a missing, malformed or different number never reaches a Call button.
  for (const [id, sure] of Object.entries(FALLBACK_PHONES)) {
    phones[id] = { ...sure, ...(phones[id] || {}), tel: sure.tel, show: sure.show };
  }
  return {
    ...raw,
    checked: typeof raw.checked === "string" ? raw.checked : null,
    stale: Array.isArray(raw.stale) ? raw.stale.filter(isText) : [],
    phones,
    contests,
    windows,
    skipped,
  };
}

/**
 * The three stations' numbers, for the one case where no board has ever loaded on this
 * phone. They are the verified numbers, and a test holds them to site/board.json.
 */
export const FALLBACK_PHONES = {
  now: { name: "Now 100.5", tel: "+19168661005", show: "(916) 866-1005", use: "Call and text line", text: true },
  knci: { name: "New Country 105.1", tel: "+18008501051", show: "1-800-850-1051", use: "Cash contest callback line", text: false },
  mix: { name: "Mix 96", tel: "+19169999696", show: "(916) 999-9696", use: "Cash contest callback line", text: false },
};

export const isConfirmed = (win) => win.confirmed === true;
export const isRange = (win) => !Array.isArray(win.times);

/** Does this window run on this Pacific day at all? */
export function runsOn(win, ymd) {
  if (win.from && ymd < win.from) return false;
  if (win.to && ymd > win.to) return false;
  return Array.isArray(win.days) && win.days.includes(dowOf(ymd));
}

/** The live spans of a window on one day, in minutes past midnight, in order. */
export function spansOn(win, ymd) {
  if (!runsOn(win, ymd)) return [];
  if (isRange(win)) {
    if (!Number.isFinite(win.start) || !Number.isFinite(win.end)) return [];
    // An end earlier than the start is on the next day.
    const end = win.end < win.start ? win.end + DAY : win.end;
    return [{ at: win.start, start: win.start, end }];
  }
  const early = Number.isFinite(win.early) ? win.early : DEFAULT_EARLY;
  const late = Number.isFinite(win.late) ? win.late : DEFAULT_LATE;
  return [...win.times].sort((a, b) => a - b).map((at) => ({ at, start: at - early, end: at + late }));
}

/**
 * Confirmed windows that are live at this Pacific moment. `now` comes from pacificParts().
 * Each item is { window, ymd, at, start, end, endsIn }: `ymd` is the day the span belongs to
 * (yesterday for one still running after midnight, tomorrow for one that has started early),
 * `start` and `end` are minutes from that day's midnight, and `endsIn` is minutes left.
 * The one that ends soonest comes first.
 */
export function liveNow(windows, now) {
  const live = [];
  for (const win of windows) {
    if (!isConfirmed(win)) continue;
    for (const shift of [-1, 0, 1]) {
      const ymd = shift === 0 ? now.ymd : addDays(now.ymd, shift);
      const minutes = now.minutes - shift * DAY;
      for (const span of spansOn(win, ymd)) {
        if (minutes >= span.start && minutes < span.end) {
          live.push({ window: win, ymd, ...span, endsIn: span.end - minutes });
        }
      }
    }
  }
  return live.sort((a, b) => a.endsIn - b.endsIn);
}

/**
 * The next confirmed span that has not started yet, looking up to `horizon` days ahead.
 * Returns { window, ymd, at, start, end, instant } or null. `instant` is the listed time.
 * A span that liveNow() already reports is never returned here.
 */
export function nextUp(windows, now, horizon = 400) {
  const confirmed = windows.filter(isConfirmed);
  let best = null;
  for (let i = 0; i <= horizon; i += 1) {
    // A span on the following day can start before midnight, so the day after the first
    // day with anything on it is looked at too before the earliest is chosen.
    if (best && best.day < i - 1) break;
    const ymd = addDays(now.ymd, i);
    for (const win of confirmed) {
      for (const span of spansOn(win, ymd)) {
        const begins = i * DAY + span.start; // minutes from today's midnight
        if (begins <= now.minutes) continue;
        if (!best || begins < best.begins) best = { begins, day: i, found: { window: win, ymd, ...span } };
      }
    }
  }
  return best ? { ...best.found, instant: pacificInstant(best.found.ymd, best.found.at) } : null;
}

/**
 * The next `days` days as an agenda. Confirmed windows become one row per day; a day's
 * listed times are gathered into that row. Contest deadlines falling in range are added.
 * Unconfirmed windows that could run in range are returned separately, once each.
 *
 * Pass `nowMinutes` (the Pacific minute of the day, from pacificParts()) to leave out
 * today's times that are already over. Without it, every one of today's times is listed.
 */
export function agenda(board, today, days = 7, nowMinutes = null) {
  const windows = board.windows || [];
  const contests = board.contests || [];
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const ymd = addDays(today, i);
    const items = [];
    for (const win of windows) {
      if (!isConfirmed(win)) continue;
      let spans = spansOn(win, ymd);
      if (i === 0 && Number.isFinite(nowMinutes)) spans = spans.filter((span) => span.end > nowMinutes);
      if (spans.length) items.push({ kind: "window", window: win, spans, sort: spans[0].start });
    }
    for (const contest of contests) {
      if (contest.closes === ymd) items.push({ kind: "closes", contest, sort: 24 * 60 });
      if (contest.opens === ymd && i > 0) items.push({ kind: "opens", contest, sort: -1 });
    }
    items.sort((a, b) => a.sort - b.sort);
    if (items.length) out.push({ ymd, items });
  }
  const last = addDays(today, days - 1);
  const possible = windows.filter((win) => {
    if (isConfirmed(win)) return false;
    for (let i = 0; i < days; i += 1) if (runsOn(win, addDays(today, i))) return true;
    return false;
  });
  return { days: out, possible, last };
}

/** "8 AM, 10 AM, noon, 2 PM and 4 PM" or "8:25 to 9:35 PM". */
export function sayTimes(win, spans) {
  if (isRange(win)) return sayRange(win.start, win.end);
  const times = (spans ? spans.map((s) => s.at) : [...win.times].sort((a, b) => a - b)).map(sayTime);
  if (times.length <= 1) return times.join("");
  return `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}`;
}

export function sayRange(start, end) {
  const a = sayTime(start);
  const b = sayTime(end);
  const sameHalf = a.slice(-2) === b.slice(-2) && /[AP]M$/.test(a);
  return `${sameHalf ? a.slice(0, -3) : a} to ${b}`;
}

/** [2, 4] becomes "Tuesdays and Thursdays"; Monday to Friday becomes "Weekdays" or "Weeknights". */
export function sayDays(win) {
  const names = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
  const days = [...(win.days || [])].sort((a, b) => a - b);
  if (days.join() === "1,2,3,4,5") {
    const evening = isRange(win) ? win.start >= 17 * 60 : win.times.every((t) => t >= 17 * 60);
    return evening ? "Weeknights" : "Weekdays";
  }
  if (days.length === 7) return "Every day";
  const words = days.map((d) => names[d]);
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/**
 * For a contest whose entry deadline has passed: the last day one of its confirmed on-air
 * windows still runs, when that day has not passed, with the window it belongs to.
 * Returns { date, window } or null. Both dates come from the board; nothing is worked out.
 */
export function onAirThrough(board, contest, today) {
  if (contestStatus(contest, today).state !== "closed") return null;
  let best = null;
  for (const win of board.windows || []) {
    if (!isConfirmed(win) || win.contestId !== contest.id || !win.to || win.to < today) continue;
    if (!best || win.to > best.date) best = { date: win.to, window: win };
  }
  return best;
}

/**
 * Open, opens, closes, closed or unconfirmed, from a contest's dates.
 * Like a window, a contest counts as confirmed only when the board says so outright:
 * `confirmed: true`, and no `confidence: "unconfirmed"` beside it. Anything else, a missing
 * flag included, reads "Unconfirmed" and never "Open".
 */
export function contestStatus(contest, today) {
  if (contest.confirmed !== true || contest.confidence === "unconfirmed") return { state: "unconfirmed" };
  if (contest.opens && today < contest.opens) return { state: "opens", date: contest.opens };
  if (contest.closes && today > contest.closes) return { state: "closed", date: contest.closes };
  if (contest.closes) return { state: "closes", date: contest.closes };
  return { state: "open" };
}
