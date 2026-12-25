# Contest Desk: design brief

A gift, not a utility. It should feel like a page from a well-made home catalog: warm, calm, set by hand.

## The layout idea

A catalog page hung from the left margin: small labels whose hairlines run off the right edge, three full-width bands of colour (the dial, the wins, the dedication) in place of boxes, and one line drawing of a moonflower that the opening headline wraps beside.

## Palette (tokens at the top of `site/css/desk.css`)

Morning
- plaster `#efe9de` page; warm white `#f9f5ee` fields; linen `#e3d9c8` wins band
- oat `#cbbda4` hairlines; stone `#5f564b` secondary text; walnut `#33241a` text and footer band
- moss `#39432f` the one accent: the dial band and solid buttons
- brass `#a07f3e` label hairlines and the flower; brass ink `#6f531a` where brass has to be read

Evening (follows the phone; designed, not inverted)
- espresso `#1c1613` page; cocoa `#251e1a` wins band; charcoal `#2c2825` dial band; ember `#120e0c` footer
- parchment `#eadfcd` text; dusk `#baad98` secondary text; lit brass `#cda965` takes over as the accent

No pure white, no pure black. Every text pair measures at least 5:1 in both themes.

## Type (self-hosted in `site/fonts`)

- Newsreader, upright and italic, for headlines, numerals and asides. Sentence case, tight leading, weight about 370.
- Hanken Grotesk for reading text at 1.0625rem and for the small tracked capitals (0.72rem, 0.2em).
- Capitals are kept for section labels, the day under an agenda date, and the word "Unconfirmed". Everything else is sentence case.
- All text sizes are in rem and the root follows the iPhone's text size. Display sizes that must fit a line (the opening headline, the phone number, the countdown) take their size from the screen width instead.

## Spacing

`0.25, 0.5, 0.75, 1, 1.5, 2.5, 4, 6rem` (`--s-1` to `--s-8`). Sections are 4rem apart. The page margin is 6.2vw (24px on a 390 screen). Tap targets are `max(3rem, 48px)`.

## Principles

1. One loud thing. The station number in the dial is the largest type on the page. Nothing competes with it.
2. Rules and bands, not boxes. One hairline between items. Corners are square or 2px. No shadows, no gradients.
3. One motif, used twice: the moonflower beside the opening headline and its bloom above the dedication.
4. State is said in words and drawn in shape, never colour alone: a filled square is open, half is opening soon, hollow is closed, dashed is unconfirmed, a diamond asks for something.
5. The board is a list in a catalog. The lead contest is set large, the sister stations small, so no two neighbours look stamped out.
6. One motion: a slow fade as the page arrives. Nothing pulses, slides or bounces. Reduced motion turns it off.
7. Words are written to her: warm, plain, no exclamation marks, no emoji. Station names are plain text; no station's or shop's look is borrowed.
8. Check every change at 320, 390 and 430 wide, in both themes, and at a larger text size: `npm run shots`.
