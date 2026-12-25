// Where things live, and who the pipeline says it is.
//
// Every stage takes a `root` folder, so the tests can run the whole pipeline in a
// throwaway copy without touching the real data/ or site/.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const REPO_URL = "https://github.com/ProvokedComet224/contest-desk";

// Sent with every request, so a station's staff can see what this is and who to ask.
export const USER_AGENT = `contest-desk/1.0 (+${REPO_URL}; a personal contest board; reads each public page once a day)`;

export function paths(root = ROOT) {
  const data = join(root, "data");
  return {
    root,
    data,
    overlay: join(data, "overlay.json"), // hand-kept: phones, stations, labels, the pinned entry
    raw: join(data, "raw"), // what the stations' pages said on the last good fetch
    contests: join(data, "contests"), // one checked record per contest
    extracted: join(data, "extracted"), // the extractor's inbox, emptied on every run
    pending: join(data, "pending.json"), // what needs extracting this run
    lastRun: join(data, "last-run.json"),
    review: join(data, "needs-review.md"),
    board: join(root, "site", "board.json"),
  };
}

export const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (fallback !== undefined && error.code === "ENOENT") return fallback;
    throw error;
  }
};

/** The hand-kept overlay, with the station list worked out once. */
export function loadOverlay(root = ROOT) {
  const overlay = readJson(paths(root).overlay);
  const stations = Object.entries(overlay.stations).map(([id, station]) => ({ id, ...station, host: new URL(station.site).hostname }));
  return { ...overlay, stationList: stations, hosts: stations.map((s) => s.host) };
}

/** A slug as a safe file name. Station slugs are plain already; this is for the odd one that is not. */
export const fileKey = (slug) => String(slug).toLowerCase().replace(/[^a-z0-9-]+/g, "_").slice(0, 120);
