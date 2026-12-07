//! The session's For you queue. Spec: docs/guides/session-for-you.md.

use super::*;
use crate::session::for_you::{self, How};
use crate::session::Status;

#[derive(serde::Deserialize)]
pub struct CloseRequest {
    posted_at: chrono::DateTime<chrono::Utc>,
    how: How,
}

/// The open items, each with the reply that ended its turn once that is found.
pub async fn get_for_you(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> axum::response::Response {
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    let found = {
        let instances = state.instances.read().await;
        let Some(inst) = instances.iter().find(|i| i.id == id) else {
            return session_not_found();
        };
        let turn_over = !matches!(
            inst.status,
            Status::Running | Status::Starting | Status::Creating
        );
        (inst.tool.clone(), reading::transcript_of(inst), turn_over)
    };
    let read = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<for_you::Item>> {
        let (tool, transcript, turn_over) = found;
        let root = for_you::root()?;
        let needs_body = for_you::load_in(&root, &id)?
            .iter()
            .any(|i| i.is_open() && i.body.is_none());
        if let (true, Some(path)) = (needs_body, transcript) {
            let text = crate::session::reading::tail_text(&path);
            for_you::update_in(&root, &id, |items| {
                for item in items.iter_mut().filter(|i| i.is_open() && i.body.is_none()) {
                    item.body = crate::session::reading::reply_after(
                        &tool,
                        &text,
                        item.posted_at,
                        turn_over,
                    );
                }
            })?;
        }
        Ok(for_you::open_in_order(&for_you::load_in(&root, &id)?)
            .into_iter()
            .cloned()
            .collect())
    })
    .await;
    match read {
        Ok(Ok(items)) => Json(serde_json::json!({ "items": items.iter().map(|i| serde_json::json!({
            "posted_at": i.posted_at, "state": i.state, "score": i.score, "line": i.line, "options": i.options, "body": i.body,
        })).collect::<Vec<_>>() }))
        .into_response(),
        Ok(Err(e)) => {
            tracing::warn!(target: "http.api.sessions", "For you not read: {e:#}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        Err(e) => {
            tracing::warn!(target: "http.api.sessions", "For you task failed: {e}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

/// Close one item as done or answered; `404` when no open item was posted then.
pub async fn post_for_you_close(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<CloseRequest>,
) -> axum::response::Response {
    if let Some(resp) = crate::server::api::read_only_block(&state) {
        return resp;
    }
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    if req.how == How::Replaced {
        return api_error(
            StatusCode::BAD_REQUEST,
            "bad_how",
            "An item is closed as done or answered",
        );
    }
    if !state.instances.read().await.iter().any(|i| i.id == id) {
        return session_not_found();
    }
    let closed = tokio::task::spawn_blocking(move || {
        let root = for_you::root()?;
        for_you::update_in(&root, &id, |items| {
            for_you::close(items, req.posted_at, req.how, chrono::Utc::now())
        })
    })
    .await;
    match closed {
        Ok(Ok(true)) => StatusCode::OK.into_response(),
        Ok(Ok(false)) => api_error(
            StatusCode::NOT_FOUND,
            "no_item",
            "No open item was posted then",
        ),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
