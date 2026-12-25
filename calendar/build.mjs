// Builds the public alert feed, site/calendar.ics, from site/board.json.
//
//   npm run calendar
//
// Her iPhone's Calendar subscribes to the feed and shows an alert before each on-air
// window and the day before entries close. Nothing personal is in it: the station
// schedule only, and only the phone numbers the board itself carries.
//
// What goes in
//   - one event for every time a confirmed window comes round, set to the same span the
//     desk calls live (windows.js), with an alert 5 minutes before that span opens
//   - one all-day event for every confirmed contest's last day to enter, with an alert at
//     9 AM the day before
//   - nothing unconfirmed: a window must be confirmed and so must its contest
//
// The same board always gives the same text, byte for byte
//   - No clock is read here. A feed needs a time stamp on every event (DTSTAMP), and a
//     stamp of "now" would change the file on every daily run. Each event carries one
//     fixed stamp instead. A subscribed calendar is replaced whole each time the phone
//     fetches it, so nothing reads the stamp to decide what changed.
//   - `checked`, which the daily run rewrites, is read for one thing only: where to place
//     a window that has no last day (see below). A board with no such window gives the
//     same feed however often it is checked.
//
// Occurrences already past stay in
//   A window with a first and a last day is written out in full, first day to last. The
//   phone swaps the whole calendar on each fetch, so dropping yesterday would only make
//   her past week go blank, and would change the file every day for nothing. An alert
//   whose moment has passed does not sound.
//
// A window with no last day
//   The station has stated no end, so the feed must not promise one. Such a window is
//   written from the day the board was last checked through HORIZON_DAYS after it. Each
//   daily check moves that edge forward. If the checks stop, the alerts run out two weeks
//   later, well after the desk has started saying the board may be out of date.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { FEED_NAME, calendarText, safeUrl } from "../site/js/ics.js";
import { addDays, daysBetween, isYmd, pacificParts, sayTime } from "../site/js/time.js";
import { DEFAULT_EARLY, DEFAULT_LATE, isConfirmed, isRange, spansOn } from "../site/js/windows.js";

export const BOARD_FILE = fileURLToPath(new URL("../site/board.json", import.meta.url));
export const FEED_PATH = fileURLToPath(new URL("../site/calendar.ics", import.meta.url));

/** How far past the last check a window with no last day is written. */
export const HORIZON_DAYS = 14;
/** The most days of one window that are ever written, so a mistyped year cannot make a huge file. */
export const MAX_RUN_DAYS = 400;
/** The stamp every event carries. Fixed, so that the same board gives the same file. */
export const FEED_STAMP = new Date(Date.UTC(2026, 11, 25, 0, 0, 0));

export const WINDOW_ALERT = "-PT5M"; // 5 minutes before the window opens
export const DEADLINE_ALERT = "-PT15H"; // 9 AM the day before an all-day event
export const FEED_REFRESH = "PT12H";
export const FEED_DESCRIPTION = "On-air contest windows and last days to enter, from the stations' own pages. The station's page and official rules always have the last word.";
export const UID_DOMAIN = "contest-desk";

const pad = (n) => String(n).padStart(2, "0");
const isMinute = (value) => Number.isInteger(value) && value >= 0 && value < 1440;

/** A contest may appear in the feed only when the board says it is confirmed. */
const contestConfirmed = (contest) => Boolean(contest) && contest.confirmed === true && contest.confidence !== "unconfirmed";

/** Ids go into event ids as they are, with anything unusual percent-encoded. */
const uidPart = (id) => encodeURIComponent(String(id));

/** A phone from the board's own list, or null. The number shown is always the one that would be dialled. */
function boardPhone(board, id) {
  const phone = board.phones && Object.hasOwn(board.phones, id) ? board.phones[id] : null;
  if (!phone || typeof phone.tel !== "string" || !/^\+1\d{10}$/.test(phone.tel) || !phone.name) return null;
  const digits = phone.tel.slice(2);
  const shown = String(phone.show || "").replace(/\D/g, "");
  const show = shown === digits || shown === `1${digits}` ? String(phone.show) : `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  return { name: String(phone.name), show };
}

/** Why a window cannot be written, or "" when it can. */
function windowProblem(win) {
  if (!win.id) return "it has no id";
  if (!Array.isArray(win.days) || !win.days.length || !win.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return "its days are not days of the week";
  if (win.from != null && !isYmd(win.from)) return "its first day is not a date";
  if (win.to != null && !isYmd(win.to)) return "its last day is not a date";
  if (win.from && win.to && win.to < win.from) return "its last day is before its first";
  if (isRange(win)) {
    // As on the desk, an end earlier than the start is on the next day (see spansOn).
    if (!isMinute(win.start) || !Number.isInteger(win.end) || win.end < 0 || win.end > 1440 || win.end === win.start) return "its start and end are not a span of time";
  } else if (!win.times.length || !win.times.every(isMinute)) {
    return "its times are not times of day";
  } else if (new Set(win.times).size !== win.times.length) {
    return "it lists a time twice";
  } else {
    const early = Number.isFinite(win.early) ? win.early : DEFAULT_EARLY;
    const late = Number.isFinite(win.late) ? win.late : DEFAULT_LATE;
    if (!Number.isInteger(early) || !Number.isInteger(late) || early < 0 || late < 0 || early + late === 0 || early + late > 1440) return "its early and late margins are not whole minutes";
  }
  return "";
}

/** The first and last day to write for a window, or a reason there is none. */
function runOf(win, checkedDay) {
  if (win.to) {
    const first = win.from || checkedDay;
    if (!first) return { why: "it has no first day and the board does not say when it was checked" };
    const cap = addDays(first, MAX_RUN_DAYS - 1);
    return win.to > cap ? { first, last: cap, cut: true } : { first, last: win.to };
  }
  if (!checkedDay) return { why: "it has no last day and the board does not say when it was checked" };
  const first = win.from && win.from > checkedDay ? win.from : checkedDay;
  return { first, last: addDays(checkedDay, HORIZON_DAYS) };
}

function windowEvents(board, win, contest, run) {
  const events = [];
  const phones = (Array.isArray(win.phones) ? win.phones : []).map((id) => boardPhone(board, id)).filter(Boolean);
  const verb = win.action === "text" ? "Text" : "Call";
  const what = String(win.how || win.live || win.label || contest.title);
  const link = safeUrl(contest.link);
  const body = [
    [what, win.tip].filter(Boolean).join("\n"),
    phones.map((phone) => `${verb} ${phone.name}: ${phone.show}`).join("\n"),
    link ? `The station's page: ${link}` : "",
  ].filter(Boolean).join("\n\n");
  const label = String(win.label || contest.title);
  const days = daysBetween(run.first, run.last);
  for (let i = 0; i <= days; i += 1) {
    const ymd = addDays(run.first, i);
    for (const span of spansOn(win, ymd)) {
      const about = isRange(win) ? "" : `, about ${sayTime(span.at)}`;
      const number = phones.length === 1 ? `. ${verb} ${phones[0].show}` : "";
      events.push({
        uid: `${uidPart(win.id)}-${ymd.replace(/-/g, "")}T${pad(Math.floor(span.at / 60))}${pad(span.at % 60)}@${UID_DOMAIN}`,
        stamp: FEED_STAMP,
        start: { ymd, minutes: span.start },
        end: { ymd, minutes: span.end },
        summary: `${label}${about}${number}`,
        description: body,
        url: link,
        alert: WINDOW_ALERT,
        sort: `${ymd} ${String(span.start + 1440).padStart(5, "0")}`,
      });
    }
  }
  return events;
}

function deadlineEvent(contest) {
  const link = safeUrl(contest.link);
  const rules = safeUrl(contest.rules);
  const todo = contest.todo ? ` ${String(contest.todo).replace(/[.\s]+$/, "")}, if you have not yet.` : "";
  return {
    uid: `closes-${uidPart(contest.id)}@${UID_DOMAIN}`,
    stamp: FEED_STAMP,
    allDay: contest.closes,
    summary: `Last day to enter: ${contest.title}`,
    description: [
      `Today is the last day to enter.${todo}`,
      [link ? `The station's page: ${link}` : "", rules ? `Official rules: ${rules}` : ""].filter(Boolean).join("\n"),
    ].filter(Boolean).join("\n\n"),
    url: link,
    alert: DEADLINE_ALERT,
    sort: `${contest.closes} 00000`,
  };
}

/**
 * The feed's events, worked out from a board. Pure: no clock, no disk.
 * Returns { events, skipped }, where `skipped` lists in words anything confirmed that
 * could not be written and why. Unconfirmed things are left out without comment.
 */
export function feedEvents(board) {
  if (!board || typeof board !== "object" || !Array.isArray(board.contests) || !Array.isArray(board.windows)) {
    throw new Error("That is not a board: it needs contests and windows.");
  }
  const checkedAt = typeof board.checked === "string" ? Date.parse(board.checked) : NaN;
  const checkedDay = Number.isFinite(checkedAt) ? pacificParts(new Date(checkedAt)).ymd : null;
  const contests = new Map(board.contests.filter((c) => c && c.id != null).map((c) => [String(c.id), c]));
  const events = [];
  const skipped = [];

  const written = new Set();
  for (const win of board.windows) {
    if (!win || !isConfirmed(win)) continue;
    const contest = contests.get(String(win.contestId));
    if (!contestConfirmed(contest)) continue;
    const problem = windowProblem(win) || (written.has(String(win.id)) ? "another window already has this id" : "");
    if (problem) {
      skipped.push(`Window ${win.id ?? "(no id)"}: ${problem}.`);
      continue;
    }
    const run = runOf(win, checkedDay);
    if (run.why) {
      skipped.push(`Window ${win.id}: ${run.why}.`);
      continue;
    }
    if (run.cut) skipped.push(`Window ${win.id}: only its first ${MAX_RUN_DAYS} days are written.`);
    written.add(String(win.id));
    events.push(...windowEvents(board, win, contest, run));
  }

  for (const contest of contests.values()) {
    if (!contestConfirmed(contest) || contest.closes == null) continue;
    if (!isYmd(contest.closes)) {
      skipped.push(`Contest ${contest.id}: its last day to enter is not a date.`);
      continue;
    }
    if (!contest.title) {
      skipped.push(`Contest ${contest.id}: it has no title.`);
      continue;
    }
    events.push(deadlineEvent(contest));
  }

  events.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
  return { events: events.map(({ sort, ...event }) => event), skipped };
}

/** The whole feed as text, with what was written and what was left out. Pure. */
export function buildFeed(board) {
  const { events, skipped } = feedEvents(board);
  const text = calendarText({ events, name: FEED_NAME, description: FEED_DESCRIPTION, refresh: FEED_REFRESH });
  return { text, events, skipped };
}

/** Read the board, write the feed. The file is left untouched when nothing changed. */
export function writeFeed({ boardFile = BOARD_FILE, feedFile = FEED_PATH } = {}) {
  const board = JSON.parse(readFileSync(boardFile, "utf8"));
  const feed = buildFeed(board);
  let before = null;
  try {
    before = readFileSync(feedFile, "utf8");
  } catch {
    before = null;
  }
  const changed = before !== feed.text;
  if (changed) writeFileSync(feedFile, feed.text);
  return { ...feed, changed, feedFile };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = writeFeed();
    const deadlines = result.events.filter((event) => event.allDay).length;
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    console.log(`${result.changed ? "Wrote" : "No change to"} site/calendar.ics: ${plural(result.events.length - deadlines, "window alert")} and ${plural(deadlines, "deadline")}.`);
    for (const line of result.skipped) console.warn(`Left out. ${line}`);
  } catch (error) {
    // The feed already published stays as it is.
    console.error(`The calendar was not rebuilt: ${error.message}`);
    process.exit(1);
  }
}
