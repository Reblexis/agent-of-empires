//! Chat's few key presses in an agent's own terminal: Stop and answering a
//! Codex question. Each reads the screen first and presses nothing it cannot
//! account for. Spec: docs/guides/web/terminal.md, "Chat".

use std::time::{Duration, Instant};

use anyhow::Result;

use super::reading::Question;
use super::send_queue::{claude_input_box, InputBox};
use super::{Instance, Status};
use crate::agents::KeyToken;
use crate::tmux::utils::strip_ansi;

const POLL: Duration = Duration::from_millis(100);
const DIGITS: [&str; 9] = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Pressed {
    /// The screen confirms it.
    Done,
    /// Stopped, and the agent gave this message back unanswered.
    Returned(String),
    /// The key was pressed; the screen did not confirm it.
    Unconfirmed,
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

/// The letters in Claude's input box.
fn claude_box(capture: &str) -> Option<String> {
    let screen = strip_ansi(capture);
    let lines: Vec<&str> = screen.lines().collect();
    let start = (1..lines.len())
        .rev()
        .find(|&i| lines[i].starts_with('❯') && is_rule(lines[i - 1]))?;
    let end = (start + 1..lines.len()).find(|&i| is_rule(lines[i]))?;
    Some(letters(&lines[start..end].concat()).replacen('❯', "", 1))
}

/// Whether a stopped Claude put `message` back into the box it found empty.
/// Wrapping hides the spaces, so every letter is compared; any other text is
/// somebody's draft.
fn returned(before: &str, after: &str, message: &str) -> bool {
    let message = letters(message);
    !message.is_empty()
        && claude_input_box(before) == InputBox::Empty
        && claude_box(after) == Some(message)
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
        if !claude_box(&now).is_some_and(|left| whole.starts_with(&left)) {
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
