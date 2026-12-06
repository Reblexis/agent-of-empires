//! One day of his work replayed from the activity log, the send log and the
//! agents' transcripts. Contract: docs/guides/activity-log.md, "Replay".

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::session::reading::{self, Role};

/// An `open` or `sent` counts the minute that follows it.
const TOUCH_MS: i64 = 60_000;
/// Touched spans of one session closer than this join.
const JOIN_MS: i64 = 120_000;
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
    for row in text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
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
                        .is_some_and(|s| s < 60);
                if let (true, Some(session)) =
                    (touched, row.get("session").and_then(Value::as_str))
                {
                    log.opens.push((at, session.to_owned()));
                }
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
            Some((hash, r.get("sender").and_then(Value::as_str).map(str::to_owned)))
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

/// His time per session from his actions (time-ordered `open`s and `sent`s).
pub(crate) fn touched(acts: &[(i64, String)]) -> Vec<Span> {
    let mut out: Vec<Span> = Vec::new();
    for (at, session) in acts {
        match out.last_mut() {
            Some(last) if &last.session == session && *at - last.end < JOIN_MS => {
                last.end = last.end.max(at + TOUCH_MS);
            }
            last => {
                if let Some(last) = last {
                    last.end = last.end.min(*at);
                }
                out.push(Span {
                    session: session.clone(),
                    start: *at,
                    end: at + TOUCH_MS,
                });
            }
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
    let touched = touched(&acts);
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

/// Where a session's transcripts are: each recorded conversation, in the
/// agent's default store, or `extra` (the live session's own roots).
pub(crate) fn transcripts(seen: &Seen, home: &Path, extra: &[PathBuf]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = extra.to_vec();
    for c in &seen.conversations {
        if let Some(p) =
            crate::session::handoff::locate_transcript(&seen.tool, c, &seen.project, home)
        {
            out.push(p);
        }
    }
    out.sort();
    out.dedup();
    out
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
    fn touched_time_counts_the_minute_after_each_action_and_joins_gaps_under_two_minutes() {
        let cases: Vec<(&str, Vec<(i64, &str)>, Vec<Span>)> = vec![
            ("one action, one minute", vec![(0, "a")], vec![span("a", 0, 60)]),
            (
                "a gap under two minutes joins",
                vec![(0, "a"), (150, "a")],
                vec![span("a", 0, 210)],
            ),
            (
                "a gap of two minutes or more splits",
                vec![(0, "a"), (180, "a")],
                vec![span("a", 0, 60), span("a", 180, 240)],
            ),
            (
                "switching ends the last span, never counting both",
                vec![(0, "a"), (30, "b")],
                vec![span("a", 0, 30), span("b", 30, 90)],
            ),
        ];
        for (name, rows, want) in cases {
            assert_eq!(touched(&acts(&rows)), want, "{name}");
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
        sends.insert(sha("From 4ead: recap ready"), Some("4ead76e14ead76e1".to_owned()));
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
            json!({"ts": day("09:00:10"), "kind": "view", "client": "c", "session": "a", "active": true, "idle_s": 90}).to_string(),
            json!({"ts": day("09:00:20"), "kind": "view", "client": "c", "session": "a", "active": false, "idle_s": 0}).to_string(),
            json!({"ts": day("09:01:00"), "kind": "alive"}).to_string(),
        ]
        .join("\n");
        let log = read_log(&text, from, from + 86_400_000);
        let a = &log.sessions["a"];
        assert_eq!((a.title.as_str(), a.task), ("#42 New", Some(42)));
        assert_eq!(a.conversations, ["c1", "c2"]);
        assert_eq!(log.opens, vec![(ms(&day("09:00:05")).unwrap(), "a".to_owned())]);
        assert_eq!(log.alive.len(), 4);
        let ids: Vec<_> = log.candidates().map(|(id, _)| id.as_str()).collect();
        assert_eq!(ids, ["a"]);
    }

    #[test]
    fn totals_are_touched_seconds_per_session_most_first() {
        let log = Log::default();
        let at = |s: i64| T0 + s * 1000;
        let events = vec![
            json!({"at": at(0), "kind": "sent", "session": "a", "text": "hi"}),
            json!({"at": at(100), "kind": "sent", "session": "b", "text": "hi"}),
            json!({"at": at(130), "kind": "sent", "session": "b", "text": "hi"}),
            json!({"at": at(140), "kind": "reply", "session": "b", "text": "ok"}),
        ];
        let out = assemble(&log, events, T0, T0 + 86_400_000);
        assert_eq!(out["totals"][0]["session"], "b");
        assert_eq!(out["totals"][0]["seconds"], 90);
        assert_eq!(out["totals"][1]["seconds"], 60);
    }
}
