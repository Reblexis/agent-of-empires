//! Chat's few key presses in an agent's own terminal: Stop, answering a Codex
//! question, and the agent's model menu. Each reads the screen first and presses nothing it cannot
//! account for. Spec: docs/guides/web/terminal.md, "Chat".

use std::time::{Duration, Instant};

use anyhow::Result;

use super::reading::Question;
use super::send_queue::{claude_input_box, codex_input_box, InputBox};
use super::{Instance, Status};
use crate::agents::KeyToken;
use crate::tmux::utils::strip_ansi;

const POLL: Duration = Duration::from_millis(if cfg!(test) { 2 } else { 100 });
const DIGITS: [&str; 9] = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Pressed {
    /// The screen confirms it.
    Done,
    /// Stopped, and the agent gave this message back unanswered.
    Returned(String),
    /// The key was pressed; the screen did not confirm it.
    Unconfirmed,
    /// The model menu's rows and the effort level it shows.
    Models(Vec<Model>, Option<String>),
    /// Chosen for this session only, as the menu showed it.
    Chosen(String, Option<String>),
    /// The agent's menu did not close; the next Enter could save a default.
    MenuOpen,
    /// Nothing was pressed that acts: the screen did not show what was expected.
    Refused,
}

fn is_rule(line: &str) -> bool {
    let line = line.trim();
    line.starts_with("───") && line.ends_with('─')
}

/// Whether the screen shows `tool` in the middle of a turn. With a draft in its
/// box Claude shows no sign of work while text streams, so its own `running`
/// report counts too, unless the line above the box says the turn is over.
fn working(tool: &str, capture: &str, reported_running: bool) -> bool {
    let screen = strip_ansi(capture);
    let lines: Vec<&str> = screen.lines().filter(|l| !l.trim().is_empty()).collect();
    match tool {
        "codex" => {
            // While it writes its answer, only the footer below the box says so.
            lines
                .iter()
                .rev()
                .take_while(|l| !is_rule(l))
                .any(|l| l.contains("esc to interrupt"))
                || lines
                    .iter()
                    .rev()
                    .take(24)
                    .take_while(|l| !l.trim_start().starts_with("Worked for "))
                    .any(|l| {
                        let l = l.trim_start();
                        l.starts_with(['•', '◦']) && l.contains("esc to interrupt")
                    })
        }
        "claude" => {
            if claude_input_box(capture) == InputBox::NotFound {
                return false;
            }
            let Some(prompt) = lines.iter().rposition(|l| l.starts_with('❯')) else {
                return false;
            };
            let Some(status) = lines[..prompt].iter().rev().find(|l| !is_rule(l)) else {
                return false;
            };
            let status = status.trim_start();
            // An open menu keeps the box on screen; Escape would only close the menu.
            if status.contains("Esc to cancel") {
                return false;
            }
            let over = status.starts_with('⎿') && status.contains("Interrupted")
                || status.starts_with(['·', '✢', '✳', '✶', '✻', '✽', '*'])
                    && !status.contains('…')
                    && status.contains(" for ");
            !over
                && (reported_running
                    || lines[prompt..]
                        .iter()
                        .any(|l| l.contains("esc to interrupt")))
        }
        _ => false,
    }
}

fn letters(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// The letters in the agent's input box, whose first line starts with `marker`.
fn box_letters(capture: &str, marker: char) -> Option<String> {
    let screen = strip_ansi(capture);
    let lines: Vec<&str> = screen.lines().collect();
    let start = (1..lines.len())
        .rev()
        .find(|&i| lines[i].starts_with(marker) && is_rule(lines[i - 1]))?;
    let end = (start + 1..lines.len()).find(|&i| is_rule(lines[i]))?;
    Some(letters(&lines[start..end].concat()).replacen(marker, "", 1))
}

/// Whether a stopped Claude put `message` back into the box it found empty.
/// Wrapping hides the spaces, so every letter is compared; any other text is
/// somebody's draft.
fn returned(before: &str, after: &str, message: &str) -> bool {
    let message = letters(message);
    !message.is_empty()
        && claude_input_box(before) == InputBox::Empty
        && box_letters(after, '❯') == Some(message)
}

/// Empty Claude's box of `message`, a line at a time, for as long as only the
/// beginning of that message is in it.
fn take_back(session: &crate::tmux::Session, message: &str) -> Result<bool> {
    let whole = letters(message);
    for _ in 0..200 {
        let now = session.capture_pane(0)?;
        if claude_input_box(&now) == InputBox::Empty {
            return Ok(true);
        }
        if !box_letters(&now, '❯').is_some_and(|left| whole.starts_with(&left)) {
            return Ok(false);
        }
        session.send_key_tokens(&[KeyToken::Named("C-u")])?;
        std::thread::sleep(POLL);
    }
    Ok(false)
}

fn interruptions(capture: &str) -> usize {
    strip_ansi(capture)
        .lines()
        .filter(|l| {
            let l = l.trim_start();
            l.starts_with("⎿") && l.contains("Interrupted")
                || l.starts_with("■ Conversation interrupted")
        })
        .count()
}

fn until(limit: Duration, mut seen: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + limit;
    loop {
        if seen() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        std::thread::sleep(POLL);
    }
}

/// Press Escape once, only on a screen that shows the agent working. `sent` is
/// the last message Chat sent: Claude puts it back into its box when stopped
/// before it answered, and there it would block the next one.
pub(crate) fn stop(inst: &Instance, sent: &str) -> Result<Pressed> {
    let _input = inst.lock_for_input()?;
    let session = inst.tmux_session()?;
    let running = || crate::hooks::read_hook_status(&inst.id) == Some(Status::Running);
    let before = session.capture_pane(0)?;
    if !working(&inst.tool, &before, running()) {
        return Ok(Pressed::Refused);
    }
    if inst.tool == "codex" && question_view(&before).is_some() {
        // There Escape only closes the question view.
        session.send_key_tokens(&[KeyToken::Named("S-Right")])?;
        std::thread::sleep(POLL * 3);
    }
    let count = interruptions(&before);
    session.send_key_tokens(&[KeyToken::Named("Escape")])?;
    // A message waiting in the agent starts its own turn at once, so a new
    // interruption line confirms as well as a quiet screen does.
    let stopped = until(Duration::from_secs(3), || {
        session
            .capture_pane(0)
            .is_ok_and(|now| interruptions(&now) > count || !working(&inst.tool, &now, running()))
    });
    if !stopped {
        return Ok(Pressed::Unconfirmed);
    }
    let back = inst.tool == "claude"
        && until(POLL * 5, || {
            session
                .capture_pane(0)
                .is_ok_and(|now| returned(&before, &now, sent))
        })
        && take_back(&session, sent)?;
    Ok(if back {
        Pressed::Returned(sent.to_owned())
    } else {
        Pressed::Done
    })
}

/// Text without whitespace or the selection cursor, so wrapping cannot matter.
fn compact(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace() && *c != '›')
        .collect()
}

/// Codex's open question view, compacted, or `None` when it is not on screen.
fn question_view(capture: &str) -> Option<String> {
    let screen = strip_ansi(capture);
    let (_, view) = screen.rsplit_once("Queued follow-up inputs")?;
    let (view, keys) = view.split_once("enter submit")?;
    keys.contains("main prompt").then(|| compact(view))
}

fn shows(view: &str, question: &Question, number: usize, label: &str) -> bool {
    view.contains(&compact(&question.title))
        && view.contains(&format!("{number}.{}", compact(label)))
}

/// Answer one question in Codex's own question view. `Err` text goes under "Other".
pub(crate) fn answer(
    inst: &Instance,
    question: &Question,
    choice: std::result::Result<usize, &str>,
) -> Result<Pressed> {
    let (number, label) = match choice {
        Ok(option) => match question.options.get(option) {
            Some(label) => (option + 1, label.as_str()),
            None => return Ok(Pressed::Refused),
        },
        Err(_) => (question.options.len() + 1, "Other"),
    };
    let Some(digit) = DIGITS.get(number - 1) else {
        return Ok(Pressed::Refused);
    };
    let _input = inst.lock_for_input()?;
    let session = inst.tmux_session()?;
    let screen = session.capture_pane(0)?;
    if question_view(&screen).is_none() {
        if !strip_ansi(&screen).contains("shift+← to answer") {
            return Ok(Pressed::Refused);
        }
        session.send_key_tokens(&[KeyToken::Named("S-Left")])?;
    }
    let ready = until(Duration::from_secs(2), || {
        session
            .capture_pane(0)
            .ok()
            .and_then(|now| question_view(&now))
            .is_some_and(|view| shows(&view, question, number, label))
    });
    if !ready {
        session.send_key_tokens(&[KeyToken::Named("S-Right")])?;
        return Ok(Pressed::Refused);
    }
    session.send_key_tokens(&[KeyToken::Literal(digit)])?;
    if let Err(text) = choice {
        std::thread::sleep(POLL * 3);
        let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
        session.send_keys_with_delay(&line, 500)?;
    }
    let gone = until(Duration::from_secs(3), || {
        session.capture_pane(0).is_ok_and(|now| {
            question_view(&now).is_none_or(|view| !view.contains(&compact(&question.title)))
        })
    });
    Ok(if gone {
        Pressed::Done
    } else {
        Pressed::Unconfirmed
    })
}

/// One row of the agent's model menu.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct Model {
    pub name: String,
    pub about: String,
    pub current: bool,
}

#[derive(Debug, PartialEq, Eq)]
struct Row {
    number: usize,
    marked: bool,
    model: Model,
}

const CLAUDE_MENU: &str = "Select model";
const CODEX_MENU: &str = "Select Model and Effort";

/// The visible screen without the input box, above which Claude draws its menu
/// during a turn.
fn above_box(screen: &str) -> Vec<&str> {
    let lines: Vec<&str> = screen.lines().collect();
    let end = (1..lines.len())
        .rev()
        .find(|&i| lines[i].starts_with('❯') && is_rule(lines[i - 1]));
    lines[..end.map_or(lines.len(), |i| i - 1)].to_vec()
}

/// The line that names a menu's keys: the last thing it draws, wrapped or not.
fn menu_keys(screen: &str) -> String {
    let mut last: Vec<&str> = above_box(screen)
        .into_iter()
        .rev()
        .filter(|l| !l.trim().is_empty())
        .take(3)
        .collect();
    last.reverse();
    last.join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn menu_open(screen: &str) -> bool {
    let keys = menu_keys(screen);
    keys.ends_with("Esc to cancel") || keys.ends_with("esc back")
}

/// Whether `screen` shows the open menu `title`. A short screen cuts Claude's
/// title off, so its keys identify that menu.
fn shows_menu(title: &str, screen: &str) -> bool {
    let keys = menu_keys(screen);
    if title == CLAUDE_MENU {
        keys.ends_with("Esc to cancel")
            && (keys.contains("to use this session only ·") || keys.contains("Enter to expand ·"))
    } else {
        keys.ends_with("esc back") && letters(screen).contains(&letters(title))
    }
}

/// The numbered rows below the menu's title that are on the screen.
fn menu_rows(screen: &str) -> Vec<Row> {
    let lines = above_box(screen);
    let start = lines
        .iter()
        .rposition(|l| l.trim_start().starts_with("Select "))
        .map_or(0, |i| i + 1);
    let mut rows: Vec<Row> = Vec::new();
    let mut open = false;
    for line in &lines[start..] {
        let text = line.trim();
        let marked = text.starts_with(['❯', '›']);
        let text = text.trim_start_matches(['❯', '›']).trim_start();
        let numbered = text
            .split_once('.')
            .and_then(|(n, rest)| Some((n.parse::<usize>().ok()?, rest.trim())));
        if let Some((number, rest)) = numbered {
            let (label, about) = rest.split_once("  ").unwrap_or((rest, ""));
            let name = label
                .replace('✔', "")
                .replace("(current)", "")
                .replace("(default)", "");
            rows.push(Row {
                number,
                marked,
                model: Model {
                    name: name.trim().to_owned(),
                    about: about.trim().to_owned(),
                    current: label.contains('✔') || label.contains("(current)"),
                },
            });
            open = true;
        } else if text.is_empty() || text.starts_with(['↑', '↓', '▸']) {
            open = false;
        } else if let Some(row) = rows.last_mut().filter(|_| open) {
            row.model.about = format!("{} {text}", row.model.about).trim().to_owned();
        }
    }
    rows
}

fn marked_row(screen: &str) -> Option<Row> {
    menu_rows(screen).into_iter().find(|r| r.marked)
}

/// The effort level Claude's model menu shows, e.g. `high`.
fn menu_effort(screen: &str) -> Option<String> {
    let text = above_box(screen).join(" ");
    let words: Vec<&str> = text.split_whitespace().collect();
    let at = words.iter().rposition(|w| *w == "effort")?;
    at.checked_sub(1).map(|i| words[i].to_lowercase())
}

/// An agent's open menu, driven with arrow keys: a digit or Enter would choose
/// at once, and for all sessions.
struct Menu<'a, T: Terminal> {
    session: &'a T,
}

/// What a menu needs of the terminal it is in.
trait Terminal {
    fn see(&self) -> Result<String>;
    fn press(&self, key: KeyToken) -> Result<()>;
}

impl Terminal for crate::tmux::Session {
    fn see(&self) -> Result<String> {
        self.capture_pane(0)
    }
    fn press(&self, key: KeyToken) -> Result<()> {
        self.send_key_tokens(&[key])
    }
}

impl<T: Terminal> Menu<'_, T> {
    fn screen(&self) -> Result<String> {
        Ok(strip_ansi(&self.session.see()?))
    }

    fn wait(&self, limit: Duration, seen: impl Fn(&str) -> bool) -> bool {
        until(limit, || self.screen().is_ok_and(|s| seen(&s)))
    }

    /// Press an arrow key; false when the screen did not change.
    fn step(&self, key: &'static str) -> Result<bool> {
        let before = self.screen()?;
        self.session.press(KeyToken::Named(key))?;
        let moved = self.wait(POLL * 6, |s| s != before);
        std::thread::sleep(POLL);
        Ok(moved)
    }

    /// Submit `/model` from an input box that is empty; false when nothing was
    /// submitted, so there is no menu of ours to close.
    fn submit(&self, tool: &str) -> Result<bool> {
        let marker = match tool {
            "claude" => '❯',
            "codex" => '›',
            _ => return Ok(false),
        };
        if !box_takes_text(tool, &self.session.see()?) {
            return Ok(false);
        }
        self.session.press(KeyToken::Literal("/model"))?;
        // Enter would send a draft somebody typed in the same moment.
        let alone = until(POLL * 10, || {
            self.session
                .see()
                .is_ok_and(|now| box_letters(&now, marker).as_deref() == Some("/model"))
        });
        if !alone {
            return Ok(false);
        }
        std::thread::sleep(POLL * 3);
        self.session.press(KeyToken::Named("Enter"))?;
        Ok(true)
    }

    /// Put the cursor on the row `name`, seen on the screen.
    fn reach(&self, title: &str, name: &str) -> Result<bool> {
        // The menus start anywhere; Claude's goes round, Codex's does not.
        for key in ["Down", "Up"] {
            for _ in 0..15 {
                let now = self.screen()?;
                if !shows_menu(title, &now) {
                    return Ok(false);
                }
                if marked_row(&now).is_some_and(|r| r.model.name == name) {
                    return Ok(true);
                }
                if !self.step(key)? {
                    break;
                }
            }
        }
        Ok(false)
    }

    /// Close whatever menu is open, without choosing. False when it may still
    /// be open: then the next Enter could save a default for all sessions.
    fn leave(&self) -> bool {
        for _ in 0..4 {
            match self.screen() {
                Ok(now) if !menu_open(&now) => return true,
                Ok(_) => {}
                Err(_) => return false,
            }
            if self.session.press(KeyToken::Named("Escape")).is_err() {
                return false;
            }
            self.wait(POLL * 6, |s| !menu_open(s));
        }
        self.screen().is_ok_and(|now| !menu_open(&now))
    }

    /// Set Claude's effort on the marked row with the menu's own arrows.
    fn set_claude_effort(&self, effort: &str) -> Result<bool> {
        for key in ["Right", "Left"] {
            for _ in 0..7 {
                if menu_effort(&self.screen()?).as_deref() == Some(effort) {
                    return Ok(true);
                }
                if !self.step(key)? {
                    break;
                }
            }
        }
        Ok(menu_effort(&self.screen()?).as_deref() == Some(effort))
    }
}

fn menu_title(tool: &str) -> &'static str {
    if tool == "claude" {
        CLAUDE_MENU
    } else {
        CODEX_MENU
    }
}

/// Run `act` in the agent's model menu and never leave that menu open.
fn in_menu<T: Terminal>(
    session: &T,
    tool: &str,
    act: impl FnOnce(&Menu<T>, &str) -> Result<Pressed>,
) -> Result<Pressed> {
    let menu = Menu { session };
    let title = menu_title(tool);
    // Without a menu of its own Chat presses no Escape: that would stop a turn.
    if !menu.submit(tool)? {
        return Ok(Pressed::Refused);
    }
    let done = if menu.wait(Duration::from_secs(4), |s| shows_menu(title, s)) {
        act(&menu, title)
    } else {
        Ok(Pressed::Refused)
    };
    if !menu.leave() {
        return Ok(Pressed::MenuOpen);
    }
    done
}

/// Whether typing into this screen and pressing Enter reaches the input box: a
/// menu Claude draws above its empty box during a turn would take the Enter.
pub(crate) fn box_takes_text(tool: &str, capture: &str) -> bool {
    let input_box = if tool == "claude" {
        claude_input_box
    } else {
        codex_input_box
    };
    input_box(capture) == InputBox::Empty && !menu_open(&strip_ansi(capture))
}

/// Read the models the agent's own menu offers, and leave it.
pub(crate) fn models(inst: &Instance) -> Result<Pressed> {
    let _input = inst.lock_for_input()?;
    in_menu(&inst.tmux_session()?, &inst.tool, |menu, _| {
        read_models(menu, &inst.tool)
    })
}

fn read_models<T: Terminal>(menu: &Menu<T>, tool: &str) -> Result<Pressed> {
    let effort = if tool == "claude" {
        menu_effort(&menu.screen()?)
    } else {
        None
    };
    let mut found = std::collections::BTreeMap::new();
    for key in ["Down", "Up"] {
        for _ in 0..15 {
            for row in menu_rows(&menu.screen()?) {
                found.insert(row.number, row.model);
            }
            if !menu.step(key)? {
                break;
            }
        }
    }
    // "Default" names no model; the row it stands for is in the list.
    let models: Vec<Model> = found
        .into_values()
        .filter(|m| !m.name.starts_with("Default"))
        .collect();
    Ok(if models.is_empty() {
        Pressed::Refused
    } else {
        Pressed::Models(models, effort)
    })
}

/// Whether Claude asks to confirm exactly this switch: a conversation it has
/// cached is read again in full.
fn asks_to_switch(screen: &str, name: &str) -> bool {
    menu_keys(screen).ends_with("Esc to cancel")
        && screen.contains("Switch model?")
        && marked_row(screen).is_some_and(|r| r.model.name == format!("Yes, switch to {name}"))
}

/// Choose a model, and an effort level when given, for this session only.
pub(crate) fn choose_model(inst: &Instance, name: &str, effort: Option<&str>) -> Result<Pressed> {
    let _input = inst.lock_for_input()?;
    in_menu(&inst.tmux_session()?, &inst.tool, |menu, title| {
        choose_in(menu, title, &inst.tool, name, effort)
    })
}

fn choose_in<T: Terminal>(
    menu: &Menu<T>,
    title: &str,
    tool: &str,
    name: &str,
    effort: Option<&str>,
) -> Result<Pressed> {
    if !menu.reach(title, name)? {
        return Ok(Pressed::Refused);
    }
    let session_key = if tool == "claude" {
        if let Some(effort) = effort {
            if !menu.set_claude_effort(effort)? {
                return Ok(Pressed::Refused);
            }
        }
        "s to use this session only"
    } else {
        menu.session.press(KeyToken::Named("Enter"))?;
        let levels = format!("Select Reasoning Level for {name}");
        if !menu.wait(Duration::from_secs(2), |s| shows_menu(&levels, s)) {
            return Ok(Pressed::Refused);
        }
        if let Some(effort) = effort {
            if !menu.reach(&levels, effort)? {
                return Ok(Pressed::Refused);
            }
        }
        "s session"
    };
    // Read once more what `s` would take, right before pressing it.
    let now = menu.screen()?;
    let row = marked_row(&now).map(|r| r.model.name);
    let (model_shown, level) = if tool == "claude" {
        (row.as_deref() == Some(name), menu_effort(&now))
    } else {
        (row.is_some(), row)
    };
    if !model_shown
        || !menu_keys(&now).contains(session_key)
        || effort.is_some_and(|e| level.as_deref() != Some(e))
    {
        return Ok(Pressed::Refused);
    }
    menu.session.press(KeyToken::Literal("s"))?;
    let done = if tool == "claude" {
        format!("Setmodelto{}", letters(name))
    } else {
        format!("Modelchangedto{}", name.to_lowercase().replace(' ', "-"))
    };
    let said = |s: &str| !menu_open(s) && letters(s).contains(&done);
    if !menu.wait(Duration::from_secs(3), |s| {
        said(s) || asks_to_switch(s, name)
    }) {
        return Ok(Pressed::Unconfirmed);
    }
    if asks_to_switch(&menu.screen()?, name) {
        menu.session.press(KeyToken::Named("Enter"))?;
        if !menu.wait(Duration::from_secs(3), said) {
            return Ok(Pressed::Unconfirmed);
        }
    }
    Ok(Pressed::Chosen(name.to_owned(), level))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RULE: &str = "────────────────────";

    fn claude(above: &str, draft: &str, footer: &str) -> String {
        format!("{above}\n{RULE}\n❯ {draft}\n{RULE}\n  {footer}\n")
    }

    fn codex(above: &str, draft: &str, footer: &str) -> String {
        format!("{above}\n\n{RULE}\n› {draft}\n{RULE}\n  GPT-6.3-Astra low · ~/src/x\n  {footer}\n")
    }

    // Claude stopped while thinking puts the message back into its box (25 Dec 2026).
    #[test]
    fn only_the_very_message_chat_sent_counts_as_returned() {
        let quiet = "⏵⏵ bypass permissions on (shift+tab to cycle)";
        let thinking = "✢ Caramelizing… (26s · ↓ 1.1k tokens · thinking more)";
        let sent = "Write a 3000 word story about a lighthouse. No tools.\nThen stop.";
        let wrapped = "Write a 3000 word story about a\n  lighthouse. No tools.\n  Then stop.";
        let cases = [
            ("", wrapped, sent, true),
            // Somebody's text: there before, changed, longer, or not from Chat.
            ("a draft", wrapped, sent, false),
            (
                "",
                "Write a 3000 word story about a lighthouse. No tools.",
                sent,
                false,
            ),
            (
                "",
                "Write a 3000 word story about a lighthouse. No tools. Then stop. Or",
                sent,
                false,
            ),
            (
                "",
                "write a 3000 word story about a lighthouse. No tools. Then stop.",
                sent,
                false,
            ),
            ("", "", sent, false),
            ("", "", "", false),
        ];
        for (before, after, message, expected) in cases {
            let before = claude(thinking, before, quiet);
            let after = claude("✻ Brewed for 24s · done 1:58 AM", after, quiet);
            assert_eq!(returned(&before, &after, message), expected, "{after}");
        }
    }

    // Screens recorded from real sessions on 24 Dec 2026 (#2813).
    #[test]
    fn escape_is_pressed_only_while_the_screen_shows_the_agent_working() {
        let hint = "⏵⏵ bypass permissions on · esc to interrupt";
        let quiet = "⏵⏵ bypass permissions on (shift+tab to cycle)";
        let cases = [
            ("claude", claude("✢ Gusting… (4s · ↓ 102 tokens)", "", hint), false, true),
            // A draft hides every sign of work while the reply streams.
            ("claude", claude("  the wheel groaned, then began", "draft", quiet), true, true),
            ("claude", claude("  the wheel groaned, then began", "draft", quiet), false, false),
            // The report lags behind a finished or interrupted turn.
            ("claude", claude("✻ Sautéed for 15s · done 2:23 AM", "draft", quiet), true, false),
            ("claude", claude("  ⎿  Interrupted · What should Claude do instead?", "", quiet), true, false),
            // The model menu, open during a turn.
            (
                "claude",
                claude("  s to use this session only · Enter to save · Esc to cancel", "", hint),
                true,
                false,
            ),
            // A dialog has no input box.
            ("claude", " ❯ No, exit\n   Yes, I trust this folder\n".into(), true, false),
            ("codex", format!("• Working (6s • esc to interrupt)\n{RULE}\n› my draft\n{RULE}\n"), false, true),
            ("codex", format!("• Working (6s • esc to interrupt)\n• Done.\n  Worked for 48s • 02:08\n{RULE}\n› Ask\n{RULE}\n"), true, false),
            // While Codex writes its answer only the footer says so (25 Dec 2026).
            ("codex", codex("  harbourmaster’s office. Admission cost", "Ask Codex to do anything", "← for agents · esc to interrupt"), false, true),
            ("codex", codex("  discovered its source", "a draft", "tab to queue message · esc to interrupt"), false, true),
            ("codex", codex("  Worked for 1m 13s • 01:59", "Ask Codex to do anything", "← for agents · ? for shortcuts"), true, false),
            ("codex", codex("■ Conversation interrupted - use /feedback if something went wrong", "a draft", ""), true, false),
            // The words in an answer or in a draft are not the footer.
            ("codex", codex("  press esc to interrupt", "esc to interrupt", "← for agents · ? for shortcuts"), true, false),
            ("codex", format!("■ Conversation interrupted\n{RULE}\n› Ask\n{RULE}\n"), true, false),
            ("cursor", "esc to interrupt".into(), true, false),
        ];
        for (tool, screen, reported, expected) in cases {
            assert_eq!(
                working(tool, &screen, reported),
                expected,
                "{tool} {screen}"
            );
        }
    }

    // Screens recorded from throwaway sessions on 27 Dec 2026 (#2813).
    #[test]
    fn a_model_is_taken_only_from_the_row_the_open_menu_marks() {
        let keys = "  s to use this session only · Enter to save · Esc to cancel\n";
        let list = "    4.  Fable 5.2              For your toughest challenges\n  ❯ 6.  Sonnet 5.6 ✔           Most efficient for\n                               simpler tasks\n    ↓ 2 more\n\n  ● High effort ←/→ to adjust\n\n";
        let plain = format!("❯ /model\n{RULE}\n  Select model\n    ↑ 1 more\n{list}{keys}");
        // A phone cuts the title off and wraps the keys; during a turn the box stays below.
        let phone =
            format!("{list}  s to use this session only · Enter to save\n  · Esc to cancel\n");
        let turn = format!("{plain}\n{RULE}\n❯ \n{RULE}\n  ⏵⏵ bypass permissions on\n");
        for screen in [&plain, &phone, &turn] {
            assert!(shows_menu(CLAUDE_MENU, screen), "{screen}");
            let rows = menu_rows(screen);
            assert_eq!(rows.len(), 2, "{screen}");
            let row = marked_row(screen).unwrap();
            assert_eq!(
                (row.number, row.model.name.as_str(), row.model.current),
                (6, "Sonnet 5.6", true)
            );
            assert_eq!(row.model.about, "Most efficient for simpler tasks");
            assert_eq!(menu_effort(screen).as_deref(), Some("high"));
        }
        // On "More models" no row is marked and `s` is not offered.
        let more = "    7.  Haiku 5.5 ✔            Fastest for quick answers\n  ❯ ▸   More models\n\n  Enter to expand · Esc to cancel\n";
        assert!(shows_menu(CLAUDE_MENU, more) && marked_row(more).is_none());
        assert!(!menu_keys(more).contains("s to use this session only"));
        // A menu that is gone, and other menus, are not this one.
        for other in [
            format!("  s to use this session only · Esc to cancel\n  done\n{RULE}\n❯ \n{RULE}\n"),
            "  Do you want to proceed?\n  ❯ 1. Yes\n\n  Enter to confirm · Esc to cancel\n".into(),
        ] {
            assert!(!shows_menu(CLAUDE_MENU, &other), "{other}");
        }

        let codex = "• Model changed to gpt-6-luna low for this session only\n\n  Select Model and Effort\n\n  2. GPT-6.2-Astra          Previous generation model for complex coding and\n                            professional work.\n› 3. GPT-6.2-Sol (current)  Fast, go-to model for coding and everyday work.\n↓\n  enter select · esc back\n";
        assert!(shows_menu(CODEX_MENU, codex));
        let rows = menu_rows(codex);
        assert_eq!(
            rows[0].model.about,
            "Previous generation model for complex coding and professional work."
        );
        assert_eq!(
            marked_row(codex).map(|r| (r.model.name, r.model.current)),
            Some(("GPT-6.2-Sol".into(), true))
        );
        let levels = "  Select Reasoning Level for\n  GPT-6.1 Terra\n\n  1. Low               Fast\n› 2. Medium (default)  Balances speed\n\n  enter default · s session · esc back\n";
        assert!(shows_menu(
            "Select Reasoning Level for GPT-6.1 Terra",
            levels
        ));
        assert!(!shows_menu("Select Reasoning Level for GPT-6-Luna", levels));
        assert!(!shows_menu(CODEX_MENU, levels));
        assert_eq!(marked_row(levels).unwrap().model.name, "Medium");
    }

    /// Claude's terminal with its menu; an Enter in the menu saves a default.
    #[derive(Default)]
    struct Fake {
        state: std::cell::RefCell<FakeState>,
        /// Escape does nothing.
        stuck: bool,
        /// Ask before switching, as in a conversation under way.
        asks: bool,
    }
    #[derive(Default)]
    struct FakeState {
        text: String,
        view: &'static str,
        row: usize,
        effort: usize,
        chosen: Option<String>,
        saved_default: bool,
        /// Escape reached the input box, where it stops the turn.
        stopped: bool,
    }
    const NAMES: [&str; 3] = ["Opus 5.5", "Opus 5.6", "Haiku 5.5"];
    const LEVELS: [&str; 3] = ["Low", "Medium", "High"];

    impl Terminal for Fake {
        fn see(&self) -> Result<String> {
            let s = self.state.borrow();
            let menu = match s.view {
                "menu" => {
                    let rows: String = NAMES
                        .iter()
                        .enumerate()
                        .map(|(i, n)| {
                            let mark = if i == s.row { "❯" } else { " " };
                            format!("  {mark} {}.  {n}   For work\n", i + 1)
                        })
                        .collect();
                    format!("  Select model\n{rows}\n  ● {} effort ←/→ to adjust\n\n  s to use this session only · Enter to save · Esc to cancel\n", LEVELS[s.effort])
                }
                "ask" => format!("  Switch model?\n\n  ❯ 1. Yes, switch to {}\n    2. No, go back\n\n  Enter to confirm · Esc to cancel\n", NAMES[s.row]),
                _ => s.chosen.iter().map(|c| format!("  ⎿  Set model to {c} for this session only\n")).collect(),
            };
            Ok(claude(&menu, &s.text, "⏵⏵ esc to interrupt"))
        }
        fn press(&self, key: KeyToken) -> Result<()> {
            let mut s = self.state.borrow_mut();
            let pick = format!("{} {}", NAMES[s.row], LEVELS[s.effort]);
            match (s.view, key) {
                ("", KeyToken::Literal(t)) => s.text.push_str(t),
                ("", KeyToken::Named("Enter")) if s.text == "/model" => {
                    s.text.clear();
                    s.view = "menu";
                }
                ("menu", KeyToken::Named("Down")) => s.row = (s.row + 1) % 3,
                ("menu", KeyToken::Named("Up")) => s.row = (s.row + 2) % 3,
                ("menu", KeyToken::Named("Right")) => s.effort = (s.effort + 1).min(2),
                ("menu", KeyToken::Named("Left")) => s.effort = s.effort.saturating_sub(1),
                ("menu", KeyToken::Named("Enter")) => s.saved_default = true,
                ("menu", KeyToken::Literal("s")) if self.asks => s.view = "ask",
                ("menu", KeyToken::Literal("s")) | ("ask", KeyToken::Named("Enter")) => {
                    s.chosen = Some(pick);
                    s.view = "";
                }
                ("", KeyToken::Named("Escape")) => s.stopped = true,
                (_, KeyToken::Named("Escape")) if !self.stuck => s.view = "",
                _ => {}
            }
            Ok(())
        }
    }

    // On 27 Dec 2026 a menu left open took the Enter of the next message and
    // tried to save it as the default for all sessions.
    #[test]
    fn no_menu_stays_open_and_no_default_is_saved() {
        let chosen = |level: &str| Pressed::Chosen("Haiku 5.5".into(), Some(level.into()));
        let cases = [
            (false, false, "", "Haiku 5.5", Some("high"), chosen("high")),
            (false, true, "", "Haiku 5.5", Some("low"), chosen("low")),
            (false, true, "", "Haiku 5.5", None, chosen("low")),
            // Not in the menu, a level it lacks, a draft in the box.
            (false, false, "", "Opus 9", None, Pressed::Refused),
            (
                false,
                false,
                "",
                "Haiku 5.5",
                Some("ultra"),
                Pressed::Refused,
            ),
            (false, false, "a draft", "Haiku 5.5", None, Pressed::Refused),
            // Escape does not close it: Chat has to know.
            (true, false, "", "Opus 9", None, Pressed::MenuOpen),
        ];
        for (stuck, asks, draft, name, effort, expected) in cases {
            let fake = Fake {
                stuck,
                asks,
                ..Fake::default()
            };
            fake.state.borrow_mut().text = draft.into();
            let got = in_menu(&fake, "claude", |menu, title| {
                choose_in(menu, title, "claude", name, effort)
            })
            .unwrap();
            assert_eq!(got, expected, "{name} {effort:?}");
            let screen = fake.see().unwrap();
            assert_eq!(menu_open(&screen), stuck, "{screen}");
            // Nothing may be typed under an open menu or into a draft.
            assert_eq!(
                box_takes_text("claude", &screen),
                !stuck && draft.is_empty(),
                "{screen}"
            );
            let state = fake.state.borrow();
            assert!(!state.saved_default && !state.stopped, "{name} {effort:?}");
            assert_eq!(state.text, draft);
        }
    }

    #[test]
    fn claudes_second_question_is_confirmed_only_for_the_chosen_model() {
        let ask = |to: &str| {
            format!("  Switch model?\n  Switching to {to} means the full history gets re-read.\n\n  ❯ 1. Yes, switch to {to}\n    2. No, go back\n\n  Enter to confirm · Esc to cancel\n")
        };
        assert!(asks_to_switch(&ask("Opus 5.6"), "Opus 5.6"));
        assert!(!asks_to_switch(&ask("Opus 5.5"), "Opus 5.6"));
        assert!(menu_open(&ask("Opus 5.6")));
    }

    #[test]
    fn an_answer_needs_its_own_question_and_option_on_the_screen() {
        let question = Question {
            call_id: "c".into(),
            index: 0,
            title: "Which color would you like for the button?".into(),
            options: vec!["Red".into(), "Dark blue".into()],
            live: true,
        };
        let open = "• Queued follow-up inputs\n  1 of 2\n  Which color would you like\n  for the button?\n  › 1. Red\n    2. Dark\n       blue\n    3. Other\n  enter submit   ^] skip   shift+→ main prompt\n";
        let view = question_view(open).unwrap();
        assert!(shows(&view, &question, 2, "Dark blue"));
        assert!(shows(&view, &question, 3, "Other"));
        assert!(!shows(&view, &question, 1, "Dark blue"));
        let other = Question {
            title: "Which size?".into(),
            ..question
        };
        assert!(!shows(&view, &other, 1, "Red"));
        for closed in [
            "• Queued follow-up inputs\n  ? 1 question\n    shift+← to answer\n",
            "› enter submit",
        ] {
            assert!(question_view(closed).is_none(), "{closed}");
        }
    }
}
