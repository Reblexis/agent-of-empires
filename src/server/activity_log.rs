//! Append-only record of dashboard use. Contract: docs/guides/activity-log.md.

use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::{json, Value};

use super::state::AppState;
use crate::session::Instance;

const FILE: &str = "activity-log.jsonl";
const SAMPLE: Duration = Duration::from_secs(10);
const REPEAT_SECS: i64 = 60;

fn append(dir: &Path, rows: &[Value]) -> std::io::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut text = String::new();
    for row in rows {
        text.push_str(&row.to_string());
        text.push('\n');
    }
    let mut options = std::fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(dir.join(FILE))?.write_all(text.as_bytes())
}

async fn write(rows: Vec<Value>) {
    if rows.is_empty() {
        return;
    }
    let result = tokio::task::spawn_blocking(move || {
        let dir = crate::session::get_app_dir().map_err(std::io::Error::other)?;
        append(&dir, &rows)
    })
    .await;
    match result {
        Ok(Ok(())) => {}
        Ok(Err(e)) => tracing::warn!(target: "server.activity_log", "write failed: {e}"),
        Err(e) => tracing::warn!(target: "server.activity_log", "write task failed: {e}"),
    }
}

#[derive(Clone, PartialEq)]
struct View {
    session: Option<String>,
    active: bool,
    touched: bool,
}

type Views = HashMap<String, (View, DateTime<Utc>)>;

fn view_row(
    views: &mut Views,
    client: &str,
    session: Option<String>,
    active: bool,
    idle_s: Option<u64>,
    now: DateTime<Utc>,
) -> Option<Value> {
    let session = session.filter(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()));
    let view = View {
        session,
        active,
        touched: idle_s.is_some_and(|s| s < 60),
    };
    if let Some((last, at)) = views.get(client) {
        if *last == view && (now - *at).num_seconds() < REPEAT_SECS {
            return None;
        }
    }
    let row = json!({"ts": now.to_rfc3339(), "kind": "view", "client": client,
        "session": view.session, "active": active, "idle_s": idle_s});
    views.retain(|_, (_, at)| (now - *at).num_days() < 1);
    views.insert(client.to_owned(), (view, now));
    Some(row)
}

static VIEWS: LazyLock<Mutex<Views>> = LazyLock::new(Default::default);

/// One browser's heartbeat. Never fails the request it came on.
pub(crate) fn record_view(
    client: [u8; 32],
    session: Option<String>,
    active: bool,
    idle_s: Option<u64>,
) {
    let id: String = client[..4].iter().map(|b| format!("{b:02x}")).collect();
    let row = {
        let mut views = VIEWS.lock().unwrap_or_else(|e| e.into_inner());
        view_row(&mut views, &id, session, active, idle_s, Utc::now())
    };
    if let Some(row) = row {
        tokio::spawn(write(vec![row]));
    }
}

type Known = HashMap<String, Value>;

fn session_state(inst: &Instance) -> Value {
    json!({"title": inst.title, "status": inst.status.as_str(), "tool": inst.tool,
        "project": inst.project_path, "parent": inst.parent_session_id,
        "conversation": inst.agent_session_id, "created": inst.created_at.to_rfc3339(),
        "task": inst.own_task()})
}

fn row(id: &str, state: &Value, removed: bool, now: DateTime<Utc>) -> Value {
    let mut out = json!({"ts": now.to_rfc3339(), "kind": "session", "id": id, "removed": removed});
    if let (Some(out), Some(state)) = (out.as_object_mut(), state.as_object()) {
        out.extend(state.clone());
    }
    out
}

fn session_rows(known: &mut Known, instances: &[Instance], now: DateTime<Utc>) -> Vec<Value> {
    let current: Known = instances
        .iter()
        .filter(|i| i.archived_at.is_none() && i.trashed_at.is_none())
        .map(|i| (i.id.clone(), session_state(i)))
        .collect();
    let mut rows: Vec<Value> = current
        .iter()
        .filter(|(id, state)| known.get(*id) != Some(state))
        .map(|(id, state)| row(id, state, false, now))
        .collect();
    rows.extend(
        known
            .iter()
            .filter(|(id, _)| !current.contains_key(*id))
            .map(|(id, state)| row(id, state, true, now)),
    );
    *known = current;
    rows
}

pub(crate) fn spawn(state: Arc<AppState>) {
    crate::task_util::spawn_supervised(
        "server.activity_log",
        crate::task_util::PanicPolicy::Log,
        async move {
            let mut known = Known::new();
            let mut alive: Option<DateTime<Utc>> = None;
            let mut tick = tokio::time::interval(SAMPLE);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                let now = Utc::now();
                let mut rows = session_rows(&mut known, &state.instances.read().await, now);
                if alive.is_none_or(|at| (now - at).num_seconds() >= REPEAT_SECS) {
                    rows.push(
                        json!({"ts": now.to_rfc3339(), "kind": "alive", "start": alive.is_none()}),
                    );
                    alive = Some(now);
                    super::replay::warm(state.instances.read().await.clone());
                }
                write(rows).await;
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "8c9235711bc24df2";

    #[test]
    fn a_view_is_written_on_change_and_at_least_once_a_minute() {
        let mut views = Views::new();
        let t = Utc::now();
        let mut at = |secs, session: &str, active, idle| {
            view_row(
                &mut views,
                "c1",
                Some(session.to_owned()),
                active,
                Some(idle),
                t + chrono::Duration::seconds(secs),
            )
        };
        assert_eq!(at(0, A, true, 0).unwrap()["session"], A);
        assert!(at(10, A, true, 10).is_none());
        assert!(at(20, "57871537aaaaaaaa", true, 0).is_some());
        assert!(at(30, "57871537aaaaaaaa", true, 61).is_some());
        assert!(at(40, "57871537aaaaaaaa", false, 61).is_some());
        assert!(at(99, "57871537aaaaaaaa", false, 120).is_none());
        assert!(at(100, "57871537aaaaaaaa", false, 120).is_some());
    }

    #[test]
    fn a_view_never_records_anything_but_a_session_id() {
        let mut views = Views::new();
        let row = view_row(
            &mut views,
            "c1",
            Some("../secret text".into()),
            true,
            None,
            Utc::now(),
        );
        assert!(row.unwrap()["session"].is_null());
    }

    #[test]
    fn a_session_is_written_when_it_changes_and_when_it_goes() {
        let mut known = Known::new();
        let now = Utc::now();
        let mut inst = Instance::new("One", "/tmp/p");
        let id = inst.id.clone();
        assert_eq!(session_rows(&mut known, &[inst.clone()], now).len(), 1);
        assert!(session_rows(&mut known, &[inst.clone()], now).is_empty());
        inst.status = crate::session::Status::Running;
        let rows = session_rows(&mut known, &[inst.clone()], now);
        assert_eq!(rows[0]["status"], "running");
        assert!(rows[0]["task"].is_null());
        inst.title = "#42 One".into();
        let rows = session_rows(&mut known, &[inst.clone()], now);
        assert_eq!(rows[0]["task"], 42);
        inst.trashed_at = Some(now);
        let rows = session_rows(&mut known, &[inst], now);
        assert_eq!(
            (rows[0]["id"].as_str(), rows[0]["removed"].as_bool()),
            (Some(id.as_str()), Some(true))
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_log_is_private_to_its_owner() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        append(tmp.path(), &[json!({"kind": "alive"})]).unwrap();
        append(tmp.path(), &[json!({"kind": "alive"})]).unwrap();
        let path = tmp.path().join(FILE);
        assert_eq!(std::fs::read_to_string(&path).unwrap().lines().count(), 2);
        assert_eq!(
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}
