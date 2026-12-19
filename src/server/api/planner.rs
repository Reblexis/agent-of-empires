//! Planner projection and the one write, a task's state. Credentials and upstream errors stay server-side.
use axum::{
    extract::{rejection::JsonRejection, Path, State},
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
    #[serde(default)]
    description: Option<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    notes: Option<crate::session::task_notes::Notes>,
    /// The planner's recorded changes to the viewed task, newest first.
    #[serde(skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    changes: Vec<Change>,
    responsible: Option<String>,
    created_at: Option<String>,
    progress_at: Option<String>,
    done_at: Option<String>,
    /// When the task was taken on, as the planner wrote it.
    #[serde(default)]
    started_at: Option<String>,
    /// The number of the task this one is part of.
    #[serde(default)]
    parent: Option<u64>,
    /// `controller` when he works on it himself, `worker` when sessions do.
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default, skip_deserializing)]
    session_refs: Vec<String>,
    #[serde(default, skip_deserializing)]
    done_when: Option<String>,
}

/// A change the planner recorded to a task's plan (telarchy-tasks docs/tasks.md, "The record").
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    at: String,
    what: String,
    #[serde(default)]
    why: Option<String>,
    #[serde(default)]
    made_by: Option<String>,
}

#[derive(Deserialize)]
struct ChangePage {
    changes: Vec<Change>,
}

/// At most this many recorded changes are shown for the viewed task.
const CHANGES_MAX: usize = 50;

/// The planner's record of changes sits beside its tasks: `<planner URL>/changes`.
fn changes_url(url: &reqwest::Url) -> reqwest::Url {
    let mut url = url.clone();
    if let Ok(mut path) = url.path_segments_mut() {
        path.pop_if_empty().push("changes");
    }
    url
}

/// The changes the planner's contract allows, in its order (newest first), at most [`CHANGES_MAX`].
fn kept_changes(mut changes: Vec<Change>) -> Vec<Change> {
    changes.retain(|c| {
        chrono::DateTime::parse_from_rfc3339(&c.at).is_ok()
            && !c.what.is_empty()
            && c.what.chars().count() <= 200
            && c.why.as_deref().is_none_or(|w| w.chars().count() <= 2000)
            && c.made_by
                .as_deref()
                .is_none_or(|m| m.chars().count() <= 100)
    });
    changes.truncate(CHANGES_MAX);
    changes
}

const DONE_WHEN_MAX: usize = 600;
const DESCRIPTION_MAX: usize = 5000;

/// The description's paragraph that starts `Done when:`, without those words: the task's done criteria.
fn done_when(text: &str) -> Option<String> {
    let start = text.find("Done when:")?;
    let rest = &text[start + "Done when:".len()..];
    let para = rest.split("\n\n").next().unwrap_or_default().trim();
    if para.is_empty() {
        return None;
    }
    Some(match para.char_indices().nth(DONE_WHEN_MAX) {
        Some((cut, _)) => format!("{}…", para[..cut].trim_end()),
        None => para.to_owned(),
    })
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

/// A detail refresh follows only the viewed task, its references and their ancestor chains.
/// Otherwise older session tasks and unrelated parents can exhaust the linked read budget.
fn to_read(known: &[(u64, Option<u64>)], wanted: &[u64], tried: &[u64], detail: bool) -> Vec<u64> {
    if detail {
        let parents: std::collections::HashMap<_, _> = known.iter().copied().collect();
        let mut seen = std::collections::HashSet::new();
        let mut need = Vec::new();
        for &number in wanted {
            let mut next = Some(number);
            while let Some(n) = next {
                if n == 0 || !seen.insert(n) {
                    break;
                }
                if let Some(parent) = parents.get(&n) {
                    next = *parent;
                } else {
                    if !tried.contains(&n) {
                        need.push(n);
                    }
                    break;
                }
            }
        }
        need.sort_by_key(|n| !wanted.contains(n));
        return need;
    }
    let have: std::collections::HashSet<u64> = known.iter().map(|(n, _)| *n).collect();
    let mut need: Vec<u64> = wanted
        .iter()
        .copied()
        .chain(known.iter().filter_map(|(_, parent)| *parent))
        .filter(|n| *n > 0 && !have.contains(n) && !tried.contains(n))
        .collect();
    need.sort_unstable();
    need.dedup();
    need
}

/// The tasks of `pool` that are part, at any depth, of a task already known, as `(number, parent)` pairs.
fn parts_inside(known: &[(u64, Option<u64>)], pool: &[(u64, Option<u64>)]) -> Vec<u64> {
    let mut have: std::collections::HashSet<u64> = known.iter().map(|(n, _)| *n).collect();
    let mut parts = Vec::new();
    loop {
        let before = parts.len();
        for (number, parent) in pool {
            if parent.is_some_and(|p| have.contains(&p)) && have.insert(*number) {
                parts.push(*number);
            }
        }
        if parts.len() == before {
            break;
        }
    }
    parts.sort_unstable();
    parts
}

/// At most this many tasks are read one by one per snapshot.
const LINKED_READS: usize = 100;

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

async fn snapshot(
    url: reqwest::Url,
    token: String,
    mut wanted: Vec<u64>,
    viewed: Option<u64>,
    profile: &str,
    can_mark: bool,
) -> Result<serde_json::Value, ()> {
    let client = client()?;
    let (required, recent) = tokio::join!(
        async {
            tokio::try_join!(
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
            )
        },
        read_json::<TaskPage>(&client, &url, &token, &[("limit", "500")])
    );
    let (help, open, missed) = required?;
    let mut recent = recent.ok();
    if help.time_zone.is_empty() || help.time_zone.len() > 100 {
        return Err(());
    }
    let truncated = open.tasks.len() >= 500 || missed.tasks.len() >= 500;
    let mut tasks = open.tasks;
    tasks.extend(missed.tasks);
    tasks.retain(|t| !t.is_template && t.status != "done");
    if tasks
        .iter()
        .any(|t| !matches!(t.status.as_str(), "open" | "missed") || malformed(t))
    {
        return Err(());
    }
    let mut seen = std::collections::HashSet::new();
    tasks.retain(|task| seen.insert(task.id.clone()));

    // Tasks a session carries that are neither open nor missed, and the parents of every task known, read by number.
    let mut linked: Vec<Task> = Vec::new();
    let mut tried: Vec<u64> = Vec::new();
    let mut expanded = false;
    loop {
        if let Some(task) = viewed
            .filter(|_| !expanded)
            .and_then(|n| tasks.iter_mut().chain(&mut linked).find(|t| t.number == n))
        {
            expanded = true;
            static REFS: std::sync::LazyLock<regex::Regex> =
                std::sync::LazyLock::new(|| regex::Regex::new(r"#([1-9]\d{0,8})\b").unwrap());
            let number = task.number;
            let profile = profile.to_owned();
            let id = number.to_string();
            let record = changes_url(&url);
            let query = [("task", id.as_str())];
            let (notes, changes) = tokio::join!(
                tokio::task::spawn_blocking(move || crate::session::task_notes::read(
                    &profile, number
                )),
                read_json::<ChangePage>(&client, &record, &token, &query)
            );
            match notes {
                Ok(Ok(notes)) => task.notes = notes,
                _ => tracing::warn!(number, "could not read local task notes"),
            }
            // A failed read leaves the changes out; it never fails the snapshot.
            match changes {
                Ok(page) => task.changes = kept_changes(page.changes),
                Err(()) => tracing::warn!(number, "could not read the planner's recorded changes"),
            }
            let mut seen_refs = std::collections::HashSet::new();
            let documents = task
                .notes
                .iter()
                .flat_map(|notes| [notes.html.as_str(), notes.details.as_str()]);
            wanted.extend(
                task.description
                    .as_deref()
                    .into_iter()
                    .chain(documents)
                    .flat_map(|text| REFS.captures_iter(text))
                    .filter_map(|m| m[1].parse::<u64>().ok())
                    .filter(|n| seen_refs.insert(*n))
                    .take(50),
            );
        }
        let known: Vec<(u64, Option<u64>)> = tasks
            .iter()
            .chain(&linked)
            .map(|t| (t.number, t.parent))
            .collect();
        let mut need = to_read(&known, &wanted, &tried, viewed.is_some());
        // The same page used for required subtasks usually includes this block's completed work.
        if let (Some(_), Some(page)) = (viewed, &mut recent) {
            let before = linked.len();
            for number in &need {
                if let Some(i) = page.tasks.iter().position(|t| {
                    t.number == *number && !t.is_template && t.status.len() <= 40 && !malformed(t)
                }) {
                    linked.push(page.tasks.swap_remove(i));
                }
            }
            if linked.len() != before {
                continue;
            }
        }
        need.truncate(LINKED_READS.saturating_sub(tried.len()));
        if need.is_empty() {
            break;
        }
        let reads = need.iter().map(|n| {
            let id = n.to_string();
            let (client, url, token) = (&client, &url, &token);
            async move { read_json::<Task>(client, url, token, &[("id", id.as_str())]).await }
        });
        for (number, read) in need.iter().zip(futures_util::future::join_all(reads).await) {
            tried.push(*number);
            // A task deleted or unreadable is left out; it never fails the snapshot.
            if let Ok(task) = read {
                if task.number == *number
                    && !task.is_template
                    && task.status.len() <= 40
                    && !malformed(&task)
                {
                    linked.push(task);
                }
            }
        }
    }
    // The parts of every task known, in any state, among the planner's newest tasks. A failed read leaves them out.
    if let Some(recent) = recent {
        let known: Vec<(u64, Option<u64>)> = tasks
            .iter()
            .chain(&linked)
            .map(|t| (t.number, t.parent))
            .collect();
        let pool: Vec<(u64, Option<u64>)> =
            recent.tasks.iter().map(|t| (t.number, t.parent)).collect();
        let parts = parts_inside(&known, &pool);
        let mut taken = std::collections::HashSet::new();
        linked.extend(recent.tasks.into_iter().filter(|t| {
            parts.binary_search(&t.number).is_ok()
                && !t.is_template
                && t.status.len() <= 40
                && !malformed(t)
                && taken.insert(t.number)
        }));
    }
    for task in tasks.iter_mut().chain(linked.iter_mut()) {
        let description = task.description.as_deref().unwrap_or_default();
        task.session_refs = session_refs(description);
        task.done_when = done_when(description);
        if let Some(d) = task.description.as_mut() {
            if let Some((cut, _)) = d.char_indices().nth(DESCRIPTION_MAX) {
                d.truncate(cut);
            }
        }
    }
    Ok(serde_json::json!({
        "tasks": tasks,
        "linked": linked,
        "timeZone": help.time_zone,
        "fetchedAt": chrono::Utc::now().to_rfc3339(),
        "truncated": truncated,
        "canMark": can_mark,
    }))
}

/// A task the snapshot refuses, whatever its status.
fn malformed(t: &Task) -> bool {
    t.id.is_empty()
        || t.number == 0
        || t.title.is_empty()
        || t.title.len() > 800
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
}

/// The planner's URL and read token, checked: https (or http to loopback), no credentials, query or fragment in the
/// URL, one line of token.
async fn connection(endpoint: &str, token_file: &str) -> Result<(reqwest::Url, String), ()> {
    let url = reqwest::Url::parse(endpoint).map_err(|_| ())?;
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
    Ok((url, token.to_owned()))
}

fn configured() -> Option<(String, String)> {
    let endpoint = std::env::var("AOE_PLANNER_URL").ok()?;
    let token_file = std::env::var("AOE_PLANNER_READ_TOKEN_FILE").ok()?;
    (!endpoint.is_empty() && !token_file.is_empty()).then_some((endpoint, token_file))
}

fn client() -> Result<reqwest::Client, ()> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| ())
}

/// Follow planner parents even when an ancestor is no longer open.
pub(crate) async fn task_utility(mut number: u64) -> Result<Option<(u64, serde_json::Value)>, ()> {
    let (endpoint, token_file) = configured().ok_or(())?;
    let (url, token) = connection(&endpoint, &token_file).await?;
    let client = client()?;
    let mut seen = std::collections::HashSet::new();
    while seen.len() < LINKED_READS && seen.insert(number) {
        let id = number.to_string();
        let task: serde_json::Value =
            read_json(&client, &url, &token, &[("id", id.as_str())]).await?;
        if task["number"].as_u64() != Some(number) {
            return Err(());
        }
        if task["utility"].is_object() {
            return Ok(Some((number, task["utility"].clone())));
        }
        let Some(parent) = task["parent"].as_u64() else {
            break;
        };
        number = parent;
    }
    Ok(None)
}

/// Resolve the schedule from its single open-task snapshot.
pub(crate) fn formula_source(tasks: &[OpenTask], mut number: u64) -> Option<u64> {
    for _ in 0..tasks.len() {
        let t = tasks.iter().find(|t| t.number == number)?;
        if t.utility.is_some() {
            return Some(number);
        }
        number = t.parent?;
    }
    None
}

/// An open task as the Utility tab's schedule reads it.
pub(crate) struct OpenTask {
    pub number: u64,
    pub parent: Option<u64>,
    pub utility: Option<serde_json::Value>,
    pub progress: Option<f64>,
}

/// Every open task, with its parent, `utility` field and completion.
pub(crate) async fn open_tasks() -> Result<Vec<OpenTask>, ()> {
    let (endpoint, token_file) = configured().ok_or(())?;
    let (url, token) = connection(&endpoint, &token_file).await?;
    let page: serde_json::Value = read_json(
        &client()?,
        &url,
        &token,
        &[("limit", "500"), ("status", "open")],
    )
    .await?;
    let tasks: Vec<OpenTask> = page
        .get("tasks")
        .and_then(|t| t.as_array())
        .into_iter()
        .flatten()
        .filter_map(|t| {
            Some(OpenTask {
                number: t.get("number")?.as_u64()?,
                parent: t.get("parent").and_then(|p| p.as_u64()),
                utility: t.get("utility").filter(|u| u.is_object()).cloned(),
                progress: t.get("progress").and_then(|p| p.as_f64()),
            })
        })
        .collect();
    Ok(tasks)
}

fn reply(status: StatusCode, body: serde_json::Value) -> Response {
    (status, [(CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

#[derive(Deserialize)]
pub struct TimelineQuery {
    task: Option<u64>,
}

pub async fn get_planner_timeline(
    State(state): State<Arc<AppState>>,
    axum::extract::Query(query): axum::extract::Query<TimelineQuery>,
) -> Response {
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
    let wanted = match query.task {
        Some(number) => vec![number],
        None => state
            .instances
            .read()
            .await
            .iter()
            .filter(|i| !i.is_trashed() && !i.is_archived())
            .filter_map(|i| i.own_task().map(u64::from))
            .collect(),
    };
    let result = async {
        let (url, token) = connection(&endpoint, &token_file).await?;
        snapshot(
            url,
            token,
            wanted,
            query.task,
            &state.profile,
            !state.read_only && write_token_file().is_some(),
        )
        .await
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

fn write_token_file() -> Option<String> {
    std::env::var("AOE_PLANNER_WRITE_TOKEN_FILE")
        .ok()
        .filter(|f| !f.is_empty())
}

/// The states he may write from the Timeline.
fn markable(status: &str) -> bool {
    matches!(status, "done" | "missed" | "open")
}

#[derive(Deserialize)]
pub struct StatusBody {
    status: String,
}

/// Sets one task's state on the planner, and nothing else of it.
pub async fn post_planner_task_status(
    State(state): State<Arc<AppState>>,
    Path(number): Path<u64>,
    body: Result<Json<StatusBody>, JsonRejection>,
) -> Response {
    if state.cityhall_mode {
        return super::cityhall_response();
    }
    if state.read_only {
        return super::read_only_response();
    }
    let status = match body {
        Ok(Json(b)) if markable(&b.status) && number > 0 => b.status,
        _ => {
            return reply(
                StatusCode::BAD_REQUEST,
                serde_json::json!({"error": "bad_status"}),
            )
        }
    };
    let (Some(endpoint), Some(token_file)) = (
        std::env::var("AOE_PLANNER_URL")
            .ok()
            .filter(|u| !u.is_empty()),
        write_token_file(),
    ) else {
        return reply(
            StatusCode::SERVICE_UNAVAILABLE,
            serde_json::json!({"error": "planner_write_not_configured"}),
        );
    };
    let result = async {
        let (url, token) = connection(&endpoint, &token_file).await?;
        let response = client()?
            .patch(url)
            .bearer_auth(token)
            .query(&[("id", number.to_string())])
            .json(&serde_json::json!({"status": status}))
            .send()
            .await
            .map_err(|_| ())?;
        response.status().is_success().then_some(()).ok_or(())
    }
    .await;
    match result {
        Ok(()) => reply(
            StatusCode::OK,
            serde_json::json!({"number": number, "status": status}),
        ),
        Err(()) => reply(
            StatusCode::BAD_GATEWAY,
            serde_json::json!({"error": "planner_unavailable"}),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        changes_url, done_when, kept_changes, markable, parts_inside, session_refs, to_read,
        Change, CHANGES_MAX, DONE_WHEN_MAX,
    };

    // Viktor, 19 Dec 2026, on #2991's log showing only Task created after its window moved: "also let's l;ook into
    // why task log is not being filled and generlaly if task info is being properly updated.. might be a prompting
    // issue right ther". The viewed task carries the planner's recorded changes, read beside the tasks.
    #[test]
    fn the_viewed_task_reads_its_recorded_changes_beside_the_tasks() {
        let base = reqwest::Url::parse("https://example.test/tasks").unwrap();
        assert_eq!(
            changes_url(&base).as_str(),
            "https://example.test/tasks/changes"
        );
        let change = |at: &str, what: &str| Change {
            at: at.to_owned(),
            what: what.to_owned(),
            why: Some("reason".to_owned()),
            made_by: Some("owner".to_owned()),
        };
        let mut many: Vec<Change> = (0..CHANGES_MAX + 5)
            .map(|i| change("2026-12-19T00:35:00Z", &format!("change {i}")))
            .collect();
        many.push(change("not a time", "dropped"));
        many.push(change("2026-12-19T00:35:00Z", ""));
        many.push(change("2026-12-19T00:35:00Z", &"x".repeat(201)));
        let kept = kept_changes(many);
        assert_eq!(kept.len(), CHANGES_MAX);
        assert_eq!(kept[0].what, "change 0");
        assert!(kept.iter().all(|c| c.what.starts_with("change ")));
    }

    // Viktor, 7 Dec 2026: "it should allow me to mark what ive done already". The Timeline writes a task's state and
    // nothing else of it.
    #[test]
    fn the_timeline_writes_only_done_missed_and_open() {
        for (status, ok) in [
            ("done", true),
            ("missed", true),
            ("open", true),
            ("changed", false),
            ("deleted", false),
            ("", false),
            ("Done", false),
        ] {
            assert_eq!(markable(status), ok, "{status:?}");
        }
    }

    // Viktor, 1 Dec 2026, on the #1793 block showing one session while #2120 to #2124 were its subtasks: "why isnt it
    // as proper subtask session of this block".
    // Viktor, 6 Dec 2026, on #2295 showing none of its parts: "if they have subtassk it should be expandable to them".
    #[test]
    fn the_parts_of_every_known_task_are_taken_at_any_depth_whatever_their_state() {
        let cases: [(&[(u64, Option<u64>)], &[(u64, Option<u64>)], &[u64]); 4] = [
            // #2332 is done and #2340 is a part of it, listed before it; #9 belongs to an unknown task.
            (
                &[(2295, Some(2037)), (2334, Some(2295))],
                &[
                    (2340, Some(2332)),
                    (2332, Some(2295)),
                    (9, Some(8)),
                    (2334, Some(2295)),
                ],
                &[2332, 2340],
            ),
            // A task already known is not taken again, and a circle ends.
            (
                &[(1, None)],
                &[(1, Some(2)), (2, Some(1)), (2, Some(1))],
                &[2],
            ),
            (&[(1, None)], &[(5, None)], &[]),
            (&[], &[(5, Some(4))], &[]),
        ];
        for (known, pool, expected) in cases {
            assert_eq!(parts_inside(known, pool), expected, "{known:?} {pool:?}");
        }
    }

    #[test]
    fn a_session_task_that_is_not_open_and_every_missing_parent_is_read() {
        let cases: [(&[(u64, Option<u64>)], &[u64], &[u64], &[u64]); 5] = [
            // #2122 is open; the sessions' done #2120 and changed #1793 are not listed.
            (
                &[(2122, Some(1793))],
                &[2120, 2122, 1793],
                &[],
                &[1793, 2120],
            ),
            // Read: #2120's parent #1793 and its own parent #2053 come next.
            (
                &[(2120, Some(1793)), (1793, Some(2053))],
                &[2120],
                &[],
                &[2053],
            ),
            // A task that failed to read is not asked again.
            (&[], &[9], &[9], &[]),
            // A task that is its own parent asks nothing.
            (&[(5, Some(5))], &[], &[], &[]),
            (&[], &[], &[], &[]),
        ];
        for (known, wanted, tried, expected) in cases {
            assert_eq!(
                to_read(known, wanted, tried, false),
                expected,
                "{known:?} {wanted:?}"
            );
        }
    }

    #[test]
    fn completed_task_names_survive_more_old_parents_than_the_linked_read_limit() {
        let known: Vec<_> = (1..=100).map(|n| (n + 100, Some(n))).collect();
        let wanted = [500, 501, 500];
        let need = to_read(&known, &wanted, &[], true);
        assert_eq!(need, [500, 501]);
        assert_eq!(to_read(&known, &[101, 501], &[], true), [501, 1]);
        assert!(to_read(&known, &[101, 501], &[1, 501], true).is_empty());
    }

    #[test]
    fn a_task_shows_its_done_criteria() {
        let cases: [(&str, Option<&str>); 5] = [
            (
                "Done when: a long reply shows from its first line.\n\nViktor, 5 Dec: 'private'",
                Some("a long reply shows from its first line."),
            ),
            (
                "Why: x\n\nDone when: the plan is accepted\nby Sunday.\n\nNotes",
                Some("the plan is accepted\nby Sunday."),
            ),
            ("No criteria here.", None),
            ("Done when:   \n\nrest", None),
            ("", None),
        ];
        for (text, want) in cases {
            assert_eq!(done_when(text).as_deref(), want, "{text:?}");
        }
        let long = format!("Done when: {}", "a".repeat(700));
        assert_eq!(done_when(&long).unwrap().chars().count(), DONE_WHEN_MAX + 1);
    }

    #[test]
    fn a_description_yields_only_whole_session_ids() {
        assert_eq!(
            session_refs("Session 8c923571. Owner: aoe 57871537aaaaaaaa, again 8c923571; thread 9017fbdf-5ce5-48dc-9c04-aabbccddeeff, sha 403ff2fe2, (deadbeef)"),
            ["8c923571", "57871537aaaaaaaa", "deadbeef"]
        );
        assert!(session_refs("no ids, DEADBEEF, 1234567").is_empty());
    }
}

#[cfg(test)]
#[test]
fn utility_inherits_only_the_nearest_formula_and_stops_at_cycles() {
    let mut tasks = vec![
        OpenTask {
            number: 1,
            parent: Some(2),
            utility: None,
            progress: None,
        },
        OpenTask {
            number: 2,
            parent: Some(3),
            utility: Some(serde_json::json!({"divisor": 2})),
            progress: None,
        },
        OpenTask {
            number: 3,
            parent: Some(1),
            utility: Some(serde_json::json!({"divisor": 3})),
            progress: None,
        },
    ];
    assert_eq!(formula_source(&tasks, 1), Some(2));
    assert_eq!(formula_source(&tasks, 3), Some(3));
    tasks[1].utility = None;
    assert_eq!(formula_source(&tasks, 1), Some(3));
    tasks[2].utility = None;
    assert_eq!(formula_source(&tasks, 1), None);
}
