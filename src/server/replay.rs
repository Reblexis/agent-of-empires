//! One day of his work replayed from the activity log, the send log and the
//! agents' transcripts. Contract: docs/guides/activity-log.md, "Replay".

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::session::reading::{self, Role};

/// A touched view counts the time to its browser's next row, at most this.
const TOUCH_MS: i64 = 120_000;
/// A view is touched when its input is at most this old.
const IDLE_S: u64 = 120;
/// The session in front stays there this long after his last action in it.
const FRONT_MS: i64 = 30 * 60_000;
/// A gap between `alive` lines longer than this is unknown.
const ALIVE_GAP_MS: i64 = 150_000;
const REPLY_CHARS: usize = 600;

#[derive(Clone, Debug, Default, Serialize)]
pub(crate) struct Seen {
    pub title: String,
    pub task: Option<u64>,
    #[serde(skip)]
    pub tool: String,
    #[serde(skip)]
    pub project: String,
    #[serde(skip)]
    pub conversations: Vec<String>,
    #[serde(skip)]
    removed_before: bool,
}

#[derive(Debug, Default)]
pub(crate) struct Log {
    pub sessions: BTreeMap<String, Seen>,
    /// (ms, session) of every touched view in the day.
    pub opens: Vec<(i64, String)>,
    /// (client, ms, session when touched) of every view in the day.
    pub views: Vec<(String, i64, Option<String>)>,
    pub alive: Vec<i64>,
    pub first: Option<i64>,
}

fn ms(text: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|t| t.timestamp_millis())
}

/// Reads the activity log for `[from, to)`. A line that does not parse is skipped.
pub(crate) fn read_log(text: &str, from: i64, to: i64) -> Log {
    let mut log = Log::default();
    for row in text
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
    {
        let Some(at) = row.get("ts").and_then(Value::as_str).and_then(ms) else {
            continue;
        };
        log.first.get_or_insert(at);
        if at >= to {
            continue;
        }
        let today = at >= from;
        match row.get("kind").and_then(Value::as_str) {
            Some("session") => {
                let Some(id) = row.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let seen = log.sessions.entry(id.to_owned()).or_default();
                let text = |k: &str| row.get(k).and_then(Value::as_str).map(str::to_owned);
                if let Some(title) = text("title") {
                    seen.title = title;
                }
                seen.task = row.get("task").and_then(Value::as_u64);
                if let Some(tool) = text("tool") {
                    seen.tool = tool;
                }
                if let Some(project) = text("project") {
                    seen.project = project;
                }
                if let Some(c) = text("conversation") {
                    if !seen.conversations.contains(&c) {
                        seen.conversations.push(c);
                    }
                }
                let removed = row.get("removed").and_then(Value::as_bool) == Some(true);
                seen.removed_before = removed && !today;
            }
            Some("view") if today => {
                log.alive.push(at);
                let touched = row.get("active").and_then(Value::as_bool) == Some(true)
                    && row
                        .get("idle_s")
                        .and_then(Value::as_u64)
                        .is_some_and(|s| s <= IDLE_S);
                let session = row
                    .get("session")
                    .and_then(Value::as_str)
                    .filter(|_| touched)
                    .map(str::to_owned);
                if let Some(session) = &session {
                    log.opens.push((at, session.clone()));
                }
                let client = row.get("client").and_then(Value::as_str).unwrap_or("");
                log.views.push((client.to_owned(), at, session));
            }
            Some("alive") if today => log.alive.push(at),
            _ => {}
        }
    }
    log.alive.sort_unstable();
    log
}

impl Log {
    /// Sessions whose transcripts may hold the day's messages.
    pub(crate) fn candidates(&self) -> impl Iterator<Item = (&String, &Seen)> {
        self.sessions.iter().filter(|(_, s)| !s.removed_before)
    }
}

fn sha(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// sha256 of each `aoe send` message, to its sender (null outside a session).
pub(crate) fn read_sends(text: &str) -> HashMap<String, Option<String>> {
    text.lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter_map(|r| {
            let hash = r.get("sha256")?.as_str()?.to_owned();
            Some((
                hash,
                r.get("sender").and_then(Value::as_str).map(str::to_owned),
            ))
        })
        .collect()
}

/// Who sent a user message: `None` when he typed it, `Some(sender)` when an
/// `aoe send` delivered it.
fn sent_by<'a>(
    sends: &'a HashMap<String, Option<String>>,
    text: &str,
) -> Option<&'a Option<String>> {
    let trimmed = text.trim();
    [text.to_owned(), trimmed.to_owned(), format!("{trimmed}\n")]
        .iter()
        .find_map(|t| sends.get(&sha(t)))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Span {
    pub session: String,
    pub start: i64,
    pub end: i64,
}

/// His own time per session from the view rows: a touched row counts until
/// its browser's next row, at most [`TOUCH_MS`]; overlapping browsers count once.
pub(crate) fn touched(views: &[(String, i64, Option<String>)]) -> Vec<Span> {
    let mut by_client: BTreeMap<&str, Vec<(i64, Option<&String>)>> = BTreeMap::new();
    for (client, at, session) in views {
        by_client
            .entry(client)
            .or_default()
            .push((*at, session.as_ref()));
    }
    let mut spans: Vec<Span> = Vec::new();
    for rows in by_client.values_mut() {
        rows.sort_by_key(|r| r.0);
        for (i, (at, session)) in rows.iter().enumerate() {
            let Some(session) = session else { continue };
            let next = rows.get(i + 1).map_or(i64::MAX, |r| r.0);
            spans.push(Span {
                session: (*session).clone(),
                start: *at,
                end: next.min(at + TOUCH_MS),
            });
        }
    }
    spans.sort_by_key(|s| s.start);
    let mut out: Vec<Span> = Vec::new();
    for mut span in spans {
        if let Some(last) = out.last() {
            span.start = span.start.max(last.end);
        }
        if span.end <= span.start {
            continue;
        }
        match out.last_mut() {
            Some(last) if last.session == span.session && last.end == span.start => {
                last.end = span.end
            }
            _ => out.push(span),
        }
    }
    out
}

/// The session in front: the one he last opened or typed in, until another,
/// and at most [`FRONT_MS`] after his last action there. `end` caps the last.
pub(crate) fn front(acts: &[(i64, String)], end: i64) -> Vec<Span> {
    let mut out: Vec<Span> = Vec::new();
    let mut last_act = 0;
    for (at, session) in acts {
        match out.last_mut() {
            Some(cur) if &cur.session == session && *at - last_act <= FRONT_MS => {}
            cur => {
                if let Some(cur) = cur {
                    cur.end = (*at).min(last_act + FRONT_MS);
                }
                out.push(Span {
                    session: session.clone(),
                    start: *at,
                    end: 0,
                });
            }
        }
        last_act = *at;
    }
    if let Some(cur) = out.last_mut() {
        cur.end = (last_act + FRONT_MS).min(end).max(cur.start);
    }
    out
}

/// Spans of `[from, end)` with no `alive` line for longer than [`ALIVE_GAP_MS`].
pub(crate) fn unknown(alive: &[i64], from: i64, end: i64) -> Vec<(i64, i64)> {
    let mut out = Vec::new();
    let mut prev = from;
    for &at in alive.iter().chain(std::iter::once(&end)) {
        if at - prev > ALIVE_GAP_MS {
            out.push((prev, at));
        }
        prev = prev.max(at);
    }
    out
}

/// One session's transcript messages in the day, classified.
pub(crate) fn events_of(
    session: &str,
    messages: &[(i64, reading::Message)],
    sends: &HashMap<String, Option<String>>,
) -> Vec<Value> {
    messages
        .iter()
        .map(|(at, m)| match m.role {
            Role::User => match sent_by(sends, &m.text) {
                None => json!({"at": at, "kind": "sent", "session": session, "text": m.text}),
                Some(from) => {
                    json!({"at": at, "kind": "from", "session": session, "from": from, "text": m.text})
                }
            },
            Role::Assistant => {
                let text: String = m.text.chars().take(REPLY_CHARS).collect();
                json!({"at": at, "kind": "reply", "session": session, "text": text})
            }
        })
        .collect()
}

/// UTC days `[from, to)` touches, as `YYYY-MM-DD`.
pub(crate) fn utc_days(from: i64, to: i64) -> Vec<String> {
    let mut days = Vec::new();
    let mut at = from;
    while at < to + 86_400_000 {
        if let Some(t) = DateTime::<Utc>::from_timestamp_millis(at.min(to - 1)) {
            let d = t.format("%Y-%m-%d").to_string();
            if !days.contains(&d) {
                days.push(d);
            }
        }
        at += 86_400_000;
    }
    days
}

/// Assembles the replay from its parts.
pub(crate) fn assemble(log: &Log, mut events: Vec<Value>, from: i64, end: i64) -> Value {
    events.extend(
        log.opens
            .iter()
            .map(|(at, s)| json!({"at": at, "kind": "open", "session": s})),
    );
    events.sort_by_key(|e| e["at"].as_i64().unwrap_or(0));
    let acts: Vec<(i64, String)> = events
        .iter()
        .filter(|e| matches!(e["kind"].as_str(), Some("open" | "sent")))
        .filter_map(|e| Some((e["at"].as_i64()?, e["session"].as_str()?.to_owned())))
        .collect();
    let touched = touched(&log.views);
    let front = front(&acts, end);
    let mut totals: BTreeMap<&str, i64> = BTreeMap::new();
    for s in &touched {
        *totals.entry(&s.session).or_default() += s.end - s.start;
    }
    let mut totals: Vec<(&str, i64)> = totals.into_iter().collect();
    totals.sort_by(|a, b| b.1.cmp(&a.1));
    let named: BTreeMap<&String, &Seen> = log
        .sessions
        .iter()
        .filter(|(id, _)| events.iter().any(|e| e["session"].as_str() == Some(id)))
        .collect();
    json!({
        "from": from,
        "first": log.first,
        "sessions": named,
        "events": events,
        "touched": touched,
        "front": front,
        "totals": totals.iter().map(|(s, ms)| json!({
            "session": s,
            "task": log.sessions.get(*s).and_then(|x| x.task),
            "seconds": ms / 1000,
        })).collect::<Vec<_>>(),
        "unknown": unknown(&log.alive, from, end),
    })
}

/// The end of a transcript back to the first line written before `from_ms`,
/// up to its last complete line, and the byte offset just past that line:
/// transcripts are appended in time order, so a day never needs the whole file.
pub(crate) fn read_since(path: &Path, from_ms: i64) -> std::io::Result<(String, u64)> {
    read_since_by(path, from_ms, 4 << 20)
}

fn read_since_by(path: &Path, from_ms: i64, first_chunk: u64) -> std::io::Result<(String, u64)> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let mut chunk = first_chunk;
    loop {
        let start = len.saturating_sub(chunk);
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        (&mut file).take(len - start).read_to_end(&mut bytes)?;
        let whole = bytes.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
        let skip = if start > 0 {
            bytes
                .iter()
                .position(|b| *b == b'\n')
                .map_or(whole, |i| (i + 1).min(whole))
        } else {
            0
        };
        let body = String::from_utf8_lossy(&bytes[skip..whole]).into_owned();
        let first = body.lines().take(50).find_map(line_ms);
        if start == 0 || first.is_some_and(|t| t < from_ms) {
            return Ok((body, start + whole as u64));
        }
        chunk = chunk.saturating_mul(4);
    }
}

/// The complete lines appended to `path` after byte `start`, and the offset past them.
fn read_after(path: &Path, start: u64) -> std::io::Result<(String, u64)> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let whole = bytes.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
    Ok((
        String::from_utf8_lossy(&bytes[..whole]).into_owned(),
        start + whole as u64,
    ))
}

fn line_ms(line: &str) -> Option<i64> {
    let key = "\"timestamp\":\"";
    let rest = &line[line.find(key)? + key.len()..];
    ms(&rest[..rest.find('"')?])
}

/// The cheap answer from the activity log alone: own and front time, no messages.
pub(crate) fn totals_only(log: &Log, from: i64, end: i64) -> Value {
    let full = assemble(log, Vec::new(), from, end);
    json!({"from": from, "touched": full["touched"], "front": full["front"], "totals": full["totals"]})
}

/// Messages are kept this long; an older day is read but not kept.
const KEEP_MS: i64 = 8 * DAY_MS;
const DAY_MS: i64 = 86_400_000;
/// A transcript that was not found is looked for again after this.
const RELOOK_MS: i64 = 10 * 60_000;
/// The daemon keeps the last this-many hours warm, covering today in any zone.
const WARM_MS: i64 = 26 * 3_600_000;

struct Entry {
    /// Messages written from here on are all held.
    floor: i64,
    /// Bytes of the file read so far, always at a line end.
    read: u64,
    messages: Vec<(i64, reading::Message)>,
}

/// Each transcript's recent messages and where reading stopped, and where
/// each conversation's transcript is.
#[derive(Default)]
pub(crate) struct Cache {
    entries: HashMap<PathBuf, Entry>,
    located: HashMap<(String, String, String), (Option<PathBuf>, i64)>,
    live: HashMap<String, (Vec<PathBuf>, i64)>,
}

fn parse(tool: &str, text: &str, from: i64, now: i64) -> Vec<(i64, reading::Message)> {
    let days = utc_days(from, now + DAY_MS);
    reading::timed_messages(tool, text, &days, from, i64::MAX)
        .into_iter()
        .map(|(at, mut m)| {
            if m.role == Role::Assistant {
                m.text = m.text.chars().take(REPLY_CHARS).collect();
            }
            (at, m)
        })
        .collect()
}

impl Cache {
    /// The messages of `path` written in `[from, to)`, reading only what the cache lacks.
    pub(crate) fn messages(
        &mut self,
        tool: &str,
        path: &Path,
        from: i64,
        to: i64,
        now: i64,
    ) -> Vec<(i64, reading::Message)> {
        let Ok(len) = std::fs::metadata(path).map(|m| m.len()) else {
            return Vec::new();
        };
        let window = |m: &[(i64, reading::Message)]| -> Vec<(i64, reading::Message)> {
            m.iter()
                .filter(|(at, _)| *at >= from && *at < to)
                .cloned()
                .collect()
        };
        if let Some(e) = self.entries.get_mut(path) {
            if e.floor <= from && len >= e.read {
                if len > e.read {
                    if let Ok((text, read)) = read_after(path, e.read) {
                        e.messages.extend(parse(tool, &text, e.floor, now));
                        e.read = read;
                    }
                }
                let keep = now - KEEP_MS;
                if e.floor < keep {
                    e.messages.retain(|(at, _)| *at >= keep);
                    e.floor = keep;
                }
                return window(&e.messages);
            }
        }
        let Ok((text, read)) = read_since(path, from) else {
            return Vec::new();
        };
        let messages = parse(tool, &text, from, now);
        let out = window(&messages);
        if from >= now - KEEP_MS {
            self.entries.insert(
                path.to_owned(),
                Entry {
                    floor: from,
                    read,
                    messages,
                },
            );
        }
        out
    }

    /// A live session's transcripts in whatever config root it runs on, for a
    /// session whose conversations are not in the default store. Resolving them
    /// opens many directories, so the answer is kept for [`RELOOK_MS`].
    fn live(&mut self, inst: &crate::session::Instance, now: i64) -> Vec<PathBuf> {
        if let Some((paths, at)) = self.live.get(&inst.id) {
            if now - at < RELOOK_MS {
                return paths.clone();
            }
        }
        let paths = crate::session::conversation_carry::claude_transcript_paths(inst);
        self.live.insert(inst.id.clone(), (paths.clone(), now));
        paths
    }

    /// Where a conversation's transcript is, looked up once (a miss again after [`RELOOK_MS`]).
    fn locate(
        &mut self,
        tool: &str,
        conversation: &str,
        project: &str,
        home: &Path,
        now: i64,
    ) -> Option<PathBuf> {
        let key = (tool.to_owned(), conversation.to_owned(), project.to_owned());
        if let Some((found, at)) = self.located.get(&key) {
            match found {
                Some(p) if p.is_file() => return Some(p.clone()),
                None if now - at < RELOOK_MS => return None,
                _ => {}
            }
        }
        let found = crate::session::handoff::locate_transcript(tool, conversation, project, home);
        self.located.insert(key, (found.clone(), now));
        found
    }
}

static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);

/// The replay of `[from, to)`. Runs on the caller's thread and holds the cache
/// for the whole build, so builds never overlap.
pub(crate) fn build(from: i64, to: i64, instances: &[crate::session::Instance]) -> Option<Value> {
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let dir = crate::session::get_app_dir().ok()?;
    let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap_or_default();
    let log = read_log(&read("activity-log.jsonl"), from, to);
    let sends = read_sends(&read("sends.log"));
    let home = dirs::home_dir()?;
    let now = Utc::now().timestamp_millis();
    let since = std::time::UNIX_EPOCH + std::time::Duration::from_millis(from.max(0) as u64);
    let mut events = Vec::new();
    for (id, seen) in log.candidates() {
        let mut paths: Vec<PathBuf> = Vec::new();
        for c in &seen.conversations {
            paths.extend(cache.locate(&seen.tool, c, &seen.project, &home, now));
        }
        if paths.is_empty() {
            if let Some(inst) = instances.iter().find(|i| &i.id == id) {
                paths = cache.live(inst, now);
            }
        }
        paths.sort();
        paths.dedup();
        for path in paths {
            let fresh = std::fs::metadata(&path)
                .and_then(|m| m.modified())
                .is_ok_and(|m| m >= since);
            if fresh {
                let messages = cache.messages(&seen.tool, &path, from, to, now);
                events.extend(events_of(id, &messages, &sends));
            }
        }
    }
    drop(cache);
    Some(assemble(&log, events, from, to.min(now)))
}

/// How long a call waits for its build before answering "warming".
pub(crate) const WAIT: std::time::Duration = std::time::Duration::from_millis(1500);
/// A build finished after its caller stopped waiting is kept this long.
const KEPT_MS: i64 = 60_000;

static BUSY: AtomicBool = AtomicBool::new(false);
type Kept = Option<((i64, i64), i64, Value)>;
static KEPT: Mutex<Kept> = Mutex::new(None);

pub(crate) enum Answer {
    Ready(Value),
    Warming,
    Failed,
}

/// Clears [`BUSY`] when the build thread ends, even by a panic.
struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}

/// Starts `job` on a low-priority thread of its own unless a build is running.
fn start<T: Send + 'static>(name: &str, job: impl FnOnce() -> T + Send + 'static) -> bool {
    if BUSY.swap(true, Ordering::AcqRel) {
        return false;
    }
    let spawned = std::thread::Builder::new()
        .name(name.into())
        .spawn(move || {
            let _slot = Slot;
            crate::process::lower_this_thread();
            job();
        });
    if spawned.is_err() {
        BUSY.store(false, Ordering::Release);
    }
    spawned.is_ok()
}

/// The replay of `span` built by `job`, waiting at most `wait`; a slower or
/// overlapping build answers [`Answer::Warming`] and keeps going in the background.
pub(crate) async fn answer(
    span: (i64, i64),
    wait: std::time::Duration,
    job: impl FnOnce() -> Option<Value> + Send + 'static,
) -> Answer {
    let now = Utc::now().timestamp_millis();
    if let Some((s, at, v)) = &*KEPT.lock().unwrap_or_else(|e| e.into_inner()) {
        if *s == span && now - at < KEPT_MS {
            return Answer::Ready(v.clone());
        }
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let started = start("aoe-replay", move || {
        let built = job();
        if let Some(v) = &built {
            *KEPT.lock().unwrap_or_else(|e| e.into_inner()) =
                Some((span, Utc::now().timestamp_millis(), v.clone()));
        }
        let _ = tx.send(built);
    });
    if !started {
        return Answer::Warming;
    }
    match tokio::time::timeout(wait, rx).await {
        Ok(Ok(Some(v))) => Answer::Ready(v),
        Ok(_) => Answer::Failed,
        Err(_) => Answer::Warming,
    }
}

/// Keeps the last [`WARM_MS`] read, so today's replay costs almost nothing.
/// Skipped while a build is running.
pub(crate) fn warm(instances: Vec<crate::session::Instance>) {
    let now = Utc::now().timestamp_millis();
    start("aoe-replay-warm", move || {
        build(now - WARM_MS, now + 1, &instances);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_764_950_400_000;

    fn acts(rows: &[(i64, &str)]) -> Vec<(i64, String)> {
        rows.iter()
            .map(|(s, id)| (T0 + s * 1000, (*id).to_owned()))
            .collect()
    }

    fn span(id: &str, a: i64, b: i64) -> Span {
        Span {
            session: id.into(),
            start: T0 + a * 1000,
            end: T0 + b * 1000,
        }
    }

    #[test]
    fn own_time_counts_each_touched_view_until_the_next_row_at_most_two_minutes() {
        type Rows = Vec<(&'static str, i64, Option<&'static str>)>;
        let cases: Vec<(&str, Rows, Vec<Span>)> = vec![
            (
                "rows a minute apart join",
                vec![("c", 0, Some("a")), ("c", 60, Some("a")), ("c", 120, None)],
                vec![span("a", 0, 120)],
            ),
            (
                "a gap is capped at two minutes",
                vec![("c", 0, Some("a")), ("c", 600, None)],
                vec![span("a", 0, 120)],
            ),
            (
                "switching sessions ends the first",
                vec![("c", 0, Some("a")), ("c", 30, Some("b")), ("c", 60, None)],
                vec![span("a", 0, 30), span("b", 30, 60)],
            ),
            (
                "two browsers at once count once",
                vec![
                    ("p", 0, Some("a")),
                    ("l", 30, Some("a")),
                    ("p", 60, None),
                    ("l", 90, None),
                ],
                vec![span("a", 0, 90)],
            ),
        ];
        for (name, rows, want) in cases {
            let rows: Vec<(String, i64, Option<String>)> = rows
                .into_iter()
                .map(|(c, at, s)| (c.to_owned(), T0 + at * 1000, s.map(str::to_owned)))
                .collect();
            assert_eq!(touched(&rows), want, "{name}");
        }
    }

    #[test]
    fn the_session_in_front_holds_until_another_and_at_most_thirty_minutes() {
        let end = T0 + 86_400_000;
        let cases: Vec<(&str, Vec<(i64, &str)>, Vec<Span>)> = vec![
            (
                "held until another is opened",
                vec![(0, "a"), (600, "b")],
                vec![span("a", 0, 600), span("b", 600, 2400)],
            ),
            (
                "ends thirty minutes after his last action",
                vec![(0, "a"), (60, "a"), (4000, "b")],
                vec![span("a", 0, 1860), span("b", 4000, 5800)],
            ),
            (
                "the same session after a long pause starts a new span",
                vec![(0, "a"), (4000, "a")],
                vec![span("a", 0, 1800), span("a", 4000, 5800)],
            ),
        ];
        for (name, rows, want) in cases {
            assert_eq!(front(&acts(&rows), end), want, "{name}");
        }
    }

    #[test]
    fn a_minute_without_an_alive_line_is_unknown() {
        let s = |x: i64| T0 + x * 1000;
        assert_eq!(
            unknown(&[s(0), s(60), s(120), s(1000)], s(0), s(1060)),
            vec![(s(120), s(1000))]
        );
        assert_eq!(unknown(&[], s(0), s(600)), vec![(s(0), s(600))]);
    }

    #[test]
    fn a_message_an_aoe_send_delivered_is_not_his() {
        let mut sends = HashMap::new();
        sends.insert(
            sha("From 4ead: recap ready"),
            Some("4ead76e14ead76e1".to_owned()),
        );
        sends.insert(sha("cron ping\n"), None);
        let msg = |at, role, text: &str| {
            (
                at,
                reading::Message {
                    role,
                    text: text.into(),
                },
            )
        };
        let got = events_of(
            "s1",
            &[
                msg(1, Role::User, "should we post now?"),
                msg(2, Role::User, "From 4ead: recap ready"),
                msg(3, Role::User, "cron ping"),
                msg(4, Role::Assistant, &"x".repeat(700)),
            ],
            &sends,
        );
        let kinds: Vec<_> = got.iter().map(|e| e["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["sent", "from", "from", "reply"]);
        assert_eq!(got[1]["from"], "4ead76e14ead76e1");
        assert!(got[2]["from"].is_null());
        assert_eq!(got[3]["text"].as_str().unwrap().len(), REPLY_CHARS);
    }

    #[test]
    fn the_log_gives_touched_opens_and_the_last_title_and_skips_torn_lines() {
        let day = |t: &str| format!("2025-12-05T{t}Z");
        let from = ms(&day("08:00:00")).unwrap();
        let text = [
            json!({"ts": day("07:00:00"), "kind": "session", "id": "a", "title": "Old", "tool": "claude", "project": "/p", "conversation": "c1"}).to_string(),
            json!({"ts": day("07:00:00"), "kind": "session", "id": "gone", "title": "Gone", "removed": true}).to_string(),
            "{\"ts\":\"2025-12-05T08:00:01Z\",\"kind\":\"sess".to_owned(),
            json!({"ts": day("09:00:00"), "kind": "session", "id": "a", "title": "#42 New", "task": 42, "conversation": "c2"}).to_string(),
            json!({"ts": day("09:00:05"), "kind": "view", "client": "c", "session": "a", "active": true, "idle_s": 3}).to_string(),
            json!({"ts": day("09:00:10"), "kind": "view", "client": "c", "session": "a", "active": true, "idle_s": 121}).to_string(),
            json!({"ts": day("09:00:20"), "kind": "view", "client": "c", "session": "a", "active": false, "idle_s": 0}).to_string(),
            json!({"ts": day("09:01:00"), "kind": "alive"}).to_string(),
        ]
        .join("\n");
        let log = read_log(&text, from, from + 86_400_000);
        let a = &log.sessions["a"];
        assert_eq!((a.title.as_str(), a.task), ("#42 New", Some(42)));
        assert_eq!(a.conversations, ["c1", "c2"]);
        assert_eq!(
            log.opens,
            vec![(ms(&day("09:00:05")).unwrap(), "a".to_owned())]
        );
        assert_eq!(log.alive.len(), 4);
        let ids: Vec<_> = log.candidates().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, ["a"]);
    }

    #[test]
    fn a_transcript_is_read_back_only_to_the_day() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("t.jsonl");
        let line = |h: u32| {
            format!(
                "{{\"timestamp\":\"2026-12-05T{h:02}:00:00Z\",\"pad\":\"{}\"}}",
                "x".repeat(200)
            )
        };
        let text: Vec<String> = (0..24).map(line).collect();
        std::fs::write(&path, text.join("\n") + "\n").unwrap();
        let from = ms("2026-12-05T20:00:00Z").unwrap();
        let (got, end) = read_since_by(&path, from, 600).unwrap();
        assert_eq!(end, std::fs::metadata(&path).unwrap().len());
        assert!(got.contains("T20:00") && got.contains("T23:00"));
        assert!(!got.contains("T10:00"), "read far more than the day");
        let (all, _) = read_since_by(&path, 0, 600).unwrap();
        assert!(all.starts_with(&line(0)));
    }

    #[test]
    fn a_transcript_is_read_once_and_then_only_what_was_appended() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("t.jsonl");
        let line = |h: u32, text: &str| {
            json!({"timestamp": format!("2026-12-05T{h:02}:00:00Z"), "type": "user",
                "message": {"content": text}})
            .to_string()
                + "\n"
        };
        std::fs::write(&path, line(9, "first")).unwrap();
        let from = ms("2026-12-05T08:00:00Z").unwrap();
        let now = from + 3_600_000 * 4;
        let mut cache = Cache::default();
        let texts = |c: &mut Cache| -> Vec<String> {
            c.messages("claude", &path, from, from + DAY_MS, now)
                .into_iter()
                .map(|(_, m)| m.text)
                .collect()
        };
        assert_eq!(texts(&mut cache), ["first"]);
        // A half-written line is not read until it ends.
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        use std::io::Write;
        file.write_all(line(10, "second").as_bytes()).unwrap();
        file.write_all(b"{\"timestamp\":\"2026-12-05T11").unwrap();
        assert_eq!(texts(&mut cache), ["first", "second"]);
        file.write_all(b":00:00Z\",\"type\":\"user\",\"message\":{\"content\":\"third\"}}\n")
            .unwrap();
        assert_eq!(texts(&mut cache), ["first", "second", "third"]);
        assert_eq!(
            cache.entries[&path].read,
            std::fs::metadata(&path).unwrap().len()
        );
    }

    #[test]
    fn totals_are_touched_seconds_per_session_most_first() {
        let at = |s: i64| T0 + s * 1000;
        let view = |s: i64, id: Option<&str>| ("c".to_owned(), at(s), id.map(str::to_owned));
        let log = Log {
            views: vec![
                view(0, Some("a")),
                view(60, Some("b")),
                view(150, Some("b")),
                view(200, None),
            ],
            ..Log::default()
        };
        let out = assemble(&log, Vec::new(), T0, T0 + 86_400_000);
        assert_eq!(out["totals"][0]["session"], "b");
        assert_eq!(out["totals"][0]["seconds"], 140);
        assert_eq!(out["totals"][1]["seconds"], 60);
        let cheap = totals_only(&log, T0, T0 + 86_400_000);
        assert_eq!(cheap["totals"], out["totals"]);
        assert!(cheap.get("events").is_none());
    }

    #[tokio::test]
    async fn a_first_replay_after_a_start_answers_warming_instead_of_waiting() {
        use std::time::Duration;
        let slow = |v: i64| {
            move || {
                std::thread::sleep(Duration::from_millis(300));
                Some(serde_json::json!(v))
            }
        };
        let span = (T0, T0 + DAY_MS);
        let wait = Duration::from_millis(50);
        assert!(
            matches!(answer(span, wait, slow(1)).await, Answer::Warming),
            "a cold build answers warming"
        );
        let t = std::time::Instant::now();
        assert!(
            matches!(answer(span, wait, slow(2)).await, Answer::Warming),
            "a build already running answers warming"
        );
        assert!(
            t.elapsed() < Duration::from_millis(40),
            "without starting or waiting on a second build"
        );
        tokio::time::sleep(Duration::from_millis(400)).await;
        match answer(span, wait, slow(3)).await {
            Answer::Ready(v) => assert_eq!(
                v,
                serde_json::json!(1),
                "the finished build is answered at once"
            ),
            _ => panic!("the kept build should be ready"),
        }
        match answer((T0, T0 + 1), Duration::from_secs(2), || {
            Some(serde_json::json!(4))
        })
        .await
        {
            Answer::Ready(v) => assert_eq!(
                v,
                serde_json::json!(4),
                "a quick build is answered in the same call"
            ),
            _ => panic!("a quick build should be ready"),
        }
    }
}
