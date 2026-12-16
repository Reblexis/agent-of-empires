//! End-to-end coverage for a session's For agent queue through the real
//! binary (docs/guides/session-for-agent.md): post, read, reply, done.

use serial_test::parallel;

use crate::harness::TuiTestHarness;

#[test]
#[parallel]
fn sessions_post_to_each_other_and_read_at_their_turn_end() {
    let mut h = TuiTestHarness::new("for_agent_cli");
    h.set_env("AOE_INSTANCE_ID", "");
    h.run_cli_ok(&["add", "--scratch", "-t", "Controller"]);
    h.run_cli_ok(&["add", "--scratch", "-t", "Worker"]);
    let app = crate::harness::app_dir_in(h.home_path());
    let rows: serde_json::Value =
        serde_json::from_slice(&std::fs::read(app.join("profiles/default/sessions.json")).unwrap())
            .unwrap();
    let id = |title: &str| -> String {
        rows.as_array()
            .unwrap()
            .iter()
            .find(|r| r["title"] == title)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let (controller, worker) = (id("Controller"), id("Worker"));
    // The organizer is a model run; this test covers the queue without one.
    std::fs::write(
        app.join("config.toml"),
        "[session]\nfor_agent_organizer = false\nfor_agent_send = true\n",
    )
    .unwrap();

    // the worker reports and asks; no sender outside a session is refused
    let no_sender = h.run_cli(&[
        "session",
        "for-agent",
        "add",
        "Controller",
        "3",
        "Build at 20%",
    ]);
    assert!(!no_sender.status.success());
    h.set_env("AOE_INSTANCE_ID", &worker);
    let added = h.run_cli_ok(&[
        "session",
        "for-agent",
        "add",
        "Controller",
        "3",
        "Build at 20%",
    ]);
    assert!(added.contains("Added #1"), "{added}");
    let same = h.run_cli_ok(&[
        "session",
        "for-agent",
        "add",
        "Controller",
        "4",
        "build at 20%.",
    ]);
    assert!(same.contains("already says this (#1)"), "{same}");
    h.run_cli_ok(&[
        "session",
        "for-agent",
        "add",
        "Controller",
        "6",
        "--state",
        "answer",
        "--body",
        "Paths collide across worktrees.",
        "Pick the cache key: path or hash",
    ]);
    // a send between sessions is an item, not a message in the conversation
    let sent = h.run_cli_ok(&[
        "send",
        "Controller",
        "Branch is green. Commit a7ee109 on base 253ce86.",
        "--score",
        "2",
    ]);
    assert!(sent.contains("Queued #3 for 'Controller'"), "{sent}");
    let to_self = h.run_cli(&["session", "for-agent", "add", "Worker", "3", "Note to self"]);
    assert!(!to_self.status.success());

    // the controller's turn-ending call is a read: Asks first, new marked once
    h.set_env("AOE_INSTANCE_ID", &controller);
    let turn_end = h.run_cli_ok(&["session", "priority", "0", "--state", "info"]);
    let ask = turn_end
        .find("#2 [Ask 6] Worker: Pick the cache key")
        .expect(&turn_end);
    let report = turn_end
        .find("#1 [Report 4] Worker: Build at 20%")
        .expect(&turn_end);
    assert!(ask < report, "{turn_end}");
    assert!(
        turn_end.contains("#3 [Report 2] Worker: Branch is green. ("),
        "{turn_end}"
    );
    assert_eq!(turn_end.matches(" new").count(), 3, "{turn_end}");
    let again = h.run_cli_ok(&["session", "for-agent"]);
    assert!(
        again.contains("3 open item(s)") && !again.contains(" new"),
        "{again}"
    );
    let whole = h.run_cli_ok(&["session", "for-agent", "show", "2"]);
    assert!(whole.contains("Paths collide across worktrees."), "{whole}");

    // a reply lands in the sender's queue and takes the ask out; done takes the report out
    h.run_cli_ok(&["session", "for-agent", "reply", "2", "Hash."]);
    let whole = h.run_cli_ok(&["session", "for-agent", "show", "3"]);
    assert!(whole.contains("Commit a7ee109 on base 253ce86."), "{whole}");
    let left = h.run_cli_ok(&["session", "for-agent", "done", "1", "3"]);
    assert!(left.contains("For agent: no open items"), "{left}");
    let back = h.run_cli_ok(&["session", "for-agent", "restore", "1"]);
    assert!(back.contains("1 open item(s)"), "{back}");
    h.set_env("AOE_INSTANCE_ID", &worker);
    let answer = h.run_cli_ok(&["session", "for-agent"]);
    assert!(
        answer.contains("[Report 6] Controller: Re \"Pick the cache key: path or hash\": Hash."),
        "{answer}"
    );
}
