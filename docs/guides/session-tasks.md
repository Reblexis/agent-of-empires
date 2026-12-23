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

## Recording progress

The responsible agent [writes a task log entry](web/dashboard.md#writing-task-notes) when progress changes, the task's description, intended tasks or window are edited, a report goes to its controller, a blocker appears or clears, the result is verified, or Viktor gives a verdict. Record the change and its reason on the work task, even if several sessions share it. Update the planner percentage separately. A plan change recorded in the planner (`tasks change`) shows in the log by itself; do not copy it into a note.

```sh
aoe session task-notes 12 --agent Codex --update "Draft ready for review" --why "Both layouts passed"
aoe session task-notes 12
```

Supply `--html-file notes.html` when the visible preview changes and `--details-file details.html` for optional background. Omit both for a log entry alone.

## Subsessions

A subsession is a session with a parent session, and it may have subsessions
of its own, to any depth. It is created with `aoe add --parent <id or title>`,
or from the dashboard: any row's menu has **New subsession**, which starts a
session with the same folder, agent and profile as the row's session, that
session as its parent and that session's task as its own, and opens it. A session never becomes a subsession of
itself or of one of its own descendants.

### Subsessions and subtasks correspond

A subsession works on its parent session's task or on a part of it, and the
session of a part works as a subsession of its parent task's main session:

- **A subsession is on its parent's task or a part of it.** Start a
  subsession only for work on the parent session's task or on one of its
  parts; work on any other task gets a session of its own, at the top.
- **A part's session is a subsession of its parent task's main session.** The
  session of a task that is part of another is started with the main session
  of that other task as its parent, or of the nearest task above it that has
  one.

Wherever sessions are drawn nested (the dashboard, the TUI and `aoe list`),
the parent a session is drawn under follows these two rules from the task
tree, whatever parent it was started with:

- a session whose own task (rules 1 and 2 above) is part of another task, at
  any depth, is drawn under the main session of the nearest such task that has
  one, and at the top when none has;
- a session whose own task is part of no other task is drawn at the top,
  with the web sidebar exception below;
- a session without a task of its own is drawn at the top: it is not a
  subsession, and should be given a task.

A session started with a parent on the same task as the parent is drawn under
its parent when it is not the task's main session. The parent it was started
with is still stored, and rule 3 still reads it.

## Session parents in By task

In the web **All** and **By task** view, a task without a known planner
parent follows its main session's direct parent when that parent is the
visible main session of a different numbered task. This also applies
after a block ends and when the timeline omits either task. The schedule,
role labels and mentions in descriptions do not establish ownership.

Keep a card at the top if its owner is hidden, unavailable or ambiguous,
or if nesting would form a cycle. Do not skip a hidden parent to reach a
grandparent. A hidden grandparent does not break the link to a visible
parent. A filtered child stays visible when its parent is filtered out.
Favorites without a task, including Daily goals, stay separate.

Move the existing card once. Keep the planner hierarchy first, including
when a known planner parent cannot be drawn. Collapse and the selected
path follow the displayed tree. Keep role labels, Timeline, planner
parents, task completion and session identities unchanged.

For a reused worker, confirm ownership before changing it. An authenticated
`PATCH /api/sessions/{id}/parent` with `{"parent":"<controller session id>"}`
associates the existing session in place. Read back both sessions and
their task numbers. Use `{"parent":null}` to clear the association.
Do not start a second worker or create a planner dependency for display.

## The list by task

The sidebar's grouping axis **By task** is the default. It draws the task tree:
each task that has a live session, or a part that has one, is a **task row**,
and the task's parts are task rows under it, joined by one-pixel rounded forks.
A fixed gutter aligns disclosure buttons and leaf dots. All titles wrap at
the same weight (500) and size, 13/18px on laptops and 14/20px on large
desktops and phones. The lines meet the actual centers after reflow.
The visible path to the open session follows the displayed tree in amber
(1.6px over a faint 5px stroke), ending at the last visible ancestor when
collapsed. Collapse leaves the session open. Clicking a
task's name opens its main session, the one responsible for it, and its menu
is that session's menu, **New subsession** included. The main session is the
task's oldest session that has no parent on the same task.
If that session is already listed at the top of the sidebar, the task name
still links to it without repeating the session row. A task with no visible
session of its own says **No visible session**. Its title is plain text
and never opens a child's session instead.

The active, explicitly assigned controller slot identifies its main session
as **Controller**, with a branching icon even when nested. A contained controller slot takes over for its duration. Ambiguous
slots have no controller label. The main session assigned to a worker task
says **Worker**, even with children. Other sessions without an assignment
have no role label. Neither nesting nor selection assigns roles. An amber fill and outline mark the open session.

A row shows its number, full wrapping title, progress ring and available
percent. Only a task marked done gets a check. An open task at 100% still
shows its ring and says Open. A green dot means running. A red mark means
an answer is needed. Only rows with subtask or extra session rows have a
disclosure arrow. A leaf keeps the same gutter with a dot instead of a control.
The task number opens and closes full criteria and notes independently of
the tree, including on leaves. The title still opens the main session.
On a child row the role, number and progress share a compact line.

A shared window has one clock and one elapsed bar with time left on the
task on now. A different child deadline remains visible on its row.

The task number reveals the standing, slot, own and clock time,
full criteria, window, main session and notes. Expanding the branch alone
leaves these details closed. Hovering over a task's name shows a card with its number,
title, ring and percent, done criteria in two lines, window, own and clock
time and main session, open or not (on the phone, only opened).

Under the facts come the task's other sessions, the most pressing first, each with
its dot, priority and close icon, then its parts. A session title wraps to two
lines and drops the task number it starts with. A session with subsessions
has them under it on the same rail, to any depth; its toggle hides them, and
hidden, its dot is the most pressing of its own and theirs. A subsession whose
parent is not in the list (trashed, archived, [hidden](session-focus.md)) is
listed like a top session.

Sessions without a task sit under a **No task** row, last; it has no main
session. Top rows are ordered by their most pressing session: answer first,
then yellow, information, running and done; a higher priority first within
one color. A row's standing and its place count the sessions of its parts too.

## Tasks inside tasks

A task that is part of another, its `parent` in the planner, is a task row
under that task, after the parent's own sessions. The parent's row is shown
even when it has no session of its own; clicking it then hides or shows what
is under it.

A part that is done still sits under its parent while it has a session. A
task that is done or missed is drawn only while a session shown in the list is
on it, [hidden](session-focus.md) sessions not counting: otherwise its parts
sit under its nearest drawn ancestor, or are top rows. A parent the planner
does not have at all is not drawn either, and its parts are top rows. aoe only reads the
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
the day is a task like any other, and every level follows the same task rules.

- **Parts.** A task's parts are the tasks whose `parent` it is. A task whose
  parent the snapshot does not hold, or whose chain of parents is a circle, is
  a root.
- **Main session.** Clicking a task's name opens its main session, when it has
  one.
- **Percent.** Every task has one. A done task is 100. Otherwise the
  planner's `progress` takes precedence. Without it, ordinary tasks use the
  mean of their parts' percentages or zero without parts. Blocks never use
  worker or subtask completion to infer progress. Their ring starts empty
  without a report. A title beginning with Block or a block work list in
  the [description](web/dashboard.md#task-info) identifies a block.
- **Parts done.** The parts that are done, of its parts, counted one level
  down.
- **Working.** The Running sessions on the task and on the tasks inside it.
- **Here.** The task of the session open in this browser.
- **Own time.** The planner's `ownMinutes` once the evening log wrote it.
  Until then his touched time today, from the
  [activity replay](activity-log.md), in the task's sessions and in the tasks
  inside it.
- **Type.** A controller task is one he works on himself, directly or in its
  parts, in a session he talks to; a worker task is worked on by sessions that
  report up, not by him. The planner's `type` says which. A task without one
  is a controller when it has a timed window of at most a day (a block, a
  slot), else a worker.
- **Orphan.** An open, unmarked or changed task the planner types `worker`
  with no session on it and no controller task above it whose window ends now
  or later: nobody works on it and no slot of his is coming for it.
- **Time in and time left.** For an open task with a timed window: time in
  runs from `startedAt`, else from the window's start, to now, once that has
  come; time left runs from now to the window's end. A part without a timed
  window of its own has neither; its parent's count.

## Only the task that is on now asks

A task row is red only while its task is on. The planner's windows say which task
is on, by the Timeline's own reading of them:

- **on now**: a task whose timed window (a start or a due with a time of day)
  holds the current time, or a timed task started today and still open. Its
  row carries a `now` mark and comes first in the list. The
  tasks it is part of and the tasks inside it are on with it.
- **coming up**: a timed window that starts later. The row says when
  (`at 15:30`, with the date when it is not today).
- **overdue**: the window has ended and the task is still open. The row says
  `overdue`.
- **later**: a task with a broader window or none, while another task is on
  now. While no task is on now, such a task is on. A task on now holds the
  others only when it has a session, on itself, on a task it is part of or on
  a task inside it: a meal or a workday without a session holds nothing.

In a row that is not on, a session that needs an answer waits: its dot and
number are dim, the row says `1 waits`, and it is ordered like information.
The state its agent set is unchanged, and it turns red when its task comes on.
A session at priority 9 or 10 is red whatever the time. Sessions without a
task, and sessions on a task the planner does not list as open or missed,
are never held.

The reader works this out from `startDate`, `dueDate` and `startedAt` of each
task of `GET /api/planner/timeline`, in the planner's zone.

## A session shows its task

An open session's header shows its task, number and title, and nothing when it
has none.
