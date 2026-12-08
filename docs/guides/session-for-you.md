# For you: each session's queue of what it tells you

Every session has two parts on the web dashboard: its **work**, the terminal,
which stays and behaves exactly as before, and **For you**, a queue of
everything the session wants to tell you: what it needs from you and what is
useful to know. You can still answer in the terminal; the queue is the place to
read and answer without it.

Viktor, 2026-12-06: "each session should be split into it's work.. so what its'
doing tand then what it wants to tell me/ have an answer from me on.. in thsi
queu style just like in vcihal.com/io". On the first design: "the work just keep
the temrinal still there just put on the righ tof it the column of teh queue.. if
i want to i can still answer in the terminal but the idea is i should use the
queu more nad more.. but the terminal should act jsut the same it should only on
top of what it already does also fillin the queue according to the ruels.."

## An item

A session adds an item each time it ends a turn with a state and a line,
the call its instructions already make
([session-priority.md](session-priority.md#the-session-state-and-its-color)):

```sh
aoe session priority 7 --state answer "Build, change or drop the Timeline redraw"
aoe session priority 3 --state info "Sidebar task tree built, deploys at 16:15"
aoe session priority 0 --state done "Block 1 finished; the session can be closed"
```

- **Kind**: `answer` shows as **Needs you**, `info` as **For you**, `done` as
  **Done**. An `info` call scored 0 adds nothing: 0 says nothing is worth your
  time.
- **Line**: the call's text, the item's heading.
- **Options**: the call's `--option` choices, if any; tapping one answers
  with it.
- **Body**: the reply that ends the same turn, whole, as the session wrote it
  in its conversation, so the item carries everything you need without the
  terminal. It is taken from the session's transcript: the agent's text written
  after the call and before the next prompt. Until the turn ends the item shows
  its line alone. A session whose transcript aoe cannot read shows the line
  alone.
- **Score**: the call's score; the session can change it later (below).
- The same state and line called again while that item is still open adds
  nothing; the open item takes the new score.

Items are kept in `<app_dir>/for-you/<session id>.json`, the newest 50 per
session.

## Pictures in an item

The body is markdown, and the queue draws what a session wants to show rather
than leaving it as text:

- A ` ```chart ` block becomes a bar chart: one `label: value` per line (`|`
  or `=` also separate them), the number first in the value and anything after
  it kept as its unit, and an optional `# title` line. Bars start from zero, so
  negative values extend left. A block with no number stays as code.

  ````md
  ```chart
  # Annual return (%)
  Momentum: 22.7%
  Baseline: 17.1%
  ```
  ````

- A ` ```diff ` block colors its added and removed lines and counts them.
- A checklist (`- [x]` / `- [ ]`) shows a progress bar with how many are done.
- Tables keep the conversation's table style; other fenced code is
  highlighted.

## When an item leaves the queue

An item stays until you have seen or answered it, or the session drops it:

- **Seen**: you pressed Seen on a For you or Done item.
- **Done**: you pressed Done on a Needs you item without answering it.
- **Answered**: you answered it from the queue. The answer goes to the session
  as a message from you that names the item it answers: `Re "<line>":
  <answer>` ([Answering](#answering)).
- **Dropped**: the session took it out (below).
- **Skip** on the dashboard (state `done`) closes every open item.

A later turn never closes an item by itself.

## Answering

A Needs you item has an answer box of its own. It grows with what you write;
Enter sends, Shift+Enter starts a new line.

- **Sending never waits on the terminal.** An answer is taken at once,
  whatever the session is doing and whatever is in its terminal input box, and
  the box is free for the next answer. It reaches the agent the way
  [`aoe send`](send-queue.md) does: through the session's channel when it has
  one, typed at once when the terminal input is empty, and otherwise held in
  the session's send queue until that input is empty. Your terminal draft is
  never touched. Answers arrive in the order you sent them; a working agent
  takes each when its turn ends.
- **A draft is never lost.** What you type is saved with its item on every
  keystroke, in the browser, and is there again after you switch session or
  tab, close the panel, or reload the page. It is removed when the answer is
  sent or you close the item yourself.
- **A draft outlives its item.** When an item leaves the queue while its box
  holds a draft (the session dropped it, or it was closed elsewhere), the item
  stays in the queue, marked **No longer open**, with your draft in its box.
  Nothing is sent for you: Send delivers it as the answer to that item, Discard
  removes it.

## The session keeps its queue current

Viktor, 2026-12-07: "it should be the session agent responsibility to update it
regularly based on what still is needed from me or to be told to me because i
haven't confirmed seeeing it.. and it should repriotize as well according to
improatntte".

Every `aoe session priority` call with a state prints the session's open items,
numbered in the order they show, so the session sees its queue at the end of
every turn:

```sh
aoe session for-you                 # the open items, numbered
aoe session for-you drop 2 3        # take items 2 and 3 out
aoe session for-you score 1 8       # item 1 now scores 8
```

At the end of each turn the session drops an item only when its content is
carried in a newer item, is outdated, is no longer useful, or no longer needs
you. Useful information you have not marked seen and a question you have not
answered stay until you press Seen or Done or answer. The session re-scores
what changed in importance.

Viktor, 2026-12-07: "it should rely on me pressing done when there is useful
infromation i could read or something that is needed which i havent responded
to yet.. it should press done for me only if the infromation is included in a
diffreetn card outdated or not useful anymore..", and "or im not needed
anymore ofcc". The commands default to the session
in `$AOE_INSTANCE_ID`; `--session <id or title>` names another.

## Where it shows

- **Desktop**: **For you** is a column of its own in the right dock, first,
  beside the terminal, with Timeline, Inbox and Context in a column next to it
  ([Dashboard](web/dashboard.md)). It is added once to every layout; closing
  it is remembered, and the activity bar reopens it. Its title carries the
  number of open items.
- **Phone**: a **For you N** button beside Read and Terminal at the top of
  every terminal session opens its queue full screen in one tap; Read and
  Terminal return.
- **Session list**: a row whose session has open items shows their number as
  a badge, on the desktop and the phone.
- **Order**: Needs you items first, then For you and Done items; within each,
  highest score first, then newest first. The queue groups them under a
  **Needs you**, **For you** and **Done** heading with its count, below a bar
  summing up how many of each are open. Each item shows its score as a
  ten-cell meter, how long ago it came, its line, and its body. A long For
  you or Done body folds with **Show all**; a Needs you body always shows
  whole. A Needs you item has its options as numbered choices, a box to
  answer and Done; a For you or Done item has Seen. They are hidden in
  read-only mode.

The queue belongs to the session. The [Inbox](session-inbox.md) is the list
across sessions and keeps its own rules; nothing here is sent to any central
inbox.

## API

- `GET /api/sessions` carries `for_you` on each session: its number of open
  items.
- `GET /api/sessions/{id}/for-you`: `{"items": [{"posted_at", "state",
  "score", "line", "options", "body"}]}`, the open items in the order above; `body` is
  `null` until the turn's reply is found.
- `POST /api/sessions/{id}/for-you/answer` with `{"posted_at", "message"}`:
  delivers the message to the session as above and closes that item as
  answered if it is still open; `{"sent": true, "queued": <held for an empty
  input>}`; `400` for an empty message, refused in read-only mode.
- `POST /api/sessions/{id}/for-you/close` with `{"posted_at", "how": "seen" |
  "done" | "answered"}`: closes that item; `400` for anything else, `404` for
  an unknown item, refused in read-only mode.
