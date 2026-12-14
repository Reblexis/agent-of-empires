# Task utility

The **Utility** section of **Task info** shows the utility of the selected session's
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
until every weight is set. Weights, the divisor and individual forecasts
retain their precision. Only totals and their difference round to two decimals.

A task without its own formula inherits the nearest ancestor’s formula. The source task is linked. Without either, the section shows that it has none. Estimates, manual and scheduled requests and progress belong to the viewed task. Gains are never combined. The selected
session's task follows [session tasks](session-tasks.md).

## The estimate

For every term the estimate holds two values: the market's value at the term's
date if work on the task stops now, and if the task is finished. The tab shows
each term's two values, the two totals (`Stop now`, `Finish`) and their
difference, when the estimate was made and by which session, and when the next
refresh is due.

An estimate belongs to the terms it was asked for. When the task's terms have
changed since, the tab shows the formula without values and the next refresh.

Each current forecast carries two independent notes. **Uncertainty** describes
what could change the estimate. **Shared effects** identifies work counted in
more than one task and the evidence for it. Each missing or blank note reads
`Unknown`, including on older forecasts. A new estimate replaces both notes.
A change to either note wakes a resting schedule.

Each total uses only the viewed task's individual term forecasts. A parent
forecasts the joint outcome directly, counting each effect once. Related
tasks can share a market without sharing an effect. Neither matching markets
nor the difference between parent and child gains establishes overlap.
Notes never adjust a total.

## Refresh

The owning session refreshes the estimate and the task's completion whenever
it thinks either has changed, without being asked. aoe also asks it on a
schedule, as a safety net.

A request goes to the task's main session (the oldest live session on the
task whose parent is not on the same task). aoe sends it one message, through
the same queue as `aoe send`, that lists the terms in order and asks it to
start from each market's price and from the task's priced proposal when it
has one, to set the task's completion on the planner, and to record its
estimate:

    aoe utility estimate <task> --stop <v1,v2,...> --finish <v1,v2,...>

Manual and scheduled requests use the same [Codex delivery](codex-automated-delivery.md)
rules. Until the request is saved, retries to the same session with the same
ordered message reuse its delivery ID. The next refresh after a saved request
gets a new ID even when the message is identical. A failed send leaves the
previous request and estimate intact.

The command records the values for the terms of the latest request, in their
order, with the time and the session it runs in, whether or not a request is
waiting. It refuses a task that was never asked, a count of values that does
not match the terms, and a value that is not a finite number.

Optional `--uncertainty <text>` and `--shared-effects <text>` describe the
forecast. The refresh request asks for these only where supported.

A refresh is asked:

- **on schedule**: 15 minutes after the last estimate, or at once for a task
  with no estimate for its current terms, while the task is active. A task is
  active while it is open and a live session on it, or on a task inside it,
  is running or waiting for an answer. The daemon checks every 5 minutes.
- **by hand**: the tab's **Refresh** button asks at once. It is not shown in
  read-only mode, and a task without a live main session cannot be refreshed.

The schedule rests after two scheduled refreshes in a row change nothing:
both answers repeat the previous estimate and the task's completion stayed
the same. It wakes when the session records a different estimate, the
completion changes, the terms change, or the Refresh button is used.

An unanswered request blocks the schedule for at least 30 minutes. While
a refresh for that task remains in a Claude terminal’s send queue, neither the
schedule nor the button adds another, even if the request wording changed.
The original request time and queued messages stay intact. A queued request
without a matching saved session and terms holds delivery for review.
Other agents retain their existing delivery paths.
The tab shows when the request was made. The next
refresh shown is 15 minutes after the last estimate, or the time the waiting
request expires, or `now`; none is shown while the task is not active or the
schedule rests.

## Storage and API

Requests, estimates, the completion last seen and the count of refreshes in a
row that changed nothing are kept in `task-utility.json` in the app directory,
by task number; aoe writes nothing to the planner or to the markets.

- `GET /api/task-utility/{task}`: `{utility, source, terms, estimate, asked, next_at,
  can_refresh}`, where `source` is the formula owner’s task number or null and `next_at` is `null` when no refresh is scheduled, `utility` is the planner's field or `null`,
  `estimate` is `{at, session, terms, stop, finish, uncertainty, shared_effects}` or `null`, and `asked` is
  `{at, session, terms, scheduled}` or `null`. Missing forecast notes are `null`. `terms` are the term keys
  (`workspace:metric[date]`).
- `POST /api/task-utility/{task}/refresh`: asks the main session now. `202`
  with `asked`; `404` when the planner has no utility for the task; `409` when
  the task has no live main session; `503` when a concurrent send or an
  unresolved queue prevents a safe refresh. Read-only mode refuses refreshes.
