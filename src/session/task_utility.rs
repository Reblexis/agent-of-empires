//! Refresh requests and estimates of a task's utility. Contract: docs/guides/task-utility.md.

use std::collections::BTreeMap;
use std::path::Path;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const FILE: &str = "task-utility.json";
pub const REFRESH_EVERY: Duration = Duration::minutes(15);
pub const REQUEST_WAITS: Duration = Duration::minutes(30);
/// Scheduled refreshes in a row that changed nothing, after which the schedule rests.
pub const QUIET_LIMIT: u32 = 2;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Asked {
    pub at: DateTime<Utc>,
    pub session: String,
    pub terms: Vec<String>,
    /// Asked by the schedule rather than by the Refresh button.
    #[serde(default)]
    pub scheduled: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Estimate {
    pub at: DateTime<Utc>,
    pub session: Option<String>,
    pub terms: Vec<String>,
    pub stop: Vec<f64>,
    pub finish: Vec<f64>,
    #[serde(flatten)]
    pub notes: ForecastNotes,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ForecastNotes {
    pub uncertainty: Option<String>,
    pub shared_effects: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    #[serde(default)]
    pub asked: Option<Asked>,
    #[serde(default)]
    pub estimate: Option<Estimate>,
    /// The task's completion on the planner when last seen.
    #[serde(default)]
    pub progress: Option<f64>,
    /// Scheduled refreshes in a row that changed nothing.
    #[serde(default)]
    pub quiet: u32,
}

pub type Store = BTreeMap<u64, Entry>;

pub fn load(dir: &Path) -> std::io::Result<Store> {
    match std::fs::read(dir.join(FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(std::io::Error::other),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Store::new()),
        Err(e) => Err(e),
    }
}

pub fn save(dir: &Path, store: &Store) -> std::io::Result<()> {
    let tmp = dir.join(format!("{FILE}.{}.tmp", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    std::io::Write::write_all(
        &mut options.open(&tmp)?,
        &serde_json::to_vec_pretty(store).map_err(std::io::Error::other)?,
    )?;
    std::fs::rename(tmp, dir.join(FILE))
}

/// The terms of a planner `utility` field, in order; `None` when any term lacks its metric or date.
fn terms(utility: &Value) -> Option<&Vec<Value>> {
    let terms = utility.get("terms")?.as_array()?;
    terms
        .iter()
        .all(|t| text(t, "metric").is_some() && text(t, "date").is_some())
        .then_some(terms)
}

fn text<'a>(term: &'a Value, field: &str) -> Option<&'a str> {
    term.get(field)?.as_str().filter(|s| !s.is_empty())
}

/// `metric[date]`, prefixed `workspace:` for a market on telarchy.com; My Utility's terms (the fleet) have none.
fn market(term: &Value) -> String {
    let metric = text(term, "metric").unwrap_or_default();
    let date = text(term, "date").unwrap_or_default();
    let on_telarchy_com = text(term, "instance")
        .is_some_and(|i| i.trim_start_matches("https://").trim_end_matches('/') == "telarchy.com");
    match text(term, "workspace") {
        Some(workspace) if on_telarchy_com => format!("{workspace}:{metric}[{date}]"),
        _ => format!("{metric}[{date}]"),
    }
}

/// The market each term names, in order: what an estimate answers.
pub fn term_keys(utility: &Value) -> Option<Vec<String>> {
    Some(terms(utility)?.iter().map(market).collect())
}

/// One term as the formula writes it: `90 × (1000 − Fears[2027-01-01])`, `w` for a missing weight.
fn readable(term: &Value) -> String {
    let weight = term
        .get("weight")
        .and_then(Value::as_f64)
        .map_or("w".to_owned(), |w| w.to_string());
    if term.get("inverse").and_then(Value::as_bool) == Some(true) {
        format!("{weight} × (1000 − {})", market(term))
    } else {
        format!("{weight} × {}", market(term))
    }
}

/// The message that asks a task's main session for its estimate.
pub fn request_message(task: u64, utility: &Value) -> Option<String> {
    let lines: Vec<String> = terms(utility)?
        .iter()
        .enumerate()
        .map(|(i, t)| format!("{}. {}", i + 1, readable(t)))
        .collect();
    if lines.is_empty() {
        return None;
    }
    let priced = utility
        .get("pricedBy")
        .and_then(|p| p.get("number"))
        .and_then(Value::as_u64)
        .map(|n| format!(" and from proposal #{n}'s approved and declined prices"))
        .unwrap_or_default();
    Some(format!(
        "Utility refresh for task #{task}. Its terms, in order:\n{}\nFor each term give your best estimate of the market's value at its date if work on the task stops now, and if the task is finished. Start from each market's price{priced}. Estimate this task alone. For a parent forecast the joint outcome directly, counting each effect once. Record the values in this order: aoe utility estimate {task} --stop <v1,v2,...> --finish <v1,v2,...>\nInclude --uncertainty <text> for what could change the forecast and --shared-effects <text> for effects also counted elsewhere and why. Omit unknowns. Never infer overlap from matching markets or differences between gains.\nSet the task's completion too: tasks edit {task} --progress <0-100> (skill vcihal-tasks). Do both again, unasked, whenever you think either changed.",
        lines.join("\n")
    ))
}

pub fn ask(
    store: &mut Store,
    task: u64,
    session: &str,
    terms: Vec<String>,
    scheduled: bool,
    now: DateTime<Utc>,
) -> Asked {
    let asked = Asked {
        at: now,
        session: session.to_owned(),
        terms,
        scheduled,
    };
    let entry = store.entry(task).or_default();
    if !scheduled {
        entry.quiet = 0;
    }
    entry.asked = Some(asked.clone());
    asked
}

/// Note the task's completion on the planner; a change wakes a resting schedule.
pub fn observe_progress(store: &mut Store, task: u64, progress: Option<f64>) {
    let entry = store.entry(task).or_default();
    if entry.progress != progress {
        entry.progress = progress;
        entry.quiet = 0;
    }
}

/// Record an estimate for the terms of the latest request for `task`, asked for or not.
pub fn record(
    store: &mut Store,
    task: u64,
    stop: Vec<f64>,
    finish: Vec<f64>,
    session: Option<String>,
    now: DateTime<Utc>,
) -> Result<(), String> {
    record_with_notes(
        store,
        task,
        stop,
        finish,
        ForecastNotes::default(),
        session,
        now,
    )
}

/// Record an estimate and its supporting notes in the same update.
pub fn record_with_notes(
    store: &mut Store,
    task: u64,
    stop: Vec<f64>,
    finish: Vec<f64>,
    notes: ForecastNotes,
    session: Option<String>,
    now: DateTime<Utc>,
) -> Result<(), String> {
    let entry = store.entry(task).or_default();
    let Some(asked) = &entry.asked else {
        return Err(format!("no utility refresh was asked for task #{task}"));
    };
    let n = asked.terms.len();
    if stop.len() != n || finish.len() != n {
        return Err(format!(
            "task #{task} has {n} terms; got {} stop and {} finish values",
            stop.len(),
            finish.len()
        ));
    }
    if stop.iter().chain(&finish).any(|v| !v.is_finite()) {
        return Err("every value must be a finite number".to_owned());
    }
    let previous = entry.estimate.as_ref();
    let changed = previous.is_none_or(|p| {
        p.terms != asked.terms || p.stop != stop || p.finish != finish || p.notes != notes
    });
    let answers_schedule = asked.scheduled && previous.is_none_or(|p| asked.at > p.at);
    if changed {
        entry.quiet = 0;
    } else if answers_schedule {
        entry.quiet += 1;
    }
    entry.estimate = Some(Estimate {
        at: now,
        session,
        terms: asked.terms.clone(),
        stop,
        finish,
        notes,
    });
    Ok(())
}

/// When the next scheduled refresh is due for a task whose current terms are `terms`;
/// `None` while the task is not active or the schedule rests.
pub fn next_at(
    entry: Option<&Entry>,
    terms: &[String],
    active: bool,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    if !active {
        return None;
    }
    let estimate = entry
        .and_then(|e| e.estimate.as_ref())
        .filter(|e| e.terms == terms);
    if estimate.is_some() && entry.is_some_and(|e| e.quiet >= QUIET_LIMIT) {
        return None;
    }
    let due = estimate.map_or(now, |e| e.at + REFRESH_EVERY);
    // A request is waiting until any estimate answers it, even one for terms that have since changed.
    let latest = entry.and_then(|e| e.estimate.as_ref());
    let waiting = entry
        .and_then(|e| e.asked.as_ref())
        .filter(|a| latest.is_none_or(|e| a.at > e.at))
        .map(|a| a.at + REQUEST_WAITS);
    Some(match waiting {
        Some(until) if until > due => until,
        _ => due,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn utility() -> Value {
        json!({
            "terms": [
                {"instance": "https://telarchy.fleet.vcihal.com", "workspace": "ef0b39e6-dedb-4636-942c-cd7ea8de75df", "metric": "Fears", "date": "2027-01-01", "weight": 90, "inverse": true},
                {"instance": "https://telarchy.com", "workspace": "feedglade-3", "metric": "Activated accounts, last 30 days", "date": "2027-01-01", "weight": null, "inverse": false}
            ],
            "divisor": 800,
            "pricedBy": {"instance": "fleet", "workspace": "ef0b39e6", "number": 638}
        })
    }

    fn at(h: i64) -> DateTime<Utc> {
        DateTime::<Utc>::from_timestamp(1_800_000_000, 0).unwrap() + Duration::hours(h)
    }

    #[test]
    fn each_term_is_one_market_with_its_own_date_and_the_message_lists_them() {
        assert_eq!(
            term_keys(&utility()).unwrap(),
            [
                "Fears[2027-01-01]",
                "feedglade-3:Activated accounts, last 30 days[2027-01-01]"
            ]
        );
        let message = request_message(2330, &utility()).unwrap();
        assert_eq!(request_message(2330, &utility()).unwrap(), message);
        for part in [
            "1. 90 × (1000 − Fears[2027-01-01])",
            "2. w × feedglade-3:Activated accounts, last 30 days[2027-01-01]",
            "proposal #638",
            "aoe utility estimate 2330 --stop",
            "tasks edit 2330 --progress",
            "--uncertainty",
            "--shared-effects",
            "joint outcome",
            "unasked, whenever you think either changed",
        ] {
            assert!(message.contains(part), "{part:?} in {message}");
        }
        assert_eq!(term_keys(&json!({"terms": [{"metric": "Fears"}]})), None);
    }

    #[test]
    fn an_estimate_answers_the_latest_request_only_with_one_value_per_term() {
        let mut store = Store::new();
        let keys = term_keys(&utility()).unwrap();
        assert!(record(
            &mut store,
            2330,
            vec![1.0, 2.0],
            vec![1.0, 2.0],
            None,
            at(0)
        )
        .is_err());
        ask(&mut store, 2330, "abcd1234", keys.clone(), false, at(0));
        let cases: [(Vec<f64>, Vec<f64>, bool); 3] = [
            (vec![600.0], vec![592.0], false),
            (vec![600.0, f64::NAN], vec![592.0, 8.0], false),
            (vec![600.0, 7.0], vec![592.0, 8.0], true),
        ];
        for (stop, finish, ok) in cases {
            assert_eq!(
                record(&mut store, 2330, stop.clone(), finish, None, at(0)).is_ok(),
                ok,
                "{stop:?}"
            );
        }
        assert_eq!(store[&2330].estimate.as_ref().unwrap().terms, keys);
        store.get_mut(&2330).unwrap().quiet = QUIET_LIMIT;
        let notes = ForecastNotes {
            uncertainty: Some("Trial renewals vary".into()),
            shared_effects: Some("Same renewal as #17".into()),
        };
        record_with_notes(
            &mut store,
            2330,
            vec![600.0, 7.0],
            vec![592.0, 8.0],
            notes,
            None,
            at(1),
        )
        .unwrap();
        assert_eq!(store[&2330].quiet, 0);
        let mut wire = json!(store[&2330].estimate);
        assert_eq!(wire["uncertainty"], "Trial renewals vary");
        assert_eq!(wire["shared_effects"], "Same renewal as #17");
        for field in ["uncertainty", "shared_effects"] {
            wire.as_object_mut().unwrap().remove(field);
        }
        let legacy: Estimate = serde_json::from_value(wire).unwrap();
        assert_eq!(legacy.notes, ForecastNotes::default());
    }

    // Viktor, 7 Dec 2026 (via Block 2): refreshed whenever the owning session thinks it changed, plus a 15-min
    // refresh as a safety net, which stops when the task is not active or after two refreshes in a row with no
    // change.
    #[test]
    fn the_schedule_asks_every_15_minutes_while_active_and_rests_after_two_unchanged_refreshes() {
        let keys = term_keys(&utility()).unwrap();
        let m = |min: i64| at(0) + Duration::minutes(min);
        let mut store = Store::new();
        assert_eq!(
            next_at(None, &keys, true, m(5)),
            Some(m(5)),
            "no estimate: now"
        );
        assert_eq!(next_at(None, &keys, false, m(5)), None, "not active: none");

        ask(&mut store, 1, "s", keys.clone(), true, m(0));
        assert_eq!(
            next_at(store.get(&1), &keys, true, m(5)),
            Some(m(30)),
            "a waiting request holds 30 min"
        );
        record(
            &mut store,
            1,
            vec![600.0, 7.0],
            vec![592.0, 8.0],
            None,
            m(1),
        )
        .unwrap();
        assert_eq!(next_at(store.get(&1), &keys, true, m(5)), Some(m(16)));

        for (i, min) in [16, 31].into_iter().enumerate() {
            ask(&mut store, 1, "s", keys.clone(), true, m(min));
            record(
                &mut store,
                1,
                vec![600.0, 7.0],
                vec![592.0, 8.0],
                None,
                m(min + 1),
            )
            .unwrap();
            assert_eq!(store[&1].quiet, i as u32 + 1);
        }
        assert_eq!(
            next_at(store.get(&1), &keys, true, m(60)),
            None,
            "two unchanged: rests"
        );

        // The session records a change itself, unasked: the schedule wakes.
        record(
            &mut store,
            1,
            vec![600.0, 7.0],
            vec![590.0, 8.0],
            None,
            m(70),
        )
        .unwrap();
        assert_eq!(next_at(store.get(&1), &keys, true, m(71)), Some(m(85)));

        // Rested again, then the completion changes, or the button asks: it wakes.
        store.get_mut(&1).unwrap().quiet = QUIET_LIMIT;
        observe_progress(&mut store, 1, None);
        assert_eq!(
            next_at(store.get(&1), &keys, true, m(90)),
            None,
            "same completion keeps it resting"
        );
        observe_progress(&mut store, 1, Some(40.0));
        assert_eq!(store[&1].quiet, 0);
        store.get_mut(&1).unwrap().quiet = QUIET_LIMIT;
        ask(&mut store, 1, "s", keys.clone(), false, m(95));
        assert_eq!(store[&1].quiet, 0);
        record(
            &mut store,
            1,
            vec![600.0, 7.0],
            vec![590.0, 8.0],
            None,
            m(96),
        )
        .unwrap();
        assert_eq!(
            store[&1].quiet, 0,
            "an answer to the button does not count toward resting"
        );

        let changed = vec!["Fears[2027-07-01]".to_owned()];
        store.get_mut(&1).unwrap().quiet = QUIET_LIMIT;
        assert_eq!(
            next_at(store.get(&1), &changed, true, m(97)),
            Some(m(97)),
            "changed terms: the estimate is not current, ask now"
        );
    }
}
