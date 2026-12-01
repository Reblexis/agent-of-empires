//! Read-only planner projection. Credentials and upstream errors stay server-side.
use axum::{
    extract::State,
    http::{header::CACHE_CONTROL, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::{sync::Arc, time::Duration};

use crate::server::state::AppState;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    number: u64,
    title: String,
    start_date: Option<String>,
    due_date: Option<String>,
    priority: Option<f64>,
    status: String,
    #[serde(default, skip_serializing)]
    is_template: bool,
    #[serde(default)]
    progress: Option<f64>,
    #[serde(default)]
    expected_minutes: Option<f64>,
    #[serde(default)]
    expected_clock_minutes: Option<f64>,
    #[serde(default)]
    own_minutes: Option<f64>,
    #[serde(default)]
    clock_minutes: Option<f64>,
    /// Read only to find session ids; the text never leaves the server.
    #[serde(default, skip_serializing)]
    description: Option<String>,
    /// When the task was taken on, as the planner wrote it.
    #[serde(default)]
    started_at: Option<String>,
    /// The number of the task this one is part of.
    #[serde(default)]
    parent: Option<u64>,
    #[serde(default, skip_deserializing)]
    session_refs: Vec<String>,
}

/// Session ids a description names: whole 8 or 16 hex digit words, never part
/// of a dashed id such as a transcript uuid.
fn session_refs(text: &str) -> Vec<String> {
    let mut refs: Vec<String> = text
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'))
        .filter(|w| {
            matches!(w.len(), 8 | 16) && w.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        })
        .map(str::to_owned)
        .collect();
    let mut seen = std::collections::HashSet::new();
    refs.retain(|r| seen.insert(r.clone()));
    refs
}

#[derive(Deserialize)]
struct TaskPage {
    tasks: Vec<Task>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Help {
    time_zone: String,
}

async fn read_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &reqwest::Url,
    token: &str,
    query: &[(&str, &str)],
) -> Result<T, ()> {
    let mut response = client
        .get(url.clone())
        .bearer_auth(token)
        .query(query)
        .send()
        .await
        .map_err(|_| ())?;
    if !response.status().is_success() {
        return Err(());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if body.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err(());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| ())
}

async fn snapshot(url: reqwest::Url, token: String) -> Result<serde_json::Value, ()> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| ())?;
    let (help, open, missed) = tokio::try_join!(
        read_json::<Help>(&client, &url, &token, &[("usage", "1")]),
        read_json::<TaskPage>(
            &client,
            &url,
            &token,
            &[("limit", "500"), ("status", "open")]
        ),
        read_json::<TaskPage>(
            &client,
            &url,
            &token,
            &[("limit", "500"), ("status", "missed")]
        ),
    )?;
    if help.time_zone.is_empty() || help.time_zone.len() > 100 {
        return Err(());
    }
    let truncated = open.tasks.len() >= 500 || missed.tasks.len() >= 500;
    let mut tasks = open.tasks;
    tasks.extend(missed.tasks);
    tasks.retain(|t| !t.is_template && t.status != "done");
    if tasks.iter().any(|t| {
        t.id.is_empty()
            || t.number == 0
            || t.title.is_empty()
            || t.title.len() > 800
            || !matches!(t.status.as_str(), "open" | "missed")
            || t.priority.is_some_and(|p| !(0.0..=10.0).contains(&p))
            || t.progress.is_some_and(|p| !(0.0..=100.0).contains(&p))
            || [
                t.expected_minutes,
                t.expected_clock_minutes,
                t.own_minutes,
                t.clock_minutes,
            ]
            .iter()
            .flatten()
            .any(|m| *m < 0.0)
    }) {
        return Err(());
    }
    let mut seen = std::collections::HashSet::new();
    tasks.retain(|task| seen.insert(task.id.clone()));
    for task in &mut tasks {
        task.session_refs = session_refs(task.description.as_deref().unwrap_or_default());
    }
    Ok(serde_json::json!({
        "tasks": tasks,
        "timeZone": help.time_zone,
        "fetchedAt": chrono::Utc::now().to_rfc3339(),
        "truncated": truncated,
    }))
}

fn reply(status: StatusCode, body: serde_json::Value) -> Response {
    (status, [(CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

pub async fn get_planner_timeline(State(state): State<Arc<AppState>>) -> Response {
    if state.cityhall_mode {
        return super::cityhall_response();
    }
    let (Ok(endpoint), Ok(token_file)) = (
        std::env::var("AOE_PLANNER_URL"),
        std::env::var("AOE_PLANNER_READ_TOKEN_FILE"),
    ) else {
        return reply(
            StatusCode::SERVICE_UNAVAILABLE,
            serde_json::json!({"error": "planner_not_configured"}),
        );
    };
    if endpoint.is_empty() || token_file.is_empty() {
        return reply(
            StatusCode::SERVICE_UNAVAILABLE,
            serde_json::json!({"error": "planner_not_configured"}),
        );
    }
    let result = async {
        let url = reqwest::Url::parse(&endpoint).map_err(|_| ())?;
        let loopback = url.host_str().is_some_and(|host| {
            host == "localhost"
                || host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        });
        if !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(());
        }
        let token = tokio::fs::read_to_string(token_file)
            .await
            .map_err(|_| ())?;
        let token = token.trim();
        if token.is_empty() || token.contains(['\n', '\r']) {
            return Err(());
        }
        snapshot(url, token.to_owned()).await
    }
    .await;
    match result {
        Ok(body) => reply(StatusCode::OK, body),
        Err(()) => reply(
            StatusCode::BAD_GATEWAY,
            serde_json::json!({"error": "planner_unavailable"}),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::session_refs;

    #[test]
    fn a_description_yields_only_whole_session_ids() {
        assert_eq!(
            session_refs("Session 8c923571. Owner: aoe 57871537aaaaaaaa, again 8c923571; thread 9017fbdf-5ce5-48dc-9c04-aabbccddeeff, sha 403ff2fe2, (deadbeef)"),
            ["8c923571", "57871537aaaaaaaa", "deadbeef"]
        );
        assert!(session_refs("no ids, DEADBEEF, 1234567").is_empty());
    }
}
