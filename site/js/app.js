// The desk itself: reads the board, reads her wins from this phone, and draws the page.
//
// It helps her. It never enters for her. The only things this file can do with a station's
// number are show it, copy it, open the dialer (tel:) and open a blank message (sms:).

import {
  addDays, daysBetween, pacificParts, sayDay, sayInstant, sayMonthShort, sayShortDay, sayTime,
  sayWeekdayShort, splitSpan,
} from "./time.js";
import { GROUP_STATIONS, cashRule, clearDate, eligibility, hasValue, sortWins, tierFor, yearTotal } from "./rules.js";
import { agenda, contestStatus, isConfirmed, isRange, liveNow, nextUp, sayDays, sayTimes } from "./windows.js";
import { acceptGift, cleanWin, createStore, exportWins, importWins, newId, readGift } from "./store.js";

const STALE_AFTER_DAYS = 3;
const REFRESH_AFTER_MS = 10 * 60 * 1000;

// Shown only if the board has never loaded on this phone. Numbers are from the verified list.
const FALLBACK_BOARD = {
  checked: null,
  stale: [],
  phones: { now: { name: "Now 100.5", tel: "+19168661005", show: "(916) 866-1005", use: "Call and text line", text: true } },
  contests: [],
  windows: [],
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

function extLink(url, text, className = "") {
  const href = safeUrl(url);
  if (!href) return "";
  return `<a class="${className}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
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

// ---- state ---------------------------------------------------------------

let storage = null;
try {
  storage = window.localStorage;
} catch (error) {
  storage = null;
}
const store = createStore(storage);
const state = store.state;

let board = usableBoard(state.board) ? state.board : FALLBACK_BOARD;
let boardSource = usableBoard(state.board) ? "saved" : "loading"; // "live" | "saved" | "loading" | "none"
let lastFetch = 0;

const ui = {
  form: null, // null | { id: "new" | winId, yearOnly: boolean }
  armed: null, // id of a win whose Remove has been tapped once
  armedTimer: 0,
  winsNote: "",
  key: "",
};

// A preview clock, for looking at the desk as it will be at another moment:
//   ?at=2027-01-12T08:00:00-08:00
const previewAt = (() => {
  const value = new URLSearchParams(location.search).get("at");
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time - Date.now() : null;
})();
const nowDate = () => new Date(Date.now() + (previewAt ?? 0));

function usableBoard(value) {
  return Boolean(value && typeof value === "object" && value.phones && Array.isArray(value.contests) && Array.isArray(value.windows));
}

function save() {
  const ok = store.save();
  if (!ok) renderNotices(pacificParts(nowDate()));
  return ok;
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
    const fresh = await response.json();
    if (!usableBoard(fresh)) throw new Error("board shape");
    board = fresh;
    // The service worker answers with its saved copy when the network is down.
    boardSource = response.headers.get("x-desk-source") === "saved" ? "saved" : "live";
    state.board = fresh;
    state.boardSavedAt = new Date().toISOString();
    save();
  } catch (error) {
    if (usableBoard(state.board)) {
      board = state.board;
      boardSource = "saved";
    } else {
      boardSource = "none";
    }
  }
  renderAll(true);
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
  if (!info.known) return "The board has not loaded yet.";
  return `Board last checked ${info.words}.`;
}

// ---- notices -------------------------------------------------------------

function renderNotices(p) {
  const notes = [];
  if (previewAt !== null) {
    notes.push(`<p class="notice"><strong>Preview.</strong> Showing the desk as of ${esc(sayInstant(nowDate()))}, Pacific time.</p>`);
  }
  const info = checkedInfo(p);
  if (boardSource === "none") {
    notes.push('<p class="notice"><strong>The contest board could not load.</strong> The station number below is still right. Try again when you have a signal.</p>');
  } else if (boardSource !== "loading" && info.old) {
    notes.push(`<p class="notice"><strong>This board may be out of date.</strong> It was last checked ${esc(info.known ? info.words : "some time ago")}. Check the station's page before you count on a time.</p>`);
  }
  const stale = Array.isArray(board.stale) ? board.stale.map((id) => board.phones?.[id]?.name || STATION_NAMES[id]).filter(Boolean) : [];
  if (stale.length) {
    notes.push(`<p class="notice"><strong>${esc(stale.join(" and "))} could not be checked last time.</strong> What you see for ${stale.length === 1 ? "it" : "them"} is from an earlier check.</p>`);
  }
  if (!store.persistent) {
    notes.push('<p class="notice"><strong>This phone is not saving for the desk right now.</strong> Everything still works, but wins you add will be gone when you close the page. Private browsing is the usual cause.</p>');
  }
  $("notices").innerHTML = notes.join("");
}

// ---- 1. Today ------------------------------------------------------------

function greeting(p) {
  if (p.m === 12 && p.d === 25) return "Merry Christmas, Mom.";
  if (p.h >= 5 && p.h < 12) return "Good morning, Mom.";
  if (p.h >= 12 && p.h < 17) return "Good afternoon, Mom.";
  return "Good evening, Mom.";
}

function statusParts(p) {
  const wins = state.wins;
  const result = eligibility(wins, p.ymd);
  if (result.state === "hold") {
    const started = result.win;
    const more = result.unknown.length
      ? ` ${result.unknown.length === 1 ? "Another win still needs" : "Other wins still need"} a value, so this could be later.`
      : "";
    return {
      state: "hold",
      head: `On hold until ${sayDay(result.until, p.y).replace(/^\w+, /, "")}.`,
      note: `${plural(result.daysLeft, "day")} to go. ${esc(started.prize)} started a ${result.tier.words.replace(" ", "-").replace(/s$/, "")} wait.${more} The station may waive a wait.`,
      action: result.unknown.length ? { win: result.unknown[0] } : null,
    };
  }
  if (result.state === "needs-value") {
    const first = result.unknown[0];
    const extra = result.unknown.length > 1 ? ` and ${plural(result.unknown.length - 1, "other win")}` : "";
    return {
      state: "needs-value",
      head: "Add a prize value.",
      note: `The desk needs a value for ${esc(first.prize)}${extra} before it can say when you are clear to win again.`,
      action: { win: first },
    };
  }
  return {
    state: "clear",
    head: "Clear to win.",
    note: wins.length ? "Nothing in your wins list is holding you back." : "No wins are logged yet, so nothing is holding you back.",
    action: null,
  };
}

function cashLine(p) {
  const cash = board.contests.find((c) => c.id === "cash");
  if (!cash) return "";
  const result = cashRule(state.wins, p.ymd);
  if (result.state !== "hold") return "";
  return `<p class="cash-hold"><strong>Cash contest: on hold until ${esc(sayDay(result.until, p.y))}.</strong> You have logged ${esc(money(result.total))} from these three stations in the last 60 days, and the rule draws its line at $600.</p>`;
}

function todoLine(p) {
  const items = [];
  for (const contest of board.contests) {
    if (!contest.track || !contest.todo || state.checks[contest.id]) continue;
    const status = contestStatus(contest, p.ymd);
    if (status.state !== "open" && status.state !== "closes") continue;
    const closes = status.state === "closes" ? ` Entries close ${esc(sayDay(status.date, p.y))}.` : "";
    items.push(`<p class="todo">Still to do: <a href="#c-${esc(contest.id)}" data-jump="c-${esc(contest.id)}">${esc(contest.todo.charAt(0).toLowerCase() + contest.todo.slice(1))}</a>.${closes}</p>`);
  }
  return items.join("");
}

function countdownHtml(target) {
  const span = splitSpan(target - nowDate());
  const groups = span.days > 0
    ? [[span.days, span.days === 1 ? "day" : "days"], [span.hours, "hr"], [span.minutes, "min"]]
    : span.hours > 0
      ? [[span.hours, "hr"], [span.minutes, "min"], [span.seconds, "sec"]]
      : [[span.minutes, "min"], [span.seconds, "sec"]];
  return groups.map(([n, unit]) => `<span class="count"><span class="count-n">${n}</span><span class="count-u">${unit}</span></span>`).join("");
}

function phoneBlock(id, { label, big = false, textToo = false }) {
  const phone = board.phones[id];
  const tel = phone && safeTel(phone.tel);
  if (!tel) return "";
  const lines = numberLines(tel);
  const actions = [`<a class="btn" href="tel:${tel}" aria-label="Call ${esc(phone.name)}">Call</a>`];
  if (textToo && phone.text) actions.push(`<a class="btn btn-quiet" href="sms:${tel}">Text</a>`);
  actions.push(`<button type="button" class="btn btn-quiet" data-copy="${esc(phone.show)}">Copy number</button>`);
  return `
    <div class="phone${big ? " phone-big" : ""}">
      <p class="phone-label">${esc(label)}</p>
      <p class="sr">${esc(spokenDigits(tel))}</p>
      <p class="phone-number" aria-hidden="true"><span>${lines[0]}</span> <span>${lines[1]}</span></p>
      <div class="actions">${actions.join("")}</div>
      <p class="phone-plain">By hand: ${esc(phone.show)}</p>
    </div>`;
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
    ? `<p class="status-action"><button type="button" class="btn" data-edit="${esc(status.action.win.id)}">Add the value</button></p>`
    : "";

  // Markup only: the words are unchanged, "until [date]" is wrapped so it can sit on its own line.
  const headHtml = esc(status.head).replace(/^On hold (until .+)$/, 'On hold <span class="status-until">$1</span>');

  const nextHtml = next
    ? `<div class="next">
        <h2 class="label">Next to listen for</h2>
        <p class="next-what">${esc(next.window.label)}</p>
        <p class="next-when">${esc(sayDay(next.ymd, p.y))}, ${isRange(next.window) ? "" : "about "}${esc(sayTime(next.at))}</p>
        <p class="countdown" id="countdown" role="timer" aria-label="Time until then">${countdownHtml(next.instant)}</p>
        ${next.window.tip ? `<p class="next-tip">${esc(next.window.tip)}</p>` : ""}
        <p class="next-more"><a href="#c-${esc(next.window.contestId)}" data-jump="c-${esc(next.window.contestId)}">How this one works</a></p>
      </div>`
    : `<div class="next">
        <h2 class="label">Next to listen for</h2>
        <p class="next-when">Nothing with a confirmed time is on the board. The contest board below shows what is open.</p>
      </div>`;

  let html;
  if (live.length) {
    const blocks = live.map((item, index) => {
      // Only the first live window carries the page's one h1.
      const headTag = index === 0 ? "h1" : "h2";
      const win = item.window;
      const text = String(win.live || win.how || win.label);
      const cut = text.indexOf(". ");
      const head = cut > 0 ? text.slice(0, cut + 1) : text;
      const rest = cut > 0 ? text.slice(cut + 2) : "";
      const several = win.phones.length > 1;
      const phones = win.phones.map((id) => phoneBlock(id, {
        label: several ? `If ${board.phones[id]?.name || "the station"} read your name` : `${board.phones[id]?.name || "Station"} ${win.action === "text" ? "text line" : "line"}`,
        big: !several,
        textToo: win.action === "text",
      })).join("");
      return `
        <p class="label label-live"><span class="live-mark" aria-hidden="true"></span>On the air now</p>
        <${headTag}${index === 0 ? ' id="today-head"' : ""} class="status live-head">${esc(head)}</${headTag}>
        ${rest ? `<p class="live-rest">${esc(rest)}</p>` : ""}
        <div class="live-phones">${phones}</div>
        <p class="live-until">This window runs until about ${esc(sayTime(item.end))}. ${win.action === "text" ? "Text opens a blank message. You type the keyword and send it yourself." : "Call opens your dialer. You place the call yourself."}</p>
        <p class="next-more"><a href="#c-${esc(win.contestId)}" data-jump="c-${esc(win.contestId)}">How this one works</a></p>`;
    }).join('<hr class="rule">');
    html = `
      <div class="live">${blocks}</div>
      <div class="status-aside">
        <p class="status-small"><strong>${esc(status.head)}</strong> ${status.note}</p>
        ${action}
        ${cashLine(p)}
      </div>
      ${nextHtml}`;
  } else {
    html = `
      <p class="greeting">${esc(greeting(p))}</p>
      <h1 id="today-head" class="status">${headHtml}</h1>
      <p class="status-note">${status.note}</p>
      ${action}
      ${cashLine(p)}
      ${nextHtml}
      ${todoLine(p)}`;
  }
  html += `<p class="checked">${esc(checkedLine(p))}</p>`;
  $("today-body").innerHTML = html;
  ui.countdownTarget = next ? next.instant : null;
}

function tickCountdown() {
  const element = $("countdown");
  if (element && ui.countdownTarget) element.innerHTML = countdownHtml(ui.countdownTarget);
}

// ---- 2. Coming up --------------------------------------------------------

function dateBlock(ymd) {
  return `<div class="agenda-date"><span class="agenda-num">${Number(ymd.slice(8))}</span><span class="agenda-dow">${esc(sayWeekdayShort(ymd))} ${esc(sayMonthShort(ymd))}</span></div>`;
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
  const week = agenda(board, p.ymd, 7);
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
    parts.push('<p class="agenda-empty">Nothing with a confirmed time is on the air this week.</p>');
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
      : `Names are read from ${sayDay(callback.from, p.y)}. When you hear yours, call the station that read it.`;
    parts.push(`<div class="callbacks">
      <h3 class="callbacks-head">Cash contest callback lines</h3>
      <p class="callbacks-lead">${esc(lead)}</p>
      <ul class="callbacks-list">
        ${callback.phones.map((id) => {
          const phone = board.phones[id];
          const tel = phone && safeTel(phone.tel);
          if (!tel) return "";
          return `<li class="callback">
            <span class="callback-label">If ${esc(phone.name)} read your name</span>
            <span class="callback-number">${esc(phone.show)}</span>
            <span class="callback-actions"><a class="link" href="tel:${tel}" aria-label="Call ${esc(phone.name)}">Call</a><button type="button" class="link" data-copy="${esc(phone.show)}" aria-label="Copy the ${esc(phone.name)} number">Copy</button></span>
          </li>`;
        }).join("")}
      </ul>
    </div>`);
  }
  parts.push(`<p class="checked">${esc(checkedLine(p))}</p>`);
  $("dial-body").innerHTML = parts.join("");
}

// ---- 4. Contest board ----------------------------------------------------

function statusLine(contest, p) {
  const status = contestStatus(contest, p.ymd);
  switch (status.state) {
    case "opens":
      return { key: "soon", text: `Opens ${sayDay(status.date, p.y)}.` };
    case "closes":
      return { key: "open", text: `Open. Entries close ${sayDay(status.date, p.y)}.` };
    case "closed":
      return { key: "closed", text: `Closed ${sayDay(status.date, p.y)}.` };
    case "unconfirmed":
      return { key: "unconfirmed", text: "Unconfirmed. This may not be running this week." };
    default:
      return { key: "open", text: "Open." };
  }
}

function contestHtml(contest, p, open) {
  const status = statusLine(contest, p);
  const steps = Array.isArray(contest.steps) ? contest.steps : [];
  const pageLink = extLink(contest.link, "Station page", "link");
  const rulesLink = extLink(contest.rules, "Official rules", "link");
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
        <summary><span class="fold-title">How to enter</span></summary>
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
  $("foot-checked").textContent = checkedLine(p);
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
  return `<p class="win-wait">Started a ${esc(tierFor(win.value).words.replace(" ", "-").replace(/s$/, ""))} wait. Clear ${esc(sayDay(until, p.y))}.</p>`;
}

function winForm(win, p) {
  const editing = Boolean(win);
  const yearOnly = ui.form.yearOnly;
  const stationOptions = Object.entries(STATION_NAMES)
    .map(([id, name]) => `<option value="${id}"${(win?.station || "now") === id ? " selected" : ""}>${esc(name)}</option>`)
    .join("");
  return `
    <form class="winform" id="winform" novalidate>
      <h3 class="winform-head">${editing ? "Edit this win" : "Add a win"}</h3>
      <label class="field">
        <span class="field-label">What you won</span>
        <input type="text" name="prize" maxlength="140" autocomplete="off" autocapitalize="sentences" enterkeyhint="next" value="${esc(win?.prize || "")}">
      </label>
      <label class="field">
        <span class="field-label">Station</span>
        <select name="station">${stationOptions}</select>
      </label>
      <label class="field"${yearOnly ? " hidden" : ""} data-date-field>
        <span class="field-label">Date you won</span>
        <input type="date" name="date" max="${esc(p.ymd)}" value="${esc(win?.date || (editing ? "" : p.ymd))}">
      </label>
      <label class="field"${yearOnly ? "" : " hidden"} data-year-field>
        <span class="field-label">Year you won</span>
        <input type="text" name="year" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(win?.year || "")}">
      </label>
      <label class="check check-inline"><input type="checkbox" name="yearOnly"${yearOnly ? " checked" : ""}><span>I only remember the year</span></label>
      <label class="field">
        <span class="field-label">Value in dollars</span>
        <input type="text" name="value" inputmode="decimal" autocomplete="off" enterkeyhint="done" value="${esc(hasValue(win || {}) ? win.value : "")}">
        <span class="field-hint">Leave it blank if you don't know yet. The desk will not guess.</span>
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
  const flag = win.confirm
    ? `<p class="win-flag">${hasValue(win) ? "Confirm the date." : "Confirm the date and add the value."}</p>`
    : hasValue(win) ? "" : '<p class="win-flag">Add the value when you know it.</p>';
  return `
    <li class="win" id="win-${esc(win.id)}">
      <div class="win-main">
        <p class="win-prize">${esc(win.prize)}</p>
        <p class="win-meta">${esc(STATION_NAMES[win.station] || STATION_NAMES.other)}, ${esc(winWhen(win, p))}</p>
        ${flag}
        ${winWait(win, p)}
      </div>
      <p class="win-value${hasValue(win) ? "" : " win-value-none"}">${hasValue(win) ? esc(money(win.value)) : "No value yet"}</p>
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
  const yearHtml = valued
    ? `<p class="year-total">${esc(money(year.total))}</p>
      <p class="year-label">from these three stations in ${p.y}, across ${plural(valued, "win")}.${waiting}</p>`
    : `<p class="year-label">${year.unvalued ? `No prize values are logged for ${p.y} yet.${waiting}` : `Nothing is logged for ${p.y} yet.`}</p>`;
  const parts = [];
  parts.push(`
    <blockquote class="before">
      <p>About 30 Disneyland tickets and a stack of concert tickets.</p>
      <footer>Before the desk, by Tanner's count</footer>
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
      <p class="backup-lead">Your wins stay on this phone and are never sent anywhere.</p>
      <div class="backup-actions">
        <button type="button" class="link" data-copy-list>Copy my list</button>
        <button type="button" class="link" data-export>Export</button>
        <button type="button" class="link" data-import>Import</button>
        <input type="file" id="import-file" accept="application/json,.json" hidden>
      </div>
    </div>`);
  $("wins-body").innerHTML = parts.join("");
}

function readForm(form, p) {
  const data = new FormData(form);
  const prize = String(data.get("prize") || "").trim();
  if (!prize) return { error: "Say what you won, in a few words.", focus: "prize" };
  const yearOnly = data.get("yearOnly") === "on";
  let date = null;
  let year = null;
  if (yearOnly) {
    year = Number(String(data.get("year") || "").trim());
    if (!Number.isInteger(year) || year < 1950 || year > p.y) return { error: `Enter the year as four digits, ${p.y} or earlier.`, focus: "year" };
    // A win from this year can still be holding her, and a wait can only be counted from a date.
    if (year === p.y) return { error: "For a win this year, pick the date so the wait can be counted.", focus: "year" };
  } else {
    date = String(data.get("date") || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Pick the date you won, or tick the box if you only remember the year.", focus: "date" };
    if (date > p.ymd) return { error: "That date is still ahead. Pick today or earlier.", focus: "date" };
  }
  const valueText = String(data.get("value") || "").replace(/[$,\s]/g, "");
  let value = null;
  if (valueText !== "") {
    value = Number(valueText);
    if (!Number.isFinite(value) || value < 0) return { error: "Enter the value as a number, like 120, or leave it blank.", focus: "value" };
  }
  return { win: { prize, station: String(data.get("station") || "now"), date, year, value } };
}

function submitWin(form) {
  const p = pacificParts(nowDate());
  const result = readForm(form, p);
  if (result.error) {
    $("form-error").textContent = result.error;
    form.elements[result.focus]?.focus();
    return;
  }
  const editingId = ui.form.id;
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
  if (!save()) ui.winsNote += " This phone is not saving right now, so it will not be kept.";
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
  const text = exportWins(state, p.ymd);
  const name = `contest-desk-wins-${p.ymd}.json`;
  try {
    const file = new File([text], name, { type: "application/json" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "Contest Desk wins" });
      return "Your list is ready to save. Choose Save to Files to keep it.";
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
  return [p.ymd, live, next ? `${next.window.id}@${next.ymd}@${next.at}` : "", greeting(p), checkedInfo(p).old].join("|");
}

function renderAll(force = false) {
  const p = pacificParts(nowDate());
  const key = situationKey(p);
  if (!force && key === ui.key) return;
  const dayChanged = !ui.key.startsWith(p.ymd);
  ui.key = key;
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
    }
  }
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

function openForm(id, yearOnly = false) {
  const win = state.wins.find((w) => w.id === id);
  ui.form = { id: win ? win.id : "new", yearOnly: win ? !win.date && Boolean(win.year) : yearOnly };
  ui.winsNote = "";
  renderWins(pacificParts(nowDate()));
  const form = $("winform");
  if (!form) return;
  form.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  const field = win && !hasValue(win) ? form.elements.value : form.elements.prize;
  field.focus({ preventScroll: true });
}

// ---- events --------------------------------------------------------------

document.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-jump],[data-copy],[data-edit],[data-remove],[data-add],[data-add-year],[data-cancel],[data-copy-list],[data-export],[data-import]");
  if (!target) return;
  const p = pacificParts(nowDate());
  const data = target.dataset;

  if (data.jump !== undefined) {
    // Scroll without touching the address, so a link she was given keeps working if she
    // adds the desk to her Home Screen afterwards.
    event.preventDefault();
    jumpTo(data.jump);
  } else if (data.copy !== undefined) {
    const ok = await copyText(data.copy);
    const label = target.textContent;
    target.textContent = ok ? "Copied" : "Press and hold the number to copy";
    say(ok ? `Copied ${data.copy}` : "Copy is not available here. Press and hold the number instead.");
    setTimeout(() => {
      if (target.isConnected) target.textContent = label;
    }, 2200);
  } else if (data.edit !== undefined) {
    openForm(data.edit);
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
      ui.winsNote = gone ? `Removed ${gone.prize}.` : "";
      ui.focusAfter = "wins-note";
      save();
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
    ui.winsNote = ok ? "Your list is copied. Paste it into Notes or a message to yourself." : "Copy is not available here. Use Export instead.";
    $("wins-note").textContent = ui.winsNote;
  } else if (data.export !== undefined) {
    ui.winsNote = await exportFile(p);
    $("wins-note").textContent = ui.winsNote;
  } else if (data.import !== undefined) {
    $("import-file").click();
  }
});

document.addEventListener("change", async (event) => {
  const target = event.target;
  if (target.matches("[data-check]")) {
    state.checks[target.dataset.check] = target.checked;
    save();
    renderToday(pacificParts(nowDate()));
  } else if (target.name === "yearOnly") {
    const form = target.form;
    ui.form.yearOnly = target.checked;
    form.querySelector("[data-date-field]").hidden = target.checked;
    form.querySelector("[data-year-field]").hidden = !target.checked;
    (target.checked ? form.elements.year : form.elements.date).focus();
  } else if (target.id === "import-file" && target.files && target.files[0]) {
    try {
      const result = importWins(state, await target.files[0].text());
      ui.winsNote = `Brought in ${plural(result.added, "win")}.${result.skipped ? ` ${plural(result.skipped, "win")} already here or unreadable.` : ""}`;
      save();
    } catch (error) {
      ui.winsNote = "That file is not a Contest Desk backup. Pick the file you saved with Export.";
    }
    target.value = "";
    renderAll(true);
    say(ui.winsNote);
  }
});

// Saving a win happens here, on this phone. Nothing is submitted anywhere.
document.addEventListener("submit", (event) => {
  event.preventDefault();
  if (event.target.id === "winform") submitWin(event.target);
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

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  renderAll();
  if (Date.now() - lastFetch > REFRESH_AFTER_MS) loadBoard();
});

window.addEventListener("online", () => loadBoard());

// ---- start ---------------------------------------------------------------

function start() {
  // A link from the printed card can carry her first wins in its fragment.
  const gifted = readGift(location.hash);
  if (gifted.length && acceptGift(state, gifted)) save();

  renderAll(true);
  loadBoard();
  setInterval(() => {
    renderAll();
    tickCountdown();
  }, 1000);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

start();
