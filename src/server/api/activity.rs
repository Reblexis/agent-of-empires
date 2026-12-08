//! The day replay. Contract: docs/guides/activity-log.md, "Replay".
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
    let instances = state.instances.read().await.clone();
    let job = move || replay::build(from, to, &instances);
    match replay::answer((from, to), replay::WAIT, job).await {
        replay::Answer::Ready(body) => Json(body).into_response(),
        replay::Answer::Warming => (
            StatusCode::ACCEPTED,
            Json(serde_json::json!({"warming": true})),
        )
            .into_response(),
        replay::Answer::Failed => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}
