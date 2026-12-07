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
  time. It still replaces older items, as below.
- **Line**: the call's text, the item's heading.
- **Options**: the call's `--option` choices, if any; tapping one answers
  with it.
- **Body**: the reply that ends the same turn, whole, as the session wrote it
  in its conversation, so the item carries everything you need without the
  terminal. It is taken from the session's transcript: the agent's text written
  after the call and before the next prompt. Until the turn ends the item shows
  its line alone. A session whose transcript aoe cannot read shows the line
  alone.
- The same state and line called again while that item is still open adds
  nothing.

Items are kept in `<app_dir>/for-you/<session id>.json`, the newest 50 per
session.

## When an item leaves the queue

- **Done**: you pressed Done on it.
- **Answered**: you answered it from the queue. The answer goes to the session
  as a message from you, like the dashboard's other message boxes.
- **Replaced**: the session ended a later turn with a state, with or without
  a line. Each such call is the session's whole current message to you, so
  it closes the session's older open **For you** and **Done** items. A
  `done` call, or an `answer` call with a line (a new question), also closes
  its older open **Needs you** items; otherwise they stay, since a question
  stays asked until answered or asked anew. So once a session's news is out of date, its next
  turn takes it out: the session carries over what is still useful into the
  new line and reply, and drops the rest with `info` scored 0 or `done`. An
  answer you typed in the terminal is covered the same way: the session's
  next item says what is still open. Skip on the dashboard (state `done`)
  closes every open item.

## Where it shows

- **Desktop**: the **For you** tab, first in the right dock, beside the terminal. It
  is added once to every layout, opened and selected; closing it is
  remembered, and the activity bar reopens it. The tab's title carries the
  number of open items.
- **Phone**: a **For you N** button beside Read and Terminal at the top of
  every terminal session opens its queue full screen in one tap; Read and
  Terminal return.
- **Session list**: a row whose session has open items shows their number as
  a badge, on the desktop and the phone.
- **Order**: Needs you items first, highest score first, then For you and Done
  items, newest first. Each item shows its kind, its line, the time, and its
  body. A Needs you item has a box to answer; every item has Done. Both are
  hidden in read-only mode.

The queue belongs to the session. The [Inbox](session-inbox.md) is the list
across sessions and keeps its own rules; nothing here is sent to any central
inbox.

## API

- `GET /api/sessions` carries `for_you` on each session: its number of open
  items.
- `GET /api/sessions/{id}/for-you`: `{"items": [{"posted_at", "state",
  "score", "line", "options", "body"}]}`, the open items in the order above; `body` is
  `null` until the turn's reply is found.
- `POST /api/sessions/{id}/for-you/close` with `{"posted_at", "how": "done" |
  "answered"}`: closes that item; `400` for anything else, `404` for an
  unknown item, refused in read-only mode.
