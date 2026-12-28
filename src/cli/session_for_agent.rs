//! `aoe session for-agent`: post to another session's queue and read one's
//! own. Spec: docs/guides/session-for-agent.md.

use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use clap::Subcommand;

use crate::session::for_agent::{self, How, Post, Wake};
use crate::session::priority::SessionState;
use crate::session::{Instance, Storage};

#[derive(clap::Args)]
pub struct ForAgentArgs {
    /// Session ID or title whose queue to read. Defaults to `$AOE_INSTANCE_ID`.
    #[arg(long)]
    session: Option<String>,
    #[command(subcommand)]
    command: Option<ForAgentCommands>,
}

#[derive(Subcommand)]
enum ForAgentCommands {
    /// Post an item into another session's queue
    Add {
        /// The reader: session ID or title
        target: String,
        /// How soon the reader should look, 0 to 10
        #[arg(value_parser = clap::value_parser!(u8).range(0..=10))]
        score: u8,
        /// The item's line; it stands alone
        #[arg(required = true)]
        line: Vec<String>,
        /// `answer`: the reader must answer or act; `info`: nothing is needed
        #[arg(long, value_enum, default_value = "info")]
        state: SessionState,
        /// Markdown detail
        #[arg(long, conflicts_with = "body_file")]
        body: Option<String>,
        /// Markdown detail from a file, `-` for stdin
        #[arg(long)]
        body_file: Option<PathBuf>,
        /// A sender that is no session
        #[arg(long)]
        from: Option<String>,
    },
    /// Print one item whole, with its body
    Show { number: u32 },
    /// Handled: take items out of the queue
    Done {
        #[arg(required = true)]
        numbers: Vec<u32>,
    },
    /// Answer the sender and take the item out
    Reply {
        number: u32,
        #[arg(required = true)]
        text: Vec<String>,
    },
    /// Put back an item taken out by `done` or by the organizer
    Restore { number: u32 },
    #[command(name = "__wake", hide = true)]
    Wake { id: String },
    #[command(name = "__ring", hide = true)]
    Ring {
        id: String,
        at: chrono::DateTime<chrono::Utc>,
        line: String,
    },
    #[command(name = "__organize", hide = true)]
    Organize { id: String },
}

/// Every session of every profile, each knowing its profile.
pub(super) fn everyone() -> Result<Vec<Instance>> {
    let mut all = Vec::new();
    for profile in crate::session::list_profiles()? {
        let Ok(instances) = Storage::open_unwatched(&profile).and_then(|s| s.load()) else {
            continue;
        };
        all.extend(instances.into_iter().map(|mut inst| {
            inst.source_profile = profile.clone();
            inst
        }));
    }
    Ok(all)
}

fn one_line(words: &[String]) -> String {
    words
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn run(profile: &str, args: ForAgentArgs) -> Result<()> {
    let env_id = std::env::var(crate::tmux::env::AOE_INSTANCE_ID_KEY)
        .ok()
        .filter(|id| !id.is_empty());
    let root = for_agent::root()?;
    let now = chrono::Utc::now();
    let command = match args.command {
        Some(ForAgentCommands::Wake { id }) => return wake_after_turn(&id),
        Some(ForAgentCommands::Ring { id, at, line }) => {
            return ring(profile, &root, &id, at, &line)
        }
        Some(ForAgentCommands::Organize { id }) => return organize(&id),
        Some(ForAgentCommands::Add {
            target,
            score,
            line,
            state,
            body,
            body_file,
            from,
        }) => {
            anyhow::ensure!(state != SessionState::Done, "an item is `answer` or `info`");
            let everyone = everyone()?;
            let reader = super::resolve_session(&target, &everyone)?;
            let (from_id, from) = match (from, env_id.as_deref()) {
                (Some(name), _) => (None, name),
                (None, Some(id)) => (
                    Some(id.to_string()),
                    everyone
                        .iter()
                        .find(|i| i.id == id)
                        .map_or_else(|| id.to_string(), |i| i.title.clone()),
                ),
                (None, None) => bail!("no sender: run inside an aoe session or pass --from"),
            };
            anyhow::ensure!(
                from_id.as_deref() != Some(reader.id.as_str()),
                "a session cannot post to itself"
            );
            let body = match body_file {
                Some(path) if path.as_os_str() == "-" => {
                    let mut text = String::new();
                    std::io::Read::read_to_string(&mut std::io::stdin(), &mut text)?;
                    Some(text)
                }
                Some(path) => Some(
                    std::fs::read_to_string(&path)
                        .with_context(|| format!("cannot read {}", path.display()))?,
                ),
                None => body,
            };
            let post = Post {
                from_id,
                from,
                state,
                score,
                line: one_line(&line),
                body,
            };
            let (n, added) = deliver(&root, reader, post, now)?;
            if added {
                println!("Added #{n} to the For agent queue of '{}'", reader.title);
            } else {
                println!(
                    "An open item of yours already says this (#{n}) in the queue of '{}'; it took the new score",
                    reader.title
                );
            }
            return Ok(());
        }
        other => other,
    };
    let (_, id) =
        super::session_priority::resolve_home(profile, args.session.as_deref(), env_id.as_deref())?;
    match command {
        Some(ForAgentCommands::Show { number }) => {
            let queue = for_agent::update_in(&root, &id, |q| {
                q.show(number)?;
                q.opened();
                anyhow::Ok(q.clone())
            })??;
            let item = queue.show(number)?;
            println!("#{} from {}: {}", item.n, item.from, item.line);
            if let Some(body) = &item.body {
                println!("\n{body}");
            }
            return Ok(());
        }
        Some(ForAgentCommands::Done { numbers }) => {
            for item in for_agent::update_in(&root, &id, |q| q.close(&numbers, How::Done, now))?? {
                println!("Done, out of the queue: {}", item.line);
            }
        }
        Some(ForAgentCommands::Reply { number, text }) => {
            let everyone = everyone()?;
            let queue = for_agent::load_in(&root, &id)?;
            let item = queue.show(number)?;
            let sender = item
                .from_id
                .as_deref()
                .and_then(|from| everyone.iter().find(|i| i.id == from))
                .with_context(|| format!("'{}' is no session; nothing to reply to", item.from))?;
            let post = Post {
                from_id: Some(id.clone()),
                from: everyone
                    .iter()
                    .find(|i| i.id == id)
                    .map_or_else(|| id.clone(), |i| i.title.clone()),
                state: SessionState::Info,
                score: item.score,
                line: format!("Re \"{}\": {}", item.line, one_line(&text)),
                body: None,
            };
            deliver(&root, sender, post, now)?;
            for_agent::update_in(&root, &id, |q| q.close(&[number], How::Answered, now))??;
            println!(
                "Replied to '{}'; #{number} is out of the queue",
                sender.title
            );
        }
        Some(ForAgentCommands::Restore { number }) => {
            let line = for_agent::update_in(&root, &id, |q| q.restore(number))??;
            println!("Restored: {line}");
        }
        None => {}
        Some(
            ForAgentCommands::Add { .. }
            | ForAgentCommands::Wake { .. }
            | ForAgentCommands::Ring { .. }
            | ForAgentCommands::Organize { .. },
        ) => unreachable!(),
    }
    println!("{}", read(&root, &id, now)?);
    Ok(())
}

/// The reader lists its queue: the listing, with every item read from now
/// on. Starts the organizer when the reader's work moved on since its last run.
pub fn read(
    root: &std::path::Path,
    id: &str,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<String> {
    let (listing, queue) = for_agent::update_in(root, id, |q| {
        let listing = q.listing();
        q.mark_read(now);
        (listing, q.clone())
    })?;
    if queue.open().count() >= 2 {
        if let Some(reader) = everyone()?.into_iter().find(|i| i.id == id) {
            if queue.wants_organizing(reader.run_started_at) {
                start_organizer(&reader);
            }
        }
    }
    Ok(listing)
}

/// Put `post` in `reader`'s queue, wake the reader as its state asks, and
/// start the organizer.
pub(super) fn deliver(
    root: &std::path::Path,
    reader: &Instance,
    post: Post,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<(u32, bool)> {
    let score = post.score;
    let (out, queue) = for_agent::update_in(root, &reader.id, |q| (q.add(post, now), q.clone()))?;
    match for_agent::wake_for(reader, score) {
        Wake::Never => {}
        Wake::Now => wake(root, reader)?,
        Wake::AfterTurn => helper(reader, "__wake"),
    }
    if queue.wants_organizing(reader.run_started_at) {
        start_organizer(reader);
    }
    Ok(out)
}

fn helper(reader: &Instance, job: &str) {
    let started = super::send::spawn_helper(
        &reader.source_profile,
        &["session", "for-agent", job, &reader.id],
    );
    if let Err(e) = started {
        tracing::warn!(target: "session.for_agent", "{job} not started: {e:#}");
    }
}

fn start_organizer(reader: &Instance) {
    let on = crate::session::config::Config::load()
        .map(|c| c.session.for_agent_organizer)
        .unwrap_or(true);
    if on {
        helper(reader, "__organize");
    }
}

/// Send the reader its one wake line, if one is due.
fn wake(root: &std::path::Path, reader: &Instance) -> Result<()> {
    let now = chrono::Utc::now();
    let line = for_agent::update_in(root, &reader.id, |q| {
        let line = q.wake_line();
        if line.is_some() {
            q.woken_at = Some(now);
        }
        line
    })?;
    if let Some(line) = line {
        super::send::spawn_helper(
            &reader.source_profile,
            &[
                "session",
                "for-agent",
                "__ring",
                &reader.id,
                &now.to_rfc3339(),
                "--",
                &line,
            ],
        )?;
    }
    Ok(())
}

/// Deliver the wake line of `at`; one that does not arrive counts as not sent.
fn ring(
    profile: &str,
    root: &std::path::Path,
    id: &str,
    at: chrono::DateTime<chrono::Utc>,
    line: &str,
) -> Result<()> {
    let mut send = std::process::Command::new(std::env::current_exe()?);
    if !profile.is_empty() {
        send.args(["-p", profile]);
    }
    let sent = send
        // `--direct`: without it the wake line would itself be queued.
        .args(["send", "--no-revive", "--direct", "--delivery-id"])
        .arg(format!("for-agent-{id}-{}", at.timestamp()))
        .args(["--", id, line])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    if !sent.is_ok_and(|status| status.success()) {
        for_agent::update_in(root, id, |q| q.wake_failed(at))?;
    }
    Ok(())
}

/// Wait for a running reader's turn to end, then wake it if items are still
/// unread. One runs per queue.
fn wake_after_turn(id: &str) -> Result<()> {
    const POLL: std::time::Duration = std::time::Duration::from_secs(2);
    const GIVE_UP: std::time::Duration = std::time::Duration::from_secs(12 * 3600);
    let root = for_agent::root()?;
    let Some(_lock) = for_agent::try_lock_helper(&root, id, "wake")? else {
        return Ok(());
    };
    let started = std::time::Instant::now();
    let mut idle_checks = 0;
    while started.elapsed() < GIVE_UP {
        std::thread::sleep(POLL);
        if for_agent::load_in(&root, id)?.wake_line().is_none() {
            return Ok(());
        }
        let Some(reader) = everyone()?.into_iter().find(|i| i.id == id) else {
            return Ok(());
        };
        match for_agent::wake_for(&reader, 0) {
            Wake::Never => return Ok(()),
            Wake::AfterTurn => idle_checks = 0,
            // Two checks in a row: the turn-ending priority call has had its read.
            Wake::Now if idle_checks == 0 => idle_checks = 1,
            Wake::Now => return wake(&root, &reader),
        }
    }
    Ok(())
}

/// One organizer run for the queue of `id`. Spec: "The organizer".
fn organize(id: &str) -> Result<()> {
    let root = for_agent::root()?;
    let Some(_lock) = for_agent::try_lock_helper(&root, id, "organize")? else {
        return Ok(());
    };
    std::thread::sleep(for_agent::ORGANIZE_DELAY);
    std::thread::sleep(for_agent::load_in(&root, id)?.organize_wait(chrono::Utc::now()));
    let Some(reader) = everyone()?.into_iter().find(|i| i.id == id) else {
        return Ok(());
    };
    let queue = for_agent::load_in(&root, id)?;
    if !queue.wants_organizing(reader.run_started_at) {
        return Ok(());
    }
    let conversation = crate::session::reading::transcript_of(&reader)
        .map(|path| crate::session::reading::read_tail(&reader.tool, &path, 6))
        .map(|reading| {
            let text = reading
                .messages
                .iter()
                .map(|m| m.text.as_str())
                .collect::<Vec<_>>()
                .join("\n\n");
            let skip = text.chars().count().saturating_sub(3000);
            text.chars().skip(skip).collect::<String>()
        })
        .unwrap_or_default();
    let now = chrono::Utc::now();
    let prompt = queue.organizer_prompt(&reader.title, reader.task, &conversation, now);
    let command = crate::session::config::Config::load()?
        .session
        .for_agent_organizer_command;
    let answer = run_organizer(&command, &prompt)?;
    let applied = for_agent::update_in(&root, id, |q| q.organize(&answer, chrono::Utc::now()))?;
    if let Err(e) = &applied {
        tracing::warn!(target: "session.for_agent", "organizer answer for {id} refused: {e:#}");
    }
    applied
}

/// Run the organizer command outside any session, the prompt on stdin.
fn run_organizer(command: &str, prompt: &str) -> Result<String> {
    use std::io::Write;
    use std::process::Stdio;
    let dir = tempfile::tempdir()?;
    let mut child = std::process::Command::new("sh")
        .args(["-c", command])
        .current_dir(dir.path())
        .env_remove(crate::tmux::env::AOE_INSTANCE_ID_KEY)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .with_context(|| format!("cannot start the organizer: {command}"))?;
    child
        .stdin
        .take()
        .context("organizer stdin")?
        .write_all(prompt.as_bytes())?;
    let out = child.wait_with_output()?;
    anyhow::ensure!(
        out.status.success(),
        "the organizer exited with {}",
        out.status
    );
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}
