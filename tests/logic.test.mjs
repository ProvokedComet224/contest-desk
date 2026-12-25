// Run with `npm test`. `npm run test:tz` repeats the run with the machine set to
// Tokyo and New York, to prove nothing reads the device's time zone.

import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { addDays, addMonths, daysBetween, dowOf, greeting, keepRuns, pacificInstant, pacificParts, previewMoment, sayTime, splitSpan } from "../site/js/time.js";
import { SHORTEST_WAIT_DAYS, cashRule, clearDate, eligibility, isUndated, standing, tierFor, waitEnd, waitOver, winDay, yearTotal } from "../site/js/rules.js";
import { FALLBACK_PHONES, agenda, cleanBoard, contestStatus, liveNow, nextUp, onAirThrough, sayDays, sayTimes, spansOn } from "../site/js/windows.js";
import { KEPT_KEY, KEY, STARTER_MOST, acceptStarter, cleanWin, createStore, importWins, exportWins, migrate, readStarter, readWin } from "../site/js/store.js";
import { isStationPath, parseTerms, safePath, scanText } from "../scripts/privacy-check.mjs";
import { DATA, NOT_SAVED, PLACEHOLDER, checkShell, listFiles, readShell, shellVersion, stamp } from "../scripts/stamp-sw.mjs";

const SITE = fileURLToPath(new URL("../site/", import.meta.url));

// Two boards. `board` is the board as first written and checked by hand, frozen, so every
// test that reasons about its contests (the cash contest, December 24, the March
// deadline) means the same thing after the daily update rewrites site/board.json.
// `live` is site/board.json as it stands today. Only tests that must hold for any board
// the pipeline can write read it: see "the live board" below.
const board = JSON.parse(readFileSync(new URL("./fixtures/pipeline/board-hand.json", import.meta.url), "utf8"));
const live = JSON.parse(readFileSync(new URL("../site/board.json", import.meta.url), "utf8"));
const win = (date, value, station = "now", extra = {}) => ({ id: `${date}-${value}`, prize: "Concert tickets", station, date, year: null, value, ...extra });
const at = (iso) => pacificParts(new Date(iso));

// ---- Pacific time ----------------------------------------------------------

test("Pacific date, weekday and minute come out the same whatever zone the device is in", () => {
  // 06:30 UTC on Jan 12 is still 10:30 PM on Monday, Jan 11 in California.
  const p = at("2027-01-12T06:30:00Z");
  assert.equal(p.ymd, "2027-01-11");
  assert.equal(p.dow, 1);
  assert.equal(p.minutes, 22 * 60 + 30);
  // Midnight is hour 0, not 24.
  assert.equal(at("2027-01-12T08:00:00Z").minutes, 0);
  assert.equal(at("2027-01-12T08:00:00Z").ymd, "2027-01-12");
});

test("a Pacific wall time converts to the right instant in winter and in summer", () => {
  assert.equal(pacificInstant("2027-01-12", 8 * 60).toISOString(), "2027-01-12T16:00:00.000Z");
  assert.equal(pacificInstant("2027-03-16", 8 * 60).toISOString(), "2027-03-16T15:00:00.000Z");
});

test("daylight saving starts Sunday, March 14, 2027, and the desk follows it", () => {
  assert.equal(dowOf("2027-03-14"), 0);
  // One minute before the change it is 1:59 AM PST; one minute later it is 3:00 AM PDT.
  assert.equal(at("2027-03-14T09:59:00Z").minutes, 1 * 60 + 59);
  assert.equal(at("2027-03-14T10:00:00Z").minutes, 3 * 60);
  // 8 AM on the Thursday before is 16:00 UTC; 8 AM on the Tuesday after is 15:00 UTC.
  const before = pacificInstant("2027-03-11", 8 * 60);
  const after = pacificInstant("2027-03-16", 8 * 60);
  assert.equal((after - before) / 3600000, 5 * 24 - 1);
  // A countdown that crosses the change is an hour shorter than the calendar suggests.
  const span = splitSpan(after - pacificInstant("2027-03-13", 8 * 60));
  assert.deepEqual([span.days, span.hours], [2, 23]);
});

test("the 8 AM cash window is live at 8 AM Pacific on both sides of the change", () => {
  const windows = board.windows;
  assert.equal(liveNow(windows, at("2027-03-11T16:00:00Z")).length, 1); // Thu, PST
  assert.equal(liveNow(windows, at("2027-03-16T15:00:00Z")).length, 1); // Tue, PDT
  assert.equal(liveNow(windows, at("2027-03-16T16:00:00Z")).length, 0); // 9 AM PDT
});

test("daylight saving ends Sunday, November 7, 2027, and the desk follows it", () => {
  assert.equal(dowOf("2027-11-07"), 0);
  // 1:59 AM PDT, then the hour from 1:00 to 1:59 comes round again as PST, then 2:00 AM PST.
  assert.equal(at("2027-11-07T08:59:00Z").minutes, 1 * 60 + 59);
  assert.equal(at("2027-11-07T09:00:00Z").minutes, 1 * 60);
  assert.equal(at("2027-11-07T09:59:00Z").minutes, 1 * 60 + 59);
  assert.equal(at("2027-11-07T10:00:00Z").minutes, 2 * 60);
  for (const iso of ["2027-11-07T08:59:00Z", "2027-11-07T09:00:00Z", "2027-11-07T10:00:00Z"]) assert.equal(at(iso).ymd, "2027-11-07");
  // The day is 25 hours long: midnight to midnight.
  assert.equal((pacificInstant("2027-11-08", 0) - pacificInstant("2027-11-07", 0)) / 3600000, 25);
  // 1:30 AM happens twice that night. Either instant is a 1:30 AM on the 7th.
  const twice = at(pacificInstant("2027-11-07", 90).toISOString());
  assert.deepEqual([twice.ymd, twice.minutes], ["2027-11-07", 90]);
  // 8 AM on the Thursday before is 15:00 UTC; 8 AM on the Tuesday after is 16:00 UTC.
  const before = pacificInstant("2027-11-04", 8 * 60);
  const after = pacificInstant("2027-11-09", 8 * 60);
  assert.equal(before.toISOString(), "2027-11-04T15:00:00.000Z");
  assert.equal(after.toISOString(), "2027-11-09T16:00:00.000Z");
  assert.equal((after - before) / 3600000, 5 * 24 + 1);
  // A countdown that crosses the change is an hour longer than the calendar suggests.
  const span = splitSpan(after - pacificInstant("2027-11-06", 8 * 60));
  assert.deepEqual([span.days, span.hours], [3, 1]);
  // Day math does not care how long the day was.
  assert.equal(addDays("2027-11-06", 1), "2027-11-07");
  assert.equal(addDays("2027-11-07", 1), "2027-11-08");
  assert.equal(daysBetween("2027-11-01", "2027-11-30"), 29);
  assert.equal(addMonths("2027-05-07", 6), "2027-11-07");
});

test("windows and waits hold their Pacific times across the November change", () => {
  const windows = [{ id: "calls", contestId: "cash", label: "Name call", days: [2, 4], times: [480], confirmed: true, action: "call", phones: ["now"] }];
  assert.equal(liveNow(windows, at("2027-11-04T15:00:00Z")).length, 1); // Thu 8 AM PDT
  assert.equal(liveNow(windows, at("2027-11-09T16:00:00Z")).length, 1); // Tue 8 AM PST
  assert.equal(liveNow(windows, at("2027-11-09T15:00:00Z")).length, 0); // Tue 7 AM PST
  // From half past midnight on the night the clocks go back, the next reading is Tuesday at 8 AM PST.
  const now = at("2027-11-07T07:30:00Z");
  assert.deepEqual([now.ymd, now.minutes], ["2027-11-07", 30]);
  const next = nextUp(windows, now);
  assert.equal(next.ymd, "2027-11-09");
  assert.equal(next.instant.toISOString(), "2027-11-09T16:00:00.000Z");
  const span = splitSpan(next.instant - new Date("2027-11-07T07:30:00Z"));
  assert.deepEqual([span.days, span.hours, span.minutes], [2, 8, 30]);
  // A window that runs through the repeated hour is live for the whole of it, both times round.
  const late = [{ id: "night", contestId: "x", label: "Late", days: [0], start: 30, end: 150, confirmed: true, action: "text", phones: ["now"] }];
  for (const iso of ["2027-11-07T08:15:00Z", "2027-11-07T09:15:00Z", "2027-11-07T10:15:00Z"]) assert.equal(liveNow(late, at(iso)).length, 1, iso);
  // A 30-day wait that spans the change still ends on the 30th day.
  const made = win("2027-10-20", 80);
  assert.equal(clearDate(made, "2027-11-01"), "2027-11-19");
  assert.equal(eligibility([made], at("2027-11-08T07:59:00Z").ymd).daysLeft, 12); // still Nov 7 in California
  assert.equal(eligibility([made], "2027-11-18").daysLeft, 1);
  assert.equal(eligibility([made], "2027-11-19").state, "clear");
  // The $600 rule's 60 days are counted in days, not hours.
  const cash = cashRule([win("2027-09-10", 600)], "2027-11-09");
  assert.deepEqual([cash.state, cash.until], ["hold", "2027-11-10"]);
});

test("times read the way she would say them", () => {
  assert.equal(sayTime(480), "8 AM");
  assert.equal(sayTime(720), "noon");
  assert.equal(sayTime(1225), "8:25 PM");
});

// ---- civil-day math --------------------------------------------------------

test("month math clamps to the end of a short month", () => {
  assert.equal(addMonths("2026-08-31", 6), "2027-02-28");
  assert.equal(addMonths("2027-08-31", 6), "2028-02-29"); // leap year
  assert.equal(addMonths("2026-12-31", 12), "2027-12-31");
  assert.equal(addMonths("2027-02-28", 12), "2028-02-28");
  assert.equal(addMonths("2026-10-31", 6), "2027-04-30");
});

test("day math crosses months, years and the daylight saving change cleanly", () => {
  assert.equal(addDays("2026-12-18", 30), "2027-01-17");
  assert.equal(addDays("2027-03-13", 1), "2027-03-14");
  assert.equal(addDays("2027-03-14", 1), "2027-03-15");
  assert.equal(daysBetween("2026-12-24", "2027-01-12"), 19);
});

// ---- prize waits -----------------------------------------------------------

test("each prize value lands in the right tier, including the edges", () => {
  assert.equal(tierFor(0).days, 30);
  assert.equal(tierFor(100).days, 30);
  assert.equal(tierFor(101).days, 90);
  assert.equal(tierFor(499).days, 90);
  assert.equal(tierFor(500).months, 6);
  assert.equal(tierFor(999).months, 6);
  assert.equal(tierFor(1000).months, 12);
  assert.equal(tierFor(25000).months, 12);
});

test("a value between two listed ranges takes the longer wait", () => {
  // The rule lists whole dollars: up to $100, $101 to $499, $500 to $999, $1,000 or more.
  assert.equal(tierFor(100.5).days, 90);
  assert.equal(tierFor(100.01).days, 90);
  assert.equal(tierFor(499.5).months, 6);
  assert.equal(tierFor(499.99).months, 6);
  assert.equal(tierFor(999.5).months, 12);
  assert.equal(tierFor(999.99).months, 12);
  // The six exact boundaries do not move.
  assert.deepEqual([100, 101, 499, 500, 999, 1000].map((v) => tierFor(v).words), ["30 days", "90 days", "90 days", "6 months", "6 months", "12 months"]);
  const today = "2026-12-24";
  assert.equal(clearDate(win("2026-12-18", 100), today), "2027-01-17");
  assert.equal(clearDate(win("2026-12-18", 101), today), "2027-03-18");
  assert.equal(clearDate(win("2026-12-18", 499), today), "2027-03-18");
  assert.equal(clearDate(win("2026-12-18", 499.99), today), "2027-06-18");
  assert.equal(clearDate(win("2026-12-18", 500), today), "2027-06-18");
  assert.equal(clearDate(win("2026-12-18", 999), today), "2027-06-18");
  assert.equal(clearDate(win("2026-12-18", 999.99), today), "2027-12-18");
  assert.equal(clearDate(win("2026-12-18", 1000), today), "2027-12-18");
});

test("clear date is the win date plus 30 days, 90 days, 6 months or 12 months", () => {
  const today = "2026-12-24";
  assert.equal(clearDate(win("2026-12-18", 80), today), "2027-01-17");
  assert.equal(clearDate(win("2026-12-18", 250), today), "2027-03-18");
  assert.equal(clearDate(win("2026-12-18", 600), today), "2027-06-18");
  assert.equal(clearDate(win("2026-12-18", 1000), today), "2027-12-18");
  // Six months from August 31 has no February 31. The wait ends the day after February does,
  // never a day early.
  assert.equal(clearDate(win("2026-08-31", 750), today), "2027-03-01");
});

test("a wait counted in months never ends early when the month is too short for the day", () => {
  assert.equal(waitEnd("2026-08-31", 6), "2027-03-01");
  assert.equal(waitEnd("2026-08-30", 6), "2027-03-01");
  assert.equal(waitEnd("2026-08-29", 6), "2027-03-01");
  assert.equal(waitEnd("2026-08-28", 6), "2027-02-28", "a day the month has is that day");
  assert.equal(waitEnd("2027-08-31", 6), "2028-03-01", "in a leap year too");
  assert.equal(waitEnd("2027-08-29", 6), "2028-02-29");
  assert.equal(waitEnd("2026-03-31", 6), "2026-10-01", "September has 30 days");
  assert.equal(waitEnd("2028-02-29", 12), "2029-03-01", "twelve months from a leap day");
  assert.equal(waitEnd("2026-12-18", 12), "2027-12-18");
  // Through the rules: on the last day of February she is still on hold, and clear on March 1.
  const held = eligibility([win("2026-08-31", 750)], "2027-02-28");
  assert.equal(held.state, "hold");
  assert.equal(held.until, "2027-03-01");
  assert.equal(held.daysLeft, 1);
  assert.equal(eligibility([win("2026-08-31", 750)], "2027-03-01").state, "clear");
  // A win with no value could carry the longest wait, counted the same careful way.
  assert.equal(eligibility([win("2028-02-29", null)], "2029-02-28").state, "needs-value");
  assert.equal(eligibility([win("2028-02-29", null)], "2029-03-01").state, "clear");
});

test("Today's headline: a prize wait first, then the cash rule alone, and never clear while either holds", () => {
  const today = "2026-12-24";
  // Nothing logged, or nothing recent: clear.
  assert.deepEqual({ headline: standing([], today).headline, until: standing([], today).until }, { headline: "clear", until: null });
  // Six $100 prizes inside 60 days: every 30-day wait is over, but $600 in 60 days holds the cash contest.
  const six = ["2026-10-30", "2026-11-02", "2026-11-05", "2026-11-10", "2026-11-15", "2026-11-20"].map((date, i) => win(date, 100, "now", { id: `w${i}` }));
  const cashOnly = standing(six, today);
  assert.equal(cashOnly.prizes.state, "clear");
  assert.equal(cashOnly.headline, "cash-hold");
  assert.equal(cashOnly.cash.total, 600);
  assert.equal(cashOnly.until, cashOnly.cash.until);
  assert.equal(cashOnly.until, "2026-12-30", "the oldest win leaves the 60 days on day 61");
  assert.equal(cashRule(six, cashOnly.until).state, "clear");
  // The same wins on a board with no cash contest: its rule is left out.
  assert.deepEqual({ headline: standing(six, today, false).headline, until: standing(six, today, false).until, cash: standing(six, today, false).cash }, { headline: "clear", until: null, cash: null });
  // A prize wait is the headline when both hold, and the date is the later of the two.
  const big = [win("2026-12-10", 700)];
  const both = standing(big, today);
  assert.equal(both.headline, "hold");
  assert.equal(both.prizes.until, "2027-06-10");
  assert.equal(both.cash.until, "2027-02-09");
  assert.equal(both.until, "2027-06-10");
  // The cash date is the later one when the prize wait is short.
  const short = [...six, win("2026-12-20", 50, "mix", { id: "late" })];
  const mixed = standing(short, today);
  assert.equal(mixed.headline, "hold");
  assert.equal(mixed.prizes.until, "2027-01-19");
  assert.ok(mixed.cash.until < mixed.prizes.until || mixed.until === mixed.cash.until);
  assert.equal(mixed.until, [mixed.prizes.until, mixed.cash.until].sort()[1]);
  // A win that still needs a value keeps the headline asking for it, cash hold or not.
  const asking = standing([...six, win("2026-11-22", null, "now", { id: "open" })], today);
  assert.equal(asking.headline, "needs-value");
  assert.equal(asking.until, asking.cash.until);
  // Another station's prizes count toward neither rule.
  assert.equal(standing(six.map((w) => ({ ...w, station: "other" })), today).headline, "clear");
});

test("the numbers kept for when no board has ever loaded are the board's own", () => {
  assert.deepEqual(Object.keys(FALLBACK_PHONES), ["now", "knci", "mix"]);
  for (const source of [live, board]) {
    for (const [id, phone] of Object.entries(FALLBACK_PHONES)) {
      assert.equal(source.phones[id].tel, phone.tel, id);
      assert.equal(source.phones[id].name, phone.name, id);
      assert.equal(source.phones[id].show, phone.show, id);
      assert.equal(Boolean(source.phones[id].text), phone.text, id);
    }
  }
  assert.deepEqual(Object.values(FALLBACK_PHONES).map((phone) => phone.tel), ["+19168661005", "+18008501051", "+19169999696"], "the verified list, and nothing else");
  assert.equal(cleanBoard({ phones: FALLBACK_PHONES, contests: [], windows: [] }).skipped, 0);
});

test("entries closed, names still read: the last day on the air comes from the board and nowhere else", () => {
  const cash = board.contests.find((c) => c.id === "cash");
  const calls = board.windows.find((w) => w.id === "cash-calls");
  assert.equal(cash.closes, "2027-03-12");
  assert.equal(calls.to, "2027-03-30");
  // Before the deadline, and on it, entries are open and there is nothing more to say.
  assert.equal(onAirThrough(board, cash, "2027-03-01"), null);
  assert.equal(onAirThrough(board, cash, "2027-03-12"), null);
  // After it, while names are still read.
  assert.equal(onAirThrough(board, cash, "2027-03-13").date, "2027-03-30");
  assert.equal(onAirThrough(board, cash, "2027-03-13").window.id, "cash-calls");
  assert.equal(onAirThrough(board, cash, "2027-03-30").date, "2027-03-30", "the last day itself still counts");
  assert.equal(onAirThrough(board, cash, "2027-03-31"), null, "and after it the contest is simply closed");
  // Only a confirmed window of the same contest, with an end date, counts.
  const with_ = (changes) => ({ ...board, windows: [{ ...calls, ...changes }] });
  assert.equal(onAirThrough(with_({ confirmed: false }), cash, "2027-03-13"), null);
  assert.equal(onAirThrough(with_({ contestId: "other" }), cash, "2027-03-13"), null);
  assert.equal(onAirThrough(with_({ to: null }), cash, "2027-03-13"), null, "no end date on the board, no date on the page");
  assert.equal(onAirThrough({ ...board, windows: [calls, { ...calls, id: "later", to: "2027-04-02" }] }, cash, "2027-03-13").date, "2027-04-02", "the latest of several");
  // A contest the board does not confirm is never spoken for.
  assert.equal(onAirThrough(board, { ...cash, confirmed: false }, "2027-03-13"), null);
});

test("a win with no value cannot start a clock", () => {
  const today = "2026-12-24";
  assert.equal(clearDate(win("2026-12-18", null), today), null);
  const result = eligibility([win("2026-12-18", null)], today);
  assert.equal(result.state, "needs-value");
  assert.equal(result.unknown.length, 1);
});

test("an unvalued win older than the longest wait no longer matters", () => {
  assert.equal(eligibility([win("2025-12-01", null)], "2026-12-24").state, "clear");
  assert.equal(eligibility([win("2025-12-25", null)], "2026-12-24").state, "needs-value");
});

test("she is on hold until the latest clear date, then clear on that day", () => {
  const wins = [win("2026-12-18", 80), win("2026-11-01", 250)];
  const hold = eligibility(wins, "2026-12-24");
  assert.equal(hold.state, "hold");
  assert.equal(hold.until, "2027-01-30"); // Nov 1 + 90 days outlasts Dec 18 + 30 days
  assert.equal(hold.daysLeft, 37);
  assert.equal(eligibility(wins, "2027-01-29").state, "hold");
  assert.equal(eligibility(wins, "2027-01-30").state, "clear");
});

test("a hold is shown even when another win still needs a value", () => {
  const result = eligibility([win("2026-12-18", 80), win("2026-12-10", null)], "2026-12-24");
  assert.equal(result.state, "hold");
  assert.equal(result.unknown.length, 1);
});

test("wins from other stations do not start a wait here", () => {
  assert.equal(eligibility([win("2026-12-18", 5000, "other")], "2026-12-24").state, "clear");
  assert.equal(eligibility([win("2026-12-18", 5000, "mix")], "2026-12-24").state, "hold");
});

test("a win remembered only by its year counts from the end of that year", () => {
  const old = { id: "y", prize: "Theme park tickets", station: "now", date: null, year: 2025, value: 1200 };
  assert.equal(eligibility([old], "2026-12-24").until, "2026-12-31");
  assert.equal(eligibility([old], "2026-12-31").state, "clear");
});

test("a win the desk cannot place in time never gives a wrong \"clear\"", () => {
  // The form always asks for a date or a past year. A backup file edited by hand can
  // still bring in a win with neither.
  const today = "2026-12-24";
  const nowhere = { id: "n", prize: "Cruise", station: "now", date: null, year: null, value: 5000 };
  assert.equal(winDay(nowhere, today), null);
  assert.equal(isUndated(nowhere, today), true);
  assert.equal(clearDate(nowhere, today), null);
  const result = eligibility([nowhere], today);
  assert.equal(result.state, "needs-value", "not clear: it could have been yesterday");
  assert.deepEqual(result.unknown, [nowhere]);
  assert.deepEqual(result.undated, [nowhere], "and the page is told it is the date that is missing");
  // With no value either, it is still not clear.
  assert.equal(eligibility([{ ...nowhere, value: null }], today).state, "needs-value");
  // A dated win that needs only its value is not listed as undated.
  const unvalued = eligibility([win("2026-12-18", null)], today);
  assert.equal(unvalued.unknown.length, 1);
  assert.deepEqual(unvalued.undated, []);
  // A hold is still shown, with the undated win beside it.
  const held = eligibility([win("2026-12-18", 80), nowhere], today);
  assert.equal(held.state, "hold");
  assert.equal(held.until, "2027-01-17");
  assert.deepEqual(held.undated, [nowhere]);
  // Another station's win never mattered, dated or not.
  assert.equal(eligibility([{ ...nowhere, station: "other" }], today).state, "clear");
  assert.deepEqual(eligibility([], today), { state: "clear", unknown: [], undated: [] });
  // The cash rule is held open the same way.
  const cash = cashRule([nowhere], today);
  assert.equal(cash.state, "needs-value");
  assert.deepEqual(cash.undated, [nowhere]);
  assert.equal(cashRule([{ ...nowhere, station: "other" }], today).state, "clear");
});

test("a year-only win in a year that has not ended needs a date, and its hold never slides", () => {
  const thisYear = { id: "y", prize: "Starter card", station: "now", date: null, year: 2026, value: 50 };
  // Before: "on hold until 30 days from today", a date that moved forward every day.
  for (const today of ["2026-12-24", "2026-12-25", "2026-12-30"]) {
    const result = eligibility([thisYear], today);
    assert.equal(result.state, "needs-value", today);
    assert.equal(result.until, undefined, today);
    assert.deepEqual(result.undated, [thisYear], today);
    assert.equal(isUndated(thisYear, today), true);
    assert.equal(cashRule([thisYear], today).state, "needs-value", today);
  }
  // On the last day of the year, and ever after, it counts from December 31 and stays put.
  assert.equal(winDay(thisYear, "2026-12-31"), "2026-12-31");
  assert.equal(eligibility([thisYear], "2026-12-31").until, "2027-01-30");
  assert.equal(eligibility([thisYear], "2027-01-10").until, "2027-01-30");
  assert.equal(eligibility([thisYear], "2027-01-30").state, "clear");
  // A year that is still to come cannot be counted from either.
  assert.equal(eligibility([{ ...thisYear, year: 2031 }], "2026-12-24").state, "needs-value");
  // A past year is unchanged: counted from its last day.
  assert.equal(isUndated({ ...thisYear, year: 2025 }, "2026-12-24"), false);
  assert.equal(winDay({ ...thisYear, year: 2025 }, "2026-12-24"), "2025-12-31");
});

// ---- the cash contest's 60-day rule ---------------------------------------

test("under $600 in the last 60 days leaves the cash contest clear", () => {
  const result = cashRule([win("2026-12-01", 300), win("2026-12-10", 299)], "2026-12-24");
  assert.equal(result.state, "clear");
  assert.equal(result.total, 599);
});

test("$600 or more in the last 60 days puts the cash contest on hold, with the right date", () => {
  const wins = [win("2026-11-20", 400, "knci"), win("2026-12-10", 250, "mix")];
  const result = cashRule(wins, "2026-12-24");
  assert.equal(result.state, "hold");
  assert.equal(result.total, 650);
  // Once the Nov 20 win is more than 60 days back, only $250 is left in the window.
  assert.equal(result.until, addDays("2026-11-20", 61));
  assert.equal(cashRule(wins, "2027-01-19").state, "hold"); // day 60: still counted
  assert.equal(cashRule(wins, "2027-01-20").state, "clear"); // day 61
});

test("the hold lasts until enough wins have aged out, not just the oldest", () => {
  const wins = [win("2026-11-20", 100), win("2026-12-01", 700), win("2026-12-15", 50)];
  assert.equal(cashRule(wins, "2026-12-24").until, addDays("2026-12-01", 61));
});

test("the $600 line is added up in cents, not in floating point", () => {
  // On paper these are exactly $600. As JavaScript numbers they add to 599.9999999999999.
  assert.ok(182.42 + 296.28 + 121.3 < 600, "the trap this test guards against");
  const wins = [win("2026-12-01", 182.42), win("2026-12-02", 296.28), win("2026-12-03", 121.3)];
  const result = cashRule(wins, "2026-12-24");
  assert.equal(result.state, "hold");
  assert.equal(result.total, 600);
  assert.equal(result.until, addDays("2026-12-01", 61));
  assert.equal(cashRule([win("2026-12-01", 182.42), win("2026-12-02", 296.28), win("2026-12-03", 121.29)], "2026-12-24").state, "clear");
  assert.equal(yearTotal([win("2026-03-01", 0.1), win("2026-03-02", 0.2)], 2026).total, 0.3);
  assert.equal(yearTotal(wins, 2026).total, 600);
});

test("wins outside the window or from other stations do not count toward $600", () => {
  assert.equal(cashRule([win("2026-10-01", 900)], "2026-12-24").state, "clear");
  assert.equal(cashRule([win("2026-12-20", 900, "other")], "2026-12-24").state, "clear");
});

test("a recent win with no value means the cash rule cannot be judged yet", () => {
  assert.equal(cashRule([win("2026-12-18", null)], "2026-12-24").state, "needs-value");
});

test("the year's total counts valued wins and reports the ones without a value", () => {
  const wins = [win("2026-03-01", 120), win("2026-12-18", null), win("2025-06-01", 400)];
  assert.deepEqual(yearTotal(wins, 2026), { total: 120, count: 2, unvalued: 1 });
});

// ---- live windows ----------------------------------------------------------

const timesWindow = { id: "t", days: [2, 4], times: [480, 600], early: 5, late: 15, from: "2027-01-12", to: "2027-03-30", confirmed: true };
const rangeWindow = { id: "r", days: [1, 2, 3, 4, 5], start: 1225, end: 1295, confirmed: true };

test("a times window is live from 5 minutes before to 15 minutes after each time", () => {
  const live = (iso) => liveNow([timesWindow], at(iso)).length;
  assert.equal(live("2027-01-12T15:54:00Z"), 0); // 7:54 AM Tue
  assert.equal(live("2027-01-12T15:55:00Z"), 1); // 7:55
  assert.equal(live("2027-01-12T16:14:59Z"), 1); // 8:14:59
  assert.equal(live("2027-01-12T16:15:00Z"), 0); // 8:15
  assert.equal(live("2027-01-12T18:00:00Z"), 1); // 10:00
  assert.equal(live("2027-01-13T16:00:00Z"), 0); // Wednesday
  assert.equal(live("2027-01-07T16:00:00Z"), 0); // a Thursday before the run starts
  assert.equal(live("2027-04-01T15:00:00Z"), 0); // a Thursday after it ends
});

test("a range window is live from its start to its end", () => {
  const live = (iso) => liveNow([rangeWindow], at(iso)).length;
  assert.equal(live("2027-01-12T04:24:00Z"), 0); // 8:24 PM Mon
  assert.equal(live("2027-01-12T04:25:00Z"), 1);
  assert.equal(live("2027-01-12T05:34:00Z"), 1);
  assert.equal(live("2027-01-12T05:35:00Z"), 0);
  assert.equal(live("2027-01-10T04:30:00Z"), 0); // Saturday night
});

test("an unconfirmed window is never live and never the next thing to listen for", () => {
  const unconfirmed = { ...rangeWindow, confirmed: false };
  assert.equal(liveNow([unconfirmed], at("2027-01-12T04:30:00Z")).length, 0);
  assert.equal(nextUp([unconfirmed], at("2027-01-12T03:00:00Z")), null);
  // A window with no explicit confirmation is treated the same way.
  const { confirmed, ...unstated } = rangeWindow;
  assert.equal(liveNow([unstated], at("2027-01-12T04:30:00Z")).length, 0);
});

test("a window that crosses midnight is live on both sides of it", () => {
  const live = (window, iso) => liveNow([window], at(iso));
  // 11:50 PM every night, live until 12:05 AM.
  const lateNight = { id: "late", days: [0, 1, 2, 3, 4, 5, 6], times: [1430], early: 5, late: 15, confirmed: true };
  assert.equal(live(lateNight, "2027-01-13T07:58:00Z").length, 1); // 11:58 PM Tue
  const tail = live(lateNight, "2027-01-13T08:02:00Z"); // 12:02 AM Wed: still inside the 15 minutes
  assert.equal(tail.length, 1);
  assert.equal(tail[0].ymd, "2027-01-12", "it is Tuesday's window");
  assert.equal(tail[0].end, 1445);
  assert.equal(tail[0].endsIn, 3);
  assert.equal(sayTime(tail[0].end), "12:05 AM");
  assert.equal(live(lateNight, "2027-01-13T08:05:00Z").length, 0); // 12:05 AM

  // Midnight on Tuesday: the 5-minute lead is on Monday night.
  const midnight = { id: "mid", days: [2], times: [0], early: 5, late: 15, confirmed: true };
  assert.equal(live(midnight, "2027-01-12T07:54:00Z").length, 0); // Mon 11:54 PM
  const lead = live(midnight, "2027-01-12T07:57:00Z"); // Mon 11:57 PM
  assert.equal(lead.length, 1);
  assert.equal(lead[0].ymd, "2027-01-12");
  assert.equal(lead[0].start, -5);
  assert.equal(live(midnight, "2027-01-12T08:14:00Z").length, 1); // Tue 12:14 AM
  assert.equal(live(midnight, "2027-01-12T08:15:00Z").length, 0);
  assert.equal(live(midnight, "2027-01-13T07:57:00Z").length, 0); // Tue 11:57 PM: Wednesday is not one of its days

  // A range from 11:30 PM to 12:30 AM on weeknights.
  const overnight = { id: "over", days: [1, 2, 3, 4, 5], start: 1410, end: 30, confirmed: true };
  assert.deepEqual(spansOn(overnight, "2027-01-12"), [{ at: 1410, start: 1410, end: 1470 }]);
  assert.equal(live(overnight, "2027-01-13T07:29:00Z").length, 0); // 11:29 PM Tue
  assert.equal(live(overnight, "2027-01-13T07:45:00Z").length, 1); // 11:45 PM Tue
  assert.equal(live(overnight, "2027-01-13T08:15:00Z").length, 1); // 12:15 AM Wed
  assert.equal(live(overnight, "2027-01-13T08:30:00Z").length, 0); // 12:30 AM Wed
  assert.equal(live(overnight, "2027-01-16T08:15:00Z").length, 1); // 12:15 AM Sat: Friday's window, though Saturday is not a day
  assert.equal(live(overnight, "2027-01-18T08:15:00Z").length, 0); // 12:15 AM Mon: Sunday has no window
  assert.equal(sayTimes(overnight), "11:30 PM to 12:30 AM");

  // The last night of a run still gets its minutes after midnight, and no night after it does.
  const lastNight = { ...lateNight, from: "2027-01-05", to: "2027-01-12" };
  assert.equal(live(lastNight, "2027-01-13T08:02:00Z").length, 1);
  assert.equal(live(lastNight, "2027-01-14T08:02:00Z").length, 0);
  // Unconfirmed is still never live, on either side of midnight.
  assert.equal(live({ ...lateNight, confirmed: false }, "2027-01-13T08:02:00Z").length, 0);
  // A range that starts and ends at the same minute is still never live.
  assert.equal(live({ id: "zero", days: [0, 1, 2, 3, 4, 5, 6], start: 600, end: 600, confirmed: true }, "2027-01-12T18:00:00Z").length, 0);
});

test("what is next agrees with what is live around midnight", () => {
  const midnight = { id: "mid", days: [2], times: [0], early: 5, late: 15, confirmed: true };
  // Monday 11 PM: Tuesday's midnight call is next, an hour away.
  const before = nextUp([midnight], at("2027-01-12T07:00:00Z"));
  assert.equal(before.ymd, "2027-01-12");
  assert.equal(before.instant.toISOString(), "2027-01-12T08:00:00.000Z");
  // Monday 11:57 PM: it is live, so it is not also "next". Next is a week on.
  assert.equal(liveNow([midnight], at("2027-01-12T07:57:00Z")).length, 1);
  assert.equal(nextUp([midnight], at("2027-01-12T07:57:00Z")).ymd, "2027-01-19");
  // The one that starts first is next, even when it belongs to tomorrow.
  const tonight = { id: "tonight", days: [1], times: [1439], early: 1, late: 15, confirmed: true }; // Mon 11:59 PM, from 11:58
  const first = nextUp([tonight, midnight], at("2027-01-12T07:00:00Z")); // midnight's lead starts 11:55 PM
  assert.equal(first.window.id, "mid");
  assert.equal(nextUp([tonight, midnight], at("2027-01-12T07:56:00Z")).window.id, "tonight");
  // An overnight range that is running is not next; tomorrow night's is.
  const overnight = { id: "over", days: [1, 2, 3, 4, 5], start: 1410, end: 30, confirmed: true };
  const during = nextUp([overnight], at("2027-01-13T08:15:00Z")); // 12:15 AM Wed
  assert.equal(during.ymd, "2027-01-13");
  assert.equal(during.instant.toISOString(), "2027-01-14T07:30:00.000Z");
});

test("the next thing to listen for is found across days and skips what is already live", () => {
  const first = nextUp([timesWindow], at("2026-12-25T05:00:00Z"));
  assert.equal(first.ymd, "2027-01-12");
  assert.equal(first.at, 480);
  assert.equal(first.instant.toISOString(), "2027-01-12T16:00:00.000Z");
  const during = nextUp([timesWindow], at("2027-01-12T16:05:00Z")); // 8:05, live now
  assert.equal(during.at, 600);
  const after = nextUp([timesWindow], at("2027-01-12T18:30:00Z"));
  assert.equal(after.ymd, "2027-01-14");
});

// ---- the live board ----------------------------------------------------------
// site/board.json changes every day. These hold whatever the stations are running: a
// contest added or dropped, the cash contest over, everything unconfirmed, nothing at all.

test("the live board: every number it can dial is on the verified list, under its own station", () => {
  const verified = { now: "+19168661005", knci: "+18008501051", mix: "+19169999696" };
  const digits = (text) => String(text).replace(/\D/g, "");
  for (const [id, phone] of Object.entries(live.phones)) {
    assert.equal(phone.tel, verified[id], `${id} dials its verified number`);
    assert.ok(verified[id].endsWith(digits(phone.show).replace(/^1/, "")), `${id} shows the number it dials`);
  }
  assert.ok(live.phones.now, "the Now 100.5 line is always there");
});

test("the live board: the page can draw all of it, and nothing in it needs guessing", () => {
  const clean = cleanBoard(live);
  assert.ok(clean, "site/board.json is a board");
  assert.equal(clean.skipped, 0, "no contest, window or phone has to be left out");
  assert.deepEqual(clean.contests.map((c) => c.id), live.contests.map((c) => c.id));
  assert.deepEqual(clean.windows.map((w) => w.id), live.windows.map((w) => w.id));
  assert.ok(Number.isFinite(Date.parse(live.checked)), "it says when it was last checked");
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  for (const contest of live.contests) {
    assert.equal(typeof contest.confirmed, "boolean", `${contest.id} says whether it is confirmed`);
    assert.match(contest.link, /^https:\/\/[^\s"'<>]+$/, `${contest.id} links to an https page`);
    if (contest.rules) assert.match(contest.rules, /^https:\/\/[^\s"'<>]+$/, `${contest.id} rules`);
    for (const field of ["opens", "closes"]) if (contest[field] != null) assert.match(contest[field], ymd, `${contest.id} ${field}`);
    if (contest.opens && contest.closes) assert.ok(contest.opens <= contest.closes, `${contest.id} opens before it closes`);
    assert.ok(["open", "opens", "closes", "closed", "unconfirmed"].includes(contestStatus(contest, "2027-01-05").state));
  }
  for (const window of live.windows) {
    assert.equal(typeof window.confirmed, "boolean", `${window.id} says whether it is confirmed`);
    assert.ok(live.contests.some((c) => c.id === window.contestId), `${window.id} points at a contest`);
    for (const id of window.phones) assert.ok(live.phones[id], `${window.id} phone ${id}`);
    assert.ok(["call", "text"].includes(window.action), `${window.id} is a call or a text`);
  }
});

test("the live board: every day of the next year can be worked out without a slip", () => {
  const start = pacificParts(new Date(Date.parse(live.checked))).ymd;
  for (let i = 0; i < 370; i += 1) {
    const ymd = addDays(start, i);
    for (const minutes of [0, 479, 480, 1439]) {
      const now = { ymd, minutes };
      for (const item of liveNow(live.windows, now)) assert.equal(item.window.confirmed, true, "only a confirmed window is ever live");
      const next = nextUp(live.windows, now, 30);
      if (next) {
        assert.equal(next.window.confirmed, true, "only a confirmed window is ever counted down to");
        assert.ok(Number.isFinite(next.instant.getTime()));
      }
    }
    const week = agenda(live, ymd, 7, 600);
    for (const day of week.days) for (const item of day.items) if (item.kind === "window") assert.ok(sayTimes(item.window, item.spans).length > 0);
    for (const possible of week.possible) assert.ok(`${sayDays(possible)} ${sayTimes(possible)}`.length > 1);
  }
});

// ---- the seed board --------------------------------------------------------
// The board as first written by hand, frozen in tests/fixtures/pipeline/board-hand.json.

test("the seed board: every phone shown is on the verified list", () => {
  const verified = { now: "+19168661005", knci: "+18008501051", mix: "+19169999696" };
  assert.deepEqual(Object.fromEntries(Object.entries(board.phones).map(([id, p]) => [id, p.tel])), verified);
  const digits = (text) => text.replace(/\D/g, "");
  for (const [id, phone] of Object.entries(board.phones)) {
    assert.ok(verified[id].endsWith(digits(phone.show).replace(/^1/, "")), `${id} shows the number it dials`);
  }
  // No other phone number hides in the text.
  const text = JSON.stringify({ ...board, phones: undefined });
  const found = text.match(/\(?\d{3}\)?[ -]\d{3}-\d{4}/g) || [];
  for (const number of found) {
    assert.ok(Object.values(verified).some((tel) => tel.endsWith(digits(number))), `${number} is verified`);
  }
});

test("the seed board: contests carry a station link and a source, and dates make sense", () => {
  for (const contest of board.contests) {
    assert.match(contest.link, /^https:\/\/(now100fm|kncifm|mix96sac)\.com\//, contest.id);
    assert.ok(Array.isArray(contest.sources) && contest.sources.length, `${contest.id} has a source`);
    for (const source of contest.sources) {
      assert.match(source.url, /^https:\/\//);
      if (source.quote) assert.ok(source.quote.split(/\s+/).length < 15, `${contest.id} quote is short`);
    }
    if (contest.opens && contest.closes) assert.ok(contest.opens <= contest.closes);
  }
  for (const window of board.windows) {
    assert.ok(board.contests.some((c) => c.id === window.contestId), `${window.id} points at a contest`);
    for (const id of window.phones) assert.ok(board.phones[id], `${window.id} phone ${id}`);
  }
});

test("the seed board on December 24: nothing live, the cash contest is next, and the week is honest", () => {
  const now = at("2026-12-25T06:00:00Z"); // 10 PM, Thu Dec 24
  assert.equal(liveNow(board.windows, now).length, 0);
  const next = nextUp(board.windows, now);
  assert.equal(next.window.id, "cash-calls");
  assert.equal(next.ymd, "2027-01-12");
  const week = agenda(board, now.ymd, 7);
  assert.equal(week.days.length, 0);
  assert.deepEqual(week.possible.map((w) => w.id), ["hb5"]);
  assert.equal(contestStatus(board.contests.find((c) => c.id === "cash"), now.ymd).state, "closes");
  assert.equal(contestStatus(board.contests.find((c) => c.id === "hb5"), now.ymd).state, "unconfirmed");
});

test("the agenda gathers a day's times into one row and adds deadlines", () => {
  const week = agenda(board, "2027-03-08", 7);
  assert.deepEqual(week.days.map((d) => d.ymd), ["2027-03-09", "2027-03-11", "2027-03-12"]);
  assert.equal(week.days[0].items[0].spans.length, 5);
  assert.equal(week.days[2].items[0].kind, "closes");
  assert.equal(sayTimes(board.windows[0]), "8 AM, 10 AM, noon, 2 PM and 4 PM");
  assert.equal(sayDays(board.windows[0]), "Tuesdays and Thursdays");
  assert.equal(sayTimes(board.windows[1]), "8:25 to 9:35 PM");
  assert.equal(sayDays(board.windows[1]), "Weeknights");
});

test("Coming up can leave out the times that are already over today", () => {
  const day = "2027-01-12"; // a Tuesday with five name calls
  const row = (minute) => agenda(board, day, 7, minute).days[0];
  // Unasked, every one of today's times is listed, as before.
  assert.equal(agenda(board, day, 7).days[0].ymd, day);
  assert.equal(agenda(board, day, 7).days[0].items[0].spans.length, 5);
  // 7 AM: all five are ahead.
  assert.deepEqual(row(7 * 60).items[0].spans.map((s) => s.at), [480, 600, 720, 840, 960]);
  // 8:10 AM: the 8 AM call is still inside its 15 minutes, so it stays.
  assert.equal(row(8 * 60 + 10).items[0].spans.length, 5);
  // 8:15 AM: it is over.
  assert.deepEqual(row(8 * 60 + 15).items[0].spans.map((s) => s.at), [600, 720, 840, 960]);
  assert.equal(sayTimes(row(13 * 60).items[0].window, row(13 * 60).items[0].spans), "2 PM and 4 PM");
  // 5 PM: nothing is left today, so the agenda starts on Thursday.
  assert.equal(row(17 * 60).ymd, "2027-01-14");
  assert.equal(row(17 * 60).items[0].spans.length, 5, "other days are untouched");
  // A deadline that falls today is kept all day.
  const closing = agenda(board, "2027-03-12", 7, 23 * 60).days[0];
  assert.equal(closing.ymd, "2027-03-12");
  assert.equal(closing.items[0].kind, "closes");
});

test("a contest is Open only when the board says it is confirmed", () => {
  const today = "2027-01-05";
  const cash = board.contests.find((c) => c.id === "cash");
  assert.equal(contestStatus(cash, today).state, "closes");
  assert.equal(contestStatus({ confirmed: true, opens: null, closes: null }, today).state, "open");
  // A missing or mangled flag used to read "Open."
  const { confirmed, ...unstated } = cash;
  assert.equal(contestStatus(unstated, today).state, "unconfirmed");
  for (const value of [undefined, null, "true", "false", 1, 0]) {
    assert.equal(contestStatus({ ...cash, confirmed: value }, today).state, "unconfirmed", `confirmed: ${JSON.stringify(value)}`);
  }
  assert.equal(contestStatus({ ...cash, confirmed: false }, today).state, "unconfirmed");
  // The two fields the contract gives a contest must not disagree in her favour.
  assert.equal(contestStatus({ ...cash, confidence: "unconfirmed" }, today).state, "unconfirmed");
  // Every contest on the seed board states it one way or the other.
  for (const contest of board.contests) assert.equal(typeof contest.confirmed, "boolean", contest.id);
});

// ---- storage ---------------------------------------------------------------

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    writes: 0,
    getItem: (k) => (k in data ? data[k] : null),
    setItem(k, v) {
      this.writes += 1;
      data[k] = String(v);
    },
  };
}

test("an update keeps existing wins: old shapes migrate forward", () => {
  const v0 = [{ prize: "Concert tickets", station: "now", date: "2026-05-02", value: 150 }];
  const migrated = migrate(v0);
  assert.equal(migrated.v, 1);
  assert.equal(migrated.wins.length, 1);
  assert.equal(migrated.wins[0].prize, "Concert tickets");
  assert.ok(migrated.wins[0].id);

  const storage = fakeStorage({ [KEY]: JSON.stringify(v0) });
  const store = createStore(storage);
  assert.equal(store.persistent, true);
  assert.equal(store.state.wins[0].value, 150);
  assert.equal(JSON.parse(storage.data[KEY]).v, 1);
});

test("data written by a newer desk is kept, including fields this one does not know", () => {
  const future = { v: 7, wins: [{ id: "a", prize: "Tickets", station: "mix", date: "2027-02-01", value: 90, note: "kept" }], checks: { cash: true }, somethingNew: [1, 2] };
  const state = migrate(future);
  assert.equal(state.wins[0].note, "kept");
  assert.deepEqual(state.somethingNew, [1, 2]);
  assert.equal(state.checks.cash, true);
});

test("with storage unavailable the desk keeps working in memory", () => {
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  const store = createStore(broken);
  assert.equal(store.persistent, false);
  store.state.wins.push({ id: "m", prize: "Tickets" });
  assert.equal(store.save(), false);
  assert.equal(store.state.wins.length, 1);
  assert.equal(createStore(undefined).persistent, false);
});

test("unreadable stored data is kept aside before a new list is started, and never lost", () => {
  // Not JSON at all: the text is copied, untouched, and the desk carries on saving.
  const storage = fakeStorage({ [KEY]: "{not json" });
  const store = createStore(storage);
  assert.equal(store.damaged, true);
  assert.equal(store.persistent, true);
  assert.equal(storage.data[KEPT_KEY], "{not json", "the damaged text is kept exactly as it was");
  assert.deepEqual(JSON.parse(storage.data[KEY]).wins, [], "and a new list is started");
  store.state.wins.push(cleanWin({ id: "w1", prize: "Concert tickets", station: "now", date: "2026-12-20", value: 80 }));
  assert.equal(store.save(), true);
  assert.equal(storage.data[KEPT_KEY], "{not json", "a save never touches the kept copy");
  // The next time she opens the desk the list reads cleanly, and nothing more is said.
  const again = createStore(storage);
  assert.equal(again.damaged, false);
  assert.equal(again.state.wins.length, 1);

  // The wrong shape: JSON, but not a list of wins in any form this desk has written.
  for (const text of ['"hello"', "5", "true", '{"v":1,"wins":"lots"}', '{"v":1,"wins":{"a":1}}']) {
    const odd = fakeStorage({ [KEY]: text });
    const made = createStore(odd);
    assert.equal(made.damaged, true, text);
    assert.equal(odd.data[KEPT_KEY], text, text);
    assert.equal(made.persistent, true, text);
  }
  // A plain empty or older shape is not damage.
  for (const text of ["null", "{}", "[]", '[{"prize":"Tickets"}]', JSON.stringify({ v: 1, wins: [] })]) {
    const fine = fakeStorage({ [KEY]: text });
    assert.equal(createStore(fine).damaged, false, text);
    assert.equal(KEPT_KEY in fine.data, false, text);
  }

  // A copy kept earlier is never written over: a second damaged list goes beside it.
  const twice = fakeStorage({ [KEY]: "{second", [KEPT_KEY]: "{first" });
  assert.equal(createStore(twice).damaged, true);
  assert.equal(twice.data[KEPT_KEY], "{first");
  assert.equal(twice.data[`${KEPT_KEY}-2`], "{second");
  // The same damaged text met again is not copied twice.
  twice.data[KEY] = "{first";
  createStore(twice);
  assert.deepEqual(Object.keys(twice.data).sort(), [KEY, KEPT_KEY, `${KEPT_KEY}-2`].sort());

  // If the copy cannot be kept, nothing is written over the damaged text.
  const full = {
    data: { [KEY]: "{not json" },
    getItem(k) { return k in this.data ? this.data[k] : null; },
    setItem() { throw new Error("full"); },
  };
  const stuck = createStore(full);
  assert.equal(stuck.persistent, false);
  assert.equal(stuck.save(), false);
  assert.equal(full.data[KEY], "{not json");

  // A list in which not one win can be read is a list that could not be read: kept, and said.
  for (const text of ["[1,2]", '{"v":1,"wins":[7,null]}']) {
    const none = fakeStorage({ [KEY]: text });
    const made = createStore(none);
    assert.equal(made.damaged, true, text);
    assert.equal(none.data[KEPT_KEY], text, text);
    assert.equal(made.persistent, true, text);
  }

  // A list that reads, but holds a win this desk has to leave out, is kept aside too, quietly.
  const text = JSON.stringify({ v: 1, wins: [{ id: "a", prize: "Tickets", station: "now", date: "2026-05-02", value: 50 }, { id: "b", prize: 7 }] });
  const part = fakeStorage({ [KEY]: text });
  const partly = createStore(part);
  assert.equal(partly.damaged, false);
  assert.equal(partly.state.wins.length, 1);
  assert.equal(part.data[KEPT_KEY], text);
});

test("the win form refuses what cannot be right, and names the field at fault", () => {
  const today = { ymd: "2026-12-24", y: 2026 };
  const base = { prize: "Concert tickets", station: "now", yearOnly: false, date: "2026-11-02", year: "", value: "" };
  const read = (changes) => readWin({ ...base, ...changes }, today);
  assert.deepEqual(read({}), { win: { prize: "Concert tickets", station: "now", date: "2026-11-02", year: null, value: null } });
  assert.equal(read({ prize: "   " }).focus, "prize");
  // Dates: a real day, not ahead of today, and not before 1950.
  assert.equal(read({ date: "2026-12-24" }).win.date, "2026-12-24");
  assert.equal(read({ date: "2026-12-25" }).focus, "date");
  assert.match(read({ date: "2026-12-25" }).error, /still ahead/);
  assert.equal(read({ date: "1950-01-01" }).win.date, "1950-01-01");
  assert.equal(read({ date: "1949-12-31" }).focus, "date");
  assert.match(read({ date: "1900-06-01" }).error, /too far back/);
  assert.equal(read({ date: "2026-02-30" }).focus, "date");
  assert.equal(read({ date: "" }).focus, "date");
  // Years: four digits, 1950 to last year.
  assert.equal(read({ yearOnly: true, year: "2019" }).win.year, 2019);
  assert.equal(read({ yearOnly: true, year: "2019" }).win.date, null);
  assert.equal(read({ yearOnly: true, year: "1950" }).win.year, 1950);
  for (const year of ["1949", "1900", "19", "2027", "2026", "", "20x9", "2019.5"]) assert.equal(read({ yearOnly: true, year }).focus, "year", year);
  assert.match(read({ yearOnly: true, year: "1900" }).error, /too far back/);
  // Values: plain dollars, up to a million, or blank.
  assert.equal(read({ value: "$1,080.50" }).win.value, 1080.5);
  assert.equal(read({ value: " 120 " }).win.value, 120);
  assert.equal(read({ value: "0" }).win.value, 0);
  assert.equal(read({ value: "1000000" }).win.value, 1000000);
  for (const value of ["1000000.01", "99999999999999999999999", "1e99"]) assert.equal(read({ value }).focus, "value", value);
  assert.match(read({ value: "99999999999999999999999" }).error, /\$1,000,000 or less/);
  for (const value of ["abc", "-5", "1e3", "0x10", "Infinity", "1.2.3", "."]) {
    assert.equal(read({ value }).focus, "value", value);
    assert.match(read({ value }).error, /as a number/, value);
  }
  // Nothing the form says shouts.
  for (const changes of [{ prize: "" }, { date: "1900-01-01" }, { date: "2030-01-01" }, { value: "x" }, { value: "2000000" }, { yearOnly: true, year: "1900" }, { yearOnly: true, year: "2026" }]) {
    assert.doesNotMatch(read(changes).error, /!/);
  }
});

test("the greeting follows the Pacific hour: morning from 4, afternoon from noon, evening from 5", () => {
  const said = (iso) => greeting(at(iso).h);
  assert.equal(said("2026-12-26T03:59:00-08:00"), "Good evening.");
  assert.equal(said("2026-12-26T04:00:00-08:00"), "Good morning.");
  assert.equal(said("2026-12-26T11:59:00-08:00"), "Good morning.");
  assert.equal(said("2026-12-26T12:00:00-08:00"), "Good afternoon.");
  assert.equal(said("2026-12-26T16:59:00-08:00"), "Good afternoon.");
  assert.equal(said("2026-12-26T17:00:00-08:00"), "Good evening.");
  assert.equal(said("2026-12-26T01:00:00-08:00"), "Good evening.");
  // The hour is California's, in summer too, whatever the device says.
  assert.equal(said("2027-07-01T11:30:00Z"), "Good morning.");
  assert.equal(said("2027-07-01T10:30:00Z"), "Good evening.");
});

test("a preview moment is used only when it is a plain date or time between 2020 and 2100", () => {
  assert.equal(previewMoment("2027-01-12T08:00:00-08:00"), Date.parse("2027-01-12T08:00:00-08:00"));
  assert.equal(previewMoment("2027-01-12"), Date.UTC(2027, 0, 12));
  for (const value of ["275760-09-13", "1999-12-31", "2019-12-31T23:59:59Z", "2101-01-01T00:00:00Z", "9999-12-31", "hello", "", "5", "2027", "2027-13-45", "2027-01-12junk", null, undefined, 1799769600000]) {
    assert.equal(previewMoment(value), null, String(value));
  }
  // Whatever is let through can be drawn: the day it names and the days around it are real days.
  for (const value of ["2020-01-01T00:00:00Z", "2100-12-31T23:59:59Z"]) {
    const p = pacificParts(new Date(previewMoment(value)));
    assert.match(addDays(p.ymd, 7), /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Number.isFinite(pacificInstant(p.ymd, p.minutes).getTime()));
  }
});

test("phone numbers, clock times and waits are marked to stay on one line, and no word is changed", () => {
  const kept = (text) => keepRuns(text).filter((part) => part.keep).map((part) => part.text);
  assert.deepEqual(kept(`The desk shows this until about ${sayTime(8 * 60 + 15)}. Call puts the number in your phone.`), ["8:15 AM."]);
  assert.deepEqual(kept("Contests last checked Thursday, December 24 at 9:40 PM."), ["9:40 PM."]);
  assert.deepEqual(kept("About 8 AM, 10 AM and 2 PM"), ["8 AM", "10 AM", "2 PM"]);
  assert.deepEqual(kept("Call (916) 866-1005. Or 1-800-850-1051, or 916-999-9696."), ["(916) 866-1005", "1-800-850-1051", "916-999-9696"]);
  assert.deepEqual(kept("Concert tickets started a 90-day wait."), ["90-day"]);
  assert.deepEqual(kept("a 30-day wait, a 6-month wait, a 12-month wait"), ["30-day", "6-month", "12-month"]);
  assert.deepEqual(kept("Clear to win. Text WIN to 91686 before noon on 2026-12-24 for $1,000."), []);
  assert.deepEqual(kept("5 Amazing prizes and 100 pm"), []);
  // Every wait the rules can name is caught, the way the page words it.
  for (const value of [50, 300, 700, 5000]) {
    const words = tierFor(value).words.replace(" ", "-").replace(/s$/, "");
    assert.deepEqual(kept(`Started a ${words} wait.`), [words]);
  }
  // Every phone number on the board is caught as the board shows it.
  for (const phone of Object.values(live.phones)) assert.deepEqual(kept(`Call ${phone.show} now.`), [phone.show]);
  for (const text of ["", "Plain words.", "Call (916) 866-1005 at 8:15 AM <b>now</b> & then"]) {
    assert.equal(keepRuns(text).map((part) => part.text).join(""), text);
  }
  assert.deepEqual(keepRuns(null), []);
});

test("export then import brings the list back, without doubling it", () => {
  const store = createStore(fakeStorage());
  store.state.wins.push(win("2026-05-02", 150), win("2026-07-04", null));
  const file = exportWins(store.state, "2026-12-24");
  const fresh = createStore(fakeStorage());
  assert.deepEqual(importWins(fresh.state, file), { added: 2, skipped: 0, updated: 0 });
  assert.deepEqual(importWins(fresh.state, file), { added: 0, skipped: 2, updated: 0 });
  assert.equal(fresh.state.wins.length, 2);
  assert.throws(() => importWins(fresh.state, "not a backup"));
});

test("a starter link adds its wins once, flagged to confirm, and they stay removed if she removes them", () => {
  const payload = Buffer.from(JSON.stringify({ w: [["Concert tickets at the arena", "now", "2026-12-18"]] })).toString("base64url");
  const starter = readStarter(`#starter=${payload}`);
  assert.equal(starter.length, 1);
  assert.equal(starter[0].confirm, true);
  assert.equal(starter[0].value, null);
  const state = migrate(null);
  assert.equal(acceptStarter(state, starter), 1);
  assert.equal(acceptStarter(state, readStarter(`#starter=${payload}`)), 0);
  state.wins = [];
  assert.equal(acceptStarter(state, readStarter(`#starter=${payload}`)), 0);
  assert.deepEqual(readStarter("#starter=%%%"), []);
  assert.deepEqual(readStarter("#c-cash"), []);
});

// ---- two tabs ---------------------------------------------------------------

test("two tabs: a tab that syncs first never saves an old list over a new win", () => {
  const storage = fakeStorage();
  const older = createStore(storage); // the tab she opened first
  const newer = createStore(storage); // the same link opened again
  const held = older.state; // app.js holds on to this object
  newer.state.wins.push(cleanWin({ id: "w1", prize: "Concert tickets", station: "now", date: "2026-12-20", value: 250 }));
  newer.state.checks.cash = true;
  assert.equal(newer.save(), true);

  // Before sync() existed the older tab's next save, a routine board refresh, wiped the win.
  assert.equal(older.sync(), true, "something changed");
  assert.equal(older.state, held, "the same object, changed in place");
  assert.deepEqual(held.wins.map((w) => w.prize), ["Concert tickets"]);
  assert.equal(held.checks.cash, true);
  held.board = { checked: "2026-12-26T09:00:00-08:00", phones: {}, contests: [], windows: [] };
  assert.equal(older.save(), true);
  assert.deepEqual(JSON.parse(storage.data[KEY]).wins.map((w) => w.prize), ["Concert tickets"], "the win survives the older tab's save");

  // Nothing new: nothing to do, including right after this tab's own save.
  assert.equal(older.sync(), false);
  // And back the other way: a removal in one tab reaches the other.
  assert.equal(newer.sync(), true);
  assert.ok(newer.state.board, "the other tab's board copy came across");
  newer.state.wins = [];
  newer.save();
  assert.equal(older.sync(), true);
  assert.deepEqual(held.wins, []);
});

test("sync never trades a list in memory for something worse", () => {
  const storage = fakeStorage();
  const store = createStore(storage);
  store.state.wins.push(cleanWin({ id: "w1", prize: "Concert tickets", station: "now", date: "2026-12-20", value: 250 }));
  store.save();
  // The key has gone (site data cleared by the system): keep the list, and put it back on the next save.
  delete storage.data[KEY];
  assert.equal(store.sync(), false);
  assert.equal(store.state.wins.length, 1);
  assert.equal(store.save(), true);
  assert.equal(JSON.parse(storage.data[KEY]).wins.length, 1);
  // Unreadable text: not taken in.
  storage.data[KEY] = "{not json";
  assert.equal(store.sync(), false);
  assert.equal(store.state.wins.length, 1);
  // A tab that is not saving keeps what it has in memory.
  const blocked = createStore({ getItem: () => JSON.stringify({ v: 1, wins: [] }), setItem() { throw new Error("full"); } });
  assert.equal(blocked.persistent, false);
  blocked.state.wins.push({ id: "m", prize: "Only in memory" });
  assert.equal(blocked.sync(), false);
  assert.equal(blocked.state.wins.length, 1);
  assert.equal(createStore(undefined).sync(), false);
});

// ---- a newer desk's list ------------------------------------------------------

test("a list written by a newer desk is shown but never cleaned and never written", () => {
  // Things this version would "clean": a station it does not know, a date-time, a value in words.
  const text = JSON.stringify({ v: 2, wins: [{ id: "a", prize: "Tickets", station: "kfbk", date: "2027-02-01T10:00", value: "about 90" }], somethingNew: [1, 2] });
  const storage = fakeStorage({ [KEY]: text });
  const store = createStore(storage);
  assert.equal(store.newer, true, "the page can say so");
  assert.equal(store.persistent, false, "and knows nothing it changes will be kept");
  assert.equal(store.state.wins.length, 1, "her wins are still listed");
  assert.equal(store.state.wins[0].prize, "Tickets");
  assert.equal(storage.data[KEY], text, "opening the desk did not touch the stored text");
  assert.equal(storage.writes, 0);
  store.state.wins.push({ id: "b", prize: "Added by the old desk" });
  assert.equal(store.save(), false);
  assert.equal(store.sync(), false);
  assert.equal(storage.data[KEY], text, "nor did a save");
  assert.equal(storage.writes, 0);

  // This version's own list is read and written as before.
  const mine = createStore(fakeStorage({ [KEY]: JSON.stringify({ v: 1, wins: [] }) }));
  assert.equal(mine.newer, false);
  assert.equal(mine.persistent, true);

  // An open tab finds that another tab, already updated, has saved a newer list: it stops writing.
  const shared = fakeStorage();
  const old = createStore(shared);
  assert.equal(old.persistent, true);
  shared.data[KEY] = text;
  assert.equal(old.sync(), true);
  assert.equal(old.newer, true);
  assert.equal(old.state.wins.length, 1);
  assert.equal(old.save(), false);
  assert.equal(shared.data[KEY], text);
});

// ---- backup, continued --------------------------------------------------------

const starterLink = (rows) => `#starter=${Buffer.from(JSON.stringify({ w: rows })).toString("base64url")}`;

test("a backup's corrected copy replaces a starter win that is still waiting to be confirmed", () => {
  const link = starterLink([["Concert tickets", "now", "2026-12-18"]]);
  // The old phone: the card's win arrives, she corrects the date and adds the value, then logs another.
  const oldPhone = migrate(null);
  acceptStarter(oldPhone, readStarter(link));
  oldPhone.wins[0] = cleanWin({ ...oldPhone.wins[0], date: "2026-12-16", value: 320, confirm: false });
  oldPhone.wins.push(cleanWin({ id: "w2", prize: "Movie passes", station: "mix", date: "2027-02-01", value: 40 }));
  const file = exportWins(oldPhone, "2027-03-01");

  // The new phone: the card link is opened first, so the untouched win is already there.
  const newPhone = migrate(null);
  acceptStarter(newPhone, readStarter(link));
  assert.equal(newPhone.wins[0].confirm, true);
  assert.deepEqual(importWins(newPhone, file), { added: 1, skipped: 0, updated: 1 });
  assert.equal(newPhone.wins.length, 2);
  const starter = newPhone.wins.find((w) => w.id === oldPhone.wins[0].id);
  assert.deepEqual({ date: starter.date, value: starter.value, confirm: starter.confirm }, { date: "2026-12-16", value: 320, confirm: false });
  // A second import changes nothing.
  assert.deepEqual(importWins(newPhone, file), { added: 0, skipped: 2, updated: 0 });
  assert.equal(newPhone.wins.length, 2);

  // The other way round, this phone's copy stands: a win she has confirmed here is never replaced by a file.
  const stale = exportWins({ wins: [cleanWin({ ...starter, date: "2026-12-18", value: null, confirm: true })] }, "2027-03-02");
  assert.deepEqual(importWins(newPhone, stale), { added: 0, skipped: 1, updated: 0 });
  assert.equal(newPhone.wins.find((w) => w.id === starter.id).value, 320);
  const edited = exportWins({ wins: [cleanWin({ ...starter, value: 999 })] }, "2027-03-02");
  assert.deepEqual(importWins(newPhone, edited), { added: 0, skipped: 1, updated: 0 });
  assert.equal(newPhone.wins.find((w) => w.id === starter.id).value, 320);
});

test("a backup can carry the starter links already offered, so a removed starter stays gone on a new phone", () => {
  const link = starterLink([["Concert tickets", "now", "2026-12-18"]]);
  const oldPhone = migrate(null);
  acceptStarter(oldPhone, readStarter(link));
  oldPhone.wins = []; // she removed it
  oldPhone.wins.push(cleanWin({ id: "w2", prize: "Movie passes", station: "mix", date: "2027-02-01", value: 40 }));

  // The file is unchanged unless the starters are asked for.
  assert.deepEqual(Object.keys(JSON.parse(exportWins(oldPhone, "2027-03-01"))).sort(), ["app", "exported", "v", "wins"]);
  const file = exportWins(oldPhone, "2027-03-01", { starters: true });
  assert.deepEqual(JSON.parse(file).starters, ["starter-0-2026-12-18"]);

  const newPhone = migrate(null);
  assert.deepEqual(importWins(newPhone, file), { added: 1, skipped: 0, updated: 0 });
  assert.deepEqual(newPhone.starters, ["starter-0-2026-12-18"]);
  assert.equal(acceptStarter(newPhone, readStarter(link)), 0, "opening the card link afterwards does not bring it back");
  assert.deepEqual(newPhone.wins.map((w) => w.prize), ["Movie passes"]);
  importWins(newPhone, file);
  assert.deepEqual(newPhone.starters, ["starter-0-2026-12-18"], "listed once");
  // A file with a strange starters field is still read for its wins.
  const odd = migrate(null);
  assert.deepEqual(importWins(odd, JSON.stringify({ wins: [{ prize: "Mug" }], starters: [5, null, "", "starter-9-x"] })), { added: 1, skipped: 0, updated: 0 });
  assert.deepEqual(odd.starters, ["starter-9-x"]);
  assert.deepEqual(importWins(migrate(null), JSON.stringify({ wins: [{ prize: "Mug" }], starters: "no" })), { added: 1, skipped: 0, updated: 0 });
});

test("an id that appears twice in one file does not make two rows that act as one", () => {
  const file = JSON.stringify({ wins: [
    { id: "a", prize: "One", station: "now", date: "2026-01-01" },
    { id: "a", prize: "Two", station: "now", date: "2026-02-01" },
  ] });
  const state = migrate(null);
  // One id is one win. The second is left out and counted, so the note can say so.
  assert.deepEqual(importWins(state, file), { added: 1, skipped: 1, updated: 0 });
  assert.deepEqual(state.wins.map((w) => w.prize), ["One"]);
  assert.equal(state.wins[0].id, "a");
  // Bringing the same file in again adds nothing.
  assert.deepEqual(importWins(state, file), { added: 0, skipped: 2, updated: 0 });
  assert.equal(state.wins.length, 1);
});

test("a copy brought back is held to the form's rules for dates", () => {
  const today = "2026-12-24";
  const file = JSON.stringify({ wins: [
    { id: "ok", prize: "Fine", station: "now", date: "2026-12-24", value: 50 },
    { id: "ahead", prize: "Tomorrow", station: "now", date: "2026-12-25", value: 50 },
    { id: "old", prize: "Too old", station: "now", date: "1949-12-31", value: 50 },
    { id: "never", prize: "No such day", station: "now", date: "2026-02-30", value: 50 },
    { id: "words", prize: "Not a date", station: "now", date: "last spring", value: 50 },
    { id: "year-ahead", prize: "Next year", station: "now", year: 2027 },
    { id: "year-old", prize: "Long ago", station: "now", year: 1900 },
    { id: "year-ok", prize: "By year", station: "now", year: 2019 },
    { id: "undated", prize: "No date at all", station: "now", date: null },
    { id: "huge", prize: "Too much", station: "now", date: "2026-06-01", value: -5 },
  ] });
  const state = migrate(null);
  assert.deepEqual(importWins(state, file, today), { added: 4, skipped: 6, updated: 0 });
  assert.deepEqual(state.wins.map((w) => w.id), ["ok", "year-ok", "undated", "huge"]);
  assert.equal(state.wins.find((w) => w.id === "huge").value, null, "a value the form would refuse is still left as no value");
  assert.equal(eligibility(state.wins.filter((w) => w.id === "ok"), today).state, "hold");
  // Without a day to measure against, only the dates that are wrong on any day are refused.
  const loose = migrate(null);
  assert.deepEqual(importWins(loose, file), { added: 6, skipped: 4, updated: 0 });
});

test("a value with a comma is read only when the comma marks thousands", () => {
  const today = { ymd: "2026-12-24", y: 2026 };
  const read = (value) => readWin({ prize: "Concert tickets", station: "now", yearOnly: false, date: "2026-11-02", year: "", value }, today);
  assert.equal(read("1,080.50").win.value, 1080.5);
  assert.equal(read("$1,000").win.value, 1000);
  assert.equal(read("1,000,000").win.value, 1000000);
  assert.equal(read("12,345").win.value, 12345);
  for (const value of ["1.200,50", "1,5", "120,50", "1,0800", "1,", ",500", "1,,000", "12,34,567"]) {
    const result = read(value);
    assert.equal(result.focus, "value", value);
    assert.equal(result.error, "Enter the value as a number, like 120, or leave it blank.", value);
  }
});

test("a starter link gives at most fifty wins", () => {
  const rows = Array.from({ length: 2500 }, (_, i) => [`Prize ${i}`, "now", "2026-12-18"]);
  const wins = readStarter(starterLink(rows));
  assert.equal(STARTER_MOST, 50);
  assert.equal(wins.length, 50);
  assert.equal(wins[49].prize, "Prize 49");
  const state = migrate(null);
  assert.equal(acceptStarter(state, wins), 50);
  assert.equal(state.wins.length, 50);
});

test("a win with a date and no value: on hold for at least the shortest wait, then asked for its value", () => {
  assert.equal(SHORTEST_WAIT_DAYS, 30, "the first line of the table");
  const open = [win("2026-11-25", null)];
  // 29 days on: still inside the shortest wait there is.
  const day29 = standing(open, "2026-12-24");
  assert.equal(day29.headline, "hold-at-least");
  assert.equal(day29.atLeast, "2026-12-25");
  assert.equal(day29.until, null, "no exact date is claimed");
  assert.equal(day29.prizes.state, "needs-value");
  // 30 days on: a 30-day wait would be over today, so nothing is known any more.
  assert.deepEqual({ headline: standing(open, "2026-12-25").headline, atLeast: standing(open, "2026-12-25").atLeast }, { headline: "needs-value", atLeast: null });
  assert.deepEqual({ headline: standing(open, "2026-12-26").headline, atLeast: standing(open, "2026-12-26").atLeast }, { headline: "needs-value", atLeast: null });
  // The newest such win sets the date.
  assert.equal(standing([win("2026-12-01", null), win("2026-12-20", null, "mix", { id: "b" })], "2026-12-24").atLeast, "2027-01-19");
  // A win the desk cannot place in time comes first: it still asks for the date.
  assert.equal(standing([win("2026-12-20", null), { id: "u", prize: "Tickets", station: "now", date: null, year: null, value: 80 }], "2026-12-24").headline, "needs-value");
  // A known wait is the headline when there is one, and another station's prize starts none.
  assert.equal(standing([win("2026-12-20", null), win("2026-12-10", 250, "now", { id: "k" })], "2026-12-24").headline, "hold");
  assert.equal(standing([win("2026-12-20", null, "other")], "2026-12-24").headline, "clear");
});

test("a win whose longest possible wait is over needs no value", () => {
  const today = "2026-12-24";
  assert.equal(waitOver(win("2025-12-24", null), today), true, "twelve months to the day");
  assert.equal(waitOver(win("2025-12-25", null), today), false);
  assert.equal(waitOver(win("2026-12-01", null), today), false);
  assert.equal(waitOver(win("2024-02-29", null), "2025-02-28"), false, "a leap day's twelve months end on March 1");
  assert.equal(waitOver(win("2024-02-29", null), "2025-03-01"), true);
  const byYear = (year) => ({ id: `y${year}`, prize: "Tickets", station: "now", date: null, year, value: null });
  assert.equal(waitOver(byYear(2019), today), true);
  assert.equal(waitOver(byYear(2025), today), false, "it could have been last December");
  assert.equal(waitOver(byYear(2025), "2026-12-31"), true);
  assert.equal(waitOver(byYear(2026), today), false, "a year that has not ended cannot be placed");
  assert.equal(waitOver({ id: "n", prize: "Tickets", station: "now", date: null, year: null, value: null }, today), false);
  // It agrees with the rules: such a win never keeps the answer open.
  for (const w of [win("2025-12-24", null), byYear(2019)]) assert.equal(eligibility([w], today).state, "clear");
  for (const w of [win("2025-12-25", null), byYear(2025)]) assert.equal(eligibility([w], today).state, "needs-value");
});

test("for the three stations the desk knows, the number it dials is always the verified one", () => {
  const tels = (b) => Object.fromEntries(Object.entries(cleanBoard(b).phones).map(([id, phone]) => [id, phone.tel]));
  const sure = { now: "+19168661005", knci: "+18008501051", mix: "+19169999696" };
  assert.deepEqual(tels(board), sure);
  const spoil = (change) => {
    const raw = structuredClone(board);
    change(raw);
    return raw;
  };
  for (const [why, change] of [
    ["a different number", (b) => { b.phones.now.tel = "+19005551234"; b.phones.now.show = "(900) 555-1234"; }],
    ["a number that is not one", (b) => { b.phones.knci.tel = "call us"; }],
    ["a number with a body", (b) => { b.phones.mix.tel = "+19169999696?body=WIN"; }],
    ["no number", (b) => { delete b.phones.mix.tel; }],
    ["a station that is null", (b) => { b.phones.knci = null; }],
    ["a station left out", (b) => { delete b.phones.now; }],
    ["no stations at all", (b) => { b.phones = {}; }],
  ]) {
    const clean = cleanBoard(spoil(change));
    assert.deepEqual(Object.fromEntries(Object.entries(clean.phones).map(([id, phone]) => [id, phone.tel])), sure, why);
    for (const [id, phone] of Object.entries(clean.phones)) assert.equal(phone.show, FALLBACK_PHONES[id].show, `${why}: the number shown is the number dialled`);
    for (const id of Object.keys(sure)) assert.equal(clean.phones[id].name, FALLBACK_PHONES[id].name, why);
  }
  // What the board says about a station besides its number is kept.
  assert.equal(cleanBoard(spoil((b) => { b.phones.now.use = "Studio line"; })).phones.now.use, "Studio line");
  // A station the desk does not know is taken as the board gives it, or left out when it cannot be read.
  const extra = cleanBoard(spoil((b) => { b.phones.other = { name: "Another", tel: "+19165550000" }; b.phones.bad = null; }));
  assert.equal(extra.phones.other.tel, "+19165550000");
  assert.equal("bad" in extra.phones, false);
  assert.equal(extra.skipped, 1);
});

// ---- the privacy check's matching ----------------------------------------------
// Made-up terms only. The real ones are private and never leave card/private-terms.txt.

test("the privacy check finds a term however it is spelled out", () => {
  const terms = parseTerms("# a comment\nZzyzxname\n\nPe\u00f1a Street\n555-0142\nQuux Arena\nO'Quux\n");
  assert.deepEqual(terms.map((t) => t.line), [2, 4, 5, 6, 7], "each term is known by its line in the file");
  const found = (text) => [...new Set(scanText(text, terms).map((hit) => hit.term.line))].sort();
  assert.deepEqual(found("plain: Zzyzxname, ZZYZXNAME and zzyzxname's"), [2]);
  assert.deepEqual(found("street: Pe\u00f1a Street"), [4], "an accented term in a UTF-8 file");
  assert.deepEqual(found("street: Pena  street"), [4], "and without its accent");
  assert.deepEqual(found("<p>tickets at the Quux\nArena</p>"), [6], "split by a line break");
  assert.deepEqual(found("Quux&nbsp;Arena"), [6]);
  assert.deepEqual(found("Quux   Arena, quux-arena, quux_arena"), [6]);
  assert.deepEqual(found("#QuuxArena"), [6], "a phrase with its spaces closed up");
  assert.deepEqual(found("<p>Zzyzx&#110;ame</p>"), [2], "an HTML entity");
  assert.deepEqual(found('{"a":"Zzyzx\\u006eame"}'), [2], "a JSON escape");
  assert.deepEqual(found("?q=Quux%20Arena"), [6], "percent-encoding");
  assert.deepEqual(found("O\u2019Quux and OQuux"), [7], "any apostrophe, or none");
  assert.deepEqual(found("call (916) 555 0142"), [5]);
  assert.deepEqual(found("5550142"), [5]);
  assert.deepEqual(found("+19165550142"), [5]);
  assert.deepEqual(found("tel:916.555.0142"), [5]);
  assert.deepEqual(found(starterLink([["Zzyzxname tickets at Quux Arena", "now", "2026-12-18"]])), [2, 6], "inside a starter link");
  assert.equal(scanText(starterLink([["Zzyzxname", "now", null]]), terms)[0].starter, true);
  assert.equal(scanText("line one\nline two has Zzyzxname", terms)[0].line, 2, "the line is reported");
  // And it does not cry wolf.
  assert.deepEqual(found("Nothing to see: the arena, a quux, 555-0143, 555 014 and 2 more, a rock lineup"), []);
  assert.deepEqual(found("zzyzx name"), [], "one word split in two is not that word");
});

test("a station-ok term is excused only in the stations' own words, and no term is ever printed", () => {
  const terms = parseTerms("Zzyzxname\nstation-ok: Quux Arena\n  STATION-OK:Other Hall\n");
  assert.deepEqual(terms.map((t) => [t.line, t.stationOk]), [[1, false], [2, true], [3, true]]);
  assert.equal(scanText("at Quux Arena", terms)[0].term.stationOk, true, "it is still found");
  assert.equal(scanText("at other hall", terms)[0].term.line, 3);
  for (const path of ["data/raw/now100fm.com/contests.json", "tests/fixtures/pipeline/api-now100fm.com.json", "site/board.json", "site/calendar.ics"]) {
    assert.equal(isStationPath(path), true, path);
  }
  for (const path of ["site/index.html", "site/js/app.js", "site/board.json.bak", "README.md", "tests/logic.test.mjs", "tests/e2e/fixtures/board.json", "datafile.txt", "card/starter.json"]) {
    assert.equal(isStationPath(path), false, path);
  }
  // The parsed terms hold no readable copy of a phrase with capitals or punctuation, and a
  // path that contains a term is masked before it is shown.
  assert.ok(!JSON.stringify(terms).includes("Quux Arena"));
  assert.equal(safePath("site/Zzyzxname-notes/a.txt", terms), "site/[hidden]/a.txt");
  assert.equal(safePath("site/js/app.js", terms), "site/js/app.js");
});

// ---- a board the desk cannot read -------------------------------------------

test("the seed board is drawn exactly as it was written: nothing skipped, nothing changed", () => {
  const clean = cleanBoard(board);
  assert.equal(clean.skipped, 0);
  const { skipped, ...rest } = clean;
  assert.deepEqual(rest, board);
  assert.notEqual(clean, board, "a copy, so storage keeps the board as it arrived");
});

test("something that is not a board at all is refused", () => {
  for (const bad of [null, undefined, "board", 7, [], {}, { phones: {}, contests: [] }, { phones: [], contests: [], windows: [] }, { phones: {}, contests: {}, windows: [] }]) {
    assert.equal(cleanBoard(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(cleanBoard({ phones: {}, contests: [], windows: [] }), { phones: FALLBACK_PHONES, contests: [], windows: [], checked: null, stale: [], skipped: 0 });
});

test("a board entry the page could trip over is left out, and never guessed at", () => {
  const good = () => structuredClone(board);
  const cash = (b) => b.contests.find((c) => c.id === "cash");
  const calls = (b) => b.windows.find((w) => w.id === "cash-calls");

  // Left out whole, and counted.
  const dropped = [
    ["a contest that is null", (b) => b.contests.push(null), "contests"],
    ["a contest with no id", (b) => { delete b.contests[0].id; }, "contests"],
    ["a contest with no title", (b) => { b.contests[0].title = 7; }, "contests"],
    ["a second contest with the same id", (b) => b.contests.push({ ...b.contests[0] }), "contests"],
    ["a window that is a string", (b) => b.windows.push("8 AM"), "windows"],
    ["times as words", (b) => { calls(b).times = ["8:00"]; }, "windows"],
    ["no times at all", (b) => { calls(b).times = []; }, "windows"],
    ["a time past midnight", (b) => { calls(b).times = [480, 1440]; }, "windows"],
    ["days as names", (b) => { calls(b).days = ["Tue"]; }, "windows"],
    ["no days", (b) => { delete calls(b).days; }, "windows"],
    ["a first day that is not a date", (b) => { calls(b).from = "January"; }, "windows"],
    ["a last day that cannot exist", (b) => { calls(b).to = "2027-02-30"; }, "windows"],
    ["a range with no end", (b) => { const w = calls(b); delete w.times; w.start = 480; }, "windows"],
    ["a phone that is null", (b) => { b.phones.extra = null; }, "phones"],
    ["a phone with no number", (b) => { b.phones.extra = { name: "Another station" }; }, "phones"],
  ];
  for (const [why, change, list] of dropped) {
    const raw = good();
    change(raw);
    const clean = cleanBoard(raw);
    assert.equal(clean.skipped, 1, why);
    // An entry added to the list is dropped again; an entry spoiled in place is one fewer.
    const count = (b) => (list === "phones" ? Object.keys(b.phones).length : b[list].length);
    const added = count(raw) > count(board);
    assert.equal(count(clean), added ? count(board) : count(board) - 1, why);
  }

  // A contest date the desk cannot read: the contest stays, but it is never called open.
  for (const field of ["opens", "closes"]) {
    const raw = good();
    cash(raw)[field] = "2027-03-12T23:59:00-08:00";
    const clean = cleanBoard(raw);
    assert.equal(clean.skipped, 0);
    assert.equal(cash(clean)[field], null);
    assert.equal(contestStatus(cash(clean), "2027-01-05").state, "unconfirmed", `a bad ${field} date`);
    assert.equal(contestStatus(cash(board), "2027-01-05").state, "closes", "the real one is open");
  }

  // Harmless repairs: nothing is invented, the awkward part is simply not used.
  const raw = good();
  cash(raw).todo = ["Register"];
  cash(raw).track = 5;
  cash(raw).steps = "Register online";
  cash(raw).names = [null, { name: "Cash Grab" }, { name: "Cash Grab", station: "Mix 96", link: "https://mix96sac.com/" }];
  delete calls(raw).phones;
  raw.stale = "knci";
  raw.checked = 20261224;
  const clean = cleanBoard(raw);
  assert.equal(clean.skipped, 0);
  assert.equal("todo" in cash(clean), false);
  assert.equal("track" in cash(clean), false);
  assert.deepEqual(cash(clean).steps, []);
  assert.deepEqual(cash(clean).names, [{ name: "Cash Grab", station: "Mix 96", link: "https://mix96sac.com/" }]);
  assert.deepEqual(calls(clean).phones, []);
  assert.deepEqual(clean.stale, []);
  assert.equal(clean.checked, null);
  // The original is never changed.
  assert.deepEqual(cash(raw).todo, ["Register"]);

  // What is left always runs through the window maths without throwing.
  for (const [, change] of dropped) {
    const broken = good();
    change(broken);
    const safe = cleanBoard(broken);
    const now = at("2027-01-12T16:00:00Z");
    liveNow(safe.windows, now);
    nextUp(safe.windows, now);
    const week = agenda(safe, now.ymd, 7, now.minutes);
    for (const w of week.possible) sayTimes(w);
    for (const c of safe.contests) contestStatus(c, now.ymd);
  }
});

// ---- the service worker's version stamp --------------------------------------

function copyOfSite(t) {
  const dir = mkdtempSync(join(tmpdir(), "contest-desk-stamp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(SITE, dir, { recursive: true });
  return dir;
}

test("the worker's list of files matches the site folder, and the committed worker is not stale", () => {
  const sw = readFileSync(join(SITE, "sw.js"), "utf8");
  const shell = readShell(sw);
  assert.deepEqual(checkShell(shell, listFiles(SITE)), [], "every file in site/ is either saved by the worker or listed as never saved");
  for (const path of NOT_SAVED) assert.ok(!shell.includes(path), `${path} must never be saved`);
  assert.ok(!shell.includes("calendar.ics") && NOT_SAVED.includes("calendar.ics"), "the feed is never saved");
  assert.ok(shell.includes("./") && shell.includes("index.html") && shell.includes("board.json"));
  assert.deepEqual(DATA, ["board.json"]);
  // As committed it carries the placeholder. If a deploy step has already stamped it, the stamp must be the right one.
  const result = stamp(SITE, { write: false });
  assert.ok(result.was === PLACEHOLDER || result.was === result.version, `sw.js says ${result.was}`);
  assert.equal(readFileSync(join(SITE, "sw.js"), "utf8"), sw, "a check never writes");
});

test("stamping writes a version made from the shell's contents, and only the version line changes", (t) => {
  const dir = copyOfSite(t);
  const before = readFileSync(join(dir, "sw.js"), "utf8");
  const first = stamp(dir);
  assert.match(first.version, /^desk-[0-9a-f]{10}$/);
  assert.notEqual(first.version, PLACEHOLDER);
  const after = readFileSync(join(dir, "sw.js"), "utf8");
  if (first.was === PLACEHOLDER) {
    assert.equal(first.changed, true);
    assert.equal(after, before.replace(`const VERSION = "${PLACEHOLDER}";`, `const VERSION = "${first.version}";`));
    assert.ok(!after.includes(`"${PLACEHOLDER}"`), "the placeholder is gone");
  }
  assert.equal(after.split("\n").length, before.split("\n").length);
  // Stamping again changes nothing.
  const again = stamp(dir);
  assert.deepEqual([again.version, again.was, again.changed], [first.version, first.version, false]);
  assert.equal(readFileSync(join(dir, "sw.js"), "utf8"), after);
  // The version is the same whatever order SHELL lists the files in.
  const shell = readShell(after);
  assert.equal(shellVersion(dir, [...shell].reverse()), first.version);
});

test("the version changes when a shell file changes, and not when the daily refresh rewrites the board and the feed", (t) => {
  const dir = copyOfSite(t);
  const base = stamp(dir).version;
  const worker = readFileSync(join(dir, "sw.js"), "utf8");
  // The daily refresh.
  writeFileSync(join(dir, "board.json"), JSON.stringify({ ...board, checked: "2027-01-01T06:00:00-08:00" }));
  writeFileSync(join(dir, "calendar.ics"), "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n");
  assert.deepEqual([stamp(dir).version, stamp(dir).changed], [base, false]);
  assert.equal(readFileSync(join(dir, "sw.js"), "utf8"), worker, "the worker file is the same, byte for byte, so her phone fetches nothing again");
  // Any file of the shell: a script, the styles, the page, a font, an icon.
  const seen = new Set([base]);
  for (const path of ["js/app.js", "js/ics.js", "css/desk.css", "index.html", "fonts/newsreader.woff2", "icons/icon-192.png", "manifest.webmanifest"]) {
    writeFileSync(join(dir, path), Buffer.concat([readFileSync(join(dir, path)), Buffer.from("\n")]));
    const next = stamp(dir).version;
    assert.ok(!seen.has(next), `changing ${path} gives a version not seen before`);
    seen.add(next);
  }
  // A file never saved does not count either.
  const last = stamp(dir).version;
  writeFileSync(join(dir, "fonts/LICENSE.txt"), "changed\n");
  assert.equal(stamp(dir).version, last);
});

test("stamping stops, loudly, when the worker's list and the folder disagree", (t) => {
  const dir = copyOfSite(t);
  const worker = readFileSync(join(dir, "sw.js"), "utf8");
  const refused = (pattern) => {
    assert.throws(() => stamp(dir), pattern);
    assert.equal(readFileSync(join(dir, "sw.js"), "utf8").replace(/const VERSION = "[^"]+";/, ""), worker.replace(/const VERSION = "[^"]+";/, ""), "and nothing was written");
  };
  // A file on disk that the worker does not know about.
  writeFileSync(join(dir, "js/extra.js"), "export const extra = 1;\n");
  refused(/js\/extra\.js is in the site folder but not in SHELL/);
  rmSync(join(dir, "js/extra.js"));
  // A dot file is nobody's business.
  writeFileSync(join(dir, ".DS_Store"), "x");
  assert.doesNotThrow(() => stamp(dir, { write: false }));
  // A file the worker lists that is not there.
  rmSync(join(dir, "js/ics.js"));
  refused(/js\/ics\.js is in SHELL but not in the site folder/);
  writeFileSync(join(dir, "js/ics.js"), "export {};\n");
  // The feed, or the worker itself, put in the list.
  writeFileSync(join(dir, "sw.js"), worker.replace('  "board.json",\n];', '  "board.json",\n  "calendar.ics",\n];'));
  assert.throws(() => stamp(dir), /calendar\.ics is in SHELL, and it must never be saved/);
  writeFileSync(join(dir, "sw.js"), worker.replace('  "index.html",\n', ""));
  assert.throws(() => stamp(dir), /index\.html is not in SHELL/);
  writeFileSync(join(dir, "sw.js"), worker.replace('  "js/app.js",\n', '  "js/app.js",\n  "js/app.js",\n'));
  assert.throws(() => stamp(dir), /js\/app\.js is in SHELL twice/);
  // A worker with no version line, or no list, cannot be stamped at all.
  writeFileSync(join(dir, "sw.js"), worker.replace(/const VERSION = "[^"]+";/, 'const VERSION = `desk-${Date.now()}`;'));
  assert.throws(() => stamp(dir), /has no line of the form/);
  writeFileSync(join(dir, "sw.js"), worker.replace("const SHELL = [", "const FILES = ["));
  assert.throws(() => stamp(dir), /no SHELL list/);
});
