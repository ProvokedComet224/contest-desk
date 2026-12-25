# Contest Desk

A personal desk for following radio contests. It is a small static site opened from an iPhone's Home Screen, and it works in a computer's browser too. It shows what is on today, what is coming up, the numbers to call, and the prizes won so far.

**The promise it keeps: it helps her, and it never enters for her.** The desk can open her dialer or a blank message addressed to a station, and it can copy a number. She dials, types and sends everything herself. No code here calls, texts or submits a form to a station.

It is a personal tool. It is not run by or affiliated with any radio station.

Live: https://provokedcomet224.github.io/contest-desk/

## What is in the folder

```
site/                the published site, served as it is (no build step)
  index.html, css/, js/, fonts/, icons/
  board.json         the contest data the page reads
  sw.js, manifest.webmanifest
tests/               unit tests, and browser tests in tests/e2e/
scripts/             local helpers: preview server, screenshots, icons, the card, the privacy check
.github/workflows/   pages.yml tests and deploys the site
CONTRACT.md          the shape of board.json, the storage on her phone, and the page's ids
calendar/            builds site/calendar.ics, the alert feed, from site/board.json
pipeline/            the daily update: fetch, check, build site/board.json
data/                what the daily update keeps between runs
print/               the printable card (generated, git-ignored)
card/                private notes for the privacy check (git-ignored)
```

`CONTRACT.md` is the reference for the data shape and the hard rules. Read it before changing `board.json`, the storage, or anything the HTML, CSS and JavaScript share.

`site/board.json` and `site/calendar.ics` are generated. Do not edit them by hand: see "The daily update" below.

## Working on it

You need Node 24, the version the deploy uses. Run `npm install` once.

| To do this | Run |
| --- | --- |
| Preview the site | `npm run serve`, then open http://localhost:4173/contest-desk/ |
| Preview another moment | add `?at=2027-01-12T08:00:00-08:00` to the address |
| Unit tests | `npm test` |
| Unit tests with the computer set to other time zones | `npm run test:tz` |
| Browser tests (Playwright) | `npm run test:e2e` |
| Screenshots for design review, into `shots/` | `npm run shots` |
| Rebuild the app icons from the moonflower drawing | `npm run icons` |
| Rebuild the printable card | `npm run card` |

The first time you use Playwright on a computer, run `npx playwright install chromium webkit`.

### The card

`npm run card` writes `print/contest-desk-card.pdf` (one US Letter page, print at actual size) and a preview picture beside it. The card carries the desk's address and a QR code that opens it. The script reads the code back from the finished picture and stops if it does not match.

The printed address and code keep working for as long as three things stay true: the account name, the repository name, and the repository being public with Pages on. Never rename the repository or the account, never make it private, and never add a custom domain or a link shortener.

## How it is published

Pushing to `main` runs `.github/workflows/pages.yml` when anything it publishes or tests has changed. The workflow runs `npm test`, and only if the tests pass does it publish the `site/` folder to GitHub Pages. A change is usually live within a minute or two.

```
git push                        # deploys if site/, tests/ or package.json changed
gh workflow run pages.yml       # deploy again without a new commit
gh run watch                    # follow the run
```

One-time setup for a new copy of the repository: Pages has to be told to deploy from GitHub Actions.

```
gh api -X POST repos/ProvokedComet224/contest-desk/pages -f build_type=workflow
```

## The daily update

`.github/workflows/refresh.yml` runs once a day and can be run by hand with `gh workflow run refresh.yml`. It reads the three stations' public contest lists, works out what is new or changed, checks every fact against the station's own words, builds `site/board.json` and `site/calendar.ics`, runs the tests, commits, and publishes. If any check fails, nothing is published and the desk keeps the last good board.

| To do this | Run |
| --- | --- |
| The whole update, without the extraction step | `npm run pipeline` |
| One stage | `npm run pipeline -- fetch`, `diff`, `validate` or `build` |
| Rebuild the alert feed after the board changes | `npm run calendar` |

What it keeps in `data/`:

- `overlay.json`: the hand-kept part. Stable contest ids, the phone table, the pinned entries and the sentences shown when a window is live. Edit this by hand.
- `contests/`: one checked record per contest, with the source link and a short quote for each fact.
- `pending.json`, `last-run.json`, `needs-review.md`: written by each run. `needs-review.md` is also the body of the single issue "Contest desk: needs review".
- `raw/`: the stations' text as fetched. It is git-ignored and never published.

Rules that hold everywhere:

1. **Every fact needs a station source.** A contest record carries the `https` address of the station page or rules document a fact came from, and a short word-for-word quote.
2. **Never guess.** A detail the station does not state is `null`, and the desk shows "Details on the station's page". A window whose times are not confirmed has `"confirmed": false`, and the desk never counts down to it.
3. A phone number is shown only if it is in the verified list in `CONTRACT.md` or appears word for word on the station's page.
4. To fix a contest by hand, run `npm run pipeline -- fetch`, correct its record in `data/contests/`, run `npm run pipeline -- accept <station> <slug>` to tie the record to the page as it now reads, then `npm run pipeline -- build`, `npm run calendar` and `npm test`.
5. The update only ever sends plain read requests to the three stations, at most one a second.

The extraction step in `refresh.yml` needs a repository secret, named in that file. Without it the update still refreshes titles, links and status. The secret lasts one year: renew it each December.

What a run does when things go wrong:

- **A station cannot be read.** Its contests, on-air times and records stay exactly as last published, the desk says which station could not be checked, and the last-checked time does not move. It moves only on a run that read all three stations.
- **A station saves a contest page again.** The checked facts stand only if the page still links the same rules file, still carries every line the record quotes, and names exactly the same numbers, days, times, months and change-of-plan words as when it was checked. Otherwise the contest drops to Unconfirmed, its on-air times and alerts are set aside, and the reason is written into the "needs review" issue. Fix it as in rule 4.
- **A run fails.** Nothing is published and the desk keeps its last good contests. The issue "Contest desk: the daily update failed" is opened with a link to the run, and the next run that works closes it.
- **Nothing changed.** The run still commits the time of the check, which also keeps the schedule alive.

The desk picks up a new board the next time it is opened with a connection. Offline, it shows the last board it saved.

## Privacy

This repository and the site are public. These must never be committed, in code, data, comments, commit messages or screenshots:

- a last name
- a home address or town
- a personal phone number or email address
- anything she has won, or the value of a prize she has won

Use no names. Her wins live in her phone's browser storage and nowhere else. The desk has no account, no server and no analytics, and it never sends her wins anywhere.

Two things in the project folder are private and git-ignored: `card/` and `contest-desk-brief.md`. Do not remove them from `.gitignore`, and do not copy anything from them into a tracked file.

Before every push, run:

```
node scripts/privacy-check.mjs
```

It searches everything git would publish for the private words listed in `card/private-terms.txt` (one per line, also private) and fails if it finds one.

Station names are written as plain text. No station logos, artwork or brand colours are used.

## If the daily update stops

GitHub turns off scheduled workflows in a public repository after 60 days with no activity in the repository. Nothing is deleted, the schedule simply stops running, and the desk will start to say "These contests may be out of date". GitHub sends an email shortly before it happens.

To turn it back on, either:

- on github.com, open the repository, go to the **Actions** tab, select the workflow in the list on the left, and press **Enable workflow**; or
- from a terminal:

  ```
  gh workflow list --all            # shows which workflows are disabled
  gh workflow enable refresh.yml
  gh workflow run refresh.yml       # run it once now, if it allows manual runs
  ```

The update commits every day it runs, which keeps the schedule alive. Once GitHub has turned a schedule off, a push does not turn it back on: use Enable workflow.

If the workflow is enabled and the board is still old, look at its latest run in the Actions tab. A failed run says which step broke. The desk keeps showing the last good board in the meantime.

## Fonts

Newsreader and Hanken Grotesk are self-hosted under the SIL Open Font License. See `site/fonts/LICENSE.txt`.
