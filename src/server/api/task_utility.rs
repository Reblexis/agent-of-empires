//! The Utility tab's API and the refresh schedule. Contract: docs/guides/task-utility.md.

use std::sync::Arc;
use std::time::Duration;

use axum::{
    extract::{Path, State},
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::planner;
use crate::server::state::AppState;
use crate::session::{
    send_queue, task_utility as store, try_acquire_storage_flock, Instance, Status, StorageFlock,
};

const CHECK_EVERY: Duration = Duration::from_secs(300);

fn reply(status: StatusCode, body: Value) -> Response {
    (status, [(CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

/// The task's main session: the oldest live session on the task whose parent is not on the same task.
fn main_session(instances: &[Instance], task: u64) -> Option<&Instance> {
    let on_task = |i: &Instance| i.own_task().map(u64::from) == Some(task);
    instances
        .iter()
        .filter(|i| !i.is_trashed() && !i.is_archived() && on_task(i))
        .filter(|i| {
            i.parent_session_id
                .as_deref()
                .and_then(|p| instances.iter().find(|x| x.id == p))
                .is_none_or(|parent| !on_task(parent))
        })
        .min_by_key(|i| i.created_at)
}

/// A task is active while a live session on it, or on a task inside it, is running or waiting for an answer.
fn active(instances: &[Instance], open: &[planner::OpenTask], task: u64) -> bool {
    let mut tree = vec![task];
    let mut i = 0;
    while i < tree.len() {
        let n = tree[i];
        for t in open.iter().filter(|t| t.parent == Some(n)) {
            if !tree.contains(&t.number) {
                tree.push(t.number);
            }
        }
        i += 1;
    }
    instances.iter().any(|s| {
        !s.is_trashed()
            && !s.is_archived()
            && matches!(s.status, Status::Running | Status::Waiting)
            && s.own_task().is_some_and(|t| tree.contains(&u64::from(t)))
    })
}

async fn with_store<T: Send + 'static>(
    f: impl FnOnce(&mut store::Store) -> T + Send + 'static,
) -> std::io::Result<T> {
    tokio::task::spawn_blocking(move || {
        let dir = crate::session::get_app_dir().map_err(std::io::Error::other)?;
        let mut s = store::load(&dir)?;
        let before = s.clone();
        let out = f(&mut s);
        if s != before {
            store::save(&dir, &s)?;
        }
        Ok(out)
    })
    .await
    .map_err(std::io::Error::other)?
}

fn refresh_command(
    exe: std::path::PathBuf,
    profile: &str,
    id: &str,
    message: &str,
    previous: Option<chrono::DateTime<Utc>>,
) -> tokio::process::Command {
    let mut send = tokio::process::Command::new(exe);
    if !profile.is_empty() {
        send.args(["-p", profile]);
    }
    // The last saved request advances only after send succeeds. A lost
    // acknowledgment or failed save must retry the same native queue item.
    let source = json!([profile, id, message, previous]);
    let digest: String = Sha256::digest(source.to_string())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let delivery_id = format!("utility:{digest}");
    send.args(["send", id, message, "--delivery-id", &delivery_id]);
    send
}

enum Refresh {
    Pending(store::Asked),
    Send(StorageFlock, Option<chrono::DateTime<Utc>>),
}

fn begin_refresh(
    dir: &std::path::Path,
    root: &std::path::Path,
    task: u64,
    owner: &str,
    terms: &[String],
) -> anyhow::Result<Refresh> {
    // Keep the queue check, child send and saved request together across daemons.
    let lock = try_acquire_storage_flock(dir, &format!(".utility-{task}.lock"))?
        .ok_or_else(|| anyhow::anyhow!("refresh in progress"))?;
    let previous = store::load(dir)?
        .remove(&task)
        .and_then(|entry| entry.asked);
    // The ordered task header predates delivery IDs and optional forecast notes.
    let prefix = format!("Utility refresh for task #{task}. Its terms, in order:\n");
    let queued = |session: &str| send_queue::has_pending_prefix(root, session, &prefix);
    if let Some(asked) = &previous {
        if asked.session != owner && queued(&asked.session)? {
            anyhow::bail!("previous owner still has a queued refresh");
        }
    }
    if queued(owner)? {
        return previous
            .filter(|a| a.session == owner && a.terms == terms)
            .map(Refresh::Pending)
            .ok_or_else(|| anyhow::anyhow!("queued refresh does not match the saved request"));
    }
    Ok(Refresh::Send(lock, previous.map(|a| a.at)))
}

/// Ask the task's main session for its estimate, through the `aoe send` queue.
async fn ask(
    state: &AppState,
    task: u64,
    utility: &Value,
    scheduled: bool,
) -> Result<store::Asked, StatusCode> {
    let (Some(keys), Some(message)) = (
        store::term_keys(utility),
        store::request_message(task, utility),
    ) else {
        return Err(StatusCode::NOT_FOUND);
    };
    let (id, profile, claude_terminal) = {
        let instances = state.instances.read().await;
        let main = main_session(&instances, task).ok_or(StatusCode::CONFLICT)?;
        (
            main.id.clone(),
            main.source_profile.clone(),
            main.tool == "claude" && !main.is_structured(),
        )
    };
    let exe = std::env::current_exe().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let (_lock, previous) = if claude_terminal {
        let owner = id.clone();
        let terms = keys.clone();
        let refresh = tokio::task::spawn_blocking(move || {
            begin_refresh(
                &crate::session::get_app_dir()?,
                &send_queue::queue_root()?,
                task,
                &owner,
                &terms,
            )
        })
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .map_err(|e| {
            tracing::warn!(target: "server.task_utility", task, %e, "refresh held");
            StatusCode::SERVICE_UNAVAILABLE
        })?;
        match refresh {
            Refresh::Pending(asked) => return Ok(asked),
            Refresh::Send(lock, at) => (Some(lock), at),
        }
    } else {
        let previous = with_store(move |s| s.get(&task)?.asked.as_ref().map(|a| a.at))
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        (None, previous)
    };
    let sent = refresh_command(exe, &profile, &id, &message, previous)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    if !sent.success() {
        return Err(StatusCode::BAD_GATEWAY);
    }
    with_store(move |s| store::ask(s, task, &id, keys, scheduled, Utc::now()))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

pub async fn get_task_utility(
    State(state): State<Arc<AppState>>,
    Path(task): Path<u64>,
) -> Response {
    if state.cityhall_mode {
        return super::cityhall_response();
    }
    let utility = match planner::task_utility(task).await {
        Ok(u) => u,
        Err(()) => {
            return reply(
                StatusCode::BAD_GATEWAY,
                json!({"error": "planner_unavailable"}),
            )
        }
    };
    let (source, utility) = utility.unzip();
    let entry = match with_store(move |s| s.get(&task).cloned()).await {
        Ok(e) => e,
        Err(_) => {
            return reply(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({"error": "store_unreadable"}),
            )
        }
    };
    let keys = utility
        .as_ref()
        .and_then(store::term_keys)
        .unwrap_or_default();
    let open = planner::open_tasks().await.unwrap_or_default();
    let (has_main, is_active) = {
        let instances = state.instances.read().await;
        (
            main_session(&instances, task).is_some(),
            open.iter().any(|t| t.number == task) && active(&instances, &open, task),
        )
    };
    let next_at = (utility.is_some() && has_main)
        .then(|| store::next_at(entry.as_ref(), &keys, is_active, Utc::now()))
        .flatten();
    let (asked, estimate) = entry.map(|e| (e.asked, e.estimate)).unwrap_or_default();
    reply(
        StatusCode::OK,
        json!({
            "utility": utility,
            "source":source,
            "terms": keys,
            "estimate": estimate,
            "asked": asked,
            "next_at": next_at,
            "can_refresh": has_main && !state.read_only,
        }),
    )
}

pub async fn post_task_utility_refresh(
    State(state): State<Arc<AppState>>,
    Path(task): Path<u64>,
) -> Response {
    if state.cityhall_mode {
        return super::cityhall_response();
    }
    if state.read_only {
        return super::read_only_response();
    }
    let utility = match planner::task_utility(task).await {
        Ok(Some((_, u))) => u,
        Ok(None) => return reply(StatusCode::NOT_FOUND, json!({"error": "no_utility"})),
        Err(()) => {
            return reply(
                StatusCode::BAD_GATEWAY,
                json!({"error": "planner_unavailable"}),
            )
        }
    };
    match ask(&state, task, &utility, false).await {
        Ok(asked) => reply(StatusCode::ACCEPTED, json!({"asked": asked})),
        Err(StatusCode::CONFLICT) => {
            reply(StatusCode::CONFLICT, json!({"error": "no_main_session"}))
        }
        Err(status) => reply(status, json!({"error": "refresh_failed"})),
    }
}

/// Every [`CHECK_EVERY`], note each open task's completion and ask each active one with a utility and a
/// main session whose refresh is due.
pub fn spawn(state: Arc<AppState>) {
    if state.read_only || state.cityhall_mode {
        return;
    }
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(CHECK_EVERY).await;
            let Ok(mut open) = planner::open_tasks().await else {
                continue;
            };
            // Closed parents are absent from the open list. Only fetch missing
            // chains for tasks with a session that could answer a request.
            let inheriting: Vec<usize> = {
                let instances = state.instances.read().await;
                open.iter()
                    .enumerate()
                    .filter(|(_, t)| {
                        t.utility.is_none()
                            && t.parent.is_some()
                            && main_session(&instances, t.number).is_some()
                    })
                    .map(|(i, _)| i)
                    .collect()
            };
            for i in inheriting {
                let number = open[i].number;
                open[i].utility = if let Some(source) = planner::formula_source(&open, number) {
                    open.iter()
                        .find(|t| t.number == source)
                        .and_then(|t| t.utility.clone())
                } else if active(&*state.instances.read().await, &open, number) {
                    planner::task_utility(number)
                        .await
                        .ok()
                        .flatten()
                        .map(|(_, u)| u)
                } else {
                    None
                };
            }
            let progress: Vec<(u64, Option<f64>)> = open
                .iter()
                .filter(|t| t.utility.is_some())
                .map(|t| (t.number, t.progress))
                .collect();
            let Ok(entries) = with_store(move |s| {
                for (task, p) in progress {
                    store::observe_progress(s, task, p);
                }
                s.clone()
            })
            .await
            else {
                continue;
            };
            let now = Utc::now();
            for t in &open {
                let (task, Some(utility)) = (t.number, &t.utility) else {
                    continue;
                };
                let Some(keys) = store::term_keys(utility) else {
                    continue;
                };
                let due = {
                    let instances = state.instances.read().await;
                    main_session(&instances, task).is_some()
                        && store::next_at(
                            entries.get(&task),
                            &keys,
                            active(&instances, &open, task),
                            now,
                        )
                        .is_some_and(|at| at <= now)
                };
                if !due {
                    continue;
                }
                if let Err(status) = ask(&state, task, utility, true).await {
                    tracing::warn!(target: "server.task_utility", task, %status, "refresh request failed");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thirty_minute_expiry_does_not_duplicate_a_still_queued_claude_refresh() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("send-queue");
        let keys = vec!["Z[2027-03]".to_owned()];
        let mut s = store::Store::new();
        let at = Utc::now() - chrono::Duration::hours(2);
        let asked = store::ask(&mut s, 7, "owner", keys.clone(), true, at);
        store::save(dir.path(), &s).unwrap();
        let enqueue = |owner: &str, task: u64| {
            let message = format!(
                "Utility refresh for task #{task}. Its terms, in order:\n1. Z[2027-03]\nLegacy wording"
            );
            let item = send_queue::Queued {
                message,
                sender: None,
                reply_to: None,
            };
            send_queue::enqueue_in(&root, owner, &item)
                .unwrap()
                .expect("fixture inserts a new request")
        };
        enqueue("owner", 70);
        enqueue("other", 7);
        let begin = || begin_refresh(dir.path(), &root, 7, "owner", &keys);
        let first = begin().unwrap();
        assert!(matches!(first, Refresh::Send(_, Some(t)) if t == at));
        assert!(begin().is_err(), "a concurrent caller cannot send twice");
        drop(first);
        let pending = enqueue("owner", 7);
        for _ in 0..2 {
            assert!(matches!(begin().unwrap(), Refresh::Pending(a) if a == asked));
        }
        assert!(begin_refresh(dir.path(), &root, 7, "owner", &[]).is_err());
        assert!(begin_refresh(dir.path(), &root, 7, "replacement", &keys).is_err());
        assert_eq!(store::load(dir.path()).unwrap(), s);
        std::fs::write(&pending, b"unreadable").unwrap();
        assert!(begin().is_err());
        std::fs::remove_file(pending).unwrap();
        assert!(matches!(begin().unwrap(), Refresh::Send(_, _)));
    }

    #[test]
    fn codex_utility_refresh_retries_reuse_delivery_id_until_the_request_is_saved() {
        let utility =
            json!({"terms":[{"metric":"Z","date":"2027-03"},{"metric":"A","date":"2027-01"}]});
        let message = store::request_message(7, &utility).unwrap();
        let args = |previous| {
            let cmd = refresh_command("aoe".into(), "work", "owner", &message, previous);
            cmd.as_std()
                .get_args()
                .map(|arg| arg.to_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        let first = args(None);
        assert_eq!(first[..5], ["-p", "work", "send", "owner", &message]);
        assert_eq!(first.get(5).map(String::as_str), Some("--delivery-id"));
        assert!(!first[6].is_empty());
        assert_eq!(args(None), first);
        let mut s = store::Store::new();
        let mut last = first;
        for (second, scheduled) in [(1, true), (2, false)] {
            let asked = store::ask(
                &mut s,
                7,
                "owner",
                store::term_keys(&utility).unwrap(),
                scheduled,
                chrono::DateTime::from_timestamp(second, 0).unwrap(),
            );
            let next = args(Some(asked.at));
            assert_ne!(last[6], next[6]);
            assert_eq!(next, args(Some(asked.at)));
            last = next;
        }
    }

    // Viktor, 6 Dec 2026: "the refresh should happen by the owning session asking the agent to give their best
    // estimate".
    #[test]
    fn a_refresh_asks_the_oldest_live_session_on_the_task_that_is_not_a_subsession_on_it() {
        let session = |id: &str, task: Option<u32>, parent: Option<&str>, age: i64| {
            let mut i = Instance::new(id, "/tmp/x");
            i.id = id.to_owned();
            i.task = task;
            i.parent_session_id = parent.map(str::to_owned);
            i.created_at = Utc::now() - chrono::Duration::hours(age);
            i
        };
        let cases: [(Vec<Instance>, Option<&str>); 4] = [
            (
                vec![
                    session("a", Some(7), None, 1),
                    session("b", Some(7), None, 3),
                ],
                Some("b"),
            ),
            // An older subsession of a session on the same task is not the main session.
            (
                vec![
                    session("a", Some(7), None, 1),
                    session("b", Some(7), Some("a"), 3),
                ],
                Some("a"),
            ),
            // A subsession whose parent is on another task leads this one.
            (
                vec![
                    session("a", Some(8), None, 5),
                    session("b", Some(7), Some("a"), 3),
                ],
                Some("b"),
            ),
            (vec![session("a", Some(8), None, 1)], None),
        ];
        for (instances, want) in cases {
            assert_eq!(main_session(&instances, 7).map(|i| i.id.as_str()), want);
        }
    }

    // Viktor, 7 Dec 2026 (via Block 2): the safety-net refresh "stops when the task is not active".
    #[test]
    fn a_task_is_active_while_a_session_on_it_or_a_task_inside_it_is_running_or_waiting() {
        let session = |task: u32, status: Status| {
            let mut i = Instance::new("s", "/tmp/x");
            i.task = Some(task);
            i.status = status;
            i
        };
        let open = |number, parent| planner::OpenTask {
            number,
            parent,
            utility: None,
            progress: None,
        };
        let tree = [
            open(7, None),
            open(8, Some(7)),
            open(9, Some(8)),
            open(10, None),
        ];
        let cases = [
            (session(7, Status::Running), true),
            (session(7, Status::Waiting), true),
            (session(7, Status::Idle), false),
            (session(9, Status::Running), true),
            (session(10, Status::Running), false),
        ];
        for (s, want) in cases {
            assert_eq!(
                active(&[s.clone()], &tree, 7),
                want,
                "{:?} on {:?}",
                s.status,
                s.task
            );
        }
    }
}
