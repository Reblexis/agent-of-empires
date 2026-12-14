use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};

use super::{acquire_storage_flock, atomic_write, get_profile_dir_path};

const MAX_HTML: u64 = 2 * 1024 * 1024;

#[derive(Default, Deserialize, Serialize)]
pub(crate) struct Notes {
    pub html: String,
    pub details: String,
    entries: Vec<Entry>,
}

#[derive(Deserialize, Serialize)]
struct Entry {
    at: chrono::DateTime<chrono::Utc>,
    agent: String,
    update: String,
    why: String,
}

fn path(profile: &str, task: u64) -> Result<PathBuf> {
    Ok(get_profile_dir_path(profile)?
        .join("task-notes")
        .join(format!("{task}.json")))
}

pub(crate) fn read(profile: &str, task: u64) -> Result<Option<Notes>> {
    match std::fs::read(path(profile, task)?) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn document(path: &Path) -> Result<String> {
    let mut html = String::new();
    std::fs::File::open(path)?
        .take(MAX_HTML + 1)
        .read_to_string(&mut html)?;
    ensure!(
        html.len() as u64 <= MAX_HTML,
        "each document must fit in 2 MiB"
    );
    Ok(html)
}

pub(crate) fn save(
    profile: &str,
    task: u64,
    html_file: Option<&Path>,
    details_file: Option<&Path>,
    entry: Option<(String, String, String)>,
) -> Result<()> {
    let html = html_file.map(document).transpose()?;
    let details = details_file.map(document).transpose()?;
    let file = path(profile, task)?;
    let dir = file.parent().unwrap();
    std::fs::create_dir_all(dir)?;
    let _lock = acquire_storage_flock(dir, "notes.lock")?;
    let mut notes = read(profile, task)?.unwrap_or_default();
    if let Some(html) = html {
        notes.html = html;
    }
    if let Some(details) = details {
        notes.details = details;
    }
    if let Some((agent, update, why)) = entry {
        ensure!(
            [&agent, &update, &why].iter().all(|s| !s.trim().is_empty()),
            "agent, update and reason must be nonempty"
        );
        notes.entries.push(Entry {
            at: chrono::Utc::now(),
            agent,
            update,
            why,
        });
    }
    atomic_write(&file, &serde_json::to_vec(&notes)?)
}
