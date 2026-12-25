//! What the ledger itself knows about the case that a change is for (plan §10.1 step 2, §10.5 "Correctness and safety need no payback").
//!
//! What makes a result wrong or unsafe does not have to pay for itself. So the reason for that cannot be a word of whoever proposes the
//! change. The tasks that went wrong stand in the telemetry, and the name of a case is a digest of what they have in common. Here the case is
//! made of them once more, as `python/harness_evolve/observe/cases.py` makes it. Only one that comes out under the same name is known.
//!
//! No case of today is one of safety, so the only reason that is given is `correctness`.

use crate::error::Result;
use crate::migrate::sha256_hex;
use crate::observe::stored;
use rusqlite::Connection;
use serde_json::Value;
use std::collections::BTreeMap;

pub const CORRECTNESS: &str = "correctness";
/// The form of the facts that the observer writes down about a task (`python/harness_evolve/observe/observer.py`).
const FORM: i64 = 1;

/// A model that runs into a limit has only worked for nothing, a missing ability is no wrong result, and nobody can do anything about a cause
/// that is not known.
const NOT_WRONG: [&str; 3] = ["model_limit", "capability_gap", "unknown"];
/// The learning was not sure that it was a correction (`packages/runtime/src/learning/learned.ts`).
const UNCLEAR: &str = "unclear_correction";

/// Why a change for this case need not pay for itself, as far as the ledger knows it. `None`: no stored case says so.
pub fn exemption_on(
    connection: &Connection,
    cluster_id: &str,
    artifact_id: &str,
) -> Result<Option<&'static str>> {
    let is_known = is_taught_on(connection, cluster_id, artifact_id)?
        || is_failure_on(connection, cluster_id)?;
    Ok(is_known.then_some(CORRECTNESS))
}

/// Whether a person has taught what this case stands for, and the learning has written it into this part. Its case is called after the test of
/// the lesson and the place, which is the part in the project of the person (`python/harness_evolve/propose/learned.py`). Another ending is no
/// case: whoever could choose it would have a new case, with trials of its own, as often as they like.
pub fn is_taught_on(connection: &Connection, cluster_id: &str, artifact_id: &str) -> Result<bool> {
    let cluster_id = cluster_id.to_ascii_lowercase();
    let Some((test_id, place)) = cluster_id.rsplit_once('-') else {
        return Ok(false);
    };
    if !test_id.starts_with("lesson-") {
        return Ok(false);
    }
    // A hard task writes a skill too, and its event is no correction: no person has said anything there.
    let mut statement = connection.prepare_cached(
        "SELECT artifact_versions_json, metadata_json, project_id FROM telemetry_events
         WHERE event_kind = 'user_correction' AND origin_id = 'user'",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let (parts, facts) = (stored::json(row, 0), stored::json(row, 1));
        let Some(project_id) = stored::text(row, 2).filter(|_| facts["test_id"] == test_id) else {
            continue;
        };
        let is_here = |part: &String| {
            part.eq_ignore_ascii_case(artifact_id) && place_of(part, &project_id) == place
        };
        if parts
            .as_object()
            .is_some_and(|parts| parts.keys().any(is_here))
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// `case_of` in `python/harness_evolve/propose/learned.py`.
fn place_of(artifact_id: &str, project_id: &str) -> String {
    let mut place = sha256_hex(&format!("{artifact_id}\n{project_id}"));
    place.truncate(12);
    place
}

/// How a task has ended, as the observer has written it down.
struct Task {
    has_failed: bool,
    cause: Option<String>,
    at: Option<String>,
    model_id: String,
    project_type: Option<String>,
    language: Option<String>,
    seq: i64,
    conversation: String,
    request_of: String,
    ended_utc: String,
    compactions: i64,
}

fn is_failure_on(connection: &Connection, cluster_id: &str) -> Result<bool> {
    let cluster_id = cluster_id.to_ascii_lowercase();
    if !cluster_id.starts_with("case-") {
        return Ok(false);
    }
    let (mut tasks, corrections) = tasks_on(connection)?;
    lose(&mut tasks, &corrections);
    let mine: Vec<&Task> = tasks
        .values()
        .filter(|task| case_of(task).is_some_and(|name| name == cluster_id))
        .collect();
    // Two of them that share neither the conversation nor the request. Tasks of which each two share something all share the same one.
    let Some(first) = mine.first() else {
        return Ok(false);
    };
    let is_one_talk = mine
        .iter()
        .all(|one| one.conversation == first.conversation);
    let is_one_request = mine.iter().all(|one| one.request_of == first.request_of);
    Ok(!is_one_talk && !is_one_request)
}

/// The name of the case that a task belongs to. `None` when nothing was wrong with it, or nothing that a change could cure.
fn case_of(task: &Task) -> Option<String> {
    let cause = task.cause.as_deref()?;
    if !task.has_failed || NOT_WRONG.contains(&cause) {
        return None;
    }
    let key = [
        Some("failure"),
        Some(cause),
        task.at.as_deref(),
        Some(&task.model_id),
        task.project_type.as_deref(),
        task.language.as_deref(),
    ];
    let words: Vec<String> = key
        .iter()
        .map(|word| serde_json::json!(word).to_string())
        .collect();
    let digest = sha256_hex(&format!("[{}]", words.join(", ")));
    Some(format!("case-{}", &digest[..32]))
}

/// A conversation, and the moment at which its person has corrected something in it.
type Correction = (String, String);

/// Every task of real work once, with its last run, and what persons have corrected. An event that does not read says nothing.
fn tasks_on(connection: &Connection) -> Result<(BTreeMap<String, Task>, Vec<Correction>)> {
    let mut statement = connection.prepare_cached(
        "SELECT event_kind, failure_class, model_id, session_hash, ts_utc, metadata_json FROM telemetry_events
         WHERE event_kind IN ('task_done', 'task_fail', 'user_correction') AND origin_id IN ('user', 'cron_run')",
    )?;
    let mut rows = statement.query([])?;
    let mut tasks: BTreeMap<String, Task> = BTreeMap::new();
    let mut corrections = Vec::new();
    while let Some(row) = rows.next()? {
        let facts = stored::json(row, 5);
        let cause = stored::text(row, 1);
        let Some(conversation) = stored::text(row, 3) else {
            continue;
        };
        let kind = stored::text(row, 0).unwrap_or_default();
        if kind == "user_correction" {
            let is_clear = facts["way"] == "correction" && cause.as_deref() != Some(UNCLEAR);
            corrections.extend(
                stored::text(row, 4)
                    .filter(|_| is_clear)
                    .map(|said| (conversation, said)),
            );
            continue;
        }
        let Some(model_id) = stored::text(row, 2) else {
            continue;
        };
        let Some((task_id, task)) =
            task_in(&facts, kind == "task_fail", cause, model_id, conversation)
        else {
            continue;
        };
        // Another model can have taken it over after a first look.
        if tasks.get(&task_id).is_none_or(|known| known.seq < task.seq) {
            tasks.insert(task_id, task);
        }
    }
    Ok((tasks, corrections))
}

fn task_in(
    facts: &Value,
    has_failed: bool,
    cause: Option<String>,
    model_id: String,
    conversation: String,
) -> Option<(String, Task)> {
    if facts["form"] != FORM {
        return None;
    }
    let must = |name: &str| facts[name].as_str().map(str::to_owned);
    let may = |name: &str| match facts.get(name) {
        None | Some(Value::Null) => Some(None),
        Some(value) => value.as_str().map(|text| Some(text.to_owned())),
    };
    let task = Task {
        has_failed,
        cause,
        at: may("at")?,
        model_id,
        project_type: may("project_type")?,
        language: may("language")?,
        seq: facts["seq"].as_i64()?,
        conversation,
        request_of: must("request_of")?,
        ended_utc: must("ended_utc")?,
        compactions: facts.get("compactions").map_or(Some(0), Value::as_i64)?,
    };
    Some((must("task_id")?, task))
}

/// A task that ended well, and that the person has corrected after the conversation was made shorter, has lost something there.
fn lose(tasks: &mut BTreeMap<String, Task>, corrections: &[Correction]) {
    for (conversation, said_utc) in corrections {
        let mut talk: Vec<&mut Task> = tasks
            .values_mut()
            .filter(|task| task.conversation == *conversation && task.ended_utc <= *said_utc)
            .collect();
        talk.sort_by_key(|task| task.seq);
        // The last one is the task in which the person has said it.
        talk.pop();
        let was_shorter = talk.iter().any(|task| task.compactions != 0);
        if let Some(task) = talk.pop().filter(|task| was_shorter && !task.has_failed) {
            task.has_failed = true;
            task.cause = Some("context_loss".to_owned());
            task.at = Some("correction".to_owned());
        }
    }
}
