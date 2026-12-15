//! Messages `aoe send` holds back while the person has a draft in the target
//! session's input box. One file per message under
//! `<app_dir>/send-queue/<session id>/`, oldest first by name. A deliverer
//! (`aoe __deliver-queued`) types them once the box is empty.
//! Spec: docs/guides/send-queue.md.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

const DIR_NAME: &str = "send-queue";
const ENQUEUE_LOCK: &str = ".enqueue.lock";
const DELIVERER_LOCK: &str = ".deliverer.lock";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Queued {
    pub message: String,
    pub sender: Option<String>,
    /// The card's posting time distinguishes answers within one session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<chrono::DateTime<chrono::Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputBox {
    Empty,
    Draft,
    /// No input box on screen (a dialog, a menu, still booting).
    NotFound,
}

pub fn queue_root() -> Result<PathBuf> {
    Ok(super::get_app_dir()?.join(DIR_NAME))
}

fn session_dir(root: &Path, id: &str) -> Result<PathBuf> {
    super::validate_instance_id(id).context("invalid session id for the send queue")?;
    Ok(root.join(id))
}

/// Queue `item` for session `id`. `None` when an identical message already
/// waits there: a repeated request is kept once.
pub fn enqueue_in(root: &Path, id: &str, item: &Queued) -> Result<Option<PathBuf>> {
    let dir = session_dir(root, id)?;
    std::fs::create_dir_all(&dir)?;
    let _enqueue = super::storage::acquire_storage_flock(&dir, ENQUEUE_LOCK)?;
    let waiting = pending_in(root, id)
        .iter()
        .filter_map(|p| read(p).ok())
        .any(|q| q.reply_to == item.reply_to && q.message == item.message);
    if waiting {
        return Ok(None);
    }
    let nanos = chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default();
    let name = format!("{nanos:020}-{}.json", uuid::Uuid::new_v4().simple());
    let tmp = dir.join(format!(".{name}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec(item)?)?;
    let path = dir.join(name);
    std::fs::rename(&tmp, &path)?;
    Ok(Some(path))
}

fn is_message_file(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "json")
        && !path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with('.'))
}

/// Waiting messages of one session, oldest first.
pub fn pending_in(root: &Path, id: &str) -> Vec<PathBuf> {
    let Ok(dir) = session_dir(root, id) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| is_message_file(p))
        .collect();
    files.sort();
    files
}

/// A failed scan cannot authorize a new delivery. Unlike the dashboard,
/// callers deciding whether to enqueue need to distinguish errors from absence.
pub(crate) fn has_pending_prefix(root: &Path, id: &str, prefix: &str) -> Result<bool> {
    let dir = session_dir(root, id)?;
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    for entry in entries {
        let path = entry?.path();
        if is_message_file(&path) && read(&path)?.message.starts_with(prefix) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// How many messages wait per session, for the dashboard.
pub fn counts_in(root: &Path) -> HashMap<String, usize> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return HashMap::new();
    };
    entries
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_str()?.to_string();
            let n = pending_in(root, &id).len();
            (n > 0).then_some((id, n))
        })
        .collect()
}

pub fn counts() -> HashMap<String, usize> {
    queue_root().map(|r| counts_in(&r)).unwrap_or_default()
}

pub fn read(path: &Path) -> Result<Queued> {
    Ok(serde_json::from_slice(&std::fs::read(path)?)?)
}

/// Held for the deliverer's whole life, so one session has one deliverer.
pub(crate) fn try_lock_deliverer(
    root: &Path,
    id: &str,
) -> Result<Option<super::storage::StorageFlock>> {
    let dir = session_dir(root, id)?;
    std::fs::create_dir_all(&dir)?;
    super::storage::try_acquire_storage_flock(&dir, DELIVERER_LOCK)
}

/// Read Claude Code's input box from a pane capture taken with escapes
/// (`capture-pane -e`): the `❯` line between two `─` rules and every line
/// below it up to the closing rule. Text drawn dim is Claude's placeholder.
pub fn claude_input_box(capture: &str) -> InputBox {
    let lines: Vec<&str> = capture.lines().collect();
    let is_rule = |l: &str| {
        let t = strip_escapes(l, true);
        let t = t.trim();
        t.chars().count() >= 3 && t.chars().all(|c| c == '─')
    };
    let Some(start) = (1..lines.len())
        .rev()
        .find(|&i| strip_escapes(lines[i], true).starts_with('❯') && is_rule(lines[i - 1]))
    else {
        return InputBox::NotFound;
    };
    let Some(end) = (start + 1..lines.len()).find(|&i| is_rule(lines[i])) else {
        return InputBox::NotFound;
    };
    let first = strip_escapes(lines[start], false);
    let first = first.trim_start_matches('❯');
    let rest = lines[start + 1..end]
        .iter()
        .map(|l| strip_escapes(l, false));
    let has_text = std::iter::once(first.to_string())
        .chain(rest)
        .any(|t| t.chars().any(|c| !c.is_whitespace()));
    if has_text {
        InputBox::Draft
    } else {
        InputBox::Empty
    }
}

/// Visible text of one captured line. With `keep_dim` false, text drawn with
/// SGR 2 (dim) is dropped.
fn strip_escapes(line: &str, keep_dim: bool) -> String {
    let mut out = String::new();
    let mut dim = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            if keep_dim || !dim {
                out.push(c);
            }
            continue;
        }
        match chars.next() {
            Some('[') => {
                let mut params = String::new();
                for p in chars.by_ref() {
                    if ('\x40'..='\x7e').contains(&p) {
                        if p == 'm' {
                            for code in params.split(';') {
                                match code {
                                    "2" => dim = true,
                                    "" | "0" | "22" => dim = false,
                                    _ => {}
                                }
                            }
                        }
                        break;
                    }
                    params.push(p);
                }
            }
            Some(']') => {
                // OSC: up to BEL or ESC \.
                while let Some(p) = chars.next() {
                    if p == '\x07' {
                        break;
                    }
                    if p == '\x1b' {
                        chars.next();
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

const CHANNEL_LOCK: &str = ".channel.lock";

/// Held for the channel's whole life: while held, the session takes messages
/// through its channel, outside the input box. Spec: docs/guides/send-queue.md.
pub(crate) fn try_lock_channel(
    root: &Path,
    id: &str,
) -> Result<Option<super::storage::StorageFlock>> {
    let dir = session_dir(root, id)?;
    std::fs::create_dir_all(&dir)?;
    super::storage::try_acquire_storage_flock(&dir, CHANNEL_LOCK)
}

/// The flag that makes Claude Code load aoe's channel.
pub const CHANNEL_FLAG: &str = "--dangerously-load-development-channels";

/// Claude Code's launch warning for a development channel, with its default
/// "I am using this for local development" still selected: the one screen
/// aoe confirms on the session's behalf.
pub fn is_channel_warning(capture: &str) -> bool {
    // The pane is captured with its colours; the screen is matched on its text.
    let capture = crate::tmux::utils::strip_ansi(capture);
    capture.contains("Loading development channels")
        && capture.lines().any(|l| {
            let l = l.trim();
            l.starts_with('❯') && l.contains("1. I am using this for local development")
        })
}

/// Whether a channel is running for the session now.
pub fn channel_alive(root: &Path, id: &str) -> bool {
    matches!(try_lock_channel(root, id), Ok(None))
}

/// The channel's answer to one line from Claude Code: replies to requests,
/// nothing for notifications or anything it cannot read.
pub fn channel_reply(line: &str) -> Option<serde_json::Value> {
    let msg: serde_json::Value = serde_json::from_str(line).ok()?;
    let id = msg.get("id")?.clone();
    let method = msg.get("method")?.as_str()?;
    let result = match method {
        "initialize" => serde_json::json!({
            "protocolVersion": msg.pointer("/params/protocolVersion").cloned()
                .unwrap_or_else(|| serde_json::json!("2025-06-18")),
            "capabilities": { "experimental": { "claude/channel": {} } },
            "serverInfo": { "name": "aoe", "version": env!("CARGO_PKG_VERSION") },
            "instructions": "Messages from other aoe sessions and from the user's dashboard arrive as <channel source=\"aoe\">. Each is a message to you from its sender: act on it as you would on a prompt.",
        }),
        "tools/list" => serde_json::json!({ "tools": [] }),
        _ => serde_json::json!({}),
    };
    Some(serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

/// One queued message as the channel event Claude Code shows the agent.
pub fn channel_event(item: &Queued) -> serde_json::Value {
    let mut meta = serde_json::Map::new();
    if let Some(sender) = &item.sender {
        meta.insert("sender".into(), serde_json::json!(sender));
    }
    serde_json::json!({
        "jsonrpc": "2.0",
        "method": "notifications/claude/channel",
        "params": { "content": item.message, "meta": meta },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 15 Dec 2026: #2546's utility refresh, asked again every 30 minutes
    /// while unanswered, piled up as one copy per ask and was typed into the
    /// session every 5 s once its box emptied. A repeat is kept once.
    #[test]
    fn a_refresh_asked_again_while_unanswered_waits_once_not_once_per_ask() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let ask = Queued {
            message: "Utility refresh for task #2546.".into(),
            sender: None,
            reply_to: None,
        };
        assert!(enqueue_in(root, "sessiona", &ask).unwrap().is_some());
        for _ in 0..3 {
            assert!(
                enqueue_in(root, "sessiona", &ask).unwrap().is_none(),
                "repeat not queued"
            );
        }
        let other = Queued {
            message: "a different message".into(),
            sender: None,
            reply_to: None,
        };
        assert!(enqueue_in(root, "sessiona", &other).unwrap().is_some());
        assert!(
            enqueue_in(root, "sessionb", &ask).unwrap().is_some(),
            "per session"
        );
        assert_eq!(pending_in(root, "sessiona").len(), 2);
        // Once delivered, the same request may be queued again.
        std::fs::remove_file(&pending_in(root, "sessiona")[0]).unwrap();
        assert!(enqueue_in(root, "sessiona", &ask).unwrap().is_some());
    }

    #[test]
    fn separate_for_you_cards_keep_identical_waiting_replies() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path();
        let message = |second| Queued {
            message: "yes".into(),
            sender: None,
            reply_to: chrono::DateTime::from_timestamp(second, 0),
        };
        let request: Queued = serde_json::from_str(r#"{"message":"yes","sender":null}"#).unwrap();
        for (item, added) in [
            (request.clone(), true),
            (message(1), true),
            (message(1), false),
            (message(2), true),
            (request, false),
        ] {
            assert_eq!(enqueue_in(root, "owner", &item).unwrap().is_some(), added);
        }
        let queued = pending_in(root, "owner")
            .iter()
            .map(|path| read(path).unwrap().reply_to)
            .collect::<Vec<_>>();
        assert_eq!(queued, [None, message(1).reply_to, message(2).reply_to]);
    }

    const RULE: &str = "\x1b[38;5;244m────────────────────────────────────────\n";
    const FOOTER: &str =
        "\x1b[39m  \x1b[1m FABLE 5.2 \x1b[0m\n  bypass permissions on (shift+tab to cycle)\n";

    fn pane(box_lines: &str) -> String {
        format!(
            "● earlier reply\n\n❯ an old prompt in the transcript\n{RULE}{box_lines}{RULE}{FOOTER}"
        )
    }

    /// Viktor, 5 Dec 2026: another session's message got pasted into what he
    /// was typing and submitted it. A send must see his draft and wait.
    #[test]
    fn send_while_he_types_sees_his_draft_and_waits() {
        let cases = [
            ("\x1b[39m❯\u{a0}\n", InputBox::Empty),
            // Claude's dimmed placeholder is not a draft.
            (
                "\x1b[39m❯\u{a0}\x1b[2mTry \"fix typecheck errors\"\x1b[0m\n",
                InputBox::Empty,
            ),
            ("\x1b[39m❯\u{a0}hello my draft\n", InputBox::Draft),
            // A multi-line draft whose first line is blank still counts.
            ("\x1b[39m❯\u{a0}\n  second line\n", InputBox::Draft),
            (
                "\x1b[39m❯\u{a0}hello my draft\n  second line\n",
                InputBox::Draft,
            ),
        ];
        for (box_lines, expected) in cases {
            assert_eq!(
                claude_input_box(&pane(box_lines)),
                expected,
                "{box_lines:?}"
            );
        }
        // A dialog instead of the box: nothing to type into, so wait.
        let dialog =
            format!("{RULE} Accessing workspace:\n ❯ No, exit\n   Yes, I trust this folder\n");
        assert_eq!(claude_input_box(&dialog), InputBox::NotFound);
    }

    #[test]
    fn queue_keeps_messages_in_order_per_session_until_removed() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        for text in ["first", "second", "third"] {
            let item = Queued {
                message: text.into(),
                sender: Some("s1".into()),
                reply_to: None,
            };
            enqueue_in(root, "sessiona", &item).unwrap();
        }
        enqueue_in(
            root,
            "sessionb",
            &Queued {
                message: "other".into(),
                sender: None,
                reply_to: None,
            },
        )
        .unwrap();

        let a = pending_in(root, "sessiona");
        let texts: Vec<String> = a.iter().map(|p| read(p).unwrap().message).collect();
        assert_eq!(texts, ["first", "second", "third"]);
        assert_eq!(
            counts_in(root),
            HashMap::from([("sessiona".into(), 3), ("sessionb".into(), 1)])
        );

        std::fs::remove_file(&a[0]).unwrap();
        assert_eq!(
            read(&pending_in(root, "sessiona")[0]).unwrap().message,
            "second"
        );
        assert!(enqueue_in(
            root,
            "../escape",
            &Queued {
                message: "x".into(),
                sender: None,
                reply_to: None,
            }
        )
        .is_err());

        let lock = try_lock_deliverer(root, "sessiona").unwrap();
        assert!(lock.is_some());
        assert!(
            try_lock_deliverer(root, "sessiona").unwrap().is_none(),
            "one deliverer per session"
        );
        assert_eq!(
            counts_in(root)["sessiona"],
            2,
            "the lock file is not a message"
        );
    }

    #[test]
    fn the_channel_answers_claude_and_hands_over_each_message_outside_the_input_box() {
        let init = channel_reply(
            r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}"#,
        )
        .unwrap();
        assert_eq!(init["id"], 0);
        assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
        assert!(init["result"]["capabilities"]["experimental"]["claude/channel"].is_object());
        let tools = channel_reply(r#"{"jsonrpc":"2.0","id":"t","method":"tools/list"}"#).unwrap();
        assert_eq!(tools["result"]["tools"], serde_json::json!([]));
        // notifications and junk get no reply
        assert!(
            channel_reply(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).is_none()
        );
        assert!(channel_reply("not json").is_none());

        let event = channel_event(&Queued {
            message: "Build it".into(),
            sender: Some("d22a7a6ac3ae4cdb".into()),
            reply_to: None,
        });
        assert_eq!(event["method"], "notifications/claude/channel");
        assert_eq!(event["params"]["content"], "Build it");
        assert_eq!(event["params"]["meta"]["sender"], "d22a7a6ac3ae4cdb");

        let dir = tempfile::tempdir().unwrap();
        assert!(!channel_alive(dir.path(), "abc123"));
        let held = try_lock_channel(dir.path(), "abc123").unwrap();
        assert!(held.is_some());
        assert!(channel_alive(dir.path(), "abc123"));
        drop(held);
        assert!(!channel_alive(dir.path(), "abc123"));
    }

    #[test]
    fn only_the_channel_warning_with_its_default_selected_is_confirmed() {
        let warning = "  WARNING: Loading development channels\n  Channels: server:aoe\n  ❯ 1. I am using this for local development\n    2. Exit\n";
        let moved = warning
            .replace("❯ 1.", "  1.")
            .replace("    2. Exit", "  ❯ 2. Exit");
        // as captured from the pane on 7 Dec, with colour codes around the selection
        let coloured = warning.replace("❯ 1. I am", "\u{1b}[38;5;153m❯ 1. I am\u{1b}[39m");
        let cases = [
            (warning, true),
            (coloured.as_str(), true),
            (moved.as_str(), false),
            ("❯ 1. I am using this for local development", false),
            ("❯ my draft", false),
        ];
        for (capture, expected) in cases {
            assert_eq!(is_channel_warning(capture), expected, "{capture:?}");
        }
    }
}
