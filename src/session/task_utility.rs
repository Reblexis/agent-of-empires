//! Refresh requests and estimates of a task's utility. Contract: docs/guides/task-utility.md.

use std::collections::BTreeMap;
use std::path::Path;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const FILE: &str = "task-utility.json";
pub const REFRESH_EVERY: Duration = Duration::hours(12);
pub const REQUEST_WAITS: Duration = Duration::hours(1);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Asked {
    pub at: DateTime<Utc>,
    pub session: String,
    pub terms: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Estimate {
    pub at: DateTime<Utc>,
    pub session: Option<String>,
    pub terms: Vec<String>,
    pub stop: Vec<f64>,
    pub finish: Vec<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    #[serde(default)]
    pub asked: Option<Asked>,
    #[serde(default)]
    pub estimate: Option<Estimate>,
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
        "Utility refresh for task #{task}. Its terms, in order:\n{}\nFor each term give your best estimate of the market's value at its date if work on the task stops now, and if the task is finished. Start from each market's price{priced}. Then record them in this order: aoe utility estimate {task} --stop <v1,v2,...> --finish <v1,v2,...>",
        lines.join("\n")
    ))
}

pub fn ask(
    store: &mut Store,
    task: u64,
    session: &str,
    terms: Vec<String>,
    now: DateTime<Utc>,
) -> Asked {
    let asked = Asked {
        at: now,
        session: session.to_owned(),
        terms,
    };
    store.entry(task).or_default().asked = Some(asked.clone());
    asked
}

/// Record an answer to the latest request for `task`.
pub fn record(
    store: &mut Store,
    task: u64,
    stop: Vec<f64>,
    finish: Vec<f64>,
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
    entry.estimate = Some(Estimate {
        at: now,
        session,
        terms: asked.terms.clone(),
        stop,
        finish,
    });
    Ok(())
}

/// When the next refresh is due for a task whose current terms are `terms`.
pub fn next_at(entry: Option<&Entry>, terms: &[String], now: DateTime<Utc>) -> DateTime<Utc> {
    let estimate = entry
        .and_then(|e| e.estimate.as_ref())
        .filter(|e| e.terms == terms);
    let due = estimate.map_or(now, |e| e.at + REFRESH_EVERY);
    let waiting = entry
        .and_then(|e| e.asked.as_ref())
        .filter(|a| estimate.is_none_or(|e| a.at > e.at))
        .map(|a| a.at + REQUEST_WAITS);
    match waiting {
        Some(until) if until > due => until,
        _ => due,
    }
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
        for part in [
            "1. 90 × (1000 − Fears[2027-01-01])",
            "2. w × feedglade-3:Activated accounts, last 30 days[2027-01-01]",
            "proposal #638",
            "aoe utility estimate 2330 --stop",
        ] {
            assert!(message.contains(part), "{part:?} in {message}");
        }
        assert_eq!(term_keys(&json!({"terms": [{"metric": "Fears"}]})), None);
    }

    #[test]
    fn an_estimate_answers_the_latest_request_only_with_one_value_per_term() {
        let mut store = Store::new();
        let keys = term_keys(&utility()).unwrap();
        assert!(
            record(
                &mut store,
                2330,
                vec![1.0, 2.0],
                vec![1.0, 2.0],
                None,
                at(0)
            )
            .is_err()
        );
        ask(&mut store, 2330, "abcd1234", keys.clone(), at(0));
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
    }

    // Viktor, 6 Dec 2026: "last refreshhed time shown there and then also next refresh time when happens".
    #[test]
    fn next_refresh_is_twelve_hours_after_the_estimate_and_a_waiting_request_holds_it_an_hour() {
        let keys = term_keys(&utility()).unwrap();
        let estimate = |h| Estimate {
            at: at(h),
            session: None,
            terms: keys.clone(),
            stop: vec![],
            finish: vec![],
        };
        let asked = |h| Asked {
            at: at(h),
            session: "s".into(),
            terms: keys.clone(),
        };
        let cases = [
            (None, at(5), at(5)),
            (
                Some(Entry {
                    asked: Some(asked(0)),
                    estimate: None,
                }),
                at(0),
                at(1),
            ),
            (
                Some(Entry {
                    asked: Some(asked(0)),
                    estimate: Some(estimate(0)),
                }),
                at(3),
                at(12),
            ),
            (
                Some(Entry {
                    asked: Some(asked(12)),
                    estimate: Some(estimate(0)),
                }),
                at(12),
                at(13),
            ),
        ];
        for (entry, now, want) in cases {
            assert_eq!(next_at(entry.as_ref(), &keys, now), want, "{entry:?}");
        }
        let changed = vec!["Fears[2027-07-01]".to_owned()];
        let entry = Entry {
            asked: Some(asked(0)),
            estimate: Some(estimate(0)),
        };
        assert_eq!(
            next_at(Some(&entry), &changed, at(3)),
            at(3),
            "an estimate for other terms is not current"
        );
    }
}
