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
    Seen,
    Done,
    Answered,
    /// The session took it out; items closed by the earlier automatic rule
    /// were stored as `replaced`.
    #[serde(alias = "replaced")]
    Dropped,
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

/// Add a new item; the same state and line still open adds nothing and takes
/// the new score. A later item never closes an earlier one: an item stays until
/// it is seen, answered or dropped. Only the newest `MAX_ITEMS` are kept.
/// Returns whether anything was added. Spec: docs/guides/session-for-you.md.
pub fn add(items: &mut Vec<Item>, new: Item) -> bool {
    if !worth_adding(new.state, new.score) {
        return false;
    }
    if let Some(same) = items
        .iter_mut()
        .find(|i| i.is_open() && i.state == new.state && i.line == new.line)
    {
        same.score = new.score;
        return false;
    }
    items.push(new);
    if items.len() > MAX_ITEMS {
        items.drain(..items.len() - MAX_ITEMS);
    }
    true
}

/// The open item shown as number `n` (from 1) in [`open_in_order`].
fn numbered(items: &mut [Item], n: usize) -> Result<&mut Item> {
    let posted_at = open_in_order(items)
        .get(n.wrapping_sub(1))
        .map(|i| i.posted_at)
        .with_context(|| format!("no open For you item {n}"))?;
    Ok(items
        .iter_mut()
        .find(|i| i.is_open() && i.posted_at == posted_at)
        .expect("an open item found by its own time"))
}

/// The session drops items by their numbers; all or none, so a wrong number
/// changes nothing. Returns the dropped lines.
pub fn drop_numbered(
    items: &mut [Item],
    numbers: &[usize],
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let order: Vec<DateTime<Utc>> = open_in_order(items).iter().map(|i| i.posted_at).collect();
    let mut chosen = Vec::new();
    for &n in numbers {
        chosen.push(
            *order
                .get(n.wrapping_sub(1))
                .with_context(|| format!("no open For you item {n}"))?,
        );
    }
    let mut lines = Vec::new();
    for item in items
        .iter_mut()
        .filter(|i| i.is_open() && chosen.contains(&i.posted_at))
    {
        item.closed = Some(Closed {
            at: now,
            how: How::Dropped,
        });
        lines.push(item.line.clone());
    }
    Ok(lines)
}

/// The session re-scores item `n`, which moves it in the order.
pub fn rescore(items: &mut [Item], n: usize, score: u8) -> Result<String> {
    let item = numbered(items, n)?;
    item.score = score;
    Ok(item.line.clone())
}

/// Close every open item, as Skip on the dashboard does.
pub fn close_all(items: &mut [Item], how: How, now: DateTime<Utc>) {
    for item in items.iter_mut().filter(|i| i.is_open()) {
        item.closed = Some(Closed { at: now, how });
    }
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

/// Open items in display order: Needs you first, then the rest; within each,
/// highest score first, then newest first.
pub fn open_in_order(items: &[Item]) -> Vec<&Item> {
    let mut open: Vec<&Item> = items.iter().filter(|i| i.is_open()).collect();
    open.sort_by(|a, b| {
        let needs = |i: &Item| i.state == SessionState::Answer;
        needs(b)
            .cmp(&needs(a))
            .then_with(|| b.score.cmp(&a.score))
            .then_with(|| b.posted_at.cmp(&a.posted_at))
    });
    open
}

/// Skip on the dashboard: close the session's open items, as of now; a failed
/// write never fails the score that was already set.
pub fn skip_now(id: &str) {
    let now = Utc::now();
    let done =
        root().and_then(|root| update_in(&root, id, |items| close_all(items, How::Done, now)));
    if let Err(e) = done {
        tracing::warn!(target: "session.for_you", "For you items not closed: {e:#}");
    }
}

/// The open items as the session sees them after its priority call: one
/// numbered line each, and how to keep the queue current.
pub fn listing(items: &[Item]) -> String {
    let open = open_in_order(items);
    if open.is_empty() {
        return "For you: no open items".into();
    }
    let mut out = format!(
        "For you: {} open item(s). Drop only what a newer item carries, is outdated, is no longer useful or no longer needs him; unread useful items and unanswered questions stay \
         (`aoe session for-you drop <n>...`), re-score what changed (`aoe session for-you score <n> <0-10>`):",
        open.len()
    );
    for (n, item) in open.iter().enumerate() {
        let kind = match item.state {
            SessionState::Answer => "Needs you",
            SessionState::Info => "For you",
            SessionState::Done => "Done",
        };
        out.push_str(&format!(
            "\n  {}. [{kind} {}] {} ({})",
            n + 1,
            item.score,
            item.line,
            item.posted_at.with_timezone(&chrono::Local).format("%H:%M")
        ));
    }
    out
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

    fn open_lines(items: &[Item]) -> Vec<String> {
        open_in_order(items)
            .iter()
            .map(|i| i.line.clone())
            .collect()
    }

    #[test]
    fn an_item_stays_until_he_has_seen_or_answered_it_or_the_session_drops_it() {
        use SessionState::*;
        let mut items = Vec::new();
        assert!(add(&mut items, item(1, Info, 3, "Build started")));
        assert!(add(&mut items, item(2, Answer, 7, "Approve the budget?")));
        assert!(add(&mut items, item(3, Info, 4, "Build deployed")));
        // info scored 0: nothing worth his time, and it closes nothing
        assert!(!add(&mut items, item(4, Info, 0, "Nothing new")));
        assert!(add(&mut items, item(5, Answer, 6, "Which name?")));
        // a later turn never closes an earlier item by itself
        assert_eq!(
            open_lines(&items),
            [
                "Approve the budget?",
                "Which name?",
                "Build deployed",
                "Build started"
            ]
        );
        // the same line again adds nothing and takes the new score
        assert!(!add(&mut items, item(6, Info, 9, "Build started")));
        assert_eq!(
            open_lines(&items),
            [
                "Approve the budget?",
                "Which name?",
                "Build started",
                "Build deployed"
            ]
        );
        for n in 0..MAX_ITEMS as i64 {
            add(&mut items, item(10 + n, Info, 2, &format!("note {n}")));
        }
        assert_eq!(items.len(), MAX_ITEMS);
    }

    #[test]
    fn the_session_drops_and_rescores_its_items_by_their_numbers() {
        use SessionState::*;
        let mut items = Vec::new();
        add(&mut items, item(1, Info, 3, "Build started"));
        add(&mut items, item(2, Answer, 7, "Approve the budget?"));
        add(&mut items, item(3, Info, 4, "Build deployed"));
        // 1 Approve, 2 Build deployed, 3 Build started
        assert_eq!(
            drop_numbered(&mut items, &[3], t(9)).unwrap(),
            ["Build started"]
        );
        // a wrong number drops nothing at all
        assert!(drop_numbered(&mut items, &[1, 7], t(9)).is_err());
        assert!(drop_numbered(&mut items, &[0], t(9)).is_err());
        assert_eq!(
            open_lines(&items),
            ["Approve the budget?", "Build deployed"]
        );
        let dropped = items.iter().find(|i| i.line == "Build started").unwrap();
        assert_eq!(dropped.closed.as_ref().map(|c| c.how), Some(How::Dropped));
        // re-scoring reorders within its kind; Needs you stays first
        add(&mut items, item(4, Info, 5, "Tests green"));
        assert_eq!(rescore(&mut items, 3, 8).unwrap(), "Build deployed");
        assert_eq!(
            open_lines(&items),
            ["Approve the budget?", "Build deployed", "Tests green"]
        );
        assert!(rescore(&mut items, 4, 1).is_err());
        let shown = listing(&items);
        assert!(shown.contains("3 open item(s)"), "{shown}");
        assert!(
            shown.contains("1. [Needs you 7] Approve the budget?"),
            "{shown}"
        );
        // Skip closes every open item
        close_all(&mut items, How::Done, t(10));
        assert!(open_lines(&items).is_empty());
        assert_eq!(listing(&items), "For you: no open items");
        // items closed by the earlier automatic rule still load, as dropped
        let old: Closed =
            serde_json::from_str(r#"{"at":"2026-12-07T12:00:00Z","how":"replaced"}"#).unwrap();
        assert_eq!(old.how, How::Dropped);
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
        let again = update_in(root, "abc123", |items| close(items, t(1), How::Seen, t(9))).unwrap();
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
