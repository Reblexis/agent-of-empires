//! Each session's queue of what it tells the user: an item per turn that ends
//! with a state and a line, carrying that turn's whole reply. Stored in
//! `<app_dir>/for-you/<session id>.json`. Spec: docs/guides/session-for-you.md.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use fs2::FileExt;
use serde::{Deserialize, Serialize};

use super::{priority::SessionState, Instance};

const DIR_NAME: &str = "for-you";
pub const MAX_ITEMS: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum How {
    Seen,
    Done,
    Answered,
    /// The session took it out as addressed; `restore` opens it again.
    Addressed,
    /// Closed by a session under an earlier rule (stored as `dropped` or
    /// `replaced`); a session can no longer close an item.
    #[serde(alias = "replaced")]
    Dropped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Closed {
    pub at: DateTime<Utc>,
    pub how: How,
}

/// How far a message the user wrote without a card has come.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    /// aoe has it; the session has not taken it yet.
    Queued,
    /// Handed to the session.
    Sent,
    /// Found in the session's own history.
    Received,
    /// It may have arrived.
    Unknown,
}

/// What the user wrote in For you without a card. It is kept as an item that
/// was never open, so it shares the queue's numbers and no rule for cards sees
/// it. Spec: docs/guides/session-for-you.md, "Writing without a card".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Message {
    /// Chosen by the browser: the same id is the same message, sent once.
    pub id: String,
    pub stage: Stage,
    /// An answer to a card or a line written in Terminal: kept only so that a
    /// repeated id is known, never listed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unlisted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Item {
    pub posted_at: DateTime<Utc>,
    /// Given when the item is added and never changed, so a number a session
    /// saw earlier names this item or none. 0 only before [`number`] runs.
    #[serde(default)]
    pub n: u32,
    pub state: SessionState,
    pub score: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub global_override: Option<u8>,
    pub line: String,
    /// The choices of a `decide` ask, each a whole answer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed: Option<Closed>,
    /// Set on a message of the user's; `line` is then its whole text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<Message>,
    /// The number of the user's message this card answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub re: Option<u32>,
}

impl Item {
    /// A turn's mark (an empty line) is not a card until [`settle`] gives it one.
    pub fn is_open(&self) -> bool {
        self.closed.is_none() && !self.is_mark()
    }

    fn is_mark(&self) -> bool {
        self.closed.is_none() && self.line.is_empty()
    }
}

/// A call with a state and no line marks its turn: the turn's NEEDS YOU box,
/// if any, becomes the card once the reply is known ([`settle`]). A later
/// mark in the same turn replaces it. Spec: docs/guides/session-for-you.md,
/// "What the session runs".
pub fn mark_turn(items: &mut Vec<Item>, state: SessionState, score: u8, now: DateTime<Utc>) {
    items.retain(|i| !i.is_mark());
    if state == SessionState::Done {
        return;
    }
    number(items);
    let n = next_number(items);
    items.push(Item {
        posted_at: now,
        n,
        state: SessionState::Answer,
        score,
        global_override: None,
        line: String::new(),
        options: Vec::new(),
        body: None,
        html_revision: None,
        closed: None,
        message: None,
        re: None,
    });
}

/// Fill in the replies that ended their turns (`reply` of a posting time, as
/// [`super::reading::reply_after`] gives it). A mark whose reply ends in a
/// NEEDS YOU box becomes that card, unless the turn made its own Needs you
/// card (the box is then that card's reply) or an open one already says it,
/// also in other words; any other finished mark is removed.
pub fn settle(items: &mut Vec<Item>, reply: impl Fn(DateTime<Utc>) -> Option<String>) {
    for item in items
        .iter_mut()
        .filter(|i| i.closed.is_none() && i.body.is_none())
    {
        item.body = reply(item.posted_at);
    }
    let finished: Vec<DateTime<Utc>> = items
        .iter()
        .filter(|i| i.is_mark() && i.body.is_some())
        .map(|i| i.posted_at)
        .collect();
    for at in finished {
        let Some(pos) = items.iter().position(|i| i.posted_at == at && i.is_mark()) else {
            continue;
        };
        let mut mark = items.remove(pos);
        let Some(line) = mark.body.as_deref().and_then(needs_you_box) else {
            continue;
        };
        let tail = mark.body.as_deref().unwrap_or_default();
        let asked = items.iter().any(|i| {
            i.is_open()
                && i.state == SessionState::Answer
                && (similar(&i.line, &line, 3, 4)
                    || i.posted_at < at && reply(i.posted_at).is_some_and(|r| r.ends_with(tail)))
        });
        if !asked {
            mark.line = line;
            items.insert(pos, mark);
        }
    }
}

/// The first line of the reply's last NEEDS YOU box (the global prompt's
/// closing box), at most 300 characters.
pub fn needs_you_box(reply: &str) -> Option<String> {
    fn quoted(l: &str) -> Option<&str> {
        l.trim_start().strip_prefix('>').map(str::trim)
    }
    let lines: Vec<&str> = reply.lines().collect();
    let start = lines.iter().rposition(|l| {
        quoted(l).is_some_and(|q| {
            q.trim_start_matches(|c: char| !c.is_alphanumeric())
                .to_uppercase()
                .starts_with("NEEDS YOU")
        })
    })?;
    let first = lines[start + 1..]
        .iter()
        .map_while(|l| quoted(l))
        .find(|q| !q.is_empty())?;
    let line: String = first.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(line.chars().take(300).collect())
}

/// An `info` scored 0 says nothing is worth the user's time, so it adds nothing.
pub fn worth_adding(state: SessionState, score: u8) -> bool {
    !(state == SessionState::Info && score == 0)
}

/// Add a new item; the same state and line still open adds nothing and takes
/// the new score. A mark of this turn goes: the turn made its own card. A later item never closes an earlier one: an item stays until
/// it is seen, answered or dropped. Only the newest `MAX_ITEMS` are kept.
/// Returns whether anything was added. Spec: docs/guides/session-for-you.md.
pub fn add(items: &mut Vec<Item>, new: Item) -> bool {
    items.retain(|i| !i.is_mark());
    if !worth_adding(new.state, new.score) {
        return false;
    }
    if let Some(same) = items.iter_mut().find(|i| {
        i.is_open() && i.re == new.re && i.state == new.state && same_line(&i.line, &new.line)
    }) {
        same.score = new.score;
        return false;
    }
    number(items);
    let mut new = new;
    new.n = next_number(items);
    items.push(new);
    // His messages must not push cards out, so each kind has its own limit.
    for messages in [false, true] {
        let over = items
            .iter()
            .filter(|i| i.message.is_some() == messages)
            .count()
            .saturating_sub(MAX_ITEMS);
        let mut left = over;
        items.retain(|i| {
            let drop = left > 0 && i.message.is_some() == messages;
            left -= usize::from(drop);
            !drop
        });
    }
    true
}

/// Keep a message the user wrote, before it is delivered. Returns its number,
/// or none when this id is already kept: the same message is never sent twice.
pub fn keep_message(
    items: &mut Vec<Item>,
    id: &str,
    text: &str,
    now: DateTime<Utc>,
    unlisted: bool,
) -> Option<u32> {
    if message_mut(items, id).is_some() {
        return None;
    }
    number(items);
    let n = next_number(items);
    items.push(Item {
        posted_at: now,
        n,
        state: SessionState::Info,
        score: 0,
        global_override: None,
        line: text.to_string(),
        options: Vec::new(),
        body: None,
        html_revision: None,
        closed: Some(Closed {
            at: now,
            how: How::Seen,
        }),
        message: Some(Message {
            id: id.to_string(),
            // Until its delivery answers, it may or may not have arrived.
            stage: Stage::Unknown,
            unlisted,
        }),
        re: None,
    });
    Some(n)
}

pub fn message_mut<'a>(items: &'a mut [Item], id: &str) -> Option<&'a mut Message> {
    items
        .iter_mut()
        .filter_map(|i| i.message.as_mut())
        .find(|m| m.id == id)
}

/// A message that was refused: the browser keeps its words, so the queue forgets it.
pub fn forget_message(items: &mut Vec<Item>, id: &str) {
    items.retain(|i| i.message.as_ref().is_none_or(|m| m.id != id));
}

/// Add the card that answers message `n`, or update it in place while it is
/// open: a message has one answer card. Returns the card's number, or none
/// when nothing was added.
pub fn answer_message(items: &mut Vec<Item>, n: u32, card: Item) -> Result<Option<u32>> {
    anyhow::ensure!(
        items.iter().any(|i| i.n == n && i.message.is_some()),
        "#{n} is not a message written in For you; nothing changed"
    );
    if let Some(open) = items.iter_mut().find(|i| i.is_open() && i.re == Some(n)) {
        open.state = card.state;
        open.score = card.score;
        open.line = card.line;
        open.options = card.options;
        open.body = card.body;
        return Ok(Some(open.n));
    }
    let card = Item {
        re: Some(n),
        ..card
    };
    Ok(add(items, card).then(|| items.last().map_or(0, |i| i.n)))
}

/// The user's messages of the last day that still have something to show: one
/// whose answer card was closed is done.
pub fn messages_json(items: &[Item], owner: &str, now: DateTime<Utc>) -> Vec<serde_json::Value> {
    items
        .iter()
        .filter(|i| now - i.posted_at < chrono::Duration::days(1))
        .filter_map(|i| {
            let message = i.message.as_ref().filter(|m| !m.unlisted)?;
            let answers: Vec<&Item> = items.iter().filter(|a| a.re == Some(i.n)).collect();
            let open = answers.iter().find(|a| a.is_open());
            if open.is_none() && !answers.is_empty() {
                return None;
            }
            Some(serde_json::json!({
                "id": message.id, "session_id": owner, "n": i.n, "text": i.line,
                "sent_at": i.posted_at, "stage": message.stage,
                "answered": open.map(|a| a.posted_at),
            }))
        })
        .collect()
}

fn next_number(items: &[Item]) -> u32 {
    items.iter().map(|i| i.n).max().unwrap_or(0) + 1
}

/// Give every item stored before numbers existed its number, in stored order.
fn number(items: &mut [Item]) {
    let first = next_number(items);
    for (n, item) in (first..).zip(items.iter_mut().filter(|i| i.n == 0)) {
        item.n = n;
    }
}

/// Whether an open item already says `new`: adding it would only respawn the
/// card he is reading or answering.
pub fn repeats(items: &[Item], new: &Item) -> bool {
    items
        .iter()
        .any(|i| i.is_open() && i.state == new.state && same_line(&i.line, &new.line))
}

/// The same line, or the same line re-worded: equal words whatever the case
/// and punctuation, or four words in five shared with every number equal. A
/// changed number is new information.
pub(crate) fn same_line(a: &str, b: &str) -> bool {
    similar(a, b, 4, 5)
}

/// Equal words, or at least `num` words in `den` shared (of five or more)
/// with every number equal.
fn similar(a: &str, b: &str, num: usize, den: usize) -> bool {
    let words = |line: &str| -> std::collections::BTreeSet<String> {
        line.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(str::to_string)
            .collect()
    };
    let (a, b) = (words(a), words(b));
    if a == b {
        return true;
    }
    let numbers = |set: &std::collections::BTreeSet<String>| -> Vec<String> {
        set.iter()
            .filter(|w| w.chars().any(|c| c.is_ascii_digit()))
            .cloned()
            .collect()
    };
    let shared = a.intersection(&b).count();
    let all = a.union(&b).count();
    all >= 5 && shared * den >= all * num && numbers(&a) == numbers(&b)
}

/// What a session changes on one of its open cards; `None` keeps that part.
#[derive(Debug, Default)]
pub struct Change {
    pub line: Option<String>,
    pub body: Option<String>,
    pub state: Option<SessionState>,
    pub score: Option<u8>,
    pub options: Option<Vec<String>>,
}

/// Edit any part of one open card in place: it keeps its number and time, so
/// it is the same card with the same draft. Returns its line as it was.
pub fn edit(items: &mut [Item], n: u32, change: Change) -> Result<String> {
    let item = numbered(items, n)?;
    let before = item.line.clone();
    if let Some(line) = change.line {
        item.line = line;
    }
    if let Some(body) = change.body {
        item.body = Some(body);
    }
    if let Some(state) = change.state {
        item.state = state;
    }
    if let Some(score) = change.score {
        item.score = score;
    }
    if let Some(options) = change.options {
        item.options = options;
    }
    Ok(before)
}

/// Change one open item's line in place: the same card, time and place.
pub fn reword(items: &mut [Item], n: u32, line: String) -> Result<String> {
    edit(
        items,
        n,
        Change {
            line: Some(line),
            ..Change::default()
        },
    )
}

/// The open item whose fixed number is `n`; an item he closed is never named.
fn numbered(items: &mut [Item], n: u32) -> Result<&mut Item> {
    items
        .iter_mut()
        .find(|i| i.is_open() && i.n == n)
        .with_context(|| format!("no open For you item #{n}; nothing changed"))
}

/// The session takes items out of the queue as addressed, by their numbers;
/// all or none, so a wrong number changes nothing. They stay in the history
/// for [`restore`]. Returns their lines.
pub fn address(items: &mut [Item], numbers: &[u32], now: DateTime<Utc>) -> Result<Vec<String>> {
    for &n in numbers {
        numbered(items, n)?;
    }
    let mut lines = Vec::new();
    for item in items
        .iter_mut()
        .filter(|i| i.is_open() && numbers.contains(&i.n))
    {
        item.closed = Some(Closed {
            at: now,
            how: How::Addressed,
        });
        lines.push(item.line.clone());
    }
    Ok(lines)
}

/// Open item `n` again if the session took it out as addressed; it keeps its
/// number, time and body.
pub fn restore(items: &mut [Item], n: u32) -> Result<String> {
    let item = items
        .iter_mut()
        .find(|i| i.n == n && i.closed.as_ref().is_some_and(|c| c.how == How::Addressed))
        .with_context(|| format!("no For you item #{n} taken out as addressed; nothing changed"))?;
    item.closed = None;
    Ok(item.line.clone())
}

/// The session re-scores item `n`, which moves it in the order.
pub fn rescore(items: &mut [Item], n: u32, score: u8) -> Result<String> {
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
/// items not outdated first, then highest score, then newest.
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
        "For you: {} open item(s). Each stays until he answers or clears it, or you take it out as addressed. Nothing new: add no line; a NEEDS YOU box ending your reply still becomes a card unless an open card says it. \
         Numbers never change. Addressed or no longer matters: `aoe session for-you addressed <n>...`; facts changed: \
         `aoe session for-you update <n> [\"<line>\"] [--body-file <md>] [--html-file <html>] [--state ..] [--score ..]`; `aoe session for-you score <n> <0-10>`:",
        open.len()
    );
    for item in open {
        let kind = match item.state {
            SessionState::Answer => "Needs you",
            SessionState::Info => "For you",
            SessionState::Done => "Done",
        };
        out.push_str(&format!(
            "\n  #{} [{kind} {}] {} ({})",
            item.n,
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
        Ok(bytes) => {
            let mut items: Vec<Item> = serde_json::from_slice(&bytes).unwrap_or_default();
            number(&mut items);
            Ok(items)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.into()),
    }
}

pub const HTML_LIMIT: usize = 2 * 1024 * 1024;

fn html_path(root: &Path, id: &str, revision: &str) -> Result<PathBuf> {
    super::validate_instance_id(id)?;
    let key = uuid::Uuid::parse_str(revision)?;
    Ok(root.join(id).join(format!("{key}.html")))
}

/// Under the queue lock, publish a complete file before switching the item to it.
pub fn edit_html(root: &Path, id: &str, items: &mut [Item], n: u32, html: &str) -> Result<()> {
    let item = numbered(items, n)?;
    anyhow::ensure!(html.len() <= HTML_LIMIT, "HTML must be at most 2 MiB");
    if html.is_empty() {
        item.html_revision = None;
    } else {
        let revision = uuid::Uuid::new_v4().to_string();
        let path = html_path(root, id, &revision)?;
        let dir = root.join(id);
        std::fs::create_dir_all(&dir)?;
        let mut file = tempfile::NamedTempFile::new_in(&dir)?;
        std::io::Write::write_all(&mut file, html.as_bytes())?;
        file.persist_noclobber(path)?;
        item.html_revision = Some(revision);
    }
    Ok(())
}

/// Lock the immutable attachment through delivery and closing. A competing
/// submission fails immediately. After a rejection the same card can retry.
pub fn claim_form(
    root: &Path,
    id: &str,
    posted_at: DateTime<Utc>,
    revision: &str,
) -> Result<std::fs::File> {
    let file = std::fs::File::open(html_path(root, id, revision)?)?;
    FileExt::try_lock_exclusive(&file)?;
    anyhow::ensure!(
        load_in(root, id)?.iter().any(|i| i.is_open()
            && i.posted_at == posted_at
            && i.html_revision.as_deref() == Some(revision)),
        "form no longer open"
    );
    Ok(file)
}

pub fn read_html(root: &Path, id: &str, revision: &str) -> Result<String> {
    let path = html_path(root, id, revision)?;
    anyhow::ensure!(
        load_in(root, id)?
            .iter()
            .any(|i| i.is_open() && i.html_revision.as_deref() == Some(revision)),
        "no open item with that HTML"
    );
    Ok(std::fs::read_to_string(path)?)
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
        // Keep closed cards restorable. Only retire superseded or evicted files.
        for old in before.iter().filter_map(|i| i.html_revision.as_ref()) {
            if items.iter().any(|i| i.html_revision.as_ref() == Some(old)) {
                continue;
            }
            if let Ok(path) = html_path(root, id, old) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    Ok(out)
}

pub(crate) fn authorize_global(caller: Option<&str>, profile: &[Instance]) -> Result<()> {
    const DAILY: &str = "4de934002dfa4308";
    anyhow::ensure!(
        caller == Some(DAILY) && profile.iter().any(|i| i.id == DAILY),
        "Global commands require Daily goals in the current profile"
    );
    Ok(())
}

pub(crate) fn rank_in(
    root: &Path,
    profile: &[Instance],
    id: &str,
    n: u32,
    score: Option<u8>,
) -> Result<()> {
    anyhow::ensure!(
        profile.iter().any(|i| i.id == id),
        "unknown owner in this profile"
    );
    anyhow::ensure!(score.is_none_or(|s| s <= 10), "expected 0 to 10 or reset");
    update_in(root, id, |items| {
        numbered(items, n)?.global_override = score;
        Ok(())
    })?
}

pub(crate) fn open_cards(root: &Path, owner: &Instance) -> Result<Vec<Item>> {
    use super::{reading, Status};
    let mut cards = load_in(root, &owner.id)?;
    if cards.iter().any(|i| i.closed.is_none() && i.body.is_none()) {
        if let Some(path) = reading::transcript_of(owner) {
            let text = reading::tail_text(&path);
            let turn_over = !matches!(
                owner.status,
                Status::Running | Status::Starting | Status::Creating
            );
            cards = update_in(root, &owner.id, |items| {
                settle(items, |at| {
                    reading::reply_after(&owner.tool, &text, at, turn_over)
                });
                items.iter().filter(|i| i.is_open()).cloned().collect()
            })?;
            return Ok(cards);
        }
    }
    cards.retain(Item::is_open);
    Ok(cards)
}

impl Item {
    pub(crate) fn card_json(&self) -> serde_json::Value {
        serde_json::json!({
            "posted_at": self.posted_at, "n": self.n, "state": self.state, "score": self.score,
            "line": self.line, "options": self.options, "body": self.body, "html_revision": self.html_revision
        })
    }
}

/// Read only queues owned by this profile. A repeated session row cannot duplicate a card.
pub(crate) fn global_in(root: &Path, profile: &[Instance]) -> Result<Vec<serde_json::Value>> {
    use std::cmp::Reverse;
    let mut seen = std::collections::HashSet::new();
    let mut rows = Vec::new();
    // The user's own words, for the cards that answer them.
    let mut quoted = std::collections::HashMap::new();
    for owner in profile.iter().filter(|i| seen.insert(&i.id)) {
        let cards = open_cards(root, owner)?;
        if cards.iter().any(|card| card.re.is_some()) {
            for item in load_in(root, &owner.id)? {
                if item.message.is_some() {
                    quoted.insert((&owner.id, Some(item.n)), item.line);
                }
            }
        }
        for item in cards {
            let score = item.global_override.unwrap_or(item.score);
            rows.push((
                (
                    Reverse(score),
                    Reverse(item.posted_at),
                    &owner.id,
                    Reverse(item.n),
                ),
                owner,
                item,
            ));
        }
    }
    rows.sort_unstable_by_key(|row| row.0);
    Ok(rows
        .into_iter()
        .map(|(_, owner, item)| {
            let mut card = item.card_json();
            if let Some(text) = quoted.get(&(&owner.id, item.re)) {
                card["re"] = serde_json::json!({"n": item.re, "text": text});
            }
            card["session_id"] = owner.id.clone().into();
            card["session_title"] = owner.title.clone().into();
            card["global_score"] = item.global_override.unwrap_or(item.score).into();
            card
        })
        .collect())
}

/// What a session's open cards say, for its row: how many, the highest
/// score, and whether one needs him.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Summary {
    pub open: usize,
    pub top: u8,
    pub needs: bool,
}

/// Open cards per session, for the session list's badge and row.
pub fn summaries_in(root: &Path) -> std::collections::HashMap<String, Summary> {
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
            let items = load_in(root, id).ok()?;
            let open: Vec<&Item> = items.iter().filter(|i| i.is_open()).collect();
            let summary = Summary {
                open: open.len(),
                top: open.iter().map(|i| i.score).max().unwrap_or(0),
                needs: open.iter().any(|i| i.state == SessionState::Answer),
            };
            (summary.open > 0).then(|| (id.to_string(), summary))
        })
        .collect()
}

pub fn summaries() -> std::collections::HashMap<String, Summary> {
    root().map(|r| summaries_in(&r)).unwrap_or_default()
}

/// A row's priority and state once its open cards are counted: they decide
/// them, except that a session marked done stays done without a Needs you
/// card. Spec: docs/guides/session-priority.md, "From the For you queue".
pub fn derive(
    priority: u8,
    signal: Option<super::priority::Signal>,
    sunk: bool,
    cards: Option<Summary>,
) -> (u8, Option<super::priority::Signal>) {
    use super::priority::Signal;
    match cards {
        Some(c) if !sunk && c.open > 0 => {
            if c.needs {
                (c.top, Some(Signal::Answer))
            } else if signal == Some(Signal::Done) {
                (priority, signal)
            } else {
                (c.top, Some(Signal::Info))
            }
        }
        _ => (priority, signal),
    }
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
            html_revision: None,
            global_override: None,
            closed: None,
            message: None,
            re: None,
            n: 0,
        }
    }

    #[test]
    fn two_same_prompts_in_for_you() {
        // Daily goals, 16 Dec: card #74 by a line, then a lineless call whose
        // reply box re-worded it made #75.
        let ask = "Slim prediction tile: A (counts and gains) or B (counts only)?";
        let tail = "Built the tile.\n\n> **\u{25b6} NEEDS YOU**\n> Slim prediction tile: A (counts with their gains) or B (counts only)?";
        let cases = [
            // (card's line, card's turn reply, the cards after)
            (ask, format!("Two designs.\n\n{tail}"), vec![ask]),
            // A card the same turn made absorbs a box in any words.
            (
                "Pick the tile design",
                format!("Two designs.\n\n{tail}"),
                vec!["Pick the tile design"],
            ),
            // An earlier turn's card still matches by meaning.
            (ask, "Earlier turn.".to_string(), vec![ask]),
            // An earlier turn's other ask leaves the box its own card.
            (
                "Approve the ad budget",
                "Earlier turn.".to_string(),
                vec![
                    "Slim prediction tile: A (counts with their gains) or B (counts only)?",
                    "Approve the ad budget",
                ],
            ),
        ];
        for (line, card_reply, after) in cases {
            let mut items = Vec::new();
            add(&mut items, item(1, SessionState::Answer, 6, line));
            mark_turn(&mut items, SessionState::Answer, 6, t(2));
            settle(&mut items, |at| {
                Some(if at == t(1) {
                    card_reply.clone()
                } else {
                    tail.to_string()
                })
            });
            assert_eq!(open_lines(&items), after, "{line}");
        }
    }

    #[test]
    fn an_ask_left_only_in_the_reply_box_still_reaches_for_you() {
        let needs = "Built it.\n\n> **\u{25b6} NEEDS YOU**\n> Publish 674 via Daily goals?\n> It has the board.";
        let cases = [
            // (open card before, the reply, the cards after)
            (None, Some(needs), vec!["Publish 674 via Daily goals?"]),
            (None, Some("> **\u{25cf} FOR YOU**\n> 675 builds."), vec![]),
            (None, Some("Done, no box."), vec![]),
            (
                Some("Publish 674 via Daily goals"),
                Some(needs),
                vec!["Publish 674 via Daily goals"],
            ),
            (
                Some("Approve the ad budget"),
                Some(needs),
                vec!["Publish 674 via Daily goals?", "Approve the ad budget"],
            ),
            // The turn is still running: nothing shows yet.
            (None, None, vec![]),
        ];
        for (before, reply, after) in cases {
            let mut items: Vec<Item> = before
                .map(|l| item(0, SessionState::Answer, 5, l))
                .into_iter()
                .collect();
            mark_turn(&mut items, SessionState::Info, 2, t(5));
            mark_turn(&mut items, SessionState::Answer, 6, t(10));
            settle(&mut items, |at| {
                (at == t(10)).then(|| reply.map(str::to_string)).flatten()
            });
            assert_eq!(open_lines(&items), after, "{reply:?}");
            assert_eq!(
                items
                    .iter()
                    .filter(|i| i.closed.is_none() && i.body.is_none() && i.line.is_empty())
                    .count(),
                usize::from(reply.is_none()),
                "{reply:?}: one mark per turn"
            );
        }
        // A card the turn made itself replaces its mark, and a done turn marks nothing.
        let mut items = Vec::new();
        mark_turn(&mut items, SessionState::Answer, 6, t(1));
        add(&mut items, item(2, SessionState::Answer, 6, "Merge it?"));
        mark_turn(&mut items, SessionState::Done, 0, t(3));
        settle(&mut items, |_| Some(needs.to_string()));
        assert_eq!(open_lines(&items), vec!["Merge it?"]);
        assert_eq!(items.len(), 1);
    }

    /// A message without a card is numbered like a card and gets one answer card.
    #[test]
    fn a_message_without_a_card_gets_one_answer_card_and_never_counts_as_a_card() -> Result<()> {
        let mut items = Vec::new();
        add(&mut items, item(0, SessionState::Info, 3, "a card"));
        let n = keep_message(&mut items, "m1", "where are we?", t(10), false).unwrap();
        assert_eq!(n, 2, "messages and cards share one series");
        assert_eq!(
            keep_message(&mut items, "m1", "where are we?", t(11), false),
            None
        );
        assert_eq!(open_lines(&items), ["a card"]);
        message_mut(&mut items, "m1").unwrap().stage = Stage::Sent;
        let rows = |items: &[Item]| messages_json(items, "s", t(100));
        assert_eq!(rows(&items)[0]["stage"], "sent");
        assert!(rows(&items)[0]["answered"].is_null());

        let card = |at, line| item(at, SessionState::Info, 5, line);
        assert!(answer_message(&mut items, 1, card(20, "no")).is_err());
        let first = answer_message(&mut items, n, card(20, "half way"))?;
        let again = answer_message(&mut items, n, card(30, "done"))?;
        assert_eq!((first, again), (Some(3), Some(3)), "updated in place");
        assert_eq!(rows(&items)[0]["answered"], serde_json::json!(t(20)));
        assert!(close(&mut items, t(20), How::Seen, t(40)));
        assert!(rows(&items).is_empty(), "read, so nothing is left to show");

        keep_message(&mut items, "m2", "refused", t(50), false);
        forget_message(&mut items, "m2");
        keep_message(&mut items, "m3", "old", t(60), false);
        assert!(messages_json(&items, "s", t(60 + 86_400)).is_empty());
        keep_message(&mut items, "t1", "typed in Terminal", t(65), true);
        assert!(!rows(&items).iter().any(|r| r["id"] == "t1"), "not listed");
        assert_eq!(
            keep_message(&mut items, "t1", "typed in Terminal", t(66), true),
            None,
            "but its id is known"
        );
        for i in 0..60 {
            keep_message(&mut items, &format!("x{i}"), "x", t(70), false);
        }
        add(&mut items, item(80, SessionState::Info, 3, "another card"));
        assert!(
            items.iter().any(|i| i.line == "a card"),
            "his messages push no card out"
        );
        assert_eq!(
            items.iter().filter(|i| i.message.is_some()).count(),
            MAX_ITEMS
        );
        Ok(())
    }

    #[test]
    fn a_sessions_row_follows_its_open_cards() {
        use crate::session::priority::Signal::{Answer, Done, Info, Unset};
        let cards = |open, top, needs| Some(Summary { open, top, needs });
        let cases = [
            // (priority, signal, sunk, cards, expected)
            (0, Some(Unset), false, cards(2, 7, true), (7, Some(Answer))),
            (8, Some(Answer), false, cards(1, 3, false), (3, Some(Info))),
            (0, Some(Done), false, cards(1, 2, false), (0, Some(Done))),
            (0, Some(Done), false, cards(1, 6, true), (6, Some(Answer))),
            // Running with a card that needs him: it still needs him.
            (0, None, false, cards(1, 5, true), (5, Some(Answer))),
            (0, None, true, cards(1, 9, true), (0, None)),
            (4, Some(Info), false, None, (4, Some(Info))),
        ];
        for (priority, signal, sunk, cards, expected) in cases {
            assert_eq!(
                derive(priority, signal, sunk, cards),
                expected,
                "{cards:?} {signal:?}"
            );
        }
    }

    #[test]
    fn global_keeps_one_original_card_per_owner_and_only_daily_goals_ranks_in_profile() -> Result<()>
    {
        use crate::session::{Instance, Status};
        use SessionState::{Answer, Info};
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let mut daily = Instance::new("Daily goals", "/tmp");
        daily.id = "4de934002dfa4308".into();
        let mut other = Instance::new("Hidden", "/tmp");
        other.hidden_at = Some(t(1));
        other.status = Status::Stopped;
        for id in [&*daily.id, &other.id, "foreign"] {
            update_in(root, id, |items| {
                let mut card = item(1, Answer, 5, "same");
                card.body = Some("original".into());
                add(items, card);
            })?;
        }
        update_in(root, &daily.id, |items| {
            add(
                items,
                Item {
                    body: Some("latest".into()),
                    ..item(90000, Info, 6, "new")
                },
            )
        })?;
        let profile = [daily.clone(), other.clone(), other.clone()];
        let read = || global_in(root, &profile);
        let before = read()?;
        assert_eq!(before.len(), 3);
        assert_eq!(before[0]["line"], "new");
        assert!(authorize_global(Some(&other.id), &profile).is_err());
        assert!(authorize_global(Some(&daily.id), &profile[1..]).is_err());
        authorize_global(Some(&daily.id), &profile)?;
        assert!(rank_in(root, &profile, "foreign", 1, Some(10)).is_err());
        assert!(rank_in(root, &profile, &other.id, 1, Some(11)).is_err());
        rank_in(root, &profile, &other.id, 1, Some(10))?;
        update_in(root, &other.id, |items| rescore(items, 1, 0))??;
        let after = read()?;
        assert_eq!(after[0]["session_id"], other.id);
        assert_eq!(after[0]["global_score"], 10);
        assert_eq!(after[0]["score"], 0);
        assert_eq!(after[0]["body"], "original");
        assert_eq!(after[0]["posted_at"], before[1]["posted_at"]);
        rank_in(root, &profile, &other.id, 1, None)?;
        assert_eq!(read()?[2]["global_score"], 0);
        update_in(root, &other.id, |items| close(items, t(1), How::Seen, t(2)))?;
        assert_eq!(read()?.len(), 2);
        assert!(rank_in(root, &profile, &other.id, 1, Some(1)).is_err());
        Ok(())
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
    fn an_open_for_you_item_is_not_replaced_when_the_session_repeats_the_same_ask() {
        use SessionState::*;
        let mut items = Vec::new();
        add(
            &mut items,
            item(
                1,
                Answer,
                7,
                "Two approvals wait: the budget and the launch post",
            ),
        );
        let cases = [
            // (line, a new item)
            ("Two approvals wait: the budget and the launch post", false),
            (
                "two approvals wait - the budget, and the launch post.",
                false,
            ),
            // re-worded
            (
                "Two approvals still wait: the budget and the launch post",
                false,
            ),
            // a changed number, a different question, another kind
            ("Three approvals wait: the budget and the launch post", true),
            ("Which name for the launch post?", true),
        ];
        for (n, (line, new)) in cases.into_iter().enumerate() {
            let next = item(10 + n as i64, Answer, 7, line);
            assert_eq!(!repeats(&items, &next), new, "{line}");
            assert_eq!(add(&mut items, next), new, "{line}");
        }
        assert!(add(
            &mut items,
            item(
                30,
                Info,
                3,
                "Two approvals wait: the budget and the launch post"
            )
        ));
        // the first card is the one he sees, where and when it was posted
        let first = &items[0];
        assert_eq!((first.posted_at, first.is_open()), (t(1), true));
        assert_eq!(
            first.line,
            "Two approvals wait: the budget and the launch post"
        );

        // the session corrects that one item in place
        let n = first.n;
        assert_eq!(
            reword(
                &mut items,
                n,
                "Two approvals wait: the budget and the post".into()
            )
            .unwrap(),
            "Two approvals wait: the budget and the launch post"
        );
        assert_eq!(items[0].posted_at, t(1));
        assert!(reword(&mut items, 9, "x".into()).is_err());
    }

    #[test]
    fn addressed_removes_the_item_from_his_queue() {
        use SessionState::*;
        let mut items = Vec::new();
        add(&mut items, item(1, Info, 3, "Build started")); // #1
        add(&mut items, item(2, Answer, 7, "Approve the budget?")); // #2
        add(&mut items, item(3, Info, 4, "Build deployed")); // #3
        items[0].body = Some("the build log".into());
        assert_eq!(address(&mut items, &[1], t(9)).unwrap(), ["Build started"]);
        assert_eq!(
            open_lines(&items),
            ["Approve the budget?", "Build deployed"]
        );
        // kept in the history, closed as addressed
        assert_eq!(
            items[0].closed.as_ref().map(|c| c.how),
            Some(How::Addressed)
        );
        // a wrong number takes nothing out
        assert!(address(&mut items, &[2, 7], t(9)).is_err());
        assert!(address(&mut items, &[1], t(9)).is_err(), "already out");
        assert_eq!(open_lines(&items).len(), 2);
        // restore puts it back as it was
        assert_eq!(restore(&mut items, 1).unwrap(), "Build started");
        let back = &items[0];
        assert_eq!((back.n, back.posted_at, back.is_open()), (1, t(1), true));
        assert_eq!(back.body.as_deref(), Some("the build log"));
        // only an item closed as addressed is restored; one he closed stays closed
        assert!(close(&mut items, t(2), How::Answered, t(9)));
        assert!(restore(&mut items, 2).is_err());
        assert!(
            restore(&mut items, 3).is_err(),
            "an open item has nothing to restore"
        );
        // re-scoring reorders within its kind
        add(&mut items, item(4, Info, 1, "Tests green")); // #4
        assert_eq!(rescore(&mut items, 4, 8).unwrap(), "Tests green");
        assert_eq!(
            open_lines(&items),
            ["Tests green", "Build deployed", "Build started"]
        );
        let shown = listing(&items);
        assert!(shown.contains("3 open item(s)"), "{shown}");
        assert!(shown.contains("#4 [For you 8] Tests green"), "{shown}");
        assert!(shown.contains("addressed <n>"), "{shown}");
        // Skip closes every open item
        close_all(&mut items, How::Done, t(10));
        assert_eq!(listing(&items), "For you: no open items");
        // items closed by an earlier rule still load, as dropped
        let old: Closed =
            serde_json::from_str(r#"{"at":"2026-12-07T12:00:00Z","how":"replaced"}"#).unwrap();
        assert_eq!(old.how, How::Dropped);
    }

    #[test]
    fn there_is_no_outdated_state() {
        // an item marked under the 9 Dec rule loads as a plain open item, and is written without it
        let dir = tempfile::tempdir().unwrap();
        let old = r#"[{"posted_at":"2026-12-09T10:00:00Z","n":1,"state":"info","score":2,"line":"A","body":null,
                       "mark":{"at":"2026-12-09T11:00:00Z","kind":"outdated"}}]"#;
        std::fs::write(dir.path().join("abc123.json"), old).unwrap();
        let items = load_in(dir.path(), "abc123").unwrap();
        assert!(items[0].is_open());
        update_in(dir.path(), "abc123", |items| rescore(items, 1, 3))
            .unwrap()
            .unwrap();
        let written = std::fs::read_to_string(dir.path().join("abc123.json")).unwrap();
        assert!(
            !written.contains("outdated") && !written.contains("mark"),
            "{written}"
        );
        assert!(!listing(&items).contains("outdated"));
    }

    #[test]
    fn attaching_large_html_keeps_the_card_and_draft_identity_and_queue_small() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let id = "1111111111111111";
        let mut card = item(1, SessionState::Info, 3, "Summary");
        card.body = Some("Fallback".into());
        update_in(root, id, |items| add(items, card))?;
        let attach = |html: &str| update_in(root, id, |items| edit_html(root, id, items, 1, html))?;
        let large = "x".repeat(420137);
        attach(&large)?;
        let saved = load_in(root, id)?.remove(0);
        let rev = saved.html_revision.unwrap();
        assert_eq!(read_html(root, id, &rev)?, large);
        let claim = || claim_form(root, id, t(1), &rev);
        let pending = claim()?;
        assert!(claim().is_err());
        drop(pending);
        assert!(claim_form(root, id, t(2), &rev).is_err());
        drop(claim()?);
        assert!(std::fs::metadata(file_of(root, id)?)?.len() < 1024);
        assert_eq!(
            (saved.n, saved.posted_at, saved.body.as_deref()),
            (1, t(1), Some("Fallback"))
        );
        assert!(attach(&"x".repeat(2 * 1024 * 1024 + 1)).is_err());
        update_in(root, id, |items| address(items, &[1], t(2)))??;
        assert!(read_html(root, id, &rev).is_err());
        assert!(claim().is_err());
        assert!(attach("closed").is_err());
        update_in(root, id, |items| restore(items, 1))??;
        assert_eq!(read_html(root, id, &rev)?, large);
        attach("<canvas/>")?;
        assert!(claim().is_err());
        assert!(!html_path(root, id, &rev)?.exists());
        assert!(read_html(root, id, &rev).is_err());
        let next = load_in(root, id)?.remove(0).html_revision.unwrap();
        assert_eq!(read_html(root, id, &next)?, "<canvas/>");
        attach("")?;
        assert!(load_in(root, id)?[0].html_revision.is_none());
        assert!(read_html(root, id, &next).is_err());
        Ok(())
    }

    #[test]
    fn every_part_of_an_open_card_is_editable_in_place() {
        use SessionState::*;
        let mut items = Vec::new();
        add(
            &mut items,
            item(1, Answer, 7, "Send the outreach and approve the budget?"),
        );
        items[0].body = Some("Two asks: outreach and budget.".into());
        let change = Change {
            line: Some("Approve the budget?".into()),
            body: Some("The outreach was answered; only the budget is left.".into()),
            state: Some(Answer),
            score: Some(8),
            options: Some(vec!["Approve".into(), "Hold".into()]),
        };
        assert_eq!(
            edit(&mut items, 1, change).unwrap(),
            "Send the outreach and approve the budget?"
        );
        let card = &items[0];
        assert_eq!((card.n, card.posted_at, card.is_open()), (1, t(1), true));
        assert_eq!(card.line, "Approve the budget?");
        assert_eq!(
            card.body.as_deref(),
            Some("The outreach was answered; only the budget is left.")
        );
        assert_eq!((card.state, card.score), (Answer, 8));
        assert_eq!(card.options, ["Approve", "Hold"]);
        // a part not named stays as it is
        edit(
            &mut items,
            1,
            Change {
                state: Some(Info),
                ..Change::default()
            },
        )
        .unwrap();
        assert_eq!(
            (items[0].state, items[0].line.as_str()),
            (Info, "Approve the budget?")
        );
        assert_eq!(items.len(), 1, "an edit never adds a card");
        assert!(edit(&mut items, 2, Change::default()).is_err());
    }

    #[test]
    fn answered_item_renumbering_does_not_let_a_stale_number_take_out_another_open_item() {
        use SessionState::*;
        let mut items = Vec::new();
        add(&mut items, item(1, Answer, 8, "Re outreach: send it?")); // #1
        add(&mut items, item(2, Answer, 7, "Block 1 subtasks: right?")); // #2
                                                                         // he answers #1 on the dashboard; the session still holds the old view
        assert!(close(&mut items, t(1), How::Answered, t(5)));
        // a stale `addressed 1` names the answered item, not his open ask
        assert!(address(&mut items, &[1], t(6)).is_err());
        assert!(reword(&mut items, 1, "x".into()).is_err());
        let ask = items.iter().find(|i| i.n == 2).unwrap();
        assert_eq!(ask.line, "Block 1 subtasks: right?");
        assert!(ask.is_open());
        // a new item never reuses a number
        add(&mut items, item(3, Info, 3, "Report"));
        assert_eq!(items.last().unwrap().n, 3);
    }

    #[test]
    fn items_stored_before_numbers_get_fixed_numbers_in_stored_order() {
        let dir = tempfile::tempdir().unwrap();
        let old = r#"[{"posted_at":"2026-12-09T10:00:00Z","state":"answer","score":7,"line":"A","body":null},
                      {"posted_at":"2026-12-09T11:00:00Z","state":"info","score":3,"line":"B","body":null}]"#;
        std::fs::write(dir.path().join("abc123.json"), old).unwrap();
        let ns = |items: Vec<Item>| {
            items
                .iter()
                .map(|i| (i.line.clone(), i.n))
                .collect::<Vec<_>>()
        };
        let first = ns(load_in(dir.path(), "abc123").unwrap());
        assert_eq!(first, [("A".to_string(), 1), ("B".to_string(), 2)]);
        assert_eq!(
            ns(load_in(dir.path(), "abc123").unwrap()),
            first,
            "the same on every read"
        );
        update_in(dir.path(), "abc123", |items| {
            add(items, item(3, SessionState::Info, 2, "C"))
        })
        .unwrap();
        assert_eq!(load_in(dir.path(), "abc123").unwrap()[2].n, 3);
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
        assert_eq!(summaries_in(root).get("abc123").map(|s| s.open), Some(1));
    }
}
