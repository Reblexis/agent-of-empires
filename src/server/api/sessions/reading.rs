use crate::session::reading::transcript_of;

use axum::extract::Query;

use super::*;

#[derive(serde::Deserialize)]
pub struct ReadingQuery {
    count: Option<usize>,
    after: Option<String>,
}

/// Transcript and tool activity for Chat on desktop and phone.
pub async fn get_session_reading(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(query): Query<ReadingQuery>,
) -> axum::response::Response {
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    let resolve = || async {
        let instances = state.instances.read().await;
        let inst = instances.iter().find(|i| i.id == id)?;
        transcript_of(inst).map(|path| {
            (
                inst.tool.clone(),
                path,
                inst.tool == "codex"
                    && !inst.is_structured()
                    && inst.agent_session_id.is_some()
                    && inst.declared_agent_config_dir_for("codex").is_some(),
            )
        })
    };
    if !state.instances.read().await.iter().any(|i| i.id == id) {
        return session_not_found();
    }
    let Some((tool, path, native)) = resolve().await else {
        return Json(serde_json::json!({"available": false, "messages": [], "more": false}))
            .into_response();
    };
    let revision_of = || async {
        let metadata = tokio::fs::metadata(&path).await.ok()?;
        let modified = metadata
            .modified()
            .ok()?
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?;
        Some(format!("{}-{}", metadata.len(), modified.as_nanos()))
    };
    let mut revision = revision_of().await;
    if query.after.is_some() && query.after == revision {
        for _ in 0..20 {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            revision = revision_of().await;
            if revision != query.after {
                break;
            }
        }
        // Never follow a detached transcript after a session is replaced.
        if resolve().await.as_ref() != Some(&(tool.clone(), path.clone(), native)) {
            return session_not_found();
        }
        if revision == query.after {
            return Json(serde_json::json!({"unchanged":true,"revision":revision})).into_response();
        }
    }
    let count = query
        .count
        .unwrap_or(crate::session::reading::DEFAULT_MESSAGES);
    match tokio::task::spawn_blocking(move || {
        let mut reading = crate::session::reading::read_tail(&tool, &path, count);
        if !native {
            reading.info.turn_id = None;
        }
        reading
    })
    .await
    {
        Ok(reading) => Json(serde_json::json!({
            "available": true,
            "revision":revision,
            "info":reading.info,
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

/// Everything said to the session's agent. Contract: docs/guides/agent-input.md.
pub async fn get_session_input(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(query): Query<ReadingQuery>,
) -> axum::response::Response {
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    let resolve = || async {
        let instances = state.instances.read().await;
        let inst = instances.iter().find(|i| i.id == id)?;
        transcript_of(inst).map(|path| (inst.tool.clone(), path))
    };
    if !state.instances.read().await.iter().any(|i| i.id == id) {
        return session_not_found();
    }
    let Some((tool, path)) = resolve().await else {
        return Json(serde_json::json!({"available": false, "inputs": [], "more": false}))
            .into_response();
    };
    let revision_of = || async {
        let metadata = tokio::fs::metadata(&path).await.ok()?;
        let modified = metadata
            .modified()
            .ok()?
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?;
        Some(format!("{}-{}", metadata.len(), modified.as_nanos()))
    };
    let mut revision = revision_of().await;
    if query.after.is_some() && query.after == revision {
        for _ in 0..20 {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            revision = revision_of().await;
            if revision != query.after {
                break;
            }
        }
        if resolve().await.as_ref() != Some(&(tool.clone(), path.clone())) {
            return session_not_found();
        }
        if revision == query.after {
            return Json(serde_json::json!({"unchanged":true,"revision":revision})).into_response();
        }
    }
    let count = query
        .count
        .unwrap_or(crate::session::agent_input::DEFAULT_INPUTS);
    let target = id.clone();
    match tokio::task::spawn_blocking(move || {
        let log = crate::session::get_app_dir()
            .ok()
            .and_then(|dir| std::fs::read_to_string(dir.join("sends.log")).ok())
            .unwrap_or_default();
        let sends = crate::session::agent_input::sends_to(&log, &target);
        crate::session::agent_input::read_inputs(&tool, &path, count, &sends)
    })
    .await
    {
        Ok((inputs, more)) => Json(serde_json::json!({
            "available": true,
            "revision": revision,
            "inputs": inputs,
            "more": more,
        }))
        .into_response(),
        Err(e) => {
            tracing::warn!(target: "http.api.sessions", "reading the agent input failed: {e}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}
