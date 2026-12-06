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

`GET /api/activity/replay?day=YYYY-MM-DD&tz=<IANA zone>` replays one local day
from this log, `sends.log` and the agents' own transcripts. It returns:

- `sessions`: each session seen that day, its `title` and `task` as last
  recorded before the day's end.
- `events`, oldest first, each with `at` (ms since the epoch) and `session`:
  - `open`: a browser showed the session, active, touched in the last two
    minutes.
  - `sent`: a message he typed into the session, in full: a user message of
    its transcript that no `aoe send` line matches by sha256 of its text.
  - `from`: a message another session sent with `aoe send`, its sender in
    `from`.
  - `reply`: the agent's text, its first 600 characters.
  Harness lines (reminders, notifications, command echoes) are not messages;
  a message wrapped in `<pasted_content>` is its content.
- `touched`: spans of his own time in a session. A `view` row that is active,
  names a session and has `idle_s` of at most 120 counts the time to the same
  browser's next row, at most 120 seconds. Two browsers at once count once.
- `front`: spans of the session in front: the one he last had open or typed in,
  until he opens or types in another, and at most 30 minutes after his last
  `open` or `sent` there.
- `totals`: touched seconds per session, most first. This is the one measure
  of his time in a session; task cards and the task tree read it, not a count
  of their own.
- `unknown`: spans without an `alive` line, where nothing is known.
- `first`: the first day the log holds.

A view that is not active (focus lost to another window) ends nothing: it is
neither `open` nor away. A session's transcripts are found by every
`conversation` the log recorded for it.

The Timeline panel's second section, **Replay**, draws it: a strip of the day
colored by the session in front (full color where touched, faint where only in
front, with a tick for each message he sent), a playhead to drag or play at
1 minute, 10 minutes or 1 hour a second, the session in front with its task,
and the events of the 15 minutes before the playhead and 5 after: **You**
shows his opens and messages, **Everything** adds replies and messages between
sessions. Clicking an event opens its session. Under it, touched time per
session for the day. The day starts as today, and arrows move between days.
