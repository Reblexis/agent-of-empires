# Agent input

The dashboard's **Input** tab shows, for the selected session, everything that
was said to its agent, oldest first: what a person typed, what other sessions
sent with `aoe send`, hook output, system reminders and other harness text. It
reads the agent's own transcript, so it shows exactly the text the agent
received, not what AoE meant to send.

Viktor, 2026-12-15: "id like to see whawt is beinig said to agent in some tab
.. just for iteration sake".

## Sources

Every input carries one source:

| Source | What it is |
|--------|------------|
| `person` | A prompt typed into the agent, at once or queued while it was busy. |
| `send` | A prompt `aoe send` delivered. It names the sending session, or none when the send ran outside a session. |
| `hook` | Hook output the agent received. |
| `reminder` | A system reminder the harness added: instructions files, date, environment, tool and skill listings, nudges. It names its kind. |
| `notification` | A background task's notification. |
| `scheduled` | A scheduled or loop wake-up prompt. |
| `harness` | Other text the harness gave the agent as the user: a skill body, a compaction summary, image notes, Codex developer and environment messages. |

A prompt is `send` when its text, as written, trimmed, or trimmed with one
trailing newline, has a SHA-256 in the [send log](send-log.md) for this session;
otherwise it is `person`. Tool results are the agent's own work and are not
inputs. Sub-agent (sidechain) traffic is not shown.

For Claude, an attachment counts as said to the agent only when the transcript
records the text it rendered for the agent; its text is that rendered text. For
Codex, user and developer messages are inputs.

## Reading

`GET /api/sessions/{id}/input?count=N&after=REV` returns the last `N` inputs
(default 200, at most 2000), oldest first, with `more` when earlier ones exist
and a `revision` of the transcript. Each input has its transcript byte offset,
time, source, label and full text. Passing the last `revision` as `after` waits
up to five seconds for the transcript to change and answers `unchanged` if it
did not, so an open tab follows new inputs live. A session with no readable
transcript (not Claude or Codex, sandboxed, or not started) answers
`available: false`.

## The tab

The tab follows the selected session, oldest first under a header per day, and
appends new inputs while open. At the bottom it follows them; scrolled up, it
stays put and a **new** pill counts them. **Messages** shows `person`, `send`
and `scheduled` inputs, **All** everything; the choice is kept per browser.
Messages show whole, folding past 480px. Every other input starts folded to one
line with its label, first line and size, and opens to its exact text. A `send`
names its sending session as a link to it. **Earlier** loads older inputs. On a
phone, Input is in the bottom bar.
