//! Everything said to a session's agent, read from its transcript.
//! Contract: docs/guides/agent-input.md.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const DEFAULT_INPUTS: usize = 200;
pub const MAX_INPUTS: usize = 2000;
const CHUNK_BYTES: u64 = 2 * 1024 * 1024;
/// One input's text is cut here; instructions files run to tens of KB, a
/// pasted log can run to megabytes.
const MAX_TEXT_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Person,
    Send,
    Hook,
    Reminder,
    Notification,
    Scheduled,
    Harness,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Input {
    pub offset: u64,
    pub timestamp: Option<i64>,
    pub source: Source,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender: Option<String>,
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

/// The `aoe send` messages delivered to `target`, by SHA-256 of their text,
/// to the sending session (`None` when sent outside a session).
pub fn sends_to(send_log: &str, target: &str) -> HashMap<String, Option<String>> {
    send_log
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|r| r["target"] == target)
        .filter_map(|r| {
            Some((
                r["sha256"].as_str()?.to_owned(),
                r["sender"].as_str().map(str::to_owned),
            ))
        })
        .collect()
}

fn sha(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `Some(sender)` when an `aoe send` delivered this prompt.
fn sent_by(sends: &HashMap<String, Option<String>>, text: &str) -> Option<Option<String>> {
    let trimmed = text.trim();
    [text.to_owned(), trimmed.to_owned(), format!("{trimmed}\n")]
        .iter()
        .find_map(|t| sends.get(&sha(t)).cloned())
}

/// A prompt: `send` when the send log knows it, else typed by a person.
fn prompt(
    sends: &HashMap<String, Option<String>>,
    text: &str,
    label: Option<&str>,
) -> (Source, Option<String>, Option<String>) {
    match sent_by(sends, text) {
        Some(sender) => (Source::Send, None, sender),
        None => (Source::Person, label.map(str::to_owned), None),
    }
}

type Found = (Source, Option<String>, Option<String>, String);

/// The text of a list of content blocks, an image as `[image]`.
fn content_text(items: &[Value]) -> String {
    items
        .iter()
        .filter_map(|i| match i["type"].as_str() {
            Some("text") => i["text"].as_str().map(str::to_owned),
            Some("image") => Some("[image]".to_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn claude_inputs(entry: &Value, sends: &HashMap<String, Option<String>>) -> Vec<Found> {
    if entry["isSidechain"] == true {
        return Vec::new();
    }
    match entry["type"].as_str() {
        Some("attachment") => {
            let att = &entry["attachment"];
            let kind = att["type"].as_str().unwrap_or_default();
            if kind == "queued_command" {
                let text = match &att["prompt"] {
                    Value::String(s) => s.clone(),
                    Value::Array(items) => content_text(items),
                    _ => return Vec::new(),
                };
                if text.trim().is_empty() {
                    return Vec::new();
                }
                if att["commandMode"] == "task-notification" {
                    return vec![(Source::Notification, None, None, text)];
                }
                let (source, label, sender) = prompt(sends, &text, Some("queued"));
                return vec![(source, label, sender, text)];
            }
            let Some(rendered) = entry["rendered"].as_array() else {
                return Vec::new();
            };
            let text = rendered
                .iter()
                .filter_map(|r| r["content"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            if text.trim().is_empty() {
                return Vec::new();
            }
            let (source, label) = if kind.starts_with("hook") {
                (
                    Source::Hook,
                    att["hookName"]
                        .as_str()
                        .or_else(|| att["hookEvent"].as_str())
                        .unwrap_or(kind),
                )
            } else {
                (Source::Reminder, kind)
            };
            vec![(source, Some(label.to_owned()), None, text)]
        }
        Some("user") => {
            let content = &entry["message"]["content"];
            let text = match content {
                Value::String(s) => s.clone(),
                Value::Array(items) => {
                    if items.iter().all(|i| i["type"] == "tool_result") {
                        return Vec::new();
                    }
                    content_text(items)
                }
                _ => return Vec::new(),
            };
            if text.trim().is_empty() {
                return Vec::new();
            }
            let origin = entry["origin"]["kind"].as_str();
            let (source, label, sender) = match origin {
                Some("human") => prompt(sends, &text, entry["promptSource"].as_str()),
                Some("task-notification") => (Source::Notification, None, None),
                Some(other) => (Source::Harness, Some(other.to_owned()), None),
                None if entry["isMeta"] == true && entry["promptSource"] == "system" => {
                    (Source::Scheduled, None, None)
                }
                None if entry["isMeta"] == true => (Source::Harness, None, None),
                None if text.starts_with("This session is being continued") => {
                    (Source::Harness, Some("summary".to_owned()), None)
                }
                // Older transcripts record no origin on a typed prompt.
                None => prompt(sends, &text, None),
            };
            vec![(source, label, sender, text)]
        }
        _ => Vec::new(),
    }
}

/// The tag or heading a Codex harness message opens with.
fn codex_harness_label(text: &str) -> Option<String> {
    let t = text.trim_start();
    if t.starts_with("# AGENTS.md instructions") {
        return Some("AGENTS.md".to_owned());
    }
    let tag = t.strip_prefix('<')?;
    let end = tag.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))?;
    (end > 0).then(|| tag[..end].to_owned())
}

fn codex_inputs(entry: &Value, sends: &HashMap<String, Option<String>>) -> Vec<Found> {
    let payload = &entry["payload"];
    if entry["type"] != "response_item" || payload["type"] != "message" {
        return Vec::new();
    }
    let role = payload["role"].as_str().unwrap_or_default();
    if role != "user" && role != "developer" {
        return Vec::new();
    }
    payload["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|i| i["text"].as_str())
        .filter(|t| !t.trim().is_empty())
        .map(|text| {
            let (source, label, sender) = if role == "developer" {
                (Source::Harness, Some("developer".to_owned()), None)
            } else if let Some(label) = codex_harness_label(text) {
                (Source::Harness, Some(label), None)
            } else {
                prompt(sends, text, None)
            };
            (source, label, sender, text.to_owned())
        })
        .collect()
}

/// The inputs in one transcript line, in the order the agent received them.
pub fn line_inputs(
    tool: &str,
    entry: &Value,
    sends: &HashMap<String, Option<String>>,
) -> Vec<Found> {
    match tool {
        "claude" => claude_inputs(entry, sends),
        "codex" => codex_inputs(entry, sends),
        _ => Vec::new(),
    }
}

fn cut(mut text: String) -> (String, bool) {
    if text.len() <= MAX_TEXT_BYTES {
        return (text, false);
    }
    let mut end = MAX_TEXT_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    (text, true)
}

/// The last `count` inputs of the transcript at `path`, oldest first, and
/// whether earlier ones exist. Read backwards in pieces: tool output between
/// inputs can run to many megabytes.
pub fn read_inputs(
    tool: &str,
    path: &Path,
    count: usize,
    sends: &HashMap<String, Option<String>>,
) -> (Vec<Input>, bool) {
    let count = count.clamp(1, MAX_INPUTS);
    let Ok(mut file) = std::fs::File::open(path) else {
        return (Vec::new(), false);
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut found: Vec<Input> = Vec::new();
    let mut carry: Vec<u8> = Vec::new();
    let mut end = len;
    while end > 0 && found.len() <= count {
        let start = end.saturating_sub(CHUNK_BYTES);
        let mut piece = vec![0; (end - start) as usize];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut piece).is_err() {
            return (Vec::new(), false);
        }
        piece.extend_from_slice(&carry);
        let first = if start == 0 {
            0
        } else {
            match piece.iter().position(|&b| b == b'\n') {
                Some(i) => i + 1,
                None => {
                    carry = piece;
                    end = start;
                    continue;
                }
            }
        };
        let mut offset = start + piece.len() as u64;
        for line in piece[first..].split_inclusive(|b| *b == b'\n').rev() {
            offset -= line.len() as u64;
            let Ok(entry) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            let timestamp = entry["timestamp"]
                .as_str()
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                .map(|t| t.timestamp_millis());
            for (source, label, sender, text) in line_inputs(tool, &entry, sends).into_iter().rev()
            {
                let (text, truncated) = cut(text);
                found.push(Input {
                    offset,
                    timestamp,
                    source,
                    label,
                    sender,
                    text,
                    truncated,
                });
            }
            if found.len() > count {
                break;
            }
        }
        carry = piece[..first].to_vec();
        end = start;
    }
    let more = found.len() > count;
    found.truncate(count);
    found.reverse();
    (found, more)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sources(
        tool: &str,
        lines: &[Value],
        sends: &HashMap<String, Option<String>>,
    ) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        let body: String = lines.iter().map(|l| format!("{l}\n")).collect();
        std::fs::write(&path, body).unwrap();
        let (inputs, _) = read_inputs(tool, &path, 100, sends);
        inputs
            .iter()
            .map(|i| {
                format!(
                    "{:?}|{}|{}|{}",
                    i.source,
                    i.label.as_deref().unwrap_or(""),
                    i.sender.as_deref().unwrap_or(""),
                    i.text
                )
            })
            .collect()
    }

    /// Viktor, 15 Dec: "id like to see whawt is beinig said to agent in some tab".
    #[test]
    fn every_claude_input_shows_in_order_with_who_said_it() {
        let mut sends = HashMap::new();
        sends.insert(sha("do the task"), Some("block".to_owned()));
        sends.insert(sha("from a shell\n"), None);
        let lines = [
            // Session start: a reminder the agent saw, and one it did not.
            json!({"type":"attachment","attachment":{"type":"date"},"rendered":[{"content":"<system-reminder>Today is 15 Dec</system-reminder>"}]}),
            json!({"type":"attachment","attachment":{"type":"credential_org"}}),
            json!({"type":"user","origin":{"kind":"human"},"promptSource":"typed","message":{"content":"do the task"}}),
            // The agent's own tool output is not an input.
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"ls output"}]}}),
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"on it"}]}}),
            json!({"type":"user","origin":{"kind":"human"},"promptSource":"typed","message":{"content":"looks good"}}),
            json!({"type":"attachment","attachment":{"type":"queued_command","prompt":"from a shell"}}),
            json!({"type":"attachment","attachment":{"type":"queued_command","prompt":"also this"}}),
            // A background task finishing while the agent is busy is queued too, but nobody typed it.
            json!({"type":"attachment","attachment":{"type":"queued_command","commandMode":"task-notification","prompt":"<task-notification>tests done</task-notification>"}}),
            json!({"type":"attachment","attachment":{"type":"queued_command","commandMode":"prompt","prompt":[{"type":"text","text":"see this"},{"type":"image"}]}}),
            json!({"type":"attachment","attachment":{"type":"hook_blocking_error","hookName":"PreToolUse:Bash"},"rendered":[{"content":"blocked: use flock"}]}),
            json!({"type":"attachment","attachment":{"type":"hook_success","hookName":"Stop"}}),
            json!({"type":"user","origin":{"kind":"task-notification"},"message":{"content":"<task-notification>build done</task-notification>"}}),
            json!({"type":"user","isMeta":true,"promptSource":"system","message":{"content":"wake up and check CI"}}),
            json!({"type":"user","isMeta":true,"message":{"content":[{"type":"text","text":"Base directory for this skill: x"}]}}),
            json!({"type":"user","message":{"content":"This session is being continued from a previous conversation."}}),
            // A sub-agent's traffic stays out.
            json!({"type":"user","isSidechain":true,"origin":{"kind":"human"},"message":{"content":"sub prompt"}}),
        ];
        assert_eq!(
            sources("claude", &lines, &sends),
            vec![
                "Reminder|date||<system-reminder>Today is 15 Dec</system-reminder>",
                "Send||block|do the task",
                "Person|typed||looks good",
                "Send|||from a shell",
                "Person|queued||also this",
                "Notification|||<task-notification>tests done</task-notification>",
                "Person|queued||see this\n\n[image]",
                "Hook|PreToolUse:Bash||blocked: use flock",
                "Notification|||<task-notification>build done</task-notification>",
                "Scheduled|||wake up and check CI",
                "Harness|||Base directory for this skill: x",
                "Harness|summary||This session is being continued from a previous conversation.",
            ]
        );
    }

    #[test]
    fn every_codex_input_shows_with_harness_text_labelled() {
        let mut sends = HashMap::new();
        sends.insert(sha("Lead says: ship it"), Some("lead".to_owned()));
        let msg = |role: &str, texts: &[&str]| {
            json!({"type":"response_item","payload":{"type":"message","role":role,
                "content": texts.iter().map(|t| json!({"type":"input_text","text":t})).collect::<Vec<_>>()}})
        };
        let lines = [
            msg("developer", &["You are Codex"]),
            msg(
                "user",
                &[
                    "# AGENTS.md instructions for /x",
                    "<environment_context>cwd</environment_context>",
                ],
            ),
            msg("user", &["fix the bug"]),
            msg("assistant", &["done"]),
            msg("user", &["Lead says: ship it"]),
        ];
        assert_eq!(
            sources("codex", &lines, &sends),
            vec![
                "Harness|developer||You are Codex",
                "Harness|AGENTS.md||# AGENTS.md instructions for /x",
                "Harness|environment_context||<environment_context>cwd</environment_context>",
                "Person|||fix the bug",
                "Send||lead|Lead says: ship it",
            ]
        );
    }

    #[test]
    fn the_last_inputs_are_read_backwards_across_pieces() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        // Tool output larger than one piece sits between the prompts.
        let big = "x".repeat(CHUNK_BYTES as usize + 10);
        let mut body = String::new();
        for i in 0..5 {
            body.push_str(&format!(
                "{}\n{}\n",
                json!({"type":"user","origin":{"kind":"human"},"message":{"content":format!("p{i}")}}),
                json!({"type":"user","message":{"content":[{"type":"tool_result","content":big}]}})
            ));
        }
        std::fs::write(&path, body).unwrap();
        let (inputs, more) = read_inputs("claude", &path, 3, &HashMap::new());
        let texts: Vec<_> = inputs.iter().map(|i| i.text.as_str()).collect();
        assert_eq!(texts, ["p2", "p3", "p4"]);
        assert!(more);
        assert!(inputs.windows(2).all(|w| w[0].offset < w[1].offset));
    }

    #[test]
    fn sends_are_read_for_the_target_only() {
        let log = r#"{"time":"t","target":"a","sender":"b","sha256":"h1"}
{"time":"t","target":"c","sender":"b","sha256":"h2"}
{"time":"t","target":"a","sender":null,"sha256":"h3"}
not json"#;
        let sends = sends_to(log, "a");
        assert_eq!(sends.get("h1"), Some(&Some("b".to_owned())));
        assert_eq!(sends.get("h3"), Some(&None));
        assert!(!sends.contains_key("h2"));
    }
}
