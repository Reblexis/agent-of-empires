# For agent: each session's queue of what other sessions tell it

Every session has a second queue beside [For you](session-for-you.md): **For
agent**, the queue of what other sessions report to it or need from it. A
worker posts its result there, a controller its instruction. The session reads
its queue when its work can take input, and a cheap agent, the organizer,
keeps the queue in the order that fits what the session is doing.

A posted item never appears in the reader's conversation as a message. It
waits in the queue until the reader reads it.

## Posting

```sh
aoe session for-agent add <session id or title> <0-10> "<line>"
aoe session for-agent add <session> 6 --state answer "Pick the cache key: path or hash" --body-file why.md
```

- The sender is the session in `$AOE_INSTANCE_ID`; `--from <name>` names a
  sender that is no session.
- `--state answer` says the reader must answer or act; `info`, the default,
  says nothing is needed. The score follows the
  [priority scale](session-priority.md#where-the-number-comes-from), read as
  how soon the reader should look.
- The line stands alone. `--body <text>` or `--body-file <path>` (`-` for
  stdin) adds markdown detail.
- A line the same sender already has open in that queue adds nothing and the
  open item takes the new score, by the
  [same-line rule](session-for-you.md#what-the-session-runs) of For you.
- A session cannot post to itself.

## `aoe send` between sessions

With the switch on (it is off by default), [`aoe send`](send-queue.md) run
inside one session and aimed at another posts
into the reader's queue instead of its conversation, so a session is never
interrupted in the middle of its work by another session.

```sh
aoe send <session> "<message>"                       # a Report scored 5
aoe send <session> "<message>" --score 8 --state answer
aoe send <session> "<message>" --direct              # into the conversation, as before
```

- The item's line is the message's first sentence, at most 140 characters;
  a longer message is the item's body, whole.
- The score defaults to 5 and the state to `info`.
- `aoe send` prints `Queued #<n> for '<title>': it reads its For agent queue
  when its work can take input`.
- A stopped reader gets the message directly, which starts it, as before.
- A message from outside any session (your own input, the dashboard, a script
  without `$AOE_INSTANCE_ID`) is delivered directly, as before. So is one sent
  with `--direct`, and every message while the switch is off:

```toml
[session]
for_agent_send = true
```

## Reading

```sh
aoe session for-agent                 # this session's open items, in order
aoe session for-agent show 4          # item #4 whole, with its body
aoe session for-agent done 4 7        # handled: out of the queue
aoe session for-agent reply 4 "Hash. Paths collide across worktrees."
aoe session for-agent restore 4       # back in the queue, as it was
```

- A session reads its queue when its work can take input: before it starts a
  step, at a milestone, before a handoff and before it ends its turn. Nothing
  reaches it in the middle of a step.
- The turn-ending [priority call](session-priority.md) prints the session's
  open For agent items after its For you items, so every turn end is a read.
- Items print in order, each as `#n [Ask|Report <score>] <sender>: <line>
  (<time>)`, new ones marked `new`. An `answer` item is an **Ask**, an `info`
  item a **Report**. An item is new until the session
  lists its queue.
- `done` takes items out as handled, all or none. `reply` posts the text into
  the sender's queue as an `info` item scored like the original, headed
  `Re "<line>":`, and takes the item out as answered. A reply to a sender that
  is no session is refused.
- `restore` reopens an item taken out by `done` or by the organizer.
- Numbers are per queue, start at 1 and never change. The newest 50 items per
  queue are kept in `<app_dir>/for-agent/<session id>.json`.
- The commands default to the session in `$AOE_INSTANCE_ID`; `--session <id
  or title>` names another.

## Waking the reader

- A reader that is not running a turn when an item arrives gets one line
  through [`aoe send`](send-queue.md): `For agent: <N> new item(s), top:
  <sender>: <line>. Read: aoe session for-agent`.
- A reader that is running gets nothing. If it ends its turn with new items
  still unread, it gets that line then.
- One wake line covers every item new since the reader last read its queue;
  no second one goes out until the reader has used the queue in any way:
  listing it, `show`, `done`, `reply` or `restore`. After `show`, items it has
  not listed still count as new, so the next arrival wakes it again.
- A wake line that could not be delivered (the reader sleeps, or its agent
  takes no input) counts as not sent: the next arrival tries again.
- An item scored 9 or 10 sends the wake line at once, whatever the reader is
  doing.
- A reader that is stopped, archived or trashed is never woken, and a wake
  line never restarts a dead pane; the items wait.

## The organizer

The organizer is a small model run that re-scores a queue's open items for
what its reader is doing now.

- It runs when an item is added to a queue that then holds two or more open
  items, and when the reader lists such a queue after starting a new turn
  since the last run. A run starts 20 seconds after its trigger, so a burst of
  items is one run, and a queue has at most one run every 2 minutes.
- It reads the reader's title, its
  [task](session-tasks.md), the latest part of its conversation, and each open
  item's number, sender, kind, sender's score, line and age.
- It gives each item a rank from 0 to 10 with a reason of at most 12 words.
  The queue orders by rank where one is set, otherwise by the sender's score.
  The sender's score is kept and shown beside the rank.
- It may fold an item that a later item from the same sender makes obsolete
  (an earlier progress report, a question since withdrawn). A folded item
  leaves the queue, names the item that replaced it, and can be restored.
- It never edits a line or body, never answers, never posts and never touches
  a For you item.
- Order: Asks first, then Reports; within each, highest rank or
  score first, then newest.
- A failed or invalid run changes nothing; the queue keeps its previous order.

```toml
[session]
for_agent_organizer = true
for_agent_organizer_command = "claude -p --model claude-haiku-5-5 --strict-mcp-config"
```

The command receives the prompt on stdin and prints JSON, and runs outside
any session. `for_agent_organizer = false` leaves every queue in sender-score
order.

## Where it shows

The For you tab has a third lane, **Agents**, after Global and This session.
It shows the queues of the selected session and of its agents, nothing else
(Viktor, 18 Dec 2026: the agents tab "should show only for you for the current
tab"). A session's agents are the sessions whose parent it is
(`parent_session_id`) and the sessions it has sent a For agent item to, open or
handled: a worker spawned for an independent task has no parent, and its
owner's brief is the only link aoe keeps. With no session selected the lane
shows every queue. Its button shows the count of open items in the queues it
shows.

- The lane lists each queue that has open items under its reader's title,
  linked to that session. The selected session's queue comes first, then
  queues by their top item.
- A card shows the sender, linked to its session, the kind (Ask or Report), the rank with the
  sender's score when they differ, the organizer's reason, the time, the line
  and the body. New items carry a `new` mark.
- A queue's heading says when the organizer last ran.
- Under a queue's open items, **Handled** folds the items that left the queue
  in the last 24 hours, newest first: how each left (done, answered, folded
  into #n), its sender, line and time. A queue with only handled items still
  shows.
- The lane is read-only: cards have no answer box and no buttons. Agent items
  never count in Global, This session or the session list.

## API

- `GET /api/for-agent`: `{"queues": [{"session_id", "session_title",
  "organized_at", "items": [{"n", "posted_at", "from_id", "from_title",
  "state", "score", "rank", "reason", "line", "body", "new"}], "handled": [{"n", "posted_at", "from_id",
  "from_title", "state", "line", "how", "closed_at", "into"}]}]}`: the open
  items of the current profile in the order above, and per queue the items
  that left it in the last 24 hours.
