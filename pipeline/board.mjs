// The last gate before site/board.json, and how the file is written.
//
// checkBoard() is run on every board the pipeline builds, whatever its facts came from:
// a hand record, a pipeline record or the overlay. If anything here fails, nothing is
// written and the run stops, so the site keeps the last good board.

import { isYmd } from "../site/js/time.js";
import { allowedUrl } from "./http.mjs";
import { findPhones } from "./text.mjs";

const UNSAFE = /[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TEL = /^\+1\d{10}$/; // the same test the page uses before it makes a tel: or sms: link
const METHODS = ["online", "text", "call"];
const isMinute = (n) => Number.isInteger(n) && n >= 0 && n <= 1439;
const isDay = (n) => Number.isInteger(n) && n >= 0 && n <= 6;

/**
 * Every rule the board must keep. Returns a list of problems; empty means the board may be published.
 * `texts` maps a contest id to the station text its facts were read from, for the phone rule.
 */
export function checkBoard(board, overlay, texts = {}) {
  const problems = [];
  const bad = (what) => problems.push(what);
  const stationIds = Object.keys(overlay.stations);
  const link = (url) => typeof url === "string" && /^https:\/\/[^\s"'<>]+$/.test(url) && allowedUrl(url, overlay.hosts);
  const verified = new Set(Object.values(overlay.phones).map((phone) => phone.tel));

  // No string anywhere may carry markup or hidden characters, and none may be enormous.
  const walk = (value, path) => {
    if (typeof value === "string") {
      if (UNSAFE.test(value)) bad(`${path}: markup or hidden characters`);
      if (value.length > 600) bad(`${path}: longer than 600 characters`);
    } else if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${path}[${i}]`));
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`);
  };
  walk(board, "board");

  const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  if (!isObject(board)) return ["the board is not an object"];
  if (!isObject(board.phones)) bad("phones is not an object");
  if (board.version !== 1) bad("version is not 1");
  if (typeof board.checked !== "string" || !Number.isFinite(Date.parse(board.checked))) bad("checked is not a date-time");
  if (!Array.isArray(board.stale) || board.stale.some((id) => !stationIds.includes(id))) bad("stale names something that is not a station");
  if (JSON.stringify(board.phones) !== JSON.stringify(overlay.phones)) bad("phones differ from the verified table in data/overlay.json");
  for (const [id, phone] of Object.entries(board.phones || {})) if (!TEL.test(phone?.tel)) bad(`phones.${id}: tel is not +1 and ten digits`);

  const ids = new Set();
  if (!Array.isArray(board.contests)) bad("contests is not a list");
  if (!Array.isArray(board.windows)) bad("windows is not a list");
  const contests = Array.isArray(board.contests) ? board.contests : [];
  for (const [i, contest] of contests.entries()) {
    if (!isObject(contest)) {
      bad(`contests[${i}] is not an object`);
      continue;
    }
    const at = `contest ${contest.id}`;
    if (!ID.test(contest.id ?? "") || ids.has(contest.id)) bad(`${at}: id is missing, malformed or used twice`);
    ids.add(contest.id);
    if (!["main", "sister"].includes(contest.group)) bad(`${at}: group`);
    for (const key of ["station", "title"]) if (typeof contest[key] !== "string" || !contest[key].trim()) bad(`${at}: ${key} is empty`);
    for (const key of ["prize", "fine", "kind", "track", "todo"]) {
      if (contest[key] !== undefined && contest[key] !== null && (typeof contest[key] !== "string" || !contest[key].trim())) bad(`${at}: ${key}`);
    }
    if (contest.prize === undefined || contest.fine === undefined) bad(`${at}: prize and fine must be present (null when unknown)`);
    if (contest.value !== null && !(Number.isFinite(contest.value) && contest.value > 0)) bad(`${at}: value`);
    if (!Array.isArray(contest.methods) || contest.methods.some((m) => !METHODS.includes(m))) bad(`${at}: methods`);
    if (!Array.isArray(contest.steps) || contest.steps.some((s) => typeof s !== "string" || !s.trim())) bad(`${at}: steps`);
    if (!link(contest.link)) bad(`${at}: link is not an https page on a station's own site`);
    if (contest.rules !== null && !link(contest.rules)) bad(`${at}: rules is not an https file on a station's own site`);
    for (const key of ["opens", "closes"]) if (contest[key] !== null && !isYmd(contest[key])) bad(`${at}: ${key} is not a date`);
    if (contest.opens && contest.closes && contest.closes < contest.opens) bad(`${at}: closes is before opens`);
    if (typeof contest.confirmed !== "boolean") bad(`${at}: confirmed`);
    if (contest.confidence !== (contest.confirmed ? "verified" : "unconfirmed")) bad(`${at}: confidence does not match confirmed`);
    if (contest.names !== undefined) {
      if (!Array.isArray(contest.names) || contest.names.some((n) => !isObject(n) || typeof n.station !== "string" || typeof n.name !== "string" || !link(n.link))) bad(`${at}: names`);
    }
    if (!Array.isArray(contest.sources)) bad(`${at}: sources`);
    for (const source of Array.isArray(contest.sources) ? contest.sources : []) {
      if (!isObject(source) || !Array.isArray(source.fields) || !source.fields.length || !link(source.url)) bad(`${at}: a source has no fields or no station address`);
      else if (source.quote !== null && typeof source.quote !== "string") bad(`${at}: a source quote`);
    }
    // A phone number may be shown only if it is verified or is in the text the contest was read from.
    const known = new Set(findPhones(texts[contest.id] ?? "").map((phone) => phone.tel));
    const shown = [contest.title, contest.kind, contest.prize, contest.fine, ...(Array.isArray(contest.steps) ? contest.steps : [])].filter((s) => typeof s === "string");
    for (const phone of findPhones(shown.join("\n"))) {
      if (!verified.has(phone.tel) && !known.has(phone.tel)) bad(`${at}: shows a phone number (${phone.raw}) that is not verified and not in its source`);
    }
  }

  const windowIds = new Set();
  for (const [i, win] of (Array.isArray(board.windows) ? board.windows : []).entries()) {
    if (!isObject(win)) {
      bad(`windows[${i}] is not an object`);
      continue;
    }
    const at = `window ${win.id}`;
    if (!ID.test(win.id ?? "") || windowIds.has(win.id)) bad(`${at}: id is missing, malformed or used twice`);
    windowIds.add(win.id);
    const contest = contests.find((c) => isObject(c) && c.id === win.contestId);
    if (!contest) bad(`${at}: belongs to no contest`);
    if (!Array.isArray(win.days) || !win.days.length || !win.days.every(isDay)) bad(`${at}: days`);
    if (Array.isArray(win.times)) {
      if (!win.times.length || !win.times.every(isMinute)) bad(`${at}: times`);
      for (const key of ["early", "late"]) if (!(Number.isInteger(win[key]) && win[key] >= 0 && win[key] <= 120)) bad(`${at}: ${key}`);
    } else if (!(isMinute(win.start) && isMinute(win.end) && win.start !== win.end)) {
      // An end earlier than the start is allowed: the page reads it as ending the next day.
      bad(`${at}: needs listed times, or a start and a different end`);
    }
    for (const key of ["from", "to"]) if (win[key] !== null && !isYmd(win[key])) bad(`${at}: ${key} is not a date`);
    if (win.from && win.to && win.to < win.from) bad(`${at}: its last day is before its first`);
    if (!["call", "text"].includes(win.action)) bad(`${at}: action`);
    if (!Array.isArray(win.phones) || win.phones.some((id) => !Object.hasOwn(overlay.phones, id))) bad(`${at}: phones must be ids from the phone table`);
    const phones = Array.isArray(win.phones) ? win.phones : [];
    if (win.action === "text" && phones.some((id) => overlay.phones[id]?.text !== true)) bad(`${at}: a text window points at a number that is not a text line`);
    if (typeof win.confirmed !== "boolean") bad(`${at}: confirmed`);
    // Only a confirmed window is ever live, counted down to, or put in the calendar.
    if (win.confirmed === true && !win.to) bad(`${at}: confirmed with no last day`);
    if (win.confirmed === true && !phones.length) bad(`${at}: confirmed with no number to ${win.action}`);
    if (win.confirmed === true && contest && contest.confirmed !== true) bad(`${at}: confirmed, but its contest is not`);
    for (const key of ["label", "live", "how", "tip"]) if (typeof win[key] !== "string" || !win[key].trim()) bad(`${at}: ${key} is empty`);
  }
  return problems;
}

// ---- writing the file --------------------------------------------------------

// board.json is read by people too, so it is written the way the first one was by hand:
// two-space indents, with short lists and the small objects inside `phones`, `names` and
// `sources` kept on one line.
const ONE_LINE_INSIDE = new Set(["phones", "names", "sources"]);
const flat = (value) => {
  if (Array.isArray(value)) return `[${value.map(flat).join(", ")}]`;
  if (value && typeof value === "object") return `{ ${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${flat(v)}`).join(", ")} }`;
  return JSON.stringify(value);
};
const simple = (value) => value === null || typeof value !== "object";

function write(value, indent, parent) {
  const pad = "  ".repeat(indent);
  if (simple(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    if (value.every(simple)) {
      const line = flat(value);
      // One line when it fits; a list of several sentences gets a line each.
      if (value.length === 1 || value.every((item) => typeof item !== "string") || line.length <= 60) return line;
    }
    const items = value.map((item) => `${pad}  ${ONE_LINE_INSIDE.has(parent) ? flat(item) : write(item, indent + 1, parent)}`);
    return `[\n${items.join(",\n")}\n${pad}]`;
  }
  const keys = Object.keys(value).filter((key) => value[key] !== undefined);
  if (!keys.length) return "{}";
  const items = keys.map((key) => `${pad}  ${JSON.stringify(key)}: ${ONE_LINE_INSIDE.has(parent) ? flat(value[key]) : write(value[key], indent + 1, key)}`);
  return `{\n${items.join(",\n")}\n${pad}}`;
}

/** The board as the text of site/board.json. */
export const formatBoard = (board) => `${write(board, 0, "")}\n`;
