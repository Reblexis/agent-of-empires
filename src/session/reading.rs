//! Session chat and transcript history. See docs/guides/web/terminal.md.

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

/// Where the session's conversation transcript is, when aoe can read it: the
/// path its hook published, else the agent's own store by conversation id.
pub(crate) fn transcript_of(inst: &super::Instance) -> Option<PathBuf> {
    if inst.is_sandboxed() {
        return None;
    }
    if let Some(path) = crate::hooks::read_hook_session_path(&inst.id).map(PathBuf::from) {
        if path.is_file() {
            return Some(path);
        }
    }
    let id = inst.agent_session_id.as_deref()?.trim();
    if id.is_empty() {
        return None;
    }
    // An account of its own keeps its conversations outside `~/.claude`, where
    // an older copy under the same id may still lie.
    let recorded = inst
        .agent_session_binding
        .as_ref()
        .and_then(|binding| binding.execution.as_ref())
        .filter(|run| run.agent == "claude" && run.filesystem == "host")
        .and_then(|run| claude_transcript_in(&run.stores, &inst.project_path, id));
    let path = recorded.or_else(|| {
        let home = dirs::home_dir()?;
        crate::session::handoff::locate_transcript(&inst.tool, id, &inst.project_path, &home)
    })?;
    Some(if inst.tool == "claude" {
        continued(path)
    } else {
        path
    })
}

fn claude_transcript_in(stores: &[PathBuf], cwd: &str, id: &str) -> Option<PathBuf> {
    stores
        .iter()
        .map(|store| {
            store
                .join("projects")
                .join(crate::session::capture::encode_claude_project_path(cwd))
                .join(format!("{id}.jsonl"))
        })
        .find(|path| path.is_file())
}

/// Claude moves a conversation it puts in the background to a new id and ends
/// the old transcript with a `continued-in` line. Follow it to the newest one.
fn continued(mut path: PathBuf) -> PathBuf {
    const TAIL_BYTES: u64 = 64 * 1024;
    const MAX_MOVES: usize = 8;
    for _ in 0..MAX_MOVES {
        let Some(next) = continued_in(&path, TAIL_BYTES) else {
            break;
        };
        path = next;
    }
    path
}

fn continued_in(path: &Path, tail: u64) -> Option<PathBuf> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(tail))).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    for line in text.lines().rev() {
        let Ok(entry) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match entry["type"].as_str() {
            // He went on in this one after the move.
            Some("user" | "assistant") => return None,
            Some("continued-in") => {
                let id = entry["continuedInSessionId"].as_str()?;
                if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                    return None;
                }
                let next = path.with_file_name(format!("{id}.jsonl"));
                return (next != path && next.is_file()).then_some(next);
            }
            _ => {}
        }
    }
    None
}

/// A history lookup can follow a hint. Changing identity requires positive
/// evidence in both files, including a complete latest event.
#[cfg(target_os = "linux")]
pub(super) fn verified_continuation(path: &Path, old: &str, next: &str) -> bool {
    fn latest(path: &Path) -> Option<Value> {
        let mut file = std::fs::File::open(path).ok()?;
        let start = file.metadata().ok()?.len().saturating_sub(256 * 1024);
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut bytes = Vec::new();
        file.take(256 * 1024 + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() > 256 * 1024 {
            return None;
        }
        for line in bytes.rsplit(|b| *b == b'\n').filter(|l| !l.is_empty()) {
            let event: Value = serde_json::from_slice(line).ok()?;
            if matches!(
                event["type"].as_str(),
                Some("user" | "assistant" | "continued-in")
            ) {
                return Some(event);
            }
        }
        None
    }
    old != next
        && latest(path).is_some_and(|e| {
            e["type"] == "continued-in"
                && e["sessionId"] == old
                && e["continuedInSessionId"] == next
        })
        && latest(&path.with_file_name(format!("{next}.jsonl")))
            .is_some_and(|e| e["type"] != "continued-in" && e["sessionId"] == next)
}

/// How many messages a reading returns unless asked for more.
pub const DEFAULT_MESSAGES: usize = 60;
/// The most a reading returns, however many are asked for.
pub const MAX_MESSAGES: usize = 2000;
/// A transcript is read backwards in pieces of this size until enough messages are found.
const CHUNK_BYTES: u64 = 2 * 1024 * 1024;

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatMessage {
    pub offset: u64,
    pub role: Role,
    pub text: String,
    pub timestamp: Option<i64>,
    pub tools: Vec<ChatTool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChatTool {
    pub name: String,
    /// The command, file or task the call names, on one line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    pub result: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diff: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub child: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

/// A question Codex asked with its question tool and has no answer to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Question {
    pub call_id: String,
    pub index: u64,
    pub title: String,
    pub options: Vec<String>,
    /// Its turn is still open, so Codex's question view takes the answer.
    pub live: bool,
}

const QUESTION_REPLY: &str = "send_user_message_question_reply";

/// The answers in the reply Codex records for its question tool.
fn question_replies(text: &str) -> Option<Vec<Value>> {
    let body = text
        .trim()
        .strip_prefix(&format!("<{QUESTION_REPLY}>"))?
        .strip_suffix(&format!("</{QUESTION_REPLY}>"))?;
    serde_json::from_str(body).ok()
}

/// Unanswered Codex questions, gathered while reading backwards.
#[derive(Default)]
struct Questions {
    answered: std::collections::HashSet<(String, u64)>,
    spoke: bool,
    open: Vec<Question>,
}

impl Questions {
    fn observe(&mut self, item: &Value, turn_over: bool) {
        if item["type"] == "message" && item["role"] == "user" {
            for text in item["content"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|part| part["text"].as_str())
            {
                let Some(replies) = question_replies(text) else {
                    self.spoke |= !is_harness_text(text);
                    continue;
                };
                for reply in replies {
                    let id = reply["questionItemId"]
                        .as_str()
                        .and_then(|id| serde_json::from_str::<(String, String, u64)>(id).ok());
                    if let Some((_, call, index)) = id {
                        self.answered.insert((call, index));
                    }
                }
            }
            return;
        }
        if item["type"] != "function_call"
            || item["name"] != "request_user_input_async"
            || (turn_over && self.spoke)
        {
            return;
        }
        let (Some(call), Some(args)) = (
            item["call_id"].as_str(),
            item["arguments"]
                .as_str()
                .and_then(|a| serde_json::from_str::<Value>(a).ok()),
        ) else {
            return;
        };
        let asked = args["questions"].as_array().into_iter().flatten();
        for (index, question) in asked.enumerate().collect::<Vec<_>>().into_iter().rev() {
            let index = index as u64;
            let Some(title) = question["title"].as_str() else {
                continue;
            };
            if self.answered.contains(&(call.to_owned(), index)) {
                continue;
            }
            self.open.push(Question {
                call_id: call.to_owned(),
                index,
                title: title.to_owned(),
                options: question["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|o| o.as_str().map(str::to_owned))
                    .collect(),
                live: !turn_over,
            });
        }
    }
}

/// What a tool call names as its object: a command, file, pattern or task.
fn about(item: &Value) -> Option<String> {
    let parsed;
    let input = match item["type"].as_str()? {
        "tool_use" => &item["input"],
        "function_call" => {
            parsed = serde_json::from_str::<Value>(item["arguments"].as_str()?).ok()?;
            &parsed
        }
        _ => &item["input"],
    };
    let named = if let Some(script) = input.as_str() {
        script_about(script)
    } else {
        [
            "command",
            "cmd",
            "file_path",
            "notebook_path",
            "path",
            "pattern",
            "query",
            "url",
            "description",
            "skill",
            "task_name",
        ]
        .iter()
        .find_map(|key| input[*key].as_str())
        .map(str::to_owned)
    }?;
    let line = named.split_whitespace().collect::<Vec<_>>().join(" ");
    (!line.is_empty()).then(|| line.chars().take(200).collect())
}

/// The commands and patched files in a script Codex runs with its `exec` tool.
fn script_about(script: &str) -> Option<String> {
    static NAMED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
            r#"\bcmd["']?\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)"#,
            r"|\*\*\* (?:Update|Add|Delete) File: ([^\n\\]+)"
        ))
        .expect("valid pattern")
    });
    let named: Vec<String> = NAMED
        .captures_iter(script)
        .filter_map(|c| (1..=4).find_map(|i| c.get(i)))
        .map(|m| {
            m.as_str()
                .replace("\\n", " ")
                .replace("\\\"", "\"")
                .replace("\\'", "'")
        })
        .collect();
    (!named.is_empty()).then(|| named.join("; "))
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ChatInfo {
    pub turn_id: Option<String>,
    /// Codex's record says whether a turn is open; without it, unknown.
    turn_seen: bool,
    model: Option<String>,
    effort: Option<String>,
    tokens: Option<u64>,
    context: Option<u64>,
    weekly: Option<serde_json::Number>,
    resets_at: Option<i64>,
    measured_at: Option<String>,
}

impl ChatInfo {
    fn observe(&mut self, tool: &str, entry: &Value) {
        let p = &entry["payload"];
        if !self.turn_seen
            && tool == "codex"
            && entry["type"] == "event_msg"
            && matches!(
                p["type"].as_str(),
                Some("task_started" | "turn_aborted" | "task_complete" | "turn_complete")
            )
        {
            self.turn_seen = true;
            if p["type"] == "task_started" {
                self.turn_id = p["turn_id"].as_str().map(str::to_owned);
            }
        }
        let at = || entry["timestamp"].as_str().map(str::to_owned);
        if tool == "claude"
            && entry["type"] == "assistant"
            && entry["isSidechain"] != true
            && entry["isMeta"] != true
        {
            let msg = &entry["message"];
            if self.model.is_none() {
                self.model = msg["model"]
                    .as_str()
                    .filter(|m| !m.starts_with('<'))
                    .map(str::to_owned);
                if self.model.is_some() {
                    self.effort = entry["effort"].as_str().map(str::to_owned);
                }
            }
            if self.tokens.is_none() {
                // Input alone leaves out the cached part, nearly all of a long conversation.
                self.tokens = msg["usage"]["input_tokens"].as_u64().map(|input| {
                    ["cache_read_input_tokens", "cache_creation_input_tokens"]
                        .iter()
                        .filter_map(|part| msg["usage"][*part].as_u64())
                        .fold(input, u64::saturating_add)
                });
                if self.tokens.is_some() {
                    self.measured_at = at();
                }
            }
        } else if tool == "codex" && entry["type"] == "turn_context" && self.model.is_none() {
            self.model = p["model"].as_str().map(str::to_owned);
            self.effort = p["effort"].as_str().map(str::to_owned);
        } else if tool == "codex"
            && entry["type"] == "event_msg"
            && p["type"] == "token_count"
            && self.measured_at.is_none()
            && entry["timestamp"].is_string()
        {
            self.tokens = p["info"]["last_token_usage"]["total_tokens"].as_u64();
            self.context = p["info"]["model_context_window"].as_u64();
            for window in ["primary", "secondary"] {
                let w = &p["rate_limits"][window];
                if w["window_minutes"] == 10080 {
                    self.weekly = w["used_percent"].as_number().cloned();
                    self.resets_at = w["resets_at"].as_i64();
                }
            }
            if self.tokens.is_some() || self.weekly.is_some() {
                self.measured_at = at();
            }
        }
    }
}

#[derive(Default)]
struct Detail {
    diff: Option<String>,
    child: Option<String>,
    status: Option<String>,
}

impl Activity {
    fn detail(&mut self, id: &str, result: &Value) {
        if self.chars >= 64000 {
            return;
        }
        let mut detail = Detail::default();
        let limit = (64000 - self.chars).min(8000);
        let mut text = String::new();
        let mut remaining = limit;
        let mut push = |prefix: &str, line: &str| {
            for c in prefix
                .chars()
                .chain(line.chars())
                .chain(std::iter::once('\n'))
                .take(remaining)
            {
                text.push(c);
                remaining -= 1;
            }
            remaining > 0
        };
        let modern = matches!(
            result["type"].as_str(),
            Some("FileChange" | "CommandExecution")
        );
        if modern {
            detail.status = result["status"]
                .as_str()
                .map(|s| s.chars().take(64).collect());
        }
        if let Some(hunks) = result["structuredPatch"].as_array() {
            let mut rows = hunks
                .iter()
                .take(40)
                .filter_map(|h| h["lines"].as_array())
                .flat_map(|lines| lines.iter().take(400).filter_map(Value::as_str))
                .peekable();
            if rows.peek().is_some() {
                if let Some(path) = result["filePath"].as_str() {
                    push("", path);
                }
                for row in rows {
                    if !push("", row) {
                        break;
                    }
                }
            }
        } else if (result["type"] == "patch_apply_end" && result["success"] == true)
            || (result["type"] == "FileChange" && result["status"] == "completed")
        {
            if let Some(changes) = result["changes"].as_object() {
                for (path, change) in changes.iter().take(40) {
                    if let Some(diff) = change["unified_diff"].as_str() {
                        push("", path);
                        push("", diff);
                    } else if let Some(content) = change["content"].as_str() {
                        let sign = match change["type"].as_str() {
                            Some("add") => "+",
                            Some("delete") => "-",
                            _ => continue,
                        };
                        push("", path);
                        for row in content.lines() {
                            if !push(sign, row) {
                                break;
                            }
                        }
                    }
                }
            }
        }
        if !text.is_empty() {
            self.chars += limit - remaining;
            detail.diff = Some(text);
        }
        if let Some(child) = result["agentId"]
            .as_str()
            .or_else(|| result["agent_id"].as_str())
        {
            detail.child = Some(child.chars().take(128).collect());
            detail.status = result["status"]
                .as_str()
                .map(|s| s.chars().take(64).collect());
        }
        if detail.child.is_some() || detail.diff.is_some() || detail.status.is_some() {
            self.details.insert(id.to_owned(), detail);
        }
    }
}

// Reading backwards encounters results before their calls. Keep the newest
// bounded excerpts across intervening prompts and chunk boundaries.
#[derive(Default)]
struct Activity {
    waits: std::collections::HashMap<String, String>,
    details: std::collections::HashMap<String, Detail>,
    results: std::collections::HashMap<String, String>,
    chars: usize,
    calls: Vec<ChatTool>,
}

impl Activity {
    fn observe(&mut self, item: &Value) {
        let kind = item["type"].as_str().unwrap_or_default();
        let id = match kind {
            "tool_result" => &item["tool_use_id"],
            "tool_use" => &item["id"],
            _ => &item["call_id"],
        }
        .as_str();
        match kind {
            "tool_result" | "function_call_output" | "custom_tool_call_output" => {
                let Some(id) = id else { return };
                let remaining = 64000usize.saturating_sub(self.chars).min(2000);
                if remaining == 0 {
                    return;
                }
                let content = if kind == "tool_result" {
                    &item["content"]
                } else {
                    &item["output"]
                };
                let text = content.as_str().or_else(|| {
                    content
                        .as_array()?
                        .iter()
                        .find(|block| block["type"] == "text")?["text"]
                        .as_str()
                });
                if let Some(text) =
                    text.filter(|text| !text.is_empty() && !text.starts_with("data:"))
                {
                    let preview: String = text.chars().take(remaining).collect();
                    self.chars += preview.chars().count();
                    self.results.insert(id.to_owned(), preview);
                }
            }
            "tool_use" | "function_call" | "custom_tool_call" => {
                if let Some(name) = item["name"].as_str() {
                    let result = id.and_then(|id| self.results.remove(id));
                    let mut detail = id
                        .and_then(|id| self.details.remove(id))
                        .unwrap_or_default();
                    if kind == "function_call" && matches!(name, "spawn_agent" | "wait_agent") {
                        if let Some(data) = result
                            .as_deref()
                            .and_then(|s| serde_json::from_str::<Value>(s).ok())
                        {
                            if name == "spawn_agent" {
                                if let Some(child) = data["agent_id"]
                                    .as_str()
                                    .filter(|s| !s.is_empty() && s.len() <= 128)
                                {
                                    detail.child = Some(child.to_owned());
                                    detail.status = self.waits.remove(child);
                                }
                            } else if let Some(states) = data["status"].as_object() {
                                // A wait result is newer than its launch. Keep the latest report per child.
                                for (child, state) in states {
                                    let status = state.as_str().or_else(|| {
                                        let map = state.as_object()?;
                                        if map.len() != 1 {
                                            return None;
                                        }
                                        map.keys().next().map(String::as_str)
                                    });
                                    if let Some(status) =
                                        status.filter(|s| s.len() <= 64 && child.len() <= 128)
                                    {
                                        self.waits
                                            .entry(child.clone())
                                            .or_insert_with(|| status.to_owned());
                                    }
                                }
                            }
                        }
                    }
                    self.calls.push(ChatTool {
                        name: name.to_owned(),
                        about: about(item),
                        result,
                        diff: detail.diff,
                        child: detail.child,
                        status: detail.status,
                    });
                }
            }
            _ => {}
        }
    }
}

/// The last `count` messages of a transcript, newest last, and whether earlier ones exist.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reading {
    pub info: ChatInfo,
    pub messages: Vec<ChatMessage>,
    pub questions: Vec<Question>,
    pub more: bool,
}

/// The last `count` messages of the transcript at `path`, written by `tool`
/// (`claude` or `codex`), read backwards from its end until there are enough
/// or the start is reached: tool output between messages can run to many
/// megabytes. An unreadable file gives none.
pub fn read_tail(tool: &str, path: &Path, count: usize) -> Reading {
    let count = count.clamp(1, MAX_MESSAGES);
    let none = Reading {
        info: ChatInfo::default(),
        messages: Vec::new(),
        questions: Vec::new(),
        more: false,
    };
    let Ok(mut file) = std::fs::File::open(path) else {
        return none;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    // Messages found so far, newest first, and the bytes of a line cut by the last piece read.
    let mut found = Vec::new();
    let mut info = ChatInfo::default();
    let mut activity = Activity::default();
    let mut questions = Questions::default();
    let mut carry: Vec<u8> = Vec::new();
    let mut end = len;
    while end > 0 && found.len() <= count {
        let start = end.saturating_sub(CHUNK_BYTES);
        let mut piece = vec![0; (end - start) as usize];
        if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut piece).is_err() {
            return none;
        }
        piece.extend_from_slice(&carry);
        // Every whole line of this piece; the first is whole only at the start of the file.
        let cut = if start == 0 {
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
        // A tool call and its preceding message may straddle a chunk boundary.
        let mut offset = start + piece.len() as u64;
        for line in piece[cut..].split_inclusive(|b| *b == b'\n').rev() {
            offset -= line.len() as u64;
            let Ok(entry) = serde_json::from_slice::<Value>(line) else {
                continue;
            };
            info.observe(tool, &entry);
            let msg = match tool {
                "claude" => {
                    if entry["isSidechain"] != true && entry["isMeta"] != true {
                        if let Some(items) = entry["message"]["content"].as_array() {
                            for item in items.iter().rev() {
                                if (entry["type"] == "assistant" && item["type"] == "tool_use")
                                    || (entry["type"] == "user" && item["type"] == "tool_result")
                                {
                                    if items.len() == 1
                                        && item["type"] == "tool_result"
                                        && item["is_error"] != true
                                    {
                                        if let Some(id) = item["tool_use_id"].as_str() {
                                            activity.detail(id, &entry["toolUseResult"]);
                                        }
                                    }
                                    activity.observe(item);
                                }
                            }
                        }
                    }
                    claude_message(&entry)
                }
                "codex" => {
                    if entry["type"] == "response_item" {
                        activity.observe(&entry["payload"]);
                        questions.observe(&entry["payload"], info.turn_seen);
                    } else if entry["type"] == "event_msg" {
                        let payload = &entry["payload"];
                        let item = &payload["item"];
                        if payload["type"] == "patch_apply_end" {
                            if let Some(id) = payload["call_id"].as_str() {
                                activity.detail(id, payload);
                            }
                        } else if payload["type"] == "item_completed"
                            && matches!(
                                item["type"].as_str(),
                                Some("FileChange" | "CommandExecution")
                            )
                        {
                            if let Some(id) = item["id"].as_str() {
                                activity.detail(id, item);
                            }
                        }
                    }
                    codex_message(&entry)
                }
                _ => None,
            };
            if let Some(Message { role, text }) = msg {
                activity.calls.reverse();
                found.push(ChatMessage {
                    offset,
                    role,
                    text,
                    timestamp: entry["timestamp"]
                        .as_str()
                        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                        .map(|t| t.timestamp_millis()),
                    tools: std::mem::take(&mut activity.calls),
                });
                if found.len() > count {
                    break;
                }
            }
        }
        carry = piece[..cut].to_vec();
        end = start;
    }
    let more = found.len() > count;
    found.truncate(count);
    found.reverse();
    questions.open.reverse();
    Reading {
        info,
        messages: found,
        questions: questions.open,
        more,
    }
}

/// The messages in transcript lines, newest last, capped at [`DEFAULT_MESSAGES`].
pub fn messages(tool: &str, jsonl: &str) -> Vec<Message> {
    let mut out = lines_to_messages(tool, jsonl);
    if out.len() > DEFAULT_MESSAGES {
        out.drain(..out.len() - DEFAULT_MESSAGES);
    }
    out
}

fn lines_to_messages(tool: &str, jsonl: &str) -> Vec<Message> {
    jsonl
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter_map(|entry| match tool {
            "claude" => claude_message(&entry),
            "codex" => codex_message(&entry),
            _ => None,
        })
        .collect()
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
        .filter(|line| may_hold_message(tool, line))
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

/// Whether a transcript line can hold a message, judged without parsing it:
/// most of a transcript's bytes are tool calls and results, never messages.
fn may_hold_message(tool: &str, line: &str) -> bool {
    match tool {
        "claude" => {
            !line.contains("\"tool_result\"")
                && (line.contains("\"type\":\"text\"")
                    || line.contains("\"content\":\"")
                    || line.contains("\"queued_command\""))
        }
        "codex" => line.contains("\"type\":\"message\""),
        _ => false,
    }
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
            if let Some(replies) = texts("input_text").into_iter().find_map(question_replies) {
                let answers: Vec<String> = replies
                    .iter()
                    .filter_map(|r| {
                        Some(format!(
                            "{}\n{}",
                            r["question"].as_str()?,
                            r["answer"].as_str()?
                        ))
                    })
                    .collect();
                return message(Role::User, answers.iter().map(String::as_str).collect());
            }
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

/// How much of a transcript's end For you reads to find a turn's reply.
const FOR_YOU_TAIL_BYTES: u64 = 3 * 1024 * 1024;

/// The last `FOR_YOU_TAIL_BYTES` of a transcript, starting at a whole line; empty when
/// it cannot be read.
pub fn tail_text(path: &Path) -> String {
    let Ok(mut file) = std::fs::File::open(path) else {
        return String::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(FOR_YOU_TAIL_BYTES);
    let mut bytes = Vec::new();
    if file.seek(SeekFrom::Start(start)).is_err() || file.read_to_end(&mut bytes).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    // A tail that starts mid-file starts mid-line: drop the partial first line.
    if start > 0 {
        text.split_once('\n')
            .map_or("", |(_, rest)| rest)
            .to_string()
    } else {
        text.into_owned()
    }
}

/// The reply that ends the turn in which something was posted at `after`: the
/// agent's text written after it, up to the next prompt. `None` until the turn
/// is over (a prompt follows, or `turn_over`) or when it wrote no text.
/// Spec: docs/guides/session-for-you.md, "An item".
pub fn reply_after(
    tool: &str,
    jsonl: &str,
    after: chrono::DateTime<chrono::Utc>,
    turn_over: bool,
) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    for entry in jsonl
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
    {
        let Some(at) = entry
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        else {
            continue;
        };
        if at.with_timezone(&chrono::Utc) <= after {
            continue;
        }
        let found = match tool {
            "claude" => claude_message(&entry),
            "codex" => codex_message(&entry),
            _ => None,
        };
        match found {
            Some(Message {
                role: Role::User, ..
            }) => {
                return (!parts.is_empty()).then(|| parts.join("\n\n"));
            }
            Some(Message { text, .. }) => parts.push(text),
            None => {}
        }
    }
    (turn_over && !parts.is_empty()).then(|| parts.join("\n\n"))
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

    #[test]
    fn a_claude_transcript_is_read_from_its_own_store_and_followed_when_it_moves() {
        let dir = tempfile::tempdir().unwrap();
        let (old, own) = (dir.path().join("old"), dir.path().join("own"));
        let cwd = "/work/repo";
        let projects = own.join("projects").join("-work-repo");
        std::fs::create_dir_all(&projects).unwrap();
        let file = |id: &str| projects.join(format!("{id}.jsonl"));
        let moved = json!({"type":"continued-in","continuedInSessionId":"b"});
        let said = json!({"type":"user","message":{"content":"hi"}});
        std::fs::write(file("a"), lines(&[said.clone(), moved.clone()])).unwrap();
        std::fs::write(file("b"), lines(std::slice::from_ref(&said))).unwrap();
        #[cfg(target_os = "linux")]
        {
            // A history hint without a source ID cannot rebind the session.
            assert!(!verified_continuation(&file("a"), "a", "b"));
            let handoff = json!({"type":"continued-in","sessionId":"a","continuedInSessionId":"b"});
            let reply = json!({"type":"assistant","sessionId":"b"});
            std::fs::write(file("a"), handoff.to_string()).unwrap();
            assert!(!verified_continuation(&file("a"), "a", "b"));
            std::fs::write(file("b"), reply.to_string()).unwrap();
            assert!(verified_continuation(&file("a"), "a", "b"));
            std::fs::write(file("a"), lines(&[handoff, said.clone()])).unwrap();
            assert!(!verified_continuation(&file("a"), "a", "b"));
            std::fs::write(file("a"), moved.to_string()).unwrap();
        }
        // Still talking after the move, and moves that lead nowhere or outside.
        std::fs::write(file("c"), lines(&[moved, said])).unwrap();
        for (id, target) in [("d", "missing"), ("e", "../b"), ("f", "f")] {
            let entry = json!({"type":"continued-in","continuedInSessionId":target});
            std::fs::write(file(id), lines(&[entry])).unwrap();
        }

        let stores = [old, own];
        assert_eq!(
            claude_transcript_in(&stores, cwd, "a"),
            Some(file("a")),
            "the store that has it"
        );
        assert_eq!(claude_transcript_in(&stores, cwd, "missing"), None);
        for (from, to) in [("a", "b"), ("c", "c"), ("d", "d"), ("e", "e"), ("f", "f")] {
            assert_eq!(continued(file(from)), file(to), "{from}");
        }
    }

    #[test]
    fn chat_preserves_offsets_and_pairs_only_the_result_for_each_call() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.jsonl");
        for (tool, prompt, call) in [
            (
                "claude",
                json!({"type":"user","message":{"content":"yes"}}),
                json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"id1","name":"Read","input":"private"}]}}),
            ),
            (
                "codex",
                json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"yes"}]}}),
                json!({"type":"response_item","payload":{"type":"function_call","call_id":"id1","name":"Read","arguments":"private"}}),
            ),
        ] {
            let result = if tool == "claude" {
                json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"id1","content":"readme"},{"type":"tool_result","tool_use_id":"other","content":"private"}]}})
            } else {
                json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"id1","output":"readme"}})
            };
            std::fs::write(&path, format!("{prompt}\n{prompt}\n{call}\n{result}\n")).unwrap();
            let last = read_tail(tool, &path, 1);
            let all = read_tail(tool, &path, 2);
            assert_eq!(last.messages, all.messages[1..]);
            let rows = serde_json::to_value(all.messages).unwrap();
            assert_ne!(rows[0]["offset"], rows[1]["offset"]);
            assert_eq!(rows[1]["tools"], json!([{"name":"Read","result":"readme"}]));
            assert!(!rows.to_string().contains("private"));
        }
    }

    #[test]
    fn a_tool_row_names_its_command_or_file_and_nothing_else() {
        let claude = |input: Value| json!({"type":"tool_use","name":"X","input":input});
        let exec = |input: &str| json!({"type":"custom_tool_call","name":"exec","input":input});
        let long = "x".repeat(300);
        let cases = [
            (claude(json!({"command":"git status\n  -sb","description":"Show"})), Some("git status -sb")),
            (claude(json!({"file_path":"/a/b.rs","new_string":"private"})), Some("/a/b.rs")),
            (claude(json!({"new_string":"private"})), None),
            (claude(json!({"command":long})), Some(&long[..200])),
            (exec("let r=await tools.exec_command({cmd:\"echo \\\"hi\\\"\",shell:\"/bin/bash\"});text(r)"), Some("echo \"hi\"")),
            (exec("tools.exec_command({cmd:`ls`});tools.exec_command({\"cmd\": 'pwd'})"), Some("ls; pwd")),
            (exec("tools.apply_patch(`*** Begin Patch\n*** Update File: src/a.rs\n-private\n`)"), Some("src/a.rs")),
            (exec("text(private)"), None),
            (json!({"type":"function_call","name":"wait_agent","arguments":"{\"timeout_ms\":1}"}), None),
        ];
        for (item, expected) in cases {
            assert_eq!(about(&item).as_deref(), expected, "{item}");
        }
    }

    // Recorded by Codex 0.177.1 on 24 Dec 2026 (#2813).
    #[test]
    fn a_codex_question_stays_open_until_it_is_answered_or_the_talk_moves_on() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.jsonl");
        let user = |text: &str| json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":text}]}});
        let turn = |kind: &str| json!({"type":"event_msg","payload":{"type":kind,"turn_id":"t"}});
        let ask = json!({"type":"response_item","payload":{"type":"function_call","name":"request_user_input_async","call_id":"c","arguments":"{\"questions\":[{\"title\":\"Which color?\",\"options\":[\"Red\",\"Blue\"]},{\"title\":\"Which size?\",\"options\":[\"Small\"]}]}"}});
        let reply = user("<send_user_message_question_reply>\n[{\"answer\":\"Blue\",\"question\":\"Which color?\",\"questionItemId\":\"[\\\"request_user_input_async\\\",\\\"c\\\",0]\"}]\n</send_user_message_question_reply>");
        let start = [user("ask me"), turn("task_started"), ask];
        let cases = [
            (vec![], vec![("Which color?", true), ("Which size?", true)]),
            // A message sent meanwhile waits behind the question and answers nothing.
            (
                vec![user("Blue")],
                vec![("Which color?", true), ("Which size?", true)],
            ),
            (vec![reply.clone()], vec![("Which size?", true)]),
            (
                vec![reply.clone(), turn("task_complete")],
                vec![("Which size?", false)],
            ),
            (vec![turn("task_complete"), user("never mind")], vec![]),
        ];
        for (rest, expected) in cases {
            let entries: Vec<Value> = start.iter().cloned().chain(rest).collect();
            std::fs::write(&path, lines(&entries)).unwrap();
            let read = read_tail("codex", &path, 10);
            let open: Vec<_> = read
                .questions
                .iter()
                .map(|q| (q.title.as_str(), q.live))
                .collect();
            assert_eq!(open, expected);
        }
        std::fs::write(&path, lines(&[reply])).unwrap();
        assert_eq!(
            read_tail("codex", &path, 10).messages[0].text,
            "Which color?\nBlue"
        );
    }

    #[test]
    fn only_completed_file_changes_count_as_applied_and_waits_match_the_child() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.jsonl");
        let mut entries = vec![
            json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"edit"}]}}),
        ];
        for (id, status) in [("c", "completed"), ("d", "failed"), ("e", "declined")] {
            entries.push(json!({"type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":id}}));
            entries.push(json!({"type":"event_msg","payload":{"type":"item_completed","item":{"type":"FileChange","id":id,"status":status,"changes":{"x":{"type":"update","unified_diff":"-old\n+new"},"y":{"type":"add","content":"one\ntwo\n"},"z":{"type":"delete","content":"gone\n"}}}}}));
        }
        for (id, name, output) in [
            ("s", "spawn_agent", json!({"agent_id":"child"})),
            ("w", "wait_agent", json!({"status":{"child":"running"}})),
            (
                "v",
                "wait_agent",
                json!({"status":{"child":{"completed":"ok"},"other":{"errored":"bad"}}}),
            ),
            ("t", "exec_command", json!({"status":{"child":"running"}})),
        ] {
            entries.push(json!({"type":"response_item","payload":{"type":"function_call","name":name,"call_id":id}}));
            entries.push(json!({"type":"response_item","payload":{"type":"function_call_output","call_id":id,"output":output.to_string()}}));
        }
        std::fs::write(&path, lines(&entries)).unwrap();
        let read = read_tail("codex", &path, 10);
        let calls = &read.messages[0].tools;
        let diff = calls[0].diff.as_deref().unwrap();
        for part in ["x\n-old\n+new", "y\n+one\n+two", "z\n-gone"] {
            assert!(diff.contains(part), "{diff}");
        }
        assert!(calls[1].diff.is_none() && calls[2].diff.is_none());
        assert_eq!(calls[1].status.as_deref(), Some("failed"));
        assert_eq!(calls[3].status.as_deref(), Some("completed"));
    }

    #[test]
    fn chat_shows_only_reported_changes_and_child_runs_and_provider_usage() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.jsonl");
        for (tool, entries) in [
            (
                "codex",
                vec![
                    json!({"type":"turn_context","timestamp":"2026-01-01T00:00:00Z","payload":{"model":"demo","effort":"high"}}),
                    json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"edit"}]}}),
                    json!({"type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"c","input":"unverified"}}),
                    json!({"type":"event_msg","payload":{"type":"patch_apply_end","call_id":"c","success":true,"changes":{"app.rs":{"type":"update","unified_diff":"-old\n+new"}}}}),
                    json!({"type":"response_item","payload":{"type":"function_call","name":"spawn_agent","call_id":"a"}}),
                    json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"a","output":"{\"agent_id\":\"child1\"}"}}),
                    json!({"type":"event_msg","timestamp":"2026-01-01T00:00:03Z","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":25},"model_context_window":100},"rate_limits":{"secondary":{"used_percent":54.5,"window_minutes":10080,"resets_at":1797214700}}}}),
                ],
            ),
            (
                "claude",
                vec![
                    json!({"type":"user","message":{"content":"edit"}}),
                    json!({"type":"assistant","timestamp":"2026-01-01T00:00:00Z","effort":"high","message":{"model":"demo","usage":{"input_tokens":2,"cache_read_input_tokens":20,"cache_creation_input_tokens":3},"content":[{"type":"tool_use","id":"c","name":"Edit","input":{"new_string":"unverified"}}]}}),
                    json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"c","content":"ok"}]},"toolUseResult":{"filePath":"app.rs","structuredPatch":[{"oldStart":1,"newStart":1,"lines":["-old","+new"]}]}}),
                    json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"a","name":"Agent"}]}}),
                    json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"a","content":"ok"}]},"toolUseResult":{"agentId":"child1","status":"completed"}}),
                ],
            ),
        ] {
            std::fs::write(&path, lines(&entries)).unwrap();
            let read = read_tail(tool, &path, 10);
            let calls = serde_json::to_value(&read.messages[0].tools).unwrap();
            assert!(
                calls[0]["diff"]
                    .as_str()
                    .unwrap_or_default()
                    .contains("-old\n+new"),
                "{calls}"
            );
            assert_eq!(calls[1]["child"], "child1");
            assert!(!calls.to_string().contains("unverified"));
            let info = serde_json::to_value(&read.info).unwrap();
            assert_eq!(info["model"], "demo");
            assert_eq!(info["effort"], "high");
            assert_eq!(info["tokens"], 25);
            if tool == "codex" {
                assert_eq!(info["weekly"], 54.5);
                assert_eq!(info["context"], 100);
            } else {
                assert!(info["weekly"].is_null() && info["context"].is_null());
            }
        }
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
            at(
                "2026-12-05T07:59:59Z",
                json!({"type": "user", "message": {"content": "before"}}),
            ),
            at(
                "2026-12-05T18:10:20.123Z",
                json!({"type": "user", "message": {"content":
                "<pasted_content id=\"a1\">\nyea i like the fork\n</pasted_content id=\"a1\">"}}),
            ),
            at(
                "2026-12-05T18:10:21Z",
                json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "Post it."}]}}),
            ),
            at(
                "2026-12-05T18:10:22Z",
                json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": "ok"}]}}),
            ),
            at(
                "2026-12-06T08:00:00Z",
                json!({"type": "user", "message": {"content": "after"}}),
            ),
        ]);
        let from = chrono::DateTime::parse_from_rfc3339("2026-12-05T08:00:00Z")
            .unwrap()
            .timestamp_millis();
        let to = from + 86_400_000;
        let days = ["2026-12-05".to_string(), "2026-12-06".to_string()];
        let got = timed_messages("claude", &jsonl, &days, from, to);
        assert_eq!(
            got.iter().map(|(_, m)| m.clone()).collect::<Vec<_>>(),
            vec![
                told(Role::User, "yea i like the fork"),
                told(Role::Assistant, "Post it.")
            ]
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
        let many: Vec<Value> = (0..DEFAULT_MESSAGES + 5)
            .map(|i| json!({"type": "user", "message": {"content": format!("m{i}")}}))
            .collect();
        let got = messages("claude", &lines(&many));
        assert_eq!(got.len(), DEFAULT_MESSAGES);
        assert_eq!(got[0].text, "m5");
        assert!(read_tail(
            "claude",
            &tempfile::tempdir().unwrap().path().join("missing.jsonl"),
            60
        )
        .messages
        .is_empty());
    }

    // Viktor, 6 Dec 2026, on the phone: "i cannot scroll up form some reasonor like there is limit to how high can
    // i scroll and the limit is pretty tight". Tool output between messages filled the 3 MB that was read.
    #[test]
    fn cannot_scroll_up_past_a_tight_limit_when_tool_output_fills_the_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.jsonl");
        let output = "x".repeat(700 * 1024);
        let mut body = String::new();
        for i in 0..90 {
            body += &json!({"type": "user", "message": {"content": format!("m{i}")}}).to_string();
            body.push('\n');
            body += &json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": output}]}})
                .to_string();
            body.push('\n');
        }
        std::fs::write(&path, &body).unwrap();
        let text = |r: &Reading| {
            r.messages
                .iter()
                .map(|m| m.text.clone())
                .collect::<Vec<_>>()
        };

        // The view opens with the last 60 messages, however much output lies between them.
        let first = read_tail("claude", &path, 60);
        assert_eq!(
            text(&first),
            (30..90).map(|i| format!("m{i}")).collect::<Vec<_>>()
        );
        assert!(first.more);
        // Scrolling up asks for more, back to the start of the conversation.
        let all = read_tail("claude", &path, 120);
        assert_eq!(
            text(&all),
            (0..90).map(|i| format!("m{i}")).collect::<Vec<_>>()
        );
        assert!(!all.more);
        // Exactly all of them: nothing earlier.
        assert!(!read_tail("claude", &path, 90).more);
    }

    #[test]
    fn the_reply_after_a_post_is_the_agents_text_up_to_the_next_prompt() {
        let at = |s: &str| format!("2026-12-06T23:{s}Z");
        let said = |role: &str, when: &str, text: &str| json!({"type": role, "timestamp": at(when), "message": {"content": [{"type": "text", "text": text}]}});
        let posted = chrono::DateTime::parse_from_rfc3339(&at("10:00"))
            .unwrap()
            .with_timezone(&chrono::Utc);
        let jsonl = lines(&[
            said("assistant", "09:00", "before the call"),
            json!({"type": "user", "timestamp": at("10:30"), "message": {"content": [{"type": "tool_result", "content": "ok"}]}}),
            said("assistant", "11:00", "The design is up."),
            said("assistant", "12:00", "> **● FOR YOU**\n> Sent."),
        ]);
        // the turn has not ended: no prompt follows and the session still runs
        assert_eq!(reply_after("claude", &jsonl, posted, false), None);
        let whole = Some("The design is up.\n\n> **● FOR YOU**\n> Sent.".to_string());
        assert_eq!(reply_after("claude", &jsonl, posted, true), whole);
        let answered = jsonl.clone()
            + "\n"
            + &lines(&[
                said("user", "20:00", "build it"),
                said("assistant", "21:00", "next turn"),
            ]);
        assert_eq!(reply_after("claude", &answered, posted, false), whole);
        let old = lines(&[said("assistant", "09:00", "old")]);
        assert_eq!(reply_after("claude", &old, posted, true), None);
    }
}
