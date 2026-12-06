//! The conversation as text, for the phone's Read view: the last messages of
//! an agent's own transcript. Spec: docs/guides/web/terminal.md, "Read view".

use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde::Serialize;
use serde_json::Value;

/// At most this many messages are returned, the newest last.
pub const MAX_MESSAGES: usize = 60;
/// Only the end of a transcript is read; a long session's file runs to many megabytes.
const TAIL_BYTES: u64 = 3 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Message {
    pub role: Role,
    pub text: String,
}

/// The last messages of the transcript at `path`, written by `tool`
/// (`claude` or `codex`). An unreadable file gives none.
pub fn read_tail(tool: &str, path: &Path) -> Vec<Message> {
    let Ok(mut file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(TAIL_BYTES);
    let mut bytes = Vec::new();
    if file.seek(SeekFrom::Start(start)).is_err() || file.read_to_end(&mut bytes).is_err() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    // A tail that starts mid-file starts mid-line: drop the partial first line.
    let body = if start > 0 {
        text.split_once('\n').map_or("", |(_, rest)| rest)
    } else {
        &text
    };
    messages(tool, body)
}

/// The messages in transcript lines, newest last, capped at [`MAX_MESSAGES`].
pub fn messages(tool: &str, jsonl: &str) -> Vec<Message> {
    let mut out: Vec<Message> = jsonl
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter_map(|entry| match tool {
            "claude" => claude_message(&entry),
            "codex" => codex_message(&entry),
            _ => None,
        })
        .collect();
    if out.len() > MAX_MESSAGES {
        out.drain(..out.len() - MAX_MESSAGES);
    }
    out
}

/// The messages written in `[from_ms, to_ms)`, with when each was written
/// (ms since the epoch), oldest first. Only lines that name a UTC day in
/// `days` (`YYYY-MM-DD`) are parsed, so a long transcript reads fast.
pub fn timed_messages(
    tool: &str,
    jsonl: &str,
    days: &[String],
    from_ms: i64,
    to_ms: i64,
) -> Vec<(i64, Message)> {
    let mut out: Vec<(i64, Message)> = jsonl
        .lines()
        .filter(|line| days.iter().any(|d| line.contains(d.as_str())))
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter_map(|entry| {
            let at = entry
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())?
                .timestamp_millis();
            if at < from_ms || at >= to_ms {
                return None;
            }
            let message = match tool {
                "claude" => claude_message(&entry),
                "codex" => codex_message(&entry),
                _ => None,
            }?;
            Some((at, message))
        })
        .collect();
    out.sort_by_key(|(at, _)| *at);
    out
}

/// A message pasted into the agent is wrapped in `<pasted_content>`; it is
/// the person's text all the same.
fn unwrap_pasted(text: &str) -> &str {
    let t = text.trim();
    if !t.starts_with("<pasted_content") {
        return text;
    }
    let Some(open_end) = t.find('>') else {
        return text;
    };
    match t.rfind("</pasted_content") {
        Some(close) if close > open_end => t[open_end + 1..close].trim(),
        _ => text,
    }
}

/// What the user typed is plain text; a line the harness wrote for the agent
/// (a reminder, a task notification, a command echo, injected instructions)
/// starts with a tag or a known heading and is not part of the conversation.
fn is_harness_text(text: &str) -> bool {
    let text = text.trim_start();
    text.starts_with('<')
        || text.starts_with("# AGENTS.md instructions")
        || text.starts_with("Caveat: The messages below")
}

fn message(role: Role, parts: Vec<&str>) -> Option<Message> {
    let text = parts.join("\n\n").trim().to_string();
    (!text.is_empty()).then_some(Message { role, text })
}

fn claude_message(entry: &Value) -> Option<Message> {
    if entry.get("isSidechain").and_then(Value::as_bool) == Some(true)
        || entry.get("isMeta").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    // A prompt typed or sent while the agent was busy is absorbed mid-turn
    // and recorded only as this attachment.
    if entry.get("type").and_then(Value::as_str) == Some("attachment") {
        let att = entry.get("attachment")?;
        let queued = att.get("type").and_then(Value::as_str) == Some("queued_command")
            && att.get("commandMode").and_then(Value::as_str) == Some("prompt");
        let prompt = unwrap_pasted(att.get("prompt").and_then(Value::as_str)?);
        if !queued || is_harness_text(prompt) {
            return None;
        }
        return message(Role::User, vec![prompt]);
    }
    let content = entry.get("message")?.get("content")?;
    let texts = |kind: &str| -> Vec<&str> {
        match content {
            Value::String(s) => vec![s.as_str()],
            Value::Array(items) => items
                .iter()
                .filter(|i| i.get("type").and_then(Value::as_str) == Some(kind))
                .filter_map(|i| i.get("text").and_then(Value::as_str))
                .collect(),
            _ => Vec::new(),
        }
    };
    match entry.get("type").and_then(Value::as_str)? {
        "assistant" => message(Role::Assistant, texts("text")),
        "user" => {
            let parts: Vec<&str> = texts("text")
                .into_iter()
                .map(unwrap_pasted)
                .filter(|t| !is_harness_text(t))
                .collect();
            message(Role::User, parts)
        }
        _ => None,
    }
}

fn codex_message(entry: &Value) -> Option<Message> {
    if entry.get("type").and_then(Value::as_str) != Some("response_item") {
        return None;
    }
    let payload = entry.get("payload")?;
    if payload.get("type").and_then(Value::as_str) != Some("message") {
        return None;
    }
    let texts = |kind: &str| -> Vec<&str> {
        payload
            .get("content")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter(|i| i.get("type").and_then(Value::as_str) == Some(kind))
                    .filter_map(|i| i.get("text").and_then(Value::as_str))
                    .collect()
            })
            .unwrap_or_default()
    };
    match payload.get("role").and_then(Value::as_str)? {
        "assistant" => message(Role::Assistant, texts("output_text")),
        "user" => {
            let parts: Vec<&str> = texts("input_text")
                .into_iter()
                .map(unwrap_pasted)
                .filter(|t| !is_harness_text(t))
                .collect();
            message(Role::User, parts)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn lines(entries: &[Value]) -> String {
        entries
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn told(role: Role, text: &str) -> Message {
        Message {
            role,
            text: text.to_string(),
        }
    }

    #[test]
    fn a_claude_transcript_reads_as_the_typed_prompts_and_the_replies() {
        let jsonl = lines(&[
            json!({"type": "user", "message": {"content": "fix the bug"}}),
            json!({"type": "assistant", "message": {"content": [
                {"type": "thinking", "thinking": "hmm"},
                {"type": "text", "text": "Looking."},
                {"type": "tool_use", "input": {"command": "ls"}},
            ]}}),
            // Tool results, harness notes, side chains and meta lines are not conversation.
            json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": "ok"}]}}),
            json!({"type": "user", "message": {"content": "<task-notification>done</task-notification>"}}),
            json!({"type": "user", "message": {"content": [{"type": "text", "text": "<system-reminder>x</system-reminder>"}]}}),
            json!({"type": "assistant", "isSidechain": true, "message": {"content": [{"type": "text", "text": "sub"}]}}),
            json!({"type": "user", "isMeta": true, "message": {"content": "meta"}}),
            json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "input": {}}]}}),
            json!({"type": "assistant", "message": {"content": [
                {"type": "text", "text": "Fixed."},
                {"type": "text", "text": "> **▶ NEEDS YOU**\n> Merge it?"},
            ]}}),
            json!({"type": "mode"}),
            // A message sent while the agent was busy is absorbed mid-turn as
            // an attachment; Viktor must still see that it arrived.
            json!({"type": "attachment", "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": "Reply with PINEAPPLE."}}),
            json!({"type": "attachment", "attachment": {"type": "queued_command", "commandMode": "bash", "prompt": "ls"}}),
            json!({"type": "attachment", "attachment": {"type": "file", "prompt": "nope"}}),
        ]) + "\nnot json";
        assert_eq!(
            messages("claude", &jsonl),
            vec![
                told(Role::User, "fix the bug"),
                told(Role::Assistant, "Looking."),
                told(Role::Assistant, "Fixed.\n\n> **▶ NEEDS YOU**\n> Merge it?"),
                told(Role::User, "Reply with PINEAPPLE."),
            ]
        );
    }

    #[test]
    fn a_day_reads_the_messages_written_in_it_with_their_time() {
        let at = |ts: &str, entry: Value| {
            let mut entry = entry;
            entry["timestamp"] = json!(ts);
            entry
        };
        let jsonl = lines(&[
            at("2026-12-05T07:59:59Z", json!({"type": "user", "message": {"content": "before"}})),
            at("2026-12-05T18:10:20.123Z", json!({"type": "user", "message": {"content":
                "<pasted_content id=\"a1\">\nyea i like the fork\n</pasted_content id=\"a1\">"}})),
            at("2026-12-05T18:10:21Z", json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "Post it."}]}})),
            at("2026-12-05T18:10:22Z", json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": "ok"}]}})),
            at("2026-12-06T08:00:00Z", json!({"type": "user", "message": {"content": "after"}})),
        ]);
        let from = chrono::DateTime::parse_from_rfc3339("2026-12-05T08:00:00Z").unwrap().timestamp_millis();
        let to = from + 86_400_000;
        let days = ["2026-12-05".to_string(), "2026-12-06".to_string()];
        let got = timed_messages("claude", &jsonl, &days, from, to);
        assert_eq!(
            got.iter().map(|(_, m)| m.clone()).collect::<Vec<_>>(),
            vec![told(Role::User, "yea i like the fork"), told(Role::Assistant, "Post it.")]
        );
        assert_eq!(got[0].0, from + 36_620_123);
    }

    #[test]
    fn a_codex_rollout_reads_the_same_way() {
        let item = |role: &str, kind: &str, text: &str| {
            json!({"type": "response_item", "payload": {"type": "message", "role": role,
                "content": [{"type": kind, "text": text}]}})
        };
        let jsonl = lines(&[
            item("developer", "input_text", "<skills_instructions>"),
            item(
                "user",
                "input_text",
                "# AGENTS.md instructions\n\n<INSTRUCTIONS>",
            ),
            item("user", "input_text", "what is planned"),
            json!({"type": "response_item", "payload": {"type": "reasoning"}}),
            item("assistant", "output_text", "Three things."),
            json!({"type": "event_msg", "payload": {"type": "task_complete"}}),
        ]);
        assert_eq!(
            messages("codex", &jsonl),
            vec![
                told(Role::User, "what is planned"),
                told(Role::Assistant, "Three things."),
            ]
        );
        assert!(messages("pi", &jsonl).is_empty());
    }

    #[test]
    fn only_the_last_messages_of_a_long_transcript_are_read() {
        let many: Vec<Value> = (0..MAX_MESSAGES + 5)
            .map(|i| json!({"type": "user", "message": {"content": format!("m{i}")}}))
            .collect();
        let got = messages("claude", &lines(&many));
        assert_eq!(got.len(), MAX_MESSAGES);
        assert_eq!(got[0].text, "m5");
        assert_eq!(got.last().unwrap().text, format!("m{}", MAX_MESSAGES + 4));

        // A tail that starts mid-file drops its partial first line instead of misreading it.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        let filler = "x".repeat(TAIL_BYTES as usize);
        let body = format!(
            "{{\"type\":\"user\",\"message\":{{\"content\":\"{filler}\"}}}}\n{}\n",
            json!({"type": "user", "message": {"content": "last"}})
        );
        std::fs::write(&path, body).unwrap();
        assert_eq!(read_tail("claude", &path), vec![told(Role::User, "last")]);
        assert!(read_tail("claude", &dir.path().join("missing.jsonl")).is_empty());
    }
}
