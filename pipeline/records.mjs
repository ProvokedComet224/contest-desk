// What is on the board, where each entry's facts come from, and what still needs reading.
//
// Three things meet here:
//   data/overlay.json    hand-kept. Gives contests their stable ids, joins one contest that
//                        runs under several names on several stations, pins an entry that
//                        has no current page, and holds the labels and sentences a person wrote.
//   data/raw/            what the stations' API said on the last good fetch.
//   data/contests/       one checked record per contest: the facts, and the exact version of
//                        the station's text they were checked against (the "basis").
//
// A record is used as long as its basis still matches the station's text. When the page's
// `modified` stamp or the rules file changes, the contest is listed for extraction again.
// Until it is read again, its facts are kept only if the new page still supports every
// one of them (stillStands below); otherwise the contest is shown with no details.

import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { fileKey, paths, readJson } from "./config.mjs";
import { readIndex, readRaw, sha256 } from "./fetch.mjs";
import { locate, pageFacts } from "./text.mjs";

export const recordName = (station, slug) => `${station}--${fileKey(slug)}.json`;
export const recordFile = (root, station, slug) => join(paths(root).contests, recordName(station, slug));
export const inboxFile = (root, station, slug) => join(paths(root).extracted, recordName(station, slug));

/** The version of the station's text a set of facts belongs to. */
export function basisOf(raw) {
  return {
    modified: raw.meta.modified,
    rulesUrl: raw.meta.rules?.url ?? null,
    rulesSha256: raw.meta.rules?.sha256 ?? null,
    // The words themselves. If a page is saved again without a word changing, this stays the same.
    textSha256: sha256(`${raw.pageText}\u0000${raw.rulesText ?? ""}`),
    // What the page names: its numbers, phone numbers, days, times, months and words of notice (see stillStands).
    pageFacts: pageFacts(raw.pageText),
  };
}

const KINDS = [
  ["numbers", "a number", String],
  ["phones", "a phone number", String],
  ["days", "a day of the week", (d) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d]],
  ["times", "a time of day", (t) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`],
  ["notices", "a word about a change of plan", String],
  ["months", "a month", (m) => ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m - 1]],
];

/**
 * The station saved a contest's page again. Do the checked facts still stand on it?
 *
 * A station touches these pages often: a winner's name, a typo, a sponsor's line. The
 * facts are kept through such an edit only while the station's own current text still
 * supports them, and that is decided by plain rules, on the new page alone:
 *
 *   1. the page links the same rules file as before (most of a contest's facts rest on it),
 *      and a rules file that was read on this run is the one the record was checked against
 *   2. every line of the page the record quotes is still on the page, word for word
 *   3. the page names exactly the numbers, phone numbers, days of the week, times of day
 *      and months it named when the record was checked: none new, none gone. So an edit
 *      that moves a date, changes or adds a time, an amount, a deadline or a number to
 *      call can never pass, wherever on the page it is made. Nor can one that starts to
 *      say the plan has changed ("postponed", "cancelled", "new dates").
 *
 * Returns null when the facts stand, or the reason they do not, in words for the review list.
 */
export function stillStands(record, raw) {
  const basis = basisOf(raw);
  if (record.basis.rulesUrl !== basis.rulesUrl) return "the page links a different rules file";
  if (basis.rulesSha256 !== null && record.basis.rulesSha256 !== basis.rulesSha256) return "the rules file is not the one the facts were checked against";
  const was = record.basis.pageFacts;
  if (!was || typeof was !== "object") return "the record does not say what the page named when it was checked";
  for (const [kind, what, say] of KINDS) {
    const before = Array.isArray(was[kind]) ? was[kind] : null;
    if (!before) return "the record does not say what the page named when it was checked";
    const added = basis.pageFacts[kind].filter((item) => !before.includes(item));
    const gone = before.filter((item) => !basis.pageFacts[kind].includes(item));
    if (added.length) return `the page now names ${what} it did not name before (${added.slice(0, 5).map(say).join(", ")})`;
    if (gone.length) return `the page no longer names ${what} it named before (${gone.slice(0, 5).map(say).join(", ")})`;
  }
  const quotes = [
    ...(Array.isArray(record.contest?.sources) ? record.contest.sources : []).filter((source) => source.url === raw.meta.link && typeof source.quote === "string").map((source) => source.quote),
    ...(Array.isArray(record.supports) ? record.supports : []).filter((quote) => typeof quote === "string"),
  ];
  if (!quotes.length) return "the record quotes no line of the page, so there is nothing to hold it to";
  for (const quote of quotes) if (!locate(raw.pageText, quote)) return `a line the facts rest on is no longer on the page: "${quote}"`;
  return null;
}

/** Why a record no longer matches the station's text, or null when it still does. */
export function changed(record, basis) {
  if (!record) return "new";
  if (record.basis.modified !== basis.modified) return "page changed";
  if (record.basis.rulesUrl !== basis.rulesUrl) return "rules changed";
  // The stations refuse the rules file to the pipeline, and data/raw/ is not kept in the
  // repository. So a file that could not be read this run is not a change: the facts
  // stand while the page's own stamp and the rules address are the same. Only a file
  // that was read, and differs, counts.
  if (basis.rulesSha256 !== null && record.basis.rulesSha256 !== basis.rulesSha256) return "rules changed";
  return null;
}

export const readRecord = (root, station, slug) => readJson(recordFile(root, station, slug), null);

export function writeRecord(root, record) {
  mkdirSync(paths(root).contests, { recursive: true });
  writeFileSync(recordFile(root, record.station, record.slug), `${JSON.stringify(record, null, 2)}\n`);
}

/**
 * A board id for a contest the overlay does not name: the station and the slug. It is
 * worked out from those two alone, so it is the same on every run. The page keeps her
 * ticks and notes under this id, so it must never change while the slug does not. A slug
 * too long for an id is cut, with a few characters of its hash so two long slugs cannot meet.
 */
export function autoId(station, slug) {
  const plain = `${station}-${fileKey(slug).replace(/_/g, "-")}`.replace(/-+/g, "-").replace(/-$/, "");
  return plain.length <= 64 ? plain : `${plain.slice(0, 55).replace(/-$/, "")}-${sha256(`${station}/${slug}`).slice(0, 8)}`;
}

/**
 * The board's entries, in board order: the overlay's contests first, in the overlay's
 * order, then any running contest the overlay does not name, station by station.
 *
 * Each entry is { id, overlay, pinned } or { id, overlay, members, primary }, where a
 * member is { station, slug, name, raw } for a slug that is running now, and `primary`
 * is the first of them: the page the facts are read from. An overlay contest with no
 * member running is left off the board.
 */
export function plan(root, overlay) {
  const running = new Map(); // "station/slug" -> raw
  for (const station of overlay.stationList) {
    for (const slug of readIndex(root, station.id).current) {
      const raw = readRaw(root, station.id, slug);
      if (raw) running.set(`${station.id}/${slug}`, raw);
    }
  }
  const taken = new Set();
  const entries = [];
  for (const item of overlay.contests) {
    if (item.pinned) {
      entries.push({ id: item.id, overlay: item, pinned: item.pinned });
      continue;
    }
    const members = [];
    for (const member of item.members) {
      const key = `${member.station}/${member.slug}`;
      taken.add(key);
      if (running.has(key)) members.push({ ...member, raw: running.get(key) });
    }
    if (members.length) entries.push({ id: item.id, overlay: item, members, primary: members[0], missing: item.members.length - members.length });
  }
  for (const [key, raw] of running) {
    if (taken.has(key)) continue;
    const member = { station: raw.meta.station, slug: raw.meta.slug, raw };
    // The overlay's ids come first. If one of them is already this id, the hash is added.
    let id = autoId(member.station, member.slug);
    if (entries.some((entry) => entry.id === id)) id = `${id.slice(0, 55).replace(/-$/, "")}-${sha256(`${member.station}/${member.slug}`).slice(0, 8)}`;
    entries.push({ id, overlay: null, members: [member], primary: member, missing: 0 });
  }
  return entries;
}

/**
 * What is held over from the board as last published, for a station that could not be
 * read on this run and whose text is not here. data/raw/ is not kept in the repository,
 * so on the daily run a station that fails has no saved text at all: without this its
 * contests would drop off the board and their checked records would be cleared away.
 * Nothing about such a contest can be checked today, so nothing about it changes.
 *
 * Returns { stations, contests, windows, published, stationOf }: the ids of those stations,
 * the published entries whose own page is on one of them (by id), those entries' windows,
 * a way to look up any published entry by id, and the station an address belongs to.
 */
export function heldOver(root, overlay) {
  const where = paths(root);
  const run = readJson(where.lastRun, {});
  const stations = new Set((run.stale || []).filter((id) => Object.hasOwn(overlay.stations, id) && !existsSync(join(where.raw, id, "index.json"))));
  const contests = new Map();
  const stationOf = (url) => {
    try {
      const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
      return overlay.stationList.find((station) => station.host === host)?.id ?? null;
    } catch {
      return null;
    }
  };
  if (!stations.size) return { stations, contests, windows: [], published: () => null, stationOf };
  let board = null;
  try {
    board = readJson(where.board, null);
  } catch {
    board = null; // a board that cannot be read holds nothing over
  }
  const was = Array.isArray(board?.contests) ? board.contests.filter((contest) => contest && typeof contest.id === "string") : [];
  const pinned = new Set(overlay.contests.filter((item) => item.pinned).map((item) => item.id));
  for (const contest of was) {
    if (!pinned.has(contest.id) && stations.has(stationOf(contest.link))) contests.set(contest.id, contest);
  }
  const windows = (Array.isArray(board?.windows) ? board.windows : []).filter((win) => win && contests.has(win.contestId));
  return { stations, contests, windows, published: (id) => was.find((contest) => contest.id === id) ?? null, stationOf };
}

/**
 * Stage 2: diff. Lists the contests whose facts need reading: new ones, and ones whose
 * page or rules changed since their record was checked. Writes data/pending.json and
 * empties the extractor's inbox, so nothing from an earlier run can be mistaken for new.
 */
export function diffRun({ root, overlay, log = console.log }) {
  const where = paths(root);
  const contests = [];
  const held = heldOver(root, overlay);
  for (const entry of plan(root, overlay)) {
    if (entry.pinned) continue;
    // Held over as it was published: its own page could not be read, so there is nothing to read.
    if (held.contests.has(entry.id)) continue;
    const { station, slug, raw } = entry.primary;
    const basis = basisOf(raw);
    const reason = changed(readRecord(root, station, slug), basis);
    if (!reason) continue;
    const dir = join(where.raw, station);
    const rel = (file) => relative(root, file).split("\\").join("/");
    contests.push({
      station,
      slug,
      reason,
      basis,
      page: rel(join(dir, `${fileKey(slug)}.page.txt`)),
      rules: raw.rulesText ? rel(join(dir, `${fileKey(slug)}.rules.txt`)) : null,
      write: rel(inboxFile(root, station, slug)),
    });
  }
  rmSync(where.extracted, { recursive: true, force: true });
  mkdirSync(where.data, { recursive: true });
  writeFileSync(where.pending, `${JSON.stringify({ contests }, null, 2)}\n`);
  for (const item of contests) log(`  needs reading: ${item.station}/${item.slug} (${item.reason})`);
  if (!contests.length) log("  nothing new or changed");
  return contests;
}

/** Remove records for contests that no longer run, so data/contests/ does not pile up. */
export function pruneRecords(root, overlay) {
  const dir = paths(root).contests;
  if (!existsSync(dir)) return [];
  const keep = new Set(plan(root, overlay).filter((entry) => !entry.pinned).map((entry) => recordName(entry.primary.station, entry.primary.slug)));
  // A station that could not be read on this run has not said that anything ended, so
  // none of its records is cleared away, whether or not its last list is in data/raw/.
  const unread = (readJson(paths(root).lastRun, {}).stale || []).map((id) => `${id}--`);
  const removed = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json") || keep.has(name) || unread.some((prefix) => name.startsWith(prefix))) continue;
    rmSync(join(dir, name));
    removed.push(name);
  }
  return removed;
}
