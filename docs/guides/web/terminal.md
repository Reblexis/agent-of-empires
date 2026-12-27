# Terminal View

For tmux-backed sessions the dashboard renders the agent's pane as a live terminal, plus an optional paired shell. For ACP sessions, see the [structured view](../../structured-view.md).

![The agent terminal rendered in the browser](../../assets/web/terminal.png)

## Agent terminal

The server renders the pane and pushes its rows over a WebSocket; the dashboard draws them as real text, so scrolling, selection, and zoom are the browser's own. There is no xterm.js and no PTY attach.

Where it can, the server renders from the [VT live transport](../live-mode.md#the-vt-live-transport) and otherwise falls back to `capture-pane` snapshots on a 50 ms cadence with `tmux send-keys` for input. The fallback cannot withhold a half-drawn repaint. Add `?livedebug=1` to the URL to see which transport a session uses, plus frame rate and arrival-to-paint latency. When the view moves up by more than a row although you did not scroll up (no upward wheel, press, or touch on the terminal in the last half second), the dashboard logs a `live-terminal.jump` warning with the scroll geometry and follow state to the daemon's debug log, at most once per 10 seconds, so a reported jump can be traced.

Scrolling up into history surfaces a **Back to live** button; scrolling back to the bottom returns to the live tail. At the live tail the view follows new output until you scroll up again; a scroll down that stops within about a line of the bottom counts as reaching it. Nothing else takes you off the live tail: not a session still loading, not the terminal changing height (a banner, a panel, a smaller window), and not an agent printing its whole history again after its pane was resized. The live tail is the bottom of the pane; only while a soft keyboard covers it is it the prompt's row. The pane's rows come from the tallest the terminal has been at its current width, so a shorter window, a banner, or the soft keyboard never shrinks the agent's pane; a width change starts over from the current height. The agent keeps running while you read. Clicking inside the terminal while you read history keeps your place; typing (or, on touch, opening the soft keyboard) returns you to the live prompt. Each session remembers where you were reading: open another session and come back, and the terminal opens on the same lines, not at the live tail (until the page reloads). A session you left at the live tail reopens at the live tail.

### Scrollback is local

Scrolling never waits on the server:

- When a session's terminal opens, the dashboard downloads the pane's scrollback in the background (the last 4000 lines at most) and keeps that copy current from the live stream, which itself carries only the screen and a little history above it.
- Scrolling through the copy is the browser's own scroll, with no request to the server. When tmux retains more than the live grid’s 2000 lines, the grid’s limit never cuts the downloaded history short. Only the initial download reserves blank lines for pending history. The scroll range ends at the oldest available line once the download finishes. A jump within downloaded history shows the destination rows on the first paint. Changing the sidebar width keeps the same line at the top when the text scale changes. While a replacement downloads after a resize or burst of output, a reader keeps the last complete view. Returning to live shows the newest screen immediately, even during the download.
- The copy is downloaded again whenever it can no longer be shown to match the pane: the history was cleared, the pane's width changed (tmux re-wraps its history), or more output arrived between two frames than a frame covers, at most once every 2 seconds. A download held back by that limit starts when the limit has passed, even when the pane prints nothing more: a session that has gone quiet never keeps blank lines where its history is. A copy that matches is never thrown away, including across a reconnect.
- When Codex scrolls output above a fixed prompt, the lines leaving the top of the pane enter history in order, even while the prompt stays still. A line is never lost or shown twice, however much an agent prints at once: a long reply always reads from its first line. New lines are placed by the frame's count of history lines when the lines agree with it. When they do not (the history is full and the count stops moving, tmux drops its oldest tenth at once, or the live stream and the download count history differently, since the stream keeps its own 2000 lines and the download reads tmux), they are placed only by an overlap of at least half the frame's history lines, since a few lines (a blank row, a repeated tool line) can match by chance. Anything shorter downloads the copy again.
- Returning from Chat keeps the same history line at the same offset through height changes and width rewraps. A shorter history can replace the saved view after a refresh interval. If the missing lines return later, the terminal restores the reader’s place by matching the text in that pane. Scrolling, sending input, returning to live, clearing history or changing panes cancels the pending recovery. While you are scrolled up, your reading position stays where it is when a new turn prints, however much arrives at once and even when the agent prints an earlier reply again below it; the view follows the newest line only when you were already at the bottom, and the "Back to live" pill takes you there.
- New output never empties the view above it: a message arriving while you read leaves every line before it in place. A downloaded copy stays whole as new lines join it, so it is not downloaded again only because the live stream counts more history than tmux kept.

A full-screen app on the alternate screen keeps its history inside the app, not in tmux, so there is nothing to download, and each scroll step is forwarded to the app and waits a round trip. Claude Code (with `"tui": "fullscreen"`) and Codex (by default) are such apps. To keep their history in tmux, and so get local scrolling and local typing echo for them, turn on `claude_inline_tui` and `codex_inline_tui`: aoe then starts Claude with its inline renderer and Codex with `--no-alt-screen`, without touching your own agent settings. Either applies when the session's agent starts or restarts.

```toml
[session]
claude_inline_tui = true
codex_inline_tui = true
```

### Typing echoes locally

What you type shows up at once, on every line of a prompt, without waiting for the server to echo it, the way mosh does it. The only thing that waits for the server is sending the prompt.

- A printable character appears at the cursor the moment you press it, and Backspace removes the character before the cursor at once. Dim text to the right of the cursor (an input placeholder, such as Claude's `Try "..."`) is cleared as you type; other text to the right moves along. When the server's next frame arrives, the prediction gives way to the real screen; when they agree, nothing visibly changes.
- Only plain single-cell characters and Backspace are predicted, on the normal screen (not a full-screen app) and at the live edge, on every connected device, whether or not it controls the terminal's size. Any other key (Enter, Tab, Esc, arrows, Ctrl or Alt chords, a paste carrying control characters, a wide character) drops every pending prediction and waits for the server.
- An agent's own input box always echoes, so in a session's agent terminal every row shows your typing from the first key.
- When a row of Claude's input box is full, the word that no longer fits moves to the next row as you type it, the way Claude will draw it: a row that is one long word breaks where it is full, and a space typed at a full row puts the cursor at the start of the next row. Typing goes on at once on the new row. Codex moves its cursor differently at a full row, so there the wrap itself waits for the server and typing is instant again on the new row. Backspace at the start of a continuation row, and typing in the middle of a row that would push its text past the box's edge, wait for the server.
- In any other terminal (a paired shell) a prediction is shown at once only on a row whose prompt has already echoed this browser's typing (the row's text up to the first space after its first word: your shell prompt), or while plain typing continues from such a row onto the next. On any other row the first character waits for the server's echo, and once it arrives the rest of that row is predicted again. A row that never echoes, such as a password prompt, never shows your input: Enter, like every key that is not plain typing, ends the carry-over, so the row after it has to echo first. There, typing that reaches the end of the row waits for the server.
- A wrong guess never makes typing fall behind. Every frame says how many of this browser's keys the server had received when it was drawn. When a frame contradicts a prediction (the cursor or the text left of it ends up somewhere else), the keys sent after that frame are predicted again on top of it at once, so the next key you press still shows immediately; only a key that is not plain typing among them makes the view wait for the server. A prediction the server has not confirmed within 1.5 s is dropped and its row has to earn trust again. The cost of a wrong guess is that for up to one round trip you see a character the app then draws differently or not at all.
- Prediction can only ever add a preview; it never stands between a key and the session. Every key is sent exactly as if prediction were off, and a key the pane did not receive drops every prediction. A row prediction cannot reason about is simply not predicted, never an error: an empty row in a shell, a window split into panes (whose cursor row carries the other pane's text). If predicting fails anyway, the predictions are dropped and the view shows the server's screen as it is.

### Keys never queue on the server

The server hands each key to the session within a few milliseconds, however long it has been running and however fast you type, so keys never pile up behind each other. It starts the `tmux` command that delivers a key (and every other `tmux` command) without copying its own memory map: a daemon process that has never ignored Ctrl+C adds no step between fork and exec, which lets the child be spawned directly. Frames and keys leave the server's socket the moment they are written (`TCP_NODELAY`), never held back for an earlier one's acknowledgement.

### Switching sessions

Opening a session shows a loading animation until its live screen arrives; an older picture of the session is never shown in its place. Behind the animation the terminal is already laid out, so the reading position and the history are ready the moment the live screen lands:

- The browser remembers the last screen of the 32 sessions it showed most recently, per terminal (agent pane, each paired shell), for as long as the page stays open. Opening one of them lays that screen out under the loading animation while the session is started (if it was stopped) and its live stream connects, which takes a few round trips to the server; the live stream then replaces it. The scrollback copy (see above) of the 8 most recently shown sessions is remembered too, so their history scrolls at once; for the others scrolling up waits for the download.
- Resting the pointer on a session in the sidebar fetches its current agent screen in the background (at most once every 10 seconds per session), so a session not yet opened in this page is laid out the same way when clicked.
- Without a remembered or prefetched screen (the first open on a touch device, say), the animation shows alone, with "Starting session...", until the stream connects.
- A session never draws at another size than this browser's terminal. A remembered or prefetched screen stands in only when it was drawn at the size the terminal has now; one from a narrower window or another device is skipped, and so is any prefetched screen before this page has opened its first session. The live stream's first screen is the pane already resized to this browser: the wait is at most 0.6 seconds, and the screen shows as it is when another device controls the size. Text an agent printed while the pane was narrower keeps its line breaks.

## Width

A session keeps the grid it has. An agent prints its whole conversation again whenever its pane's columns change, on top of the old lines tmux has just re-wrapped, and a change of rows alone makes it erase or repeat lines of its history; either leaves broken text behind. So the grid changes only when the text would otherwise not fill the terminal or be too small to read.

On a desktop the agent terminal asks for the grid that fits its room at the chosen font size. The server keeps the pane's present columns and rows when the pane is as wide as the room or wider, by no more than the room divided by 0.7, and its columns were last set at the same font size. The browser draws the pane's columns across the whole width of the room, in smaller text when the pane is wider than the room. The session sidebar, the right dock, a shorter or narrower browser window, another screen and another desktop browser therefore never re-wrap a session and never change its rows; the text always reaches the right edge.

The grid takes the room's size the first time a session is opened, when the room is wider than the pane (the session would leave the right of the terminal empty), when the room is under 70% of the pane's width (the text would be too small), when the font size setting changes, or when a touch device takes the session over. So a session re-wraps once when its room gets wider than it has been, and not again when the room gets narrower within that 70%. The right dock never changes the terminal's width by opening or closing: its room stays set aside beside a terminal session (see [Dashboard](dashboard.md)). Paired terminals in the dock and touch devices size to the space they have.

## Copy and scroll

The terminal uses tmux for scrollback and selection, so no modifier keys are involved. Scroll with the wheel or a one-finger swipe. Select by click-dragging; dragging past the top edge scrolls into scrollback and extends the selection, and releasing copies to your system clipboard automatically. While the mouse button is held over the text the view does not follow new output, so the text stays under the pointer.

URLs in the output open in a new tab. A URL styled in several colors, or wrapped across full-width rows, links every visible part to the whole address; an OSC 8 hyperlink opens the target the program gave it, whatever its visible text. A wrapped URL continues on the next row when that row starts at column 0 (a tmux wrap) or at the text indent of the URL's row (an agent such as Claude Code hard-wrapping its indented reply, list item or tool output), and only with characters a URL can contain.

While a selection touches the terminal the pane stops repainting, so the agent cannot rewrite the text under it mid-gesture, and newly captured history loads in above the held rows. A full-screen mouse agent also gives up its grip on touch gestures while a selection is live, so the handles stay draggable. Such an agent copies through OSC 52 instead, which AoE forwards to the same browser clipboard path.

A paste made while nothing editable has focus (after ending a selection or clicking a link) goes to the terminal you last clicked or typed in, or to the agent terminal before you have touched either, and focus returns to it.

Copy relies on the browser Clipboard API, which needs a secure context: HTTPS or `http://localhost`. On a plain-HTTP LAN origin the selection stays visible but is not copied. Firefox is best-effort; Chromium and Safari copy reliably.

## Paired terminal

Each session can open a **paired terminal**: a host shell (or, for a sandboxed session, one inside the container) rooted at the session's working directory. On desktop it shares the split with the agent terminal; on mobile it is one of the right-panel views. It stays alive in the background when you switch away. Its terminal 1 is the same shell the TUI opens with `T`, in the matching Host or Container mode.

The **Container** tab launches the container user's preferred shell, resolved inside the container from the passwd entry, then `$SHELL`, then bash or sh. Candidates must be regular executables that either have a recognized shell name or appear in `/etc/shells`; known-compatible shells run in login mode.

## Multiple devices

- Every connected dashboard receives the same terminal output. Typing, paste, and mouse input work on every device without a takeover prompt, including before the size-owner response arrives.
- One connection controls the shared terminal dimensions: the one you used last, so the pane fits the panel you are looking at. Typing or pasting into a terminal, pressing in it, or showing it in the desktop browser window you are using (opening it there, or bringing that window to the front) hands the size to that browser, once; a phone or a background tab you are not using never keeps a desktop's pane small. Other connections keep their own scroll position and render that same screen; reconnecting, or opening a session where you are not using it, never takes the size lock from a connection that holds it.
- Input queued while connecting is sent once, in order, when that connection opens. Session changes discard unsent input for the previous session. The pending queue stays bounded.
- Read-only servers still reject all terminal input from every device.

## Reconnect

If the WebSocket drops (network blip, tunnel re-auth, daemon restart), the terminal redials on a fast ladder (200 ms through 10 s) and then every 10 s until it is back; it never gives up on a network failure. What you type meanwhile is queued and sent, in order, when the connection opens. A drop that heals within a second shows no banner.

| Code | Reason | What the terminal does |
| ---- | ------ | ---------------------- |
| 1001 | `server shutdown` | Redials until the daemon is back. |
| 1013 | `tmux_not_ready`, `capture_failed` | The pane could not be read. Redials on the ladder; after seven refusals in a row it stops and offers Restart, which starts the session again. |
| 4001 | `pty_dead` | The agent exited. Offers Restart. |
| 4002 | `session_renamed` | Redials at once, without a banner. |

Renaming a session while its terminal is open (the smart rename of a new session, `aoe session rename`, the dashboard) never costs input: the key or paste that found the old name gone is delivered to the session under its new name, and the terminal reconnects to that name by itself.

A connection never stays open without a working terminal behind it. When the server can no longer read the pane it closes the connection, so the browser redials. The server also sends a heartbeat every 3 seconds; a browser that hears nothing for 10 seconds treats the connection as dead and redials at once, and it runs the same check the moment the tab becomes visible or the network returns. A connection attempt that has not opened within 8 seconds is abandoned and retried.

A network interruption can leave the old connection open on the server while the browser reconnects. The server pings each live connection every five seconds and releases its terminal ownership after 15 seconds without a pong. A visible viewer at the live edge then reclaims the vacant size lock automatically; typing on other devices does not wait for that recovery. A healthy idle browser answers pings without any typing.

Under `aoe serve --read-only` the terminal renders the stream but drops keystrokes, and the session-row delete and triage actions are hidden.

## On mobile

The phone renders the same live view, tuned for touch:

- **Scrolling** is the browser's own, over the pane's real scrollback. For a full-screen agent, whose scrollback lives inside the app, a drag is forwarded as wheel input, one line at a time and paced to the app's redraws.
- **Selection** is native: long-press to select and copy.
- **Typing** goes back over the same WebSocket. A paste of any length arrives whole: it is split across several `send-keys` calls of at most 512 bytes each, because tmux 3.7 rejects a command with more than 1000 arguments ("command too long") and each byte is one argument. Tapping the terminal opens the soft keyboard, except in a full-screen app with mouse support, where a tap is a click; the keyboard button toggles it either way. The keyboard button and optional joystick sit alongside the terminal keys, clear of the terminal text at every font size. When the controls wrap or return to one row, the live view stays at the bottom and a reader in history keeps their place. The key row adds Esc, Tab, a `Ctrl` toggle, paste, and compose by default, and ends with Enter while the soft keyboard is closed if the row has room; pick and order its keys under Settings > Terminal. Toolbar key sequences consume the one-shot Ctrl modifier, including Enter, Ctrl+C, and held repeats. Drag the joystick for arrow keys. A tap anywhere on the pad, including its edge, leaves the terminal and nearby controls unchanged. Compose opens a text box for dictation, autocorrect, and long-press paste, and sends the text as one paste. Its **Picture** button attaches a screenshot or photo from the phone: each chosen image is uploaded exactly like an image pasted on a desktop (the session's `.aoe-pasted-images/`), an image over 4 MB is first scaled down to fit, and its path is added to the message, so the agent reads it as an image. An image that cannot be uploaded adds nothing and says so. Opening the keyboard never resizes the agent's pane.
- **What you type shows as you type it.** On Android, each letter reaches the pane while the keyboard is still composing the word, and a correction by the keyboard replaces the word there. Pressing a key in the key row, pasting or leaving the field in the middle of a word sends the word first; no letters are lost.
- **While the soft keyboard is open** the bottom bar of views and the update notice are hidden, in Chat and in Terminal, so the text above the box keeps the room. They return when the keyboard closes.
- **Pinch** adjusts the font size, resizing the pane once the gesture ends.

### Chat

Desktop and phone default to **Chat** for Claude and Codex terminal sessions.
**Chat** and **Terminal** show the same session, process and conversation.
The browser remembers the choice. Switching keeps the chat draft, attachments,
history and reading position. Chat does not connect or resize the terminal.
On phones, the key row follows soft keyboard visibility.
On desktop and phone, the live prompt line and cursor keep their exact screen
position when returning from Chat with the same pane size and the keyboard closed.
Changing focus or loading more history above the prompt preserves that position.
The header names the selected session. The workspace provides For you when
its navigation is visible. Opening For you also keeps the chat draft.
The mobile Chat shortcut returns from Terminal to the selected conversation.

A new Claude or Codex session opens in Chat before its first message, with an
empty conversation and the message box. The first message goes the same way as
any other. Codex records its conversation only after that message, so the first
one is typed into its empty input box; it is refused while that box holds a
draft or a prompt is open. A sandboxed session, whose history Excalibur cannot
read, opens in Terminal.

Chat keeps unsent text per session in this tab across navigation and reload.
On a phone, opening the keyboard keeps the newest message in view when you were
at the end, and the box stays above the keyboard. Send and Queue leave the
keyboard open. Text typed while a message is being sent stays in the box.
Opening a session in Chat never opens the keyboard by itself.
Up and Down at the boundaries of a draft recall previous prompts and restore
the draft. Typing `@` at the end of the draft offers workspace files.
Dropping an image attaches it like a paste.

Chat shows the latest 60 transcript messages, newest last. It follows new
messages at the bottom. Scrolling to the top adds 60 older messages above
the reader's position, up to 2,000. User messages wrap on the right.
Assistant replies render Markdown and color closing boxes by state.
Activity expands to show recorded tool names, each with what it worked on: the
command, file, pattern, address or task the call names, on one line and capped
at 200 characters. A call that names none of these shows its name alone.
Each tool with a recorded result opens independently to show the text matched
by call ID.
Results are plain text, capped at 2,000 characters each and 64,000 per reading.
Other tool arguments, binary content and unrelated results are excluded.
Chat updates open activity as the session records results. It shows successful
Claude edit hunks and completed Codex edits, additions and deletions. Failed or
rejected changes never appear as applied. A child run shows its reported ID and
the latest matching status from a launch or wait result.
It never infers an applied edit from the requested change. Model, effort,
token counts and usage limits show only values reported by the selected
conversation, with the time of the reading. The model wraps. Usage expands
below the controls and labels last-turn tokens as a share of the reported
context window. Narrow composers keep the percentage inside Usage. Claude
reports no window size, so Chat shows how many tokens its last reply had in
context, cached ones included, and no share.
Each reply and each code block has a copy button: a reply copies as the text
the agent wrote, a code block as its code alone.

**Stop** works for Claude and Codex: it presses Escape once in the session's
own terminal, as you would there. Under the session's input lock it first reads
the screen again and presses nothing unless the agent is working, so an idle
agent, an open prompt or menu, or a stopped session never receives the key.
Codex always shows its work on the screen. Claude shows none while it writes
with a draft in its box, so its own running report counts as well, unless the
line above the box says the turn was interrupted or finished: that report can
stay on running after an interruption. With Codex's question view open, Chat
leaves the view first, because Escape there would only close it. It never presses twice, because a second Escape can clear or edit
text. A draft in the terminal's input box and the draft in Chat both stay, and
a message already waiting in the agent stays with the agent. Chat then waits up
to three seconds for the screen to show the interruption or no more work, and says "Stop
unconfirmed" with a way to Terminal when it does not. Stop is offered while the
session is working. For Codex its own record says whether a turn is open,
whatever the dashboard's status says; Send next stays unavailable meanwhile. For
Claude, after a confirmed Stop, Chat says "Stopped" until the status follows.
Read-only viewers get no Stop.

A Claude stopped before it answered puts the message back into its terminal's
input box, where it would block the next one. When the box was empty before and
now holds exactly the last message this Chat sent, letter for letter, Excalibur
empties it and the message returns to Chat's box, unless something is written
there. Any other text is somebody's draft and stays; sending then says to finish
it in Terminal, with a button.

**Model and effort.** The model label under the message box opens the models and
effort levels the agent's own menu offers, with the current ones marked. A choice
changes only the selected session, through that menu's own key for it (`s`), and
never the default for new sessions, which lives in settings all sessions share.
Under the input lock Excalibur opens the agent's menu, checks that the screen
shows this menu and this choice, and only then presses the key. On any mismatch
it leaves the menu without choosing and says to choose in Terminal. The label
changes once the agent confirms the choice, not when you press. In a
conversation under way Claude asks once more, because the next answer reads
everything again; Chat says so above its models, and your press is the yes.
A menu Chat opened is never left open: Enter there would save a default for all
sessions. When Excalibur cannot see that the menu is closed, Chat says so and
nothing is sent until it is closed in Terminal. A draft in the
terminal's box stays: Chat then offers no change and says to finish it there.
Levels the agent keeps in a further menu (Codex's "More reasoning") stay in
Terminal. Read-only viewers see the label without the choice.

Chat follows changes to the recorded transcript while
active. An unchanged transcript does not replace the displayed history.

**Queue** stages a follow-up in this tab for this session, even while a
decision is open. An unsent prompt can be edited, moved or removed. **Send
next** sends only the first item when idle, without changing the current
draft. A failed submission stays in place. An uncertain submission keeps
its delivery ID and cannot be edited or moved until reconciled. Native
receipts are read-only. Nothing in the local queue sends automatically.

**A question from Codex** (its question tool, with options) shows above the
message box with its options and a field for another answer. Several questions
show one at a time, in order. Answering uses the terminal's own question view:
under the input lock Excalibur opens that view, checks that the screen shows
this question and this option under the expected number, and only then picks it.
On any mismatch it leaves the view without answering and says to answer in
Terminal. The draft in the terminal stays. Codex closes a question when its turn
ends; Chat keeps showing it until the next message, and the answer then goes as
a normal message that repeats the question. An answer appears in the
conversation with its question. Approvals and menus stay in Terminal.

**A question from Claude's question tool** is answered in Terminal: Chat points
there and holds back sending meanwhile. This is tested with recorded data only,
not with a real session. Claude does not offer the tool in new sessions on the
host where Chat was tried; the likely cause is the Claude setting
`denyInsteadOfPrompting`. Claude then asks in plain text, and any message answers.

Select message or activity text to quote it beside the attachment button or from its menu.
On narrow screens the shortcut temporarily takes the model label’s space.
Both quote actions capture the transcript selection before touch changes focus.
Only the draft changes. Quoting never queues or sends a prompt.
The composer grows to fit a quote up to its height limit, then scrolls to the caret.
Escape clears the selection. Undo restores the previous draft until the next edit.
Each selected line appends to the draft as a quote. Recorded activity shows
each call separately with selectable child IDs and added and removed lines.
The activity summary shows elapsed time when available, otherwise the call count.
Only calls with recorded details expand. A child ID alone implies no status. Keyboard dictation and composition update the draft. Pressing Enter to confirm a composition never sends it. The phone
keyboard can dictate text. Codex offers `$` completion from installed skill
roots for Codex on this host. Choosing a skill inserts text. It never sends.

Typing `/` opens one list above the box: commands first, then the
installed skills the agent reads, by name with the start of their description.
A Codex skill is written as `$name`. More letters narrow
it, names that begin with them first. Up and Down move the mark, Enter or Tab
takes the marked row, Escape closes the list. "Skills and commands" in the add
menu opens the same list without typing. Taking a row inserts its text and never
sends. Commands are only those that finish without a menu in the terminal:
shortening the conversation and starting a new one. `/model` opens Chat's own
choice of model and effort. A `/` later in a message offers skills alone. Any
other command stays in Terminal.

A reply, including any attached picture paths, goes through the session's
existing send route once. A failed send keeps the draft. A retry of the same
submission reuses its delivery ID. After an uncertain send, a new matching history entry clears the unchanged draft without resending it, even when history arrived before the receipt. A later edit is preserved. Queued and recorded Codex replies are
distinguished until the message appears in history. A message that has not appeared yet stays visible across navigation and reload in the same tab, for up to a day. Each history entry confirms only one submission, even when two replies are identical. Read-only viewers cannot
send. Approvals and the agents' other menus use Terminal.
The Codex startup description of `/permissions` does not count as an approval, even when it wraps after a terminal resize.
A Claude reply requires an empty input box so it cannot submit a terminal draft or choose a dialog option.
Until a conversation is shown, a failed or unusable reading, or no answer for 7
seconds, opens Terminal without changing the browser preference. Once it is
shown, a failed request keeps it on screen and the next one tries again. Unsupported agents and sandboxed sessions use Terminal.

`GET /api/sessions/{id}/reading?count=<n>` returns availability, messages and
`more`. Each message has a role, text, source offset, optional timestamp
and the tool calls that follow it before the next message, with any matched result.

A "Back to live" pill appears while you are scrolled up, and the pane stays mounted across view switches so the connection and scroll position survive.
