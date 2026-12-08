# Activity log

The daemon records how the dashboard is used, so a day can be replayed minute by
minute: which session was in front, and what every other session was doing.

`activity-log.jsonl` in the app dir (mode 0600, append only) holds one JSON object
per line, each with `ts` (UTC) and `kind`:

- `view`: one browser's state. `client` is a short one-way id of the browser,
  `session` the open session's id or null, `active` whether the dashboard is
  visible and focused, `idle_s` the seconds since the last key, pointer, touch or
  scroll there. Written when the session, focus or touched state (input within
  the last minute) changes, and at least once a minute while the browser reports.
- `session`: a session's `id`, `title`, `status`, `tool`, `project`, `parent`,
  `conversation` (the agent's own id), `created` and `task` (its own number or null,
  rules 1 and 2 of [session tasks](session-tasks.md)), written when the daemon
  starts and whenever one of them changes. `removed` is true when it was archived,
  trashed or deleted.
- `alive`: the daemon is running, once a minute and at start (`start` true).

A minute with no `alive` line is unknown, not idle. A `view` older than two
minutes says nothing about the present. Changes shorter than the ten-second
sampling of sessions can be missed. No message text, keystroke or path below the
project is recorded. Nothing is sent anywhere by aoe; the file has no endpoint.

Viewing in the TUI or directly in tmux is not seen. A line that does not parse
(two writers interleaved) is skipped.

## Replay

`GET /api/activity/replay?from=<ms>&to=<ms>` replays one local day (the
caller's midnight to the next, at most 25 hours) from this log, `sends.log` and the agents' own transcripts. It returns:

- `sessions`: each session seen that day, its `title` and `task` as last
  recorded before the day's end.
- `events`, oldest first, each with `at` (ms since the epoch) and `session`:
  - `open`: a browser showed the session, active, touched in the last two
    minutes.
  - `sent`: a message he typed into the session, in full: a user message of
    its transcript that no `aoe send` line matches by sha256 of its text.
  - `from`: a message `aoe send` delivered, its sending session in `from`
    (null when sent from outside a session).
  - `reply`: the agent's text, its first 600 characters.
  Harness lines (reminders, notifications, command echoes) are not messages;
  a message wrapped in `<pasted_content>` is its content.
- `touched`: spans of his own time in a session. A `view` row that is active,
  names a session and has `idle_s` of at most 120 counts the time to the same
  browser's next row, at most 120 seconds. Two browsers at once count once.
- `front`: spans of the session in front: the one he last had open or typed in,
  until he opens or types in another, and at most 30 minutes after his last
  `open` or `sent` there.
- `totals`: touched seconds per session (`seconds`, with its `task`), most
  first. A session's clock time is its time in `front`. This is the one measure
  of his time in a session; task cards and the task tree read it, not a count
  of their own.
- `unknown`: spans without an `alive` line, where nothing is known.
- `first`: when the log's first line was written.

With `&totals=1` only this log is read, for a cheap count: the answer holds
`from`, `touched`, `front` (from `open` alone) and `totals`, nothing else.

A transcript is read from its end back to the day's start, never whole, and
only once: the daemon keeps each transcript's messages of the last eight days
with the byte offset read so far, so a later call reads only what was appended.
Only lines that can hold a message are parsed (a tool result never is). A
transcript's location is looked up once per conversation, and a live session's
own config root (when its conversation is not in the default store) at most
every ten minutes. The replay is built
on its own thread at the lowest scheduling priority, one build at a time, never
on the request pool; the daemon warms the cache for the last 26 hours at start
and once a minute after, so opening today's replay reads almost nothing.

A call waits at most 1.5 seconds. When the build takes longer (the cache is
still cold after a start) or another build is running, the answer is `202` with
`{"warming": true}` and the build goes on in the background; the panel shows
Loading and asks again every two seconds. A finished build of the same span is
kept for a minute, so the next ask gets it at once.

A view that is not active (focus lost to another window) ends nothing: it is
neither `open` nor away. A session's transcripts are found by every
`conversation` the log recorded for it.

The Timeline panel's **Replay** view (its top switches between Tasks and
Replay) draws it, read only while that view is shown:

- A strip of the day: a block per session, solid for his own time (`touched`),
  faint for its time in front (clock time), empty where nothing is known. Ticks
  above mark each message he sent; marks below count replies per ten minutes.
  The playhead shows its time; dragging the strip moves it.
- Own and clock time per session, or per task (sessions grouped by their task):
  the four largest, the rest behind "N more", the day's totals above. Picking
  a row dims every other session in the strip and the log.
- The minute log: one section per stretch with a session in front, its header
  the start time, the session (its title opens it) and his own time there, and
  gaps named `unknown` or `no input`. In it: his messages in full, the
  session's replies and the messages it sent or received in two lines (a tap
  shows all), and a line counting what happened in other sessions meanwhile,
  which opens them.
- Play steps through the log; scrolling it moves the playhead.

The day starts as today, at its latest moment; the arrows move between days,
back to the first day the log holds.
