// Stage 4: build. Writes site/board.json in the shape CONTRACT.md describes, the list of
// things for a person to look at (data/needs-review.md), and the run summary
// (data/last-run.json). Plain rules only.
//
// For each contest running now, the facts come from its record in data/contests/, but only
// while that record still matches the station's text:
//
//   record matches the page's `modified` stamp and the rules file   -> use it
//   the stamps moved but not one word of the text changed           -> use it
//   the page was saved again, and it still quotes every line the
//   record rests on, links the same rules file, and names no new
//   day, time, date, amount or phone number (stillStands)           -> use it, and say so
//   anything else (new contest, changed text, no extraction)        -> no details: the
//       title and link from the station, null everywhere else, shown as unconfirmed.
//       The page then says "Details on the station's page".
//
// The overlay adds what a person keeps by hand: stable ids, the joint contest's names,
// the checkbox labels, the pinned entry, and the sentences shown when a window is live.
//
// A station that could not be read on this run changes nothing of its own: its entries are
// held over from site/board.json as last published (heldOver in records.mjs), the board
// names it in `stale`, and `checked` stays at the last run that read all the stations.

import { writeFileSync } from "node:fs";

import { paths, readJson } from "./config.mjs";
import { checkBoard, formatBoard } from "./board.mjs";
import { basisOf, changed, heldOver, plan, pruneRecords, readRecord, stillStands } from "./records.mjs";
import { locate } from "./text.mjs";

export const DEFAULT_EARLY = 5; // minutes a listed time may come early (windows.js uses the same)
export const DEFAULT_LATE = 15; // announcement drift plus a ten-minute callback
const NO_DETAILS = "Title and link from the station's contest list. The details have not been read yet.";

/**
 * Words that came from a station or from the extractor, made inert for the review list.
 * The list becomes a public GitHub issue, so nothing in it may come alive as a link, a
 * mention or markup: the words go inside a code span, with anything that could end it removed.
 */
const inert = (text) => `\`${String(text ?? "").replace(/[`\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 240) || "(nothing)"}\``;

const drop = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

/** Build the board from data/. Returns { board, review, texts } without writing anything. */
export function buildBoard({ root, overlay }) {
  const run = readJson(paths(root).lastRun, {});
  const stations = overlay.stations;
  const review = []; // { about, lines[] } for needs-review.md
  const note = (about, line) => {
    const entry = review.find((item) => item.about === about) || review[review.push({ about, lines: [] }) - 1];
    entry.lines.push(line);
  };
  const contests = [];
  const windows = [];
  const texts = {};
  // What a station that could not be read today keeps from the board as last published.
  const held = heldOver(root, overlay);

  for (const entry of plan(root, overlay)) {
    if (entry.pinned) {
      contests.push({ id: entry.id, ...entry.pinned.contest });
      for (const { id, ...rest } of entry.pinned.windows || []) windows.push({ id, contestId: entry.id, ...rest });
      continue;
    }
    // Its own page is on a station that could not be read: it is held over below, as it
    // was, and not rebuilt from another station's page of the same contest.
    if (held.contests.has(entry.id)) continue;
    const { station, slug, raw } = entry.primary;
    const set = entry.overlay?.set ?? {};
    const about = `${stations[station].name}: ${inert(raw.meta.title)}`;
    texts[entry.id] = `${raw.pageText}\n${raw.rulesText ?? ""}`;

    // Which facts may be used?
    const record = readRecord(root, station, slug);
    const basis = basisOf(raw);
    const why = changed(record, basis);
    let facts = null;
    let lost = null; // why a page that was saved again no longer supports the record
    if (record && !why) facts = record;
    else if (record && record.basis.textSha256 === basis.textSha256) facts = record; // saved again, not one word different
    else if (record && why === "page changed") {
      lost = stillStands(record, raw);
      if (!lost) {
        facts = record;
        note(about, `The station saved this page again (${inert(raw.meta.modified)}). It still has every line the checked facts rest on, links the same rules file, and names no new day, time, date, amount or phone number, so the facts stand. Worth a glance: ${raw.meta.link}`);
      }
    }
    if (!facts) {
      const tried = (run.extraction || []).find((item) => item.station === station && item.slug === slug);
      note(about, `No details on the board (${why}). ${tried?.status === "refused" ? "The extraction was refused." : "It has not been extracted."} Page: ${raw.meta.link}`);
      if (lost) note(about, `The checked facts were set aside: ${inert(lost)}`);
      for (const problem of tried?.problems || []) note(about, `Refused: ${inert(`${problem.field}: ${problem.reason}`)}`);
      if (why === "rules changed" && !raw.meta.rules?.sha256 && raw.meta.rules?.url) {
        note(about, `The rules file changed and the pipeline is not allowed to download it. Save it from your browser and run: npm run pipeline -- rules ${station} ${slug} <file.pdf>  (${raw.meta.rules.url})`);
      }
    } else {
      for (const item of facts.rejected || []) note(about, `Left out: ${inert(`${item.field}: ${item.reason}${item.value ? ` (${item.value})` : ""}`)}`);
      const fresh = (run.extraction || []).find((item) => item.station === station && item.slug === slug && item.status === "accepted");
      if (fresh) note(about, `Read by the extractor on this run. Worth a glance against the page: ${raw.meta.link}`);
    }
    const c = facts?.contest;

    // Sources: the record's page quotes, then the overlay's own, then anything from the rules file.
    const rulesUrl = raw.meta.rules?.url ?? null;
    const recordSources = c ? c.sources : [{ fields: ["title"], url: raw.meta.link, quote: null, note: NO_DETAILS }];
    const overlaySources = [];
    // One contest under several names: a station of it that could not be read today keeps
    // the name and the source line it was published with.
    const was = held.published(entry.id);
    const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);
    for (const source of entry.overlay?.sources || []) {
      const member = entry.members.find((m) => m.station === source.station);
      if (!member) {
        const kept = held.stations.has(source.station) ? list(was?.sources).find((s) => held.stationOf(s.url) === source.station && JSON.stringify(s.fields) === JSON.stringify(source.fields)) : null;
        if (kept) overlaySources.push(kept);
        continue;
      }
      const quote = source.quote ? locate(member.raw.pageText, source.quote) : null;
      if (source.quote && !quote) note(about, `A quote kept in data/overlay.json is no longer on ${member.raw.meta.link}: "${source.quote}"`);
      overlaySources.push(drop({ fields: source.fields, url: member.raw.meta.link, quote, note: source.note }));
    }
    // A station that could not be read has not stopped running anything, as far as anyone knows.
    const unread = (entry.overlay?.members || []).filter((m) => held.stations.has(m.station)).length;
    const gone = Math.max(0, entry.missing - unread);
    if (gone) note(about, `${gone} of the stations data/overlay.json lists for this contest ${gone === 1 ? "is" : "are"} no longer running it.`);

    const confirmed = Boolean(c?.confirmed);
    const nameOf = (m) => {
      const running = entry.members.find((r) => r.station === m.station && r.slug === m.slug);
      if (running) return { station: stations[m.station].name, name: m.name, link: running.raw.meta.link };
      if (!held.stations.has(m.station)) return null;
      return list(was?.names).find((n) => n.station === stations[m.station].name && n.name === m.name) ?? null;
    };
    const names = entry.overlay?.members.some((m) => m.name)
      ? entry.overlay.members.filter((m) => m.name).map(nameOf).filter(Boolean)
      : undefined;
    contests.push(drop({
      id: entry.id,
      group: stations[station].group,
      station: set.station ?? stations[station].name,
      title: set.title ?? c?.title ?? raw.meta.title,
      kind: set.kind ?? c?.kind,
      names,
      prize: c?.prize ?? null,
      value: c?.value ?? null,
      methods: c?.methods ?? [],
      steps: c?.steps ?? [],
      fine: c?.fine ?? null,
      link: raw.meta.link,
      rules: rulesUrl,
      track: set.track,
      todo: set.todo,
      opens: c?.opens ?? null,
      closes: c?.closes ?? null,
      confirmed,
      confidence: confirmed ? "verified" : "unconfirmed",
      sources: [...recordSources.filter((s) => s.url !== rulesUrl), ...overlaySources, ...recordSources.filter((s) => s.url === rulesUrl)],
    }));

    // Windows: the facts from the record, the words from the overlay.
    const used = new Set();
    (facts?.windows || []).forEach((win, i) => {
      const words = (entry.overlay?.windows || []).find((w) => w.action === win.action && !used.has(w)) ?? null;
      if (words) used.add(words);
      const fallback = overlay.windowWords[win.action];
      let id = words?.id ?? `${entry.id}-${win.action}`.slice(0, 60);
      if (windows.some((other) => other.id === id)) id = `${id}-${i + 1}`;
      const timing = Array.isArray(win.times)
        ? { times: win.times, early: words?.early ?? DEFAULT_EARLY, late: words?.late ?? DEFAULT_LATE }
        : { start: win.start, end: win.end };
      windows.push({
        id,
        contestId: entry.id,
        label: words?.label ?? (set.title ?? c.title),
        days: win.days,
        ...timing,
        from: win.from,
        to: win.to,
        action: win.action,
        phones: win.phones,
        confirmed: confirmed && win.confirmed === true,
        live: words?.live ?? fallback.live,
        how: words?.how ?? fallback.how,
        tip: words?.tip ?? fallback.tip,
      });
    });
  }

  // Held over: the entries of a station that could not be read, exactly as last published.
  // Each passed every check against its station's text when it was built; that text is
  // not here to check again, so the phone rule is given the entry's own words.
  const carried = new Set();
  for (const [id, contest] of held.contests) {
    if (contests.some((other) => other.id === id)) continue;
    contests.push(contest);
    carried.add(id);
    texts[id] = [contest.title, contest.kind, contest.prize, contest.fine, ...(Array.isArray(contest.steps) ? contest.steps : [])].filter((s) => typeof s === "string").join("\n");
  }
  for (const win of held.windows) if (carried.has(win.contestId) && !windows.some((other) => other.id === win.id)) windows.push(win);
  if (carried.size) {
    // Back into board order: the overlay's contests in the overlay's order, then the rest as they came.
    const rank = (id) => {
      const at = overlay.contests.findIndex((item) => item.id === id);
      return at < 0 ? overlay.contests.length : at;
    };
    contests.sort((a, b) => rank(a.id) - rank(b.id));
    const place = new Map(contests.map((contest, i) => [contest.id, i]));
    windows.sort((a, b) => place.get(a.contestId) - place.get(b.contestId));
  }

  for (const id of run.stale || []) {
    const station = run.stations?.[id];
    note(`${stations[id].name} could not be read`, `${inert(station?.error ?? "No reason was recorded.")} The board shows what it had from ${inert(station?.checked ?? "an earlier run")}.`);
  }

  const board = { version: 1, checked: run.checked ?? null, stale: run.stale ?? [], phones: overlay.phones, contests, windows };
  return { board, review, texts };
}

/** The list for a person, as the text of data/needs-review.md and of the GitHub issue. */
export function reviewText(review) {
  const lines = ["# Contest desk: needs review", ""];
  if (!review.length) {
    lines.push("Nothing needs review. Every contest on the board matches the station's own text.", "");
    return lines.join("\n");
  }
  lines.push(
    "The daily update left these for a person to look at. Nothing listed here was published as fact:",
    "a detail that could not be checked is left blank on the board, and a time that could not be",
    "checked is never counted down to.",
    "",
  );
  for (const item of review) {
    lines.push(`## ${item.about}`, "");
    for (const line of item.lines) lines.push(`- ${line}`);
    lines.push("");
  }
  lines.push("To fix one by hand, see \"The daily update\" in README.md.", "");
  return lines.join("\n");
}

/**
 * Build, check and write. Throws, writing nothing, if the board breaks a rule in
 * board.mjs. Returns { board, review }.
 */
export function buildRun({ root, overlay, log = console.log }) {
  const where = paths(root);
  const { board, review, texts } = buildBoard({ root, overlay });
  const problems = checkBoard(board, overlay, texts);
  if (problems.length) throw new Error(`The board was not written. It breaks these rules:\n  ${problems.join("\n  ")}`);
  writeFileSync(where.board, formatBoard(board));
  writeFileSync(where.review, reviewText(review));
  const removed = pruneRecords(root, overlay);
  const run = readJson(where.lastRun, {});
  const summary = {
    contests: board.contests.length,
    confirmed: board.contests.filter((c) => c.confirmed).length,
    windows: board.windows.length,
    confirmedWindows: board.windows.filter((w) => w.confirmed).length,
    needsReview: review.length,
  };
  writeFileSync(where.lastRun, `${JSON.stringify({ ...run, board: summary }, null, 2)}\n`);
  log(`  board: ${summary.contests} contests (${summary.confirmed} confirmed), ${summary.windows} windows (${summary.confirmedWindows} confirmed), ${summary.needsReview} to review`);
  for (const name of removed) log(`  removed the record of a contest that ended: ${name}`);
  return { board, review };
}
