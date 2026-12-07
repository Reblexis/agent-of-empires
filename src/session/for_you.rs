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

/// A state call is the session's whole current message, so it closes the
/// session's older open For you and Done items; `done` also closes older Needs
/// you items. Without a line an `answer` call keeps the open question.
pub fn supersede(items: &mut [Item], state: SessionState, at: DateTime<Utc>) {
    supersede_except(items, state == SessionState::Done, at, None);
}

fn supersede_except(
    items: &mut [Item],
    closes_questions: bool,
    at: DateTime<Utc>,
    keep: Option<usize>,
) {
    for (n, old) in items.iter_mut().enumerate() {
        let spared = Some(n) == keep || (old.state == SessionState::Answer && !closes_questions);
        if old.is_open() && !spared {
            old.closed = Some(Closed {
                at,
                how: How::Replaced,
            });
        }
    }
}

/// Add a new item: it supersedes the older ones (a new Needs you item closes
/// the older questions too), except that the same state
/// and line still open stays and the new one adds nothing; only the newest
/// `MAX_ITEMS` are kept. Returns whether anything was added.
pub fn add(items: &mut Vec<Item>, new: Item) -> bool {
    let worth = worth_adding(new.state, new.score);
    let same = items
        .iter()
        .position(|i| i.is_open() && i.state == new.state && i.line == new.line)
        .filter(|_| worth);
    let closes_questions = new.state != SessionState::Info;
    supersede_except(items, closes_questions, new.posted_at, same);
    if !worth || same.is_some() {
        return false;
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

/// `supersede` on the session's stored items, as of now; a failed write never
/// fails the score that was already set.
pub fn supersede_now(id: &str, state: SessionState) {
    let now = Utc::now();
    let done = root().and_then(|root| update_in(&root, id, |items| supersede(items, state, now)));
    if let Err(e) = done {
        tracing::warn!(target: "session.for_you", "For you items not replaced: {e:#}");
    }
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
        // the same state and line while still open
        assert!(!add(&mut items, item(2, Info, 3, "Tree built")));
        // info scored 0: nothing worth the user's time
        assert!(!add(&mut items, item(3, Info, 0, "Nothing to do")));
        assert!(add(&mut items, item(4, Done, 0, "Finished")));
        assert!(add(&mut items, item(5, Answer, 6, "Build or drop?")));
        // a newer Needs you item replaces the older open one, and every older item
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
        assert_eq!(lines, ["Build, change or drop?"]);
        for n in 0..MAX_ITEMS as i64 {
            add(&mut items, item(10 + n, Info, 2, &format!("note {n}")));
        }
        assert_eq!(items.len(), MAX_ITEMS);
    }

    #[test]
    fn stale_for_you_items_leave_once_the_session_reports_again() {
        use SessionState::*;
        let open_lines = |items: &[Item]| -> Vec<String> {
            open_in_order(items)
                .iter()
                .map(|i| i.line.clone())
                .collect()
        };
        let mut items = Vec::new();
        add(&mut items, item(1, Info, 3, "Build started"));
        add(&mut items, item(2, Answer, 7, "Approve the budget?"));
        // a later info report replaces the older info, never an open question
        add(&mut items, item(3, Info, 4, "Build deployed"));
        assert_eq!(
            open_lines(&items),
            ["Approve the budget?", "Build deployed"]
        );
        // info scored 0 adds nothing but still drops the stale news
        add(&mut items, item(4, Info, 0, "Nothing new"));
        assert_eq!(open_lines(&items), ["Approve the budget?"]);
        // the same line again after a drop is news again
        add(&mut items, item(5, Info, 3, "Build deployed"));
        // a state call without a line replaces too, but answer keeps the question
        supersede(&mut items, Answer, t(6));
        assert_eq!(open_lines(&items), ["Approve the budget?"]);
        // done closes everything older, Needs you included
        add(&mut items, item(7, Info, 3, "Report"));
        add(&mut items, item(8, Done, 0, "Finished"));
        assert_eq!(open_lines(&items), ["Finished"]);
        supersede(&mut items, Done, t(9));
        assert!(open_lines(&items).is_empty());
        assert!(items
            .iter()
            .all(|i| i.closed.as_ref().map(|c| c.how) == Some(How::Replaced)));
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
