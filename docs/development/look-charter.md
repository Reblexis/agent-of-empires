# Charter, the look of the dashboard

A desk in daylight. What agents bring reads like a document: a For you card is a page, its line is a
headline. Paper, ink, ruled lines and one deep purple. Picked by Viktor on 24 Dec 2026 (#3357).

Charter changes colour, type, radius, rules and timing. It moves nothing, adds no element and changes no
wording. The values live in `web/src/styles/charter-tokens.css` under `html[data-look="charter"]`, the rules
that a value alone cannot express in `web/src/styles/look.css`; evening adds `data-look-tone="evening"`.

## Rules

1. Purple means "yours": selected, focused, or the button that acts. Nothing else is purple.
2. Status colours only mark status. Red is only for "needs you", errors and destructive buttons.
3. The serif is for things you read as a title. Controls are sans, numbers and facts are mono.
4. Structure comes from ruled lines and three grounds (desk, sheet, page), never from shadows.
5. One surface is one ground. A box inside a box is a rule, not a second fill.

## Colours

Ratios are against page / sheet / desk (`surface-950` / `surface-900` / `surface-800`). Body text must reach
7:1 and other text 4.5:1 on all three. Marks and focus must reach 3:1.

| Role | Token | Day | Ratio | Evening | Ratio |
| --- | --- | --- | --- | --- | --- |
| Page: inputs, card, selected row | `surface-950`, `surface-850` | `#fdfdfa`, `#fafaf6` | | `#0b0907`, `#272320` | |
| Sheet: chat, panels | `surface-900` | `#f4f4ef` | | `#1f1c19` | |
| Desk: sidebar, dialogs, menus, hover | `surface-800` | `#e8e8e1` | | `#2d2924` | |
| Rule, pressed toggle | `surface-700` | `#d2d2c8` | | `#433d35` | |
| Title, primary text | `text-primary` | `#1b1b18` | 16.9 / 15.6 / 14.0 | `#ece5d8` | 15.9 / 13.5 / 11.5 |
| Body | `text-secondary` | `#45443e` | 9.6 / 8.9 / 7.9 | `#cac1b1` | 11.1 / 9.5 / 8.1 |
| Facts, times, hints | `text-dim` | `#59584f` | 7.0 / 6.5 / 5.8 | `#b2a897` | 8.5 / 7.2 / 6.1 |
| Accent as text | `brand-400` | `#531a3f` | 13.0 / 12.0 / 10.7 | `#dcadc9` | 10.3 / 8.8 / 7.5 |
| Control outline | `--look-control` | `#8b8a7e` | 3.4 on page | `#7a7165` | 4.1 on page |

In the evening the page inside a card is `surface-850`; `surface-950` is the ground of an input.

| Button | Day | Evening |
| --- | --- | --- |
| Action: `--look-action` with `--look-on-action` text | 12.1 | 5.4 |
| Action, hover | 8.6 | 6.7 |
| Destructive: `--look-danger` with white text | 6.7 | 6.2 |

Three places where one token serves two jobs, settled in `look.css`:

- **Evening action button.** The app puts both white and `surface-950` text on `brand-600`, which sits exactly
  between them in the evening. Every `bg-brand-600` therefore gets one fill and one text colour.
- **Evening destructive button.** `status-error` is light there so that it reads as text. Destructive buttons
  and red counts take `--look-danger` as their fill.
- **Spinner on the terminal by day.** It uses `text-dim`, which is dark by day, and takes `--look-term-dim`.
  The "Reconnecting" strip lies on the sheet above the terminal, so its amber keeps its contrast.

Fixed palette classes such as `text-amber-300` or `bg-sky-950/30` are drawn for a dark ground. By day the
token file turns those steps around (text dark, fills pale); in the evening they are Tailwind's own again.

## Type

| Use | Font | PC | Phone |
| --- | --- | --- | --- |
| Card line | Brygada 1918, 600 | 20 / 23 | 24 / 28 |
| Title in Task info | Brygada 1918, 600 | 24 / 28 | 24 / 28 |
| Title of the open session | Brygada 1918, 600 | 19 / 26 | 19 / 26, 22 / 28 in the head of #3352 |
| "Sessions", dialog title, "Excalibur" in the top bar (16 on the phone) | Brygada 1918, 600 | 18 / 20 | 20 / 24 |
| Task title in Timeline | Brygada 1918, 600 | 16 / 20 | 17 / 22 |
| Chat | Schibsted Grotesk, 400 | the user's font size, 1.55 line | same |
| Card body | Schibsted Grotesk, 400 | 14 / 20 | 16 / 24 |
| Row title in the sidebar | Schibsted Grotesk, 500 (600 selected) | 14 / 18 | 16 / 21 |
| Buttons, tabs, menus | Schibsted Grotesk, 500 | 13 or 14 / 20 | 15 / 20 |
| Task number, role, percent, time, score, hints | IBM Plex Mono or Schibsted Grotesk, 400 | 13 / 16 | 13 / 16 |
| "Needs you" heading | IBM Plex Mono, 400, capitals, 0.05em | 13 / 20 | 13 / 20 |

Viktor has astigmatism: thin or small type blurs, on a dark ground most of all. So:

- Nothing is lighter than weight 400, and nothing that must be read is smaller than 13 px. `look.css` lifts
  every smaller size the app uses to 13 px on the 16 px line it already has, so rows keep their height. The
  price is width: long names in a meta line are cut a few letters earlier.
- Text of 13 px gets weight 500 in the evening ground, and the whole terminal is 500 while its ground is dark.
- Every text reaches 4.5:1 on its own ground, hints included. Only disabled buttons are under it.
- Paper is the ground all day, because light type on dark is what blurs.

Never set the serif under 16 px. An agent's report in the Agents lane keeps the sans at 14: its line is often a
whole paragraph. The three new fonts are 100 KB; the letters of Czech and its neighbours (ř, ů, č) are 39 KB
more in their own files, fetched only when a page shows one.

## Mark

A serif E whose middle bar is drawn out to a blade. `web/public/icon-charter.svg` by day (`#5b1d45`),
`icon-charter-evening.svg` in the evening (`#dcadc9`). `look.css` puts it wherever a page shows the icon: the
top bar, the start page, About, and the sign-in pages. The browser tab and the installed app keep today's icon.

## Spacing, radius, rules, motion

| What | Value |
| --- | --- |
| Spacing steps | 4, 8, 12, 16, 20 px |
| Card | 16 px sides, 14 px bottom, 8 px under the meta rule |
| Sidebar row | 4 px top, 6 px bottom |
| Chat | 20 px sides, 16 px between messages |
| Radius | 2 px marks, 3 px everything else, 4 px at most. Round only for dots, rings and the unread count |
| Rule | 1 px `--look-rule`. Under the session title 1 px `--look-rule-strong` |
| Shadow | `--look-shadow` on cards, Task info and the selected row; `--look-shadow-over` on dialogs, menus and toasts; none elsewhere |
| Hover, press | `--look-dur-fast`, 100 ms, colour only |
| Open, close, select, switch lane | `--look-dur-base`, 240 ms, `--look-ease` |
| Card arriving | fades in while rising 6 px, 240 ms: the page settles |
| Status dots | breathe slowly, opacity 1 to 0.6, 2.4 s, ease in and out |
| Reduced motion | no movement and no breathing |

## Terminal: dark by default

The terminal is dark unless "Light terminal" below is chosen. Agents paint their output in fixed colours made for a
dark ground; a light ground alone would wash them out, so the light terminal re-values each of them.

To make the step from paper to dark easy on the eyes, the ground is a soft warm charcoal and not black
(foreground 12:1, not 17:1). It lies flush with the pane, without margin or radius, and keeps today's font,
Geist Mono: switching the look, or the clock changing the ground, never changes the terminal's size or its
columns.

| Index | Name | Value | On day ground | On evening ground |
| --- | --- | --- | --- | --- |
| ground | `--term-bg` | `#23201d` day, `#171411` evening | | |
| text | `--term-fg` | `#e6dfd2` | 12.2 | 13.8 |
| cursor | `--term-cursor` | `#d9a9c6` | 8.1 | 9.1 |
| 0 | black | `#14120f` day, `#0b0907` evening | ground only | ground only |
| 1, 9 | red | `#ec8474`, `#f49c8d` | 6.3, 7.7 | 7.1, 8.7 |
| 2, 10 | green | `#86c497`, `#9dd4ac` | 8.0, 9.6 | 9.0, 10.9 |
| 3, 11 | yellow | `#e6b363`, `#f2c67e` | 8.5, 10.2 | 9.6, 11.5 |
| 4, 12 | blue | `#8fb8dc`, `#a9cbe8` | 7.8, 9.6 | 8.8, 10.8 |
| 5, 13 | magenta | `#d6a0c0`, `#e4b9d2` | 7.4, 9.4 | 8.4, 10.6 |
| 6, 14 | cyan | `#86c0b8`, `#9fd2ca` | 7.9, 9.7 | 9.0, 11.0 |
| 7, 15 | white | `#d6cebf`, `#fbf6ea` | 10.4, 15.0 | 11.7, 17.0 |
| 8 | grey | `#a0978a` | 5.6 | 6.4 |

Code blocks in the chat and in cards are not a terminal: they are part of the page. By day they need the
light Shiki theme (`github-light`), in the evening `github-dark`. The look chooses it (`lookSyntax` in
`web/src/lib/look.ts`), because the server's theme would leave pale code on paper.

## Light terminal

A choice for the paper ground (`data-look-term="light"`): the terminal is a page like the rest. Dark text on
paper blurs less for astigmatism, so its text goes back to weight 400. In the evening ground the terminal stays
dark. Size, font and columns are the same as in the dark one.

| Part | Value | Ratio |
| --- | --- | --- |
| Ground | `#fbfbf7`, a shade under pure page white, against glare | |
| Text | `#1b1b18` | 16.6 |
| Dim text | `--look-term-dim`, `#59584f` | 6.9 |
| Cursor | `#5b1d45`, the letter in it takes the ground | 11.9 |
| Selection | the cursor's purple at 16%, text keeps its colour | at least 4.9 |
| Links | the colour the agent gave, underlined as today | at least 6.6 |

The 16 colours have no values of their own here: those of the dark terminal go through the same rule as every
other colour. The last two columns are the ratio on the ground and on the darkest tint a background can
become (`#ffc4c3`).

| Index | Name | On dark | On paper | On ground | On darkest tint |
| --- | --- | --- | --- | --- | --- |
| 0 | black | `#14120f` | `#14120f` | 18.0 | 12.4 |
| 1 | red | `#ec8474` | `#892b20` | 8.3 | 5.7 |
| 2 | green | `#86c497` | `#1d5b34` | 7.8 | 5.4 |
| 3 | yellow, as dark amber | `#e6b363` | `#724500` | 7.9 | 5.5 |
| 4 | blue | `#8fb8dc` | `#254b69` | 8.9 | 6.1 |
| 5 | magenta | `#d6a0c0` | `#653854` | 9.0 | 6.2 |
| 6 | cyan | `#86c0b8` | `#13504a` | 8.9 | 6.1 |
| 7 | white, as dark ink | `#d6cebf` | `#363024` | 12.6 | 8.7 |
| 8 | grey | `#a0978a` | `#4c4439` | 9.2 | 6.3 |
| 9 | bright red | `#f49c8d` | `#813429` | 8.2 | 5.7 |
| 10 | bright green | `#9dd4ac` | `#205533` | 8.4 | 5.8 |
| 11 | bright yellow | `#f2c67e` | `#6d4700` | 7.9 | 5.4 |
| 12 | bright blue | `#a9cbe8` | `#25425a` | 10.1 | 6.9 |
| 13 | bright magenta | `#e4b9d2` | `#563449` | 10.2 | 7.0 |
| 14 | bright cyan | `#9fd2ca` | `#164842` | 9.9 | 6.8 |
| 15 | bright white, as full ink | `#fbf6ea` | `#232017` | 15.7 | 10.8 |

### Colours an agent sends itself

Claude Code and Codex send 256 or true colours made for a dark ground. Each is turned with one rule in OKLCH,
which `look.css` writes as a CSS relative colour. `l` (0 to 1), `c` and `h` are those of the colour that was sent.

| Case | Lightness | Chroma | Hue |
| --- | --- | --- | --- |
| Text | `min(0.43, l, 0.43 - 0.6 * max(0, l - 0.6) * max(0, 1 - c / 0.1))` | `min(c, 0.14)` | `h` |
| Background | `0.985 - 0.12 * l` | `min(0.085, c * l)` | `h` |
| Dim text with a colour | `0.45` | `min(c * 0.5, 0.06)` | `h` |

- **Text.** Lightness 0.43 is the highest at which every hue still passes: 6.6:1 on the ground, 4.5:1 on the darkest
  tint. Checked over the whole RGB cube in steps of 15. The last term turns greys around: white, the strongest
  text on dark, becomes the darkest ink, and mid grey stays the weaker one. Colours keep their hue and skip it.
- **Background.** Always a pale tint, so the text rule needs no knowledge of what lies under it. A stronger ground
  gives a stronger tint: in a diff the changed word stays darker than its line.
- **Inverse video.** Swap the two colours first, then apply the rules. With no colour given it is ink with ground-coloured
  text, the one dark fill on the page.
- **Dim.** Never opacity: on paper it drops under 4.5:1. Dim text loses its colour, not its contrast.
- **Without relative colours** in the browser, the terminal keeps its dark ground.

| Sent by Claude Code | On paper |
| --- | --- |
| Accent `#d77757` | `#872f0c`, 8.3 |
| Success `#4eba65`, error `#ff6b80`, warning `#ffc107` | `#00631b` 7.2, `#8c2237` 8.4, `#724500` 7.9 |
| Removed line `#7a2936`, word `#b3596b` | `#ffdee1`, `#ffd1da` |
| Added line `#225c2b`, word `#38a660` | `#d8f1d9`, `#b7f1c5` |
| Your message on `#373737` | `#ececec` |

Measured in the dashboard on recorded screens of both agents (24 Dec 2026, PC width): the weakest text is 5.9:1 in
Claude Code and 6.2:1 in Codex. Switching the terminal's ground moves nothing and sends no resize.

## Evening: a choice, not the default

Paper is the default ground day and night. Viktor, 24 Dec 2026: "light all the time unless it hurts sleep
clearly but i haave astigmatism so i think its imporatnt". The setting "Charter ground" offers three:

- **Paper**, the default.
- **By the clock:** evening from 19:00 to 07:00 in the device's own time. It is set at load, checked once a
  minute and when the tab becomes visible again.
- **Evening**, always.

None follows the device's dark mode: a PC that is always dark would never show paper. The change never moves
the scroll or the focus.

Evening keeps type, shape and spacing. The ground is a warm brown black, the ink is cream and not white, and
the purple turns to a pale mauve so it still reads. A raised surface is lighter than the one under it.

## Session states

The mark is the dot or ring the row already has. State never depends on colour alone: the ring, its corner
dot and the spoken label stay. The sidebar's red, green and amber dots do not shade by priority as they do in
today's look: light shades vanish on paper, and the number beside the dot says it.

| State | Day | Evening | How it shows, and why |
| --- | --- | --- | --- |
| Running | `#1a6b3d` | `#82c497` | Green, breathing. Alive, nothing to do |
| Waiting | `#944000` | `#f5b65c` | Burnt amber, the strongest amber: it is blocked on him |
| Fresh idle | `#7c5200` | `#d59d4e` | Quieter ochre, breathing while the turn is new |
| Idle | `#67665d` | `#9a9183` | Pencil grey, still |
| Unread | `#1a5f82` | `#8fc3e0` | Blue, and the title in semibold: news, not a demand |
| Error, needs you | `#b0261b` | `#f0806f` | Red. The one colour that pulls the eye across the page |
| Starting | `#7f4a12` | `#cda257` | Brown amber with the existing spinner: about to be running |
| Stopped | `#7c7b70` | `#827a6d` | Lightest grey, still. He ended it. A mark only, 3:1, so its word uses `text-dim` |
| No state set by the agent | `#7c5200` | `#d59d4e` | Ochre dot and title instead of the bright yellow, which vanishes on paper |
| Dormant | `#75663f` | `#ab8f62` | Faded ochre, still: parked, can be resumed |

| Row | How it shows, and why |
| --- | --- |
| Hover | Ground half way to `surface-700`, 100 ms. Nothing moves |
| Selected | The row becomes a page: `surface-950` by day, `surface-850` in the evening, 1 px `session-active` frame, 3 px radius, `--look-shadow`, title semibold, number in purple. The frame is purple because a grey one is under 3:1 on the desk |
| Predecessor | Number and title in purple text, no fill, for every session up the tree. It reads as the line the open page came from, and cannot be taken for the selected row |
| Selected and needs him | The frame stays purple and the corner dot stays red. Selection never hides a state |

## Card states

| State | How it shows, and why |
| --- | --- |
| Needs you | A page with a 2 px red rule on top instead of a coloured left edge: a letterhead. Score and lit bars red |
| Info | The same page with a green rule on top, score and bars green |
| Done | Grey rule, the line in `text-dim`, no shadow. It lies flat, it is filed |
| Seen (button) | Outline `--look-control`, text `text-secondary`; hover fills with the desk |
| Folded | One line in sans 14, not the serif: a list to scan. Same coloured rule |
| Expanded | The page grows downwards in 240 ms; the meta row stays at the top of the card with its rule |
| Draft | The word "Draft" in amber mono in the meta row. The amber says it waits for him, not for an agent |
| With HTML | The attachment sits between two hairlines at the full width of the text, no frame of its own. It keeps its own colours |
| Choice | Page ground, 1 px `--look-control` outline |
| Choice, hover | Outline purple, ground 6% purple |
| Choice, pressed | Filled purple with page-coloured text, at once |
| Sending | The pressed choice stays filled, the rest go to 50% until the answer is taken |
| Sent, Delivered, Answered | Icon and word. Sent grey, Delivered and Answered green. The message itself in `text-secondary` |
| Not sent | Icon and word red, "Try again" in purple beside it. The text is never lost or dimmed |

## The rest

| Part | Decision, and why |
| --- | --- |
| Task info | One page on the panel: title in the serif, facts in two columns with a hairline above each, label in `text-secondary`. It reads like the front sheet of a file |
| Timeline | A ruled list on one page: number, ring and percent in mono, title in the serif at 16, dates in mono. The current task has its number in purple, "now" is a purple line. Bands stay where they are |
| Dialogs | Desk ground, `--look-shadow-over`, title in the serif at 18, rule under it. The scrim is ink at 40% by day and black at 60% in the evening, so paper does not turn muddy |
| Menus | Desk ground, 1 px rule, `--look-shadow-over`. The row under the pointer turns to page. A destructive entry is red text |
| Toasts | Page ground, 1 px rule, `--look-shadow-over`, text `text-primary`. An error has a 2 px red rule on top like a card and keeps dark text, so a long message still reads |
| Focus ring | 2 px `brand-600`, 2 px away from the control, on everything reachable by keyboard: at least 10:1 by day, 3.2:1 in the evening. An input shows its purple outline instead |
| Pressed toggles, tabs | Purple semibold text, with a 2 px purple line under a tab, no filled pill. A filled pill would look like a card |

## For you on the phone

The layout is that of #3352, untouched.

- **Head and bottom bar:** desk ground, a rule between them and the page. The session name is in the serif at 22. The
  open tab is purple and semibold, its count a purple square with page-coloured text.
- **Lanes:** two words over one hairline, the open one purple with a 2 px line.
- **Card:** the same page as on the PC, line at 24, body at 16. Choices are at least 48 px high.
- **Sent rows:** on the sheet ground above the box, 44 px each, states as in the table above.
- **Writing box:** page ground, `--look-control` outline, purple when focused. The text on Send is page-coloured on purple.
- **Speaking:** the outline stays purple, the bars are purple, the words still being heard are `text-dim` and
  settle to `text-primary`. Stop is ink with a red square, so it cannot be taken for Send.
- **Session picker:** a sheet of the page from the bottom, 52 px rows, ink scrim at 40%.
