# Contest Desk: design brief

Not a utility. It should feel like a page from a well-made home catalog: warm, calm, set by hand.

## The layout idea

A catalog page hung from the left margin: small labels whose hairlines run off the right edge, three full-width bands of colour (the dial, the wins, the footer) in place of boxes, and one line drawing of a moonflower that the opening headline wraps beside. One hairline under the masthead runs to both edges of the screen, like the rule under a running head.

On the phone it is one column. The answer comes first and is never split badly: "On hold" stays large and the date sits under it as a quieter italic line, a date or a time moves to the next line whole (`.nb`), and the sentence after it is balanced beside the flower.

## On a computer

The desk has a second home on a computer, and it is set as a spread, not a stretched phone column.

- Every section shares one split, 5 to 7. The short thing sits on the left (the sentence, the number, the count) and the long thing runs on the right (the list). The countdown sits beside the next thing to listen for, as the picture on that row.
- The sentence that opens Coming up and the board stays in view on the left while its list scrolls past.
- The dial keeps the number on the left, as large as the column allows, with the callback lines to its right behind one upright hairline. A live window sets its three numbers side by side on shared rows, so they stay level.
- Wins reads as a ledger: the count and the buttons on the left, the list on the right, the backup straight under the list.
- A fold opens into the right column, under its own title. The footer puts the small print in two columns under one rule.
- The page stops widening at 78rem and is centred. The bands still fill the screen and the label hairlines still run off its right edge.
- It is measured in her text size, not in pixels: the spread needs 58 of them across (`@container desk (min-width: 58rem)`). No iPhone gets it, even on its side, and large text on a tablet gets the single column back.
- A mouse gets a quiet answer and nothing moves: a link's underline doubles, a solid button softens toward its own lettering, an outlined one takes a wash, a fold's title takes the brass hairline. The keyboard gets a 2px ring in the accent, 3px off the thing it is on.
- A Mac reports a 13px system text size meant for menus. A screen with a mouse keeps the browser's own size instead.

## Palette (tokens at the top of `site/css/desk.css`)

Morning
- plaster `#efe9de` page; warm white `#f9f5ee` fields; linen `#e3d9c8` wins band
- oat `#cbbda4` hairlines; stone `#5f564b` secondary text; walnut `#33241a` text and footer band
- moss `#39432f` the one accent: the dial band and solid buttons
- brass `#a07f3e` label hairlines and the flower; brass ink `#6f531a` where brass has to be read

Evening (follows the phone; designed, not inverted)
- espresso `#1c1613` page; cocoa `#2c231d` wins band; charcoal `#2c2825` dial band; ember `#120e0c` footer
- parchment `#eadfcd` text; dusk `#baad98` secondary text; lit brass `#cda965` takes over as the accent

No pure white, no pure black. Every text pair measures at least 5:1 in both themes.

## Type (self-hosted in `site/fonts`)

- Newsreader, upright and italic, for headlines, numerals and asides. Sentence case, tight leading, weight about 370.
- Hanken Grotesk for reading text at 1.0625rem and for the small tracked capitals (0.72rem, 0.2em).
- Capitals are kept for section labels, the day under an agenda date, and the word "Unconfirmed". Everything else is sentence case.
- All text sizes are in rem and the root follows the iPhone's text size. Display sizes that must fit a line (the opening headline, the greeting, the phone number, the countdown) take their size from the screen width instead.
- Reading text grows as far as she sets it. Headlines grow with it up to the first of the larger accessibility sizes and then hold (`--rem-cap`: what a 28px root gives on a 320 screen), so a heading never crowds out the sentence under it.
- The desk's own address, in Setup, is there to be typed. It is set in full ink and sized by the screen so it stays on one line: a line that ends at a hyphen leaves her wondering what to type.

## Spacing

`0.25, 0.5, 0.75, 1, 1.5, 2.5, 4, 6rem` (`--s-1` to `--s-8`). Sections are 4rem apart. The page margin is 6.2vw (24px on a 390 screen), never under 16px and never tied to the text size, so large text keeps its room. Tap targets are 3rem, never under 48px, and stop growing at a fifth of the screen. On a computer the margin is 5vw and the two columns sit 6vw apart.

When her text is very large, things fall into line instead of squeezing: an agenda's items drop under their date, a pair of links wraps, a table's figures take their size from the screen. Nothing is clipped from the smallest text size to the largest, at 320, 390 and 430 wide.

## Principles

1. One loud thing. The station number in the dial is the largest type on the page. Nothing competes with it.
2. Rules and bands, not boxes. One hairline between items. Corners are square or 2px. No shadows, no gradients.
3. One motif, used twice: the moonflower beside the opening headline and its bloom in the footer.
4. State is said in words and drawn in shape, never colour alone: a filled square is open, half is opening soon, hollow is closed, dashed is unconfirmed, a diamond asks for something.
5. The board is a list in a catalog. The lead contest is set large, the sister stations small, so no two neighbours look stamped out.
6. Quiet motion, once: the page fades in, the moonflower draws itself as it arrives, and a fold's words fade up when it is opened. Nothing loops, pulses, slides or bounces, and a pointer changes weight and tone, never position. Reduced motion turns all of it off.
7. Words are written to her: warm, plain, no exclamation marks, no emoji. Station names are plain text; no station's or shop's look is borrowed.
8. Check every change at 320, 390 and 430 wide, in both themes, and at a larger text size: `npm run shots`. Check the spread at 1024, 1280, 1440 and 1920, in a short window, with a mouse and with the Tab key.
9. If the scripts never run, the page still says something true: the station number stays in the dial, the rules and setup stay, and a section with nothing in it is left out.
