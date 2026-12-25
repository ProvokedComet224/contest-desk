// Service worker: keeps the desk opening without a signal.
//
// Everything is fetched network-first, so an update shows up the next time she opens the
// desk with a signal. When the network is down or slow, the last saved copy is served.
// board.json served from the saved copy carries an "x-desk-source: saved" header.
//
// Bump VERSION when a file is added to or removed from SHELL.

const VERSION = "desk-v1";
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
  "fonts/newsreader.woff2",
  "fonts/newsreader-italic.woff2",
  "fonts/hanken-grotesk.woff2",
  "icons/moonflower.svg",
  "icons/favicon.svg",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "manifest.webmanifest",
  "board.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) =>
      // One missing file must not stop the rest from being saved.
      Promise.all(SHELL.map((path) => cache.add(new Request(path, { cache: "reload" })).catch(() => {}))),
    ).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name !== VERSION).map((name) => caches.delete(name))))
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

async function fromCache(request) {
  const cache = await caches.open(VERSION);
  const saved = await cache.match(keyFor(request));
  if (saved) {
    if (new URL(request.url).pathname.endsWith("board.json")) {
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

async function networkFirst(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: controller.signal, cache: "no-store" });
    clearTimeout(timer);
    if (response.ok && response.type === "basic") {
      const copy = response.clone();
      caches.open(VERSION).then((cache) => cache.put(keyFor(request), copy)).catch(() => {});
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

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(networkFirst(request));
});
