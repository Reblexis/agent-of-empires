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

use super::planner;
use crate::server::state::AppState;
use crate::session::{task_utility as store, Instance};

const CHECK_EVERY: Duration = Duration::from_secs(600);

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

/// Ask the task's main session for its estimate, through the `aoe send` queue.
async fn ask(state: &AppState, task: u64, utility: &Value) -> Result<store::Asked, StatusCode> {
    let (Some(keys), Some(message)) = (
        store::term_keys(utility),
        store::request_message(task, utility),
    ) else {
        return Err(StatusCode::NOT_FOUND);
    };
    let (id, profile) = {
        let instances = state.instances.read().await;
        let main = main_session(&instances, task).ok_or(StatusCode::CONFLICT)?;
        (main.id.clone(), main.source_profile.clone())
    };
    let exe = std::env::current_exe().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut send = tokio::process::Command::new(exe);
    if !profile.is_empty() {
        send.args(["-p", &profile]);
    }
    let sent = send
        .args(["send", &id, &message])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    if !sent.success() {
        return Err(StatusCode::BAD_GATEWAY);
    }
    with_store(move |s| store::ask(s, task, &id, keys, Utc::now()))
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
    let has_main = main_session(&state.instances.read().await, task).is_some();
    let next_at =
        (utility.is_some() && has_main).then(|| store::next_at(entry.as_ref(), &keys, Utc::now()));
    let (asked, estimate) = entry.map(|e| (e.asked, e.estimate)).unwrap_or_default();
    reply(
        StatusCode::OK,
        json!({
            "utility": utility,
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
        Ok(Some(u)) => u,
        Ok(None) => return reply(StatusCode::NOT_FOUND, json!({"error": "no_utility"})),
        Err(()) => {
            return reply(
                StatusCode::BAD_GATEWAY,
                json!({"error": "planner_unavailable"}),
            )
        }
    };
    match ask(&state, task, &utility).await {
        Ok(asked) => reply(StatusCode::ACCEPTED, json!({"asked": asked})),
        Err(StatusCode::CONFLICT) => {
            reply(StatusCode::CONFLICT, json!({"error": "no_main_session"}))
        }
        Err(status) => reply(status, json!({"error": "refresh_failed"})),
    }
}

/// Every [`CHECK_EVERY`], ask each open task with a utility and a main session whose refresh is due.
pub fn spawn(state: Arc<AppState>) {
    if state.read_only || state.cityhall_mode {
        return;
    }
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(CHECK_EVERY).await;
            let Ok(tasks) = planner::open_utilities().await else {
                continue;
            };
            let Ok(entries) = with_store(|s| s.clone()).await else {
                continue;
            };
            let now = Utc::now();
            for (task, utility) in tasks {
                let Some(keys) = store::term_keys(&utility) else {
                    continue;
                };
                if store::next_at(entries.get(&task), &keys, now) > now
                    || main_session(&state.instances.read().await, task).is_none()
                {
                    continue;
                }
                if let Err(status) = ask(&state, task, &utility).await {
                    tracing::warn!(target: "server.task_utility", task, %status, "refresh request failed");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
