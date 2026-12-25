// The calendar alert feed and the calendar text it is made of.
//
// Run with `npm test`. `npm run test:tz` repeats the run with the machine set to Tokyo and
// New York: the feed must come out the same wherever it is built.
//
// Nothing here is installed. The parser below is written for these tests and is stricter
// than a calendar app: it refuses anything RFC 5545 does not allow in the parts the feed uses.
// Every instant the tests expect is worked out here from the calendar's own rules for
// Pacific time, not with the project's time code.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FEED_FILE, FEED_NAME, HOLD_ALERT, MAX_OCTETS, PACIFIC_VTIMEZONE, PRODID,
  calendarText, escapeText, eventLines, feedAddresses, foldLine, holdCalendar, holdFileName, holdTitle,
  icsDate, icsLocal, icsUtc, safeUrl, toIcs,
} from "../site/js/ics.js";
import {
  DEADLINE_ALERT, FEED_STAMP, HORIZON_DAYS, MAX_RUN_DAYS, WINDOW_ALERT, buildFeed, feedEvents, writeFeed,
} from "../calendar/build.mjs";
import { liveNow, spansOn } from "../site/js/windows.js";
import { pacificParts } from "../site/js/time.js";

const BOARD_URL = new URL("../site/board.json", import.meta.url);
const FEED_URL = new URL("../site/calendar.ics", import.meta.url);
const readBoard = () => JSON.parse(readFileSync(BOARD_URL, "utf8"));

// The board these tests reason about: the cash contest as the station announced it, and one
// unconfirmed weeknight text window. Frozen here so the tests mean the same thing after the
// daily refresh rewrites site/board.json.
const seed = () => ({
  version: 1,
  checked: "2026-12-24T22:05:00-08:00",
  stale: [],
  phones: {
    now: { name: "Now 100.5", tel: "+19168661005", show: "(916) 866-1005", use: "Call and text line", text: true },
    knci: { name: "New Country 105.1", tel: "+18008501051", show: "1-800-850-1051", use: "Cash contest callback line", text: false },
    mix: { name: "Mix 96", tel: "+19169999696", show: "(916) 999-9696", use: "Cash contest callback line", text: false },
  },
  contests: [
    {
      id: "cash", group: "main", station: "Now 100.5, New Country 105.1 and Mix 96", title: "$50,000 cash contest",
      link: "https://now100fm.com/contest/nows-your-chance-at-grand-in-your-hand/",
      rules: "https://now100fm.com/wp-content/uploads/sites/5/2026/12/GROUP-CONTESTING-MONEY-JANUARY-2027-RC-Edits-004-1.pdf",
      todo: "Register for the cash contest", opens: "2026-12-22", closes: "2027-03-12", confirmed: true, confidence: "verified",
    },
    { id: "hb5", group: "main", station: "Now 100.5", title: "Hella Big 5", link: "https://now100fm.com/contests/", rules: null, opens: null, closes: null, confirmed: false, confidence: "unconfirmed" },
    { id: "imax-now", group: "main", station: "Now 100.5", title: "NOW IMAX Squad", link: "https://now100fm.com/contest/now-imax-squad/", rules: null, opens: null, closes: null, confirmed: true, confidence: "verified" },
  ],
  windows: [
    {
      id: "cash-calls", contestId: "cash", label: "Cash contest name call", days: [2, 4], times: [480, 600, 720, 840, 960], early: 5, late: 15,
      from: "2027-01-12", to: "2027-03-30", action: "call", phones: ["now", "knci", "mix"], confirmed: true,
      live: "Names are being read about now. If you hear yours, call the station that read it within 10 minutes.",
      how: "Listen for your name. If you hear it, call that station within 10 minutes.",
      tip: "Be listening 5 minutes early.",
    },
    {
      id: "hb5", contestId: "hb5", label: "Hella Big 5 text window", days: [1, 2, 3, 4, 5], start: 1225, end: 1295, from: null, to: null,
      action: "text", phones: ["now"], confirmed: false,
      live: "The cue to text can air any minute. Text the keyword yourself when you hear it.",
      how: "Listen for the cue, then text that night's keyword.",
      tip: "Only when a Hella Big 5 is running that week.",
    },
  ],
});

// ---- a small strict parser ---------------------------------------------------

const octetsOf = (text) => Buffer.byteLength(text, "utf8");

/** Physical lines to content lines, checking everything about the raw text on the way. */
function contentLines(text) {
  assert.equal(typeof text, "string");
  assert.ok(text.length > 0, "the file is not empty");
  assert.ok(text.endsWith("\r\n"), "the file ends with CRLF");
  assert.ok(!text.startsWith("\uFEFF"), "no byte order mark");
  const physical = text.slice(0, -2).split("\r\n");
  const out = [];
  for (const [index, line] of physical.entries()) {
    const where = `line ${index + 1}`;
    assert.ok(!/[\r\n]/.test(line), `${where}: a bare CR or LF`);
    assert.notEqual(line, "", `${where}: blank line`);
    assert.ok(octetsOf(line) <= 75, `${where}: ${octetsOf(line)} octets, more than 75`);
    assert.ok(!/[\u0000-\u0008\u000a-\u001f\u007f]/.test(line), `${where}: a control character`);
    assert.ok(!line.includes("\uFFFD"), `${where}: a character was cut in half`);
    if (line.startsWith(" ") || line.startsWith("\t")) {
      assert.ok(out.length > 0, `${where}: a continuation with nothing before it`);
      assert.ok(line.length > 1, `${where}: a continuation that holds nothing`);
      out[out.length - 1] += line.slice(1);
    } else {
      out.push(line);
    }
  }
  return out;
}

/** "NAME;PARAM=value:value" to its parts. Parameter values may be quoted. */
function parseLine(line) {
  const match = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):(.*)$/s.exec(line);
  assert.ok(match, `not a content line: ${JSON.stringify(line.slice(0, 80))}`);
  const params = {};
  for (const part of match[2].split(";").filter(Boolean)) {
    const at = part.indexOf("=");
    const name = part.slice(0, at).toUpperCase();
    assert.ok(!(name in params), `parameter ${name} given twice in ${line.slice(0, 60)}`);
    params[name] = part.slice(at + 1).replace(/^"|"$/g, "");
  }
  return { name: match[1].toUpperCase(), params, value: match[3] };
}

/** A TEXT value back to the words it carries. Refuses an escape the standard does not define. */
function unescapeText(value) {
  assert.ok(!/(^|[^\\])(\\\\)*[;,]/.test(value), `an unescaped comma or semicolon in ${JSON.stringify(value.slice(0, 60))}`);
  return value.replace(/\\(.?)/g, (all, char) => {
    assert.ok(["\\", ";", ",", "n", "N"].includes(char), `unknown escape ${JSON.stringify(all)}`);
    return char === "n" || char === "N" ? "\n" : char;
  });
}

const TEXT_PROPS = new Set(["SUMMARY", "DESCRIPTION", "X-WR-CALNAME", "X-WR-CALDESC", "TZNAME"]);
const ONCE = {
  VCALENDAR: ["VERSION", "PRODID", "CALSCALE", "METHOD", "X-WR-CALNAME", "X-WR-CALDESC", "X-WR-TIMEZONE", "REFRESH-INTERVAL", "X-PUBLISHED-TTL"],
  VEVENT: ["UID", "DTSTAMP", "DTSTART", "DTEND", "SUMMARY", "DESCRIPTION", "URL", "TRANSP"],
  VALARM: ["ACTION", "TRIGGER", "DESCRIPTION"],
  VTIMEZONE: ["TZID"],
  STANDARD: ["DTSTART", "TZOFFSETFROM", "TZOFFSETTO", "TZNAME", "RRULE"],
  DAYLIGHT: ["DTSTART", "TZOFFSETFROM", "TZOFFSETTO", "TZNAME", "RRULE"],
};
const REQUIRED = {
  VCALENDAR: ["VERSION", "PRODID"],
  VEVENT: ["UID", "DTSTAMP", "DTSTART", "SUMMARY"],
  VALARM: ["ACTION", "TRIGGER", "DESCRIPTION"],
  VTIMEZONE: ["TZID"],
  STANDARD: ["DTSTART", "TZOFFSETFROM", "TZOFFSETTO"],
  DAYLIGHT: ["DTSTART", "TZOFFSETFROM", "TZOFFSETTO"],
};
const NESTS = { VCALENDAR: ["VEVENT", "VTIMEZONE"], VEVENT: ["VALARM"], VTIMEZONE: ["STANDARD", "DAYLIGHT"], VALARM: [], STANDARD: [], DAYLIGHT: [] };

/** The whole file as a tree of components, or an assertion failure saying what is wrong with it. */
function parseCalendar(text) {
  const lines = contentLines(text).map(parseLine);
  const root = { name: "ROOT", props: [], children: [] };
  const stack = [root];
  for (const line of lines) {
    const top = stack[stack.length - 1];
    if (line.name === "BEGIN") {
      const name = line.value.toUpperCase();
      assert.ok(name in NESTS, `unknown component ${name}`);
      if (top === root) assert.equal(name, "VCALENDAR", "the file is one VCALENDAR");
      else assert.ok(NESTS[top.name].includes(name), `${name} may not sit inside ${top.name}`);
      const component = { name, props: [], children: [] };
      top.children.push(component);
      stack.push(component);
    } else if (line.name === "END") {
      assert.equal(line.value.toUpperCase(), top.name, `END:${line.value} closes ${top.name}`);
      stack.pop();
    } else {
      assert.notEqual(top, root, `${line.name} is outside the calendar`);
      top.props.push(line);
    }
  }
  assert.equal(stack.length, 1, "every BEGIN has its END");
  assert.equal(root.children.length, 1, "exactly one VCALENDAR");

  const check = (component) => {
    const names = component.props.map((p) => p.name);
    for (const name of REQUIRED[component.name]) assert.ok(names.includes(name), `${component.name} is missing ${name}`);
    for (const name of ONCE[component.name]) assert.ok(names.filter((n) => n === name).length <= 1, `${component.name} has ${name} more than once`);
    for (const prop of component.props) {
      assert.ok(ONCE[component.name].includes(prop.name), `${component.name} carries a property these tests do not know: ${prop.name}`);
      if (TEXT_PROPS.has(prop.name)) unescapeText(prop.value);
    }
    component.children.forEach(check);
  };
  const calendar = root.children[0];
  check(calendar);

  assert.equal(one(calendar, "VERSION"), "2.0");
  // Properties come before components, and the time zone before the events that use it.
  const order = contentLines(text).map((line) => line.split(/[;:]/)[0]);
  const firstBegin = order.indexOf("BEGIN", 1);
  for (const name of ONCE.VCALENDAR) assert.ok(order.indexOf(name) < firstBegin, `${name} comes before the first component`);

  const zones = calendar.children.filter((c) => c.name === "VTIMEZONE").map((zone) => one(zone, "TZID"));
  const seen = new Set();
  for (const event of calendar.children.filter((c) => c.name === "VEVENT")) {
    const uid = one(event, "UID");
    assert.ok(!seen.has(uid), `two events share the id ${uid}`);
    seen.add(uid);
    assert.match(one(event, "DTSTAMP"), /^\d{8}T\d{6}Z$/, "DTSTAMP is a UTC date-time");
    const start = prop(event, "DTSTART");
    const end = prop(event, "DTEND");
    assert.ok(end, `${uid} has an end`);
    if (start.params.VALUE === "DATE") {
      assert.match(start.value, /^\d{8}$/);
      assert.equal(end.params.VALUE, "DATE");
      assert.match(end.value, /^\d{8}$/);
      assert.ok(!start.params.TZID, "an all-day event has no time zone");
    } else {
      assert.match(start.value, /^\d{8}T\d{6}$/, `${uid} starts at a local time`);
      assert.match(end.value, /^\d{8}T\d{6}$/);
      assert.ok(zones.includes(start.params.TZID), `${uid} uses time zone ${start.params.TZID}, which the file defines`);
      assert.equal(end.params.TZID, start.params.TZID);
    }
    assert.ok(end.value > start.value, `${uid} ends after it starts`);
    assert.ok(realDate(start.value.slice(0, 8)) && realDate(end.value.slice(0, 8)), `${uid} is on a real date`);
    const alarms = event.children.filter((c) => c.name === "VALARM");
    for (const alarm of alarms) {
      assert.equal(one(alarm, "ACTION"), "DISPLAY", "an alert only shows words");
      assert.match(one(alarm, "TRIGGER"), /^-?PT\d+[HM]$/);
    }
  }
  return calendar;
}

const prop = (component, name) => component.props.find((p) => p.name === name);
const one = (component, name) => prop(component, name)?.value;
const words = (component, name) => unescapeText(one(component, name) ?? "");
const eventsOf = (calendar) => calendar.children.filter((c) => c.name === "VEVENT");
const alarmOf = (event) => event.children.find((c) => c.name === "VALARM");

function realDate(compact) {
  const y = Number(compact.slice(0, 4));
  const m = Number(compact.slice(4, 6));
  const d = Number(compact.slice(6, 8));
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// ---- Pacific time, worked out from the calendar's own rule, not the project's code ----

/** The day of the month of the nth Sunday of a month. */
function nthSunday(year, month, n) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + (n - 1) * 7;
}

/**
 * "20270316T075500" in Pacific time to an ISO instant, by the United States rule: daylight
 * time from 2 AM on the second Sunday of March to 2 AM on the first Sunday of November.
 */
function pacificToUtc(local) {
  const [, y, mo, d, h, mi, s] = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/.exec(local).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const dstStart = Date.UTC(y, 2, nthSunday(y, 3, 2), 2);
  const dstEnd = Date.UTC(y, 10, nthSunday(y, 11, 1), 2);
  const offsetHours = wall >= dstStart && wall < dstEnd ? 7 : 8;
  return new Date(wall + offsetHours * 3600000).toISOString();
}

const startUtc = (event) => pacificToUtc(one(event, "DTSTART"));

/** What the desk itself calls live for a window on a day, in the shape the feed uses. */
function spanOf(win, ymd) {
  const [span] = spansOn(win, ymd);
  return { start: { ymd, minutes: span.start }, end: { ymd, minutes: span.end } };
}

// ---- the parser itself ---------------------------------------------------------

test("the parser in this file is strict: it refuses each kind of broken calendar", () => {
  const good = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//x//y//EN",
    "BEGIN:VEVENT", "UID:a@x", "DTSTAMP:20261225T000000Z", "DTSTART;VALUE=DATE:20270312", "DTEND;VALUE=DATE:20270313", "SUMMARY:A day",
    "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:A day", "TRIGGER:-PT15H", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR",
  ];
  const file = (lines) => lines.join("\r\n") + "\r\n";
  const swap = (from, to) => file(good.map((line) => (line === from ? to : line)).flat());
  const without = (line) => file(good.filter((l) => l !== line));
  parseCalendar(file(good));
  const broken = {
    "LF line ends": good.join("\n") + "\n",
    "no final line end": good.join("\r\n"),
    "a blank line": swap("SUMMARY:A day", ["SUMMARY:A day", ""]),
    "a line over 75 octets": swap("SUMMARY:A day", `SUMMARY:${"x".repeat(80)}`),
    "a line over 75 octets that is under 75 characters": swap("SUMMARY:A day", `SUMMARY:${"—".repeat(30)}`),
    "a continuation with nothing before it": file([" orphan", ...good]),
    "no VERSION": without("VERSION:2.0"),
    "no PRODID": without("PRODID:-//x//y//EN"),
    "no UID": without("UID:a@x"),
    "no DTSTAMP": without("DTSTAMP:20261225T000000Z"),
    "no DTSTART": without("DTSTART;VALUE=DATE:20270312"),
    "no SUMMARY": without("SUMMARY:A day"),
    "an alarm with no trigger": without("TRIGGER:-PT15H"),
    "an alarm with no description": without("DESCRIPTION:A day"),
    "an alarm that is not a display alert": swap("ACTION:DISPLAY", "ACTION:EMAIL"),
    "a missing END": without("END:VEVENT"),
    "an END that closes the wrong thing": swap("END:VALARM", "END:VEVENT"),
    "text after the calendar": file([...good, "SUMMARY:stray"]),
    "two calendars": file([...good, ...good]),
    "an unescaped comma": swap("SUMMARY:A day", "SUMMARY:A day, and more"),
    "an unknown escape": swap("SUMMARY:A day", "SUMMARY:A \\day"),
    "a property given twice": swap("SUMMARY:A day", ["SUMMARY:A day", "SUMMARY:Another"]),
    "a property the feed should never carry": swap("SUMMARY:A day", ["SUMMARY:A day", "ATTENDEE:mailto:a@example.com"]),
    "an event that ends before it starts": swap("DTEND;VALUE=DATE:20270313", "DTEND;VALUE=DATE:20270312"),
    "a date that does not exist": swap("DTSTART;VALUE=DATE:20270312", "DTSTART;VALUE=DATE:20270230"),
    "a time with no zone": swap("DTSTART;VALUE=DATE:20270312", "DTSTART:20270312T080000"),
    "a zone the file does not define": file(good.map((line) => (line.startsWith("DTSTART") ? "DTSTART;TZID=America/Los_Angeles:20270312T080000" : line.startsWith("DTEND") ? "DTEND;TZID=America/Los_Angeles:20270312T082000" : line))),
    "a stamp that is not UTC": swap("DTSTAMP:20261225T000000Z", "DTSTAMP:20261225T000000"),
    "two events with one id": file([...good.slice(0, 15), ...good.slice(3, 15), "END:VCALENDAR"]),
    "not a content line": swap("SUMMARY:A day", "SUMMARY A day"),
  };
  for (const [what, text] of Object.entries(broken)) {
    assert.throws(() => parseCalendar(text), { name: "AssertionError" }, `the parser should refuse ${what}`);
  }
});

// ---- ics.js: text ------------------------------------------------------------

test("text is escaped the way RFC 5545 asks: backslash, semicolon, comma, line breaks", () => {
  assert.equal(escapeText("plain words"), "plain words");
  assert.equal(escapeText("a,b;c"), "a\\,b\\;c");
  assert.equal(escapeText("back\\slash"), "back\\\\slash");
  assert.equal(escapeText("one\ntwo\r\nthree\rfour"), "one\\ntwo\\nthree\\nfour");
  // The backslash is escaped first, so an escape is never escaped twice.
  assert.equal(escapeText("\\n"), "\\\\n");
  assert.equal(escapeText("\\,"), "\\\\\\,");
  // A colon and a quote need nothing in a TEXT value.
  assert.equal(escapeText('8:25 PM "tonight"'), '8:25 PM "tonight"');
  // Control characters are dropped; a tab is allowed.
  assert.equal(escapeText("a\u0000b\u0007c\u001fd\u007fe"), "abcde");
  assert.equal(escapeText("a\tb"), "a\tb");
  assert.equal(escapeText(null), "");
  assert.equal(escapeText(undefined), "");
  assert.equal(escapeText(1000), "1000");
  // Letters outside ASCII pass through untouched.
  assert.equal(escapeText("café — chef’s table"), "café — chef’s table");
  // And the parser's unescape is its exact inverse.
  for (const sample of ["a,b;c", "back\\slash", "one\ntwo", "\\n is not a line break", "x\\;y", "$1,000; today\\"]) {
    assert.equal(unescapeText(escapeText(sample)), sample);
  }
});

test("a short line is left alone, and a line of exactly 75 octets is not folded", () => {
  assert.equal(foldLine("SUMMARY:short"), "SUMMARY:short");
  const exact = "X".repeat(75);
  assert.equal(foldLine(exact), exact);
  assert.equal(foldLine(""), "");
  assert.equal(MAX_OCTETS, 75);
});

test("a long line folds at 75 octets, and continuation lines start with one space", () => {
  const line = "DESCRIPTION:" + "abcdefghij".repeat(30);
  const folded = foldLine(line);
  const parts = folded.split("\r\n");
  assert.equal(parts.length, 5);
  assert.equal(octetsOf(parts[0]), 75, "the first line is filled");
  for (const part of parts.slice(1, -1)) assert.equal(octetsOf(part), 75, "so is each full continuation line, its space included");
  for (const part of parts.slice(1)) assert.ok(part.startsWith(" ") && !part.startsWith("  "), "one space, no more");
  assert.equal(parts[0] + parts.slice(1).map((p) => p.slice(1)).join(""), line, "unfolding gives the line back");
  // 76 octets is one over: the last character moves to a second line.
  assert.equal(foldLine("X".repeat(76)), `${"X".repeat(75)}\r\n X`);
});

test("folding counts octets, not characters, and never cuts a character in half", () => {
  const samples = [
    "SUMMARY:" + "é".repeat(100), // 2 octets each
    "SUMMARY:" + "—".repeat(100), // 3 octets each
    "SUMMARY:" + "🌙".repeat(60), // 4 octets each, two UTF-16 units
    "SUMMARY:" + "a🌙é—".repeat(40),
    "X".repeat(74) + "é" + "tail", // the 2-octet character would straddle octets 75 and 76
    "X".repeat(73) + "—" + "tail",
    "X".repeat(72) + "🌙" + "tail",
    "X".repeat(71) + "🌙" + "tail", // this one just fits
  ];
  for (const line of samples) {
    const folded = foldLine(line);
    const parts = folded.split("\r\n");
    for (const part of parts) {
      assert.ok(octetsOf(part) <= 75, `${octetsOf(part)} octets in ${JSON.stringify(part.slice(0, 20))}`);
      // A line that ends inside a character would not survive a round trip through UTF-8.
      assert.equal(Buffer.from(part, "utf8").toString("utf8"), part);
      assert.ok(!/[\uD800-\uDBFF]$/.test(part), "a line never ends on half of a surrogate pair");
      assert.ok(!/^ ?[\uDC00-\uDFFF]/.test(part), "and never starts on the other half");
    }
    assert.equal(parts[0] + parts.slice(1).map((p) => p.slice(1)).join(""), line, "unfolding gives the line back");
    assert.ok(parts.length > 1, "the sample is long enough to fold");
  }
  assert.equal(foldLine("X".repeat(71) + "🌙"), "X".repeat(71) + "🌙", "71 + 4 octets is exactly 75");
  assert.equal(foldLine("X".repeat(72) + "🌙"), `${"X".repeat(72)}\r\n 🌙`);
});

test("a finished file uses CRLF, ends with CRLF, has no blank lines, and refuses a raw line break", () => {
  const text = toIcs(["BEGIN:VCALENDAR", "", "VERSION:2.0", "END:VCALENDAR"]);
  assert.equal(text, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n");
  assert.throws(() => toIcs(["SUMMARY:one\ntwo"]), /line break/);
  assert.throws(() => toIcs(["SUMMARY:one\rtwo"]), /line break/);
});

test("only an https address with nothing odd in it is written as a link", () => {
  assert.equal(safeUrl("https://now100fm.com/contest/x/?a=1,2;b#c"), "https://now100fm.com/contest/x/?a=1,2;b#c");
  for (const bad of ["http://now100fm.com/", "javascript:alert(1)", "https://a b.com/", "https://a.com/\r\nX:1", "https://a.com/\\n", 'https://a.com/"', "", null, undefined, 5, "tel:+19168661005"]) {
    assert.equal(safeUrl(bad), null, JSON.stringify(bad));
  }
});

// ---- ics.js: dates -----------------------------------------------------------

test("dates and times are written in the calendar's forms", () => {
  assert.equal(icsDate("2027-03-12"), "20270312");
  assert.throws(() => icsDate("2027-02-30"), /Not a calendar date/);
  assert.throws(() => icsDate("20270312"), /Not a calendar date/);
  assert.throws(() => icsDate(null), /Not a calendar date/);

  assert.equal(icsLocal("2027-01-12", 480), "20270112T080000");
  assert.equal(icsLocal("2027-01-12", 0), "20270112T000000");
  assert.equal(icsLocal("2027-01-12", 1439), "20270112T235900");
  assert.equal(icsLocal("2027-01-12", 1225), "20270112T202500");
  // Past either end of the day, it rolls into the day beside it, across months and years.
  assert.equal(icsLocal("2027-01-12", 1440), "20270113T000000");
  assert.equal(icsLocal("2026-12-31", 1445), "20270101T000500");
  assert.equal(icsLocal("2027-01-01", -5), "20261231T235500");
  assert.equal(icsLocal("2027-03-01", -1), "20270228T235900");
  assert.equal(icsLocal("2028-03-01", -1), "20280229T235900"); // leap year
  // A wall-clock time is written as it stands, even on the day the clocks change.
  assert.equal(icsLocal("2027-03-14", 8 * 60), "20270314T080000");
  assert.throws(() => icsLocal("2027-01-12", 7.5), /Not a time of day/);
  assert.throws(() => icsLocal("2027-01-12", NaN), /Not a time of day/);
  assert.throws(() => icsLocal("2027-01-12", "480"), /Not a time of day/);
  assert.throws(() => icsLocal("2027-13-12", 480), /Not a calendar date/);

  assert.equal(icsUtc(new Date("2026-12-25T06:05:09Z")), "20261225T060509Z");
  assert.equal(icsUtc(new Date("2026-12-24T22:05:00-08:00")), "20261225T060500Z");
  assert.equal(icsUtc(new Date("2027-01-01T00:00:00.999Z")), "20270101T000000Z");
  assert.throws(() => icsUtc(new Date(NaN)), /Not a valid moment/);
  assert.throws(() => icsUtc("2026-12-25"), /Not a valid moment/);
});

test("the time zone block states the United States rule, and that rule matches the real clock changes", () => {
  const text = toIcs(["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:${PRODID}`, ...PACIFIC_VTIMEZONE, "END:VCALENDAR"]);
  const zone = parseCalendar(text).children[0];
  assert.equal(one(zone, "TZID"), "America/Los_Angeles");
  const daylight = zone.children.find((c) => c.name === "DAYLIGHT");
  const standard = zone.children.find((c) => c.name === "STANDARD");
  assert.deepEqual([one(daylight, "TZOFFSETFROM"), one(daylight, "TZOFFSETTO"), one(daylight, "RRULE"), one(daylight, "DTSTART")], ["-0800", "-0700", "FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "20070311T020000"]);
  assert.deepEqual([one(standard, "TZOFFSETFROM"), one(standard, "TZOFFSETTO"), one(standard, "RRULE"), one(standard, "DTSTART")], ["-0700", "-0800", "FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "20071104T020000"]);
  // The two start dates are themselves the second Sunday of March and the first of November, 2007.
  assert.equal(nthSunday(2007, 3, 2), 11);
  assert.equal(nthSunday(2007, 11, 1), 4);
  // And the rule agrees with this machine's own time zone tables, year by year.
  const offsetAt = (iso) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
    return (Date.UTC(parts.year, parts.month - 1, parts.day, Number(parts.hour) % 24, parts.minute) - Date.parse(iso)) / 3600000;
  };
  const two = (n) => String(n).padStart(2, "0");
  for (let year = 2026; year <= 2032; year += 1) {
    const march = two(nthSunday(year, 3, 2));
    const november = two(nthSunday(year, 11, 1));
    assert.equal(offsetAt(`${year}-03-${march}T09:59:00Z`), -8, `${year}: 1:59 AM on the second Sunday of March is still standard time`);
    assert.equal(offsetAt(`${year}-03-${march}T10:00:00Z`), -7, `${year}: a minute later it is daylight time`);
    assert.equal(offsetAt(`${year}-11-${november}T08:59:00Z`), -7, `${year}: 1:59 AM on the first Sunday of November is still daylight time`);
    assert.equal(offsetAt(`${year}-11-${november}T09:00:00Z`), -8, `${year}: a minute later it is standard time`);
  }
  assert.equal(nthSunday(2027, 3, 2), 14, "daylight saving starts Sunday, March 14, 2027");
  // The helper these tests use to turn Pacific wall time into an instant.
  assert.equal(pacificToUtc("20270112T080000"), "2027-01-12T16:00:00.000Z");
  assert.equal(pacificToUtc("20270314T015900"), "2027-03-14T09:59:00.000Z");
  assert.equal(pacificToUtc("20270314T030000"), "2027-03-14T10:00:00.000Z");
  assert.equal(pacificToUtc("20270316T080000"), "2027-03-16T15:00:00.000Z");
});

// ---- ics.js: events and calendars ----------------------------------------------

const timed = (extra = {}) => ({
  uid: "x-1@contest-desk", stamp: new Date("2026-12-25T00:00:00Z"), summary: "A window", description: "What to do",
  start: { ymd: "2027-01-12", minutes: 475 }, end: { ymd: "2027-01-12", minutes: 495 }, alert: "-PT5M", ...extra,
});

test("an event carries what the standard requires, and one display alert", () => {
  const lines = eventLines(timed({ url: "https://now100fm.com/contests/" }));
  assert.deepEqual(lines, [
    "BEGIN:VEVENT",
    "UID:x-1@contest-desk",
    "DTSTAMP:20261225T000000Z",
    "DTSTART;TZID=America/Los_Angeles:20270112T075500",
    "DTEND;TZID=America/Los_Angeles:20270112T081500",
    "SUMMARY:A window",
    "DESCRIPTION:What to do",
    "URL:https://now100fm.com/contests/",
    "TRANSP:TRANSPARENT",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:A window",
    "TRIGGER:-PT5M",
    "END:VALARM",
    "END:VEVENT",
  ]);
  const allDay = eventLines({ uid: "d@contest-desk", stamp: new Date("2026-12-25T00:00:00Z"), summary: "Last day", allDay: "2027-02-28", alert: "-PT15H" });
  assert.ok(allDay.includes("DTSTART;VALUE=DATE:20270228"));
  assert.ok(allDay.includes("DTEND;VALUE=DATE:20270301"), "an all-day event ends on the day after, which is not part of it");
  assert.ok(!allDay.some((line) => line.startsWith("DESCRIPTION:") && line !== "DESCRIPTION:Last day"), "no description line is written when there is none");
  assert.ok(!allDay.some((line) => line.startsWith("URL:")));
});

test("an event that would make a broken file is refused", () => {
  assert.throws(() => eventLines(timed({ uid: "" })), /usable event id/);
  assert.throws(() => eventLines(timed({ uid: "has space@x" })), /usable event id/);
  assert.throws(() => eventLines(timed({ uid: "semi;colon" })), /usable event id/);
  assert.throws(() => eventLines(timed({ uid: "new\nline" })), /usable event id/);
  assert.throws(() => eventLines(timed({ uid: 7 })), /usable event id/);
  assert.throws(() => eventLines(timed({ summary: "" })), /no title/);
  assert.throws(() => eventLines(timed({ alert: undefined })), /alert/);
  assert.throws(() => eventLines(timed({ alert: "5 minutes" })), /alert/);
  assert.throws(() => eventLines(timed({ alert: "-PT5M\r\nATTACH:x" })), /alert/);
  assert.throws(() => eventLines(timed({ end: { ymd: "2027-01-12", minutes: 475 } })), /ends before it starts/);
  assert.throws(() => eventLines(timed({ stamp: "2026-12-25" })), /valid moment/);
  // A link that is not plain https is left out, not written.
  assert.ok(!eventLines(timed({ url: "http://example.com/" })).some((line) => line.startsWith("URL:")));
  assert.ok(!eventLines(timed({ url: "https://a.com/\r\nATTACH:x" })).some((line) => line.startsWith("URL:") || line.startsWith("ATTACH")));
});

test("words that could break a line are escaped inside an event, and survive the round trip", () => {
  const summary = "Win $1,000; call now\nor \\ never — “café” 🌙";
  const description = "Line one, with a comma; and a semicolon.\nLine two: 100% — é 🌙 " + "long ".repeat(40);
  const text = calendarText({ events: [timed({ summary, description })] });
  const calendar = parseCalendar(text);
  const [event] = eventsOf(calendar);
  assert.equal(words(event, "SUMMARY"), summary);
  assert.equal(words(event, "DESCRIPTION"), description);
  assert.equal(words(alarmOf(event), "DESCRIPTION"), summary);
});

test("a calendar file refuses two events with one id, and writes the time zone only when a time needs it", () => {
  assert.throws(() => calendarText({ events: [timed(), timed()] }), /share the id/);
  const withTime = parseCalendar(calendarText({ events: [timed()] }));
  assert.equal(withTime.children.filter((c) => c.name === "VTIMEZONE").length, 1);
  const allDayOnly = parseCalendar(calendarText({ events: [{ uid: "d@contest-desk", stamp: new Date(0), summary: "A day", allDay: "2027-03-12", alert: "PT9H" }] }));
  assert.equal(allDayOnly.children.filter((c) => c.name === "VTIMEZONE").length, 0);
  assert.equal(one(allDayOnly, "X-WR-CALNAME"), undefined, "a one-off file has no feed name");
  const feed = parseCalendar(calendarText({ events: [], name: "A, B", description: "One; two", refresh: "PT12H" }));
  assert.equal(words(feed, "X-WR-CALNAME"), "A, B");
  assert.equal(words(feed, "X-WR-CALDESC"), "One; two");
  assert.equal(prop(feed, "REFRESH-INTERVAL").params.VALUE, "DURATION");
  assert.equal(one(feed, "REFRESH-INTERVAL"), "PT12H");
  assert.equal(one(feed, "X-PUBLISHED-TTL"), "PT12H");
  assert.equal(feed.children.filter((c) => c.name === "VTIMEZONE").length, 1, "a feed with no events is still a valid calendar");
  assert.throws(() => calendarText({ events: [], name: "x", refresh: "often" }), /refresh/);
});

// ---- ics.js: her own date ------------------------------------------------------

test("her clear-to-win day is one all-day event with an alert at 9 that morning", () => {
  const text = holdCalendar({ until: "2027-03-10", kind: "prizes", now: new Date("2026-12-24T20:00:00Z") });
  const calendar = parseCalendar(text);
  const events = eventsOf(calendar);
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(one(event, "UID"), "clear-20270310@contest-desk");
  assert.equal(one(event, "DTSTAMP"), "20261224T200000Z");
  assert.deepEqual([prop(event, "DTSTART").params.VALUE, one(event, "DTSTART")], ["DATE", "20270310"]);
  assert.deepEqual([prop(event, "DTEND").params.VALUE, one(event, "DTEND")], ["DATE", "20270311"]);
  assert.equal(words(event, "SUMMARY"), "Clear to win again");
  assert.equal(words(event, "SUMMARY"), holdTitle("prizes"));
  assert.equal(one(event, "TRANSP"), "TRANSPARENT");
  assert.equal(one(alarmOf(event), "ACTION"), "DISPLAY");
  assert.equal(one(alarmOf(event), "TRIGGER"), "PT9H");
  assert.equal(HOLD_ALERT, "PT9H");
  assert.equal(calendar.children.filter((c) => c.name === "VTIMEZONE").length, 0, "an all-day event needs no time zone");
  assert.equal(one(calendar, "X-WR-CALNAME"), undefined, "it is a single event, not a calendar to subscribe to");
  assert.equal(holdFileName("2027-03-10", "prizes"), "contest-desk-clear-2027-03-10.ics");

  const cash = parseCalendar(holdCalendar({ until: "2027-01-20", kind: "cash", now: new Date("2026-12-24T20:00:00Z") }));
  assert.equal(one(eventsOf(cash)[0], "UID"), "cash-clear-20270120@contest-desk");
  assert.equal(words(eventsOf(cash)[0], "SUMMARY"), "Cash contest: clear again");
  assert.equal(holdFileName("2027-01-20", "cash"), "contest-desk-cash-clear-2027-01-20.ics");
  // The end of a month and of a year roll over properly.
  assert.equal(one(eventsOf(parseCalendar(holdCalendar({ until: "2027-12-31", now: new Date(0) })))[0], "DTEND"), "20280101");
  assert.equal(one(eventsOf(parseCalendar(holdCalendar({ until: "2028-02-29", now: new Date(0) })))[0], "DTEND"), "20280301");
});

test("her clear-to-win file holds a date and plain words: no prize, no amount, no station, no link", () => {
  for (const kind of ["prizes", "cash"]) {
    const text = holdCalendar({ until: "2027-03-10", kind, now: new Date("2026-12-24T20:00:00Z") });
    const unfolded = contentLines(text).join("\n");
    assert.doesNotMatch(unfolded, /\$|dollar/i, "no amount of money");
    assert.doesNotMatch(unfolded, /Now 100|New Country|Mix 96|KZZO|KNCI|KYMX|105\.1|100\.5/i, "no station");
    assert.doesNotMatch(unfolded, /https?:|www\.|URL:|ATTACH|ORGANIZER|ATTENDEE|LOCATION|GEO|CONTACT|mailto:/i, "no link, place or person");
    assert.doesNotMatch(unfolded, /ticket|concert|Disney/i, "no prize");
    // Every digit in the file is the date, the stamp, the format's own numbers or the rule's name.
    const digits = unfolded
      .replace(/^(DTSTAMP|DTSTART;VALUE=DATE|DTEND;VALUE=DATE|VERSION|PRODID|TRIGGER|UID):.*$/gm, "")
      .replace(/60-day rule/g, "");
    assert.doesNotMatch(digits, /\d/, `an unexplained number in:\n${digits}`);
    // The whole file is small and has exactly these properties.
    const calendar = parseCalendar(text);
    assert.deepEqual(calendar.props.map((p) => p.name), ["VERSION", "PRODID", "CALSCALE", "METHOD"]);
    assert.deepEqual(eventsOf(calendar)[0].props.map((p) => p.name), ["UID", "DTSTAMP", "DTSTART", "DTEND", "SUMMARY", "DESCRIPTION", "TRANSP"]);
  }
  // The same day gives the same event id, so adding the file twice does not make two events.
  const a = holdCalendar({ until: "2027-03-10", now: new Date("2026-12-24T20:00:00Z") });
  const b = holdCalendar({ until: "2027-03-10", now: new Date("2026-12-30T09:00:00Z") });
  assert.equal(one(eventsOf(parseCalendar(a))[0], "UID"), one(eventsOf(parseCalendar(b))[0], "UID"));
  // Nothing she did not ask for can be slipped in through the arguments.
  assert.throws(() => holdCalendar({ until: "2027-03-10\r\nATTACH:x", now: new Date(0) }), /Not a calendar date/);
  assert.throws(() => holdCalendar({ until: "2027-02-30", now: new Date(0) }), /Not a calendar date/);
  assert.throws(() => holdCalendar({ until: "2027-03-10", kind: "toString", now: new Date(0) }), /Not a kind of hold/);
  assert.throws(() => holdCalendar({ until: "2027-03-10", kind: "other", now: new Date(0) }), /Not a kind of hold/);
  assert.throws(() => holdCalendar({ until: "2027-03-10" }), /valid moment/);
  assert.throws(() => holdFileName("../../x", "prizes"), /Not a calendar date/);
  assert.throws(() => holdFileName("2027-03-10", "constructor"), /Not a kind of hold/);
  assert.throws(() => holdTitle("nope"), /Not a kind of hold/);
  assert.ok(!("url" in JSON.parse(JSON.stringify({ until: "x" }))), "holdCalendar takes no address");
  assert.doesNotMatch(holdCalendar({ until: "2027-03-10", now: new Date(0), url: "https://example.com/#starter=abc" }), /example|starter/, "and ignores one if it is handed in");
});

test("the feed's address follows the page it is shown on", () => {
  assert.equal(FEED_FILE, "calendar.ics");
  assert.deepEqual(feedAddresses("https://provokedcomet224.github.io/contest-desk/"), {
    webcal: "webcal://provokedcomet224.github.io/contest-desk/calendar.ics",
    plain: "https://provokedcomet224.github.io/contest-desk/calendar.ics",
  });
  // The query (a preview moment) and the fragment (a starter link) never reach the feed's address.
  assert.deepEqual(feedAddresses("https://example.org/desk/?at=2027-01-12T08:00:00-08:00#starter=abc"), {
    webcal: "webcal://example.org/desk/calendar.ics",
    plain: "https://example.org/desk/calendar.ics",
  });
  assert.deepEqual(feedAddresses("https://example.org/desk/index.html#today"), { webcal: "webcal://example.org/desk/calendar.ics", plain: "https://example.org/desk/calendar.ics" });
  assert.deepEqual(feedAddresses("https://example.org/"), { webcal: "webcal://example.org/calendar.ics", plain: "https://example.org/calendar.ics" });
  // A port is kept, as on the local preview server.
  assert.deepEqual(feedAddresses("http://127.0.0.1:4173/contest-desk/"), { webcal: "webcal://127.0.0.1:4173/contest-desk/calendar.ics", plain: "http://127.0.0.1:4173/contest-desk/calendar.ics" });
  // A name and password in the address are not passed on.
  assert.deepEqual(feedAddresses("https://user:secret@example.org/desk/"), { webcal: "webcal://example.org/desk/calendar.ics", plain: "https://example.org/desk/calendar.ics" });
});

// ---- the feed ----------------------------------------------------------------

test("the feed parses back as a strict calendar with the right frame", () => {
  const { text, events } = buildFeed(seed());
  const calendar = parseCalendar(text);
  assert.equal(one(calendar, "PRODID"), PRODID);
  assert.equal(one(calendar, "CALSCALE"), "GREGORIAN");
  assert.equal(one(calendar, "METHOD"), "PUBLISH");
  assert.equal(words(calendar, "X-WR-CALNAME"), FEED_NAME);
  assert.equal(one(calendar, "X-WR-TIMEZONE"), "America/Los_Angeles");
  assert.equal(calendar.children.filter((c) => c.name === "VTIMEZONE").length, 1);
  assert.equal(calendar.children[0].name, "VTIMEZONE", "the time zone is defined before the events that use it");
  assert.equal(eventsOf(calendar).length, events.length);
  // Plain ASCII or not, the bytes are valid UTF-8 and every line is within 75 octets (checked by the parser).
  assert.equal(Buffer.from(text, "utf8").toString("utf8"), text);
});

test("one event for each time a confirmed window comes round: every Tuesday and Thursday, January 12 to March 30", () => {
  const calendar = parseCalendar(buildFeed(seed()).text);
  const timedEvents = eventsOf(calendar).filter((e) => prop(e, "DTSTART").params.TZID);
  // 12 Tuesdays (Jan 12 to Mar 30) and 11 Thursdays (Jan 14 to Mar 25), five readings each.
  assert.equal(timedEvents.length, 23 * 5);
  const byDay = new Map();
  for (const event of timedEvents) {
    const day = one(event, "DTSTART").slice(0, 8);
    byDay.set(day, [...(byDay.get(day) || []), one(event, "DTSTART").slice(9)]);
  }
  assert.equal(byDay.size, 23);
  const days = [...byDay.keys()];
  assert.equal(days[0], "20270112");
  assert.equal(days.at(-1), "20270330");
  for (const [day, times] of byDay) {
    const weekday = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6)))).getUTCDay();
    assert.ok(weekday === 2 || weekday === 4, `${day} is a Tuesday or a Thursday`);
    // The window opens 5 minutes before each listed time: 8, 10, noon, 2 and 4.
    assert.deepEqual(times, ["075500", "095500", "115500", "135500", "155500"], day);
  }
  // No day is missed: consecutive days are 2 or 5 days apart (Tue to Thu, Thu to Tue).
  const stamps = days.map((d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6))) / 86400000);
  for (let i = 1; i < stamps.length; i += 1) assert.ok([2, 5].includes(stamps[i] - stamps[i - 1]), `${days[i - 1]} to ${days[i]}`);
  // Events are in time order.
  const order = eventsOf(calendar).map((e) => one(e, "DTSTART"));
  assert.deepEqual(order, [...order].sort());
});

test("each window event spans what the desk calls live, alerts 5 minutes before, and says what to do and the numbers", () => {
  const calendar = parseCalendar(buildFeed(seed()).text);
  const board = seed();
  const shows = Object.values(board.phones).map((phone) => phone.show);
  for (const event of eventsOf(calendar).filter((e) => prop(e, "DTSTART").params.TZID)) {
    const uid = one(event, "UID");
    assert.equal(prop(event, "DTSTART").params.TZID, "America/Los_Angeles");
    // 5 minutes early to 15 minutes late: a 20-minute event.
    assert.equal((Date.parse(pacificToUtc(one(event, "DTEND"))) - Date.parse(startUtc(event))) / 60000, 20, uid);
    const alarms = event.children.filter((c) => c.name === "VALARM");
    assert.equal(alarms.length, 1, `${uid} has one alert`);
    assert.equal(one(alarms[0], "ACTION"), "DISPLAY");
    assert.equal(one(alarms[0], "TRIGGER"), "-PT5M");
    assert.equal(WINDOW_ALERT, "-PT5M");
    assert.equal(words(alarms[0], "DESCRIPTION"), words(event, "SUMMARY"));
    assert.match(words(event, "SUMMARY"), /^Cash contest name call, about (8 AM|10 AM|noon|2 PM|4 PM)$/);
    const description = words(event, "DESCRIPTION");
    assert.ok(description.startsWith("Listen for your name. If you hear it, call that station within 10 minutes.\nBe listening 5 minutes early."), "what to do comes first");
    assert.ok(description.includes("Call Now 100.5: (916) 866-1005"));
    assert.ok(description.includes("Call New Country 105.1: 1-800-850-1051"));
    assert.ok(description.includes("Call Mix 96: (916) 999-9696"));
    assert.ok(description.includes("https://now100fm.com/contest/nows-your-chance-at-grand-in-your-hand/"));
    assert.equal(one(event, "URL"), "https://now100fm.com/contest/nows-your-chance-at-grand-in-your-hand/");
    assert.equal(one(event, "TRANSP"), "TRANSPARENT", "an alert, not an appointment that blocks her day");
    // Every phone number in the event is one the board lists.
    for (const number of `${words(event, "SUMMARY")}\n${description}`.match(/\(?\b\d[\d() -]{8,}\d\b/g) || []) {
      assert.ok(shows.includes(number.trim()), `${uid}: ${number} is not a number on the board`);
    }
  }
  // The title carries the listed time, so 7:55 on the calendar still reads as the 8 AM call.
  const first = eventsOf(calendar).find((e) => one(e, "UID") === "cash-calls-20270112T0800@contest-desk");
  assert.equal(one(first, "DTSTART"), "20270112T075500");
  assert.equal(one(first, "DTEND"), "20270112T081500");
  assert.equal(words(first, "SUMMARY"), "Cash contest name call, about 8 AM");
});

test("daylight saving starts March 14, 2027: events on both sides land at the same wall-clock time", () => {
  const calendar = parseCalendar(buildFeed(seed()).text);
  const byUid = new Map(eventsOf(calendar).map((e) => [one(e, "UID"), e]));
  const expected = {
    "cash-calls-20270112T0800@contest-desk": ["20270112T075500", "2027-01-12T15:55:00.000Z"], // the first reading, PST
    "cash-calls-20270311T0800@contest-desk": ["20270311T075500", "2027-03-11T15:55:00.000Z"], // the Thursday before, PST
    "cash-calls-20270311T1600@contest-desk": ["20270311T155500", "2027-03-11T23:55:00.000Z"],
    "cash-calls-20270316T0800@contest-desk": ["20270316T075500", "2027-03-16T14:55:00.000Z"], // the Tuesday after, PDT
    "cash-calls-20270316T1200@contest-desk": ["20270316T115500", "2027-03-16T18:55:00.000Z"],
    "cash-calls-20270330T1600@contest-desk": ["20270330T155500", "2027-03-30T22:55:00.000Z"], // the last reading, PDT
  };
  for (const [uid, [local, utc]] of Object.entries(expected)) {
    const event = byUid.get(uid);
    assert.ok(event, `${uid} is in the feed`);
    assert.equal(one(event, "DTSTART"), local);
    assert.equal(startUtc(event), utc);
  }
  // The same reading is an hour earlier in UTC after the change, and the same on the wall.
  const before = Date.parse(startUtc(byUid.get("cash-calls-20270311T0800@contest-desk")));
  const after = Date.parse(startUtc(byUid.get("cash-calls-20270316T0800@contest-desk")));
  assert.equal((after - before) / 3600000, 5 * 24 - 1);
  // Every event before March 14 is UTC-8 and every event after is UTC-7. None falls on the 14th, a Sunday.
  for (const event of eventsOf(calendar).filter((e) => prop(e, "DTSTART").params.TZID)) {
    const local = one(event, "DTSTART");
    const wall = Date.UTC(Number(local.slice(0, 4)), Number(local.slice(4, 6)) - 1, Number(local.slice(6, 8)), Number(local.slice(9, 11)), Number(local.slice(11, 13)));
    const offset = (Date.parse(startUtc(event)) - wall) / 3600000;
    assert.notEqual(local.slice(0, 8), "20270314");
    assert.equal(offset, local.slice(0, 8) < "20270314" ? 8 : 7, local);
    // No reading is anywhere near 2 AM, where a wall-clock time can be missing or doubled.
    assert.ok(Number(local.slice(9, 11)) >= 7);
  }
  // No UTC offset is written into the events: the wall-clock time and the zone name are.
  for (const event of eventsOf(calendar)) {
    const start = prop(event, "DTSTART");
    assert.ok(!start.value.endsWith("Z"), "no event start is pinned to UTC");
    assert.ok(start.params.TZID || start.params.VALUE === "DATE", "no floating time without a zone");
  }
});

test("daylight saving ends November 7, 2027, and both clock-change Sundays carry their own events at the right instant", () => {
  // A contest that runs every day of the week across each change, read at 8 AM and 4 PM.
  const board = seed();
  board.contests.push({ id: "daily", group: "main", station: "Now 100.5", title: "Every morning", link: "https://now100fm.com/contest/every-morning/", rules: null, opens: null, closes: null, confirmed: true, confidence: "verified" });
  const daily = (id, from, to) => ({ ...board.windows[0], id, contestId: "daily", label: "Every morning", days: [0, 1, 2, 3, 4, 5, 6], times: [480, 960], from, to, phones: ["now"] });
  board.windows.push(daily("spring", "2027-03-08", "2027-03-20"), daily("fall", "2027-11-01", "2027-11-13"));
  const calendar = parseCalendar(buildFeed(board).text);
  const byUid = new Map(eventsOf(calendar).map((e) => [one(e, "UID"), e]));
  const expected = {
    "spring-20270313T0800@contest-desk": ["20270313T075500", "2027-03-13T15:55:00.000Z"], // Saturday, still PST
    "spring-20270314T0800@contest-desk": ["20270314T075500", "2027-03-14T14:55:00.000Z"], // the Sunday the clocks go forward
    "spring-20270314T1600@contest-desk": ["20270314T155500", "2027-03-14T22:55:00.000Z"],
    "spring-20270315T0800@contest-desk": ["20270315T075500", "2027-03-15T14:55:00.000Z"],
    "fall-20271106T0800@contest-desk": ["20271106T075500", "2027-11-06T14:55:00.000Z"], // Saturday, still PDT
    "fall-20271107T0800@contest-desk": ["20271107T075500", "2027-11-07T15:55:00.000Z"], // the Sunday the clocks go back
    "fall-20271107T1600@contest-desk": ["20271107T155500", "2027-11-07T23:55:00.000Z"],
    "fall-20271108T0800@contest-desk": ["20271108T075500", "2027-11-08T15:55:00.000Z"],
  };
  for (const [uid, [local, utc]] of Object.entries(expected)) {
    const event = byUid.get(uid);
    assert.ok(event, `${uid} is in the feed`);
    assert.equal(one(event, "DTSTART"), local);
    assert.equal(prop(event, "DTSTART").params.TZID, "America/Los_Angeles");
    assert.equal(startUtc(event), utc);
    // The desk, with its own time code, is live at that instant and not the minute before.
    const win = board.windows.find((w) => w.id === uid.split("-")[0]);
    assert.equal(liveNow([win], pacificParts(new Date(utc))).length, 1, `${uid}: live at its first minute`);
    assert.equal(liveNow([win], pacificParts(new Date(Date.parse(utc) - 60000))).length, 0, `${uid}: not live a minute before`);
  }
  // Thirteen days of two readings each side, none missing and none doubled by the change.
  for (const id of ["spring", "fall"]) {
    const mine = eventsOf(calendar).filter((e) => one(e, "UID").startsWith(`${id}-`));
    assert.equal(mine.length, 13 * 2, id);
    assert.equal(new Set(mine.map((e) => one(e, "DTSTART"))).size, 26);
    for (const event of mine) assert.equal((Date.parse(pacificToUtc(one(event, "DTEND"))) - Date.parse(startUtc(event))) / 60000, 20, one(event, "UID"));
  }
  // The same 8 AM reading is 25 hours apart across the autumn change and 23 across the spring one.
  const gap = (a, b) => (Date.parse(startUtc(byUid.get(b))) - Date.parse(startUtc(byUid.get(a)))) / 3600000;
  assert.equal(gap("fall-20271106T0800@contest-desk", "fall-20271107T0800@contest-desk"), 25);
  assert.equal(gap("spring-20270313T0800@contest-desk", "spring-20270314T0800@contest-desk"), 23);
});

test("a board with nothing confirmed on it gives a feed that is still a whole calendar, with no events", () => {
  // Every confirmed contest has ended, or the board holds only unconfirmed entries, or nothing at all.
  const unconfirmedOnly = seed();
  unconfirmedOnly.contests = unconfirmedOnly.contests.filter((c) => c.id === "hb5");
  unconfirmedOnly.windows = unconfirmedOnly.windows.filter((w) => w.contestId === "hb5");
  const bare = { ...seed(), contests: [], windows: [] };
  for (const board of [unconfirmedOnly, bare, { ...bare, checked: null }]) {
    const { text, events, skipped } = buildFeed(board);
    assert.deepEqual(events, []);
    assert.deepEqual(skipped, []);
    const calendar = parseCalendar(text); // throws on anything RFC 5545 does not allow
    assert.equal(eventsOf(calendar).length, 0);
    assert.equal(one(calendar, "PRODID"), PRODID);
    assert.equal(words(calendar, "X-WR-CALNAME"), FEED_NAME);
    assert.ok(text.startsWith("BEGIN:VCALENDAR\r\n") && text.endsWith("END:VCALENDAR\r\n"));
  }
  assert.equal(buildFeed(unconfirmedOnly).text, buildFeed(bare).text, "the same empty feed either way, so the daily run leaves the file alone");
});

test("a contest that leaves the board takes its events with it, and every other event keeps its id", () => {
  const board = seed();
  board.contests.push({ id: "daily", group: "main", station: "Now 100.5", title: "Every morning", link: "https://now100fm.com/contest/every-morning/", rules: null, opens: null, closes: "2027-02-26", confirmed: true, confidence: "verified" });
  board.windows.push({ ...board.windows[0], id: "daily-calls", contestId: "daily", days: [1, 2, 3, 4, 5], times: [450], from: "2027-01-04", to: "2027-02-26", phones: ["now"] });
  const both = feedEvents(board).events.map((e) => e.uid);
  const cashOnly = feedEvents(seed()).events.map((e) => e.uid);
  assert.equal(both.length, cashOnly.length + 40 + 1, "eight weeks of weekday mornings and a last day to enter");
  assert.ok(cashOnly.every((id) => both.includes(id)));
  // The station ends the cash contest: the daily run drops it and its window from the board.
  const after = { ...board, contests: board.contests.filter((c) => c.id !== "cash"), windows: board.windows.filter((w) => w.contestId !== "cash") };
  const left = feedEvents(after).events.map((e) => e.uid);
  assert.ok(!left.some((id) => id.startsWith("cash-calls-") || id === "closes-cash@contest-desk"), "nothing of the ended contest is left");
  assert.deepEqual(left, both.filter((id) => !cashOnly.includes(id)), "and the rest are the same events, in the same order");
  parseCalendar(buildFeed(after).text);
  // The same goes for a contest that is still listed but no longer confirmed.
  const doubted = seed();
  doubted.contests[0].confirmed = false;
  doubted.contests[0].confidence = "unconfirmed";
  assert.deepEqual(feedEvents(doubted).events, []);
});

test("the last day to enter is an all-day event with an alert at 9 AM the day before", () => {
  const calendar = parseCalendar(buildFeed(seed()).text);
  const allDay = eventsOf(calendar).filter((e) => prop(e, "DTSTART").params.VALUE === "DATE");
  assert.equal(allDay.length, 1, "one contest on the board has a last day to enter");
  const [event] = allDay;
  assert.equal(one(event, "UID"), "closes-cash@contest-desk");
  assert.equal(one(event, "DTSTART"), "20270312");
  assert.equal(one(event, "DTEND"), "20270313");
  assert.equal(words(event, "SUMMARY"), "Last day to enter: $50,000 cash contest");
  const alarms = event.children.filter((c) => c.name === "VALARM");
  assert.equal(alarms.length, 1);
  assert.equal(one(alarms[0], "ACTION"), "DISPLAY");
  // An all-day event starts at midnight, so 15 hours before is 9 AM on March 11.
  assert.equal(one(alarms[0], "TRIGGER"), "-PT15H");
  assert.equal(DEADLINE_ALERT, "-PT15H");
  const description = words(event, "DESCRIPTION");
  assert.ok(description.startsWith("Today is the last day to enter. Register for the cash contest, if you have not yet."));
  assert.ok(description.includes("The station's page: https://now100fm.com/contest/nows-your-chance-at-grand-in-your-hand/"));
  assert.ok(description.includes("Official rules: https://now100fm.com/wp-content/uploads/sites/5/2026/12/GROUP-CONTESTING-MONEY-JANUARY-2027-RC-Edits-004-1.pdf"));
  // A contest with no last day gets no event, and one that is not a date is reported, not guessed.
  const odd = seed();
  odd.contests.find((c) => c.id === "imax-now").closes = "March 12";
  const result = feedEvents(odd);
  assert.equal(result.events.filter((e) => e.allDay).length, 1);
  assert.match(result.skipped.join(" "), /imax-now.*not a date/);
});

test("unconfirmed windows and unconfirmed contests never appear", () => {
  const text = buildFeed(seed()).text;
  assert.ok(!/hb5|Hella|keyword/i.test(text), "the unconfirmed text window is nowhere in the feed");
  assert.ok(!/T2025|T2135/.test(text), "nor its times");

  // A confirmed window under an unconfirmed contest stays out.
  const a = seed();
  a.windows.find((w) => w.id === "hb5").confirmed = true;
  assert.ok(!/hb5|Hella/i.test(buildFeed(a).text));
  assert.equal(feedEvents(a).events.length, 116);

  // An unconfirmed window under a confirmed contest stays out.
  const b = seed();
  Object.assign(b.contests.find((c) => c.id === "hb5"), { confirmed: true, confidence: "verified" });
  assert.ok(!/hb5|Hella/i.test(buildFeed(b).text));

  // "Confirmed" has to be exactly true, on the window and on the contest.
  for (const value of ["true", 1, "yes", null, undefined, {}]) {
    const c = seed();
    c.windows.find((w) => w.id === "cash-calls").confirmed = value;
    assert.equal(feedEvents(c).events.filter((e) => !e.allDay).length, 0, `a window with confirmed: ${JSON.stringify(value)}`);
    const d = seed();
    d.contests.find((x) => x.id === "cash").confirmed = value;
    assert.equal(feedEvents(d).events.length, 0, `a contest with confirmed: ${JSON.stringify(value)}`);
  }
  // A contest marked unconfirmed in either field loses its windows and its deadline.
  const e = seed();
  e.contests.find((c) => c.id === "cash").confidence = "unconfirmed";
  assert.equal(feedEvents(e).events.length, 0);
  // A window that points at no contest stays out.
  const f = seed();
  f.windows.find((w) => w.id === "cash-calls").contestId = "gone";
  assert.equal(feedEvents(f).events.filter((ev) => !ev.allDay).length, 0);

  // Only when both are confirmed does the text window appear, and then with its number.
  const g = seed();
  g.windows.find((w) => w.id === "hb5").confirmed = true;
  Object.assign(g.contests.find((c) => c.id === "hb5"), { confirmed: true, confidence: "verified" });
  const calendar = parseCalendar(buildFeed(g).text);
  const text5 = eventsOf(calendar).filter((ev) => one(ev, "UID").startsWith("hb5-"));
  assert.ok(text5.length > 0);
  assert.equal(words(text5[0], "SUMMARY"), "Hella Big 5 text window. Text (916) 866-1005");
  assert.ok(words(text5[0], "DESCRIPTION").includes("Text Now 100.5: (916) 866-1005"));
  assert.deepEqual([one(text5[0], "DTSTART").slice(9), one(text5[0], "DTEND").slice(9)], ["202500", "213500"], "a range window runs from its start to its end");
});

test("a window with no last day is written from the last check through two weeks after, and no further", () => {
  const board = seed();
  board.windows.find((w) => w.id === "hb5").confirmed = true;
  Object.assign(board.contests.find((c) => c.id === "hb5"), { confirmed: true, confidence: "verified" });
  const days = (b) => feedEvents(b).events.filter((e) => e.uid.startsWith("hb5-")).map((e) => e.start.ymd);

  // Checked Thursday, Dec 24, 2026 (Pacific). Weeknights from that day through Thursday, Jan 7.
  assert.equal(HORIZON_DAYS, 14);
  assert.deepEqual(days(board), ["2026-12-24", "2026-12-25", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"]);

  // The day of the last check is read in Pacific time: 06:05 UTC on the 25th is still the 24th there.
  board.checked = "2026-12-25T06:05:00Z";
  assert.equal(days(board)[0], "2026-12-24");
  board.checked = "2026-12-25T08:00:00Z";
  assert.equal(days(board)[0], "2026-12-25");

  // A first day still ahead is respected; one already past is not gone back to.
  board.checked = "2026-12-24T22:05:00-08:00";
  board.windows.find((w) => w.id === "hb5").from = "2026-12-30";
  assert.deepEqual(days(board), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"]);
  board.windows.find((w) => w.id === "hb5").from = "2026-09-28";
  assert.equal(days(board)[0], "2026-12-24");
  assert.equal(days(board).length, 11);
  // A first day beyond the horizon gives nothing yet.
  board.windows.find((w) => w.id === "hb5").from = "2027-02-01";
  assert.deepEqual(days(board), []);

  // With no usable check time there is nowhere to place it. It is left out and reported; the rest is written.
  board.windows.find((w) => w.id === "hb5").from = null;
  for (const checked of [null, undefined, "", "not a time", 20261224]) {
    board.checked = checked;
    const result = feedEvents(board);
    assert.deepEqual(result.events.filter((e) => e.uid.startsWith("hb5-")), []);
    assert.match(result.skipped.join(" "), /hb5.*no last day/);
    assert.equal(result.events.length, 116, "the cash contest is still written in full");
  }
});

test("occurrences already past stay in the feed, and the check time alone changes nothing", () => {
  const first = buildFeed(seed()).text;
  for (const checked of ["2027-02-15T09:00:00-08:00", "2027-03-31T23:59:00-07:00", "2028-06-01T00:00:00Z", null]) {
    const later = seed();
    later.checked = checked;
    assert.equal(buildFeed(later).text, first, `checked ${checked}: the feed is byte for byte the same`);
  }
  assert.ok(first.includes("UID:cash-calls-20270112T0800@contest-desk"), "the very first reading is still there after the contest ends");
});

test("the same board gives the same bytes, and no clock is read", () => {
  const a = buildFeed(seed()).text;
  const b = buildFeed(JSON.parse(JSON.stringify(seed()))).text;
  assert.equal(a, b);
  assert.equal(Buffer.from(a).toString("hex"), Buffer.from(b).toString("hex"));
  // Every event carries the one fixed stamp.
  const stamps = new Set(eventsOf(parseCalendar(a)).map((e) => one(e, "DTSTAMP")));
  assert.deepEqual([...stamps], ["20261225T000000Z"]);
  assert.equal(FEED_STAMP.toISOString(), "2026-12-25T00:00:00.000Z");
  // Building it with the clock moved does not change a byte.
  const realNow = Date.now;
  const RealDate = globalThis.Date;
  try {
    Date.now = () => RealDate.UTC(2031, 5, 1);
    assert.equal(buildFeed(seed()).text, a);
  } finally {
    Date.now = realNow;
  }
  // The order things are listed in on the board does not change the order in the feed.
  const shuffled = seed();
  shuffled.windows.reverse();
  shuffled.contests.reverse();
  shuffled.windows.find((w) => w.id === "cash-calls").times.reverse();
  shuffled.windows.find((w) => w.id === "cash-calls").days.reverse();
  assert.equal(buildFeed(shuffled).text, a);
  // buildFeed does not change the board it is given.
  const board = seed();
  const before = JSON.stringify(board);
  buildFeed(board);
  assert.equal(JSON.stringify(board), before);
});

test("an event keeps its id from one build to the next, whatever else on the board changes", () => {
  const ids = (board) => feedEvents(board).events.map((e) => e.uid);
  const base = ids(seed());
  assert.equal(new Set(base).size, base.length, "every id is different");
  assert.equal(base.length, 116);
  assert.ok(base.every((id) => /^[A-Za-z0-9._%-]+@contest-desk$/.test(id)), "ids are plain");
  assert.ok(base.includes("cash-calls-20270316T0800@contest-desk"));
  assert.ok(base.includes("closes-cash@contest-desk"));

  // New words, a new number, a new check time, another contest on the board: same ids.
  const reworded = seed();
  reworded.checked = "2027-01-05T06:00:00-08:00";
  reworded.windows[0].label = "Name call";
  reworded.windows[0].how = "New words.";
  reworded.windows[0].early = 10;
  reworded.phones.mix.show = "916-999-9696";
  reworded.contests.push({ id: "new", title: "Something new", link: "https://now100fm.com/contest/new/", closes: null, confirmed: true, confidence: "verified" });
  assert.deepEqual(ids(reworded), base);

  // One reading dropped: every other event keeps its id.
  const fewer = seed();
  fewer.windows[0].times = [480, 600, 720, 840];
  const fewerIds = ids(fewer);
  assert.equal(fewerIds.length, 116 - 23);
  assert.ok(fewerIds.every((id) => base.includes(id)));
  assert.ok(!fewerIds.some((id) => id.includes("T1600")));

  // The run extended by a week: the old events keep their ids and new ones are added.
  const longer = seed();
  longer.windows[0].to = "2027-04-06";
  const longerIds = ids(longer);
  assert.ok(base.every((id) => longerIds.includes(id)));
  assert.equal(longerIds.length, 116 + 10);

  // A deadline that moves is still the same event, on its new day.
  const moved = seed();
  moved.contests[0].closes = "2027-03-19";
  const deadline = feedEvents(moved).events.find((e) => e.allDay);
  assert.equal(deadline.uid, "closes-cash@contest-desk");
  assert.equal(deadline.allDay, "2027-03-19");

  // An id with odd characters is still usable and still distinct.
  const odd = seed();
  odd.windows[0].id = "cash calls; v2,\"x\"";
  odd.contests[0].id = "cash";
  const oddIds = ids(odd);
  assert.equal(new Set(oddIds).size, 116);
  parseCalendar(buildFeed(odd).text);
});

test("only numbers from the board's phones are ever written, and a number is shown as it would be dialled", () => {
  const board = seed();
  // A window that names a phone the board does not have gets no number for it.
  board.windows[0].phones = ["now", "ghost", "__proto__", "constructor"];
  let description = feedEvents(board).events[0].description;
  assert.ok(description.includes("Call Now 100.5: (916) 866-1005"));
  assert.doesNotMatch(description, /ghost|undefined|null|\[object/);
  assert.equal((description.match(/^Call /gm) || []).length, 1);
  // With one number, the title carries it too.
  assert.equal(feedEvents(board).events[0].summary, "Cash contest name call, about 8 AM. Call (916) 866-1005");

  // A number that is not a full +1 number is not written at all.
  const bad = seed();
  bad.phones.mix.tel = "9169999696";
  bad.phones.knci.tel = "+1800850105";
  description = feedEvents(bad).events[0].description;
  assert.doesNotMatch(description, /Mix 96|New Country/);
  assert.ok(description.includes("(916) 866-1005"));

  // If the words to show do not match the number that would be dialled, the dialled number is shown.
  const mismatch = seed();
  mismatch.phones.mix.show = "(916) 555-0100";
  description = feedEvents(mismatch).events[0].description;
  assert.doesNotMatch(description, /555-0100/);
  assert.ok(description.includes("Call Mix 96: (916) 999-9696"));

  // No number at all: the event is still written, and still points at the station's page.
  const none = seed();
  none.windows[0].phones = [];
  const event = feedEvents(none).events[0];
  assert.doesNotMatch(`${event.summary} ${event.description}`, /\d{3}-\d{4}/);
  assert.ok(event.description.includes("https://now100fm.com/contest/"));
});

test("a window the feed cannot write is left out and reported, and the rest is still written", () => {
  const cases = [
    [(w) => { w.days = []; }, /days/],
    [(w) => { w.days = [2, 9]; }, /days/],
    [(w) => { w.days = "Tuesday"; }, /days/],
    [(w) => { w.times = []; }, /times/],
    [(w) => { w.times = [480, 1500]; }, /times/],
    [(w) => { w.times = [480, 480]; }, /twice/],
    [(w) => { w.times = [480.5]; }, /times/],
    [(w) => { w.times = ["8:00"]; }, /times/],
    [(w) => { w.from = "Jan 12"; }, /first day/],
    [(w) => { w.to = "2027-02-30"; }, /last day/],
    [(w) => { w.from = "2027-04-01"; }, /before its first/],
    [(w) => { w.early = 2.5; }, /margins/],
    [(w) => { w.early = -5; }, /margins/],
    [(w) => { w.early = 0; w.late = 0; }, /margins/],
    [(w) => { delete w.times; w.start = 600; w.end = 600; }, /span/],
    [(w) => { delete w.times; w.start = 1400; w.end = 1500; }, /span/],
    [(w) => { delete w.times; w.start = 600; w.end = 700.5; }, /span/],
    [(w) => { delete w.times; w.start = -5; w.end = 30; }, /span/],
    [(w) => { delete w.times; w.start = 600; }, /span/],
    [(w) => { delete w.id; }, /no id/],
  ];
  for (const [change, why] of cases) {
    const board = seed();
    change(board.windows[0]);
    const result = feedEvents(board);
    assert.equal(result.events.filter((e) => !e.allDay).length, 0, String(change));
    assert.equal(result.events.filter((e) => e.allDay).length, 1, "the deadline is still written");
    assert.match(result.skipped.join(" "), why, String(change));
    parseCalendar(buildFeed(board).text);
  }
  // Margins left off the board fall back to the desk's own: 5 minutes early, 15 late.
  const plain = seed();
  delete plain.windows[0].early;
  delete plain.windows[0].late;
  assert.equal(buildFeed(plain).text, buildFeed(seed()).text);
  // A range may end at midnight, and a listed time just after midnight opens the evening before.
  const edge = seed();
  edge.windows[0] = { ...edge.windows[0], times: [2] };
  const early = feedEvents(edge).events[0];
  assert.deepEqual([early.start, early.end], [{ ymd: "2027-01-12", minutes: -3 }, { ymd: "2027-01-12", minutes: 17 }]);
  const parsed = eventsOf(parseCalendar(buildFeed(edge).text))[0];
  assert.deepEqual([one(parsed, "DTSTART"), one(parsed, "DTEND")], ["20270111T235700", "20270112T001700"]);
  const late = seed();
  late.windows[0] = { ...late.windows[0], start: 1380, end: 1440 };
  delete late.windows[0].times;
  const night = eventsOf(parseCalendar(buildFeed(late).text))[0];
  assert.deepEqual([one(night, "DTSTART"), one(night, "DTEND")], ["20270112T230000", "20270113T000000"]);
  // As on the desk, a range whose end is earlier than its start runs past midnight into the next day.
  const over = seed();
  over.windows[0] = { ...over.windows[0], start: 1410, end: 30 };
  delete over.windows[0].times;
  const across = feedEvents(over).events.filter((e) => !e.allDay);
  assert.equal(across.length, 23, "one event for each day it starts on, and none for the morning after");
  assert.deepEqual([across[0].start, across[0].end], [{ ymd: "2027-01-12", minutes: 1410 }, { ymd: "2027-01-12", minutes: 1470 }]);
  assert.deepEqual(across[0], { ...across[0], ...spanOf(over.windows[0], "2027-01-12") }, "the same span the desk calls live");
  const overnight = eventsOf(parseCalendar(buildFeed(over).text))[0];
  assert.deepEqual([one(overnight, "DTSTART"), one(overnight, "DTEND"), one(overnight, "UID")], ["20270112T233000", "20270113T003000", "cash-calls-20270112T2330@contest-desk"]);

  // Two windows with one id: the first is written, the second reported.
  const twins = seed();
  twins.windows.push({ ...twins.windows[0], label: "A copy" });
  const result = feedEvents(twins);
  assert.equal(result.events.length, 116);
  assert.match(result.skipped.join(" "), /already has this id/);

  // A mistyped year cannot make a huge file.
  const typo = seed();
  typo.windows[0].to = "2207-03-30";
  const capped = feedEvents(typo);
  assert.match(capped.skipped.join(" "), new RegExp(`first ${MAX_RUN_DAYS} days`));
  assert.ok(capped.events.length < MAX_RUN_DAYS * 5);
  assert.ok(capped.events.filter((e) => !e.allDay).every((e) => e.start.ymd <= "2028-02-15"));

  // Something that is not a board at all is refused outright, so the published feed is left alone.
  for (const notBoard of [null, undefined, [], {}, { contests: [] }, { windows: [] }, "board"]) {
    assert.throws(() => buildFeed(notBoard), /not a board/);
  }
});

test("the feed and the desk agree: at an event's first minute the desk is live, and a minute before or after it is not", () => {
  // Checked on both sides of the March 14 clock change, through real instants in UTC.
  const board = seed();
  const cal = parseCalendar(buildFeed(board).text);
  const timed = eventsOf(cal).filter((event) => !prop(event, "DTSTART").params.VALUE);
  assert.equal(timed.length, 115);
  for (const event of timed) {
    const start = Date.parse(pacificToUtc(one(event, "DTSTART")));
    const end = Date.parse(pacificToUtc(one(event, "DTEND")));
    const liveAt = (ms) => liveNow(board.windows, pacificParts(new Date(ms))).length;
    assert.equal(liveAt(start), 1, `${one(event, "UID")}: live at its first minute`);
    assert.equal(liveAt(end - 60000), 1, `${one(event, "UID")}: live in its last minute`);
    assert.equal(liveAt(start - 60000), 0, `${one(event, "UID")}: not live the minute before`);
    assert.equal(liveAt(end), 0, `${one(event, "UID")}: not live once it ends`);
  }
});

test("words from the board cannot break the file or add a line to it", () => {
  const board = seed();
  board.windows[0].label = "Name call\r\nATTENDEE:mailto:someone@example.com";
  board.windows[0].how = "Listen; then call, quickly.\nBEGIN:VALARM\nACTION:EMAIL";
  board.windows[0].tip = "Tip with a \\ backslash and a 🌙 — café";
  board.contests[0].title = "Cash,\ncontest; \"quoted\"";
  board.contests[0].link = "https://now100fm.com/x\r\nATTACH:https://example.com/";
  board.phones.now.name = "Now 100.5\r\nX-EVIL:1";
  const calendar = parseCalendar(buildFeed(board).text);
  for (const event of eventsOf(calendar)) {
    assert.deepEqual(event.props.map((p) => p.name).filter((n) => !["UID", "DTSTAMP", "DTSTART", "DTEND", "SUMMARY", "DESCRIPTION", "URL", "TRANSP"].includes(n)), []);
    assert.equal(event.children.length, 1, "exactly the one alert");
    assert.equal(one(event.children[0], "ACTION"), "DISPLAY");
    assert.equal(prop(event, "URL"), undefined, "the broken link is left out");
  }
  const first = eventsOf(calendar)[0];
  assert.ok(words(first, "DESCRIPTION").includes("Tip with a \\ backslash and a 🌙 — café"));
  assert.ok(words(first, "SUMMARY").startsWith("Name call\nATTENDEE:mailto:someone@example.com"), "the line break arrives as words, not as a new line of the file");
});

test("the feed says nothing about her: no wins, nothing that is not on the board", () => {
  const text = buildFeed(seed()).text;
  const unfolded = contentLines(text).join("\n");
  assert.ok(!/your wins|on hold|clear to win/i.test(unfolded), "nothing about her");
  assert.ok(!/ORGANIZER|ATTENDEE|CONTACT|LOCATION|GEO|ATTACH|mailto:/.test(unfolded), "no person, place or attachment");
  // Every link in it is a station's own page.
  for (const url of unfolded.match(/https?:\/\/[^\s\\]+/g) || []) assert.match(url, /^https:\/\/now100fm\.com\//, url);
});

// ---- the files as they are in the repository ------------------------------------

test("site/calendar.ics is a strict calendar built from site/board.json as it stands", () => {
  const board = readBoard();
  const built = buildFeed(board);
  const onDisk = readFileSync(FEED_URL, "utf8");
  const calendar = parseCalendar(onDisk);
  assert.ok(onDisk === built.text, "site/calendar.ics is out of step with site/board.json. Run `npm run calendar` and commit the result.");
  // Whatever the board holds today, the feed holds only its confirmed windows and contests.
  const confirmedContests = new Set(board.contests.filter((c) => c.confirmed === true && c.confidence !== "unconfirmed").map((c) => String(c.id)));
  const allowedWindows = board.windows.filter((w) => w.confirmed === true && confirmedContests.has(String(w.contestId))).map((w) => encodeURIComponent(w.id));
  const shows = Object.values(board.phones).map((phone) => phone.show);
  for (const event of eventsOf(calendar)) {
    const uid = one(event, "UID");
    if (prop(event, "DTSTART").params.VALUE === "DATE") {
      assert.ok([...confirmedContests].some((id) => uid === `closes-${encodeURIComponent(id)}@contest-desk`), `${uid} is a confirmed contest's deadline`);
      assert.equal(one(alarmOf(event), "TRIGGER"), "-PT15H");
    } else {
      assert.ok(allowedWindows.some((id) => uid.startsWith(`${id}-`)), `${uid} belongs to a confirmed window`);
      assert.equal(one(alarmOf(event), "TRIGGER"), "-PT5M");
      assert.equal(prop(event, "DTSTART").params.TZID, "America/Los_Angeles");
    }
    for (const number of `${words(event, "SUMMARY")}\n${words(event, "DESCRIPTION")}`.match(/\(?\b\d[\d() -]{8,}\d\b/g) || []) {
      assert.ok(shows.includes(number.trim()), `${uid}: ${number} is not a number on the board`);
    }
  }
  for (const win of board.windows.filter((w) => w.confirmed !== true)) {
    assert.ok(!eventsOf(calendar).some((e) => one(e, "UID").startsWith(`${encodeURIComponent(win.id)}-`)), `unconfirmed window ${win.id} is not in the feed`);
  }
});

test("npm run calendar writes the feed once and leaves it alone when nothing changed", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "contest-desk-calendar-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const boardFile = join(folder, "board.json");
  const feedFile = join(folder, "calendar.ics");
  writeFileSync(boardFile, JSON.stringify(seed()));

  const first = writeFeed({ boardFile, feedFile });
  assert.equal(first.changed, true);
  assert.equal(readFileSync(feedFile, "utf8"), buildFeed(seed()).text);
  const bytes = readFileSync(feedFile);
  assert.ok(!bytes.includes(Buffer.from("\n\n")) && !bytes.includes(Buffer.from("\r\r")), "no blank lines on disk");
  assert.equal(bytes.filter((b) => b === 0x0a).length, bytes.filter((b) => b === 0x0d).length, "every LF on disk follows a CR");

  // The next day's run: only the check time is new. Not a byte changes.
  const nextDay = seed();
  nextDay.checked = "2026-12-25T22:05:00-08:00";
  writeFileSync(boardFile, JSON.stringify(nextDay, null, 2));
  const second = writeFeed({ boardFile, feedFile });
  assert.equal(second.changed, false);
  assert.ok(readFileSync(feedFile).equals(bytes));

  // A real change is written.
  nextDay.windows[0].to = "2027-04-06";
  writeFileSync(boardFile, JSON.stringify(nextDay));
  assert.equal(writeFeed({ boardFile, feedFile }).changed, true);
  parseCalendar(readFileSync(feedFile, "utf8"));

  // A board that cannot be read leaves the published feed as it was.
  const good = readFileSync(feedFile);
  writeFileSync(boardFile, "{ not json");
  assert.throws(() => writeFeed({ boardFile, feedFile }));
  writeFileSync(boardFile, JSON.stringify({ phones: {} }));
  assert.throws(() => writeFeed({ boardFile, feedFile }), /not a board/);
  assert.ok(readFileSync(feedFile).equals(good));
});
