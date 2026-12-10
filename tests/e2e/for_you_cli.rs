//! End-to-end coverage for a session's For you queue through the real binary
//! (docs/guides/session-for-you.md): what the turn-end call leaves alone.

use serial_test::parallel;

use crate::harness::TuiTestHarness;

fn ok(h: &TuiTestHarness, args: &[&str]) -> String {
    h.run_cli_ok(args)
}

fn with<'a>(call: &[&'a str], line: &'a str) -> Vec<&'a str> {
    let mut args = call.to_vec();
    args.push(line);
    args
}

#[test]
#[parallel]
fn a_turn_with_nothing_new_leaves_for_you_untouched() {
    let mut h = TuiTestHarness::new("for_you_cli");
    h.set_env("AOE_INSTANCE_ID", "");
    ok(&h, &["add", "--scratch", "-t", "Queue"]);
    let app = crate::harness::app_dir_in(h.home_path());
    let rows: serde_json::Value =
        serde_json::from_slice(&std::fs::read(app.join("profiles/default/sessions.json")).unwrap())
            .unwrap();
    let id = rows[0]["id"].as_str().unwrap().to_string();
    let queue = || std::fs::read_to_string(app.join(format!("for-you/{id}.json"))).unwrap();
    let ask = "Approve the budget and the launch post today?";
    let call = [
        "session",
        "priority",
        "7",
        "--state",
        "answer",
        "--session",
        "Queue",
    ];

    ok(&h, &with(&call, ask));
    let posted = queue();

    // nothing new: the state and score are set, the card is not touched
    let quiet = ok(&h, &call);
    assert!(quiet.contains("1 open item(s)"), "{quiet}");
    assert_eq!(queue(), posted);

    // the same ask again, word for word and re-worded, is not a new card
    for line in [ask, "approve the budget, and the launch post today"] {
        let again = ok(&h, &with(&call, line));
        assert!(again.contains("an open item already says this"), "{again}");
        assert_eq!(queue(), posted, "{line}");
    }

    // new information is a new item beside it
    let more = ok(&h, &with(&call, "Which name for the launch post?"));
    assert!(more.contains("2 open item(s)"), "{more}");

    // one item corrected in place keeps its time, so its card and draft stay;
    // numbers are fixed at creation, so the first ask is #1 wherever it shows
    let item = |text: &str| -> serde_json::Value {
        let all: Vec<serde_json::Value> = serde_json::from_str(text).unwrap();
        all.into_iter().next().unwrap()
    };
    ok(
        &h,
        &[
            "session",
            "for-you",
            "--session",
            "Queue",
            "update",
            "1",
            "Approve the budget today?",
        ],
    );
    let (before, after) = (item(&posted), item(&queue()));
    assert_eq!(after["posted_at"], before["posted_at"]);
    assert_eq!(after["line"], "Approve the budget today?");

    // the card's body is refreshed in place too
    ok(
        &h,
        &[
            "session",
            "for-you",
            "--session",
            "Queue",
            "update",
            "1",
            "--body",
            "Only the budget is left.",
        ],
    );
    let after = item(&queue());
    assert_eq!(after["posted_at"], before["posted_at"]);
    assert_eq!(after["body"], "Only the budget is left.");

    // there is no outdated state: neither `outdated` nor `drop` is a command
    for gone in ["outdated", "drop"] {
        let out = h.run_cli(&["session", "for-you", "--session", "Queue", gone, "1"]);
        assert!(!out.status.success(), "{gone} still runs");
    }
    assert_eq!(item(&queue())["closed"], serde_json::Value::Null);

    // addressed takes the item out of his queue; restore puts it back
    let out = ok(
        &h,
        &["session", "for-you", "--session", "Queue", "addressed", "1"],
    );
    assert!(out.contains("1 open item(s)"), "{out}");
    assert!(!out.contains("#1 ["), "{out}");
    let back = ok(
        &h,
        &["session", "for-you", "--session", "Queue", "restore", "1"],
    );
    assert!(back.contains("2 open item(s)"), "{back}");
}
