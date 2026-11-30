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

Viewing in the TUI or directly in tmux is not seen.
