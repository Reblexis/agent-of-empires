//! Each session's queue of what it tells the user: an item per turn that ends
//! with a state and a line, carrying that turn's whole reply. Stored in
//! `<app_dir>/for-you/<session id>.json`. Spec: docs/guides/session-for-you.md.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use fs2::FileExt;
use serde::{Deserialize, Serialize};

use super::priority::SessionState;

const DIR_NAME: &str = "for-you";
pub const MAX_ITEMS: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum How {
    Done,
    Answered,
    Replaced,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Closed {
    pub at: DateTime<Utc>,
    pub how: How,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Item {
    pub posted_at: DateTime<Utc>,
    pub state: SessionState,
    pub score: u8,
    pub line: String,
    /// The choices of a `decide` ask, each a whole answer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed: Option<Closed>,
}

impl Item {
    pub fn is_open(&self) -> bool {
        self.closed.is_none()
    }
}

/// An `info` scored 0 says nothing is worth the user's time, so it adds nothing.
pub fn worth_adding(state: SessionState, score: u8) -> bool {
    !(state == SessionState::Info && score == 0)
}

/// Add a new item: the same state and line still open adds nothing, a new
/// Needs you item replaces the older open ones, and only the newest
/// `MAX_ITEMS` are kept. Returns whether anything was added.
pub fn add(items: &mut Vec<Item>, new: Item) -> bool {
    if !worth_adding(new.state, new.score) {
        return false;
    }
    if items
        .iter()
        .any(|i| i.is_open() && i.state == new.state && i.line == new.line)
    {
        return false;
    }
    if new.state == SessionState::Answer {
        for old in items
            .iter_mut()
            .filter(|i| i.is_open() && i.state == SessionState::Answer)
        {
            old.closed = Some(Closed {
                at: new.posted_at,
                how: How::Replaced,
            });
        }
    }
    items.push(new);
    if items.len() > MAX_ITEMS {
        items.drain(..items.len() - MAX_ITEMS);
    }
    true
}

/// Close the item posted at `posted_at`; false when there is no open one.
pub fn close(items: &mut [Item], posted_at: DateTime<Utc>, how: How, now: DateTime<Utc>) -> bool {
    match items
        .iter_mut()
        .find(|i| i.posted_at == posted_at && i.is_open())
    {
        Some(item) => {
            item.closed = Some(Closed { at: now, how });
            true
        }
        None => false,
    }
}

/// Open items in display order: Needs you first, highest score first, then
/// the rest newest first.
pub fn open_in_order(items: &[Item]) -> Vec<&Item> {
    let mut open: Vec<&Item> = items.iter().filter(|i| i.is_open()).collect();
    open.sort_by(|a, b| {
        let needs = |i: &Item| i.state == SessionState::Answer;
        needs(b)
            .cmp(&needs(a))
            .then_with(|| {
                if needs(a) && needs(b) {
                    b.score.cmp(&a.score)
                } else {
                    std::cmp::Ordering::Equal
                }
            })
            .then_with(|| b.posted_at.cmp(&a.posted_at))
    });
    open
}

pub fn root() -> Result<PathBuf> {
    Ok(super::get_app_dir()?.join(DIR_NAME))
}

fn file_of(root: &Path, id: &str) -> Result<PathBuf> {
    super::validate_instance_id(id).context("invalid session id for For you")?;
    Ok(root.join(format!("{id}.json")))
}

pub fn load_in(root: &Path, id: &str) -> Result<Vec<Item>> {
    let path = file_of(root, id)?;
    match std::fs::read(&path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.into()),
    }
}

/// Read, change and write one session's items under an exclusive lock, so the
/// CLI and the server never lose each other's writes.
pub fn update_in<T>(root: &Path, id: &str, f: impl FnOnce(&mut Vec<Item>) -> T) -> Result<T> {
    let path = file_of(root, id)?;
    std::fs::create_dir_all(root)?;
    let lock = std::fs::File::create(root.join(format!(".{id}.lock")))?;
    lock.lock_exclusive()?;
    let mut items = load_in(root, id)?;
    let before = items.clone();
    let out = f(&mut items);
    if items != before {
        let tmp = root.join(format!(".{id}.json.tmp"));
        std::fs::write(&tmp, serde_json::to_vec(&items)?)?;
        std::fs::rename(&tmp, &path)?;
    }
    Ok(out)
}

/// Open items per session, for the session list's badge.
pub fn counts_in(root: &Path) -> std::collections::HashMap<String, usize> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Default::default();
    };
    entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            let id = name
                .strip_suffix(".json")
                .filter(|_| !name.starts_with('.'))?;
            let n = load_in(root, id)
                .ok()?
                .iter()
                .filter(|i| i.is_open())
                .count();
            (n > 0).then(|| (id.to_string(), n))
        })
        .collect()
}

pub fn counts() -> std::collections::HashMap<String, usize> {
    root().map(|r| counts_in(&r)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(secs: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000 + secs, 0).unwrap()
    }

    fn item(at: i64, state: SessionState, score: u8, line: &str) -> Item {
        Item {
            posted_at: t(at),
            state,
            score,
            line: line.into(),
            options: Vec::new(),
            body: None,
            closed: None,
        }
    }

    #[test]
    fn a_turn_with_a_state_and_a_line_adds_one_item_by_the_rules() {
        use SessionState::*;
        let mut items = Vec::new();
        assert!(add(&mut items, item(1, Info, 3, "Tree built")));
        // info scored 0: nothing worth the user's time
        assert!(!add(&mut items, item(2, Info, 0, "Nothing to do")));
        // the same state and line while still open
        assert!(!add(&mut items, item(3, Info, 3, "Tree built")));
        assert!(add(&mut items, item(4, Done, 0, "Finished")));
        assert!(add(&mut items, item(5, Answer, 6, "Build or drop?")));
        // a newer Needs you item replaces the older open one, not the others
        assert!(add(
            &mut items,
            item(6, Answer, 7, "Build, change or drop?")
        ));
        let replaced = &items
            .iter()
            .find(|i| i.line == "Build or drop?")
            .unwrap()
            .closed;
        assert_eq!(replaced.as_ref().map(|c| c.how), Some(How::Replaced));
        let lines: Vec<&str> = open_in_order(&items)
            .iter()
            .map(|i| i.line.as_str())
            .collect();
        assert_eq!(lines, ["Build, change or drop?", "Finished", "Tree built"]);
        for n in 0..MAX_ITEMS as i64 {
            add(&mut items, item(10 + n, Info, 2, &format!("note {n}")));
        }
        assert_eq!(items.len(), MAX_ITEMS);
    }

    #[test]
    fn closing_takes_an_open_item_out_and_is_kept_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        update_in(root, "abc123", |items| {
            add(items, item(1, SessionState::Answer, 7, "Approve?"));
            add(items, item(2, SessionState::Info, 4, "Report"));
        })
        .unwrap();
        let closed = update_in(root, "abc123", |items| {
            close(items, t(1), How::Answered, t(9))
        })
        .unwrap();
        assert!(closed);
        let again = update_in(root, "abc123", |items| close(items, t(1), How::Done, t(9))).unwrap();
        assert!(!again, "an item closes once");
        let items = load_in(root, "abc123").unwrap();
        let open: Vec<&str> = open_in_order(&items)
            .iter()
            .map(|i| i.line.as_str())
            .collect();
        assert_eq!(open, ["Report"]);
        assert!(
            load_in(root, "../x").is_err(),
            "a session id never names another path"
        );
        assert_eq!(counts_in(root).get("abc123"), Some(&1));
    }
}
