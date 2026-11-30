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
live session is a heading: the task's number and, when the planner timeline
knows it, its title. Sessions without a task sit under **No task**, last.

Headings are ordered by their most pressing session, by the
[state colors](session-priority.md#the-session-state-and-its-color): answer
first, then yellow, information, running and done; a higher priority first
within one color. A collapsed heading still shows its most pressing dot.

Under a heading, a subsession follows its parent, indented. A parent with
subsessions has a toggle that hides them; hidden, its dot is the most pressing
of its own and theirs. A subsession whose parent is not in the list (trashed,
archived) is listed like a top session.

## A session shows its task

An open session's header shows its task, number and title, and nothing when it
has none.
