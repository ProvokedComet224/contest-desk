// Run with `npm test`. `npm run test:tz` repeats the run with the machine set to
// Tokyo and New York, to prove nothing reads the device's time zone.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { addDays, addMonths, daysBetween, dowOf, pacificInstant, pacificParts, sayTime, splitSpan } from "../site/js/time.js";
import { cashRule, clearDate, eligibility, tierFor, yearTotal } from "../site/js/rules.js";
import { agenda, contestStatus, liveNow, nextUp, sayDays, sayTimes } from "../site/js/windows.js";
import { KEY, acceptGift, createStore, importWins, exportWins, migrate, readGift } from "../site/js/store.js";

const board = JSON.parse(readFileSync(new URL("../site/board.json", import.meta.url), "utf8"));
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

test("clear date is the win date plus 30 days, 90 days, 6 months or 12 months", () => {
  const today = "2026-12-24";
  assert.equal(clearDate(win("2026-12-18", 80), today), "2027-01-17");
  assert.equal(clearDate(win("2026-12-18", 250), today), "2027-03-18");
  assert.equal(clearDate(win("2026-12-18", 600), today), "2027-06-18");
  assert.equal(clearDate(win("2026-12-18", 1000), today), "2027-12-18");
  assert.equal(clearDate(win("2026-08-31", 750), today), "2027-02-28");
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

// ---- the seed board --------------------------------------------------------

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

test("the seed board on Christmas Eve: nothing live, the cash contest is next, and the week is honest", () => {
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

// ---- storage ---------------------------------------------------------------

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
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

test("unreadable stored data is never overwritten", () => {
  const storage = fakeStorage({ [KEY]: "{not json" });
  const store = createStore(storage);
  assert.equal(store.persistent, false);
  assert.equal(storage.data[KEY], "{not json");
});

test("export then import brings the list back, without doubling it", () => {
  const store = createStore(fakeStorage());
  store.state.wins.push(win("2026-05-02", 150), win("2026-07-04", null));
  const file = exportWins(store.state, "2026-12-24");
  const fresh = createStore(fakeStorage());
  assert.deepEqual(importWins(fresh.state, file), { added: 2, skipped: 0 });
  assert.deepEqual(importWins(fresh.state, file), { added: 0, skipped: 2 });
  assert.equal(fresh.state.wins.length, 2);
  assert.throws(() => importWins(fresh.state, "not a backup"));
});

test("a gift link adds its wins once, flagged to confirm, and they stay removed if she removes them", () => {
  const payload = Buffer.from(JSON.stringify({ w: [["Concert tickets at the arena", "now", "2026-12-18"]] })).toString("base64url");
  const gifted = readGift(`#gift=${payload}`);
  assert.equal(gifted.length, 1);
  assert.equal(gifted[0].confirm, true);
  assert.equal(gifted[0].value, null);
  const state = migrate(null);
  assert.equal(acceptGift(state, gifted), 1);
  assert.equal(acceptGift(state, readGift(`#gift=${payload}`)), 0);
  state.wins = [];
  assert.equal(acceptGift(state, readGift(`#gift=${payload}`)), 0);
  assert.deepEqual(readGift("#gift=%%%"), []);
  assert.deepEqual(readGift("#c-cash"), []);
});
