// The desk itself: reads the board, reads her wins from this phone, and draws the page.
//
// It helps her. It never enters for her. The only things this file can do with a station's
// number are show it, copy it, open the dialer (tel:) and open a blank message (sms:).

import {
  addDays, daysBetween, greeting, keepRuns, pacificParts, previewMoment, sayDay, sayInstant, sayMonthShort,
  sayShortDay, sayTime, sayWeekdayShort, splitSpan,
} from "./time.js";
import { GROUP_STATIONS, cashRule, clearDate, hasValue, isUndated, sortWins, standing, tierFor, waitOver, yearTotal } from "./rules.js";
import { FALLBACK_PHONES, agenda, cleanBoard, contestStatus, isConfirmed, isRange, liveNow, nextUp, onAirThrough, sayDays, sayTimes } from "./windows.js";
import { FIRST_YEAR, KEY, acceptStarter, cleanWin, createStore, exportWins, importWins, newId, readStarter, readWin } from "./store.js";
import { HOLD_TYPE, feedAddresses, holdCalendar, holdFileName } from "./ics.js";

const STALE_AFTER_DAYS = 3;
const REFRESH_AFTER_MS = 10 * 60 * 1000;

// Shown only if the board has never loaded on this phone. Numbers are from the verified list.
const FALLBACK_BOARD = {
  checked: null,
  stale: [],
  phones: FALLBACK_PHONES,
  contests: [],
  windows: [],
  skipped: 0,
};

const STATION_NAMES = { now: "Now 100.5", knci: "New Country 105.1", mix: "Mix 96", other: "Another station" };

// ---- small helpers -------------------------------------------------------

const $ = (id) => document.getElementById(id);
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);
const safeUrl = (url) => (typeof url === "string" && /^https:\/\/[^\s"'<>]+$/.test(url) ? url : null);
const safeTel = (tel) => (typeof tel === "string" && /^\+1\d{10}$/.test(tel) ? tel : null);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function money(value) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** A link to a station's own page. `label` is its full name for a screen reader, when the words alone repeat down the page. */
function extLink(url, text, className = "", label = "") {
  const href = safeUrl(url);
  if (!href) return "";
  return `<a class="${className}" href="${esc(href)}"${label ? ` aria-label="${esc(label)}"` : ""} target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
}

/**
 * Keep every phone number, clock time and "90-day" in what was just drawn on one line.
 * The words do not change. Each run is moved, as text, into a span of its own, so nothing
 * the board says is ever read as markup.
 */
function keepTogether(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const parent = node.parentElement;
    if (!parent || parent.closest(".nb, #winform, #countdown, noscript")) continue;
    const parts = keepRuns(node.data);
    if (!parts.some((part) => part.keep)) continue;
    node.replaceWith(...parts.map((part) => {
      if (!part.keep) return document.createTextNode(part.text);
      const span = document.createElement("span");
      span.className = "nb";
      span.textContent = part.text;
      return span;
    }));
  }
}

/** "+19168661005" becomes ["916", "866-1005"], for setting the number large on two lines. */
function numberLines(tel) {
  const d = tel.slice(2);
  return [d.slice(0, 3), `${d.slice(3, 6)}-${d.slice(6)}`];
}

const spokenDigits = (tel) => {
  const d = tel.slice(2);
  return [d.slice(0, 3), d.slice(3, 6), d.slice(6)].map((part) => part.split("").join(" ")).join(", ");
};

const TOLL_FREE = ["800", "833", "844", "855", "866", "877", "888"];

/**
 * "+19168661005" becomes "(916) 866-1005", and a toll-free number "1-800-850-1051".
 * The number she reads, copies and dials by hand is always written out from the number
 * the Call button dials, so the two can never disagree.
 */
function sayNumber(tel) {
  const d = tel.slice(2);
  const area = d.slice(0, 3);
  const rest = `${d.slice(3, 6)}-${d.slice(6)}`;
  return TOLL_FREE.includes(area) ? `1-${area}-${rest}` : `(${area}) ${rest}`;
}

// ---- state ---------------------------------------------------------------

let storage = null;
try {
  storage = window.localStorage;
} catch (error) {
  storage = null;
}
const store = createStore(storage);
const state = store.state;

// The board is kept in storage as it arrived, and drawn from a copy with anything the page
// could trip over left out (see cleanBoard).
const savedBoard = cleanBoard(state.board);
let board = savedBoard || FALLBACK_BOARD;
let boardSource = savedBoard ? "saved" : "loading"; // "live" | "saved" | "loading" | "none"
let lastFetch = 0;

const ui = {
  form: null, // null | { id: "new" | winId, yearOnly: boolean }
  armed: null, // id of a win whose Remove has been tapped once
  armedTimer: 0,
  winsNote: "",
  holdNote: "", // what happened after "Add ... to my calendar"
  holdFor: "", // which offer that note belongs to, as "kind:date"
  key: "",
  notices: null, // the notices as last written, so they are only written again when they change
  focusAfter: null, // id of the element to move focus to after the next draw
  countdownTarget: null,
  shareFailed: false, // the share sheet refused once, so "Send it to my computer" emails instead
  noticesAfter: null, // the notice drawn below Today while a window is live, as last written
  backupNote: "", // what happened after Copy my list, Save a copy or Bring back a copy
  onAir: null, // id of the window that was live at the last draw, "" for none, null before the first
  onAirAction: "",
  // The saved list could not be read this time, so an empty list is not an answer. It stays
  // so until she adds a win or brings back a copy.
  lost: store.damaged,
};

// A preview clock, for looking at the desk as it will be at another moment:
//   ?at=2027-01-12T08:00:00-08:00
// A value that is not a usable moment is ignored, and the desk shows now.
const previewAt = (() => {
  const time = previewMoment(new URLSearchParams(location.search).get("at"));
  return time === null ? null : time - Date.now();
})();
const nowDate = () => new Date(Date.now() + (previewAt ?? 0));

function save() {
  const ok = store.save();
  if (!ok) renderNotices(pacificParts(nowDate()));
  return ok;
}

/** What to add to a note when a change could not be saved. */
const notKept = () => (store.newer
  ? " This copy of the desk is older than your list, so the change will not be kept. Close the desk and open it again."
  : " This phone is not saving right now, so it will not be kept.");

/**
 * Take in what another tab has saved, before this one changes or saves anything.
 * Each tab holds its own copy of the list and a save writes the whole of it, so a tab
 * that skipped this would put its old copy back over a win added in the other one.
 * Returns true when something changed and the page needs drawing again.
 */
function takeIn() {
  if (!store.sync()) return false;
  // A win being edited or armed for removal here may have been removed over there.
  const has = (id) => state.wins.some((win) => win.id === id);
  if (ui.form && ui.form.id !== "new" && !has(ui.form.id)) {
    ui.form = null;
    ui.winsNote = "That win was removed in another tab.";
  }
  if (ui.armed && !has(ui.armed)) ui.armed = null;
  return true;
}

/**
 * Draw the page, and say whether it worked. A board the desk cannot draw must never leave
 * her with a blank page, so the callers fall back to a board that can be drawn.
 */
function draw(force = false) {
  try {
    renderAll(force);
    return true;
  } catch (error) {
    return false;
  }
}

const say = (text) => {
  const region = $("say");
  region.textContent = "";
  setTimeout(() => {
    region.textContent = text;
  }, 30);
};

// ---- the board -----------------------------------------------------------

async function loadBoard() {
  lastFetch = Date.now();
  try {
    const response = await fetch(`board.json?t=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`board ${response.status}`);
    const raw = await response.json();
    const fresh = cleanBoard(raw);
    if (!fresh) throw new Error("board shape");
    // Another tab may have saved a win while this was on its way.
    takeIn();
    const before = board;
    board = fresh;
    // The service worker answers with its saved copy when the network is down.
    boardSource = response.headers.get("x-desk-source") === "saved" ? "saved" : "live";
    // The new board is drawn before it is saved. One that cannot be drawn is never kept,
    // so it cannot come back from storage the next time she opens the desk.
    if (!draw(true)) {
      board = before;
      throw new Error("board draw");
    }
    state.board = raw;
    state.boardSavedAt = new Date().toISOString();
    save();
    return;
  } catch (error) {
    const saved = cleanBoard(state.board);
    if (saved) {
      board = saved;
      boardSource = "saved";
    } else {
      boardSource = board === FALLBACK_BOARD ? "none" : "saved";
    }
  }
  if (!draw(true) && board !== FALLBACK_BOARD) {
    // Not even the saved board can be drawn. Let it go; the station's number is still right.
    board = FALLBACK_BOARD;
    boardSource = "none";
    state.board = null;
    draw(true);
  }
}

function checkedInfo(p) {
  const time = board.checked ? Date.parse(board.checked) : NaN;
  if (!Number.isFinite(time)) return { known: false, old: true };
  const checked = new Date(time);
  const ageDays = (nowDate() - checked) / 86400000;
  return { known: true, words: sayInstant(checked), old: ageDays > STALE_AFTER_DAYS, ymd: pacificParts(checked).ymd, year: p.y };
}

function checkedLine(p) {
  const info = checkedInfo(p);
  if (!info.known) return "The contests have not loaded yet.";
  return `Contests last checked ${info.words}.`;
}

// ---- notices -------------------------------------------------------------

function renderNotices(p) {
  const notes = [];
  // While a window is live nothing but what she must know sits above the numbers.
  const after = [];
  const below = $("notices-after");
  const live = Boolean(below) && liveNow(board.windows, p).length > 0;
  if (previewAt !== null) {
    notes.push(`<p class="notice"><strong>Preview.</strong> Showing the desk as of ${esc(sayInstant(nowDate()))}, Pacific time.</p>`);
  }
  const info = checkedInfo(p);
  if (boardSource === "none") {
    notes.push('<p class="notice"><strong>The contest board could not load.</strong> The station numbers below are still right. Try again when you have a signal.</p>');
  } else if (boardSource !== "loading" && info.old) {
    notes.push(`<p class="notice"><strong>These contests may be out of date.</strong> They were last checked ${esc(info.known ? info.words : "some time ago")}. Check the station's page before you count on a time.</p>`);
  }
  const stale = Array.isArray(board.stale) ? board.stale.map((id) => board.phones?.[id]?.name || STATION_NAMES[id]).filter(Boolean) : [];
  if (stale.length) {
    notes.push(`<p class="notice"><strong>${esc(stale.join(" and "))} could not be checked last time.</strong> What you see for ${stale.length === 1 ? "it" : "them"} is from an earlier check.</p>`);
  }
  if (board.skipped) {
    notes.push('<p class="notice"><strong>Part of the contest board could not be read.</strong> The rest is shown as usual. If something seems to be missing, the station\'s own page has it.</p>');
  }
  if (store.damaged) {
    notes.push('<p class="notice"><strong>Your saved list could not be read.</strong> A copy of it was kept on this phone, and the desk has started a new list. If you saved a copy, Bring back a copy returns your wins. <a href="#wins" data-jump="wins">Go to your wins</a></p>');
  }
  if (store.newer) {
    notes.push('<p class="notice"><strong>This copy of the desk is older than your list.</strong> Your wins are safe and shown below, but nothing you change here will be kept. Close the desk and open it again to get the new one.</p>');
  } else if (!store.persistent) {
    notes.push('<p class="notice"><strong>This phone is not saving for the desk right now.</strong> Everything still works, but wins you add will be gone when you close the page. Private browsing is the usual cause.</p>');
  } else if (inSafariTab()) {
    (live ? after : notes).push('<p class="notice"><strong>First, put this page on your Home Screen.</strong> Your wins list is only kept safe there. <a href="#setup" data-jump="setup">Show me how</a></p>');
  } else if (inMacSafari() && state.wins.length) {
    notes.push('<p class="notice"><strong>Safari can clear a saved list after a week without a visit.</strong> Your phone keeps its own list. To keep this one too, use Save a copy now and then. <a href="#wins" data-jump="wins">Go to your wins</a></p>');
  }
  // Written only when the words change. The notices are a live region, and a screen reader
  // would read them out again every time they were put back.
  const html = notes.join("");
  if (html !== ui.notices) {
    ui.notices = html;
    $("notices").innerHTML = html;
    keepTogether($("notices"));
  }
  const afterHtml = after.join("");
  if (below && afterHtml !== ui.noticesAfter) {
    ui.noticesAfter = afterHtml;
    below.innerHTML = afterHtml;
  }
}

// ---- 1. Today ------------------------------------------------------------

/** "March 10", or "March 10, 2027" when the year is not this one: a day without its weekday. */
const sayDate = (ymd, p) => sayDay(ymd, p.y).replace(/^\w+, /, "");

/** "90-day", "6-month": a wait as one word, for "a 90-day wait". */
const waitWord = (tier) => tier.words.replace(" ", "-").replace(/s$/, "");

const hasCashContest = () => board.contests.some((c) => c.id === "cash");

function statusParts(p) {
  const wins = state.wins;
  const both = standing(wins, p.ymd, hasCashContest());
  const result = both.prizes;
  // A win keeps the answer open for want of a value, or for want of a date (see rules.js).
  const first = result.unknown[0];
  const needsDate = Boolean(first) && result.undated.includes(first);
  if (result.state === "hold") {
    const started = result.win;
    const lacking = result.undated.length === result.unknown.length ? "a date" : result.undated.length ? "a value or a date" : "a value";
    const more = result.unknown.length
      ? ` ${result.unknown.length === 1 ? "Another win still needs" : "Other wins still need"} ${lacking}, so this could be later.`
      : "";
    return {
      state: "hold",
      head: `On hold until ${sayDate(result.until, p)}.`,
      note: `${plural(result.daysLeft, "day")} to go. ${esc(started.prize)} started a ${waitWord(result.tier)} wait at all three stations.${more} The station has the last word and may shorten a wait.`,
      action: first ? { win: first, date: needsDate } : null,
      offer: { kind: "prizes", until: result.until },
      until: both.until,
    };
  }
  if (both.headline === "hold-at-least") {
    // No value yet, but every wait in the table is at least the shortest one.
    return {
      state: "hold",
      head: `On hold until at least ${sayDate(both.atLeast, p)}.`,
      note: "Add the prize value and the desk can give you the exact date.",
      action: { win: first, date: false },
      until: both.until,
      atLeast: both.atLeast,
    };
  }
  if (result.state === "needs-value") {
    const extra = result.unknown.length > 1 ? ` and ${plural(result.unknown.length - 1, "other win")}` : "";
    return {
      state: "needs-value",
      head: needsDate ? "Add a date." : "Add a prize value.",
      note: `The desk needs a ${needsDate ? "date" : "value"} for ${esc(first.prize)}${extra} before it can say when you are clear to win again.`,
      action: { win: first, date: needsDate },
      until: both.until,
    };
  }
  if (both.headline === "cash-hold") {
    // No prize wait holds her, but the cash contest's own rule does. That contest is the
    // one with times on the air, so Today must not open with "Clear to win."
    return {
      state: "hold",
      cashOnly: true,
      head: `On hold for the cash contest until ${sayDay(both.cash.until, p.y)}.`,
      note: cashWhy(both.cash),
      action: null,
      offer: { kind: "cash", until: both.cash.until },
      until: both.until,
    };
  }
  if (ui.lost) {
    // The list that was lost may have held a wait. The desk does not answer for it.
    return {
      state: "needs-value",
      head: "The desk cannot tell right now.",
      note: "Your saved list could not be read, so the desk does not know your waits. Bring back a copy, or add your wins again.",
      action: null,
      until: null,
    };
  }
  return {
    state: "clear",
    head: "Clear to win.",
    note: wins.length ? "Nothing in your wins list is holding you back." : emptyListNote(),
    action: null,
    until: null,
  };
}

/**
 * What Today says under "Clear to win." when no win is logged. The copy on her iPhone's
 * Home Screen is where her list lives, so there an empty list means what it says. Anywhere
 * else (a browser tab, a computer) the list may simply be somewhere else, and the desk
 * must not let an empty copy sound like an answer.
 */
function emptyListNote() {
  if (onHomeScreen()) return "You have no wins listed, so nothing is making you wait.";
  // Safari on the phone itself: the other copy is the one on her Home Screen.
  if (inSafariTab()) return "You have no wins listed here, so nothing is making you wait. If you keep your wins under the Home Screen icon, open Contest Desk from there.";
  return `No wins are listed on this ${onComputer() ? "computer" : "device"}. If your list is on your phone, the phone is the one to trust.`;
}

/** The cash contest's 60-day rule, when it is holding her: { until, total }, or null. */
function cashHold(p) {
  if (!hasCashContest()) return null;
  const result = cashRule(state.wins, p.ymd);
  return result.state === "hold" ? result : null;
}

/** Why the cash rule holds her, in one sentence. Already safe to put in the page. */
const cashWhy = (result) => `You have logged ${esc(money(result.total))} from these three stations in the last 60 days, and the cash contest is closed to anyone at $600 or more.`;

function cashLine(p, { offer = false } = {}) {
  const result = cashHold(p);
  if (!result) return "";
  return `<p class="cash-hold"><strong>Cash contest: on hold until ${esc(sayDay(result.until, p.y))}.</strong> ${cashWhy(result)}</p>${offer ? holdOffer("cash", result.until, p) : ""}`;
}

// ---- her clear date, as a calendar file made on this phone -----------------
//
// The day she can win again comes from her own wins, so it is never in the public feed.
// Today offers it as a one-day calendar file instead. The file is built here, holds the
// date and a few plain words, and goes straight from this page to her phone's calendar.
// Nothing is fetched and nothing is sent.

/** The quiet button under an on-hold sentence. `kind` is "prizes" or "cash". */
function holdOffer(kind, until, p) {
  const day = sayDate(until, p);
  return `<p class="status-action"><button type="button" class="link" data-hold="${esc(kind)}" data-until="${esc(until)}">Add ${esc(day)} to my calendar</button></p>`;
}

/** True on a computer: something with a mouse or trackpad and no touch screen to speak of. */
const onComputer = () => {
  try {
    return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  } catch (error) {
    return false;
  }
};

/** What happened after one of the three Keep a copy buttons, said right under them and brought into view. */
function showBackupNote(text) {
  ui.backupNote = text;
  const note = $("backup-note");
  if (!note) return;
  note.textContent = text;
  if (text) note.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
}

/** True in the copy of the desk opened from her iPhone's Home Screen. */
const onHomeScreen = () => window.navigator.standalone === true;

// Safari may clear what a site has saved after a week without a visit. A copy opened from
// the Home Screen (or, on a Mac, from the Dock) is not held to that, so those two say nothing.

const userAgent = () => String(window.navigator.userAgent || "");
/** An iPhone or iPad. An iPad calls itself a Mac, but a Mac has no touch screen. */
const onApplePhone = () => /iPhone|iPad|iPod/.test(userAgent()) || (/Macintosh/.test(userAgent()) && window.navigator.maxTouchPoints > 1);
/** True in a browser tab on an iPhone or iPad, where the Home Screen copy is the safe one. */
const inSafariTab = () => window.navigator.standalone === false && onApplePhone();
/** True in Safari on a Mac, where the same week applies and there is no Home Screen. */
const inMacSafari = () => window.navigator.standalone !== true && !onApplePhone()
  && /Macintosh/.test(userAgent()) && /Safari\//.test(userAgent()) && !/Chrom|Edg\/|OPR\/|Firefox/.test(userAgent());

/**
 * Hand her the calendar file, and return the words to show under the button.
 * This runs inside her tap, with nothing awaited first, so the phone treats what
 * follows as something she asked for.
 */
function offerHold(kind, until) {
  let text;
  let name;
  try {
    text = holdCalendar({ until, kind, now: nowDate() });
    name = holdFileName(until, kind);
  } catch (error) {
    return "";
  }
  const day = sayDay(until, pacificParts(nowDate()).y);
  if (onHomeScreen()) {
    // Opened from the Home Screen, an iPhone has no way back from a file it is shown,
    // short of closing the desk. The share sheet is the one safe way to hand a file over.
    let file = null;
    try {
      file = new File([text], name, { type: HOLD_TYPE });
    } catch (error) {
      file = null;
    }
    let canShare = false;
    try {
      canShare = Boolean(file && navigator.canShare && navigator.canShare({ files: [file] }));
    } catch (error) {
      canShare = false;
    }
    if (!canShare) return `This copy of the desk cannot hand a file to your calendar. Add ${day} by hand instead.`;
    navigator.share({ files: [file] }).catch((error) => {
      if (error && error.name === "AbortError") return;
      showHoldNote(`The file could not be handed over. Add ${day} to your calendar by hand instead.`);
    });
    return "If Calendar is not in the list, choose Save to Files, then open the file there and tap Add to Calendar.";
  }
  // In Safari or any other browser tab: a link to the file itself, written out in full
  // in the link, so there is nothing to fetch. Safari offers to add it to her calendar.
  const link = document.createElement("a");
  link.href = `data:${HOLD_TYPE};charset=utf-8,${encodeURIComponent(text)}`;
  link.download = name;
  link.rel = "noopener";
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  return `A calendar file for ${day} is ready. Open it and tap Add to Calendar. If nothing happened, add the day by hand.`;
}

/** The words under the offer. The note is a live region, so a screen reader hears them too. */
function showHoldNote(text) {
  ui.holdNote = text;
  const note = $("hold-note");
  if (note) note.textContent = text;
}

function todoLine(p) {
  const items = [];
  for (const contest of board.contests) {
    if (!contest.track || !contest.todo || state.checks[contest.id]) continue;
    const status = contestStatus(contest, p.ymd);
    if (status.state !== "open" && status.state !== "closes") continue;
    const closes = status.state === "closes" ? ` Entries close <span class="nb">${esc(sayDay(status.date, p.y))}.</span>` : "";
    items.push(`<p class="todo">Still to do: <a href="#c-${esc(contest.id)}" data-jump="c-${esc(contest.id)}">see how to ${esc(contest.todo.charAt(0).toLowerCase() + contest.todo.slice(1))}</a>.${closes}</p>`);
  }
  return items.join("");
}

function countdownGroups(target) {
  const span = splitSpan(target - nowDate());
  return span.days > 0
    ? [[span.days, span.days === 1 ? "day" : "days"], [span.hours, "hr"], [span.minutes, "min"]]
    : span.hours > 0
      ? [[span.hours, "hr"], [span.minutes, "min"], [span.seconds, "sec"]]
      : [[span.minutes, "min"], [span.seconds, "sec"]];
}

function countdownHtml(target) {
  return countdownGroups(target).map(([n, unit]) => `<span class="count"><span class="count-n">${n}</span><span class="count-u">${unit}</span></span>`).join("");
}

function phoneBlock(id, { label, big = false, textToo = false }) {
  const phone = board.phones[id];
  const tel = phone && safeTel(phone.tel);
  if (!tel) return "";
  const lines = numberLines(tel);
  const shown = sayNumber(tel);
  // The Call button says which station it calls. Text and Copy say so to a screen reader.
  const actions = [`<a class="btn" href="tel:${tel}" aria-label="Call ${esc(phone.name)}">Call ${esc(phone.name)}</a>`];
  if (textToo && phone.text) actions.push(`<a class="btn btn-quiet" href="sms:${tel}" aria-label="Text ${esc(phone.name)}">Text</a>`);
  actions.push(`<button type="button" class="btn btn-quiet" data-copy="${esc(shown)}" aria-label="Copy number for ${esc(phone.name)}">Copy number</button>`);
  return `
    <div class="phone${big ? " phone-big" : ""}">
      <p class="phone-label">${esc(label)}</p>
      <p class="sr">${esc(spokenDigits(tel))}</p>
      <p class="phone-number" aria-hidden="true"><span>${lines[0]}</span> <span>${lines[1]}</span></p>
      <div class="actions">${actions.join("")}</div>
      <p class="phone-plain">By hand: ${esc(shown)}</p>
    </div>`;
}

/**
 * One station in the live band when a call window lists several: a Call button that names
 * the station, then the number as text with its Copy button.
 */
function liveCall(id, textToo) {
  const phone = board.phones[id];
  const tel = phone && safeTel(phone.tel);
  if (!tel) return "";
  const shown = sayNumber(tel);
  const text = textToo && phone.text ? `<a class="btn btn-quiet live-call-btn" href="sms:${tel}">Text ${esc(phone.name)}</a>` : "";
  return `
    <div class="live-call">
      <a class="btn live-call-btn" href="tel:${tel}" aria-label="Call ${esc(phone.name)}">Call ${esc(phone.name)}</a>${text}
      <p class="live-call-line"><span class="live-call-number">${esc(shown)}</span> <button type="button" class="link" data-copy="${esc(shown)}" aria-label="Copy number for ${esc(phone.name)}">Copy number</button></p>
    </div>`;
}

/** The first sentence of a live window's words, and the rest. */
function liveWords(win) {
  const text = String(win.live || win.how || win.label);
  const cut = text.indexOf(". ");
  return { head: cut > 0 ? text.slice(0, cut + 1) : text, rest: cut > 0 ? text.slice(cut + 2) : "" };
}

/** Going on the air, and coming off it, is said once to a screen reader. Never on a tick. */
function announceAir(live) {
  const now = live.length ? live[0].window : null;
  const id = now ? String(now.id) : "";
  if (ui.onAir !== null && id !== ui.onAir) {
    if (now) say(`On the air now. ${liveWords(now).head}`);
    else say(ui.onAirAction === "text" ? "The time to text has ended." : "The call has ended.");
  }
  ui.onAir = id;
  ui.onAirAction = now ? now.action : "";
}

/** True for the seconds before the first board ever arrives on this phone. */
const firstLoad = () => board === FALLBACK_BOARD && boardSource === "loading";

/** "On Now 100.5, New Country 105.1 and Mix 96": the stations a window itself lists, or nothing. */
function nextWhere(win) {
  const names = win.phones.map((id) => board.phones[id]?.name).filter(Boolean);
  if (!names.length) return "";
  const words = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `<p class="next-where">On ${esc(words)}</p>`;
}

function renderToday(p) {
  const live = liveNow(board.windows, p);
  const next = nextUp(board.windows, p);
  const status = statusParts(p);
  const section = $("today");
  section.classList.toggle("is-live", live.length > 0);
  section.dataset.state = status.state;
  $("dateline").textContent = sayDay(p.ymd);

  const action = status.action
    ? `<p class="status-action"><button type="button" class="btn" data-edit="${esc(status.action.win.id)}"${status.action.date ? ' data-need="date"' : ""}>${status.action.date ? "Add the date" : "Add the value"}</button></p>`
    : "";
  // Her clear date as a calendar file, offered in the calm state only. A live window is for the call.
  const offer = status.offer ? holdOffer(status.offer.kind, status.offer.until, p) : "";
  // When the cash rule is the headline, its sentence is already there and is not said twice.
  const cash = status.cashOnly ? null : cashHold(p);
  const offered = [status.offer ? `${status.offer.kind}:${status.offer.until}` : "", cash ? `cash:${cash.until}` : ""].filter(Boolean);
  // A note about a day that is no longer on offer (she edited a win) is dropped.
  if (!offered.includes(ui.holdFor)) {
    ui.holdNote = "";
    ui.holdFor = "";
  }
  const holdNote = offered.length ? `<p class="hold-note" id="hold-note" role="status">${esc(ui.holdNote)}</p>` : "";

  // Markup only: the words are unchanged, "until [date]" is wrapped so it can sit on its own line.
  const headHtml = esc(status.head).replace(/^(On hold(?: for the cash contest)?) until (.+)$/, '$1 <span class="status-until">until <span class="nb">$2</span></span>');

  const nextHtml = next
    ? `<div class="next">
        <h2 class="label">Next to listen for</h2>
        <p class="next-what">${esc(next.window.label)}</p>
        ${nextWhere(next.window)}
        <p class="next-when">${esc(sayDay(next.ymd, p.y))}, <span class="nb">${isRange(next.window) ? "" : "about "}${esc(sayTime(next.at))}</span></p>
        <p class="countdown" id="countdown" role="timer" aria-label="Time until then">${countdownHtml(next.instant)}</p>
        ${next.window.tip ? `<p class="next-tip">${esc(next.window.tip)}</p>` : ""}
        <p class="next-more"><a href="#c-${esc(next.window.contestId)}" data-jump="c-${esc(next.window.contestId)}">How this one works</a></p>
      </div>`
    : `<div class="next">
        <h2 class="label">Next to listen for</h2>
        <p class="next-when">${boardSource === "none"
    ? "The desk cannot tell what is on right now. The station numbers below are still right."
    : firstLoad()
      ? "Loading the contests."
      : "Nothing with a confirmed time is on the board. The contest board below shows what is open."}</p>
      </div>`;

  let html;
  if (live.length) {
    const blocks = live.map((item, index) => {
      // Only the first live window carries the page's one h1.
      const headTag = index === 0 ? "h1" : "h2";
      const win = item.window;
      const { head, rest } = liveWords(win);
      const several = win.phones.length > 1;
      const phones = several
        ? win.phones.map((id) => liveCall(id, win.action === "text")).join("")
        : win.phones.map((id) => phoneBlock(id, {
          label: `${board.phones[id]?.name || "Station"} ${win.action === "text" ? "text line" : "line"}`,
          big: true,
          textToo: win.action === "text",
        })).join("");
      // On a hold she may decide not to call. The desk works from her own notes, and the
      // station decides, so the first thing under the headline says to call anyway.
      const held = status.until ? sayDate(status.until, p) : status.atLeast ? `at least ${sayDate(status.atLeast, p)}` : "";
      const hold = index === 0 && held
        ? `<p class="live-hold">You are on hold until ${esc(held)}. ${win.action === "call" ? "If you hear your name, call anyway. " : ""}The station has the last word.</p>`
        : "";
      const stays = `This screen stays up until about ${esc(sayTime(item.end))}.`;
      const how = win.action === "text"
        ? `${stays} Text opens a blank message. You type the keyword and send it yourself.`
        : `${several ? "Your time to call starts when your name is read. " : ""}${stays} ${onComputer() ? "On a computer, dial the number on your phone." : "Call gets the number ready on your phone. You make the call yourself."}`;
      return `
        <p class="label label-live"><span class="live-mark" aria-hidden="true"></span>On the air now</p>
        <${headTag}${index === 0 ? ' id="today-head"' : ""} class="status live-head">${esc(head)}</${headTag}>
        ${rest ? `<p class="live-rest">${esc(rest)}</p>` : ""}
        ${hold}
        <div class="live-phones${several ? " live-calls" : ""}">${phones}</div>
        <p class="live-until">${how}</p>
        <p class="next-more"><a href="#c-${esc(win.contestId)}" data-jump="c-${esc(win.contestId)}">How this one works</a></p>`;
    }).join('<hr class="rule">');
    html = `
      <div class="live">${blocks}</div>
      <div class="status-aside">
        <p class="status-small"><strong>${esc(status.head)}</strong> ${status.note}</p>
        ${action}
        ${status.cashOnly ? "" : cashLine(p)}
      </div>
      ${nextHtml}`;
  } else {
    html = `
      <p class="greeting">${esc(greeting(p.h))}</p>
      <h1 id="today-head" class="status">${headHtml}</h1>
      <p class="status-note">${status.note}${status.state === "hold" && next && next.window.action === "call" ? " If you hear your name, call anyway." : ""}</p>
      ${action}
      ${offer}
      ${status.cashOnly ? "" : cashLine(p, { offer: true })}
      ${holdNote}
      ${nextHtml}
      ${todoLine(p)}`;
  }
  html += `<p class="checked">${esc(checkedLine(p))}</p>`;
  $("today-body").innerHTML = html;
  keepTogether($("today-body"));
  ui.countdownTarget = next ? next.instant : null;
  announceAir(live);
}

/** Once a second. Only the numbers that changed are touched; nothing in the page is replaced. */
function tickCountdown() {
  const element = $("countdown");
  if (!element || !ui.countdownTarget) return;
  const groups = countdownGroups(ui.countdownTarget);
  const counts = element.children;
  if (counts.length !== groups.length) {
    element.innerHTML = countdownHtml(ui.countdownTarget);
    return;
  }
  groups.forEach(([n, unit], index) => {
    const [number, word] = counts[index].children;
    if (number.textContent !== String(n)) number.textContent = String(n);
    if (word.textContent !== unit) word.textContent = unit;
  });
}

// ---- 2. Coming up --------------------------------------------------------

function dateBlock(ymd) {
  // Set large as "12" over "Tue Jan". A screen reader is given the date in its natural order instead.
  return `<div class="agenda-date"><span class="sr">${esc(sayDay(ymd))}</span><span class="agenda-num" aria-hidden="true">${Number(ymd.slice(8))}</span><span class="agenda-dow" aria-hidden="true">${esc(sayWeekdayShort(ymd))} ${esc(sayMonthShort(ymd))}</span></div>`;
}

function agendaItem(item, p) {
  if (item.kind === "window") {
    const win = item.window;
    return `<a class="agenda-item" href="#c-${esc(win.contestId)}" data-jump="c-${esc(win.contestId)}">
      <span class="agenda-time">${isRange(win) ? "" : "About "}${esc(sayTimes(win, item.spans))}</span>
      <span class="agenda-what">${esc(win.label)}</span>
      <span class="agenda-how">${esc(win.how || "")}</span>
    </a>`;
  }
  const contest = item.contest;
  const verb = item.kind === "closes" ? "Last day to enter" : "Entries open";
  return `<a class="agenda-item" href="#c-${esc(contest.id)}" data-jump="c-${esc(contest.id)}">
    <span class="agenda-time">${verb}</span>
    <span class="agenda-what">${esc(contest.title)}</span>
    <span class="agenda-how">${esc(contest.todo ? `${contest.todo}.` : "See the board for how to enter.")}</span>
  </a>`;
}

function renderComing(p) {
  // Today's times that are already over are left out: this is what is still to come.
  const week = agenda(board, p.ymd, 7, p.minutes);
  const parts = [];
  parts.push(`<p class="lede">The next seven days, through ${esc(sayDay(week.last, p.y))}.</p>`);
  if (week.days.length) {
    parts.push('<ol class="agenda">');
    for (const day of week.days) {
      const today = day.ymd === p.ymd ? '<span class="agenda-today">Today</span>' : "";
      parts.push(`<li class="agenda-day">${dateBlock(day.ymd)}<div class="agenda-items">${today}${day.items.map((item) => agendaItem(item, p)).join("")}</div></li>`);
    }
    parts.push("</ol>");
  } else {
    parts.push(`<p class="agenda-empty">${boardSource === "none" ? "The desk cannot tell what is coming up until the contests load." : firstLoad() ? "Loading the contests." : "Nothing confirmed on the air this week."}</p>`);
    const next = nextUp(board.windows, { ymd: addDays(week.last, 1), minutes: -1 });
    if (next) {
      parts.push(`<ol class="agenda agenda-later">
        <li class="agenda-day">${dateBlock(next.ymd)}<div class="agenda-items">
          <span class="agenda-today">First up after that, in ${plural(daysBetween(p.ymd, next.ymd), "day")}</span>
          ${agendaItem({ kind: "window", window: next.window, spans: null }, p)}
        </div></li></ol>`);
    }
  }
  for (const win of week.possible) {
    parts.push(`<a class="possible" href="#c-${esc(win.contestId)}" data-jump="c-${esc(win.contestId)}">
      <span class="possible-flag">Unconfirmed</span>
      <span class="agenda-what">${esc(win.label)}</span>
      <span class="agenda-time">${esc(sayDays(win))}, ${esc(sayTimes(win))}</span>
      <span class="agenda-how">${esc(win.tip || "This may not be running this week.")}</span>
    </a>`);
  }
  parts.push(`<p class="checked">${esc(checkedLine(p))}</p>`);
  $("coming-body").innerHTML = parts.join("");
  keepTogether($("coming-body"));
}

// ---- 3. Dial card --------------------------------------------------------

function renderDial(p) {
  const ids = Object.keys(board.phones);
  const mainId = ids.find((id) => board.phones[id].text) || ids[0];
  const main = board.phones[mainId];
  const parts = [];
  if (main && safeTel(main.tel)) {
    parts.push(phoneBlock(mainId, { label: `${main.name} ${String(main.use || "line").toLowerCase()}`, big: true, textToo: true }));
    if (main.text) parts.push('<p class="dial-note">Text opens a blank message to the station. You type the keyword and press send yourself.</p>');
  }
  const callback = board.windows.find((win) => isConfirmed(win) && win.action === "call" && win.phones.length > 1 && (!win.to || p.ymd <= win.to));
  if (callback) {
    const started = !callback.from || p.ymd >= callback.from;
    const lead = started
      ? "When your name is read, call the station that read it. You have 10 minutes, and you have to make the call yourself."
      : `Names are read starting ${sayDay(callback.from, p.y)}. When you hear yours, call the station that read it.`;
    parts.push(`<div class="callbacks">
      <h3 class="callbacks-head">Cash contest: the numbers to call</h3>
      <p class="callbacks-lead">${esc(lead)}</p>
      <ul class="callbacks-list">
        ${callback.phones.map((id) => {
          const phone = board.phones[id];
          const tel = phone && safeTel(phone.tel);
          if (!tel) return "";
          const shown = sayNumber(tel);
          return `<li class="callback">
            <span class="callback-label">If ${esc(phone.name)} read your name</span>
            <span class="callback-number">${esc(shown)}</span>
            <span class="callback-actions"><a class="link" href="tel:${tel}" aria-label="Call ${esc(phone.name)}">Call</a><button type="button" class="link" data-copy="${esc(shown)}" aria-label="Copy the ${esc(phone.name)} number">Copy</button></span>
          </li>`;
        }).join("")}
      </ul>
    </div>`);
  }
  if (board === FALLBACK_BOARD) {
    // No board has loaded here yet, or ever, so the other two stations' numbers are listed plainly.
    parts.push(`<div class="callbacks">
      <h3 class="callbacks-head">Sister stations</h3>
      <ul class="callbacks-list">
        ${ids.filter((id) => id !== mainId).map((id) => {
          const phone = board.phones[id];
          const tel = safeTel(phone.tel);
          if (!tel) return "";
          const shown = sayNumber(tel);
          return `<li class="callback">
            <span class="callback-label">${esc(phone.name)}</span>
            <span class="callback-number">${esc(shown)}</span>
            <span class="callback-actions"><a class="link" href="tel:${tel}" aria-label="Call ${esc(phone.name)}">Call</a><button type="button" class="link" data-copy="${esc(shown)}" aria-label="Copy the ${esc(phone.name)} number">Copy</button></span>
          </li>`;
        }).join("")}
      </ul>
    </div>`);
  }
  parts.push(`<p class="checked">${esc(checkedLine(p))}</p>`);
  $("dial-body").innerHTML = parts.join("");
  keepTogether($("dial-body"));
}

// ---- 4. Contest board ----------------------------------------------------

function statusLine(contest, p) {
  const status = contestStatus(contest, p.ymd);
  switch (status.state) {
    case "opens":
      return { key: "soon", text: `Opens ${sayDay(status.date, p.y)}.` };
    case "closes":
      return { key: "open", text: `Open. Entries close ${sayDay(status.date, p.y)}.` };
    case "closed": {
      // Entries are over, but a confirmed time on the air may still be running.
      const air = onAirThrough(board, contest, p.ymd);
      if (!air) return { key: "closed", text: `Closed ${sayDay(status.date, p.y)}.` };
      const what = air.window.action === "call" ? "Names are read" : "It is on the air";
      return { key: "closed", text: `Entries closed ${sayDate(status.date, p)}. ${what} through ${sayDate(air.date, p)}.` };
    }
    case "unconfirmed":
      return { key: "unconfirmed", text: "Unconfirmed. This may not be running this week." };
    default:
      return { key: "open", text: "Open." };
  }
}

function contestHtml(contest, p, open) {
  const status = statusLine(contest, p);
  const steps = Array.isArray(contest.steps) ? contest.steps : [];
  const pageLink = extLink(contest.link, "Station page", "link", `Station page for ${contest.title}`);
  const rulesLink = extLink(contest.rules, "Official rules", "link", `Official rules for ${contest.title}`);
  const prize = contest.prize
    ? `<p class="entry-prize">${esc(contest.prize)}</p>`
    : `<p class="entry-prize entry-prize-none">Details on the station's page.</p>`;
  const names = Array.isArray(contest.names) && contest.names.length
    ? `<p class="entry-names">One contest, three names on the air:</p>
       <ul class="names">${contest.names.map((n) => `<li>${extLink(n.link, n.name, "link") || `<span>${esc(n.name)}</span>`} <span>on ${esc(n.station)}</span></li>`).join("")}</ul>`
    : "";
  const cash = contest.id === "cash" ? cashLine(p) : "";
  const check = contest.track
    ? `<label class="check"><input type="checkbox" data-check="${esc(contest.id)}"${state.checks[contest.id] ? " checked" : ""}><span>${esc(contest.track)}</span></label>`
    : "";
  const body = steps.length
    ? `<ol class="steps">${steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>`
    : `<p>Details on the station's page.</p>`;
  return `
    <article class="entry" id="c-${esc(contest.id)}" tabindex="-1">
      <p class="entry-station">${esc(contest.station)}</p>
      <h3 class="entry-title">${esc(contest.title)}</h3>
      ${contest.kind ? `<p class="entry-kind">${esc(contest.kind)}</p>` : ""}
      <p class="entry-status" data-status="${status.key}"><span class="entry-mark" aria-hidden="true"></span>${esc(status.text)}</p>
      ${prize}
      ${cash}
      ${check}
      <details class="fold fold-entry"${open ? " open" : ""}>
        <summary aria-label="How to enter: ${esc(contest.title)}"><span class="fold-title">How to enter</span></summary>
        <div class="fold-body">
          ${body}
          ${names}
          ${contest.fine ? `<p class="entry-fine">${esc(contest.fine)}</p>` : ""}
          <p class="entry-links">${pageLink}${rulesLink}</p>
        </div>
      </details>
    </article>`;
}

function renderBoard(p) {
  const wasOpen = new Map([...document.querySelectorAll("#board-body .entry")].map((el) => [el.id, el.querySelector("details")?.open]));
  const main = board.contests.filter((c) => c.group !== "sister");
  const sister = board.contests.filter((c) => c.group === "sister");
  const openFor = (contest, index, first) => (wasOpen.has(`c-${contest.id}`) ? wasOpen.get(`c-${contest.id}`) : first && index === 0);
  const parts = [];
  if (!board.contests.length) {
    parts.push(boardSource === "loading"
      ? '<p class="lede">Loading the contest board.</p>'
      : '<p class="lede">The board has not loaded on this phone yet. It will appear the next time you open the desk with a signal.</p>');
  } else {
    parts.push(`<p class="lede">${plural(board.contests.length, "contest")} on the stations' pages right now.</p>`);
    parts.push(main.map((c, i) => contestHtml(c, p, openFor(c, i, true))).join(""));
    if (sister.length) {
      parts.push('<h3 class="group-head">Sister stations</h3>');
      parts.push(sister.map((c, i) => contestHtml(c, p, openFor(c, i, false))).join(""));
    }
  }
  parts.push(`<p class="checked">${esc(checkedLine(p))}</p>`);
  $("board-body").innerHTML = parts.join("");
  keepTogether($("board-body"));
  $("foot-checked").textContent = checkedLine(p);
  keepTogether($("foot-checked"));
}

// ---- 5. Wins -------------------------------------------------------------

function winWhen(win, p) {
  if (win.date) return sayShortDay(win.date, 0).replace(/^(\w+ \d+)$/, `$1, ${win.date.slice(0, 4)}`);
  if (win.year) return `Sometime in ${win.year}`;
  return "Date not set";
}

function winWait(win, p) {
  if (!GROUP_STATIONS.includes(win.station)) return "";
  if (!hasValue(win)) return "";
  const until = clearDate(win, p.ymd);
  if (!until || until <= p.ymd) return "";
  return `<p class="win-wait">Started a ${esc(waitWord(tierFor(win.value)))} wait. You can win again ${esc(sayDay(until, p.y))}.</p>`;
}

function winForm(win, p) {
  const editing = Boolean(win);
  const yearOnly = ui.form.yearOnly;
  const stationOptions = Object.entries(STATION_NAMES)
    .map(([id, name]) => `<option value="${id}"${(win?.station || "now") === id ? " selected" : ""}>${esc(name)}</option>`)
    .join("");
  return `
    <form class="winform" id="winform" novalidate aria-labelledby="winform-head">
      <h3 class="winform-head" id="winform-head">${editing ? "Edit this win" : yearOnly ? "Add an old win" : "Add a win"}</h3>
      <label class="field">
        <span class="field-label">What you won</span>
        <input type="text" name="prize" maxlength="140" aria-required="true" autocomplete="off" autocapitalize="sentences" enterkeyhint="next" value="${esc(win?.prize || "")}">
      </label>
      <label class="field">
        <span class="field-label">Station</span>
        <select name="station" autocomplete="off">${stationOptions}</select>
      </label>
      <label class="field"${yearOnly ? " hidden" : ""} data-date-field>
        <span class="field-label">Date you won</span>
        <input type="date" name="date" aria-required="true" min="${FIRST_YEAR}-01-01" max="${esc(p.ymd)}" autocomplete="off" value="${esc(win?.date || (editing ? "" : p.ymd))}">
      </label>
      <label class="field"${yearOnly ? "" : " hidden"} data-year-field>
        <span class="field-label">Year you won</span>
        <input type="text" name="year" inputmode="numeric" maxlength="4" autocomplete="off" enterkeyhint="next" value="${esc(win?.year || "")}">
      </label>
      <label class="check check-inline"><input type="checkbox" name="yearOnly"${yearOnly ? " checked" : ""}><span>I only remember the year</span></label>
      <label class="field">
        <span class="field-label" id="value-label">Value in dollars</span>
        <input type="text" name="value" inputmode="decimal" autocomplete="off" enterkeyhint="done" aria-labelledby="value-label" aria-describedby="value-hint" value="${esc(hasValue(win || {}) ? win.value : "")}">
        <span class="field-hint" id="value-hint">What the prize is worth. Use the station's figure if you have it. It sets how long you wait. Leave it blank if you don't know yet. The desk will not guess.</span>
      </label>
      <p class="form-error" id="form-error" role="alert"></p>
      <div class="actions">
        <button type="submit" class="btn">${editing ? "Save changes" : "Save win"}</button>
        <button type="button" class="btn btn-quiet" data-cancel>Cancel</button>
      </div>
    </form>`;
}

function winRow(win, p) {
  if (ui.form && ui.form.id === win.id) return `<li class="win win-editing">${winForm(win, p)}</li>`;
  const armed = ui.armed === win.id;
  // A win the rules cannot place in time asks for its date before anything else.
  const flag = isUndated(win, p.ymd)
    ? `<p class="win-flag">${hasValue(win) ? "Add the date you won." : "Add the date you won, and the value when you know it."}</p>`
    : win.confirm
      ? `<p class="win-flag">${hasValue(win) ? "Confirm the date." : "Confirm the date and add the value."}</p>`
      : hasValue(win)
        ? ""
        // Past the longest wait there is, the value changes nothing, and is not asked for.
        : waitOver(win, p.ymd) ? '<p class="win-wait">No value needed. Its wait is over.</p>' : '<p class="win-flag">Add the value when you know it.</p>';
  // Where the row says no value is needed, the value column does not say "yet".
  const noValue = flag.includes("No value needed") ? "No value" : "No value yet";
  // After the station's name and a comma, "Sometime in 2019" reads on in lower case.
  const when = winWhen(win, p);
  const whenInline = win.date ? when : when.charAt(0).toLowerCase() + when.slice(1);
  return `
    <li class="win" id="win-${esc(win.id)}">
      <div class="win-main">
        <p class="win-prize">${esc(win.prize)}</p>
        <p class="win-meta">${esc(STATION_NAMES[win.station] || STATION_NAMES.other)}, ${esc(whenInline)}</p>
        ${flag}
        ${winWait(win, p)}
      </div>
      <p class="win-value${hasValue(win) ? "" : " win-value-none"}">${hasValue(win) ? esc(money(win.value)) : noValue}</p>
      <div class="win-actions"${ui.form ? " hidden" : ""}>
        <button type="button" class="link" data-edit="${esc(win.id)}" aria-label="Edit ${esc(win.prize)}">Edit</button>
        <button type="button" class="link${armed ? " link-armed" : ""}" data-remove="${esc(win.id)}" aria-label="${armed ? "Tap again to remove" : "Remove"} ${esc(win.prize)}">${armed ? "Tap again to remove" : "Remove"}</button>
      </div>
    </li>`;
}

function renderWins(p) {
  const wins = sortWins(state.wins);
  const year = yearTotal(state.wins.filter((w) => GROUP_STATIONS.includes(w.station)), p.y);
  const valued = year.count - year.unvalued;
  const waiting = year.unvalued
    ? ` ${year.unvalued === 1 ? (valued ? "One more win is" : "One win is") : `${year.unvalued}${valued ? " more" : ""} wins are`} waiting for a value.`
    : "";
  // The big numeral appears once there is something to add up. An empty year gets words, not "$0".
  // A win from another station this year is in the list, so "nothing" would not be true.
  const others = yearTotal(state.wins, p.y).count > year.count;
  // Early in a year the total starts again. Last year's is kept in sight until this year has one.
  const last = yearTotal(state.wins.filter((w) => GROUP_STATIONS.includes(w.station)), p.y - 1);
  const lastValued = last.count - last.unvalued;
  const lastHtml = !year.count && lastValued
    ? `<p class="year-label year-last">In ${p.y - 1}: ${esc(money(last.total))} from these three stations, across ${plural(lastValued, "win")}.</p>`
    : "";
  const yearHtml = valued
    ? `<p class="year-total">${esc(money(year.total))}</p>
      <p class="year-label">from these three stations in ${p.y}, across ${plural(valued, "win")}.${waiting}</p>`
    : `<p class="year-label">${year.unvalued ? `No prize values are logged for ${p.y} yet.${waiting}` : others ? `No wins from these three stations listed for ${p.y} yet.` : `No wins listed for ${p.y} yet.`}</p>${lastHtml}`;
  const parts = [];
  parts.push(`
    <blockquote class="before">
      <p>About 30 Disneyland tickets and a stack of concert tickets before this desk</p>
    </blockquote>
    <div class="year">
      ${yearHtml}
      <p class="year-rule">The station may issue an IRS Form 1099 when a calendar year's prizes total $600 or more.</p>
    </div>`);

  if (ui.form && ui.form.id === "new") parts.push(winForm(null, p));
  else if (!ui.form) {
    parts.push(`<div class="actions wins-add">
      <button type="button" class="btn" data-add>Add a win</button>
      <button type="button" class="link" data-add-year>Add an old win by year</button>
    </div>`);
  }

  parts.push(`<p class="wins-note" id="wins-note" role="status">${esc(ui.winsNote)}</p>`);

  if (wins.length) parts.push(`<ol class="winlist">${wins.map((win) => winRow(win, p)).join("")}</ol>`);
  else parts.push('<p class="wins-empty">Your list starts with your next win. Add the old ones whenever you feel like remembering them.</p>');

  parts.push(`<div class="backup">
      <h3 class="backup-head">Keep a copy</h3>
      <p class="backup-lead">Your wins stay on this ${onComputer() ? "computer" : "phone"} and are never sent anywhere.</p>
      <div class="backup-actions">
        <button type="button" class="link" data-copy-list>Copy my list</button>
        <button type="button" class="link" data-export>Save a copy</button>
        <button type="button" class="link" data-import>Bring back a copy</button>
        <input type="file" id="import-file" accept="application/json,.json" hidden>
      </div>
      <p class="wins-note backup-note" id="backup-note" role="status">${esc(ui.backupNote)}</p>
      <p class="backup-tip">Save a copy after each win, so a new phone can bring your list back. Copy my list is only for reading.</p>
    </div>`);
  $("wins-body").innerHTML = parts.join("");
  keepTogether($("wins-body"));
}

function readForm(form, p) {
  const data = new FormData(form);
  const field = (name) => String(data.get(name) || "");
  return readWin({
    prize: field("prize"),
    station: field("station"),
    yearOnly: data.get("yearOnly") === "on",
    date: field("date"),
    year: field("year"),
    value: field("value"),
  }, p);
}

/** Take the mark off any field that was refused, and the words that went with it. */
function clearFault(form) {
  for (const field of form.querySelectorAll("[aria-invalid]")) {
    field.removeAttribute("aria-invalid");
    // A hint the field is always tied to stays; only the error's id comes off.
    const rest = (field.getAttribute("aria-describedby") || "").split(/\s+/).filter((id) => id && id !== "form-error");
    if (rest.length) field.setAttribute("aria-describedby", rest.join(" "));
    else field.removeAttribute("aria-describedby");
  }
  const line = $("form-error");
  if (line) line.textContent = "";
}

/** Say why the win was not saved, beside the field at fault. Mark that field and put her in it. */
function showFault(form, result) {
  clearFault(form);
  const line = $("form-error");
  const field = form.elements[result.focus];
  if (field) {
    // The words go right under the field they are about, where she is looking.
    // The value field has its help under it, so there the words go between the two.
    const row = field.closest(".field");
    const before = result.focus === "value" || !row ? field : row;
    if (line.previousElementSibling !== before) before.after(line);
    const rest = field.getAttribute("aria-describedby");
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-describedby", rest ? `form-error ${rest}` : "form-error");
  }
  line.textContent = result.error;
  if (field) {
    // Not every browser scrolls to a field it is asked to focus, so the page does it.
    field.focus({ preventScroll: true });
    (field.closest(".field") || field).scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  }
}

function submitWin(form) {
  const p = pacificParts(nowDate());
  const result = readForm(form, p);
  if (result.error) {
    showFault(form, result);
    return;
  }
  const editingId = ui.form.id;
  ui.backupNote = "";
  ui.lost = false;
  if (editingId === "new") {
    const win = cleanWin({ ...result.win, id: newId() });
    state.wins.push(win);
    ui.winsNote = `Added ${win.prize}.`;
    ui.focusAfter = `win-${win.id}`;
  } else {
    const index = state.wins.findIndex((w) => w.id === editingId);
    if (index >= 0) {
      // Saving an edit is her confirming it, so the "confirm" flag comes off.
      state.wins[index] = cleanWin({ ...state.wins[index], ...result.win, confirm: false });
      ui.winsNote = `Saved ${state.wins[index].prize}.`;
      ui.focusAfter = `win-${editingId}`;
    }
  }
  ui.form = null;
  if (!save()) ui.winsNote += notKept();
  renderAll(true);
  say(ui.winsNote);
}

function winsAsText(p) {
  const lines = [`Contest Desk wins, copied ${sayShortDay(p.ymd, 0)}, ${p.y}`];
  for (const win of sortWins(state.wins)) {
    const value = hasValue(win) ? money(win.value) : "no value yet";
    lines.push(`${winWhen(win, p)}: ${win.prize} (${STATION_NAMES[win.station]}), ${value}`);
  }
  if (!state.wins.length) lines.push("No wins logged yet.");
  return lines.join("\n");
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    // Older Safari, or a page without clipboard permission: fall back to a selection copy.
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (again) {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

async function exportFile(p) {
  // The file lists the starter links already offered here, so a starter win she has removed
  // does not come back when the file is read into a new phone.
  const text = exportWins(state, p.ymd, { starters: true });
  const name = `contest-desk-wins-${p.ymd}.json`;
  try {
    const file = new File([text], name, { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "Contest Desk wins" });
      return "Your list is ready to save. Scroll down the list and choose Save to Files to keep it.";
    }
  } catch (error) {
    if (error && error.name === "AbortError") return "";
  }
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return `Saved your list as ${name}.`;
}

// ---- drawing everything --------------------------------------------------

function situationKey(p) {
  const live = liveNow(board.windows, p).map((item) => `${item.window.id}@${item.at}`).join(",");
  const next = nextUp(board.windows, p);
  return [p.ymd, live, next ? `${next.window.id}@${next.ymd}@${next.at}` : "", greeting(p.h), checkedInfo(p).old].join("|");
}

// A redraw replaces the buttons and links inside a section, and focus on one of them would
// be dropped to the top of the page: a keyboard or VoiceOver user would lose her place when
// a window goes live or the board refreshes. So the place is noted before and found again after.

const REDRAWN = "#today-body, #coming-body, #dial-body, #board-body, #wins-body";
const HOOKS = ["data-jump", "data-copy", "data-hold", "data-edit", "data-remove", "data-check", "data-add", "data-add-year", "data-copy-list", "data-export", "data-import"];

/** Where focus is, as something that can be found again after a redraw, or null. */
function focusPlace() {
  const element = document.activeElement;
  const body = element && element.closest ? element.closest(REDRAWN) : null;
  // The win form is never redrawn under her, so focus inside it needs no help.
  if (!body || element.closest("#winform")) return null;
  const quoted = (value) => `"${String(value).replace(/["\\]/g, "\\$&")}"`;
  const hook = HOOKS.find((name) => element.hasAttribute(name));
  let selector = null;
  if (hook) selector = `[${hook}=${quoted(element.getAttribute(hook))}]`;
  else if (element.id) selector = `[id=${quoted(element.id)}]`;
  else if (element.matches("a[href]")) selector = `a[href=${quoted(element.getAttribute("href"))}]`;
  else if (element.matches("summary")) {
    const entry = element.closest("[id]");
    if (entry && entry !== body) selector = `[id=${quoted(entry.id)}] summary`;
  }
  const index = selector ? [...body.querySelectorAll(selector)].indexOf(element) : -1;
  return { body: body.id, selector, index };
}

function restoreFocus(place) {
  // Only when the redraw really took focus away. Anything else that has focus keeps it.
  if (!place || (document.activeElement && document.activeElement !== document.body)) return;
  const body = $(place.body);
  if (!body) return;
  const same = place.selector ? body.querySelectorAll(place.selector) : [];
  // The same control if it is still there; otherwise the section it was in, so she stays put.
  const target = same[place.index] || same[0] || body.closest("section");
  if (target) target.focus({ preventScroll: true });
}

function renderAll(force = false) {
  const p = pacificParts(nowDate());
  const key = situationKey(p);
  if (!force && key === ui.key) return;
  const dayChanged = !ui.key.startsWith(p.ymd);
  ui.key = key;
  const place = focusPlace();
  renderNotices(p);
  renderToday(p);
  renderComing(p);
  renderDial(p);
  // A half-filled form is never redrawn out from under her by the clock.
  if (force || dayChanged) {
    renderBoard(p);
    if (!ui.form) renderWins(p);
  }
  if (ui.focusAfter) {
    const target = $(ui.focusAfter);
    ui.focusAfter = null;
    if (target) {
      target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
      return;
    }
  }
  restoreFocus(place);
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function jumpTo(id) {
  const target = $(id);
  if (!target) return;
  const fold = target.querySelector("details");
  if (fold) fold.open = true;
  target.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
  target.focus({ preventScroll: true });
}

/** Open the win form: for a new win, or to edit one. `need` is "date" when Today asked for a date. */
function openForm(id, yearOnly = false, need = "") {
  const p = pacificParts(nowDate());
  const win = state.wins.find((w) => w.id === id);
  // A win that is no longer in the list (removed in another tab) has nothing to edit.
  if (id !== "new" && !win) return;
  // A win remembered by a year that has not ended needs its date, so its form opens on the date.
  ui.form = { id: win ? win.id : "new", yearOnly: win ? !win.date && Boolean(win.year) && !isUndated(win, p.ymd) : yearOnly };
  ui.winsNote = "";
  ui.backupNote = "";
  renderWins(p);
  const form = $("winform");
  if (!form) return;
  form.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  const field = need === "date" && win
    ? (ui.form.yearOnly ? form.elements.year : form.elements.date)
    : win && !hasValue(win) ? form.elements.value : form.elements.prize;
  field.focus({ preventScroll: true });
}

// ---- events --------------------------------------------------------------

const copyTimers = new WeakMap();

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-jump],[data-copy],[data-hold],[data-send],[data-edit],[data-remove],[data-add],[data-add-year],[data-cancel],[data-copy-list],[data-export],[data-import]");
  if (!target) return;
  const p = pacificParts(nowDate());
  const data = target.dataset;
  // What another tab saved comes in first, so this tap acts on the list as it really is.
  if (takeIn()) renderAll(true);

  if (data.jump !== undefined) {
    // Scroll without touching the address, so a link she was given keeps working if she
    // adds the desk to her Home Screen afterwards.
    event.preventDefault();
    jumpTo(data.jump);
  } else if (data.hold !== undefined) {
    // Nothing is awaited before this, so the file is handed over inside her tap.
    ui.holdFor = `${data.hold}:${data.until}`;
    showHoldNote(offerHold(data.hold, data.until));
  } else if (data.send !== undefined) {
    // With a share sheet her tap is handed to it. Without one the link's own email opens.
    if (sendToComputer()) event.preventDefault();
  } else if (data.copy !== undefined) {
    // The button's own words are kept on it, so a second tap while it says "Copied" cannot
    // mistake that for its label and leave it there.
    if (data.label === undefined) data.label = target.textContent;
    const ok = await copyText(data.copy);
    const what = data.copyWhat || "number";
    target.textContent = ok ? "Copied" : `Press and hold the ${what} to copy`;
    say(ok ? `Copied ${data.copy}` : `Copy is not available here. Press and hold the ${what} instead.`);
    clearTimeout(copyTimers.get(target));
    copyTimers.set(target, setTimeout(() => {
      if (data.label !== undefined) target.textContent = data.label;
      delete data.label;
    }, 2200));
  } else if (data.edit !== undefined) {
    openForm(data.edit, false, data.need);
  } else if (data.add !== undefined) {
    openForm("new", false);
  } else if (data.addYear !== undefined) {
    openForm("new", true);
  } else if (data.cancel !== undefined) {
    const was = ui.form ? ui.form.id : "new";
    ui.form = null;
    renderWins(p);
    // Put focus back where she started, not at the top of the page.
    (was === "new" ? document.querySelector("[data-add]") : document.querySelector(`[data-edit="${CSS.escape(was)}"]`))?.focus();
  } else if (data.remove !== undefined) {
    clearTimeout(ui.armedTimer);
    if (ui.armed === data.remove) {
      const gone = state.wins.find((w) => w.id === data.remove);
      state.wins = state.wins.filter((w) => w.id !== data.remove);
      ui.armed = null;
      ui.backupNote = "";
      ui.winsNote = gone ? `Removed ${gone.prize}.` : "";
      ui.focusAfter = "wins-note";
      // Removed from a list that is not being saved, there is nothing more to say. Removed
      // in an old copy of the desk, the win is still in the saved list, and she should know.
      if (!save() && gone && store.newer) ui.winsNote += notKept();
      renderAll(true);
      say(ui.winsNote);
    } else {
      ui.armed = data.remove;
      renderWins(p);
      document.querySelector(`[data-remove="${CSS.escape(data.remove)}"]`)?.focus();
      ui.armedTimer = setTimeout(() => {
        ui.armed = null;
        if (!ui.form) renderWins(pacificParts(nowDate()));
      }, 5000);
    }
  } else if (data.copyList !== undefined) {
    const ok = await copyText(winsAsText(p));
    showBackupNote(ok ? "Your list is copied. Paste it into Notes or a message to yourself." : "Copy is not available here. Use Save a copy instead.");
  } else if (data.export !== undefined) {
    showBackupNote(await exportFile(p));
  } else if (data.import !== undefined) {
    $("import-file").click();
  }
});

document.addEventListener("change", async (event) => {
  const target = event.target;
  if (target.matches("[data-check]")) {
    const synced = takeIn();
    state.checks[target.dataset.check] = target.checked;
    save();
    // After taking in another tab's list the whole page is drawn again, this tick included.
    if (synced) renderAll(true);
    else renderToday(pacificParts(nowDate()));
  } else if (target.name === "yearOnly" && ui.form) {
    const form = target.form;
    clearFault(form);
    ui.form.yearOnly = target.checked;
    form.querySelector("[data-date-field]").hidden = target.checked;
    form.querySelector("[data-year-field]").hidden = !target.checked;
    (target.checked ? form.elements.year : form.elements.date).focus();
  } else if (target.id === "import-file" && target.files && target.files[0]) {
    let note;
    try {
      const text = await target.files[0].text();
      // Nothing is awaited between taking in another tab's list and saving this one.
      takeIn();
      const result = importWins(state, text, pacificParts(nowDate()).ymd);
      if (result.added || result.updated) ui.lost = false;
      const said = [];
      if (result.added) said.push(`Brought in ${plural(result.added, "win")}.`);
      if (result.updated) said.push(`Updated ${plural(result.updated, "win")} from the file.`);
      if (!result.added && !result.updated) said.push("Nothing new to bring in.");
      if (result.skipped) said.push(`${plural(result.skipped, "win")} ${result.skipped === 1 ? "was" : "were"} already here or could not be read.`);
      note = said.join(" ");
      if (!save() && (result.added || result.updated)) note += notKept();
    } catch (error) {
      note = "That file is not a Contest Desk copy. Pick the file you saved with Save a copy.";
    }
    target.value = "";
    ui.backupNote = note;
    // The words go right under the buttons she tapped. A form she has open is left alone.
    if (!ui.form) ui.focusAfter = "backup-note";
    renderAll(true);
    showBackupNote(note);
    say(note);
  }
});

// Saving a win happens here, on this phone. Nothing is submitted anywhere.
document.addEventListener("submit", (event) => {
  event.preventDefault();
  if (event.target.id !== "winform") return;
  // If the win in this form was removed in another tab, the form closes and says so.
  if (takeIn()) renderAll(true);
  if (ui.form) submitWin(event.target);
  else say(ui.winsNote);
});

// On the phone keyboard, Return moves to the next field. Only the last field saves.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || !event.target.matches("#winform input[type=text], #winform input[type=date]")) return;
  const fields = [...event.target.form.querySelectorAll("input:not([type=checkbox]), select")].filter((el) => !el.closest("[hidden]"));
  const index = fields.indexOf(event.target);
  if (index >= 0 && index < fields.length - 1) {
    event.preventDefault();
    fields[index + 1].focus();
  }
});

// A field that was refused loses its mark as soon as she changes it.
document.addEventListener("input", (event) => {
  if (event.target.matches && event.target.matches("#winform [aria-invalid]")) clearFault(event.target.form);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  // Coming back to the desk: anything saved in another tab meanwhile is shown at once.
  draw(takeIn());
  if (Date.now() - lastFetch > REFRESH_AFTER_MS) loadBoard();
});

// Another tab saved something while this one was open. Show it now, so the two never differ.
window.addEventListener("storage", (event) => {
  if (event.key !== null && event.key !== KEY) return;
  if (takeIn()) draw(true);
});

// A page brought back from the browser's back-forward cache missed everything in between.
window.addEventListener("pageshow", (event) => {
  if (event.persisted && takeIn()) draw(true);
});

window.addEventListener("online", () => loadBoard());

// ---- alerts: where this copy of the desk keeps its calendar ------------------

/** Setup's Get alerts link and the plain address under it, from the page's own address. */
function renderAlerts() {
  const feed = feedAddresses(location.href);
  const link = $("alerts-link");
  if (link) link.href = feed.webcal;
  const address = $("alerts-address");
  if (address) address.textContent = feed.plain;
  const copy = $("alerts-copy");
  if (copy) copy.dataset.copy = feed.plain;
}

// ---- the desk's own address, for opening it on a computer --------------------
//
// The address is worked out from the page's own, so a copy on another host gives its own.
// It is the folder the desk lives in and nothing more: never the part after #, which can
// carry starter wins, and never a query. Sending it is something she does herself, through
// her phone's share sheet or an email she addresses and sends. Nothing leaves this page.

/** { url: "https://host/contest-desk/", shown: "host/contest-desk" } for wherever this page is. */
function deskAddress(href) {
  const url = new URL("./", href);
  url.search = "";
  url.hash = "";
  return { url: url.href, shown: `${url.host}${url.pathname}`.replace(/\/$/, "") };
}

/** An email to nobody in particular, with the address in it. She fills in who it goes to. */
const mailLink = (url) => `mailto:?subject=${encodeURIComponent("Contest Desk")}&body=${encodeURIComponent(url)}`;

function renderComputer() {
  const desk = deskAddress(location.href);
  const address = $("computer-address");
  if (address) address.textContent = desk.shown;
  const copy = $("computer-copy");
  if (copy) copy.dataset.copy = desk.url;
  const send = $("computer-send");
  if (send) send.href = mailLink(desk.url);
  // Where the button opens the share sheet, the email is offered beside it as well, so
  // there is always a way that does not depend on the sheet. Where there is no share
  // sheet the button is already the email, and a second copy of it would only be noise.
  const mail = $("computer-mail");
  if (mail) mail.href = mailLink(desk.url);
  const line = $("computer-mail-line");
  if (line) line.hidden = typeof navigator.share !== "function";
}

/**
 * "Send it to my computer". Returns true when the share sheet took it, so the link's own
 * email is not opened as well. This runs inside her tap, with nothing awaited first.
 */
function sendToComputer() {
  const desk = deskAddress(location.href);
  const note = $("computer-note");
  const tell = (text) => {
    if (note) note.textContent = text;
  };
  const byHand = `type ${desk.shown} into the computer's browser`;
  if (!ui.shareFailed && typeof navigator.share === "function") {
    try {
      navigator.share({ title: "Contest Desk", url: desk.url }).then(() => tell(""), (error) => {
        // Closing the share sheet is not an error, and needs no words.
        if (error && error.name === "AbortError") return;
        ui.shareFailed = true;
        tell(`That did not go through. Tap Email it to myself instead, or ${byHand}.`);
      });
      tell("");
      return true;
    } catch (error) {
      ui.shareFailed = true;
    }
  }
  // No share sheet here: the link itself opens an email to send to herself.
  tell(`An email with the link in it should open. Address it to yourself and send it. If nothing opened, ${byHand}.`);
  return false;
}

// ---- asking the browser to keep her list ---------------------------------------
//
// A browser may clear what a site has saved when the device runs short of room. This asks
// it, once, not to. It is only a request: WebKit decides by itself (a Home Screen copy is
// one of the things it counts in favour), nothing is sent anywhere, and whatever the answer
// is the desk works the same. Firefox is the one browser that would put a question to her
// first, so it is not asked.

function keepStorage() {
  try {
    const storage = window.navigator.storage;
    if (!storage || typeof storage.persist !== "function") return;
    if (/Firefox\//.test(userAgent())) return;
    const asked = storage.persist();
    if (asked && typeof asked.catch === "function") asked.catch(() => {});
  } catch (error) {
    // Not offered here. Nothing depends on it.
  }
}

// ---- start ---------------------------------------------------------------

function start() {
  // A link from the printed card can carry her first wins in its fragment.
  const offered = readStarter(location.hash);
  if (offered.length && acceptStarter(state, offered)) save();

  renderAlerts();
  renderComputer();
  // The cheat sheet and the setup steps are written in the page itself, and are set once.
  keepTogether($("cheat"));
  keepTogether($("setup"));
  if (!draw(true) && board !== FALLBACK_BOARD) {
    // The saved board cannot be drawn. Let it go and start from the built-in one, so the
    // station's number and her wins are on the page while a fresh board is fetched.
    board = FALLBACK_BOARD;
    boardSource = "loading";
    state.board = null;
    draw(true);
  }
  loadBoard();
  setInterval(() => {
    // One bad second must not stop the clock for good.
    try {
      renderAll();
      tickCountdown();
    } catch (error) {
      // The next tick tries again.
    }
  }, 1000);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  keepStorage();
}

start();
