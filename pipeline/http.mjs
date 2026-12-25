// The only door to the network. It can read a station's public pages and nothing else.
//
// What it will do: GET an https address on one of the allowed station hosts.
// What it cannot do: POST, PUT, send a body, submit a form, or talk to any other host.
// There is no method argument anywhere in this file, so no caller can ask for one.
//
// It is a polite client:
//   - at most one request a second, however many stations are being read
//   - a User-Agent that says what this is and where to find its owner
//   - a timeout on every request, and one retry when a request fails or the server errs
//   - redirects are followed by hand, at most three, and only to an allowed host

import { USER_AGENT } from "./config.mjs";

export const GAP_MS = 1000; // at most one request a second
export const TIMEOUT_MS = 20000;
export const RETRY_WAIT_MS = 3000;
export const MAX_REDIRECTS = 3;
export const MAX_BYTES = 12 * 1024 * 1024; // no page or rules PDF here is anywhere near this

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A failed request. `gone` is true when the answer was final (refused or not there), so there is no retry. */
export class FetchError extends Error {
  constructor(message, { status = 0, gone = false } = {}) {
    super(message);
    this.name = "FetchError";
    this.status = status;
    this.gone = gone;
  }
}

/** Is this an https address on one of the allowed hosts? "www." in front of a host is allowed too. */
export function allowedUrl(url, hosts) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return false;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  return hosts.includes(host);
}

/**
 * Make a client. Everything that touches the outside world can be swapped for a test:
 *   fetchImpl  the fetch function (tests pass a fake, so they never touch the network)
 *   sleep, now the clock
 * `hosts` is the list of host names the client may read, for example ["now100fm.com"].
 */
export function createClient({
  hosts,
  fetchImpl = globalThis.fetch,
  sleep = realSleep,
  now = Date.now,
  userAgent = USER_AGENT,
  gapMs = GAP_MS,
  timeoutMs = TIMEOUT_MS,
  retryWaitMs = RETRY_WAIT_MS,
  log = () => {},
} = {}) {
  if (!Array.isArray(hosts) || !hosts.length) throw new Error("createClient needs the list of allowed hosts");
  let lastStart = -Infinity;
  const requests = []; // every request made, for the log and for tests

  // One request, no retry. Waits its turn first so requests are never closer than gapMs.
  async function once(url, accept) {
    const wait = lastStart + gapMs - now();
    if (wait > 0) await sleep(wait);
    lastStart = now();
    requests.push({ method: "GET", url });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { "User-Agent": userAgent, Accept: accept },
        redirect: "manual",
        signal: controller.signal,
      });
      const bytes = response.status >= 200 && response.status < 300 ? new Uint8Array(await response.arrayBuffer()) : null;
      return { status: response.status, location: response.headers.get("location"), bytes };
    } finally {
      clearTimeout(timer);
    }
  }

  // One address, with its redirects. Throws a FetchError for anything but a 2xx answer.
  async function attempt(start, accept) {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!allowedUrl(url, hosts)) throw new FetchError(`Refused: ${url} is not an https page on an allowed station host`, { gone: true });
      const { status, location, bytes } = await once(url, accept);
      if (status >= 300 && status < 400 && location) {
        url = new URL(location, url).href;
        continue;
      }
      // 401, 403, 404 and 410 are answers, not hiccups: the server said no. Asking again would be rude.
      if ([401, 403, 404, 410].includes(status)) throw new FetchError(`${status} for ${url}`, { status, gone: true });
      if (!bytes) throw new FetchError(`${status} for ${url}`, { status });
      if (bytes.length > MAX_BYTES) throw new FetchError(`${url} is larger than ${MAX_BYTES} bytes`, { gone: true });
      return { url, status, bytes };
    }
    throw new FetchError(`Too many redirects from ${start}`, { gone: true });
  }

  /** GET one address. Returns { url, status, bytes, text() }. One retry, unless the answer was final. */
  async function get(url, { accept = "text/html,application/json;q=0.9,*/*;q=0.5" } = {}) {
    let result;
    try {
      result = await attempt(url, accept);
    } catch (error) {
      if (error instanceof FetchError && error.gone) throw error;
      log(`  retrying ${url} after: ${error.message}`);
      await sleep(retryWaitMs);
      try {
        result = await attempt(url, accept);
      } catch (second) {
        if (second instanceof FetchError) throw second;
        throw new FetchError(`${second.name === "AbortError" ? "Timed out" : second.message} for ${url}`);
      }
    }
    return { ...result, text: () => new TextDecoder("utf-8").decode(result.bytes) };
  }

  return { get, requests };
}
