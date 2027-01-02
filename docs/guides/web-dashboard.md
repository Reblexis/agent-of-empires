# Web Dashboard

Monitor and drive agent sessions from any browser. The dashboard is an embedded server inside the `aoe` binary; start it with `aoe serve`. Sessions run server-side (a real tmux session, or a persistent worker for structured-view sessions), so they survive browser crashes, network drops, and reconnects.

![The web dashboard on desktop: workspace sidebar, live agent terminal, and diff panel](../assets/web/dashboard.png)

This page covers running the server, access modes, security, and PWA install. The surface itself has its own pages:

- **[Dashboard & workspaces](web/dashboard.md)**: layout, the session wizard, sorting and grouping, triage, settings and profiles, mobile behavior.
- **[Terminal view](web/terminal.md)**: agent and paired terminals, reconnect behavior, read-only mode.
- **[Diff view](diff-view.md#in-the-web-dashboard)**: reviewing changed files and commenting on them.

The dashboard ships in every release binary, so `aoe serve` just works. Building from source needs the `web` Cargo feature and Node; a plain `cargo build` still serves the API, with no dashboard behind it.

## Starting the server

```bash
aoe serve                       # Localhost only (default)
aoe serve --remote              # Remote over HTTPS (Tailscale Funnel, else Cloudflare)
aoe serve --host 0.0.0.0        # LAN/VPN access over HTTP (use a VPN)
aoe serve --daemon              # Run in the background (--stop to stop it)
aoe serve --open                # Open the URL in a browser when ready
aoe serve --remote --read-only  # Monitor without sending keystrokes
```

From the TUI, press `R` (`Ctrl+R` with strict hotkeys), shown as `R Web` in the shortcut bar, to start a background server on your network or over a tunnel. While it runs, the entry reads `R ● Web` in green.

The server prints a URL carrying an auth token; the token becomes a cookie on first visit. `--open` is suppressed with `--daemon`, `--remote`, and whenever no browser you could see is reachable (SSH without `DISPLAY`, a Linux host with no display server); setting `BROWSER` overrides that check except on macOS.

In `--remote` mode the token rotates every 4 hours, so a URL captured at startup eventually stops working. `aoe url` prints the live one against a running daemon (`--all` for every labeled URL, `--token-only` for scripted login), and `--remote` prints a QR code for phone pairing.

## Remote access

`--remote` is the recommended way to reach the dashboard from a phone. aoe picks a transport in this order.

**1. Tailscale Funnel** (preferred). If `tailscale` is on `PATH` and logged in, aoe runs `tailscale funnel --bg --yes <port>` and serves from your stable `https://<machine>.<tailnet>.ts.net` URL. This is the only option where a PWA installed on your phone keeps working across server restarts. One-time setup (aoe surfaces the fix when a gate is missing): install Tailscale and run `tailscale up`, enable Funnel for your tailnet at [login.tailscale.com/f/funnel](https://login.tailscale.com/f/funnel), then grant the node the `funnel` nodeAttr in your [ACL](https://login.tailscale.com/admin/acls/file), for example `{ "target": ["autogroup:member"], "attr": ["funnel"] }`. If port 443 already carries a non-loopback Funnel service, aoe refuses to start rather than replace it; clear it with `tailscale funnel reset` or pass `--no-tailscale`.

**2. Named Cloudflare tunnel.** A stable hostname on your own domain, and it takes precedence over Tailscale when you pass the flags:

```bash
cloudflared tunnel create my-tunnel
# Add a CNAME: aoe.example.com -> <tunnel-id>.cfargotunnel.com
aoe serve --remote --tunnel-name my-tunnel --tunnel-url aoe.example.com
```

**3. Cloudflare quick tunnel** (fallback, needs `cloudflared` on the host). Zero-config, but the URL rotates on every restart, which breaks an installed PWA. aoe prints a notice when it falls back here.

## Flags

| Flag | Default | Description |
|------|---------|-------------|
| `--port` | 8080 | Port to listen on |
| `--host` | 127.0.0.1 | Bind address; `0.0.0.0` for LAN/VPN access |
| `--auth` | `token` | `token` (URL token), `passphrase` (login wall only), `none` (loopback only unless `--behind-proxy`). `--no-auth` is an alias for `none` |
| `--passphrase` | | Passphrase for the login wall, also read from `AOE_SERVE_PASSPHRASE`. Valid with `--auth=token` and `--auth=passphrase` |
| `--behind-proxy` | off | An external proxy terminates TLS: sets `; Secure` cookies and trusts `X-Forwarded-For` / `cf-connecting-ip` from loopback peers. Spawns no tunnel and requires at least one `--allowed-host` |
| `--allowed-host` | | Extra `Host` the [DNS-rebinding gate](#dns-rebinding) accepts (repeatable) |
| `--allowed-origin` | | Extra browser `Origin` to accept (repeatable, full `scheme://host[:port]`); only needed for a proxy on a nonstandard port |
| `--remote` | off | Expose over an HTTPS tunnel |
| `--tunnel-name` / `--tunnel-url` | | Use a named Cloudflare tunnel and its hostname (with `--remote`) |
| `--no-tailscale` | off | Skip Tailscale auto-detection and use Cloudflare |
| `--read-only` | off | View terminals but send no keystrokes |
| `--daemon` / `--stop` | off | Fork to the background, or stop a running daemon |

`--auth=passphrase` and `--auth=none` on a non-loopback bind require `--behind-proxy`; `--auth=passphrase` requires a passphrase; `--auth=none` with a passphrase is rejected; and `--remote` refuses both reduced modes, since a public tunnel mandates token auth plus a passphrase. The TUI structured view has no passphrase exchange, so keep `--auth=token` on daemons you also drive from the local TUI.

### Behind a reverse proxy

When TLS is terminated upstream (Traefik, nginx, Caddy) and forwarded to a loopback `aoe serve`:

```bash
aoe serve --host 127.0.0.1 --port 42041 \
  --auth=passphrase --passphrase "$AOE_PASSPHRASE" \
  --behind-proxy --allowed-host aoe.example.com
```

The upstream must set `X-Forwarded-For` (or `cf-connecting-ip`); aoe reads the last value as the client IP, and only when the socket peer is loopback, so a misconfigured upstream cannot spoof it. `--behind-proxy` also withdraws the same-host bypass, so a browser on the daemon's own host signs in with the passphrase like any other client, and the local TUI and `aoe acp` commands log in with the daemon's own `serve.passphrase`. Add `--allowed-origin https://aoe.example.com:8443` when the proxy listens on a nonstandard port. Both flags are replayed across `aoe serve --restart`.

### Running under systemd

`aoe serve` supports `Type=notify` when `NOTIFY_SOCKET` is set, using pathname or Linux abstract (`@name`) sockets. It sends `READY=1` after binding the listener and starting workers/tasks, and `STOPPING=1` when shutdown starts. Writes run outside async workers and each has a one-second timeout; a receiver that remains full can still cause `READY=1` to be lost. Wrappers such as `cargo run` require `NotifyAccess=all`, since systemd otherwise accepts messages only from the main process.

## Security

**The dashboard exposes terminal access.** Anyone who authenticates can send keystrokes to your agent sessions, which run as your user.

- **Token auth** (default): a random 256-bit token generated at startup and stored in `serve.token` in the app dir, passed by URL on first visit, then kept as an `HttpOnly; SameSite=Strict` cookie.
- **Passphrase wall**: an argon2-hashed passphrase gates `/login`, and sessions bind to a per-device secret in `localStorage`, so a leaked cookie alone is not enough. Five failed logins from an IP trigger a 15-minute lockout.
- **Token rotation**: in `--remote` mode the token rotates every 4 hours, with a 5-minute grace for active sessions.
- **Connected devices**: signed-in devices (browser, origin IP, last seen) are listed under Settings > Web Dashboard > Connected Devices, where you can revoke one or sign every device out.
- **The passphrase stays with the server**: aoe moves `AOE_SERVE_PASSPHRASE` out of its environment before it starts anything, and a starting server also removes it from a tmux server that already runs. No session, structured worker or tmux environment carries it. A pane opened before that keeps its copy until it restarts.
- **Session persistence**: login sessions persist to an owner-only `login_sessions.toml`, so devices stay signed in across a daemon restart. A passphrase change drops them all; `auth.persist_sessions = false` opts out.
- **Passkeys**: with a passphrase configured, Settings > Web Dashboard > Connected Devices can enrol a passkey that signs in with the device biometric or screen lock instead of the passphrase. It needs HTTPS or `localhost` and an origin in the allowlist (add `--allowed-origin` if the proxy uses a nonstandard port); a passkey only works on the origin it was enrolled on, so the passphrase stays the fallback. Public keys live in an owner-only `passkeys.json`, and a passphrase change drops every passkey, as it drops login sessions. Adding or removing one needs the step-up passphrase, and a passkey sign-in does not satisfy step-up.
- **Step-up elevation**: writes that could plant code for, or widen, the next session spawn need a passphrase confirmation valid for 15 minutes. That covers the `sandbox` and `worktree` sections plus `acp.restrict_agents`, `skills.auto_propagate`, `session.smart_rename_model`, and `session.inherit_host_environment`; the gate is per field, and localhost browsers skip it entirely, since a same-host caller already passes the filesystem trust boundary.
- **Local-only fields**: agent commands and status-hook shell commands map names to arbitrary host commands, so the server rejects any PATCH touching them. Edit those in the TUI on the host.

Responses carry `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer` (the last keeps tokens out of `Referer`).

### Plugin pages

A plugin page is framed with `sandbox="allow-scripts allow-downloads"` and served under its own policy (see [Pages](../plugin-api.md#pages)), so its script runs in an opaque origin: it cannot read the dashboard's token, binding secret, storage or cookies, call the API, or navigate the dashboard; it can save files to the downloads folder, subject to the browser's download protections. Because a frame load cannot send the device-binding header, the dashboard first mints a page ticket through a bound request. The ticket rides an `HttpOnly` cookie scoped to that page's URL, lasts 60 seconds, and authenticates only that page for the still-signed-in session that minted it; it never appears in the frame URL or document. That route is the only one framable, and only by the dashboard.

### DNS rebinding

`aoe serve` validates `Host` and `Origin` before authentication: an unlisted `Host`, or any `Origin` that is sent and not allowlisted (including the opaque `Origin: null`), gets `403`. A request with no `Origin` is exempt from the origin check. The allowlist is derived automatically from `localhost`, `127.0.0.1`, `::1`, a concrete `--host`, any routable IP literal (an IP is dialed directly and cannot be rebound), and `--remote` tunnel hostnames. The unspecified, link-local, and multicast addresses are excluded and cannot be allowlisted at all.

So a wildcard bind is reachable by its LAN or tailnet **IP** with no extra flag. Only reaching it by a **hostname** (mDNS, MagicDNS, custom DNS) needs `--allowed-host`, because a hostname is what a rebinding attacker controls:

```bash
aoe serve --host 0.0.0.0 --allowed-host my-box.tailnet.ts.net
```

### Safe usage patterns

- **Localhost** (`aoe serve`): same security as the TUI.
- **Remote via tunnel** (`--remote`): HTTPS; recommended for phone access.
- **Over a VPN** (`--host 0.0.0.0` on Tailscale/WireGuard): the VPN encrypts.
- **Behind a reverse proxy** (`--auth=passphrase --behind-proxy`): TLS upstream, passphrase as the only human gate.
- **Read-only** (`--read-only`): monitor without input.

Refused outright: `--auth=none --host 0.0.0.0` without `--behind-proxy`, and `--remote` with either reduced auth mode. Plain `--host 0.0.0.0` on public WiFi is unencrypted HTTP; use a VPN or a tunnel.

## Installing as a PWA

The dashboard installs as a Progressive Web App: Chrome's three-dot menu > "Install Agent of Empires", Safari's File > Add to Dock, or Share > Add to Home Screen on iOS. Install it from a Tailscale Funnel or named-Cloudflare URL, since a home-screen app is bound to its install URL and a quick tunnel's rotates.

Keep the server up with `--daemon`. Reopening the PWA, like any fresh load of the home address, returns to the session last open in that browser, or the dashboard if that session is gone ([layout](web/dashboard.md#layout)). Stopping the server exits within about five seconds even with open tabs; live clients get a `1001` close frame and reconnect once a fresh server is up.

## CityHall client mode

`AOE_CITYHALL_MODE=1 aoe serve --host 0.0.0.0` (or `--cityhall`) starts the dashboard as a locked-down end-user client: only the message composer and the structured view are reachable. Terminal and diff panes, project and profile management, plugin lifecycle, and agent/worker controls are hidden in the UI and refused server-side, so a direct API or WebSocket call cannot reach them either. Every mutating route is default-deny unless explicitly allowlisted, session creation is server-derived, and the session list is filtered to the structured sessions the mode creates. Settings are curated down to Theme, a delete-to-trash toggle, MCP servers and Plugins (display only), and Telemetry.

New sessions are created by name only; each spans every configured project and runs the default agent in structured view, so that agent must be ACP-capable and at least one project must be configured. The mode is persisted in `serve.launch`, so it survives `aoe serve --restart` and the post-`aoe update` re-exec.

### The CityHall config bundle

A locked-down client cannot configure itself, so a bundle does it: one TOML document describing a workspace's settings and projects.

```toml
schema_version = 1

[settings.acp]
default_agent = "claude-code"

[[projects]]
name = "cityhall"
remote = "https://github.com/agent-of-empires/cityhall.git"
default_base_branch = "main"
```

Projects are addressed by **git remote**, not path: `apply` clones each remote into `<app_dir>/repos/<name>` and registers it. Settings are a sparse patch, keyed section then field, validated like a `PATCH /api/settings` body.

Produce one with `aoe cityhall export --out cityhall.toml` or from the dashboard's **Settings > CityHall** tab (host-specific and local-only fields are omitted, and no credential is ever exported), and apply it with `aoe cityhall apply cityhall.toml`. Applying is idempotent: an existing checkout is left untouched so uncommitted work survives, an already-registered project is not re-added, and a repo that fails to clone is reported without taking the others down. A bundle sets values; it cannot unset them.

To have a workspace fetch its bundle at startup, set `AOE_CITYHALL_BUNDLE_URL` (and `AOE_CITYHALL_BUNDLE_TOKEN` for the bearer token). The fetch happens before any config is read. On a first boot a fetch failure is fatal, rather than leaving a user in a workspace with no projects; once a bundle has been applied it is cached, and a later failure only warns and serves the cached configuration. A malformed bundle, or one naming an unknown setting, is fatal either way.

A git identity and credential arrive in the same document (`[git]`), which is what makes clone, pull, and push work inside a workspace. `export` never writes that section; the host serving the bundle composes it per user.

## Planner timeline

The persistent Timeline pane lives in the right dock beside Context. It is available across terminal and structured sessions,
including read-only dashboards. Existing layouts gain the tab without changing
focus or dock collapse. The selected tab follows you across sessions and reload,
while dock placement stays per session; closing Timeline is remembered and its activity-bar
button reopens it. Mobile uses the existing pane picker.

Timeline is a read-only projection of the configured planner, never a second
planner. It shows a live now marker in the planner's IANA timezone and the open tasks
as a tree ordered by his attention. A window describes availability, not evidence of
what the person is doing. Start means the beginning of its precision interval;
due means the end. Date-only, month-only and year-only values retain their stated
precision, never invented appointment times. Missing bounds stay unbounded.
Recurring work comes only from ordinary instances already emitted by the planner;
AoE never expands templates. Done tasks and templates are omitted.

The list is the [task tree](session-tasks.md#the-task-tree), drawn with the
same nesting as the sidebar's: every task is one row, indented one step per
level with a rail beside its parts, to any depth. It is ordered by his
attention. Under Now and next come the topmost task holding the task on now,
then the topmost tasks holding his next controller tasks, by their start;
every other topmost task holding a dated or undated open task follows under
Other work. Inside every task its parts go in the same order: the part holding
the task on now, then controller parts still to come or running, by their
start, then worker parts, folded into one row (`11 background tasks · 6
working`), then controller parts whose window has ended and that are not done,
folded into one row (`2 ended`), then done parts, folded into one row (`3
done`). A folded row opens on a tap.

In Now and next, each open controller task with a clock time on its start
or deadline has its own top-level row while upcoming or in progress. This
includes a call inside a folded worker task. Expanding the parent does
not repeat the call. Its planner parent and sidebar nesting stay unchanged.
An overdue call still open has its own row in Other work. Completed calls
follow the usual tree rules.

A part is listed where his time says, whatever it is nested in. A controller
part whose window has ended is never among the planned ones, whatever its
parts: its open parts are listed beside it, by their own windows, and under it
stay only its done ones. A timed part of a timed task whose window begins when
its parent's has ended (today's Block 2 put inside today's Block 1) is listed
beside its parent, in the time order. Both hold below a topmost task only.

A task with parts or done criteria has a toggle. At first the task on now and
every task above it are open; every other task is closed, the next block too.
An open task shows
its done criteria in two lines; tapping them shows them whole with its window,
its percent and time and its main session. Hovering over a task's title shows
all of that and its description, open or not.

Timeline and Task info use the same task link, with a wrapping title, number,
progress, status and timing. A completed task shows 100%. The ring shows
running work and requests for an answer. On a writable Timeline the ring is
a separate mark control. Each level keeps its own disclosure and indentation.
The current session’s task is highlighted. The active window has a time bar. An
[orphan](session-tasks.md#the-task-tree) says `orphan` there, in the error
color, open or closed; a folded row of background tasks counts its orphans
(`2 orphans`).
Opened, it shows first one small line of facts, where they apply: how many of
its parts are done; `working`, with the count when it has parts; his own time
(`you 34m`); its time in; `no session` on an open part without one; and the
planner's state when it is missed, changed or unmarked.

Time is shown for timed windows only. A task whose window began today shows its
time in, one whose window has not ended its time left, and one that has not
begun its window and how long until it starts. The task on now, an open
controller task whose timed window holds the time, is tinted,
with a brand mark at its left edge, and shows under its title a bar of its
window and its time left; this holds at any
depth, so a part given its own time inside its parent's window shows its own.

A place is where he is, not what he does: an untyped task without parts whose
timed window begins before and ends after the timed window of another task
(`Work from home` 20:15 to 22:30 around `Communication practice` 21:30 to
22:00). A place is
never the task on now. While its window holds the time it is no row: it is one
thin line under now, its title and when it ends (`Work from home · until
22:30`), and the task on now is the one inside it.

He marks a task from its row. One tap on the ring of an open task marks it done on
the planner, and one tap on the ring of a done task opens it again. A task that
is not done and whose window has ended shows `missed` beside its percent; one
tap marks it missed. The row changes at once and the Timeline is read again.
After a mark a line under now names it (`#2064 done`) with Undo for ten seconds,
kept in view while he scrolls;
Undo writes back the state it had. A mark the planner refuses changes nothing
and the line says `#2064 not saved`. Where the dashboard is read-only or the daemon cannot write to the
planner the ring and `missed` are not controls.

Selecting any task name opens its full [Task info](web/dashboard.md#task-info)
and dated log in Timeline. The same link in Task info and Timeline selects a
unique owner. A live session whose parent is on the same task belongs to that
parent’s branch. Multiple independent branches require a choice. A task's sessions are the live sessions on it
([session tasks](session-tasks.md), a subsession's inherited task included) or,
when there is none, the single live session named by id in its description
(8 or 16 hex digits) if that session has no task of its own or inherited from
a parent. Multiple matches leave the task without an owner. Archived and
trashed sessions are not live.

The pane fetches on open and every minute while mounted, refreshes on return to
the page, and updates now every 15 seconds. Only one fetch runs at a time. It
shows loading, empty and unavailable states, keeps the last successful snapshot
in memory on refresh failure with a Stale label and last-update time, and retries.
Nothing writes task data to browser storage. The browser validates the IANA zone
and real calendar dates; invalid data fails visibly instead of becoming an empty
schedule. A full 500-item page is marked incomplete.

The operator configures `AOE_PLANNER_URL` and `AOE_PLANNER_READ_TOKEN_FILE` on the
daemon. The file contains only a read credential, is outside the repository and
is never returned in settings, logs, errors, browser assets or planner responses.
The URL must be HTTPS (HTTP is permitted only on loopback); redirects are refused.
No browser-supplied URL, query, method or credential is forwarded.
`GET /api/planner/timeline` requires normal dashboard authentication and remains
available in read-only mode, but is refused in CityHall mode. Task info supplies an optional `task` number to include that task and up to 50 distinct references in its description and local notes within the same linked read limit. A detail request spends the individual read budget on the requested task first, then its distinct references and their parents. It reuses valid results from the newest 500 tasks before fetching missing numbers. Unrelated sessions cannot displace them. Only the requested task carries its profile’s [notes and agent log](web/dashboard.md#writing-task-notes), and only when the planner returns that task.

`POST /api/planner/tasks/{number}/status` with `{"status": "done" | "missed" |
"open"}` is the only write. It sets that one field of that one task on the
planner and nothing else. It needs `AOE_PLANNER_WRITE_TOKEN_FILE`, a second
file under the same rules as the read one, holding a credential that may write;
without it the endpoint returns 503 and the snapshot says `canMark: false`. It
is refused in read-only mode and in CityHall mode, any other status is a 400,
and a planner refusal is the same generic 502. With no configuration it returns 503; upstream, credential or schema
errors return a generic 502 with no upstream body or secret. Responses are
`Cache-Control: no-store`.

The server reads the planner's help (`usage=1`) for `timeZone`, and its open and
missed tasks (`status=open|missed`, `limit=500`), then, for the full Timeline, by number (`id=`) each
task a listed session carries that those did not include, and the parents of
every task it has, until none is missing (at most 100 such reads). These come
back as `linked`, projected like `tasks`, with any status but templates.
An additional read of the newest 500 tasks includes required subtasks of known tasks in any state.
Each upstream request has a ten-second
deadline and a two-MiB response limit. It projects only id, number, title, start,
due, priority, status, `progress`, `expectedMinutes`, `expectedClockMinutes`,
`ownMinutes`, `clockMinutes`, `responsible`, `createdAt`, `startedAt`, `progressAt`, `doneAt`, `parent`, `type`, `sessionRefs` (the session ids in
the description), `description` (at most 5000 characters) and `doneWhen` (the
description's paragraph that starts `Done when:`, without those words, at most
600 characters, or null), with `timeZone`, `fetchedAt`, `truncated` and `canMark`; keys
and other upstream metadata are excluded. If the help, open or missed read fails, the snapshot fails. Other read failures omit only the unavailable task, extra subtasks or local notes. The planner retains ownership of recurrence, precision and task state.
