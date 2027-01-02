//! The session's For you queue. Spec: docs/guides/session-for-you.md.

use super::*;
use crate::session::for_you::{self, How};
use crate::session::send_queue::{self, InputBox, Queued};

#[derive(serde::Deserialize)]
pub struct CloseRequest {
    posted_at: chrono::DateTime<chrono::Utc>,
    how: How,
}

/// The open items, each with the reply that ended its turn once that is found.
pub async fn get_global_for_you(State(state): State<Arc<AppState>>) -> axum::response::Response {
    let profile = crate::session::config::effective_profile(&state.profile);
    let owners: Vec<_> = state
        .instances
        .read()
        .await
        .iter()
        .filter(|i| i.source_profile == profile && (!state.cityhall_mode || i.is_structured()))
        .cloned()
        .collect();
    let read = tokio::task::spawn_blocking(move || {
        let root = for_you::root()?;
        let items = for_you::global_in(&root, &owners)?;
        Ok((items, messages(&root, &owners)?))
    })
    .await;
    match read {
        Ok(Ok((items, messages))) => (
            [(axum::http::header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({"items": items, "messages": messages})),
        )
            .into_response(),
        Ok(Err(e)) => for_you_response(Ok(Err(e))),
        Err(e) => for_you_response(Err(e)),
    }
}

/// The times of the replies aoe's send queue still holds for session `id`. One
/// it no longer holds has reached its session.
fn held_replies(id: &str) -> anyhow::Result<Vec<chrono::DateTime<chrono::Utc>>> {
    Ok(send_queue::pending_in(&send_queue::queue_root()?, id)
        .iter()
        .filter_map(|file| send_queue::read(file).ok()?.reply_to)
        .collect())
}

/// What the user wrote without a card, in every queue of `owners`. One the
/// send queue no longer holds has reached its session.
fn messages(root: &std::path::Path, owners: &[Instance]) -> anyhow::Result<Vec<serde_json::Value>> {
    let now = chrono::Utc::now();
    let mut rows = Vec::new();
    for owner in owners {
        let items = for_you::load_in(root, &owner.id)?;
        let mut mine = for_you::messages_json(&items, &owner.id, now);
        if mine.iter().any(|m| m["stage"] == "queued") {
            let held = held_replies(&owner.id)?;
            for message in mine.iter_mut().filter(|m| m["stage"] == "queued") {
                if !held
                    .iter()
                    .any(|at| serde_json::json!(at) == message["sent_at"])
                {
                    message["stage"] = "sent".into();
                }
            }
        }
        rows.append(&mut mine);
    }
    Ok(rows)
}

/// Every For agent queue of the profile with open or lately handled items. Spec:
/// docs/guides/session-for-agent.md, "API".
pub async fn get_for_agent(State(state): State<Arc<AppState>>) -> axum::response::Response {
    use crate::session::for_agent;
    let profile = crate::session::config::effective_profile(&state.profile);
    let readers: Vec<_> = state
        .instances
        .read()
        .await
        .iter()
        .filter(|i| i.source_profile == profile && (!state.cityhall_mode || i.is_structured()))
        .cloned()
        .collect();
    let read = tokio::task::spawn_blocking(move || {
        for_agent::queues_in(&for_agent::root()?, &readers, chrono::Utc::now())
    })
    .await;
    match read {
        Ok(Ok(queues)) => (
            [(axum::http::header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({"queues":queues})),
        )
            .into_response(),
        other => {
            tracing::warn!(target: "http.api.sessions", "For agent not read: {other:?}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

pub async fn get_for_you(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> axum::response::Response {
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    let Some(owner) = state
        .instances
        .read()
        .await
        .iter()
        .find(|i| i.id == id)
        .cloned()
    else {
        return session_not_found();
    };
    let read = tokio::task::spawn_blocking(move || {
        let cards = for_you::open_cards(&for_you::root()?, &owner)?;
        Ok(for_you::open_in_order(&cards)
            .into_iter()
            .map(for_you::Item::card_json)
            .collect())
    })
    .await;
    for_you_response(read)
}

fn for_you_response(
    read: Result<anyhow::Result<Vec<serde_json::Value>>, tokio::task::JoinError>,
) -> axum::response::Response {
    match read {
        Ok(Ok(items)) => (
            [(axum::http::header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({"items":items})),
        )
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

pub async fn get_for_you_html(
    State(state): State<Arc<AppState>>,
    Path((id, revision)): Path<(String, String)>,
) -> axum::response::Response {
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    if !state.instances.read().await.iter().any(|i| i.id == id) {
        return session_not_found();
    }
    // Only the isolated viewer interprets this text as HTML.
    match tokio::task::spawn_blocking(move || for_you::read_html(&for_you::root()?, &id, &revision))
        .await
    {
        Ok(Ok(html)) => ([(axum::http::header::CACHE_CONTROL, "no-store")], html).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(serde::Deserialize)]
pub struct AnswerRequest {
    posted_at: chrono::DateTime<chrono::Utc>,
    message: String,
    html_revision: Option<String>,
    /// Chosen by the browser; the same id is the same answer, delivered once.
    #[serde(default)]
    id: Option<String>,
}

/// How an answer from the queue reaches the session's agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AnswerRoute {
    /// Into the send queue; the session's channel hands it over.
    Channel,
    /// Typed into the terminal now.
    Type,
    /// Into the send queue until the terminal's input box is empty.
    Hold,
}

/// An answer never waits on the terminal's input box and never touches a
/// draft in it (docs/guides/session-for-you.md, "Answering"). Only a Claude
/// terminal has a box aoe can read; a pane that is not running is typed into,
/// which revives it.
fn answer_route(
    claude_terminal: bool,
    channel_alive: bool,
    input_box: Option<InputBox>,
    behind_others: bool,
) -> AnswerRoute {
    match (claude_terminal, channel_alive, input_box) {
        (false, _, _) | (true, false, None) => AnswerRoute::Type,
        (true, true, _) => AnswerRoute::Channel,
        (true, false, Some(InputBox::Empty)) if !behind_others => AnswerRoute::Type,
        (true, false, Some(_)) => AnswerRoute::Hold,
    }
}

fn reply_id(id: &str, posted_at: chrono::DateTime<chrono::Utc>) -> String {
    format!(
        "for-you-answer:{id}:{}",
        posted_at.to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true)
    )
}

pub async fn get_for_you_receipt(
    State(state): State<Arc<AppState>>,
    Path((id, posted_at, digest)): Path<(String, chrono::DateTime<chrono::Utc>, String)>,
) -> axum::response::Response {
    if let Some(resp) = crate::server::api::read_only_block(&state) {
        return resp;
    }
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    let profile = crate::session::config::effective_profile(&state.profile);
    let Some(owner) = state
        .instances
        .read()
        .await
        .iter()
        .find(|i| i.id == id && i.source_profile == profile)
        .cloned()
    else {
        return session_not_found();
    };
    let stage = if crate::session::automated_delivery::is_native_codex(&owner) {
        crate::session::automated_delivery::check_receipt(
            &owner,
            &reply_id(&id, posted_at),
            &digest,
        )
        .await
        .unwrap_or("unknown")
    } else {
        let held = tokio::task::spawn_blocking(move || held_replies(&id)).await;
        match held {
            Ok(Ok(held)) if held.contains(&posted_at) => "queued",
            Ok(Ok(_)) => "sent",
            _ => "unknown",
        }
    };
    (
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({"stage":stage})),
    )
        .into_response()
}

/// Marks a failed delivery that may still have arrived.
#[derive(Clone)]
struct Unconfirmed;

/// Hand `message` to the session without waiting on its terminal. Returns how
/// far it came and, for Codex's own queue, the digest that finds it there.
async fn deliver(
    state: &Arc<AppState>,
    id: &str,
    message: String,
    at: chrono::DateTime<chrono::Utc>,
    delivery_id: &str,
) -> Result<(&'static str, Option<String>), axum::response::Response> {
    let found = {
        let instances = state.instances.read().await;
        let Some(inst) = instances.iter().find(|i| i.id == id) else {
            return Err(session_not_found());
        };
        let claude_terminal = inst.tool == "claude"
            && !inst.is_structured()
            && !crate::session::automated_delivery::is_native_codex(inst);
        (
            claude_terminal,
            inst.title.clone(),
            inst.source_profile.clone(),
        )
    };
    let queued = {
        let id = id.to_string();
        let message = message.clone();
        tokio::task::spawn_blocking(move || -> anyhow::Result<AnswerRoute> {
            let (claude_terminal, title, profile) = found;
            if !claude_terminal {
                return Ok(AnswerRoute::Type);
            }
            let root = send_queue::queue_root()?;
            let pane = crate::tmux::Session::new(&id, &title)?;
            let input_box = pane.exists().then(|| match pane.capture_pane(0) {
                Ok(capture) => send_queue::claude_input_box(&capture),
                Err(_) => InputBox::NotFound,
            });
            let route = answer_route(
                true,
                send_queue::channel_alive(&root, &id),
                input_box,
                !send_queue::pending_in(&root, &id).is_empty(),
            );
            if route != AnswerRoute::Type {
                let item = Queued {
                    message,
                    sender: None,
                    reply_to: Some(at),
                };
                send_queue::enqueue_in(&root, &id, &item)?;
            }
            if route == AnswerRoute::Hold {
                crate::cli::send::spawn_helper(&profile, &["__deliver-queued", &id])?;
            }
            Ok(route)
        })
        .await
    };
    let route = match queued {
        Ok(Ok(route)) => route,
        Ok(Err(e)) => {
            tracing::warn!(target: "http.api.sessions", "For you answer not queued: {e:#}");
            return Err(api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "not_queued",
                "The answer could not be queued",
            ));
        }
        Err(e) => {
            tracing::warn!(target: "http.api.sessions", "For you answer task failed: {e}");
            return Err(StatusCode::INTERNAL_SERVER_ERROR.into_response());
        }
    };
    let digest = crate::session::automated_delivery::digest(message.as_bytes());
    let stage = if route == AnswerRoute::Type {
        match send_terminal_message(
            &state.session_service,
            &state.status_tx,
            id,
            message,
            true,
            Some(delivery_id),
        )
        .await
        {
            Ok(delivery) => match delivery.native_disposition {
                Some("recorded") => "received",
                Some("queued") => "queued",
                None => "sent",
                Some(_) => "unknown",
            },
            Err(e) => {
                let (status, code, why) = match e {
                    SendKeysError::NotFound | SendKeysError::Gone => {
                        (StatusCode::NOT_FOUND, "session_not_found", None)
                    }
                    SendKeysError::Tmux(_) | SendKeysError::Internal => {
                        (StatusCode::INTERNAL_SERVER_ERROR, "not_typed", None)
                    }
                    SendKeysError::NativeDelivery(why) => {
                        // A rejected start can follow a successful add. Only classify the add itself.
                        if why.contains("Native RPC rejected thread/queue/add") {
                            return Err(api_error(
                                StatusCode::CONFLICT,
                                "native_queue_rejected",
                                "Codex rejected the reply. Your draft is here.",
                            ));
                        }
                        (StatusCode::CONFLICT, "native_delivery_held", Some(why))
                    }
                    _ => (StatusCode::CONFLICT, "session_not_ready", None),
                };
                let busy = why
                    .as_deref()
                    .is_some_and(|w| w.ends_with("Session is busy. Try again shortly."));
                let message = why.map_or_else(
                    || "The answer was not delivered".to_string(),
                    |why| format!("Delivery unconfirmed: {why}"),
                );
                let mut resp = api_error(status, code, message);
                // A busy session took nothing, so the same id may come again.
                if code == "native_delivery_held" && !busy {
                    resp.extensions_mut().insert(Unconfirmed);
                }
                return Err(resp);
            }
        }
    } else {
        "queued"
    };
    let native_queue = route == AnswerRoute::Type && stage == "queued";
    Ok((stage, native_queue.then_some(digest)))
}

/// What an answer's id says before anything is delivered.
#[derive(Debug, PartialEq, Eq)]
enum Claim {
    New,
    Repeated(for_you::Stage),
    /// The card was closed or replaced while the answer waited on a device.
    Closed,
}

fn claim_answer(
    items: &mut Vec<for_you::Item>,
    id: &str,
    posted_at: chrono::DateTime<chrono::Utc>,
    text: &str,
    now: chrono::DateTime<chrono::Utc>,
) -> Claim {
    // The id first: an answer that arrived has closed its own card.
    if let Some(known) = for_you::message_mut(items, id) {
        return Claim::Repeated(known.stage);
    }
    if !items
        .iter()
        .any(|i| i.posted_at == posted_at && i.is_open())
    {
        return Claim::Closed;
    }
    for_you::keep_message(items, id, text, now, true);
    Claim::New
}

fn repeated(stage: for_you::Stage) -> axum::response::Response {
    Json(serde_json::json!({"repeated": true, "stage": stage})).into_response()
}

async fn change_items<R: Send + 'static>(
    id: &str,
    apply: impl FnOnce(&mut Vec<for_you::Item>) -> R + Send + 'static,
) -> Option<R> {
    let id = id.to_string();
    tokio::task::spawn_blocking(move || for_you::update_in(&for_you::root()?, &id, apply))
        .await
        .ok()?
        .ok()
}

/// Save how far a kept message came. Returns its stage, or none when it was
/// refused: it is then forgotten, so the same id can be tried again.
async fn settle_message(
    session: &str,
    message_id: String,
    delivered: &Result<(&'static str, Option<String>), axum::response::Response>,
) -> Option<for_you::Stage> {
    use crate::session::for_you::Stage;
    let stage = match delivered {
        // Codex's own queue already belongs to the session.
        Ok(("queued", None)) => Some(Stage::Queued),
        Ok(("received", _)) => Some(Stage::Received),
        Ok(("queued" | "sent", _)) => Some(Stage::Sent),
        Ok(_) => Some(Stage::Unknown),
        // Held by the native helper: it may have arrived, so it stays known.
        Err(resp) => resp
            .extensions()
            .get::<Unconfirmed>()
            .map(|_| Stage::Unknown),
    };
    let saved = change_items(session, move |items| match stage {
        None => for_you::forget_message(items, &message_id),
        Some(stage) => {
            if let Some(message) = for_you::message_mut(items, &message_id) {
                message.stage = stage;
            }
        }
    })
    .await;
    if saved.is_none() {
        tracing::warn!(target: "http.api.sessions", "For you message state not saved");
    }
    stage
}

/// Deliver an answer typed into the queue and close its item as answered if
/// it is still open.
pub async fn post_for_you_answer(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(mut req): Json<AnswerRequest>,
) -> axum::response::Response {
    if let Some(resp) = crate::server::api::read_only_block(&state) {
        return resp;
    }
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    crate::server::live_ws::strip_paste_escapes(&mut req.message);
    let message = req.message.trim().to_string();
    if message.is_empty() {
        return api_error(
            StatusCode::BAD_REQUEST,
            "message_empty",
            "An answer has text",
        );
    }
    if let Some(answer_id) = req.id.clone() {
        if answer_id.is_empty() || answer_id.len() > 128 {
            return api_error(
                StatusCode::BAD_REQUEST,
                "bad_id",
                "An id has 1 to 128 characters",
            );
        }
        // Before the form check: an answer that arrived has closed its own form.
        let known = change_items(&id, move |items| {
            for_you::message_mut(items, &answer_id).map(|m| m.stage)
        })
        .await;
        if let Some(Some(stage)) = known {
            return repeated(stage);
        }
    }
    let _form_claim = if let Some(revision) = req.html_revision.clone() {
        let owner = id.clone();
        let posted_at = req.posted_at;
        match tokio::task::spawn_blocking(move || {
            for_you::claim_form(&for_you::root()?, &owner, posted_at, &revision)
        })
        .await
        {
            Ok(Ok(file)) => Some(file),
            Ok(Err(_)) => {
                return api_error(
                    StatusCode::CONFLICT,
                    "form_stale",
                    "Form unavailable or already being answered",
                )
            }
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    } else {
        None
    };
    if let Some(answer_id) = req.id.clone() {
        let (posted_at, words) = (req.posted_at, message.clone());
        let claim = change_items(&id, move |items| {
            claim_answer(items, &answer_id, posted_at, &words, chrono::Utc::now())
        })
        .await;
        match claim {
            Some(Claim::New) => {}
            Some(Claim::Repeated(stage)) => return repeated(stage),
            Some(Claim::Closed) => {
                return api_error(
                    StatusCode::CONFLICT,
                    "card_closed",
                    "This card is no longer open",
                )
            }
            None => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }
    let delivery_id = reply_id(&id, req.posted_at);
    let delivered = deliver(&state, &id, message, req.posted_at, &delivery_id).await;
    if let Some(answer_id) = req.id.clone() {
        settle_message(&id, answer_id, &delivered).await;
    }
    let (stage, digest) = match delivered {
        Ok(delivered) => delivered,
        Err(resp) => return resp,
    };
    let posted_at = req.posted_at;
    let closed = tokio::task::spawn_blocking(move || {
        let root = for_you::root()?;
        for_you::update_in(&root, &id, |items| {
            // Never close a replacement published during an in-flight reply.
            if let Some(revision) = req.html_revision.as_deref() {
                if !items.iter().any(|i| {
                    i.posted_at == posted_at && i.html_revision.as_deref() == Some(revision)
                }) {
                    return false;
                }
            }
            for_you::close(items, posted_at, How::Answered, chrono::Utc::now())
        })
    })
    .await;
    if !matches!(closed, Ok(Ok(_))) {
        tracing::warn!(target: "http.api.sessions", "For you item not closed after its answer");
    }
    Json(serde_json::json!({
        "sent": true,
        "queued": stage == "queued",
        "stage": stage,
        "digest": digest,
    }))
    .into_response()
}

#[derive(serde::Deserialize)]
pub struct MessageRequest {
    id: String,
    message: String,
    /// Written in Terminal: it arrives as written and is not listed.
    #[serde(default)]
    terminal: bool,
}

/// Deliver what the user wrote without a card. A repeated `id` is the same
/// message and is never delivered again.
pub async fn post_for_you_message(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(mut req): Json<MessageRequest>,
) -> axum::response::Response {
    use crate::session::for_you::Stage;
    if let Some(resp) = crate::server::api::read_only_block(&state) {
        return resp;
    }
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    crate::server::live_ws::strip_paste_escapes(&mut req.message);
    let text = req.message.trim().to_string();
    if text.is_empty() || req.id.is_empty() || req.id.len() > 128 {
        return api_error(
            StatusCode::BAD_REQUEST,
            "message_empty",
            "A message has text and an id",
        );
    }
    if !state.instances.read().await.iter().any(|i| i.id == id) {
        return session_not_found();
    }
    let at = chrono::Utc::now();
    let (message_id, words, terminal) = (req.id.clone(), text.clone(), req.terminal);
    let kept = change_items(&id, move |items| {
        for_you::keep_message(items, &message_id, &words, at, terminal).ok_or_else(|| {
            for_you::message_mut(items, &message_id).map_or(Stage::Unknown, |m| m.stage)
        })
    })
    .await;
    let n = match kept {
        Some(Ok(n)) => n,
        Some(Err(stage)) => return repeated(stage),
        None => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let delivery_id = format!("for-you-message:{id}:{}", req.id);
    let words = if terminal {
        text
    } else {
        format!("For you #{n}: {text}")
    };
    let delivered = deliver(&state, &id, words, at, &delivery_id).await;
    let stage = settle_message(&id, req.id, &delivered).await;
    match (delivered, stage) {
        (Err(resp), None) => resp,
        _ => Json(serde_json::json!({"n": n, "stage": stage})).into_response(),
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
    if matches!(req.how, How::Dropped | How::Addressed) {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[serial_test::serial]
    async fn plain_serve_global_shows_local_cards_in_the_default_profile_and_respects_explicit_scope(
    ) {
        let _app = crate::session::test_support::isolate_app_dir();
        let root = for_you::root().unwrap();
        let mut owners = Vec::new();
        std::fs::create_dir_all(&root).unwrap();
        let default = crate::session::config::effective_profile("");
        for profile in ["test", default.as_str(), "foreign"] {
            let mut inst = Instance::new(profile, "/tmp");
            inst.source_profile = profile.into();
            let queue = root.join(format!("{}.json", inst.id));
            let data = r#"[{"posted_at":"2026-12-01T00:00:00Z","score":5,"state":"info","line":"private","body":"text"}]"#;
            std::fs::write(queue, data).unwrap();
            owners.push(inst);
        }
        use crate::server::test_support::{build_test_app_state, build_test_app_state_cityhall};
        let mut plain = build_test_app_state(owners.clone());
        Arc::get_mut(&mut plain).unwrap().profile.clear();
        for (state, expected) in [
            (plain, vec![default.as_str()]),
            (build_test_app_state(owners.clone()), vec!["test"]),
            (build_test_app_state_cityhall(owners), vec![]),
        ] {
            let response = get_global_for_you(State(state)).await;
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            let profiles: Vec<_> = json["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|card| card["session_title"].as_str().unwrap())
                .collect();
            assert_eq!(profiles, expected);
        }
    }

    #[test]
    fn an_answer_never_waits_on_or_types_into_a_terminal_draft() {
        use AnswerRoute::*;
        let cases = [
            // (claude terminal, channel, box, behind others) -> route
            ((true, true, Some(InputBox::Draft), false), Channel),
            ((true, true, Some(InputBox::Empty), false), Channel),
            ((true, true, None, false), Channel),
            ((true, false, Some(InputBox::Empty), false), Type),
            // his draft is in the box: held, never merged into it
            ((true, false, Some(InputBox::Draft), false), Hold),
            ((true, false, Some(InputBox::NotFound), false), Hold),
            ((true, false, Some(InputBox::Menu), false), Hold),
            // answers arrive in the order sent
            ((true, false, Some(InputBox::Empty), true), Hold),
            // a stopped pane is revived by typing
            ((true, false, None, false), Type),
            ((false, false, None, false), Type),
        ];
        for ((claude, channel, input_box, behind), expected) in cases {
            assert_eq!(
                answer_route(claude, channel, input_box, behind),
                expected,
                "{claude} {channel} {input_box:?} {behind}"
            );
        }
    }

    /// A device that lost the reply sends the same answer again.
    #[test]
    fn an_answer_sent_again_is_known_and_a_closed_card_takes_none() {
        let at = |s| chrono::DateTime::from_timestamp(s, 0).unwrap();
        let card = |s| {
            serde_json::from_value::<for_you::Item>(serde_json::json!({
                "posted_at": at(s), "n": 0, "state": "answer", "score": 5, "line": format!("card {s}"),
            }))
            .unwrap()
        };
        let mut items = Vec::new();
        for_you::add(&mut items, card(1));
        for_you::add(&mut items, card(2));
        let mut claim = |id, card| claim_answer(&mut items, id, at(card), "yes", at(9));
        assert_eq!(claim("a", 1), Claim::New);
        assert_eq!(claim("a", 1), Claim::Repeated(for_you::Stage::Unknown));
        for_you::close(&mut items, at(1), How::Answered, at(10));
        let mut claim = |id, card| claim_answer(&mut items, id, at(card), "yes", at(11));
        // Its own card is closed by then: still the same answer, not a stale one.
        assert_eq!(claim("a", 1), Claim::Repeated(for_you::Stage::Unknown));
        assert_eq!(claim("b", 1), Claim::Closed);
        assert_eq!(claim("b", 2), Claim::New, "a refused id is not used up");
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn a_claude_answer_is_queued_while_the_send_queue_holds_it_then_sent() {
        let _app = crate::session::test_support::isolate_app_dir();
        let mut claude = Instance::new("synthetic", "/tmp");
        claude.id = "1111111111111111".into();
        claude.tool = "claude".into();
        // The profile the test server runs in.
        claude.source_profile = "test".into();
        let owner = claude.id.clone();
        let state = crate::server::test_support::build_test_app_state(vec![claude]);
        let at = chrono::Utc::now();
        let stage = || async {
            let path = Path((owner.clone(), at, "none".to_string()));
            let resp = get_for_you_receipt(State(state.clone()), path).await;
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                .await
                .unwrap();
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["stage"].clone()
        };
        let item = Queued {
            message: "synthetic answer".into(),
            sender: None,
            reply_to: Some(at),
        };
        let file = send_queue::enqueue_in(&send_queue::queue_root().unwrap(), &owner, &item)
            .unwrap()
            .unwrap();
        assert_eq!(stage().await, "queued");
        std::fs::remove_file(file).unwrap();
        assert_eq!(stage().await, "sent");
    }

    /// Viktor's answer to a Codex session's For you card failed with 409
    /// session_not_ready (11 Dec): it was sent with no delivery ID.
    #[tokio::test]
    #[serial_test::serial]
    async fn answering_a_codex_for_you_card_is_not_refused_as_session_not_ready() {
        let _app = crate::session::test_support::isolate_app_dir();
        let project = tempfile::tempdir().unwrap();
        let helper = project.path().join("fixture.cjs");
        std::fs::write(&helper, r#"
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const p=JSON.parse(fs.readFileSync(0,'utf8'));
fs.appendFileSync(path.join(__dirname,'ids'),JSON.stringify(p)+'\n');
if(!p.deliveryId) { console.error('Native Codex delivery requires the original stable delivery_id');process.exitCode=1; }
else if(fs.existsSync(path.join(__dirname,'uncertain'))) { console.error('synthetic uncertain delivery');process.exitCode=1; }
else console.log(JSON.stringify({deliveryId:p.deliveryId,textSha256:crypto.createHash('sha256').update(p.text).digest('hex'),imageSha256:[],disposition:'queued'}));
"#).unwrap();
        let _env = crate::session::test_support::EnvGuard::set(&[(
            "AOE_CODEX_QUEUE_HELPER",
            helper.as_os_str(),
        )]);
        let config =
            crate::session::config::profile_config::get_profile_config_path("default").unwrap();
        std::fs::create_dir_all(config.parent().unwrap()).unwrap();
        std::fs::write(
            config,
            format!(
                "[session.agent_config_dir]\ncodex = {:?}\n",
                project.path().to_str().unwrap()
            ),
        )
        .unwrap();
        let mut codex = Instance::new("synthetic", &project.path().to_string_lossy());
        codex.id = "1111111111111111".into();
        codex.tool = "codex".into();
        codex.source_profile = "default".into();
        codex.agent_session_id = Some("11111111-1111-4111-8111-111111111111".into());
        crate::session::Storage::new_unwatched("default")
            .unwrap()
            .update(|rows, _| {
                *rows = vec![codex.clone()];
                Ok(())
            })
            .unwrap();
        let state = crate::server::test_support::build_test_app_state(vec![codex]);
        let posted_at = chrono::Utc::now();
        let root = for_you::root().unwrap();
        for_you::update_in(&root, "1111111111111111", |items| {
            for_you::add(
                items,
                for_you::Item {
                    posted_at,
                    n: 0,
                    state: crate::session::priority::SessionState::Info,
                    score: 5,
                    line: "synthetic card".into(),
                    options: Vec::new(),
                    body: None,
                    html_revision: None,
                    global_override: None,
                    closed: None,
                    message: None,
                    re: None,
                },
            )
        })
        .unwrap();
        let owner = "1111111111111111";
        let submit = |posted_at, message: String, html_revision: Option<String>| {
            let state = state.clone();
            async move {
                let resp = post_for_you_answer(
                    State(state.clone()),
                    Path(owner.to_string()),
                    Json(AnswerRequest {
                        posted_at,
                        message,
                        html_revision,
                        id: None,
                    }),
                )
                .await;
                let status = resp.status();
                let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                    .await
                    .unwrap();
                let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                (status, json)
            }
        };
        let answer = || submit(posted_at, "synthetic answer".into(), None);
        let open = || {
            for_you::update_in(&root, "1111111111111111", |items| {
                items
                    .iter()
                    .any(|i| i.posted_at == posted_at && i.is_open())
            })
            .unwrap()
        };

        std::fs::write(project.path().join("uncertain"), "fixture").unwrap();
        let (status, json) = answer().await;
        assert_ne!(json["error"], "session_not_ready", "{json}");
        assert_eq!(status, StatusCode::CONFLICT, "{json}");
        assert_eq!(json["error"], "native_delivery_held", "{json}");
        assert!(
            json["message"]
                .as_str()
                .unwrap()
                .contains("synthetic uncertain delivery"),
            "the failure says why: {json}"
        );
        assert!(open(), "an undelivered answer leaves the item open");

        std::fs::remove_file(project.path().join("uncertain")).unwrap();
        let (status, json) = answer().await;
        assert_eq!(status, StatusCode::OK, "{json}");
        assert_eq!(json["stage"], "queued");
        assert_eq!(json["queued"], true);
        assert_eq!(json["digest"].as_str().unwrap().len(), 64);
        assert!(!open(), "a delivered answer closes the item");
        let packets = || {
            std::fs::read_to_string(project.path().join("ids"))
                .unwrap()
                .lines()
                .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
                .collect::<Vec<_>>()
        };
        let plain = packets();
        assert_eq!(plain.len(), 2);
        assert_eq!(plain[0]["text"], "synthetic answer");
        assert_eq!(plain[0]["deliveryId"], reply_id(owner, posted_at));
        assert_eq!(plain[0]["deliveryId"], plain[1]["deliveryId"]);

        let at = posted_at + chrono::Duration::seconds(1);
        let (old, current) = for_you::update_in(&root, owner, |items| {
            let mut card = items[0].clone();
            card.posted_at = at;
            card.closed = None;
            card.line = "Plan".into();
            assert!(for_you::add(items, card));
            let attach = |items: &mut Vec<for_you::Item>, html| {
                for_you::edit_html(&root, owner, items, 2, html).unwrap();
                items[1].html_revision.clone().unwrap()
            };
            let old = attach(items, "<input name=old data-aoe-reply>");
            let current = attach(items, r#"<input name=B type=checkbox data-aoe-reply checked><textarea name=changes data-aoe-reply></textarea><input name="A.D1 percent" type=number data-aoe-reply>"#);
            (old, current)
        }).unwrap();
        let text = format!(
            "Re \"Plan\": Scope\nAoE form v1: {}",
            serde_json::json!({
                "revision": current, "fields": {"B":false, "changes":"Two\nlines ✓", "A.D1 percent":"42.50"}
            })
        );
        let form = || submit(at, text.clone(), Some(current.clone()));
        for (stamp, revision) in [(at, old), (posted_at, current.clone())] {
            let (status, json) = submit(stamp, text.clone(), Some(revision)).await;
            assert_eq!(status, StatusCode::CONFLICT);
            assert_eq!(json["error"], "form_stale");
        }
        assert_eq!(packets().len(), 2);
        std::fs::write(project.path().join("uncertain"), "fixture").unwrap();
        assert_eq!(form().await.1["error"], "native_delivery_held");
        assert!(for_you::load_in(&root, owner).unwrap()[1].is_open());
        std::fs::remove_file(project.path().join("uncertain")).unwrap();
        let (a, b) = tokio::join!(form(), form());
        let (accepted, duplicate) = if a.0 == StatusCode::OK {
            (a, b)
        } else {
            (b, a)
        };
        assert_eq!(accepted.0, StatusCode::OK);
        assert_eq!(accepted.1["stage"], "queued");
        assert_eq!(duplicate.1["error"], "form_stale");
        assert_eq!(form().await.1["error"], "form_stale");
        assert!(!for_you::load_in(&root, owner).unwrap()[1].is_open());
        let sent = packets();
        assert_eq!(
            sent.len(),
            4,
            "one failed form attempt and one successful retry"
        );
        for packet in &sent[2..] {
            assert_eq!(packet["sessionId"], owner);
            assert_eq!(packet["threadId"], "11111111-1111-4111-8111-111111111111");
            assert_eq!(packet["deliveryId"], reply_id(owner, at));
            assert_eq!(packet["text"], text);
        }
    }
}
