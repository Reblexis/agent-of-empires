# Dashboard & Workspaces

The dashboard is the home screen of the web app: a workspace sidebar on the left, the active session in the main pane, and a top bar with global actions. For running the server and its auth, see the [Web Dashboard overview](../web-dashboard.md).

![The dashboard with the workspace sidebar, session summary, and status glyphs](../../assets/web/dashboard.png)

The private dashboard uses `APP_NAME` in `web/src/lib/brand.ts` for the page title, header, sign-in screens, installed app label and dashboard copy. The icon, commands, paths, session links, upstream credits and form protocol keep their original names.

## Layout

- **Workspace sidebar** starts at 276px. Search sits above Active, All and grouping. On phones, Sessions opens the full list and a phone without an open session starts there, unless [Reloading](#dashboard-layout) opens one.
- **Main pane** shows the selected session: the agent terminal or structured view, with the diff and paired terminal reachable from the top bar.
- **Top bar** carries the command palette, the right-panel picker, and the overflow menu.
- **Home screen** (no session selected) shows a count of running, waiting, and error sessions. It shows no Inbox: in aoe mode the list's colors say what needs you.
- **Reloading** keeps the open session. Loading the home address afresh, in a browser tab or the installed app, reopens the session last open in that browser, or stays home when that session is gone. On a phone it opens For you on the session titled Assistant instead, when there is one.

The task path above the conversation follows the task tree through collapsed branches. Each ancestor with a main session links to it.

Icons in the top bar open and close panes. Dock tabs show their icons when space permits, and a tab shows the pane's name, cut short in a narrow column so every tab stays in view. A tab's close button lies over the tab's end while the pointer is on it, so hovering never moves the other tabs. Diff and the starter Terminal tab are
opt-in through the panel picker; existing layouts drop those two starter tabs
once and disable their auto-open preferences, preserving additional terminals and their running shells. Manually reopened
tabs stay open. Auto-open preferences still apply to new sessions.

The right dock starts at 386px with For you, Task info and Timeline
in one tab strip. Custom columns and bottom placement persist. Below
1120px the right dock overlays the workspace. On wider screens a terminal
keeps its width when the dock closes to avoid rewrapping scrollback.

The **Open in its own column** button in a column's header moves the
active tab into a new column beside it; dragging a tab onto a column's left
or right half does the same. The bar between two columns drags
their widths. A column collapses to a narrow strip from its header and opens
again from that strip; a column whose last tab closes goes away. Columns,
widths and collapse are kept with the rest of the layout.

Viktor, 2026-12-07, on For you and Timeline: "cant we support them being like
side to side horziontally to each other?" On the tabs: "why are they twice
there when i hover over one it shows the close next to it and shifts nad its
weird.. and hten aslo i still can't put multiple next to each other
horiontally or idk how to ahieve it".

The last tab you choose follows you between sessions and survives reload in the
same browser. A destination keeps its own tab placement, collapse state and
terminals; an absent or explicitly closed tab falls back to that session's active
tab without reopening it. Mobile remembers its selected panel separately, falling
back to the agent view when that panel is unavailable.

### Timeline pane

The **Timeline** tab shows the planner's now marker and its tasks as a tree,
with expandable subtasks and the time spent and remaining on the current task.
On desktop and phone, selecting a title opens [Task info](#task-info) in place,
even without a session. Back returns through linked tasks to the same Timeline
position and expanded rows. Timeline and Task info share a task link. Activating
it by click, Enter or tap selects the task’s live owner and shows its details.
When several independent sessions own a task, its details open without a switch.
The session count opens the command palette with only those owners. Each name
has a unique ID prefix. Selecting a session switches to it. Escape closes the
palette without leaving the task. With no owner, the current session stays selected.
A unique session reference can select an unassigned session. A reference to a
session working on another task leaves the current session selected.
Back restores the previous task, session, scroll position and focus on the link
that opened the child. This includes a task opened by a direct link inside
another task’s session. The restored details and Utility stay on the viewed
task across refreshes. Changing the session’s task invalidates its old history. The first Back selects the parent’s session, even when
Timeline started in a different session. The next Back restores that original
session. Read-only navigation grants no writes.
Its top switches between **Tasks** and **Replay** (the choice is kept per
browser). **Replay** plays back a day minute by minute, and loads only when chosen: the session in front, its
task, what he sent and what came back ([activity log](../activity-log.md#replay)).
It stays available across sessions and reloads. See the [planner contract](../web-dashboard.md#planner-timeline)
for date precision, refresh, timezone and operator setup.

### Task info

**Task info** follows the selected [session task](../session-tasks.md). It clears on every task change, including a return to a previous task, and shows when no task is assigned. Desktop and phone show the title and existing planner description, including Done when, together. Status, owner, progress and due date stay in the header. There is no separate outcome or brief.

**Task notes** immediately follow. The opening HTML is visible without a click. Only supporting details fold. Existing plain text stays readable. In older descriptions the opening paragraph and completion criteria remain in the header, with subsequent context in notes. Work in a block comes from task mentions, never new parent links. Required subtasks and incoming block mentions remain visible in notes. The parent relationship still determines completion and inherited utility without a Required by row.

In a block, Task notes lead with intended tasks. Unfinished main work is highlighted and counted before finished work. General HTML remains open below the intended tasks, followed by any explicitly labelled supporting work. The block clock shows time remaining and the elapsed share of its window. Only a reported block percentage or the block's own completion counts as block progress.

The planner description can list `Main work: #21 #22` and `Supporting work: #23` on separate lines. Existing `Work in this block` and `Independent work in context` lists identify intended tasks. A heading can also introduce consecutive lines starting with a task number and optional purpose. Only the leading number on each line belongs to that list. Each task appears once. References in the surrounding evidence remain inline. Unlabelled blocks show their mentions as intended tasks, unfinished first. A completed task keeps its role. Worker status never determines importance. The lists leave planner relationships intact.

Task mentions in notes use native links. Each row keeps the current planner name, number, progress and status alongside any Timeline clock. Completed tasks stay visible as done at 100%. A missing task shows its number and an unavailable label. The visible pane checks for updates every five seconds without overlapping requests and checks again on reconnect or return. A failed refresh or a request that stalls for 15 seconds marks retained data stale until recovery. Updating a row preserves the open notes and navigation. After 300 ms of hover or keyboard focus, the preview shows the full completion criteria. Move into the preview or press Tab to reach **Open details**. Escape dismisses the preview first, then returns one task level per press. Returning preserves the expanded tree, scroll position, focus and unsent For you reply. A click or tap follows the same task and session rules as Timeline. A phone shares one strip between For you, Task info and Timeline.

**[Utility](../task-utility.md)** follows notes in full. **Task log** comes last, newest first. It combines dated agent updates and reasons, the planner's [recorded changes](../web-dashboard.md#planner-timeline) to the task (what changed, why and who made it), and planner timestamps for creation, start, latest reported progress, required subtasks and completion. The daemon reads the viewed task's changes with the planner read token (`GET <planner URL>/changes?task=<number>`, at most 50, newest first); a failed read leaves them out and never fails the snapshot.

Viktor, 19 Dec 2026, on #2991's log showing only Task created after its window moved and its intended tasks were rewritten: "also let's l;ook into why task log is not being filled and generlaly if task info is being properly updated.. might be a prompting issue right ther". A change recorded in the planner is part of the task's history, so it appears in the log without an agent copying it.

#### Writing task notes

`aoe session task-notes 12 --html-file notes.html --details-file details.html --agent Codex --update "Checked both layouts" --why "The phone hid the last task"` replaces the supplied documents and appends a timestamped entry. The responsible agent records meaningful changes and their reasons. Each file is optional, self-contained UTF-8 up to 2 MiB. An empty file clears that document. Omitted documents and prior entries survive. An update requires all three text arguments. With just the number the command prints the stored JSON. The agent name is supplied by the local writer.

Desktop and phone read the same notes from the same AoE daemon. The stable key is the profile and planner task number. Closing a session or restarting the daemon preserves the documents and log. Concurrent appends retain every entry. Only the authenticated detail for that task includes its notes. The planner stores none of this content.

Run the command on the daemon host in its profile. Use `aoe -p work session task-notes 12` to check a named profile. See [when agents write updates](../session-tasks.md#recording-progress).

Inline styles, scripts, embedded data, previews and visualizations run in the [For you sandbox](../session-for-you.md#interactive-html). The dashboard draws task buttons for visible text references like `#23` and separate, explicit work links for absolute HTTPS anchors below each document. The document cannot open links on the user's behalf or send dashboard commands.

Saved templates and sessions replace Context and Utility with one Task info, preferring the selected location. Inbox resolves to For you. The retired Input tab disappears from saved layouts and phone selections. Old close entries and empty groups disappear. Other tabs, terminal numbers, widths and folds survive. The preferred tab and phone selection follow the same mapping. Later moves and closures persist.

## Fields that send to a session take pictures

Every field that sends text to a session takes pasted images: the terminal,
the phone's Compose, the Chat's message box, the ask page, and every For you answer box. A pasted image is uploaded into the
session's `.aoe-pasted-images/` (`POST /api/sessions/{id}/paste-image`) and
its path goes with the message, so the agent reads it as an image. A field
with a Picture button attaches the same way.

## Creating a session

The **New session** wizard is one screen of one-line rows, like the TUI dialog; a row with a chevron opens its details in a panel:

- **Project**: pick the working directory from the Recent tab (saved projects first, then the directories of recent sessions), browse for one, clone a URL, or start a [scratch session](../scratch-sessions.md) with no path.
- **Title**: auto-slugifies into a worktree branch name unless you edit the branch.
- **Agent**: the tool, plus instructions, command override, and extra args.
- **Structured**, **Auto-approve**, **Worktree**, and **Sandbox** switches; the Worktree and Sandbox rows open their branch, base, image, and env options.

Choosing a profile (the **Profile** row, shown when there is more than one) seeds these defaults; switching profiles after you have edited a field asks first. A create that runs `on_create` hooks shows their output while it runs, and **Continue in background** closes the wizard and reports the result when it finishes.

A plain New session opens on the project you launched last; pick another from Recent or Browse to change it.

Opening the project picker uses the session snapshot already loaded by the dashboard; saved projects and projects retained after their last session was deleted come from their own current records. The picker does not wait for another full session-list request. If it opens before the first dashboard list completes, session-derived recent projects appear when that list arrives.
The dashboard starts its next session-list poll only after the previous poll completes, so a slow server cannot build a queue of duplicate requests.

## Command palette

The palette (top-bar button or keyboard shortcut) is a fuzzy launcher for global actions: jump to a session, open settings, start a session, toggle the right panel.

When an embedded agent or paired terminal, or the structured-session composer, has keyboard focus, press `Ctrl+Q` to return focus to the active session in the sidebar. Then press `a` to move to the next session needing attention; `a` works when a terminal or text field is not focused.

With a session row focused, use **↑** and **↓** to move through visible rows without opening one; press **Enter** to open the focused row.

Individual settings appear under `Settings`: a writable toggle flips inline with a toast, while read-only servers and settings needing elevation open the settings view instead. The Settings header has its own search box (the TUI settings screen uses `/`) that filters across every tab.

## First-run onboarding

The first time you open the dashboard, a **Choose your theme** card appears; picking one applies it live and saves it to your default profile. After it, an interactive walkthrough highlights the command bar, sidebar, session creation, settings, and, inside a session, the diff panel and composer. Two steps open Settings for you (Worktree and Plugins).

Completing or skipping it records `app_state.has_seen_web_tour` on the server (in `state.toml`, see the [configuration reference](../configuration.md#file-locations)), so it does not relaunch on another device. Replay it from the overflow menu's **Show tutorial**; it does not auto-launch on touch devices. Both the theme card and the tour are skipped in read-only mode.

## Sidebar activity view

The sidebar starts in **Active** view. While central is [running](../central-pause.md) and the [owners file](../session-owners.md) names an outside agent, the agent's card and its session tree show in every view, beside the ordinary rows; while central is paused they are ordinary rows. Active shows working, starting, creating, waiting and error sessions, sessions with unread output (finished work not yet read stays until it is read), the current workspace and deliberately pinned or favorited workspaces. Fresh idle sessions follow the configured idle-decay window. Other idle, stopped and unknown rows are hidden from this view. The home screen's recent-session list follows the same choice, using the activity rule; its total counter continues to describe retained sessions. Archived, snoozed and trashed rows keep their existing separate recovery controls.

Hidden sessions are left out of both views; the count beside Trash and its **Hidden** section are in [session focus](../session-focus.md).

**All** shows the full live list again. The Active/All choice persists with the existing web display preferences, including their cross-browser synchronization. It remains available in compact mode and combines with text and plugin filters across every grouping axis. Switching the view never stops, archives, snoozes, trashes, deletes or resumes a session, changes its favorite or ownership, or navigates away from the current terminal. Reordering requires All view so hidden rows cannot be reordered accidentally.

## A refresh that changes nothing costs nothing

The dashboard asks the server for the session list and the plugin state every 3 seconds. A refresh that brings the same data draws nothing again, however many sessions (trashed ones included) the list holds, so it does not interrupt typing, scrolling or the terminal. When a session did change, every other session keeps its data untouched. A saved sidebar setting still reconciles with the first successful read started after the save, even if the server data stayed the same.

## Sorting and grouping

By default the sidebar keeps your manual order. Drag a row (press and hold) to move it; that order syncs across browsers via `workspace-ordering.json`. Drag a project or group header to reorder whole groups, which is per-browser and disabled while a filter or a computed sort is active.

The sort picker offers three modes, and drag is available only in the first:

- **Manual** (default).
- **Recent activity**: by the most recent of `last_accessed_at`, `idle_entered_at`, and `created_at` across the workspace's sessions.
- **Attention**: sessions needing a human first, mirroring the TUI. Ranks by effective [session priority](../session-priority.md) (highest first), then by status (Waiting, Error, Idle, Unknown, Running, Stopped, transient last), floats sessions the `attention-urgent` hook flagged above non-urgent rows in their tier, favorites first within a rank, then most recent activity. A session with a plugin `row-column` entry toned `warn` or `danger` ranks at least as high as Error (Waiting stays ahead), and counts toward the attention badges and the jump-to-next shortcut like a Waiting or Error session. Archived, snoozed, and trashed sessions never count.

A grouping toggle next to it cycles **By repo** (default), **By group** (the group set in the TUI rename dialog, with `aoe group move`, or from the row's **Edit group** menu; ungrouped sessions sit in a bucket at the bottom), and **By repo and group** (repo headers with groups nested inside). Group paths use `/` for hierarchy. Collapse state is tracked per axis, and the sort and grouping choices are per-browser. The Multi-repo and Scratch groups default to the bottom.

## Triage: pin, archive, snooze

**Favorites**: with `session.favorites_first` enabled (the default), live favorited workspaces appear once in a **Favorites** section above every project or group, on every grouping axis and in every sort mode. Favorites sort by workspace ID so selection, activity, status and priority changes cannot move them. Project and group collapse does not hide them. Text and plugin filters still apply, including matches on their original group names. A workspace spanning groups is reunited in its one favorite row, preserving its sessions and routing. Snoozed, archived and trashed sessions do not qualify. An outside agent's whole session tree from the [owners file](../session-owners.md) sits at the top of the section under a card for the agent, each session nested under its parent (collapsed until expanded) with the budget it has left and, for a session with an end, a progress bar. Disabling the setting restores ordinary grouping and the within-tier Attention favorite signal. The setting refreshes with the dashboard settings. In **By task**, click or tap a task name to open its main session even when the session already appears in Favorites. A parent row without its own session says **No visible session**. The task number still opens details and the arrow still folds the branch.

Right-click (long-press on touch) a session row:

- **Pin** floats the workspace to the top inside its group in every sort mode. Pin is web-only and distinct from the favorite mark. Favorites keep their `✦` marker in both normal and compact sidebars.
- **Archive** tears down every tmux session the workspace owns (pass `kill_pane: false` in the API, or `--no-kill` on the CLI, to skip that) and shuts down the structured-view worker, then sinks the row into the collapsible "Snoozed & archived" footer. An archived session never starts or resumes, whether from a message, **Start**, attaching, or a daemon restart; unarchive it first.
- **Snooze** sinks the row for a chosen duration (1h through 1w); it wakes when the timer expires, or early if you send a message.

Trashed sessions live behind the **Trash** control in the sidebar footer. Right-click a trashed row for **Open**, **Restore**, or **Delete permanently**. Like an archived session, a trashed one cannot start until it is restored.

A session is never pinned and sunk at once, but either transition is one step: pinning a sunk row surfaces it, and archiving or snoozing a pinned row removes the pin. All three entries are hidden in read-only mode.

**Multi-select.** Cmd/Ctrl+click toggles a row in or out of the selection, Shift+click takes the range from the anchor (the last plain-clicked or toggled row) to the clicked row, and a plain click clears the selection and opens that session. With several rows selected, the context menu opens with an **N selected** header and splits actions by the rows they affect (**Pin 3** next to **Unpin 2**). Right-clicking a row outside the selection resets to that row. Bulk actions are best-effort, report a summary, and then clear the selection; **Escape** clears it too. The selection is not saved across reloads.

## Projects

A **Projects** section near the bottom of the sidebar lists saved projects that are not pinned and have no live session; a project with sessions, or a pinned one, renders above as its own header. It is the same registry the wizard's "Saved projects" tab reads. See [Multi-repo workspaces](../multi-repo-workspaces.md#the-project-registry).

Add one with the **+** on the section header (browse or type a path, optionally a name and default base branch, global or profile scope). Clicking a project row starts a session in that repo. **Project settings** (default base branch, worktree-by-default, smart-rename and start-in-container overrides) and **Remove** live in the row's context menu, opened by right-click or long-press; removing deletes every registration for that path. The add / edit / remove controls are hidden in read-only mode.

## Settings and profiles

![The settings view with its section groups and the profile picker on the Session tab](../../assets/web/settings.png)

Settings are grouped into **Dashboard** (Theme, Notifications for [web push](../../push-notifications.md), Terminal, Panels, Diff, Devices, Security), **Sessions** (Profiles, session defaults, Structured view, MCP servers, Skills), **Environment** (Sandbox, Worktree, Tmux, Systemd, Sound), and **System** (Updates, Telemetry, Logging, Logs, Plugins). On a phone, Settings opens on this grouped list. The panel is generated from the same settings schema as the TUI, so a field declared once appears on both and they cannot drift; fields only the TUI reads sit under a **Terminal UI** fold. The host environment list is the one config knob the dashboard does not surface.

**Look** (Theme tab) restyles the whole dashboard without changing any layout or function. **Today** is the theme exactly as picked below it; **Charter** is paper and ink with a serif for headlines, and keeps the terminal as a dark inset. With Charter, **Charter ground** is **Paper** all day by default; it can be set to the warm dark **Evening** ground, or **By the clock** (paper from 07:00, evening from 19:00, the device's time). The look is a dashboard preference: it is stored in the browser, follows you to other browsers like the other dashboard preferences, and never touches the TUI. Its values are described in [Charter, the look of the dashboard](../../development/look-charter.md).

The profile picker, shown beside the title of tabs that hold profile-overridable fields, scopes which profile you are editing; global settings apply where a profile does not override a field. The **Profiles** tab (`/settings/profiles`) creates, renames, deletes, and sets the default profile, and its **Edit configuration** buttons deep-link into a tab scoped to that profile. Lifecycle hooks are shown read-only with their source, since hooks run arbitrary shell commands; the same applies to agent-command and environment fields. Creating, deleting, or renaming a profile, and saving global settings, are [step-up](../web-dashboard.md#security) actions.

**Logs** (System) shows the last 500 lines of the log file, with a Download button. Tokens, passphrases, passwords, secrets, API keys, and authorization and cookie values are redacted on the server before they reach the browser; other log content is shown as written. The tab is hidden on read-only servers.

**Conversation display** (Sessions > Structured view) sets the base font size of the structured-view transcript, separately for mobile and desktop, from 6px to 28px with a 14px default. Prose, headings, lists, tables, and code all scale from it. The mobile value applies on a coarse pointer under 768px, switching live as you resize or rotate. The size is relative to your browser's own font setting, so it stacks with zoom and accessibility preferences. Both values are dashboard preferences stored with your web settings, not agent config, so they follow you across devices and never appear in `config.toml`.

## Without a connection

The dashboard opens, shows what it last knew and takes your messages without a
connection. A connection that is slow or half dead counts as none: nothing you
do waits for an answer from the server.

### Messages wait on the device

- A message from the For you box, an answer to a card and a line written in
  Terminal show at once, marked **Waiting**, and are kept on the device before
  anything is sent. They survive closing the page, the app and the device.
- They go out by themselves as soon as the server answers, oldest first per
  session. One that cannot go holds back only later ones for the same session.
- Only the server's answer takes a message out of the queue. Every try carries
  the same id, and the server delivers one id once, so a lost answer never
  makes a message arrive twice. Of several open tabs, one sends.
- A waiting message can be taken back, or changed: **Change** puts the words back
  where they were written. Before each try the page checks that the server
  answers, so without a connection nothing starts. Once a try has started it may
  have arrived, so from then on it can no longer be changed.
- A card that was closed or replaced meanwhile does not take the answer. The
  words stay, marked **Not sent**, with the reason, and can be sent as a message
  or discarded.
- Signed out, the queue stays and goes out after the next sign-in. Signing out
  yourself while messages wait asks first, and then removes them.

### Terminal

- Without a connection the terminal opens the compose box. What you write there
  waits as a whole message. Single keys are never kept: a key pressed without a
  connection does nothing, since the screen it was meant for may have changed.
- A message from the queue is typed only when the agent's input box is empty and
  no menu is open. Until then it waits on the server, as `aoe send` does
  ([send-queue.md](../send-queue.md)).
- Scrolling uses the copy on the device ([terminal.md](terminal.md#scrollback-is-local))
  and never waits for a connection.

### What is kept on the device

- The page itself, the last session list, the open cards, and the last screen
  and scrollback of the 8 sessions shown most recently, at most 20 MB. The
  oldest go first. What is shown from the device is marked as not live.
- The waiting messages are kept apart and never make room for history.
- Signing out removes all of it. A session that ended by itself hides it until
  the next sign-in.

## On mobile

Below 660px the bottom bar switches between full-screen Sessions, Chat, For you, Task info and Timeline. A planner error stays readable and dismissible above the terminal keys and bottom bar. The Chat and Terminal switch and both rows of wrapped controls remain usable. The right-panel button swaps the main pane between **Agent terminal**, **Paired terminal**, and whichever panes the session allows: **Sub agents** in structured-view sessions, **For you**, **Task info**, **Timeline**, **Diff** and **Files** (hidden in CityHall mode), and plugin panes. Tapping Chat returns to the active conversation and its draft, even when Chat is already selected and Terminal is visible. The workspace requests Chat on the next animation frame after the agent view becomes active. Leaving that view or switching sessions cancels the pending request. The bottom bar provides the only For you shortcut on phones where the queue is available. Other panels keep their back chip. Both terminals stay alive in the background, preserving scrollback and focus.

In a structured-view conversation, a tab at the top right and another just above the composer fold away the top bar and the composer independently, giving the transcript their height back; both tabs stay on screen while collapsed. Leaving the conversation shows the top bar again.
