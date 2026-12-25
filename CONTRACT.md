# Contest Desk: shared contract

What every part of this project agrees on. If you change something here, change the code and the tests in the same commit.

## Hard rules (from the brief; they override everything)

1. The desk helps her. It never enters for her. Only `tel:` links, `sms:` links with an empty body, and copy-to-clipboard may touch a station's number. No code sends a text, places a call or submits a form to a station.
2. Never invent a contest fact. Every fact comes from a station page or rules PDF, with its source URL stored beside it. Unknown means `null`, shown as "Details on the station's page". A phone number is shown only if it is in the verified list below or appears verbatim in fetched source text.
3. No station or brand look-alike. Station names are plain text.
4. The repo and site are public. Never commit a last name, a home address, a personal phone number, or any win data. Use no names. `contest-desk-brief.md` and `card/` are private and git-ignored.
5. No tax or legal advice. State a station rule and stop.
6. Every screen with contest data shows when it was last checked. The line reads "Contests last checked ...". Older than 3 days shows "These contests may be out of date".

Verified phone numbers: Now 100.5 `+19168661005`, New Country 105.1 `+18008501051`, Mix 96 `+19169999696`.

## File layout and owners

```
site/                      the published site (GitHub Pages serves this folder)
  index.html               page skeleton and static sections        (design)
  css/desk.css             all styling                              (design)
  js/time.js               Pacific time and civil-day math          (logic)
  js/rules.js              prize waits, 60-day cash rule            (logic)
  js/windows.js            live windows, agenda, contest status     (logic)
  js/store.js              localStorage, migration, backup, starter    (logic)
  js/app.js                rendering and events                     (integration)
  sw.js, manifest.webmanifest                                       (integration)
  board.json               the only data the front end needs        (pipeline writes it)
  calendar.ics             public alert feed, confirmed windows     (calendar writes it)
  fonts/, icons/           self-hosted fonts, moonflower, app icons
tests/                     node --test; logic.test.mjs, e2e.test.mjs, plus pipeline and calendar tests
scripts/                   serve.mjs, shots.mjs, moonflower.mjs, make-icons.mjs, make-card.mjs
pipeline/                  the daily fetch, extract, validate, build
calendar/                  builds site/calendar.ics from site/board.json
data/                      overlay.json, per-contest records, last-run.json (data/raw/ is git-ignored)
print/                     the printable card (generated, git-ignored)
card/                      private notes for the privacy check (git-ignored)
.github/workflows/         pages.yml (deploy), refresh.yml (daily pipeline)
```

Local preview: `npm run serve`, then `http://localhost:4173/contest-desk/` (same path as Pages).
Live URL: `https://provokedcomet224.github.io/contest-desk/`.
Preview another moment: add `?at=2027-01-12T08:00:00-08:00`.

## board.json

All times are Pacific. Dates are `YYYY-MM-DD`. Times of day are minutes past midnight. Days are 0 to 6, 0 is Sunday.

```jsonc
{
  "version": 1,
  "checked": "2026-12-24T22:05:00-08:00",   // ISO date-time of the last run that read all three stations
  "stale": [],                               // station ids that failed on the last run
  "phones": {
    "now": { "name": "Now 100.5", "tel": "+19168661005", "show": "(916) 866-1005", "use": "Call and text line", "text": true }
  },
  "contests": [{
    "id": "cash",                 // stable, used in the page as #c-<id> and in storage
    "group": "main" | "sister",   // Now 100.5 first, then sister stations
    "station": "Now 100.5",       // display text
    "title": "…",
    "kind": "…" | undefined,      // optional one-line descriptor under the title
    "names": [{ "station", "name", "link" }] | undefined,   // one contest under several on-air names
    "prize": "…" | null,
    "value": 1000 | null,
    "methods": ["online" | "text" | "call"],
    "steps": ["…"],               // short how-to-enter steps, in order
    "fine": "…" | null,
    "link": "https://…",          // station page; always present, must be https
    "rules": "https://…" | null,  // official rules
    "track": "I've registered" | undefined,   // label for a personal checkbox
    "todo": "Register for the cash contest" | undefined,
    "opens": "YYYY-MM-DD" | null,
    "closes": "YYYY-MM-DD" | null,
    "confirmed": true | false,    // false shows as "Unconfirmed"
    "confidence": "verified" | "unconfirmed",
    "sources": [{ "fields": ["…"], "url": "https://…", "quote": "under 15 words, verbatim" | null, "note": "…" }]
  }],
  "windows": [{
    "id": "cash-calls",
    "contestId": "cash",
    "label": "Cash contest name call",
    "days": [2, 4],
    "times": [480, 600],          // a "times" window: live from `early` before to `late` after each
    "early": 5, "late": 15,
    "start": 1225, "end": 1295,   // or a "range" window instead of times
    "from": "YYYY-MM-DD" | null, "to": "YYYY-MM-DD" | null,   // inclusive
    "action": "call" | "text",
    "phones": ["now", "knci", "mix"],
    "confirmed": true | false,    // only true is ever live, counted down to, or put in the calendar
    "live": "Sentence one is the headline. The rest is the instruction.",
    "how": "One line for the agenda.",
    "tip": "One line shown with the countdown."
  }]
}
```

The front end computes status (Open, Opens, Closes, Closed, Unconfirmed) from `opens`, `closes` and `confirmed`. It escapes every string and only links to `https:` URLs and `+1XXXXXXXXXX` numbers.

## Storage (her phone only)

One `localStorage` key holds the desk, `contest-desk`. If that value is ever unreadable, its text is copied untouched to `contest-desk-kept` (then `contest-desk-kept-2`, and so on, never overwriting an earlier copy) before a new list is started.

`contest-desk`:

```jsonc
{ "v": 1, "wins": [Win], "checks": { "<contestId>": true }, "starters": ["<starterId>"], "board": Board | null, "boardSavedAt": "ISO" | null }
// Win: { "id", "prize", "station": "now"|"knci"|"mix"|"other", "date": "YYYY-MM-DD"|null, "year": 2019|null, "value": number|null, "confirm": boolean }
```

Bump `VERSION` in `store.js` and add a migration for any change. Never drop a field.

A link may carry starter wins in its fragment: `#starter=<base64url of {"w":[[prize, station, date, value?]]}>`. The fragment never leaves the phone. A link made by hand can use it so that no win is written into this public repo. The manifest has no `start_url` on purpose, so Add to Home Screen keeps the link she opened; in-page links scroll with `data-jump` and never change the address.

## Element ids and hooks (HTML, CSS and JS all rely on these)

Static in `index.html`:

| id | what |
| --- | --- |
| `dateline` | today's Pacific date, in the masthead |
| `notices` | out-of-date, storage and preview notices |
| `notices-after` | sits after `today`; holds the Safari-tab notice while the desk is live, so nothing stands above the Call buttons |
| `today`, `today-body` | section 1; gets class `is-live` and `data-state="clear|hold|needs-value"` (`hold` also when only the cash rule holds her) |
| `coming`, `coming-body` | section 2 |
| `dial`, `dial-body` | section 3 |
| `board`, `board-body` | section 4 |
| `wins`, `wins-body` | section 5 |
| `cheat`, `setup` | sections 6 and 7, static |
| `foot-checked` | last-checked line in the footer |
| `say` | polite live region for announcements |

Setup folds added later: `alerts` (`alerts-link`, `alerts-address`, `alerts-copy`) and `computer` (`computer-send`, `computer-note`, `computer-mail-line`, `computer-mail`, `computer-address`, `computer-copy`). Today may carry `hold-note`.

Rendered by `app.js`: `today-head` (the page's one `h1`), `countdown`, `c-<contestId>` (a board entry), `win-<winId>`, `winform` (`winform-head`, `value-label`, `value-hint`), `form-error` (moved to sit after the field at fault, which carries `aria-invalid="true"`), `wins-note` (added, saved, removed), `backup-note` (the three Keep a copy confirmations), `import-file`. In the live band, when a call lists several stations: `.live-calls`, `.live-call`, `.live-call-btn` (its visible words name the station, "Call Now 100.5"), `.live-call-line`, `.live-call-number`, and `.live-hold` (the one hold line above the buttons). In the Next block, `.next-where` names the stations a call is on.

For the three known stations the page always dials the verified numbers above, whatever `board.json` holds. A starter link gives at most 50 wins. Bringing back a copy skips any win whose date the form would refuse.

Behaviour hooks, as `data-` attributes: `data-jump="<id>"`, `data-copy="<text>"`, `data-check="<contestId>"`, `data-edit="<winId>"`, `data-remove="<winId>"`, `data-add`, `data-add-year`, `data-cancel`, `data-copy-list`, `data-export`, `data-import`, `data-status="open|soon|closed|unconfirmed"`, `data-send`, `data-hold="prizes|cash"`, `data-until`, `data-copy-what`, `data-need="date"`.

Class names are owned by `desk.css`. `app.js` writes them in its templates, so renaming a class means changing both.
