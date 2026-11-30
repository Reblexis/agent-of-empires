# Sessions, tasks and subsessions

The web dashboard lists sessions under the task they work on, and a session
started from another sits under it as its subsession. The task is the project:
the folder a session runs in does not decide where it is listed.

## A session's task

A session may carry one task, a positive whole number (the number of a task in
the user's planner), and need not carry any. A task may have no session, one,
or several.

A session's task is, in this order:

1. the number assigned to it;
2. otherwise the number its title starts with (`#1915 aoe shows which sessions
   need you` is on task 1915);
3. otherwise, for a subsession, its parent's task;
4. otherwise none.

```sh
aoe session task 1915                 # the session you are in
aoe session task 1915 --session <id or title>
aoe session task clear                # back to rules 2 to 4
```

In the dashboard, a row's menu has **Set task**. aoe never creates a task in
the planner: assigning only stores the number.

`GET /api/sessions` carries on each session `task` (rules 1 and 2, or `null`)
and `parent_session_id`; rule 3 is applied by the reader.
`PATCH /api/sessions/{id}/task` takes `{"task": <number or null>}`; `400` for
anything else, refused in read-only mode; `200` with the session.

## Subsessions

A subsession is a session with a parent session; one level only, so a
subsession has no subsessions. It is created with `aoe add --parent <id or
title>`, or from the dashboard: a row's menu has **New subsession**, which
starts a session with the same folder, agent and profile as the row's session
and that session as its parent, and opens it.

## The list by task

The sidebar's grouping axis **By task** is the default. Each task that has a
live session is a **card**, never a folder row:

- on top its number, one word on where it stands (`1 needs you`, `2 working`,
  `1 to read`, `1 unreported`, `done`: the most pressing of its sessions, by
  the [state colors](session-priority.md#the-session-state-and-its-color)),
  and its progress when the planner timeline knows one, otherwise how many
  sessions it has;
- under that the task's title in full, wrapped, when the planner timeline
  knows it;
- a bar of its progress when known;
- then its sessions, the most pressing first, each with its dot, priority and
  close icon. A session
  title wraps to two lines, and drops the task number it starts with, which the
  card already shows.

The card's left edge takes the color of its most pressing session. Pressing
the card's top hides or shows its sessions.

Sessions without a task sit in a **No task** card with a dashed outline, last.
Cards are ordered by their most pressing session: answer first, then yellow,
information, running and done; a higher priority first within one color.

Anything with children has the card look: a session with subsessions is a card
inside its task's card, the parent on top with the same one-word summary of
its subsessions, and the subsessions inside. Its toggle hides them; hidden,
the parent's dot is the most pressing of its own and theirs. A subsession whose
parent is not in the list (trashed, archived) is listed like a top session.

## A session shows its task

An open session's header shows its task, number and title, and nothing when it
has none.
