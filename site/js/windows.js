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

import { addDays, dowOf, pacificInstant, sayTime } from "./time.js";

export const DEFAULT_EARLY = 5;
export const DEFAULT_LATE = 15;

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
    return [{ at: win.start, start: win.start, end: win.end }];
  }
  const early = Number.isFinite(win.early) ? win.early : DEFAULT_EARLY;
  const late = Number.isFinite(win.late) ? win.late : DEFAULT_LATE;
  return [...win.times].sort((a, b) => a - b).map((at) => ({ at, start: at - early, end: at + late }));
}

/** Confirmed windows that are live at this Pacific moment. `now` comes from pacificParts(). */
export function liveNow(windows, now) {
  const live = [];
  for (const win of windows) {
    if (!isConfirmed(win)) continue;
    for (const span of spansOn(win, now.ymd)) {
      if (now.minutes >= span.start && now.minutes < span.end) {
        live.push({ window: win, ymd: now.ymd, ...span });
      }
    }
  }
  return live.sort((a, b) => a.end - b.end);
}

/**
 * The next confirmed span that has not started yet, looking up to `horizon` days ahead.
 * Returns { window, ymd, at, start, end, instant } or null. `instant` is the listed time.
 */
export function nextUp(windows, now, horizon = 400) {
  const confirmed = windows.filter(isConfirmed);
  for (let i = 0; i <= horizon; i += 1) {
    const ymd = addDays(now.ymd, i);
    let best = null;
    for (const win of confirmed) {
      for (const span of spansOn(win, ymd)) {
        if (i === 0 && span.start <= now.minutes) continue;
        if (!best || span.start < best.start) best = { window: win, ymd, ...span };
      }
    }
    if (best) return { ...best, instant: pacificInstant(best.ymd, best.at) };
  }
  return null;
}

/**
 * The next `days` days as an agenda. Confirmed windows become one row per day; a day's
 * listed times are gathered into that row. Contest deadlines falling in range are added.
 * Unconfirmed windows that could run in range are returned separately, once each.
 */
export function agenda(board, today, days = 7) {
  const windows = board.windows || [];
  const contests = board.contests || [];
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const ymd = addDays(today, i);
    const items = [];
    for (const win of windows) {
      if (!isConfirmed(win)) continue;
      const spans = spansOn(win, ymd);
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

/** Open, opens, closes, closed or unconfirmed, from a contest's dates. */
export function contestStatus(contest, today) {
  if (contest.confirmed === false) return { state: "unconfirmed" };
  if (contest.opens && today < contest.opens) return { state: "opens", date: contest.opens };
  if (contest.closes && today > contest.closes) return { state: "closed", date: contest.closes };
  if (contest.closes) return { state: "closes", date: contest.closes };
  return { state: "open" };
}
