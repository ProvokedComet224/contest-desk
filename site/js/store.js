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

import { isYmd } from "./time.js";

export const KEY = "contest-desk";
export const VERSION = 1;

export const STATIONS = ["now", "knci", "mix", "other"];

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
  const year = !date && Number.isInteger(yearNumber) && yearNumber >= 1950 && yearNumber <= 2100 ? yearNumber : null;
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
 *   save()       write the state. Returns false when it was not kept.
 *   sync()       take in what another tab saved. Returns true when the state changed.
 */
export function createStore(storage) {
  let persistent = true;
  let newer = false;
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
    const stored = text ? JSON.parse(text) : null;
    state = migrate(stored);
    lastText = text ?? null;
    if (isNewer(stored)) {
      newer = true;
      persistent = false;
    } else {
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
 */
export function importWins(state, text) {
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
  for (const raw of incoming) {
    const win = cleanWin(raw);
    if (!win) {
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

export function readStarter(hash) {
  const match = STARTER.exec(hash || "");
  if (!match) return [];
  try {
    const base64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(data?.w)) return [];
    return data.w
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
