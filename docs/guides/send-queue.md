# Send never touches your draft

`aoe send` to a Claude Code terminal session types the message into the agent's
input box only while that box is empty. Text you have typed there and not sent
is never merged with a message, never submitted by one, and never cleared.

- **Box empty:** the message is typed and submitted at once, as before. When the
  agent is busy, Claude Code queues it behind the running turn.
- **Your draft is in the box:** the message waits in the session's send queue,
  `<app_dir>/send-queue/<session id>/`, one file per message, and `aoe send`
  prints `Queued message for '<title>' until its input is empty`. You keep
  typing. A deliverer (`aoe __deliver-queued <session id>`, started by
  `aoe send`, one per session) checks the box every second and types the oldest
  waiting message once the box has been empty for 3 seconds, so a message lands
  after you submit or clear your draft, never in the middle of it. It exits when
  the queue is empty or the session's pane is gone; the next `aoe send` to that
  session starts it again.
- **Seeing it:** while messages wait, the dashboard shows `N message(s) waiting
  for your input to be empty` above the session's terminal, on the desktop and
  the phone. A delivered message appears in the conversation as a prompt, as any
  sent message does, and is recorded in the [send log](send-log.md) when it is
  typed.

The box counts as empty when the line after Claude Code's `❯` prompt, and every
line below it inside the box, holds nothing but Claude's dimmed placeholder
(`Try "..."`). When the box cannot be found in the pane (a dialog or menu is
open), the message waits too.

Agents other than Claude Code keep their own delivery: native Codex sessions use
the [native queue](codex-automated-delivery.md), structured-view sessions the
daemon's prompt endpoint, and other terminal agents are typed into at once.
The dashboard's own message boxes (Read view, Inbox replies) send what you wrote
yourself and are not queued.
