// Everything the desk remembers lives in one versioned localStorage key on her phone.
// Nothing here is ever sent anywhere.
//
// Version history
//   0  (never shipped) a bare array of wins
//   1  { v: 1, wins: [], checks: {}, starters: [], board: null, boardSavedAt: null }
//
// To change the shape: bump VERSION, add a step to MIGRATIONS that turns the previous
// shape into the new one, and never drop a field a win already has.
//
// A list written by a newer desk than this one is shown but never cleaned and never
// written back (see createStore), because this desk cannot know what the new fields mean.
//
// Saved text that cannot be read at all (not JSON, or not a list of wins in any shape this
// desk has written) is copied to KEPT_KEY as it stands before anything is written over it.

import { isYmd } from "./time.js";

export const KEY = "contest-desk";
// Where saved text that could not be read is put aside, untouched, before a new list is started.
export const KEPT_KEY = "contest-desk-kept";
export const VERSION = 1;

export const STATIONS = ["now", "knci", "mix", "other"];

/** The earliest year a win can be dated, and the most a prize can be said to be worth. */
export const FIRST_YEAR = 1950;
export const MAX_VALUE = 1000000;

export function emptyState() {
  return { v: VERSION, wins: [], checks: {}, starters: [], board: null, boardSavedAt: null };
}

let counter = 0;
export function newId() {
  counter += 1;
  return `w${Date.now().toString(36)}${counter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** Turn anything win-shaped into a clean win, or null when it has no prize. Unknown fields are kept. */
export function cleanWin(raw) {
  if (!raw || typeof raw !== "object") return null;
  const prize = typeof raw.prize === "string" ? raw.prize.trim().slice(0, 140) : "";
  if (!prize) return null;
  const date = isYmd(raw.date) ? raw.date : null;
  const yearNumber = Number(raw.year);
  const year = !date && Number.isInteger(yearNumber) && yearNumber >= FIRST_YEAR && yearNumber <= 2100 ? yearNumber : null;
  let value = null;
  if (raw.value !== null && raw.value !== undefined && raw.value !== "") {
    const number = Number(raw.value);
    if (Number.isFinite(number) && number >= 0) value = Math.round(number * 100) / 100;
  }
  return {
    ...raw,
    id: typeof raw.id === "string" && raw.id ? raw.id : newId(),
    prize,
    station: STATIONS.includes(raw.station) ? raw.station : "other",
    date,
    year,
    value,
    confirm: raw.confirm === true,
  };
}

// ---- the win form ------------------------------------------------------------

/**
 * Check what she typed into the win form. `fields` is the form's text as it stands:
 * { prize, station, yearOnly, date, year, value }. `today` is the Pacific day, { ymd, y }.
 * Returns { win } when it can be saved, or { error, focus } with the words to show and the
 * name of the field at fault.
 */
export function readWin(fields, today) {
  const prize = String(fields.prize || "").trim();
  if (!prize) return { error: "Say what you won, in a few words.", focus: "prize" };
  let date = null;
  let year = null;
  if (fields.yearOnly) {
    const yearText = String(fields.year || "").trim();
    year = /^\d{4}$/.test(yearText) ? Number(yearText) : NaN;
    if (!Number.isInteger(year) || year > today.y) return { error: `Enter the year as four digits, ${today.y} or earlier.`, focus: "year" };
    if (year < FIRST_YEAR) return { error: `That year is too far back. Enter ${FIRST_YEAR} or later.`, focus: "year" };
    // A win from this year can still be holding her, and a wait can only be counted from a date.
    if (year === today.y) return { error: "For a win this year, pick the date so the wait can be counted.", focus: "year" };
  } else {
    date = String(fields.date || "");
    if (!isYmd(date)) return { error: "Pick the date you won, or tick the box if you only remember the year.", focus: "date" };
    if (date > today.ymd) return { error: "That date is still ahead. Pick today or earlier.", focus: "date" };
    if (date < `${FIRST_YEAR}-01-01`) return { error: `That date is too far back. Pick a date in ${FIRST_YEAR} or later.`, focus: "date" };
  }
  const typed = String(fields.value || "").replace(/[$\s]/g, "");
  // A comma is read only as the mark between thousands: "1,080.50". Typed any other way
  // ("1.200,50") the figure could be a thousand times out, so it is asked for again.
  if (typed.includes(",") && !/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(typed)) return { error: "Enter the value as a number, like 120, or leave it blank.", focus: "value" };
  const valueText = typed.replace(/,/g, "");
  let value = null;
  if (valueText !== "") {
    // Plain digits with at most one decimal point. Nothing else is read as a number.
    value = /^(?:\d+\.?\d*|\.\d+)$/.test(valueText) ? Number(valueText) : NaN;
    if (!Number.isFinite(value)) return { error: "Enter the value as a number, like 120, or leave it blank.", focus: "value" };
    if (value > MAX_VALUE) return { error: "That value is too large. Enter $1,000,000 or less, or leave it blank.", focus: "value" };
  }
  return { win: { prize, station: String(fields.station || "now"), date, year, value } };
}

const MIGRATIONS = {
  // 0 -> 1: a bare list of wins becomes the versioned object.
  0: (old) => ({ ...emptyState(), wins: Array.isArray(old) ? old : Array.isArray(old?.wins) ? old.wins : [] }),
};

/** Bring any stored value forward to the current shape without losing wins. */
export function migrate(stored) {
  if (stored === null || stored === undefined) return emptyState();
  let data = stored;
  let version = Array.isArray(data) || typeof data !== "object" || !Number.isInteger(data.v) ? 0 : data.v;
  while (version < VERSION) {
    data = MIGRATIONS[version](data);
    version += 1;
    data.v = version;
  }
  // Written by a newer desk than this one: keep every field, read the ones we know.
  const base = emptyState();
  return {
    ...base,
    ...data,
    wins: (Array.isArray(data.wins) ? data.wins : []).map(cleanWin).filter(Boolean),
    checks: data.checks && typeof data.checks === "object" ? data.checks : {},
    starters: Array.isArray(data.starters) ? data.starters : [],
  };
}

/** Is this stored value a list in a shape some desk has written: a bare list, or an object whose wins are a list? */
export function isReadable(stored) {
  if (Array.isArray(stored)) return true;
  if (!stored || typeof stored !== "object") return false;
  return stored.wins === undefined || Array.isArray(stored.wins);
}

/**
 * Put text that could not be read aside, exactly as it is, and return the key it is under.
 * A copy kept earlier is never written over: a second damaged list goes beside the first.
 * Throws when it cannot be kept, so the caller never writes over the only copy.
 */
export function keepAside(storage, text) {
  for (let n = 1; n <= 20; n += 1) {
    const key = n === 1 ? KEPT_KEY : `${KEPT_KEY}-${n}`;
    const have = storage.getItem(key);
    if (have === text) return key;
    if (have === null || have === undefined) {
      storage.setItem(key, text);
      if (storage.getItem(key) !== text) throw new Error("not kept");
      return key;
    }
  }
  throw new Error("no room to keep it");
}

/** Was this stored value written by a desk newer than this one? */
export function isNewer(stored) {
  return Boolean(stored) && typeof stored === "object" && !Array.isArray(stored) && Number.isInteger(stored.v) && stored.v > VERSION;
}

/**
 * A store over any Storage-like object. Falls back to memory when storage throws or is missing.
 *
 *   state        what the page reads and changes. Always the same object, so it can be held.
 *   persistent   false when nothing this tab changes will be kept
 *   newer        true when the stored list was written by a newer desk than this one. It is
 *                shown, but never cleaned and never written, so an old copy of the page
 *                cannot damage what the new one saved. `persistent` is false then too.
 *   damaged      true when the saved text could not be read. It was copied to KEPT_KEY as it
 *                stood, and this desk started a new list in its place.
 *   save()       write the state. Returns false when it was not kept.
 *   sync()       take in what another tab saved. Returns true when the state changed.
 */
export function createStore(storage) {
  let persistent = true;
  let newer = false;
  let damaged = false;
  let state;
  // The exact text this tab last read from or wrote to the key. Anything else found there
  // was put there by another tab.
  let lastText = null;

  const write = () => {
    const text = JSON.stringify(state);
    storage.setItem(KEY, text);
    lastText = text;
  };

  try {
    if (!storage) throw new Error("no storage");
    const text = storage.getItem(KEY);
    let stored = null;
    if (text) {
      let readable = false;
      try {
        stored = JSON.parse(text);
        readable = stored === null || isReadable(stored);
      } catch (error) {
        readable = false;
      }
      if (!readable) {
        // Kept aside first. If that fails, this throws and nothing is written over the text.
        keepAside(storage, text);
        damaged = true;
        stored = null;
      }
    }
    state = migrate(stored);
    lastText = text ?? null;
    if (isNewer(stored)) {
      newer = true;
      persistent = false;
    } else {
      // A win this desk cannot read (one with no prize) is left out of what it writes, so
      // the text is kept aside as it was before the first write.
      const had = Array.isArray(stored) ? stored.length : Array.isArray(stored?.wins) ? stored.wins.length : 0;
      if (state.wins.length < had) {
        keepAside(storage, text);
        // Not one win in it could be read: that is a list this desk could not read at all.
        if (!state.wins.length) damaged = true;
      }
      // Prove we can write, so a full or blocked store is noticed now and not on her first win.
      write();
    }
  } catch (error) {
    persistent = false;
    state = state || emptyState();
  }
  return {
    get state() {
      return state;
    },
    get persistent() {
      return persistent;
    },
    get newer() {
      return newer;
    },
    get damaged() {
      return damaged;
    },
    save() {
      if (!persistent) return false;
      try {
        write();
        return true;
      } catch (error) {
        // The board copy is the only large thing in here. Let it go before giving up on her wins.
        try {
          state.board = null;
          write();
          return true;
        } catch (again) {
          persistent = false;
          return false;
        }
      }
    },
    /**
     * Two tabs each hold their own copy of the list, and a save writes the whole of it.
     * Call this before changing anything, and whenever the page comes back into view, so a
     * tab never saves an old copy over a win that was added in another one.
     *
     * Every change is saved as it is made, so there is never anything unsaved here to lose.
     * A tab that could not save keeps what it has in memory and takes nothing in. A key that
     * has gone missing is left to the next save to put back, never read as an empty list.
     */
    sync() {
      if (!persistent) return false;
      let text;
      try {
        text = storage.getItem(KEY);
      } catch (error) {
        return false;
      }
      if (text === null || text === undefined || text === lastText) return false;
      let stored;
      let next;
      try {
        stored = JSON.parse(text);
        next = migrate(stored);
      } catch (error) {
        return false;
      }
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, next);
      lastText = text;
      if (isNewer(stored)) {
        newer = true;
        persistent = false;
      }
      return true;
    },
  };
}

// ---- backup --------------------------------------------------------------

/** Does this win from a file carry a date or year the win form would refuse? */
function badDate(raw, today) {
  if (!raw || typeof raw !== "object") return false;
  const date = raw.date;
  if (date !== null && date !== undefined && date !== "") {
    if (!isYmd(date)) return true;
    if (date < `${FIRST_YEAR}-01-01`) return true;
    if (today && date > today) return true;
    return false;
  }
  const year = raw.year;
  if (year !== null && year !== undefined && year !== "") {
    const number = Number(year);
    if (!Number.isInteger(number) || number < FIRST_YEAR) return true;
    if (today && number > Number(today.slice(0, 4))) return true;
  }
  return false;
}

/**
 * The backup file's text. With { starters: true } it also lists the starter links already offered
 * on this phone, so a starter win she removed does not come back on a new one.
 */
export function exportWins(state, stamp, { starters = false } = {}) {
  const file = { app: "contest-desk", v: VERSION, exported: stamp, wins: state.wins };
  if (starters) file.starters = Array.isArray(state.starters) ? state.starters : [];
  return JSON.stringify(file, null, 2);
}

/**
 * Merge wins from a backup file's text. Returns { added, skipped, updated } or throws on
 * unreadable text. `updated` counts wins already on this phone that the file's copy replaced.
 * A win the form would refuse for its date (a day that does not exist, one before 1950, or
 * one after `today`) is skipped, and so is a second win with an id the file has used already.
 */
export function importWins(state, text, today = null) {
  const data = JSON.parse(text);
  const incoming = Array.isArray(data) ? data : Array.isArray(data?.wins) ? data.wins : null;
  if (!incoming) throw new Error("no wins in file");
  // Two wins can look exactly alike (the same tickets won twice in a year), so a win in the
  // file is "already here" only if its id is here, or if a look-alike on this phone has not
  // already been paired with another win from the file.
  const look = (win) => JSON.stringify([win.prize, win.date, win.year, win.station]);
  const ids = new Set(state.wins.map((win) => win.id));
  const spare = new Map();
  for (const win of state.wins) spare.set(look(win), (spare.get(look(win)) || 0) + 1);
  const take = (win) => spare.set(look(win), spare.get(look(win)) - 1);
  let added = 0;
  let skipped = 0;
  let updated = 0;
  const rest = [];
  const seen = new Set();
  for (const raw of incoming) {
    const win = badDate(raw, today) ? null : cleanWin(raw);
    const twice = Boolean(win) && typeof raw.id === "string" && raw.id !== "" && seen.has(raw.id);
    if (win && !twice && typeof raw.id === "string" && raw.id !== "") seen.add(raw.id);
    if (!win || twice) {
      skipped += 1;
    } else if (ids.has(win.id)) {
      const index = state.wins.findIndex((have) => have.id === win.id);
      const have = state.wins[index];
      if (have && have.confirm === true && win.confirm !== true) {
        // This phone still holds the win as it first arrived, waiting to be confirmed, and
        // the file holds the copy she has already corrected. Hers is the one to keep.
        if (spare.get(look(have)) > 0) take(have);
        state.wins[index] = win;
        updated += 1;
      } else {
        skipped += 1;
        if (spare.get(look(win)) > 0) take(win);
      }
    } else {
      rest.push(win);
    }
  }
  for (const win of rest) {
    if (spare.get(look(win)) > 0) {
      skipped += 1;
      take(win);
    } else {
      // The same id twice in one file would give two rows that edit and remove as one.
      if (ids.has(win.id)) win.id = newId();
      state.wins.push(win);
      ids.add(win.id);
      added += 1;
    }
  }
  // Starter links already offered on the phone the file came from count as offered here too.
  if (Array.isArray(data?.starters)) {
    if (!Array.isArray(state.starters)) state.starters = [];
    for (const id of data.starters) {
      if (typeof id === "string" && id && !state.starters.includes(id)) state.starters.push(id);
    }
  }
  return { added, skipped, updated };
}

// ---- a starter link ---------------------------------------------------------
// A link can carry a few wins in its fragment (the part after #), which never leaves the
// phone. The printed card uses this so her list starts with something in it without any
// win being written into this public site. Each starter win is added once, and stays gone
// if she removes it.

const STARTER = /[#&]starter=([A-Za-z0-9_-]+)/;
export const STARTER_MOST = 50;

export function readStarter(hash) {
  const match = STARTER.exec(hash || "");
  if (!match) return [];
  try {
    const base64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(data?.w)) return [];
    // A link is a handful of wins. Anything past the first fifty is not taken.
    return data.w
      .slice(0, STARTER_MOST)
      .map((row, index) => {
        if (!Array.isArray(row)) return null;
        const [prize, station, date, value] = row;
        const win = cleanWin({ id: `starter-${index}-${String(date || "")}`, prize, station, date, value, confirm: true });
        return win;
      })
      .filter(Boolean);
  } catch (error) {
    return [];
  }
}

/** Add starter wins that have not been offered before. Returns how many were added. */
export function acceptStarter(state, wins) {
  let added = 0;
  for (const win of wins) {
    if (state.starters.includes(win.id)) continue;
    state.starters.push(win.id);
    if (state.wins.some((have) => have.id === win.id)) continue;
    state.wins.push(win);
    added += 1;
  }
  return added;
}
