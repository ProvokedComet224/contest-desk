# Contest Desk

A personal desk for following radio contests, made by Tanner as a Christmas gift for Mom. It is a small static site she opens from her iPhone's Home Screen. It shows what is on today, what is coming up, the numbers to call, and the prizes she has won.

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
card/                the printable card (private, git-ignored, only on Tanner's computer)
```

`CONTRACT.md` is the reference for the data shape and the hard rules. Read it before changing `board.json`, the storage, or anything the HTML, CSS and JavaScript share.

**Not built yet:** the daily update pipeline and the calendar alert feed. There is no `pipeline/` folder, no `refresh.yml` workflow and no `site/calendar.ics` in this repository. Until they exist, `site/board.json` is updated by hand, as described below.

## Working on it

You need Node 24, the version the deploy uses. Run `npm install` once; it is only needed for the browser tests, the screenshots, the icons and the card. The unit tests need nothing installed.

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

`npm run card` writes `card/card.pdf` (one US Letter page, print at actual size), `card/card.html` and `card/card-preview.png`. The card carries a QR code that opens the desk. The script reads the code back from the finished picture and stops if it does not match.

To use your own words on the card, put them in `card/line.txt` and run `npm run card` again. Line breaks in that file are kept.

Everything in `card/` stays on Tanner's computer. It is git-ignored and must stay that way.

## How it is published

Pushing to `main` runs `.github/workflows/pages.yml` when anything in `site/`, `tests/`, `package.json` or the workflow itself has changed. The workflow runs `npm test`, and only if the tests pass does it publish the `site/` folder to GitHub Pages. A change is usually live within a minute or two.

```
git push                        # deploys if site/, tests/ or package.json changed
gh workflow run pages.yml       # deploy again without a new commit
gh run watch                    # follow the run
```

One-time setup for a new copy of the repository: Pages has to be told to deploy from GitHub Actions.

```
gh api -X POST repos/ProvokedComet224/contest-desk/pages -f build_type=workflow
```

## Updating the board by hand

Until the daily pipeline exists, `site/board.json` is the single file to edit when a contest starts, changes or ends.

1. Open the station's contest page or its official rules, and read the fact there. Do not work from memory.
2. Edit `site/board.json`. The shape is in `CONTRACT.md`.
3. **Every fact needs a station source.** Each contest has a `sources` list. For each field you set or change, add or update an entry with the `https` address of the station page or rules document it came from, and a short word-for-word quote when there is one.
4. **Never guess.** If the station does not state a detail, set it to `null`. The desk then shows "Details on the station's page" and links there. A window whose times are not confirmed gets `"confirmed": false`, and the desk will not count down to it.
5. Show a phone number only if it is in the verified list in `CONTRACT.md` or appears word for word on the station's page.
6. **Set `checked` to the time you checked**, in Pacific time, for example `"2026-12-27T09:30:00-08:00"`. Do this every time you check, even if nothing changed. The desk shows this time on every screen and warns "This board may be out of date" once it is more than 3 days old.
7. Run `npm test`, then run the privacy check below, then commit and push.

She gets the new board the next time she opens the desk with a connection. If she is offline, the desk shows the last board it saved.

## Privacy

This repository and the site are public. These must never be committed, in code, data, comments, commit messages or screenshots:

- a last name
- a home address or town
- a personal phone number or email address
- anything she has won, or the value of a prize she has won

Use "Mom" and first names only. Her wins live in her phone's browser storage and nowhere else. The desk has no account, no server and no analytics, and it never sends her wins anywhere.

Two things in the project folder are private and git-ignored: `card/` and `contest-desk-brief.md`. Do not remove them from `.gitignore`, and do not copy anything from them into a tracked file.

Before every push, run:

```
node scripts/privacy-check.mjs
```

It searches everything git would publish for the private words listed in `card/private-terms.txt` (one per line, also private) and fails if it finds one.

Station names are written as plain text. No station logos, artwork or brand colours are used.

## If the daily update stops

This applies once the daily pipeline exists as a scheduled workflow (planned as `.github/workflows/refresh.yml`). It is not built yet.

GitHub turns off scheduled workflows in a public repository after 60 days with no activity in the repository. Nothing is deleted, the schedule simply stops running, and the desk will start to say "This board may be out of date". GitHub sends an email shortly before it happens.

To turn it back on, either:

- on github.com, open the repository, go to the **Actions** tab, select the workflow in the list on the left, and press **Enable workflow**; or
- from a terminal:

  ```
  gh workflow list --all            # shows which workflows are disabled
  gh workflow enable refresh.yml
  gh workflow run refresh.yml       # run it once now, if it allows manual runs
  ```

Any commit pushed to the repository resets the 60 days.

If the workflow is enabled and the board is still old, look at its latest run in the Actions tab. A failed run says which step broke. The desk keeps showing the last good board in the meantime.

## Fonts

Newsreader and Hanken Grotesk are self-hosted under the SIL Open Font License. See `site/fonts/LICENSE.txt`.
