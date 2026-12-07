use std::path::PathBuf;

use axum::extract::Query;

use super::*;

/// Where the session's conversation transcript is, when aoe can read it: the
/// path its hook published, else the agent's own store by conversation id.
pub(super) fn transcript_of(inst: &Instance) -> Option<PathBuf> {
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
    let home = dirs::home_dir()?;
    crate::session::handoff::locate_transcript(&inst.tool, id, &inst.project_path, &home)
}

#[derive(serde::Deserialize)]
pub struct ReadingQuery {
    count: Option<usize>,
}

/// The conversation as text for the phone's Read view. See
/// docs/guides/web/terminal.md, "Read view".
pub async fn get_session_reading(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(query): Query<ReadingQuery>,
) -> axum::response::Response {
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    let found = {
        let instances = state.instances.read().await;
        let Some(inst) = instances.iter().find(|i| i.id == id) else {
            return session_not_found();
        };
        transcript_of(inst).map(|path| (inst.tool.clone(), path))
    };
    let Some((tool, path)) = found else {
        return Json(serde_json::json!({"available": false, "messages": [], "more": false}))
            .into_response();
    };
    let count = query
        .count
        .unwrap_or(crate::session::reading::DEFAULT_MESSAGES);
    match tokio::task::spawn_blocking(move || {
        crate::session::reading::read_tail(&tool, &path, count)
    })
    .await
    {
        Ok(reading) => Json(serde_json::json!({
            "available": true,
            "messages": reading.messages,
            "more": reading.more,
        }))
        .into_response(),
        Err(e) => {
            tracing::warn!(target: "http.api.sessions", "reading the transcript failed: {e}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}
