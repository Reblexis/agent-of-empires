//! `agent-of-empires send` subcommand implementation

use std::io::Write;
use std::path::Path;

use anyhow::{bail, Result};
use clap::Args;
use sha2::{Digest, Sha256};

use crate::acp::client::http::PromptDispositionWire;
use crate::acp::client::{require_daemon, HttpClient};
use crate::session::priority::SessionState;
use crate::session::send_queue::{self, InputBox, Queued};
use crate::session::{EnsureReadyOutcome, Storage};

#[derive(Args)]
pub struct SendArgs {
    /// Session ID or title
    identifier: String,

    /// Message to send to the agent
    message: String,

    /// Fail loud on dead/stopped sessions instead of auto-respawning. Default
    /// behavior is to revive the session so a `send` after a crash or stop
    /// just works; pass this for scripts that want the previous bail-out.
    #[arg(long = "no-revive")]
    no_revive: bool,

    /// Original stable source ID, required for native Codex queue delivery
    #[arg(long)]
    delivery_id: Option<String>,

    /// Sent from another session: how soon the reader should look, 0 to 10
    /// [default: 5]
    #[arg(long, value_parser = clap::value_parser!(u8).range(0..=10), conflicts_with = "direct")]
    score: Option<u8>,

    /// Sent from another session: `answer` when the reader must answer or
    /// act, `info` when nothing is needed [default: info]
    #[arg(long, value_enum, conflicts_with = "direct")]
    state: Option<SessionState>,

    /// Deliver into the conversation even from another session, instead of
    /// posting to the reader's For agent queue
    #[arg(long)]
    direct: bool,
}

#[tracing::instrument(target = "cli.send", skip_all, fields(profile = %profile))]
pub async fn run(profile: &str, args: SendArgs) -> Result<()> {
    let storage = Storage::open_unwatched(profile)?;
    let (mut instances, _) = storage.load_with_groups()?;
    for inst in &mut instances {
        inst.source_profile = profile.to_string();
    }

    if args.message.trim().is_empty() {
        bail!("Message cannot be empty");
    }

    let inst = super::resolve_session(&args.identifier, &instances)?;
    let session_id = inst.id.clone();
    let session_title = inst.title.clone();
    let tool = inst.tool.clone();
    let is_structured = inst.is_structured();

    // Refuse before any revive; the terminal path rechecks under the lock right before sending.
    inst.ensure_startable()?;
    if !args.direct {
        if let Some(n) = post_to_queue(inst, &args)? {
            println!(
                "Queued #{n} for '{session_title}': it reads its For agent queue when its work can take input"
            );
            return Ok(());
        }
    }
    if is_structured {
        send_structured(&session_id, &session_title, &args.message, args.no_revive).await?;
        record_send(&session_id, &args.message);
        return Ok(());
    }

    if crate::session::automated_delivery::is_native_codex(inst) {
        let disposition = crate::session::automated_delivery::send(
            inst,
            &args.message,
            args.delivery_id.as_deref(),
        )
        .await?;
        record_send(&session_id, &args.message);
        println!("Native message {disposition} for '{session_title}'");
        return Ok(());
    }

    if !args.no_revive {
        if let Some(target) = instances.iter_mut().find(|i| i.id == session_id) {
            match target.ensure_pane_ready() {
                Ok(EnsureReadyOutcome::Respawned) => {
                    eprintln!("  (respawned dead pane before send)");
                }
                Ok(EnsureReadyOutcome::Started) => {
                    eprintln!("  (started stopped session before send)");
                }
                Ok(EnsureReadyOutcome::ResumeFailed { sid }) => {
                    bail!("Resume failed for sid {sid}; preserved for explicit retry")
                }
                Ok(EnsureReadyOutcome::AlreadyAlive) => {}
                Err(e) => bail!("{e}"),
            }
        }
    }

    let tmux_session = crate::tmux::Session::new(&session_id, &session_title)?;
    if !tmux_session.exists() {
        bail!(
            "Session is not running. Start it first with: aoe session start {}",
            args.identifier
        );
    }

    tmux_session.wait_until_ready(
        std::time::Duration::from_secs(5),
        crate::agents::ready_marker(&tool),
    );

    let target = instances
        .iter()
        .find(|i| i.id == session_id)
        .expect("resolved above");
    let sender = current_sender();
    if tool == "claude" {
        let root = send_queue::queue_root()?;
        if send_queue::channel_alive(&root, &session_id) {
            let item = Queued {
                message: args.message.clone(),
                sender,
                reply_to: None,
            };
            if send_queue::enqueue_in(&root, &session_id, &item)?.is_none() {
                println!("Already waiting for '{session_title}'");
                return Ok(());
            }
            println!("Sent message to '{session_title}' through its channel");
            return Ok(());
        }
        let input_lock = target.lock_for_input()?;
        let behind_others = !send_queue::pending_in(&root, &session_id).is_empty();
        if !behind_others && input_box(&tmux_session) == InputBox::Empty {
            type_message(
                &storage,
                target,
                &tmux_session,
                &args.message,
                sender.as_deref(),
            )?;
            println!("Sent message to '{}'", session_title);
            return Ok(());
        }
        drop(input_lock);
        let item = Queued {
            message: args.message.clone(),
            sender,
            reply_to: None,
        };
        let queued = send_queue::enqueue_in(&root, &session_id, &item)?;
        spawn_deliverer(profile, &session_id)?;
        if queued.is_none() {
            println!("Already waiting for '{session_title}'");
            return Ok(());
        }
        println!("Queued message for '{session_title}' until its input is empty");
        return Ok(());
    }

    let _input_lock = target.lock_for_input()?;
    type_message(
        &storage,
        target,
        &tmux_session,
        &args.message,
        sender.as_deref(),
    )?;
    println!("Sent message to '{}'", session_title);
    Ok(())
}

/// A message from one session to another goes to the reader's For agent queue
/// (docs/guides/session-for-agent.md, "`aoe send` between sessions"). `None`
/// when this message is delivered directly instead.
fn post_to_queue(reader: &crate::session::Instance, args: &SendArgs) -> Result<Option<u32>> {
    use crate::session::for_agent;
    let score = args.score.unwrap_or(for_agent::SEND_SCORE);
    let state = args.state.unwrap_or(SessionState::Info);
    anyhow::ensure!(state != SessionState::Done, "an item is `answer` or `info`");
    let sender = std::env::var(crate::tmux::env::AOE_INSTANCE_ID_KEY)
        .ok()
        .filter(|id| !id.is_empty())
        .or_else(current_sender);
    let switch = crate::session::config::Config::load()?
        .session
        .for_agent_send;
    if !for_agent::send_is_queued(sender.as_deref(), reader, score, switch) {
        return Ok(None);
    }
    let Some(sender) = sender else {
        return Ok(None);
    };
    let from = super::session_for_agent::everyone()?
        .into_iter()
        .find(|i| i.id == sender)
        .map_or_else(|| sender.clone(), |i| i.title);
    let (line, body) = for_agent::line_and_body(&args.message);
    let post = for_agent::Post {
        from_id: Some(sender),
        from,
        state,
        score,
        line,
        body,
    };
    let (n, _) =
        super::session_for_agent::deliver(&for_agent::root()?, reader, post, chrono::Utc::now())?;
    Ok(Some(n))
}

fn input_box(tmux_session: &crate::tmux::Session) -> InputBox {
    match tmux_session.capture_pane(0) {
        Ok(capture) => send_queue::claude_input_box(&capture),
        Err(_) => InputBox::NotFound,
    }
}

/// Type `message` into the pane and press Enter. The caller holds the
/// session's input lock.
fn type_message(
    storage: &Storage,
    target: &crate::session::Instance,
    tmux_session: &crate::tmux::Session,
    message: &str,
    sender: Option<&str>,
) -> Result<()> {
    let delay = crate::agents::send_keys_enter_delay(&target.tool);
    tmux_session.send_keys_with_delay(message, delay)?;

    let id_for_save = target.id.clone();
    if let Err(err) = storage.update(|instances, _groups| {
        if let Some(inst) = instances.iter_mut().find(|i| i.id == id_for_save) {
            inst.touch_after_input();
            inst.status = crate::session::Status::Running;
        }
        Ok(())
    }) {
        tracing::warn!(
            ?err,
            "send: failed to persist status remap after successful send"
        );
    }

    record_send_from(&target.id, sender, message);
    Ok(())
}

#[derive(Args)]
pub struct ConfirmChannelArgs {
    /// Session ID whose channel warning to confirm
    pub session_id: String,
}

#[derive(Args)]
pub struct DeliverQueuedArgs {
    /// Session ID whose queued messages to deliver
    session_id: String,
}

/// How long the input box must stay empty before a queued message is typed,
/// so a message never lands while the person pauses between words.
const EMPTY_FOR: std::time::Duration = std::time::Duration::from_secs(3);
const POLL: std::time::Duration = std::time::Duration::from_secs(1);

fn spawn_deliverer(profile: &str, session_id: &str) -> Result<()> {
    spawn_helper(profile, &["__deliver-queued", session_id])
}

/// Start `aoe <args>` detached from this process, its output dropped.
pub(crate) fn spawn_helper(profile: &str, args: &[&str]) -> Result<()> {
    let mut child = std::process::Command::new(std::env::current_exe()?);
    if !profile.is_empty() {
        child.args(["-p", profile]);
    }
    child
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            child.pre_exec(|| {
                nix::unistd::setsid().map_err(std::io::Error::other)?;
                Ok(())
            });
        }
    }
    child.spawn()?;
    Ok(())
}

/// Type a session's queued messages, oldest first, each once its input box
/// has been empty for [`EMPTY_FOR`]. Exits when the queue is empty or the
/// pane is gone; one runs per session.
pub fn deliver_queued(profile: &str, args: DeliverQueuedArgs) -> Result<()> {
    let id = args.session_id;
    let root = send_queue::queue_root()?;
    let Some(_deliverer) = send_queue::try_lock_deliverer(&root, &id)? else {
        return Ok(());
    };
    let storage = Storage::open_unwatched(profile)?;
    let mut watch = send_queue::InputWatch::new(&root.join(&id));
    let mut empty_since: Option<std::time::Instant> = None;
    loop {
        // A channel that started meanwhile delivers what is left.
        if send_queue::channel_alive(&root, &id) {
            return Ok(());
        }
        let Some(next) = send_queue::pending_in(&root, &id).into_iter().next() else {
            return Ok(());
        };
        let mut instances = storage.load()?;
        for inst in &mut instances {
            inst.source_profile = profile.to_string();
        }
        let Some(target) = instances.iter().find(|i| i.id == id) else {
            return Ok(());
        };
        let tmux_session = crate::tmux::Session::new(&target.id, &target.title)?;
        if !tmux_session.exists() {
            return Ok(());
        }
        let state = input_box(&tmux_session);
        watch.observe(&next, state, std::time::Instant::now());
        if state != InputBox::Empty {
            empty_since = None;
        } else if empty_since
            .get_or_insert_with(std::time::Instant::now)
            .elapsed()
            >= EMPTY_FOR
        {
            let _input_lock = target.lock_for_input()?;
            if input_box(&tmux_session) == InputBox::Empty {
                // A card answer may have arrived during the empty-box grace period.
                let Some(next) = send_queue::delivery_order(&root, &id).into_iter().next() else {
                    return Ok(());
                };
                let item = send_queue::read(&next)?;
                // Removed first: a message typed twice is worse than one lost
                // to a failed keystroke, which the error log still records.
                std::fs::remove_file(&next)?;
                type_message(
                    &storage,
                    target,
                    &tmux_session,
                    &item.message,
                    item.sender.as_deref(),
                )?;
            }
            empty_since = None;
        }
        std::thread::sleep(POLL);
    }
}

/// `aoe __channel`: the MCP server Claude Code starts with an aoe session. It
/// hands the session's queued messages to the agent as channel events, outside
/// the input box. Spec: docs/guides/send-queue.md, "Through the session's channel".
pub fn run_channel() -> Result<()> {
    use std::io::{BufRead, Write};
    use std::sync::{Arc, Mutex};
    let out = Arc::new(Mutex::new(std::io::stdout()));
    let write = |out: &Mutex<std::io::Stdout>, value: &serde_json::Value| {
        let mut out = out.lock().unwrap_or_else(|e| e.into_inner());
        let _ = writeln!(out, "{value}");
        let _ = out.flush();
    };
    let id = std::env::var(crate::tmux::env::AOE_INSTANCE_ID_KEY).ok();
    let root = send_queue::queue_root()?;
    // Outside an aoe session, or with another channel already serving it, this
    // one only answers Claude Code and delivers nothing.
    let lock = match &id {
        Some(id) => send_queue::try_lock_channel(&root, id).ok().flatten(),
        None => None,
    };
    if let (Some(id), Some(_)) = (id.clone(), lock.as_ref()) {
        let out = Arc::clone(&out);
        std::thread::spawn(move || loop {
            for path in send_queue::delivery_order(&root, &id) {
                let Ok(item) = send_queue::read(&path) else {
                    continue;
                };
                // Removed first, as the deliverer does: never handed over twice.
                if std::fs::remove_file(&path).is_err() {
                    continue;
                }
                write(&out, &send_queue::channel_event(&item));
                record_send_from(&id, item.sender.as_deref(), &item.message);
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        });
    }
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if let Some(reply) = send_queue::channel_reply(&line) {
            write(&out, &reply);
        }
    }
    drop(lock);
    Ok(())
}

/// `aoe __confirm-channel <id>`: answer Claude Code's development-channel
/// warning with its default once, for up to a minute after launch.
pub fn confirm_channel(profile: &str, session_id: &str) -> Result<()> {
    let storage = Storage::open_unwatched(profile)?;
    let Some(target) = storage.load()?.into_iter().find(|i| i.id == session_id) else {
        return Ok(());
    };
    let tmux_session = crate::tmux::Session::new(&target.id, &target.title)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    while std::time::Instant::now() < deadline {
        if let Ok(capture) = tmux_session.capture_pane(60) {
            if send_queue::is_channel_warning(&capture) {
                tmux_session.send_key_tokens(&[crate::agents::KeyToken::Named("Enter")])?;
                return Ok(());
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    Ok(())
}

const SEND_LOG_FILE: &str = "sends.log";

/// The send log is bookkeeping: the message already reached the agent, so a
/// write failure must not report a failed send.
fn record_send(session_id: &str, message: &str) {
    record_send_from(session_id, current_sender().as_deref(), message);
}

fn current_sender() -> Option<String> {
    super::session::current_aoe_session()
        .ok()
        .map(|(_, inst)| inst.id)
}

fn record_send_from(session_id: &str, sender: Option<&str>, message: &str) {
    let logged = crate::session::get_app_dir().and_then(|dir| {
        append_send_record(
            &dir.join(SEND_LOG_FILE),
            chrono::Utc::now(),
            session_id,
            sender,
            message,
        )
    });
    if let Err(err) = logged {
        tracing::warn!(?err, "send: failed to append to {SEND_LOG_FILE}");
    }
}

/// Append one JSON line recording a delivered send. Only a hash of the message
/// is kept, so the log can tell a person's typed prompt from an agent's send
/// without holding any content.
fn append_send_record(
    log: &Path,
    at: chrono::DateTime<chrono::Utc>,
    target: &str,
    sender: Option<&str>,
    message: &str,
) -> Result<()> {
    let sha256: String = Sha256::digest(message.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let record = serde_json::json!({
        "time": at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "target": target,
        "sender": sender,
        "sha256": sha256,
    });
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log)?;
    writeln!(file, "{record}")?;
    Ok(())
}

/// ACP/structured-view sessions have no tmux pane; delivering a message means
/// hitting the running daemon's prompt endpoint instead, the same path the
/// web composer's send button uses. `no_revive` is enforced by the daemon
/// itself (atomically, at admission), not checked here first, since a
/// separate client-side liveness probe would race the daemon's own decision.
async fn send_structured(
    session_id: &str,
    session_title: &str,
    message: &str,
    no_revive: bool,
) -> Result<()> {
    let endpoint = require_daemon().await?;
    let client = HttpClient::new(endpoint)?;
    let dispatch = client.prompt(session_id, message, no_revive).await?;
    let verb = match dispatch.disposition {
        PromptDispositionWire::Sent => "Sent",
        PromptDispositionWire::Steered => "Steered into",
        PromptDispositionWire::Queued => "Queued",
    };
    println!("{verb} message to '{session_title}'");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Instance;
    use serial_test::serial;

    #[test]
    fn send_log_keeps_time_target_sender_and_hash_but_never_the_text() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join(SEND_LOG_FILE);
        let at = chrono::DateTime::parse_from_rfc3339("2026-11-12T00:19:28Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        append_send_record(&log, at, "target-id", Some("sender-id"), "hello world").unwrap();
        append_send_record(&log, at, "target-id", None, "second secret").unwrap();

        let text = std::fs::read_to_string(&log).unwrap();
        let lines: Vec<serde_json::Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 2, "one appended line per send");
        assert_eq!(lines[0]["time"], "2026-11-12T00:19:28Z");
        assert_eq!(lines[0]["target"], "target-id");
        assert_eq!(lines[0]["sender"], "sender-id");
        assert_eq!(
            lines[0]["sha256"],
            "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
        );
        assert!(lines[1]["sender"].is_null(), "no aoe sender is null");
        assert!(!text.contains("hello") && !text.contains("secret"));
    }

    #[tokio::test]
    #[serial]
    async fn automated_codex_message_cannot_merge_a_human_draft_when_its_source_id_is_missing() {
        let temp = tempfile::tempdir().unwrap();
        let _app = crate::session::test_support::isolate_app_dir_at(temp.path());
        let profile = "draft-safe-codex";
        let mut instance = Instance::new("synthetic", "/tmp/synthetic");
        instance.tool = "codex".into();
        instance.agent_session_id = Some("11111111-1111-4111-8111-111111111111".into());
        let id = instance.id.clone();
        Storage::new_unwatched(profile)
            .unwrap()
            .update(|rows, _| {
                rows.push(instance.clone());
                Ok(())
            })
            .unwrap();
        let error = run(
            profile,
            SendArgs {
                identifier: id,
                message: "distinct instruction".into(),
                no_revive: true,
                delivery_id: None,
                score: None,
                state: None,
                direct: true,
            },
        )
        .await
        .unwrap_err();
        assert!(
            error.to_string().contains("stable delivery_id"),
            "{error:#}"
        );
        assert!(!instance.tmux_session().unwrap().exists());
        assert_eq!(
            Storage::new_unwatched(profile).unwrap().load().unwrap()[0].agent_session_id,
            instance.agent_session_id
        );
    }

    /// #4116: auto-revive refuses to start an archived or trashed session, terminal or structured.
    #[tokio::test]
    #[serial]
    async fn send_does_not_revive_archived_or_trashed_session() {
        let shelves: [(fn(&mut Instance), &str); 2] = [
            (Instance::archive, "session is archived; unarchive it first"),
            (Instance::trash, "session is in trash; restore it first"),
        ];
        for ((shelve, message), structured) in
            shelves.into_iter().flat_map(|d| [(d, false), (d, true)])
        {
            let temp = tempfile::tempdir().unwrap();
            let _home = crate::session::test_support::isolate_app_dir_at(temp.path());
            let profile = "send-blocked";
            let mut inst = Instance::new("shelved", "/tmp/x");
            if structured {
                inst.view = crate::session::View::Structured;
            }
            shelve(&mut inst);
            let id = inst.id.clone();
            Storage::new_unwatched(profile)
                .unwrap()
                .update(|rows, _| {
                    *rows = vec![inst.clone()];
                    Ok(())
                })
                .unwrap();

            let args = SendArgs {
                identifier: id.clone(),
                message: "hello".to_string(),
                no_revive: false,
                delivery_id: None,
                score: None,
                state: None,
                direct: true,
            };
            let err = run(profile, args).await.unwrap_err();
            assert_eq!(err.to_string(), message, "structured={structured}");
            let tmux = crate::tmux::Session::new(&id, &inst.title).unwrap();
            assert!(!tmux.exists());
        }
    }

    /// #4116: an archived session with a live pane (`archive --no-kill`) takes no input and
    /// stays archived, with or without `--no-revive`.
    #[tokio::test]
    #[serial]
    async fn send_refuses_a_live_archived_pane() {
        if crate::tmux::tmux_command().arg("-V").output().is_err() {
            eprintln!("tmux not available; skipping");
            return;
        }
        for no_revive in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let _home = crate::session::test_support::isolate_app_dir_at(temp.path());
            let profile = "send-live-archived";
            let mut inst = Instance::new("live-archived", "/tmp/x");
            inst.archive();
            let id = inst.id.clone();
            Storage::new_unwatched(profile)
                .unwrap()
                .update(|rows, _| {
                    *rows = vec![inst.clone()];
                    Ok(())
                })
                .unwrap();
            let pane = crate::tmux::Session::generate_name(&id, &inst.title);
            let created = crate::tmux::tmux_command()
                .args(["new-session", "-d", "-s", &pane, "sleep", "60"])
                .status();
            if !created.map(|s| s.success()).unwrap_or(false) {
                eprintln!("tmux new-session failed; skipping");
                return;
            }
            crate::tmux::refresh_session_cache();

            let args = SendArgs {
                identifier: id.clone(),
                message: "hello".to_string(),
                no_revive,
                delivery_id: None,
                score: None,
                state: None,
                direct: true,
            };
            let err = run(profile, args).await.unwrap_err();
            let stored = Storage::new_unwatched(profile).unwrap().load().unwrap();
            let _ = crate::tmux::tmux_command()
                .args(["kill-session", "-t", &pane])
                .output();
            assert_eq!(
                err.to_string(),
                "session is archived; unarchive it first",
                "no_revive={no_revive}"
            );
            assert!(stored[0].is_archived(), "no_revive={no_revive}");
        }
    }
}
