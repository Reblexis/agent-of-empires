# Send never touches your draft

`aoe send` to a Claude Code terminal session never touches the agent's input
box while you have text there: your draft is never merged with a message, never
submitted by one, and never cleared, and Enter is never pressed for you.

Viktor, 2026-12-06: "it should just not past over what im typing and enter for
me but it should still be able ot communicate with it".

## Through the session's channel

A Claude session launched with aoe's channel gets every message at once,
whatever is in its input box: `aoe send` puts it in the session's send queue
and the channel hands it to the agent as a message from its sender, outside
the input box. An idle session starts a turn on it; a working session takes it
when its current turn ends. `aoe send` prints `Sent message to '<title>'
through its channel`.

The channel is `aoe __channel`, an MCP server Claude Code starts with the
session. It holds `<app_dir>/send-queue/<session id>/.channel.lock` while it
runs, which is how `aoe send` knows it is there, and delivers each queued
message as a `notifications/claude/channel` event carrying the text, with the
sending session's id as `sender`; the agent sees `<channel source="aoe"
sender="...">`. Each delivered message is recorded in the [send log](send-log.md).
Claude Code asks at every launch to confirm a development channel, and does
not start the channel until it is answered; for a session whose launch carries
the channel flag, aoe watches the pane for a minute after launch and confirms
that one warning with its default, "I am using this for local development".
The channel is enabled by Claude's launch arguments, set once in the config:

```toml
[session.agent_extra_args]
claude = "--mcp-config '{\"mcpServers\":{\"aoe\":{\"command\":\"aoe\",\"args\":[\"__channel\"]}}}' --dangerously-load-development-channels server:aoe"
```

An `aoe send` request is queued once. If the same text is waiting for the
same session, `aoe send` prints `Already waiting for
'<title>'`. A sender that repeats an unanswered request (a utility refresh asked
again every 30 minutes) leaves one copy, not one per ask.

## Without a channel

A session started before its channel existed keeps the earlier rule:

- **Box empty:** the message is typed and submitted at once, as before. When the
  agent is busy, Claude Code queues it behind the running turn.
- **Your draft is in the box:** the message waits in the session's send queue,
  `<app_dir>/send-queue/<session id>/`, one file per message, and `aoe send`
  prints `Queued message for '<title>' until its input is empty`. You keep
  typing. A deliverer (`aoe __deliver-queued <session id>`, started by
  `aoe send`, one per session) checks the box every second and types the next
  waiting message once the box has been empty for 3 seconds, so a message lands
  after you submit or clear your draft, never in the middle of it. It exits when
  the queue is empty, the session's pane is gone, or the session's channel has
  started (which then delivers what is left); the next `aoe send` to that
  session starts it again.
- **Seeing it:** while messages wait, the dashboard shows `N message(s) waiting
  for your input to be empty` above the session's terminal, on the desktop and
  the phone. A delivered message appears in the conversation as a prompt, as any
  sent message does, and is recorded in the [send log](send-log.md) when it is
  typed.

Waiting For you answers go first, oldest first within each group. Repeated
For agent wake notices share one waiting notification. Read the For agent
inbox for the current items. The inbox retains the individual notes.
The status footer and background shell count below the closing border
are outside the input box. A dim suggestion does not count as typed text.

After five minutes, the dashboard shows the pending count and how long
the oldest message has waited. Age alone does not establish a delivery
failure. Open Terminal lets you inspect the session. A missing input
warning remains visible. A timeout never forces Enter or sends another
copy. At ten minutes the next limit-guard scan alerts the Assistant,
even for a routine notification.

Claude may put the session name in the top border. It must start with
at least three `─` characters and end with `─`. The bottom rule stays
unlabelled. A dialog, a partial box or a draft never permits typing.

After two continuous minutes without finding the input box, the terminal
and For you say that AoE cannot find the terminal input. The deliverer
signals limit-guard with `.input-not-found` in the session queue directory.
It contains only the oldest waiting filename. It expires after 75 seconds
unless refreshed and is cleared when input returns or delivery stops.
This signal never authorizes typing.

The box counts as empty when the line after Claude Code's `❯` prompt, and every
line below it inside the box, holds nothing but Claude's dimmed placeholder
(`Try "..."`). When the box cannot be found in the pane (a dialog or menu is
open), the message waits too.

With `[session] for_agent_send = true` (off by default), a message one session
sends another is not delivered into the conversation at all: it becomes an item in the reader's
[For agent queue](session-for-agent.md#aoe-send-between-sessions), which the
reader reads when its work can take input. The rules on this page apply to
every other message and to `--direct`.

Agents other than Claude Code keep their own delivery: native Codex sessions use
the [native queue](codex-automated-delivery.md), structured-view sessions the
daemon's prompt endpoint, and other terminal agents are typed into at once.
The dashboard's own message boxes (Chat, Inbox replies) send what you wrote
yourself and are not queued. An answer from a session's
[For you queue](session-for-you.md#answering) is delivered by the rules above,
as a message from you. Each card keeps its own queued answer even if the
text matches another card or a waiting request. Only an identical answer
to the same card already in the queue is a repeat.
