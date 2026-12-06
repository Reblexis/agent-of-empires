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
3. otherwise, for a subsession, the task of its nearest ancestor that has one;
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

A subsession is a session with a parent session, and it may have subsessions
of its own, to any depth. It is created with `aoe add --parent <id or title>`,
or from the dashboard: any row's menu has **New subsession**, which starts a
session with the same folder, agent and profile as the row's session and that
session as its parent, and opens it. A session never becomes a subsession of
itself or of one of its own descendants.

## The list by task

The sidebar's grouping axis **By task** is the default. Each task that has a
live session is a **card**, never a folder row, and the top of the card is a
session, not a holder: the task's **main session**, the one responsible for
it. Clicking the top opens that session, and its menu is a session's menu,
**New subsession** included. The main session is the task's oldest session
that has no parent on the same task; the task's other sessions are listed
under it like its subsessions.

The top of a card shows:

- the task's number, one word on where it stands (`1 needs you`, `2 working`,
  `1 to read`, `1 unreported`, `done`: the most pressing of its sessions, by
  the [state colors](session-priority.md#the-session-state-and-its-color)),
  and its progress when the planner timeline knows one, otherwise how many
  sessions it has;
- the task's title in full, wrapped, when the planner timeline knows it, and a
  bar of its progress when known;
- the main session's own line: its dot, priority and title.

Under it come the other sessions, the most pressing first, each with its dot,
priority and close icon. A session title wraps to two lines, and drops the
task number it starts with, which the card already shows. The card's left edge
takes the color of its most pressing session. The top's toggle hides or shows
what is under it.

Any session with subsessions is drawn the same way, as a card inside its
parent's card: itself on top, clickable like any session, its subsessions
inside, one step smaller per level, to any depth. Its toggle hides them;
hidden, its dot is the most pressing of its own and theirs. A subsession whose
parent is not in the list (trashed, archived) is listed like a top session.

Sessions without a task sit in a **No task** card with a dashed outline, last;
it has no main session. Cards are ordered by their most pressing session:
answer first, then yellow, information, running and done; a higher priority
first within one color.

## Tasks inside tasks

A task that is part of another, its `parent` in the planner, is a card inside
that task's card, after the parent's own sessions, one step smaller per level,
to any depth. The parent's card is shown even when it has no session of its
own; its top is then the task alone (number, standing, title, progress), and
clicking it hides or shows what is inside. A card's standing, its left edge
and its place in the list count the sessions of the tasks inside it too.

This holds whatever state the planner gives either task: a part that is done
still sits in its parent's card while it has a session, and a parent that is
done or changed is still drawn around its parts. A parent the planner does not
have at all is not drawn, and its parts are top cards. aoe only reads the
parent, from `parent` on each task of `GET /api/planner/timeline`, where
`linked` adds the tasks that are neither open nor missed but carried by a
listed session, and their parents, and the parts of every task it holds, in
any state and to any depth, among the planner's 500 newest tasks; it is set in
the planner:

```sh
tasks edit 2112 --parent 2053      # #2112 is part of #2053
tasks edit 2112 --parent ''        # on its own again
```

## The task tree

The sidebar's cards and the Timeline's task list draw one tree, built once from
the planner snapshot and the session list. aoe knows tasks only: a block of
the day is a task like any other, and every level of the tree is drawn alike.

- **Parts.** A task's parts are the tasks whose `parent` it is. A task whose
  parent the snapshot does not hold, or whose chain of parents is a circle, is
  a root.
- **Main session.** Clicking a task's name opens its main session, when it has
  one.
- **Percent.** A done task is 100. Otherwise the planner's `progress` when
  set; otherwise the mean of its parts' percents, a part with none counting 0;
  a task with neither has none.
- **Parts done.** The parts that are done, of its parts, counted one level
  down.
- **Working.** The Running sessions on the task and on the tasks inside it.
- **Here.** The task of the session open in this browser.
- **Own time.** The planner's `ownMinutes` once the evening log wrote it.
  Until then his touched time today, from the
  [activity replay](activity-log.md), in the task's sessions and in the tasks
  inside it.
- **Time in and time left.** For an open task with a timed window: time in
  runs from `startedAt`, else from the window's start, to now, once that has
  come; time left runs from now to the window's end. A part without a timed
  window of its own has neither; its parent's count.

## Only the task that is on now asks

A card is red only while its task is on. The planner's windows say which task
is on, by the Timeline's own reading of them:

- **on now**: a task whose timed window (a start or a due with a time of day)
  holds the current time, or a timed task started today and still open. Its
  card carries a `now` mark and an outline, and comes first in the list. The
  tasks it is part of and the tasks inside it are on with it.
- **coming up**: a timed window that starts later. The card says when
  (`at 15:30`, with the date when it is not today).
- **overdue**: the window has ended and the task is still open. The card says
  `overdue`.
- **later**: a task with a broader window or none, while another task is on
  now. While no task is on now, such a task is on. A task on now holds the
  others only when it has a session, on itself, on a task it is part of or on
  a task inside it: a meal or a workday without a session holds nothing.

In a card that is not on, a session that needs an answer waits: its dot and
number are dim, the card says `1 waits`, and it is ordered like information.
The state its agent set is unchanged, and it turns red when its task comes on.
A session at priority 9 or 10 is red whatever the time. Sessions without a
task, and sessions on a task the planner does not list as open or missed,
are never held.

The reader works this out from `startDate`, `dueDate` and `startedAt` of each
task of `GET /api/planner/timeline`, in the planner's zone.

## A session shows its task

An open session's header shows its task, number and title, and nothing when it
has none.
