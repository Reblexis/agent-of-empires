# Task utility

The right dock's **Utility** tab shows the utility of the selected session's
task: its formula, and the owning agent's best estimate of it if work on the
task stops now and if the task is finished.

## The formula

A task's utility is the `utility` field the planner keeps on the task; aoe
only reads it and never writes it. It holds `terms`, a `divisor` and
`pricedBy` (the proposal that priced the task, or `null`). Each term names one
existing market: a metric on a workspace at one of that metric's own dates.

The tab writes the formula as the planner holds it:

    U = ( 90 × (1000 − Fears[2027-01-01])
        + 30 × Social influence[2027-03-01]
        + w × feedglade-3:Activated accounts, last 30 days[2027-01-01] ) / 800

A term is its weight times the metric at its date, or, for an inverse term,
its weight times 1000 minus the metric. The workspace prefix appears for a
market on telarchy.com (`feedglade-3:`, `telarchy:`); My Utility's terms, on the fleet instance, have
none. Each term carries its own date; there is no
shared date. A term without a weight shows `w`, and the totals are not computed
until every weight is set.

A task without a `utility` field shows that it has none. The selected
session's task follows [session tasks](session-tasks.md).

## The estimate

For every term the estimate holds two values: the market's value at the term's
date if work on the task stops now, and if the task is finished. The tab shows
each term's two values, the two totals (`Stop now`, `Finish`) and their
difference, when the estimate was made and by which session, and when the next
refresh is due.

An estimate belongs to the terms it was asked for. When the task's terms have
changed since, the tab shows the formula without values and the next refresh.

## Refresh

A refresh asks the task's main session (the oldest live session on the task
whose parent is not on the same task) for its best estimate. aoe sends that
session one message, through the same queue as `aoe send`, that lists the
terms in order and asks it to start from each market's price and from the
task's priced proposal when it has one, then to record its answer:

    aoe utility estimate <task> --stop <v1,v2,...> --finish <v1,v2,...>

The command records the values for the terms of the latest request, in their
order, with the time and the session it runs in. It refuses a task with no
request, a count of values that does not match the terms, and a value that is
not a finite number.

A refresh is asked:

- **on schedule**: 12 hours after the last estimate, or at once for a task
  with a `utility` field, a live main session and no estimate for its current
  terms. The daemon checks every 10 minutes.
- **by hand**: the tab's **Refresh** button asks at once. It is not shown in
  read-only mode, and a task without a live main session cannot be refreshed.

A request that has not been answered blocks the schedule for one hour, so a
busy session is not asked twice; the tab shows when it was asked. The next
refresh shown is 12 hours after the last estimate, or the time the waiting
request expires, or `now`.

## Storage and API

Requests and estimates are kept in `task-utility.json` in the app directory,
by task number; nothing is written to the planner or to the markets.

- `GET /api/task-utility/{task}`: `{utility, terms, estimate, asked, next_at,
  can_refresh}`, where `utility` is the planner's field or `null`,
  `estimate` is `{at, session, terms, stop, finish}` or `null`, and `asked` is
  `{at, session, terms}` or `null`. `terms` are the term keys
  (`workspace:metric[date]`).
- `POST /api/task-utility/{task}/refresh`: asks the main session now. `202`
  with `asked`; `404` when the planner has no utility for the task; `409` when
  the task has no live main session; refused in read-only mode.
