// Service worker: keeps the desk opening without a signal.
//
// The desk's own files (the shell, listed in SHELL) are saved together when this worker
// installs: all of them or none. From then on they are answered from that saved set, so
// she never gets a page stitched from two different versions. A new version that only half
// arrives over a weak signal changes nothing; the last complete desk keeps opening, and
// the old set is thrown away only once the new one is whole. A new version takes over the
// next time she opens the desk after it has been saved.
//
// board.json is the one file fetched network-first, so the board is as fresh as her signal
// allows every time. When the network is down, slow, or answering with an error page, the
// last saved board is served instead, with an "x-desk-source: saved" header.
//
// The calendar feed, calendar.ics, is the one file this worker never touches: it is not
// saved and not answered for. Her iPhone's Calendar fetches the feed by itself and never
// passes through here. If the page or a tap ever asks for it, the answer must come from
// the network or not at all, because an old copy of the feed is an alert at the wrong time.
//
// VERSION names the saved set. scripts/stamp-sw.mjs writes it at deploy, from the contents
// of the shell files, so it changes exactly when one of them does and not when the daily
// refresh rewrites board.json. As committed it ends in "-dev": then the shell is fetched
// network-first instead, so an edit shows up on the next reload of a local preview.
// A file added to or removed from site/ goes in SHELL too; the stamp script checks.

const VERSION = "desk-dev";
const STAMPED = !VERSION.endsWith("-dev");
const FEED = "calendar.ics";
const BOARD = "board.json";
const TIMEOUT_MS = 4000;
const SHELL = [
  "./",
  "index.html",
  "css/desk.css",
  "js/app.js",
  "js/time.js",
  "js/rules.js",
  "js/windows.js",
  "js/store.js",
  "js/ics.js",
  "fonts/newsreader.woff2",
  "fonts/newsreader-italic.woff2",
  "fonts/hanken-grotesk.woff2",
  "icons/moonflower.svg",
  "icons/favicon.svg",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "manifest.webmanifest",
  "board.json",
];

/** Fetch every shell file fresh and save them in one step. One failure saves nothing. */
async function saveShell() {
  const cache = await caches.open(VERSION);
  try {
    await cache.addAll(SHELL.map((path) => new Request(path, { cache: "reload" })));
  } catch (error) {
    // Nothing was saved. If that leaves a set with nothing in it, it is not left lying about;
    // a set that already held a complete desk is untouched and stays.
    if (!(await cache.keys()).length) await caches.delete(VERSION);
    throw error;
  }
}

self.addEventListener("install", (event) => {
  // If this rejects, the install fails and whatever worker and saved set she had stay in charge.
  event.waitUntil(saveShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  // Only reached after the whole new set is saved, so the old one can go.
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith("desk-") && name !== VERSION).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

// Saved copies are keyed without the query string, so "board.json?t=123" finds "board.json".
function keyFor(request) {
  const url = new URL(request.url);
  url.search = "";
  url.hash = "";
  return url.href;
}

const isBoard = (request) => keyFor(request) === new URL(BOARD, self.registration.scope).href;

async function fromCache(request) {
  const cache = await caches.open(VERSION);
  const saved = await cache.match(keyFor(request));
  if (saved) {
    if (isBoard(request)) {
      const headers = new Headers(saved.headers);
      headers.set("x-desk-source", "saved");
      return new Response(await saved.blob(), { status: 200, headers });
    }
    return saved;
  }
  if (request.mode === "navigate") {
    const shell = await cache.match(new URL("index.html", self.registration.scope).href);
    if (shell) return shell;
  }
  return null;
}

/** The network's answer if it is a good one, the saved copy if not. `keep` saves a good answer. */
async function networkFirst(request, keep) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: controller.signal, cache: "no-store" });
    clearTimeout(timer);
    if (response.ok && response.type === "basic") {
      if (keep) {
        const copy = response.clone();
        caches.open(VERSION).then((cache) => cache.put(keyFor(request), copy)).catch(() => {});
      }
      return response;
    }
    // The host answered, but with an error page (an outage, or a deploy part-way through).
    // The saved copy is better than that.
    if (!response.ok) {
      const saved = await fromCache(request);
      if (saved) return saved;
    }
    return response;
  } catch (error) {
    clearTimeout(timer);
    const saved = await fromCache(request);
    if (saved) return saved;
    throw error;
  }
}

let restoring = null;

/** The saved copy. Only a file that is not in the saved set goes to the network. */
async function savedFirst(event) {
  const saved = await fromCache(event.request);
  if (saved) return saved;
  // Not even the page itself is saved: the phone has cleared the set. Fetch it again, whole,
  // so the desk opens without a signal next time.
  if (event.request.mode === "navigate" && !restoring) {
    restoring = saveShell().catch(() => {}).then(() => {
      restoring = null;
    });
    try {
      event.waitUntil(restoring);
    } catch (error) {
      // Too late to hold the worker open for it; the fetches carry on regardless.
    }
  }
  return fetch(event.request);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (new URL(request.url).origin !== self.location.origin) return;
  // The feed goes straight to the network, with no saved copy to fall back on.
  if (keyFor(request) === new URL(FEED, self.registration.scope).href) return;
  event.respondWith(isBoard(request) ? networkFirst(request, true) : STAMPED ? savedFirst(event) : networkFirst(request, false));
});
