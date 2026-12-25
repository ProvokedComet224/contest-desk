// Everything the desk remembers lives in one versioned localStorage key on her phone.
// Nothing here is ever sent anywhere.
//
// Version history
//   0  (never shipped) a bare array of wins
//   1  { v: 1, wins: [], checks: {}, gifts: [], board: null, boardSavedAt: null }
//
// To change the shape: bump VERSION, add a step to MIGRATIONS that turns the previous
// shape into the new one, and never drop a field a win already has.

import { isYmd } from "./time.js";

export const KEY = "contest-desk";
export const VERSION = 1;

export const STATIONS = ["now", "knci", "mix", "other"];

export function emptyState() {
  return { v: VERSION, wins: [], checks: {}, gifts: [], board: null, boardSavedAt: null };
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
    gifts: Array.isArray(data.gifts) ? data.gifts : [],
  };
}

/** A store over any Storage-like object. Falls back to memory when storage throws or is missing. */
export function createStore(storage) {
  let persistent = true;
  let state;
  try {
    if (!storage) throw new Error("no storage");
    const text = storage.getItem(KEY);
    state = migrate(text ? JSON.parse(text) : null);
    // Prove we can write, so a full or blocked store is noticed now and not on her first win.
    storage.setItem(KEY, JSON.stringify(state));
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
    save() {
      if (!persistent) return false;
      try {
        storage.setItem(KEY, JSON.stringify(state));
        return true;
      } catch (error) {
        // The board copy is the only large thing in here. Let it go before giving up on her wins.
        try {
          state.board = null;
          storage.setItem(KEY, JSON.stringify(state));
          return true;
        } catch (again) {
          persistent = false;
          return false;
        }
      }
    },
  };
}

// ---- backup --------------------------------------------------------------

export function exportWins(state, stamp) {
  return JSON.stringify({ app: "contest-desk", v: VERSION, exported: stamp, wins: state.wins }, null, 2);
}

/** Merge wins from a backup file's text. Returns { added, skipped } or throws on unreadable text. */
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
  const rest = [];
  for (const raw of incoming) {
    const win = cleanWin(raw);
    if (!win) {
      skipped += 1;
    } else if (ids.has(win.id)) {
      skipped += 1;
      if (spare.get(look(win)) > 0) take(win);
    } else {
      rest.push(win);
    }
  }
  for (const win of rest) {
    if (spare.get(look(win)) > 0) {
      skipped += 1;
      take(win);
    } else {
      state.wins.push(win);
      ids.add(win.id);
      added += 1;
    }
  }
  return { added, skipped };
}

// ---- a gift link ---------------------------------------------------------
// A link can carry a few wins in its fragment (the part after #), which never leaves the
// phone. The printed card uses this so her list starts with something in it without any
// win being written into this public site. Each gifted win is added once, and stays gone
// if she removes it.

const GIFT = /[#&]gift=([A-Za-z0-9_-]+)/;

export function readGift(hash) {
  const match = GIFT.exec(hash || "");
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
        const win = cleanWin({ id: `gift-${index}-${String(date || "")}`, prize, station, date, value, confirm: true });
        return win;
      })
      .filter(Boolean);
  } catch (error) {
    return [];
  }
}

/** Add gifted wins that have not been offered before. Returns how many were added. */
export function acceptGift(state, wins) {
  let added = 0;
  for (const win of wins) {
    if (state.gifts.includes(win.id)) continue;
    state.gifts.push(win.id);
    if (state.wins.some((have) => have.id === win.id)) continue;
    state.wins.push(win);
    added += 1;
  }
  return added;
}
