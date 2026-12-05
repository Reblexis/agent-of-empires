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
const DELIVERER_LOCK: &str = ".deliverer.lock";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Queued {
    pub message: String,
    pub sender: Option<String>,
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

pub fn enqueue_in(root: &Path, id: &str, item: &Queued) -> Result<PathBuf> {
    let dir = session_dir(root, id)?;
    std::fs::create_dir_all(&dir)?;
    let nanos = chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default();
    let name = format!("{nanos:020}-{}.json", uuid::Uuid::new_v4().simple());
    let tmp = dir.join(format!(".{name}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec(item)?)?;
    let path = dir.join(name);
    std::fs::rename(&tmp, &path)?;
    Ok(path)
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

#[cfg(test)]
mod tests {
    use super::*;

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
            };
            enqueue_in(root, "sessiona", &item).unwrap();
        }
        enqueue_in(
            root,
            "sessionb",
            &Queued {
                message: "other".into(),
                sender: None,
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
                sender: None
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
}
