# Session focus: in focus or hidden

Besides its status and its [priority](session-priority.md), every session has a
focus: **in focus** (the default) or **hidden**. A hidden session keeps running
exactly as it would in focus; only the session list leaves it out. It is for
work that is unfinished but not on now. Keeping the number of live sessions,
hidden ones included, low stays the goal: hiding is not closing.

## What hiding changes

- A hidden session is not drawn in the dashboard's sidebar, in Active view
  or All view, nor in the home screen's session list, and the attention
  badges and the next-ask shortcut skip it.
- Nothing else changes: its tmux session, agent and worker stay up; it keeps
  its status, priority, state, task, parent, pin and favorite; messages are
  delivered to it; a message, a new turn, a score or a state never unhides it.
  A hidden session that needs your answer stays hidden.
- Its subsessions that are not hidden themselves are listed as if their parent
  were not in the list.
- A task whose sessions are all hidden has no row in the list; its hidden
  sessions are in the Hidden section.

A session leaves the hidden state only when it is unhidden. Archiving or
trashing a hidden session keeps it hidden; restoring it brings it back hidden.

## The count

The top of the sidebar shows how many sessions are live and how many of them
are hidden: `64 active · 9 hidden`. Live means neither archived nor trashed;
hidden sessions count in both numbers. With none hidden it reads `64 active`.
The hidden part turns red while any hidden session needs your answer (its
dot would be red: state `answer`, or `Waiting`).

Pressing the hidden part shows or hides a **Hidden** section at the bottom of
the list, above "Snoozed & archived": every hidden live session, dimmed, the
highest priority first, each row drawn and opened like any other row and carrying
an **Unhide** icon. Opening it scrolls the list to it. The choice persists per
browser.

## Hiding and unhiding

A row's menu has **Hide**, or **Unhide** on a hidden row. Both are absent in
read-only mode.

```sh
aoe session hide <id or title>       # hide a session
aoe session unhide <id or title>     # bring it back into focus
aoe list --state live --json         # each row carries "hidden": true or false
```

Without an identifier both act on the session they run in
(`$AOE_INSTANCE_ID`). Hiding a hidden session or unhiding one in focus changes
nothing and succeeds.

Through the API: `PATCH /api/sessions/{id}/hidden` with
`{"hidden": true | false}`; `400` for anything else, refused in read-only mode;
`200` with the session. `GET /api/sessions` carries `hidden_at` (an RFC 3339
time) on a hidden session and omits it on one in focus.
