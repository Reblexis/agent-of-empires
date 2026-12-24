//! Only a witnessed live handoff can qualify a wrapper without launch metadata.
//! See docs/guides/session-resume.md.
use super::poller::{SessionIdGuard, SessionIdObservation};
use super::{ConversationProvenance, Instance, ResumeIntent, Status};
use std::path::Path;

pub(super) fn observe(
    inst: &Instance,
    live: &crate::tmux::LiveSessionSnapshot,
) -> Option<SessionIdObservation> {
    if inst.tool != "claude"
        || inst.active_execution.is_some()
        || !inst.command.starts_with('/')
        || inst.is_archived()
        || inst.is_trashed()
        || inst.is_sandboxed()
        || inst.is_structured()
        || !matches!(
            inst.status,
            Status::Idle | Status::Waiting | Status::Running
        )
        || !matches!(inst.resume_intent, ResumeIntent::Default)
        || inst.resume_binding.is_some()
        || inst.lifecycle_reservation.is_some()
    {
        return None;
    }
    let old = inst.agent_session_id.as_deref()?;
    let binding = inst.agent_session_binding.as_ref()?;
    let run = binding.execution.as_ref()?;
    let [store] = run.stores.as_slice() else {
        return None;
    };
    if binding.session_id != old
        || binding.provenance != ConversationProvenance::Observed
        || binding.transcript_path.is_some()
        || run.agent != "claude"
        || run.filesystem != "host"
        || run.cwd_filesystem != "host"
        || run.cwd != Path::new(&inst.project_path)
        || !store.is_absolute()
        || !super::capture::is_valid_session_id(old)
    {
        return None;
    }
    let next = crate::hooks::read_hook_session_id_any_age(&inst.id)?;
    if next == old || !super::capture::is_valid_session_id(&next) {
        return None;
    }
    let project = super::capture::encode_claude_project_path(&inst.project_path);
    let transcript = store
        .join("projects")
        .join(project)
        .join(format!("{old}.jsonl"));
    if !super::reading::verified_continuation(&transcript, old, &next) {
        return None;
    }
    let name = crate::tmux::live_agent_name_for_id_in(live, &inst.id)?;
    let pane = crate::process::get_pane_pid(&name)?;
    let pid = crate::process::Handoff {
        pane,
        owner: &inst.id,
        profile: &inst.source_profile,
        cwd: &inst.project_path,
        store,
        old,
        next: &next,
        transcript: &transcript,
    }
    .successor(Path::new("/proc"))?;
    let mut observation = SessionIdObservation::unguarded(next);
    observation.scope_to(run.clone());
    observation.guard = SessionIdGuard::ClaudeContinuation {
        generation: inst.lifecycle_generation,
        pane,
        pid,
    };
    Some(observation)
}
