// Calendar text (iCalendar, RFC 5545), written by hand so the desk needs no library.
//
// Two things are built from this file:
//   - the public alert feed, site/calendar.ics, by calendar/build.mjs. Station schedule only.
//   - a one-day calendar file for her own "clear to win again" date, built on her phone
//     by app.js and handed straight to her. That date never goes into the public feed.
//
// Everything here is pure: text in, text out. No clock, no network, no storage.

import { TZ, addDays, isYmd } from "./time.js";

export const PRODID = "-//Contest Desk//Alerts 1.0//EN";
export const FEED_NAME = "Contest Desk";
export const FEED_FILE = "calendar.ics";
export const MAX_OCTETS = 75;

const CRLF = "\r\n";
const pad = (n, width = 2) => String(n).padStart(width, "0");

// ---- text ------------------------------------------------------------------

/** Escape a TEXT value: backslash, semicolon, comma and line breaks (RFC 5545, 3.3.11). */
export function escapeText(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n")
    // Any other control character has no place in a calendar line.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

/** How many octets a character takes in UTF-8. */
function octets(char) {
  const code = char.codePointAt(0);
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}

/**
 * Fold one content line so that no physical line is longer than 75 octets (RFC 5545, 3.1).
 * Octets are counted, not characters, and a character is never cut in half. Continuation
 * lines begin with one space, which counts toward their 75.
 */
export function foldLine(line) {
  const out = [];
  let current = "";
  let size = 0;
  // for...of walks whole code points, so an astral character stays in one piece.
  for (const char of line) {
    const width = octets(char);
    if (size + width > MAX_OCTETS) {
      out.push(current);
      current = " ";
      size = 1;
    }
    current += char;
    size += width;
  }
  out.push(current);
  return out.join(CRLF);
}

/** Content lines to a finished file: folded, CRLF between and after, no blank lines. */
export function toIcs(lines) {
  for (const line of lines) {
    if (/[\r\n]/.test(line)) throw new Error(`A calendar line holds a raw line break: ${JSON.stringify(line.slice(0, 40))}`);
  }
  return lines.filter((line) => line !== "").map(foldLine).join(CRLF) + CRLF;
}

/** An address that can go in a calendar line as it stands: https, nothing that ends a line. */
export function safeUrl(url) {
  return typeof url === "string" && /^https:\/\/[^\s"'<>\\\u0000-\u001f\u007f]+$/.test(url) ? url : null;
}

// ---- dates and times ---------------------------------------------------------

/** "2027-03-12" becomes "20270312". */
export function icsDate(ymd) {
  if (!isYmd(ymd)) throw new Error(`Not a calendar date: ${JSON.stringify(ymd)}`);
  return ymd.replace(/-/g, "");
}

/**
 * A Pacific wall-clock time, as written on the station's page: "20270112T080000".
 * Minutes before the start of the day or past its end roll into the day beside it, so
 * "five minutes before midnight's listed time" still lands on a real date.
 */
export function icsLocal(ymd, minutes) {
  if (!isYmd(ymd)) throw new Error(`Not a calendar date: ${JSON.stringify(ymd)}`);
  if (!Number.isInteger(minutes)) throw new Error(`Not a time of day: ${JSON.stringify(minutes)}`);
  const day = addDays(ymd, Math.floor(minutes / 1440));
  const rest = ((minutes % 1440) + 1440) % 1440;
  return `${icsDate(day)}T${pad(Math.floor(rest / 60))}${pad(rest % 60)}00`;
}

/** An instant in UTC: "20261225T060500Z". */
export function icsUtc(date) {
  const time = date instanceof Date ? date.getTime() : NaN;
  if (!Number.isFinite(time)) throw new Error("Not a valid moment in time");
  const t = new Date(time);
  return `${pad(t.getUTCFullYear(), 4)}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}Z`;
}

/**
 * Pacific time as a calendar reads it. The United States rules in force since 2007:
 * clocks go forward at 2 AM on the second Sunday in March and back at 2 AM on the first
 * Sunday in November. An iPhone knows this zone by name and uses its own tables; the block
 * is here because the standard asks for it and other calendars need it.
 */
export const PACIFIC_VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  `TZID:${TZ}`,
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:-0800",
  "TZOFFSETTO:-0700",
  "TZNAME:PDT",
  "DTSTART:20070311T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:-0700",
  "TZOFFSETTO:-0800",
  "TZNAME:PST",
  "DTSTART:20071104T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
];

// ---- events and calendars ------------------------------------------------------

/** When an alert shows, relative to the start: "-PT5M", "-PT15H", "PT9H". */
const ALERT = /^-?PT\d+[HM]$/;

/**
 * One event, as content lines.
 *
 *   { uid, stamp: Date, summary, description, url,
 *     allDay: "YYYY-MM-DD"                       an all-day event on that day, or
 *     start: { ymd, minutes }, end: { ymd, minutes }   Pacific wall-clock times
 *     alert: "-PT5M"                             when the alert shows, relative to the start }
 *
 * Every event carries one display alert. An alert only puts words on her screen. Events
 * are marked as not taking up her time: they are things to know about, not appointments.
 */
export function eventLines(event) {
  if (typeof event.uid !== "string" || !event.uid || /[\s\\;,:"\u0000-\u001f\u007f]/.test(event.uid)) throw new Error(`Not a usable event id: ${JSON.stringify(event.uid)}`);
  if (!event.summary) throw new Error(`Event ${event.uid} has no title`);
  if (!ALERT.test(event.alert || "")) throw new Error(`Event ${event.uid} has no usable alert time`);
  const lines = ["BEGIN:VEVENT", `UID:${event.uid}`, `DTSTAMP:${icsUtc(event.stamp)}`];
  if (event.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${icsDate(event.allDay)}`);
    // The end of an all-day event is the day after, and is not part of it.
    lines.push(`DTEND;VALUE=DATE:${icsDate(addDays(event.allDay, 1))}`);
  } else {
    const start = icsLocal(event.start.ymd, event.start.minutes);
    const end = icsLocal(event.end.ymd, event.end.minutes);
    if (end <= start) throw new Error(`Event ${event.uid} ends before it starts`);
    lines.push(`DTSTART;TZID=${TZ}:${start}`);
    lines.push(`DTEND;TZID=${TZ}:${end}`);
  }
  lines.push(`SUMMARY:${escapeText(event.summary)}`);
  if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
  const url = safeUrl(event.url);
  if (url) lines.push(`URL:${url}`);
  lines.push(
    "TRANSP:TRANSPARENT",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeText(event.summary)}`,
    `TRIGGER:${event.alert}`,
    "END:VALARM",
    "END:VEVENT",
  );
  return lines;
}

/**
 * A whole calendar file.
 *   { events: [event], name, description, refresh: "PT12H" }
 * `name`, `description` and `refresh` are for a feed she subscribes to; a one-off file
 * leaves them out. The Pacific time zone block is written only when an event needs it,
 * and always in a feed.
 */
export function calendarText({ events, name, description, refresh }) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:${PRODID}`, "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  if (name) lines.push(`X-WR-CALNAME:${escapeText(name)}`);
  if (description) lines.push(`X-WR-CALDESC:${escapeText(description)}`);
  if (name) lines.push(`X-WR-TIMEZONE:${TZ}`);
  if (refresh) {
    if (!/^P(T\d+[HM]|\d+[DW])$/.test(refresh)) throw new Error(`Not a refresh interval: ${JSON.stringify(refresh)}`);
    lines.push(`REFRESH-INTERVAL;VALUE=DURATION:${refresh}`, `X-PUBLISHED-TTL:${refresh}`);
  }
  if (name || events.some((event) => !event.allDay)) lines.push(...PACIFIC_VTIMEZONE);
  const seen = new Set();
  for (const event of events) {
    if (seen.has(event.uid)) throw new Error(`Two events share the id ${event.uid}`);
    seen.add(event.uid);
    lines.push(...eventLines(event));
  }
  lines.push("END:VCALENDAR");
  return toIcs(lines);
}

// ---- her own date, built on her phone ---------------------------------------------

// These words are all the file says. They name no prize, no amount and no station.
const HOLDS = {
  prizes: {
    file: "clear",
    summary: "Clear to win again",
    description: "By the desk's count, the wait after your last win ends today. A station can also waive a wait. This day came from your own wins list, on your phone.",
  },
  cash: {
    file: "cash-clear",
    summary: "Cash contest: clear again",
    description: "By the desk's count, the cash contest's 60-day rule stops holding you today. This day came from your own wins list, on your phone.",
  },
};

export const HOLD_ALERT = "PT9H"; // 9 AM on the day itself
export const HOLD_TYPE = "text/calendar";

const holdKind = (kind) => {
  if (!Object.hasOwn(HOLDS, kind)) throw new Error(`Not a kind of hold: ${JSON.stringify(kind)}`);
  return HOLDS[kind];
};

/** The file name she sees in the share sheet or in Files. */
export function holdFileName(until, kind = "prizes") {
  if (!isYmd(until)) throw new Error(`Not a calendar date: ${JSON.stringify(until)}`);
  return `contest-desk-${holdKind(kind).file}-${until}.ics`;
}

/** The title of her one-day event. */
export function holdTitle(kind = "prizes") {
  return holdKind(kind).summary;
}

/**
 * A calendar file holding one all-day event: the day she is clear to win again.
 *   until  the clear date, "YYYY-MM-DD", exactly as Today shows it
 *   kind   "prizes" for the prize wait, "cash" for the cash contest's 60-day rule
 *   now    the moment the file is made (a Date), for the file's time stamp
 * It holds the date and the words above, and nothing else: no prize, no value, no station,
 * no address. The event's id depends only on the kind and the date, so adding the same
 * file twice does not make two events.
 */
export function holdCalendar({ until, kind = "prizes", now }) {
  const hold = holdKind(kind);
  return calendarText({
    events: [{
      uid: `${hold.file}-${icsDate(until)}@contest-desk`,
      stamp: now,
      allDay: until,
      summary: hold.summary,
      description: hold.description,
      alert: HOLD_ALERT,
    }],
  });
}

// ---- the feed's address -------------------------------------------------------------

/**
 * Where the feed lives, worked out from the page's own address so a copy of the desk
 * on another host points at its own feed:
 *   { webcal: "webcal://host/path/calendar.ics", plain: "https://host/path/calendar.ics" }
 * The query and the fragment of the page's address are dropped, so nothing personal a
 * link may carry can end up in the feed's address.
 */
export function feedAddresses(pageUrl) {
  const feed = new URL(FEED_FILE, pageUrl);
  feed.search = "";
  feed.hash = "";
  feed.username = "";
  feed.password = "";
  return { webcal: `webcal://${feed.host}${feed.pathname}`, plain: feed.href };
}
