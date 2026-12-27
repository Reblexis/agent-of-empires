//! Send-message, paste-image, and read-output endpoints.
//!
//! Send plus read-output are the minimum primitive an external orchestrator
//! needs to drive an aoe session as a controlled subagent, without a keyboard
//! or websocket attach.

use super::*;
use crate::server::session_service::SessionService;

#[derive(Deserialize)]
pub struct SendMessageRequest {
    pub message: String,
    #[serde(default)]
    pub delivery_id: Option<String>,
    /// Auto-revive a dead/stopped session before sending. Defaults to `true`;
    /// `false` is fail-loud, matching the `--no-revive` CLI flag.
    #[serde(default = "default_revive")]
    pub revive: bool,
}

fn default_revive() -> bool {
    true
}

/// Why a terminal send failed; the HTTP handler and the plugin RPC each map it to their own
/// wire shape.
pub(crate) enum SendKeysError {
    NotFound,
    NotRunning,
    ResumeFailed(String),
    Transient(Status),
    StructuredView,
    Blocked(crate::session::StartBlocked),
    Gone,
    Tmux(anyhow::Error),
    NativeDelivery(String),
    Internal,
}

type SendKeysResult =
    Result<(EnsureReadyOutcome, Instance), Box<(Instance, EnsureReadyOutcome, SendKeysError)>>;

pub(crate) struct TerminalMessageDelivery {
    pub revived: bool,
    pub native_disposition: Option<&'static str>,
}

impl TerminalMessageDelivery {
    fn terminal(revived: bool) -> Self {
        Self {
            revived,
            native_disposition: None,
        }
    }
}

/// Queue native Codex input, or serialize other agents' terminal sends.
pub(crate) async fn send_terminal_message(
    service: &SessionService,
    status_tx: &tokio::sync::broadcast::Sender<crate::server::push::StatusChange>,
    id: &str,
    message: String,
    revive: bool,
    delivery_id: Option<&str>,
) -> Result<TerminalMessageDelivery, SendKeysError> {
    send_terminal_message_with_images(
        service,
        status_tx,
        id,
        message,
        revive,
        delivery_id,
        PreparedNativeInput::default(),
    )
    .await
}

#[derive(Default)]
pub(crate) struct PreparedNativeInput<'a> {
    pub images: &'a [std::path::PathBuf],
    pub expected_native: Option<bool>,
}

pub(crate) async fn send_terminal_message_with_images(
    service: &SessionService,
    status_tx: &tokio::sync::broadcast::Sender<crate::server::push::StatusChange>,
    id: &str,
    message: String,
    revive: bool,
    delivery_id: Option<&str>,
    prepared: PreparedNativeInput<'_>,
) -> Result<TerminalMessageDelivery, SendKeysError> {
    // Serialize concurrent sends (and other tmux mutations) for this id, or two
    // racing POSTs interleave their bytes inside the pane.
    let inst_lock = service.instance_lock(id).await;
    let _guard = inst_lock.lock().await;

    let Some(instance) = service
        .instances
        .read()
        .await
        .iter()
        .find(|i| i.id == id)
        .cloned()
    else {
        return Err(SendKeysError::NotFound);
    };

    if prepared.expected_native.is_some_and(|expected| {
        expected != crate::session::automated_delivery::is_native_codex(&instance)
    }) {
        return Err(SendKeysError::NativeDelivery(
            "Target changed while preparing attachments; original delivery held".into(),
        ));
    }
    // Covers `revive: false` and a live pane too; an archived session takes no input.
    if let Err(blocked) = instance.ensure_startable() {
        return Err(SendKeysError::Blocked(blocked));
    }

    // Chat never uses the terminal as an answer to a menu, even if the
    // browser's session status has not caught up with the current prompt.
    let chat = delivery_id.is_some_and(|id| id.starts_with("aoe-chat-"));
    if chat && instance.status == Status::Waiting {
        return Err(SendKeysError::Transient(Status::Waiting));
    }

    // Codex records its conversation only after a first message, so that one is typed.
    // Its commands act only when typed; its queue would hand them over as text.
    let command = matches!(message.trim(), "/compact" | "/new");
    let first = chat
        && prepared.images.is_empty()
        && (command
            || !instance
                .agent_session_id
                .as_deref()
                .is_some_and(|sid| !sid.trim().is_empty()));
    let native = crate::session::automated_delivery::is_native_codex(&instance);
    if native && !first {
        let paths = prepared.images.to_vec();
        let images = tokio::task::spawn_blocking(move || {
            paths
                .iter()
                .map(|path| crate::session::automated_delivery::NativeImage::from_path(path))
                .collect::<anyhow::Result<Vec<_>>>()
        })
        .await
        .map_err(|e| SendKeysError::NativeDelivery(e.to_string()))?
        .map_err(|e| SendKeysError::NativeDelivery(e.to_string()))?;
        let disposition = crate::session::automated_delivery::send_with_images(
            &instance,
            &message,
            delivery_id,
            &images,
        )
        .await
        .map_err(|e| SendKeysError::NativeDelivery(format!("{e:#}")))?;
        return Ok(TerminalMessageDelivery {
            revived: false,
            native_disposition: Some(disposition),
        });
    }

    if !prepared.images.is_empty() {
        return Err(SendKeysError::NativeDelivery(
            "Typed native images require a native Codex target".into(),
        ));
    }
    let sync_base = instance.clone();
    let tool = instance.tool.clone();
    let send_result = tokio::task::spawn_blocking(move || -> SendKeysResult {
        // Revive the pane before sending, unless the caller opted out: a send
        // to a dead pane silently writes keystrokes to a corpse.
        //
        // The Err arm surfaces both `inst_owned` and the `EnsureReadyOutcome`,
        // so the caller can sync post-resume-path mutations back to live state
        // whichever failure path fires, and can tell a cascade-fired outcome
        // from the no-op `AlreadyAlive` one. Without that split, the
        // `revive=false + NotRunning` path would clobber live `last_error`.
        let mut inst_owned = instance;
        let outcome = if revive {
            match inst_owned.ensure_pane_ready() {
                Ok(o) => o,
                Err(e) => {
                    let mapped = match e {
                        EnsureReadyError::Transient(s) => SendKeysError::Transient(s),
                        EnsureReadyError::StructuredView => SendKeysError::StructuredView,
                        EnsureReadyError::Blocked(b) => SendKeysError::Blocked(b),
                        EnsureReadyError::Tmux(e) => SendKeysError::Tmux(e),
                    };
                    // Tagged AlreadyAlive because ensure_pane_ready did not
                    // mutate user-visible state here, keeping the outer
                    // `did_work` flag false. `EnsureReadyError::Tmux` covers
                    // both an unmutated pre-cascade failure and a committed
                    // post-resume-path one, so its outer arm syncs
                    // unconditionally; the others bail before any mutation.
                    return Err(Box::new((
                        inst_owned,
                        EnsureReadyOutcome::AlreadyAlive,
                        mapped,
                    )));
                }
            }
        } else {
            EnsureReadyOutcome::AlreadyAlive
        };
        if let EnsureReadyOutcome::ResumeFailed { sid } = &outcome {
            return Err(Box::new((
                inst_owned,
                outcome.clone(),
                SendKeysError::ResumeFailed(sid.clone()),
            )));
        }
        let tmux_session = match inst_owned.tmux_session() {
            Ok(s) => s,
            Err(e) => return Err(Box::new((inst_owned, outcome, SendKeysError::Tmux(e)))),
        };
        if !tmux_session.exists() {
            return Err(Box::new((inst_owned, outcome, SendKeysError::NotRunning)));
        }
        let _input_lock = match inst_owned.lock_for_input() {
            Ok(lock) => lock,
            Err(e) => {
                let err = if let Some(blocked) = e.downcast_ref::<crate::session::StartBlocked>() {
                    SendKeysError::Blocked(*blocked)
                } else if e.is::<crate::session::SessionGone>() {
                    SendKeysError::Gone
                } else {
                    SendKeysError::Tmux(e)
                };
                return Err(Box::new((inst_owned, outcome, err)));
            }
        };
        if chat && (tool == "claude" || native) {
            let empty = tmux_session
                .capture_pane(0)
                .is_ok_and(|pane| crate::session::chat_keys::box_takes_text(&tool, &pane));
            if !empty {
                return Err(Box::new((
                    inst_owned,
                    outcome,
                    SendKeysError::Transient(Status::Waiting),
                )));
            }
        }
        let delay = crate::agents::send_keys_enter_delay(&tool);
        if let Err(e) = tmux_session.send_keys_with_delay(&message, delay) {
            return Err(Box::new((inst_owned, outcome, SendKeysError::Tmux(e))));
        }
        Ok((outcome, inst_owned))
    })
    .await;

    match send_result {
        Ok(Ok((outcome, started))) => {
            // ensure_pane_ready mutated `started` on the clone, so sync it back
            // or a rapid follow-up generates a fresh `agent_session_id` and
            // orphans the prior Claude conversation. See `apply_post_restart_sync`.
            // Also stamps last_accessed_at for the activity column.
            let mut instances = service.instances.write().await;
            let revived = !matches!(outcome, EnsureReadyOutcome::AlreadyAlive);
            let profile = if let Some(i) = instances.iter_mut().find(|i| i.id == id) {
                if revived {
                    sync_live_after_restart(status_tx, i, &sync_base, &started);
                }
                i.touch_after_input();
                i.source_profile.clone()
            } else {
                // Deleted between the send and the stamp; nothing to persist.
                return Ok(TerminalMessageDelivery::terminal(revived));
            };
            drop(instances);
            let id_for_save = id.to_string();
            let file_watch = service.file_watch.clone();
            tokio::task::spawn_blocking(move || {
                if let Ok(storage) = Storage::new(&profile, file_watch) {
                    if let Err(e) = storage.update(|all, _groups| {
                        if let Some(disk_inst) = all.iter_mut().find(|i| i.id == id_for_save) {
                            if revived {
                                apply_post_restart_sync(disk_inst, &sync_base, &started);
                            }
                            disk_inst.touch_after_input();
                        }
                        Ok(())
                    }) {
                        tracing::warn!(target: "http.api.sessions", "send_message: persist failed: {e}");
                    }
                }
            });
            Ok(TerminalMessageDelivery::terminal(revived))
        }
        Ok(Err(boxed)) => {
            let (started, outcome, send_err) = *boxed;
            // Anything other than AlreadyAlive means ensure_pane_ready touched
            // fields the live entry needs (fresh sid, last_start_time), so sync
            // only when work happened.
            let did_work = !matches!(outcome, EnsureReadyOutcome::AlreadyAlive);
            match &send_err {
                // An external kill or a remain-on-exit-off crash can race
                // ensure_pane_ready's Alive decision. Use the narrow sync
                // helper so status and last_error stay untouched: NotRunning
                // is recoverable, and `Starting` from finalize_launch would
                // briefly mis-paint a broken pane. A peer that shelved the row
                // after a revive launched also keeps the launch identity.
                SendKeysError::NotRunning | SendKeysError::Blocked(_) => {
                    if did_work {
                        let mut instances = service.instances.write().await;
                        if let Some(i) = instances.iter_mut().find(|i| i.id == id) {
                            apply_cascade_state_sync(i, &sync_base, &started);
                        }
                    }
                }
                SendKeysError::ResumeFailed(_) => {
                    let mut instances = service.instances.write().await;
                    if let Some(i) = instances.iter_mut().find(|i| i.id == id) {
                        sync_live_after_restart(status_tx, i, &sync_base, &started);
                    }
                }
                // Mirror `ensure_session`'s Err arm: full sync, then
                // override `status` and `last_error` so observers do not see
                // `Status::Starting` on a broken session. Tmux Err is the
                // catch-all for both an unmutated pre-cascade failure and a
                // post-resume-path one whose durable state must be copied
                // back from the clone.
                SendKeysError::Tmux(e) => {
                    tracing::error!(target: "http.api.sessions", "send_message: tmux error for {id}: {e}");
                    let msg = e.to_string();
                    let mut instances = service.instances.write().await;
                    if let Some(i) = instances.iter_mut().find(|i| i.id == id) {
                        if sync_live_after_restart(status_tx, i, &sync_base, &started) {
                            let synced_status = i.status;
                            i.status = crate::session::Status::Error;
                            i.last_error = Some(msg);
                            publish_status_change(status_tx, i, synced_status);
                        }
                    }
                }
                SendKeysError::NotFound
                | SendKeysError::Transient(_)
                | SendKeysError::StructuredView
                | SendKeysError::Gone
                | SendKeysError::NativeDelivery(_)
                | SendKeysError::Internal => {}
            }
            Err(send_err)
        }
        Err(e) => {
            tracing::error!(target: "http.api.sessions", "send_message: blocking task panicked for {id}: {e}");
            Err(SendKeysError::Internal)
        }
    }
}

pub async fn send_message(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    req: Result<Json<SendMessageRequest>, axum::extract::rejection::JsonRejection>,
) -> impl IntoResponse {
    if state.read_only {
        return crate::server::api::read_only_response();
    }
    // Terminal keystroke injection: CityHall sessions are structured-view only,
    // so close this explicitly rather than leaning on the downstream error.
    if let Some(resp) = crate::server::api::cityhall_block(&state) {
        return resp;
    }
    let Json(mut req) = match req {
        Ok(j) => j,
        Err(rej) => return rej.into_response(),
    };

    crate::server::live_ws::strip_paste_escapes(&mut req.message);
    let len = req.message.trim_end_matches(['\r', '\n']).len();
    req.message.truncate(len);
    if req.message.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "message_empty"})),
        )
            .into_response();
    }

    match send_terminal_message(
        &state.session_service,
        &state.status_tx,
        &id,
        req.message,
        req.revive,
        req.delivery_id.as_deref(),
    )
    .await
    {
        Ok(delivery) => (
            StatusCode::OK,
            Json(serde_json::json!({"sent": true, "queued": delivery.native_disposition == Some("queued"), "recorded": delivery.native_disposition == Some("recorded")})),
        )
            .into_response(),
        Err(SendKeysError::NotFound | SendKeysError::Gone) => bare_not_found(),
        Err(SendKeysError::NotRunning) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({"error": "session_not_running"})),
        )
            .into_response(),
        Err(SendKeysError::ResumeFailed(sid)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "error": "resume_failed",
                "message": format!("Resume failed for sid {sid}; preserved for explicit retry"),
                "resume_session_id": sid,
            })),
        )
            .into_response(),
        Err(SendKeysError::Transient(Status::Waiting)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({"error":"chat_terminal_busy"})),
        ).into_response(),
        Err(SendKeysError::Transient(status)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "error": "session_transient",
                "status": format!("{status:?}"),
            })),
        )
            .into_response(),
        Err(SendKeysError::StructuredView) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "acp_mode_unsupported"})),
        )
            .into_response(),
        Err(SendKeysError::Blocked(blocked)) => crate::server::api::start_blocked_response(blocked),
        Err(SendKeysError::Tmux(_)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": "tmux_error"})),
        )
            .into_response(),
        Err(SendKeysError::NativeDelivery(message)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({"error": "native_delivery_held", "message": message})),
        )
            .into_response(),
        Err(SendKeysError::Internal) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": "internal"})),
        )
            .into_response(),
    }
}

/// Max decoded size of a pasted image (5 MiB), matching Claude Code's
/// attachment cap. The route body limit leaves headroom for base64 overhead.
pub(super) const MAX_PASTE_IMAGE_BYTES: usize = 5 * 1024 * 1024;

/// Directory, relative to the session worktree, holding images pasted into the
/// live terminal. Inside the worktree so a Docker-sandboxed pane, which cannot
/// see the host temp dir, can still read the file. A self-ignoring `.gitignore`
/// keeps the blobs out of git (#2678).
const PASTE_IMAGE_DIR: &str = ".aoe-pasted-images";

#[derive(Deserialize)]
pub struct PasteImageRequest {
    /// Client-declared MIME. Advisory only: the extension and the
    /// accept/reject decision come from magic-byte sniffing.
    #[serde(default)]
    pub mime_type: String,
    /// Standard-base64 image bytes.
    pub data: String,
}

pub(super) fn paste_image_extension(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => "bin",
    }
}

/// Write the decoded blob into the worktree's paste-image dir and return the
/// host path plus the generated file name. Sync I/O; call from a blocking pool.
pub(super) fn write_paste_image(
    project_path: &str,
    bytes: &[u8],
    ext: &str,
) -> std::io::Result<(std::path::PathBuf, String)> {
    let dir = std::path::Path::new(project_path).join(PASTE_IMAGE_DIR);
    std::fs::create_dir_all(&dir)?;
    // A `.gitignore` of `*` also ignores itself, so the directory stays
    // invisible to `git add` with no git subprocess.
    let gitignore = dir.join(".gitignore");
    if !gitignore.exists() {
        std::fs::write(&gitignore, "*\n")?;
    }
    let file_name = format!("aoe-paste-{}.{}", uuid::Uuid::new_v4(), ext);
    let path = dir.join(&file_name);
    // create_new: uuid names never collide; fail loud if the impossible happens.
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    std::io::Write::write_all(&mut f, bytes)?;
    Ok((path, file_name))
}

pub(super) fn write_delivery_image(
    project_path: &str,
    bytes: &[u8],
    ext: &str,
    delivery_id: &str,
    index: usize,
) -> std::io::Result<(std::path::PathBuf, String)> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update((delivery_id.len() as u64).to_le_bytes());
    hash.update(delivery_id.as_bytes());
    hash.update((index as u64).to_le_bytes());
    hash.update(bytes);
    let key: String = hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let name = format!("aoe-paste-{key}.{ext}");
    let target = std::path::Path::new(project_path)
        .join(PASTE_IMAGE_DIR)
        .join(&name);
    let (temporary, _) = write_paste_image(project_path, bytes, ext)?;
    let result = (|| {
        match std::fs::hard_link(&temporary, &target) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error),
        }
        if !std::fs::symlink_metadata(&target)?.is_file() || std::fs::read(&target)? != bytes {
            return Err(std::io::Error::other(
                "Original delivery image conflicts with retained bytes",
            ));
        }
        Ok((target, name))
    })();
    let _ = std::fs::remove_file(temporary);
    result
}

/// Map the host paste-image file to the path the tmux pane reads. A sandboxed
/// pane mounts the worktree under a container path, so `compute_volume_paths`
/// is reused to match that mount.
pub(super) fn pane_visible_paste_path(
    project_path: &str,
    is_sandboxed: bool,
    file_name: &str,
) -> String {
    if is_sandboxed {
        if let Ok((_, working_dir)) = crate::session::config::container_config::compute_volume_paths(
            std::path::Path::new(project_path),
            project_path,
        ) {
            return format!("{working_dir}/{PASTE_IMAGE_DIR}/{file_name}");
        }
    }
    std::path::Path::new(project_path)
        .join(PASTE_IMAGE_DIR)
        .join(file_name)
        .to_string_lossy()
        .to_string()
}

/// Save a clipboard image pasted into the live terminal and return the path the
/// tmux pane can read, so the CLI agent attaches it (#2678).
pub async fn paste_image(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    req: Result<Json<PasteImageRequest>, axum::extract::rejection::JsonRejection>,
) -> impl IntoResponse {
    use base64::Engine as _;

    if state.read_only {
        return crate::server::api::read_only_response();
    }
    // Allowed for the CityHall composer, but only against a structured session:
    // a terminal target would let a locked-down client write into another
    // session's worktree.
    if let Some(resp) = cityhall_block_non_structured(&state, &id).await {
        return resp;
    }
    let Json(req) = match req {
        Ok(j) => j,
        Err(rej) => return rej.into_response(),
    };

    let Some(instance) = find_instance(&state, &id).await else {
        return bare_not_found();
    };

    let bytes = match base64::engine::general_purpose::STANDARD.decode(req.data.as_bytes()) {
        Ok(b) => b,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": "invalid_base64"})),
            )
                .into_response();
        }
    };
    if bytes.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "empty"})),
        )
            .into_response();
    }
    if bytes.len() > MAX_PASTE_IMAGE_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({"error": "too_large"})),
        )
            .into_response();
    }
    let Some(mime) = crate::server::api::acp::sniff_image_mime(&bytes) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "not_an_image"})),
        )
            .into_response();
    };
    let ext = paste_image_extension(mime);

    let project_path = instance.project_path.clone();
    let is_sandboxed = instance.is_sandboxed();
    let write_project = project_path.clone();
    let (host_path, file_name) =
        match tokio::task::spawn_blocking(move || write_paste_image(&write_project, &bytes, ext))
            .await
        {
            Ok(Ok(res)) => res,
            Ok(Err(e)) => {
                tracing::warn!(target: "http.api.sessions", "paste_image: write failed: {e}");
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({"error": "write_failed"})),
                )
                    .into_response();
            }
            Err(e) => {
                tracing::warn!(target: "http.api.sessions", "paste_image: join failed: {e}");
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({"error": "write_failed"})),
                )
                    .into_response();
            }
        };

    // Best-effort TTL cleanup: the file only needs to outlive the agent reading
    // it, and a detached task avoids teardown bookkeeping.
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
        let _ = tokio::fs::remove_file(&host_path).await;
    });

    let pane_path = pane_visible_paste_path(&project_path, is_sandboxed, &file_name);
    (
        StatusCode::OK,
        Json(serde_json::json!({ "path": pane_path })),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct OutputQuery {
    #[serde(default = "default_output_lines")]
    pub lines: u32,
    #[serde(default = "default_output_format")]
    pub format: String,
}

fn default_output_lines() -> u32 {
    200
}

fn default_output_format() -> String {
    "text".to_string()
}

enum CaptureError {
    NotRunning,
    Tmux(anyhow::Error),
}

pub async fn read_output(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<OutputQuery>,
) -> impl IntoResponse {
    // Raw terminal pane content: CityHall hides the terminal UI and WS relay,
    // so this read must be closed too.
    if let Some(resp) = crate::server::api::cityhall_block(&state) {
        return resp;
    }
    let lines = (q.lines as usize).clamp(1, 2000);
    let want_ansi = match q.format.as_str() {
        "ansi" => true,
        "text" => false,
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "format_invalid",
                    "allowed": ["text", "ansi"]
                })),
            )
                .into_response();
        }
    };

    let Some(instance) = find_instance(&state, &id).await else {
        return bare_not_found();
    };

    let capture_result = tokio::task::spawn_blocking(move || -> Result<String, CaptureError> {
        let tmux_session = instance.tmux_session().map_err(CaptureError::Tmux)?;
        if !tmux_session.exists() {
            return Err(CaptureError::NotRunning);
        }
        let raw = tmux_session
            .capture_pane(lines)
            .map_err(CaptureError::Tmux)?;
        if want_ansi {
            Ok(raw)
        } else {
            Ok(crate::tmux::utils::strip_ansi(&raw))
        }
    })
    .await;

    match capture_result {
        Ok(Ok(content)) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "id": id,
                "lines": lines,
                "format": q.format,
                "content": content,
            })),
        )
            .into_response(),
        Ok(Err(CaptureError::NotRunning)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({"error": "session_not_running"})),
        )
            .into_response(),
        Ok(Err(CaptureError::Tmux(e))) => {
            tracing::error!(target: "http.api.sessions", "read_output: tmux error for {id}: {e}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error": "tmux_error"})),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!(target: "http.api.sessions", "read_output: blocking task panicked for {id}: {e}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error": "internal"})),
            )
                .into_response()
        }
    }
}

#[derive(serde::Deserialize)]
pub struct AnswerQuestion {
    call_id: String,
    index: u64,
    option: Option<usize>,
    text: Option<String>,
}

#[derive(serde::Deserialize)]
pub struct StopTurn {
    /// The last message this Chat sent, or nothing.
    #[serde(default)]
    sent: String,
}

/// Press Chat's keys in one session's terminal, one caller at a time.
async fn press_chat_keys(
    state: &AppState,
    id: &str,
    press: impl FnOnce(crate::session::Instance) -> anyhow::Result<crate::session::chat_keys::Pressed>
        + Send
        + 'static,
) -> axum::response::Response {
    use crate::session::chat_keys::Pressed;
    if state.read_only {
        return crate::server::api::read_only_response();
    }
    if let Some(resp) = crate::server::api::cityhall_block(state) {
        return resp;
    }
    let lock = state.session_service.instance_lock(id).await;
    let _guard = lock.lock().await;
    let Some(instance) = state
        .instances
        .read()
        .await
        .iter()
        .find(|i| i.id == id)
        .cloned()
    else {
        return session_not_found();
    };
    let error = if instance.is_structured() {
        "not_terminal"
    } else {
        match tokio::task::spawn_blocking(move || press(instance)).await {
            Ok(Ok(Pressed::Done)) => {
                return Json(serde_json::json!({"confirmed": true})).into_response()
            }
            Ok(Ok(Pressed::Returned(message))) => {
                return Json(serde_json::json!({"confirmed": true, "returned": message}))
                    .into_response()
            }
            Ok(Ok(Pressed::Unconfirmed)) => {
                return Json(serde_json::json!({"confirmed": false})).into_response()
            }
            Ok(Ok(Pressed::Models(models, effort))) => {
                return Json(serde_json::json!({"models": models, "effort": effort}))
                    .into_response()
            }
            Ok(Ok(Pressed::Chosen(model, effort))) => {
                return Json(
                    serde_json::json!({"confirmed": true, "model": model, "effort": effort}),
                )
                .into_response()
            }
            Ok(Ok(Pressed::MenuOpen)) => "menu_open",
            Ok(Ok(Pressed::Refused)) => "not_on_screen",
            Ok(Err(e)) => {
                tracing::warn!(target: "http.api.sessions", "chat keys for {id}: {e:#}");
                "terminal_unavailable"
            }
            Err(e) => {
                tracing::error!(target: "http.api.sessions", "chat keys panicked for {id}: {e}");
                "internal"
            }
        }
    };
    (
        StatusCode::CONFLICT,
        Json(serde_json::json!({"error": error})),
    )
        .into_response()
}

/// Chat's Stop (docs/guides/web/terminal.md, "Chat").
pub async fn interrupt_turn(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(request): Json<StopTurn>,
) -> axum::response::Response {
    press_chat_keys(&state, &id, move |inst| {
        crate::session::chat_keys::stop(&inst, &request.sent)
    })
    .await
}

#[derive(serde::Deserialize)]
pub struct ChooseModel {
    model: String,
    effort: Option<String>,
}

/// The models the agent's own menu offers (docs/guides/web/terminal.md, "Chat").
pub async fn list_models(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> axum::response::Response {
    press_chat_keys(&state, &id, |inst| crate::session::chat_keys::models(&inst)).await
}

/// Choose model and effort for this session only.
pub async fn choose_model(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(request): Json<ChooseModel>,
) -> axum::response::Response {
    press_chat_keys(&state, &id, move |inst| {
        crate::session::chat_keys::choose_model(&inst, &request.model, request.effort.as_deref())
    })
    .await
}

/// Answer a Codex question from Chat (docs/guides/web/terminal.md, "Chat").
pub async fn answer_question(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(request): Json<AnswerQuestion>,
) -> axum::response::Response {
    let text = request.text.map(|mut text| {
        crate::server::live_ws::strip_paste_escapes(&mut text);
        text
    });
    if request.option.is_some() == text.as_ref().is_some_and(|t| !t.trim().is_empty()) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    press_chat_keys(&state, &id, move |inst| {
        use crate::session::{chat_keys, reading};
        let question = reading::transcript_of(&inst)
            .map(|path| reading::read_tail(&inst.tool, &path, reading::DEFAULT_MESSAGES))
            .and_then(|read| {
                read.questions
                    .into_iter()
                    .find(|q| q.live && q.call_id == request.call_id && q.index == request.index)
            });
        let Some(question) = question else {
            return Ok(chat_keys::Pressed::Refused);
        };
        let choice = request
            .option
            .ok_or_else(|| text.as_deref().unwrap_or_default());
        chat_keys::answer(&inst, &question, choice)
    })
    .await
}

#[cfg(test)]
mod paste_image_tests {
    use super::*;
    use tempfile::tempdir;

    const PNG_1PX: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89,
    ];

    #[test]
    fn write_paste_image_lands_in_worktree_and_ignores_itself() {
        let dir = tempdir().unwrap();
        let project = dir.path().to_string_lossy().to_string();

        let (path, name) = write_paste_image(&project, PNG_1PX, "png").unwrap();

        assert!(path.exists(), "image file must be written");
        assert_eq!(
            std::fs::read(&path).unwrap(),
            PNG_1PX,
            "bytes must round-trip"
        );
        assert!(name.starts_with("aoe-paste-") && name.ends_with(".png"));
        let gitignore = dir.path().join(PASTE_IMAGE_DIR).join(".gitignore");
        assert_eq!(
            std::fs::read_to_string(gitignore).unwrap(),
            "*\n",
            "dir must self-ignore so pasted blobs never reach git"
        );
    }

    #[test]
    fn automated_image_retries_keep_the_original_bytes_and_stable_path() {
        let dir = tempdir().unwrap();
        let project = dir.path().to_str().unwrap();
        let first = write_delivery_image(project, PNG_1PX, "png", "source:1", 0).unwrap();
        assert_eq!(
            first,
            write_delivery_image(project, PNG_1PX, "png", "source:1", 0).unwrap()
        );
        assert_ne!(
            first,
            write_delivery_image(project, PNG_1PX, "png", "source:2", 0).unwrap()
        );
        assert_ne!(
            first,
            write_delivery_image(project, PNG_1PX, "png", "source:1", 1).unwrap()
        );
        std::fs::write(&first.0, "changed fixture bytes").unwrap();
        assert!(write_delivery_image(project, PNG_1PX, "png", "source:1", 0).is_err());
    }

    #[test]
    fn pane_path_is_host_path_or_container_mount() {
        let dir = tempdir().unwrap();
        let project = dir.path().to_string_lossy().to_string();
        let dir_name = dir.path().file_name().unwrap().to_string_lossy();

        assert_eq!(
            pane_visible_paste_path(&project, false, "aoe-paste-x.png"),
            dir.path()
                .join(PASTE_IMAGE_DIR)
                .join("aoe-paste-x.png")
                .to_string_lossy()
        );
        // A non-git worktree mounts under /workspace/<dir-name>; the pasted
        // path must be the container-visible path, not the host path.
        assert_eq!(
            pane_visible_paste_path(&project, true, "aoe-paste-x.png"),
            format!("/workspace/{dir_name}/{PASTE_IMAGE_DIR}/aoe-paste-x.png")
        );
    }
}
