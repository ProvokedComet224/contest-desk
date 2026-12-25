// Stage 1: fetch. Plain reading, nothing else.
//
// For each station:
//   1. GET the contest list from the station's own WordPress API.
//   2. Keep the contests that are running now. The API also returns contests that ended
//      long ago; the station files those under its "Expired Contests" category, and that
//      mark is what tells the two apart.
//   3. For each one kept, find the official rules PDF linked in the post and read it.
//   4. Save what was read under data/raw/<station>/, replacing what was there.
//
// A station that cannot be read keeps the files from its last good fetch and is named in
// `stale`. Nothing here writes anywhere but data/raw/ and data/last-run.json.
//
// About the rules PDFs: the stations' edge turns away automated readers for everything
// except the API (a plain 403). So a PDF is asked for once per station per run, and the
// first refusal ends the asking for that station. The refusal is remembered in
// data/last-run.json (`rulesRefused`, the day it happened), and the station is not asked
// for a PDF again until ASK_AGAIN_DAYS later: one request a week, not one a day. A rules
// file that was read before, from the same address, is carried over as it was.
// `npm run pipeline -- rules` (see run.mjs) reads a PDF you downloaded yourself.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { addDays, daysBetween, isYmd, pacificParts } from "../site/js/time.js";
import { fileKey, paths, readJson } from "./config.mjs";
import { allowedUrl } from "./http.mjs";
import { decodeEntities, htmlToText } from "./text.mjs";

export const ENDED_MARK = "category-expired-contests";
export const PER_PAGE = 100;
export const MAX_PAGES = 3;
export const MAX_CURRENT = 25; // more than this running at once means the list was misread
export const ASK_AGAIN_DAYS = 7; // after a station refuses a rules PDF, the days before it is asked for one again
const FIELDS = "id,date,modified,slug,status,type,link,title,excerpt,content,class_list";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pad = (n) => String(n).padStart(2, "0");

/** An instant as Pacific wall time with its offset: "2026-12-24T22:05:00-08:00". */
export function pacificIso(date = new Date()) {
  const p = pacificParts(date);
  const offset = Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(date.getTime() / 1000) * 1000) / 60000);
  const sign = offset < 0 ? "-" : "+";
  return `${p.ymd}T${pad(p.h)}:${pad(p.min)}:${pad(p.s)}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

/** The official rules PDF linked in a contest post, or null. Only a PDF on the station's own host counts. */
export function rulesLink(contentHtml, host) {
  const links = [];
  for (const match of String(contentHtml ?? "").matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    const url = decodeEntities(match[1]).trim();
    // Plain path characters only: the address is shown on the board and in the review issue.
    if (url.length > 300 || !allowedUrl(url, [host]) || !/^\/[A-Za-z0-9%_.\/-]+\.pdf$/i.test(new URL(url).pathname) || /[?#]/.test(url)) continue;
    links.push({ url, text: htmlToText(match[2]) });
  }
  return (links.find((link) => /\brules\b/i.test(link.text)) || links.find((link) => /rules/i.test(link.url)) || null)?.url ?? null;
}

/** The API items that are running now, in the API's order. Throws when the answer cannot be trusted. */
export function currentContests(items, station) {
  if (!Array.isArray(items)) throw new Error("the contest list was not a list");
  // Each station's API has always held its old contests too. An empty answer is far more
  // likely a fault than a station with no contests, so the last good list is kept.
  if (!items.length) throw new Error("the contest list came back empty, so it cannot be trusted");
  const ended = items.filter((item) => Array.isArray(item?.class_list) && item.class_list.includes(ENDED_MARK));
  // The whole pipeline leans on the station marking ended contests. If a long list comes
  // back with none marked, the mark has changed, and guessing would flood the board.
  if (items.length > 3 && !ended.length) throw new Error(`none of ${items.length} contests is marked as ended, so the list cannot be trusted`);
  const seen = new Set();
  const current = [];
  for (const item of items) {
    if (!item || item.status !== "publish" || item.type !== "contest" || ended.includes(item)) continue;
    if (typeof item.slug !== "string" || !item.slug || seen.has(item.slug)) continue;
    // The link must be this station's own contest page, or it is not shown at all.
    if (typeof item.link !== "string" || item.link.length > 300 || item.slug.length > 200 || !allowedUrl(item.link, [station.host]) || !/^https:\/\/[a-z0-9.-]+\/contest\/[A-Za-z0-9%_-]+\/?$/.test(item.link)) continue;
    if (typeof item.modified !== "string" || typeof item.title?.rendered !== "string" || typeof item.content?.rendered !== "string") continue;
    seen.add(item.slug);
    current.push(item);
  }
  if (current.length > MAX_CURRENT) throw new Error(`${current.length} contests look current, which is more than a station runs at once`);
  return { current, ended: ended.length };
}

/**
 * The station's title for a contest, fit to show on the board when nothing else is known:
 * one line, no markup characters or hidden ones, not enormous. A title with nothing left
 * in it falls back to the slug's words, so one odd title can never stop the whole board.
 */
export function boardTitle(item) {
  const clean = (text) => String(text ?? "").replace(/[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  return (clean(htmlToText(item.title.rendered)) || clean(String(item.slug).replace(/[^A-Za-z0-9]+/g, " ")) || "Contest").slice(0, 160).trim();
}

/** The plain text the extractor and the validator both read for one contest page. */
export function pageText(item) {
  const title = htmlToText(item.title.rendered);
  const summary = htmlToText(item.excerpt?.rendered ?? "");
  const lines = [`Title: ${title}`];
  if (summary && summary !== title) lines.push(`Summary: ${summary}`);
  lines.push("", htmlToText(item.content.rendered));
  return `${lines.join("\n")}\n`;
}

async function readStation(station, { client, pdfToText, previous, today, log, refusedOn = null }) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = `${station.site}/wp-json/wp/v2/contest?per_page=${PER_PAGE}&page=${page}&_fields=${FIELDS}`;
    const response = await client.get(url, { accept: "application/json" });
    const batch = JSON.parse(response.text());
    if (!Array.isArray(batch)) throw new Error("the contest list was not a list");
    items.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  const { current, ended } = currentContests(items, station);
  log(`  ${station.name}: ${current.length} running, ${ended} ended, ${items.length} in the API`);

  const files = new Map(); // file name -> contents
  const notes = [];
  // The day this station last refused a rules PDF, if that was under ASK_AGAIN_DAYS ago.
  // A day that is missing, malformed or in the future is no reason to stay away.
  let rulesRefused = isYmd(refusedOn) && daysBetween(refusedOn, today) >= 0 && daysBetween(refusedOn, today) < ASK_AGAIN_DAYS ? refusedOn : null;
  let refused = rulesRefused !== null; // also set once the station turns a PDF request away on this run
  let said = false;
  const slugs = [];
  for (const item of current) {
    const key = fileKey(item.slug);
    const page = pageText(item);
    const rulesUrl = rulesLink(item.content.rendered, station.host);
    let rules = null;
    let rulesText = null;
    if (rulesUrl) {
      const before = previous(key);
      let bytes = null;
      if (!refused) {
        try {
          bytes = (await client.get(rulesUrl, { accept: "application/pdf" })).bytes;
        } catch (error) {
          refused = true;
          // Only a plain "no" is remembered. A timeout or a server error is asked again tomorrow.
          const no = error.status === 401 || error.status === 403;
          if (no) rulesRefused = today;
          notes.push(`rules PDF not read (${error.message}); not asking this station for another PDF ${no ? `before ${addDays(today, ASK_AGAIN_DAYS)}` : "today"}`);
        }
      } else if (rulesRefused !== null && rulesRefused !== today && !said) {
        said = true;
        notes.push(`rules PDF not asked for: this station refused one on ${rulesRefused}, and is not asked again before ${addDays(rulesRefused, ASK_AGAIN_DAYS)}`);
      }
      if (bytes) {
        rules = { url: rulesUrl, sha256: sha256(bytes), bytes: bytes.length, pages: null, read: today };
        rulesText = "";
        try {
          if (new TextDecoder("latin1").decode(bytes.slice(0, 5)) !== "%PDF-") throw new Error("the file is not a PDF");
          const read = await pdfToText(bytes);
          rules.pages = read.pages;
          rulesText = read.text;
          if (!rulesText.trim()) throw new Error("it has no readable text");
        } catch (error) {
          notes.push(`${item.slug}: rules PDF could not be turned into text (${error.message})`);
        }
      }
      if (!rules && before?.meta?.rules?.url === rulesUrl && before.meta.rules.sha256) {
        // Same address as the copy read earlier: carry that copy over, with the date it was read.
        rules = before.meta.rules;
        rulesText = before.rulesText;
      }
      if (!rules) rules = { url: rulesUrl, sha256: null, bytes: null, pages: null, read: null };
    }
    const meta = {
      station: station.id,
      slug: item.slug,
      id: item.id,
      link: item.link,
      date: item.date,
      modified: item.modified,
      title: boardTitle(item),
      rules,
      html: { title: item.title.rendered, excerpt: item.excerpt?.rendered ?? "", content: item.content.rendered },
    };
    files.set(`${key}.json`, `${JSON.stringify(meta, null, 2)}\n`);
    files.set(`${key}.page.txt`, page);
    if (rulesText !== null) files.set(`${key}.rules.txt`, rulesText.endsWith("\n") ? rulesText : `${rulesText}\n`);
    slugs.push(item.slug);
  }
  files.set("index.json", `${JSON.stringify({ source: `${station.site}/wp-json/wp/v2/contest`, current: slugs, ended }, null, 2)}\n`);
  return { files, notes, contests: slugs.length, rulesRefused };
}

/** Read one saved contest back from data/raw/. Returns null when it is not there. */
export function readRaw(root, stationId, slug) {
  const dir = join(paths(root).raw, stationId);
  const key = fileKey(slug);
  const metaFile = join(dir, `${key}.json`);
  if (!existsSync(metaFile)) return null;
  const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null);
  return { meta: readJson(metaFile), pageText: read(`${key}.page.txt`) ?? "", rulesText: read(`${key}.rules.txt`) };
}

/** The slugs running on a station as of its last good fetch. */
export const readIndex = (root, stationId) => readJson(join(paths(root).raw, stationId, "index.json"), { current: [], ended: 0 });

/**
 * Fetch every station. Returns the run summary, which is also written to data/last-run.json.
 * `checked` only moves forward when all the stations were read.
 */
export async function fetchAll({ root, overlay, client, pdfToText, now = new Date(), log = console.log }) {
  const where = paths(root);
  const last = readJson(where.lastRun, {});
  const ran = pacificIso(now);
  const today = ran.slice(0, 10);
  const stations = {};
  const stale = [];
  for (const station of overlay.stationList) {
    const dir = join(where.raw, station.id);
    const before = last.stations?.[station.id] ?? {};
    try {
      const result = await readStation(station, { client, pdfToText, today, log, refusedOn: before.rulesRefused ?? null, previous: (key) => readRawByKey(dir, key) });
      // Write the station's files beside the old ones, then swap, so a crash never leaves half a station.
      const fresh = `${dir}.new`;
      rmSync(fresh, { recursive: true, force: true });
      mkdirSync(fresh, { recursive: true });
      for (const [name, contents] of result.files) writeFileSync(join(fresh, name), contents);
      rmSync(dir, { recursive: true, force: true });
      renameSync(fresh, dir);
      stations[station.id] = { ok: true, checked: ran, contests: result.contests, notes: result.notes, rulesRefused: result.rulesRefused };
    } catch (error) {
      log(`  ${station.name} could not be read: ${error.message}`);
      stale.push(station.id);
      stations[station.id] = { ok: false, checked: before.checked ?? null, contests: before.contests ?? 0, error: String(error.message).slice(0, 300), rulesRefused: before.rulesRefused ?? null };
    }
  }
  const run = { ran, checked: stale.length ? last.checked ?? null : ran, stale, stations };
  mkdirSync(where.data, { recursive: true });
  writeFileSync(where.lastRun, `${JSON.stringify(run, null, 2)}\n`);
  return run;
}

function readRawByKey(dir, key) {
  const metaFile = join(dir, `${key}.json`);
  if (!existsSync(metaFile)) return null;
  const rulesFile = join(dir, `${key}.rules.txt`);
  return { meta: readJson(metaFile), rulesText: existsSync(rulesFile) ? readFileSync(rulesFile, "utf8") : null };
}
