//! The day replay. Contract: docs/guides/activity-log.md, "Replay".
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

use crate::server::replay;
use crate::server::state::AppState;

#[derive(Deserialize)]
pub struct ReplayQuery {
    from: i64,
    to: i64,
    #[serde(default)]
    totals: Option<u8>,
}

/// A day is at most 25 hours (a daylight-saving day).
const MAX_SPAN_MS: i64 = 25 * 3_600_000;

pub async fn get_activity_replay(
    State(state): State<Arc<AppState>>,
    Query(q): Query<ReplayQuery>,
) -> Response {
    if q.to <= q.from || q.to - q.from > MAX_SPAN_MS {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let (from, to) = (q.from, q.to);
    if q.totals == Some(1) {
        let built = tokio::task::spawn_blocking(move || {
            let dir = crate::session::get_app_dir().ok()?;
            let text = std::fs::read_to_string(dir.join("activity-log.jsonl")).unwrap_or_default();
            let log = replay::read_log(&text, from, to);
            let end = to.min(chrono::Utc::now().timestamp_millis());
            Some(replay::totals_only(&log, from, end))
        })
        .await;
        return match built {
            Ok(Some(body)) => Json(body).into_response(),
            _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
        };
    }
    let live: HashMap<String, Vec<PathBuf>> = state
        .instances
        .read()
        .await
        .iter()
        .map(|i| {
            (
                i.id.clone(),
                crate::session::conversation_carry::claude_transcript_paths(i),
            )
        })
        .collect();
    let built = tokio::task::spawn_blocking(move || {
        let dir = crate::session::get_app_dir().ok()?;
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap_or_default();
        let log = replay::read_log(&read("activity-log.jsonl"), from, to);
        let sends = replay::read_sends(&read("sends.log"));
        let home = dirs::home_dir()?;
        let days = replay::utc_days(from, to);
        let since = std::time::UNIX_EPOCH + std::time::Duration::from_millis(from.max(0) as u64);
        let mut events = Vec::new();
        for (id, seen) in log.candidates() {
            let extra = live.get(id).map(Vec::as_slice).unwrap_or_default();
            for path in replay::transcripts(seen, &home, extra) {
                let fresh = std::fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .is_ok_and(|m| m >= since);
                let Some(text) = fresh.then(|| replay::read_since(&path, from).ok()).flatten()
                else {
                    continue;
                };
                let messages =
                    crate::session::reading::timed_messages(&seen.tool, &text, &days, from, to);
                events.extend(replay::events_of(id, &messages, &sends));
            }
        }
        let end = to.min(chrono::Utc::now().timestamp_millis());
        Some(replay::assemble(&log, events, from, end))
    })
    .await;
    match built {
        Ok(Some(body)) => Json(body).into_response(),
        Ok(None) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
        Err(e) => {
            tracing::warn!(target: "http.api.activity", "replay failed: {e}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}
