# For you: each session's queue of what it tells you

Every session has two parts on the web dashboard: its **work**, the terminal,
unchanged, and **For you**, the queue of what the session needs from you and
what is useful to know. You read and answer there; the terminal still takes an
answer too.

Viktor, 2026-12-06: "each session should be split into it's work.. so what its'
doing tand then what it wants to tell me/ have an answer from me on.. in thsi
queu style just like in vcihal.com/io".

## Global and This session

Global shows every open card in the current profile once, including older
cards and hidden or inactive sessions. Global follows the profile reported
by `/api/about`. Plain `aoe serve` follows the current default profile.
An explicit `-p` selects that profile instead. The same access rules apply as in
This session. Both lanes use the original session ID and posting time for
drafts, replies, attachments and closing. A change in one applies to both.

In a long queue, the first cards of the open lane are usable while the rest load. All
cards appear automatically in order, in small batches that preserve any answer already started.
Opening or reordering the queue does not measure empty answer boxes. A draft
grows to fit its text up to a third of the screen and shrinks when cleared.
Refreshing the queue reuses unchanged card bodies.

A reply leaves a receipt in the [sent marker](#the-sent-marker), with the card
number, the words sent and the time. Receipts stay in this browser and
profile across reloads. They do not count as open items. Seen and Done
never create receipts. While For you is visible, receipts that are still on
their way are checked by themselves, one at a time and spaced apart, ever less
often but never given up. Coming back to the page checks again at once.
Checking neither submits nor starts anything. For Claude the check asks
whether aoe's send queue still holds the reply, for Codex whether the exact
reply is in the original thread. Missing Codex proof shows Not confirmed. Late results cannot take
back Delivered, restore a dismissed receipt or cross profiles. A failed or uncertain send keeps the draft.
An explicit Codex queue rejection says the queue rejected the reply. Only
a busy lifecycle lock suggests trying again shortly. A lost acknowledgment
stays unknown. Neither a rejection nor a missing acknowledgment triggers
another submission. An answer or receipt check that fails with a server or
network error gives one explanation beside the draft or receipt. No generic
error toast duplicates it.

Global sorts by descending effective score, then newest first, then session
ID and descending item number. The local score applies unless Daily goals
sets a Global score. A local edit leaves that override intact. Reset uses
the latest local score. Ranking never posts a card or changes the local order.

Only Daily goals (`4de934002dfa4308` in the selected profile, identified by
`AOE_INSTANCE_ID`) runs these commands. Neither accepts a session selector.

```sh
aoe session for-you global
aoe session for-you rank <full-session-id> 12 9
aoe session for-you rank <full-session-id> 12 reset
```

The first prints the Global response as JSON. Ranking names an open item by
its owner's full ID and item number and accepts 0 to 10 or `reset`.

## The rules

1. **An open item is yours.** It stays exactly as it is, the same card in the
   same place with the same time and your draft, until you answer it, press
   Seen or Done, or the session takes it out as addressed.
2. **New information is a new item**, added beside the open ones.
3. **A turn with nothing new changes nothing.**
4. **The session touches an item only by naming it**: it edits that one item
   in place, any part of it, or takes it out as addressed.
5. **An item is current, or it is gone.** One that is addressed, or no longer
   matters, is taken out of the queue (`addressed`); one whose facts changed
   is updated in place. There is no outdated state. Addressed is the only way
   a session takes an item out: it is kept in the session's history and can
   be put back (`restore`).

Viktor, 2026-12-09: "the point isthat blocks i havent answered or read /
information i havent received i being delted even though it is still useful
for me ot answer it and not outdated.. so i woul djust like eto fix the root
ccause there", and "i can clear it if it ontains outdated important
imformation.. or if it already has been adressed". Viktor, 2026-12-10: "and
actually when something is adressed then it should be removed.. outdated
shouldnt exist it either is irrelevant or useulless now and then it should be
removed or it is in need of update and then it should jsut be updataed..".
6. **An item's number never changes.** It is given when the item is added and
   is never shifted or reused, so a number a session saw earlier names that
   same item or none.

Viktor, 2026-12-08: "if there is a prompt repeating in fromation of alrady
present one.. and the infromation doesn't need updating.. or it's not outdated
it shouldn't remove it and spanw itself instead.. it should keep the prompt
thtere and add a new prompt with the new infromation.. because right now it
just keeps refreshing too mcuh and i keep losing the for mes".

## What the session runs

A session adds a card whenever it has one block of information for you or one
thing you must answer or do: none, one or several in a run, at any point.

```sh
aoe session for-you add 7 --state answer "Approve the ad budget" --body-file card.md --option Yes --option No
aoe session for-you add 3 --state info "Backtest finished: 17.1 vs 22.7" --html-file chart.html
aoe session done                                            # the task is complete: the session can be closed
```

`add` takes the score (0 to 10), the kind (`answer` or `info`), the line, and
optionally the body (`--body <text>` or `--body-file <path>`, `-` for stdin),
an HTML file (`--html-file`) and choices (`--option`, repeated). Its body is
what it is given, never the turn's reply. A line an open card of the same kind
already says adds nothing, as below; it prints the new card's number and then
the open items. `done` marks the session done until its next run and changes
no card.

A turn may also end with the state and score call
([session-priority.md](session-priority.md#the-session-state-and-its-color)).
Its line is what adds an item:

```sh
aoe session priority 7 --state answer                       # nothing new: state and score only
aoe session priority 7 --state answer "Build, change or drop the Timeline redraw"   # a new item
aoe session for-you                                         # the open items, with their numbers
aoe session for-you update 12 "Build or drop the Timeline redraw"   # item #12's line, in place
aoe session for-you update 12 --body-file card.md --score 8         # its body and score
aoe session for-you addressed 14                            # item #14 is addressed: out of the queue
aoe session for-you restore 14                              # back in the queue, as it was
aoe session for-you score 11 8                              # item #11 now scores 8
```

- Without a line the call sets the state and score and marks the turn. When
  that turn's reply ends in a **NEEDS YOU** box and the turn added no Needs
  you card, before or after this call, aoe adds the Needs you card itself: its
  line is the box's first line, its body the whole reply, its score the call's.
  When the turn did add one, the box is that card's reply and adds nothing.
  A box that an open Needs you card already says, also in other words (three
  words in four shared, every number equal), adds nothing, and so does a reply
  without a NEEDS YOU box. A later call
  in the same turn replaces the mark. The card shows once the turn is over
  and the queue is read. A still open question keeps the session on `answer`
  by a call without a line and a reply without a NEEDS YOU box.
- A line that an open item of the same kind already says adds nothing, and the
  call says so. The same words in another case or punctuation count as the
  same line, and so does a re-wording that shares four words in five with
  every number equal. The open item takes the new score.
- An `info` line scored 0 adds nothing.
- `update` edits any part of the item in place and keeps the rest: the line
  (its words), the body (`--body <text>` or `--body-file <path>`, `-` for
  stdin), the kind (`--state`), the score (`--score`) and the choices
  (`--option`, repeated, or `--no-options`). The item keeps its number and
  time, so it is the same card with the same draft; a new kind or score
  moves it in the order as any item of that kind and score. A card whose
  asks were answered or got cards of their own is refreshed this way, not
  re-posted.

Viktor, 2026-12-09: "ok but then cant you then refresh the cards
correspondingly", and "all the cards should be editable fully".
- `addressed` takes the items out of the queue, closed as addressed and kept
  in the history; `restore` opens an item closed as addressed again, with its
  number, time and body.
- What the call prints after the items names `update`, `addressed` and
  `score`.
- A number that names no open item changes nothing and the command fails;
  `addressed` with several numbers changes all or none.
- The call prints the open items in the order they show, each with its
  number as `#n`. The commands default to the session in `$AOE_INSTANCE_ID`; `--session <id or
  title>` names another.

## An item

- **Kind**: `answer` shows as **Needs you**, `info` as **For you**, `done` as
  **Done**.
- **Line**: the call's text, the item's heading.
- **Options**: the call's `--option` choices; tapping one answers with it.
- **Body**: the reply that ended the turn the item was added in, whole, taken
  from the session's transcript: the agent's text after the call and before
  the next prompt. Until that turn ends, or when aoe cannot read the
  transcript, the item shows its line alone. A body the session set with
  `update` replaces it and is kept.
- **Score**: the call's score.
- **Number**: one more than the highest number the session's queue has
  given, fixed for the item's life.

Items are kept in `<app_dir>/for-you/<session id>.json`, the newest 50 per
session.

## Interactive HTML

`aoe session for-you update 12 --html-file preview.html` attaches or replaces a
self-contained UTF-8 document up to 2 MiB. An empty file removes it. The
line and markdown must stand alone. They stay unless explicitly edited.
The item keeps its number, time, choices, draft and attachment across
unrelated edits and restore. Only the revision is in queue JSON and drafts.
The file lives separately under `for-you/<session id>/` until replaced,
removed or evicted with the item.

An open card shows its document below the text at full inline height by
default. Scroll the queue to read it. Above 70% of the queue height,
**Show less** folds the document to that height and **Show all** restores it.
The card's header stays in view while a tall card
scrolls. Its **Open in its own window** icon opens the document alone in a new
browser window or tab, and its Maximize preview icon fills the available screen. The expanded toolbar zooms only the document, from 50%
to 300% in 25-point steps. Scroll to reach magnified content. The percentage
resets zoom to 100%. Restore or Escape returns to the same card and scroll
position at its inline height, even from inside the preview. A close the browser
makes itself, such as the phone's Back gesture, returns it inline too. Once
the preview is inline, every click and tap reaches the dashboard again.
Only the expanded viewer can request its own restoration. Resizing keeps the running document
and reply draft intact and never sends a reply or marks the card Seen. Replies and card actions remain outside it, usable even
when the document fails. Inline styles, scripts, SVG, canvas and embedded
data work in a sandbox without dashboard access, persistent browser
storage, network resources, form submission, popups or outer navigation.

The document's own window is a dashboard page that holds nothing but the
card's line and the same viewer. The document runs in the same sandbox as in
the card, with no more rights: no dashboard access, network, storage, popups or
navigation. The window asks for the sign-in like every dashboard page. It
shows the revision that was open when you clicked, and says so when that
document is gone. It sends nothing: a document with a reply form says to
answer on the card, and what you fill in there stays there.

### Form replies

An author opts in each editable control with `data-aoe-reply` and a unique
`name`, for example `<input type="checkbox" name="B" data-aoe-reply>`.
Use 1 to 80 ASCII letters, digits, spaces, dots, underscores, colons or
hyphens. Checkboxes give true or false. Text and number inputs, textareas and
single selects give their exact strings, including blanks. Leave other controls,
private fields and generated summaries unmarked. A reply may include 1 to 128
fields, up to 2,048 UTF-8 bytes per value and 8,192 bytes of fields JSON.

In either lane, editing a marked field shows **Unsent changes** and a Send
button that stays in view while scrolling the form. Editing alone sends nothing.
Send, Enter in the reply box and tapping an option all request values from
this card's current document for review. An option supplies the answer text.
A typed answer is optional. Only confirmation sends the reviewed
snapshot alongside the answer to the original owner. The last line has the
form `AoE form v1: {"revision":"…","fields":{"B":false,"changes":"Keep A"}}`.
Treat fields as data from the attachment. Valid edits to opted-in fields
stay in a local tab draft for the original owner, card and attachment revision.
Returning from Chat, remounting or reloading in the same tab restores those
values when tab storage is available. The sandbox receives only its own form
values. It has no access to browser storage or the typed answer. A replacement
starts fresh. Successful submission or dismissal clears the local form draft.
Editing, resizing, canceling review or pressing Seen sends no fields to a
server or agent. A missing,
invalid or oversized response cannot silently send a partial form. Unmarked
documents and ordinary replies keep their existing behavior.

## Pictures in an item

The body is markdown, and the queue draws what a session wants to show:

- A ` ```chart ` block becomes a bar chart from zero: one `label: value` per
  line, anything after the number kept as its unit, and an optional `# title`
  line. A block with no number stays as code.

  ````md
  ```chart
  # Annual return (%)
  Momentum: 22.7%
  Baseline: 17.1%
  ```
  ````

- A ` ```diff ` block colors its added and removed lines and counts them.
- A checklist (`- [x]` / `- [ ]`) shows how many are done.

## How an item closes

- **Seen**: you pressed Seen on a For you or Done item.
- **Done**: you pressed Done on a Needs you item without answering it.
- **Answered**: you answered it from the queue.
- **Addressed**: the session took it out as addressed (`restore` puts it
  back).
- **Skip** on the dashboard (state `done`) closes every open item.

## Answering

Every Needs you and For you item has an answer box of its own; a Done item
has none. You read and answer here, and a For you item often draws a reply.

Viktor, 2026-12-09: "also the for you should support typing into an input
field there jus tand input fiedlr subsiting the one in the terminal so that
temrinal messages cna still coe... btw all input fields should support images
pasting as wlell tehre".

The box grows with what you write;
Enter sends, Shift+Enter starts a new line. The answer reaches the session as
a message from you naming the item: `Re "<line>": <answer>`.

- Once you focus an answer box, a terminal finishing startup leaves focus and
  subsequent typing in that box.
- **Sending never waits on the terminal.** An answer is taken at once,
  whatever the session is doing and whatever is in its terminal input box. It
  reaches the agent the way [`aoe send`](send-queue.md) does: through the
  session's channel when it has one, typed at once when the terminal input is
  empty, and otherwise held in the session's send queue until that input is
  empty. Your terminal draft is never touched. Answers arrive in the order you
  sent them. Two cards keep separate answers even when the text matches.
  While any are held, the queue says so at its top: `N message(s)
  wait until the terminal input is empty`. After two minutes without finding
  the prompt it says `Terminal input not found for 2 minutes` instead.
- **A Codex session takes the answer as one delivery.** An answer to a
  Codex session goes into its native input with a delivery ID fixed by the
  item, so sending the same item's answer again, after a failure or a lost
  reply, delivers it once. A delivery failure or missing confirmation appears under
  the box, without a traceback; the item stays open and the draft
  stays in the box.
- **Pictures.** An image pasted into the box, or several, uploads at once
  and shows inside the box above the text as a small thumbnail, with a
  spinner until it is uploaded and an x that takes it out. Send adds each
  uploaded image's path after the text, so the agent reads it as an image;
  an image alone is an answer. An image that cannot be uploaded shows its
  thumbnail marked failed and is not sent. Images are uploaded the way a
  terminal paste is ([terminal.md](web/terminal.md)), into the session's
  `.aoe-pasted-images/`.
- **A draft is never lost.** What you type is saved with its item on every
  keystroke, in the browser, and is there again after you switch session or
  tab, close the panel, or reload the page. It is removed when the answer is
  sent or you close the item yourself.
- **A draft outlives its item.** When an item leaves the queue while its box
  holds a draft, the item stays, marked **No longer open**, with your draft in
  its box. Nothing is sent for you: Send delivers it as the answer to that
  item, Discard removes it.

## Writing without a card

For you has one box at its bottom, on desktop and phone, where you write
anything, also when no card is open.

- **Who it writes to.** The session that is open, on desktop and phone. With no
  session open it writes to the Assistant. The grey text in the box names it
  (`Write to Block 2`); there is nothing to pick. An answer on a card still
  goes to that card's session. The phone opens For you on the Assistant.
- **It never sends by itself.** Enter makes a new line on a touch screen and
  sends on desktop, as in Chat. The draft survives a reload. There is
  one draft: open another session while you write and the words stay, and go to
  the session named in the box when you send. The box takes pictures as an
  answer box does, and an added picture stays with the words. Its file lies in
  the folder of the session it was added in, so a sandboxed session may not be
  able to read a picture added before you switched to it.
- **The phone's top row** shows the open session's name while For you is open.
  Tap it to pick another session, the Assistant first. Cards read at 16 pixels
  there, and leave out the session's name, which stands above them.
- **On the phone** the box is one row until you touch it or it holds a draft.
  It gives way while you write in a card's own box, so one box shows at a time.
- **How it arrives.** Like an answer: at once, never touching a terminal draft.
  It carries a number from the session's own series, `For you #387: <text>`.
- **Its state** shows in the sent marker, described below. aoe keeps
  it, so desktop and phone show the same:
  - **Sent**: aoe has it and the session has not taken it yet.
  - **Delivered**: it was handed to the session. This does not mean read.
  - **Answered**: a card answers it; **Open** goes to that card.
  - **Not sent**: it did not go out. This row alone stays above the box by itself,
    with your words; **Try again** sends them.
  - **Waiting**: it is on this device and goes out by itself once there is a
    connection ([Without a connection](web/dashboard.md#without-a-connection)).
  - **Not confirmed**: the server has it and cannot tell whether the session got
    it. It is never sent again by itself.
- **The answer is a card.** The session answers with
  `aoe session for-you add 5 --state info "<line>" --re 387 [--body-file <md>]`.
  The card shows your message on top and closes like any other card.
- **One answer card per message.** A second `--re 387` updates that card while
  it is open. It is an info card when nothing
  is needed from you.
- aoe never writes an answer card itself. A message no session answered stays
  Delivered.

## The sent marker

One small marker at the top right of For you stands for everything you sent
from it, answers to cards and messages from the box alike. No list of sent
messages takes room above the box.

- It shows how many are still on their way. With none on its way it is a quiet
  check mark. It turns to a warning when one is Not confirmed.
- It is there only while there is something to show.
- A click opens the details below it: state, your words, the card or message
  number and the time, newest first. A second click, Escape or a click elsewhere closes them.
- An answer to a card uses the same words as a message: Sent, Delivered, Not
  confirmed. Delivered is its last state, since no card is tied to an answer.
- What arrived leaves the details after a day. **x** takes a row out earlier.
- In This session it covers the session whose cards show and the one the box
  writes to.

## Where it shows

The Global lane is hidden (Viktor, 18 Dec 2026: "for now let's hide global"):
the lanes are This session and Agents. Setting `aoe.forYouGlobal` to `1` in the
browser's local storage brings it back with the rules below.

On desktop and phone, This session opens first and shows the selected
session's cards. While Global is shown, it opens first only while no session is selected. Both lane buttons show their open
counts. Switching sessions keeps the lane. Each lane remembers its scroll
position. Global is one list without group headings. Each card shows as a two-line
row: its kind's color, score, session, number, line, a mark when it has a
document, and age. One card is open at a time, the first when the queue
opens; clicking a row opens it in place, and answering or closing the open
card opens the one after it. **All open** opens every card and is remembered
in this browser. A card that holds a draft shows it on its row. This session
shows every card open. Each card links to its
source session and shows the stable item number, numeric priority and time. A compact meter accompanies the score where it fits.
An adjustment icon identifies a changed Global score. Switching lanes keeps
the same reply, pasted images, delivery error and interactive document.
Only successful actions remove an open card from both counts. Global only
shows saved drafts belonging to sessions in the current profile.

- **Desktop**: **For you** starts first in the shared right dock. Its tab shows the open count. Closing or moving it is remembered.
- **Phone**: **For you** in the bottom bar shows the count and opens the queue full screen. The Chat header leaves this action to the workspace.
- **Session list**: a row whose session has open items shows their number.
- **This session order**: Needs you items first, then For you and Done items, each group
  under its heading with its count; within each, highest score first, then
  newest. An item shows its numeric score, how long ago it
  came, its line and its body. A long For you or Done body folds with **Show
  all**; a Needs you body always shows whole. A Needs you item has the answer
  box and Done; a For you item has the answer box and Seen; a Done item has
  Seen. They are hidden in read-only
  mode.

A third lane, **Agents**, shows what sessions tell each other: see
[session-for-agent.md](session-for-agent.md#where-it-shows).

The [Inbox](session-inbox.md) keeps its own rules.

## API

- `GET /api/for-you` returns the open `items` in Global order with the same
  fields as the local read plus `session_id`, `session_title` and effective
  `global_score`. All actions use the owner's existing routes.

- `GET /api/sessions` carries `for_you` on each session: its number of open
  items.
- `GET /api/sessions/{id}/for-you`: `{"items": [{"posted_at", "n", "state",
  "score", "line", "options", "body"}]}`, the open items in order; `body` is
  `null` until the turn's reply is found.
- An attached item includes `html_revision`. `GET /api/sessions/{id}/for-you/html/{revision}`
  returns the current attachment as plain text, or 404 if unavailable.
- `POST /api/sessions/{id}/for-you/answer` with `{"posted_at", "message", "id"}`:
  delivers the message as above and closes that item as answered if it is
  still open. A repeated `id` is never delivered again and returns
  `{"repeated": true}`. With an `id`, a card that is no longer open returns 409
  `card_closed` and nothing is delivered. A success returns `sent`, `queued`, `stage` and, for queued
  Codex replies, the message digest. Empty messages return 400.
  Form replies include `html_revision`. The server checks the original owner,
  open card and revision before delivery and rejects a stale or concurrent
  form submission. An uncertain delivery is never retried automatically.
- `GET /api/sessions/{id}/for-you/receipt/{posted_at}/{digest}` checks a
  reply that was queued. For Codex it compares the original delivery ID and content
  with the journal and native queue or history, and returns queued, received or unknown.
  For any other agent the digest is not used: it returns queued while the send queue holds the
  reply, then sent.
- `POST /api/sessions/{id}/for-you/message` with `{"id", "message"}`:
  delivers what you wrote without a card, as an answer is delivered, and
  returns its number and stage. A repeated `id` is never delivered again. With
  `"terminal": true` it is a line written in Terminal: it arrives as written,
  without a number, and is not listed in `messages`. A
  refused message is not kept and returns the error.
- `GET /api/for-you` also returns `messages`: those of the last day that no
  closed card answers, each with `id`, `session_id`, `n`, `text`, `sent_at`,
  `stage` (`queued`, `sent`, `received` or `unknown`) and `answered`, the
  posting time of its open answer card. A card that answers one carries
  `re: {n, text}`.
- `POST /api/sessions/{id}/for-you/close` with `{"posted_at", "how": "seen" |
  "done" | "answered"}`: closes that item; `400` for anything else, `404` for
  an unknown item.

Both POST routes are refused in read-only mode.
