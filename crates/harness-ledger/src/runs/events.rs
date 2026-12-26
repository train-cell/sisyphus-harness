//! Run events: a state change, its event and its pending effects commit together (plan Appendix A, "Event
//! and snapshot"). The run sequence has no gaps inside a run, and the global `seq_id` is only for storage.

use super::message::{EventMessage, Kept, keep_in};
use super::{Answer, CommandKey, RunRecord, allowed, commands, is_terminal, load};
use crate::blobs;
use crate::codec::{canonical, text_of, to_json};
use crate::effects::{self, NewEffect};
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use harness_protocol::contracts_generated::run_generated::{RunEvent, RunEventType, RunState};
use harness_protocol::decode::decode;
use rusqlite::{Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

/// The content of one event, before the ledger gives it its sequence number.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EventDraft {
    /// The kind of event.
    pub event_type: RunEventType,
    /// Sanitized content. It must be an object.
    pub payload: Value,
    /// Reference to stored evidence, when the event points to some.
    pub handle: Option<String>,
    /// Groups the events that belong to one action.
    pub correlation_id: Option<String>,
}

/// One event, with an optional state change and the effects that it prepares.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunEventRequest {
    /// Who sent the event, with its command ID. Without it, a repeat is a second event.
    pub key: Option<CommandKey>,
    /// The run.
    pub run_id: String,
    /// The lease epoch the caller holds.
    pub lease_epoch: i64,
    /// The event itself.
    pub draft: EventDraft,
    /// The state that the run moves to with this event, if it moves.
    pub next_state: Option<RunState>,
    /// The state reason for the new state.
    pub state_reason: Option<String>,
    /// Effects that this event prepares. They commit with the event.
    pub effects: Vec<NewEffect>,
}

/// The answer to an event: its sequence number and the state of the run afterwards.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EventReceipt {
    /// The run.
    pub run_id: String,
    /// The sequence number that the event got.
    pub run_seq: i64,
    /// The state of the run after the event.
    pub state: RunState,
    /// The IDs of the effects that the event prepared, in the order of the request.
    pub effect_ids: Vec<String>,
    /// The handle of the message that was kept with the event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// The entry of the session that was kept with the event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_id: Option<String>,
}

/// The members of a payload with which the ledger itself tells the state and the end of a run, and what the run used. A follower believes
/// them, so an event of a worker cannot carry them.
const LEDGER_MEMBERS: [&str; 6] = [
    "state",
    "state_reason",
    "terminal_state",
    "cancel_note",
    "pruned",
    "used",
];

/// Refuses an event that says what only the ledger may say, or that asks for what an event cannot give.
fn check_request(request: &RunEventRequest) -> Result<()> {
    let rule = |path: &str, message: &str| {
        Err(LedgerError::ContractRule {
            path: path.into(),
            message: message.into(),
        })
    };
    if request.draft.event_type == RunEventType::Done {
        return rule(
            "/event_type",
            "a run is done when it ends with its receipt, not by an event",
        );
    }
    if let Some(member) = LEDGER_MEMBERS
        .iter()
        .find(|member| request.draft.payload.get(member).is_some())
    {
        return rule(
            &format!("/payload/{member}"),
            "only the ledger writes this member",
        );
    }
    match (&request.next_state, &request.state_reason) {
        (None, Some(_)) => return rule("/state_reason", "a reason belongs to a change of state"),
        (_, Some(reason)) => super::finish::validate_reason(reason)?,
        _ => {}
    }
    if request
        .effects
        .iter()
        .any(|effect| effect.approval_id.is_some())
    {
        return rule(
            "/effects",
            "an effect with an approval is prepared by consuming the approval",
        );
    }
    Ok(())
}

/// Appends one event to a run, with its state change and its effects, in one transaction. The new state and its reason
/// stand in the payload of the event, so a follower hears of the change.
pub fn append_event(ledger: &Ledger, request: &RunEventRequest) -> Result<Answer<EventReceipt>> {
    append_event_with(ledger, request, None)
}

/// The digest of a request, which its command keeps.
fn digest_of(request: &RunEventRequest, message: Option<&EventMessage>) -> Result<String> {
    let mut asked = to_json(request)?;
    if let Some(message) = message {
        asked["message"] = to_json(message)?;
    }
    Ok(super::request_digest(&asked))
}

/// The answer that this command got before, if it is a repeat. It only reads, so it works on low disk too, and before
/// the files of a message are written again.
pub fn replayed_event(
    ledger: &Ledger,
    request: &RunEventRequest,
    message: Option<&EventMessage>,
) -> Result<Option<Answer<EventReceipt>>> {
    let Some(key) = &request.key else {
        return Ok(None);
    };
    let digest = digest_of(request, message)?;
    ledger.read(|connection| commands::lookup(connection, key, "run.append_event", &digest))
}

/// The phases of a `status` that only tell: what the run and its model have said.
const TELLING: [&str; 5] = ["input", "context", "answer", "retry", "request"];

/// Whether this event waits for the drive. It does when it moves the run, prepares an effect, asks the person or takes a message out of the
/// queue, and also when it announces what comes next: the files of the project change right after `files_begin`, and the question to a
/// connected server goes out right after its `tool_start`. A tool of the class `search` can ask such a server too, and so can the next
/// call of a script after an `inside_result`: one that only reads has no event before it. So only what is known to tell what has happened
/// goes without the wait. Whatever the run does after that, a request to the model or one of the acts above, is written with the wait
/// before it is done, and takes the event along: a loss of power takes it only when nothing has come of it.
fn space_of(request: &RunEventRequest, message: Option<&EventMessage>) -> Space {
    let said = |member: &str| request.draft.payload.get(member).and_then(Value::as_str);
    let tells = match request.draft.event_type {
        RunEventType::ToolResult => true,
        RunEventType::ToolStart => said("tool_class") == Some("read"),
        RunEventType::Status => said("phase").is_some_and(|phase| TELLING.contains(&phase)),
        _ => false,
    };
    let only_tells = tells
        && request.next_state.is_none()
        && request.effects.is_empty()
        && message.is_none_or(|message| message.delivers.is_none());
    if only_tells {
        Space::Told
    } else {
        Space::Normal
    }
}

/// `append_event`, with the message that the event names. The caller has written the files of its texts.
pub fn append_event_with(
    ledger: &Ledger,
    request: &RunEventRequest,
    message: Option<&EventMessage>,
) -> Result<Answer<EventReceipt>> {
    let digest = digest_of(request, message)?;
    check_request(request)?;
    if let Some(message) = message {
        message.check(&request.draft.payload)?;
    }
    let now = ledger.now();
    if let Some(stored) = replayed_event(ledger, request, message)? {
        return Ok(stored);
    }
    ledger.write_with(space_of(request, message), |tx| {
        // The same command may have come in between the read above and this transaction.
        if let Some(key) = &request.key
            && let Some(stored) = commands::lookup(tx, key, "run.append_event", &digest)?
        {
            return Ok(stored);
        }
        let record = load(tx, &request.run_id)?;
        if record.lease_epoch != request.lease_epoch {
            return Err(LedgerError::StaleLease);
        }
        if is_terminal(record.state) {
            return Err(LedgerError::InvalidTransition {
                from: text_of(&record.state)?,
                to: "event".into(),
            });
        }
        if let Some(to) = request.next_state {
            if is_terminal(to) {
                return Err(LedgerError::ContractRule {
                    path: "/next_state".into(),
                    message: "a terminal state is set with a receipt, by finish or cancel".into(),
                });
            }
            if !allowed(record.state, to) {
                return Err(LedgerError::InvalidTransition {
                    from: text_of(&record.state)?,
                    to: text_of(&to)?,
                });
            }
            super::finish::check_reconciled(tx, &record, to)?;
        }
        if !request.effects.is_empty() {
            effects::check_may_act(request.next_state.unwrap_or(record.state))?;
        }
        let effect_ids = request
            .effects
            .iter()
            .map(|effect| effects::insert_prepared(ledger, tx, &request.run_id, effect, &now))
            .collect::<Result<Vec<_>>>()?;
        let mut draft = request.draft.clone();
        if let (Some(to), Some(payload)) = (request.next_state, draft.payload.as_object_mut()) {
            payload.insert("state".into(), text_of(&to)?.into());
            if let Some(reason) = &request.state_reason {
                payload.insert("state_reason".into(), reason.as_str().into());
            }
        }
        let kept = match (message, draft.payload.as_object_mut()) {
            (Some(message), Some(payload)) => keep_in(ledger, tx, &record, message, payload)?,
            _ => Kept::default(),
        };
        let command_id = request.key.as_ref().map(|key| key.command_id.as_str());
        let run_seq = insert_event(tx, &record, &draft, command_id, &now)?;
        let state = match request.next_state {
            Some(to) => {
                tx.execute(
                    "UPDATE runs SET state = ?2, state_reason = ?3 WHERE run_id = ?1",
                    params![request.run_id, text_of(&to)?, request.state_reason],
                )?;
                to
            }
            None => record.state,
        };
        let receipt = EventReceipt {
            run_id: request.run_id.clone(),
            run_seq,
            state,
            effect_ids,
            message: kept.message,
            entry_id: kept.entry_id,
        };
        if let Some(key) = &request.key {
            commands::store(tx, key, "run.append_event", &digest, &receipt, &now)?;
        }
        Ok(commands::fresh(receipt))
    })
}

/// Writes the event of a state change that has no event of its own: a `status` event that tells the state, and the
/// reason when there is one. The caller holds the transaction in which it has changed the state, so that a follower
/// hears of every change and of nothing else (plan Appendix A, "Event and snapshot").
pub(crate) fn insert_state_event(
    transaction: &Transaction<'_>,
    run_id: &str,
    command_id: Option<&str>,
    now: &str,
) -> Result<()> {
    let record = load(transaction, run_id)?;
    let mut payload = json!({ "state": text_of(&record.state)? });
    if let Some(reason) = &record.state_reason {
        payload["state_reason"] = json!(reason);
    }
    let draft = EventDraft {
        event_type: RunEventType::Status,
        payload,
        handle: None,
        correlation_id: None,
    };
    insert_event(transaction, &record, &draft, command_id, now)?;
    Ok(())
}

/// Writes one event row for a run and advances its sequence number. The caller holds the transaction.
pub(crate) fn insert_event(
    transaction: &Transaction<'_>,
    record: &RunRecord,
    draft: &EventDraft,
    command_id: Option<&str>,
    now: &str,
) -> Result<i64> {
    let run_seq = record.last_seq + 1;
    let event = event_value(record, draft, run_seq, command_id, now)?;
    let typed: RunEvent = decode(&event)?;
    transaction.execute(
        "INSERT INTO stream_events (session_id, run_id, run_seq, ts_utc, event_type, payload_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            record.session_id,
            record.run_id,
            run_seq,
            now,
            text_of(&typed.event_type)?,
            canonical(&event),
        ],
    )?;
    transaction.execute(
        "UPDATE runs SET last_seq = ?2, updated_at = ?3 WHERE run_id = ?1",
        params![record.run_id, run_seq, now],
    )?;
    blobs::refer_in(transaction, "run", &record.run_id, [&event])?;
    Ok(run_seq)
}

/// The JSON of one run event, as the protocol defines it. Optional fields are absent, never null.
fn event_value(
    record: &RunRecord,
    draft: &EventDraft,
    run_seq: i64,
    command_id: Option<&str>,
    now: &str,
) -> Result<Value> {
    let mut event = Map::new();
    event.insert("schema_version".into(), json!("1.0.0"));
    event.insert("run_id".into(), json!(record.run_id));
    event.insert("session_id".into(), json!(record.session_id));
    event.insert("run_seq".into(), json!(run_seq));
    if let Some(command) = command_id {
        event.insert("command_id".into(), json!(command));
    }
    if let Some(correlation) = &draft.correlation_id {
        event.insert("correlation_id".into(), json!(correlation));
    }
    event.insert("ts_utc".into(), json!(now));
    event.insert("event_type".into(), to_json(&draft.event_type)?);
    event.insert("payload".into(), draft.payload.clone());
    if let Some(handle) = &draft.handle {
        event.insert("handle".into(), json!(handle));
    }
    Ok(Value::Object(event))
}

/// Events of a run after a sequence number, in order. A reconnecting client asks from its cursor.
pub fn events_after(
    ledger: &Ledger,
    run_id: &str,
    after_seq: i64,
    limit: u32,
) -> Result<Vec<RunEvent>> {
    crate::stream::replay(ledger, run_id, after_seq, limit)
}

#[cfg(test)]
mod tests {
    use super::{EventDraft, EventMessage, RunEventRequest, append_event_with};
    use crate::clock::FixedClock;
    use crate::effects::NewEffect;
    use crate::ids::FixedIds;
    use crate::ledger::Ledger;
    use crate::outbox;
    use crate::runs::{CommandKey, SubmitRun, submit};
    use crate::sessions::{NewSession, create};
    use harness_protocol::contracts_generated::run_generated::{
        RunEventType, RunMode, RunState, Surface, TaskContract,
    };
    use harness_protocol::decode::decode;
    use serde_json::{Value, json};
    use std::sync::Arc;

    fn contract() -> TaskContract {
        let value = json!({
            "run_id": "run-1", "session_id": "s-1", "base_revision": null, "contract_revision": 1, "goal": "Διόρθωσε το",
            "project": { "project_id": "p-1", "root": "/srv/p-1", "display_name": "One" },
            "acceptance_checks": [
                { "check_id": "tests", "kind": "command", "description": "a check", "target": "make test", "required": true }
            ],
            "mode": "ask", "editable_scope": ["."], "tool_classes": ["read"],
            "privacy": { "local_only": true, "allowed_providers": [] },
            "caps": {},
        });
        decode(&value).unwrap()
    }

    /// A run that works, in a ledger that waits for the drive like the one of a release.
    fn at_work() -> (tempfile::TempDir, Ledger) {
        let folder = tempfile::tempdir().unwrap();
        let clock = Arc::new(FixedClock::new(1_798_048_800_000));
        let path = folder.path().join("state").join("ledger.sqlite");
        let mut ledger = Ledger::open(&path, clock, Arc::new(FixedIds::new())).unwrap();
        ledger.wait_like_a_release();
        let session = NewSession {
            session_id: Some("s-1".into()),
            surface: Surface::Tui,
            mode: RunMode::Ask,
            model_profile: "p".into(),
            project_id: Some("p-1".into()),
            repo_root: None,
            worktree_path: None,
            git_branch: None,
        };
        create(&ledger, &session).unwrap();
        let asked = SubmitRun {
            key: CommandKey {
                principal: "owner".into(),
                command_id: "c-1".into(),
            },
            contract: contract(),
            parent_run_id: None,
        };
        submit(&ledger, asked).unwrap();
        assert!(ledger.has_waited(), "a new run");
        (folder, ledger)
    }

    fn event(event_type: RunEventType) -> RunEventRequest {
        let payload = match event_type {
            RunEventType::Status => json!({ "phase": "answer", "turn": 1 }),
            RunEventType::ToolStart => json!({ "tool_class": "read", "turn": 1 }),
            _ => json!({ "turn": 1 }),
        };
        with_payload(event_type, payload)
    }

    fn with_payload(event_type: RunEventType, payload: Value) -> RunEventRequest {
        RunEventRequest {
            key: None,
            run_id: "run-1".into(),
            lease_epoch: 0,
            draft: EventDraft {
                event_type,
                payload,
                handle: None,
                correlation_id: None,
            },
            next_state: None,
            state_reason: None,
            effects: vec![],
        }
    }

    /// The four events of a turn that only reads would each wait some milliseconds for the drive, though the limits of the next request
    /// are taken after them, and that waits.
    #[test]
    fn an_event_waits_for_the_drive_when_something_comes_of_it() {
        let (_folder, ledger) = at_work();
        let waits = |request: &RunEventRequest, message: Option<&EventMessage>| {
            append_event_with(&ledger, request, message).unwrap();
            ledger.has_waited()
        };
        let running = RunEventRequest {
            next_state: Some(RunState::Queued),
            ..event(RunEventType::Status)
        };
        assert!(waits(&running, None), "a new state");
        for told in [
            RunEventType::Status,
            RunEventType::ToolStart,
            RunEventType::ToolResult,
        ] {
            assert!(!waits(&event(told), None), "{told:?}");
        }
        assert!(
            waits(&event(RunEventType::ApprovalNeeded), None),
            "a question to the person"
        );

        let state = RunEventRequest {
            next_state: Some(RunState::Running),
            ..event(RunEventType::Status)
        };
        assert!(waits(&state, None), "the state in which it may act");
        let effect = NewEffect {
            kind: "file_write".into(),
            target: "a.txt".into(),
            before_sha256: None,
            after_sha256: None,
            approval_id: None,
        };
        let acts = RunEventRequest {
            effects: vec![effect],
            ..event(RunEventType::ToolStart)
        };
        assert!(waits(&acts, None), "a call that changes something");

        let row = outbox::enqueue(
            &ledger,
            &outbox::session_target("s-1"),
            "k-1",
            &json!({ "text": "ναι" }),
            &ledger.now(),
        )
        .unwrap()
        .0;
        let mut message = EventMessage {
            project_id: "p-1".into(),
            content: Some("{}".into()),
            entry: None,
            delivers: Some(row.outbox_id),
        };
        assert!(
            waits(&event(RunEventType::Status), Some(&message)),
            "a message that was waiting"
        );
        message.delivers = None;
        assert!(
            !waits(&event(RunEventType::Status), Some(&message)),
            "a message of the run itself"
        );
    }
    /// The files of the project change right after `files_begin`, and no write with the wait stands between them: a rewind, a join and an
    /// `edit` would lose what the files were before. So a `status` waits, unless it is known as one that only tells.
    #[test]
    fn a_status_that_announces_something_waits_for_the_drive() {
        let (_folder, ledger) = at_work();
        let waits = |payload: Value| {
            let request = with_payload(RunEventType::Status, payload);
            append_event_with(&ledger, &request, None).unwrap();
            ledger.has_waited()
        };
        for phase in ["input", "context", "answer", "retry", "request"] {
            assert!(!waits(json!({ "phase": phase })), "{phase}");
        }
        // The next call of a script can ask a connected server that only reads, and no other write stands between.
        for phase in [
            "files_begin",
            "inside_result",
            "board",
            "external",
            "of_later",
            "",
        ] {
            assert!(waits(json!({ "phase": phase })), "{phase}");
        }
        assert!(waits(json!({ "note": "without a phase" })));
        assert!(waits(json!({ "phase": ["answer"] })));
    }

    /// The question to a server that somebody has connected leaves the computer right after this event, also when the tool only reads there.
    #[test]
    fn the_start_of_a_call_that_can_leave_the_computer_waits_for_the_drive() {
        let (_folder, ledger) = at_work();
        let waits = |payload: Value| {
            let request = with_payload(RunEventType::ToolStart, payload);
            append_event_with(&ledger, &request, None).unwrap();
            ledger.has_waited()
        };
        assert!(!waits(json!({ "tool_class": "read" })), "a file");
        for away in ["mcp", "search", "network", "browser", "agent", "of_later"] {
            assert!(waits(json!({ "tool_class": away })), "{away}");
        }
        assert!(waits(json!({ "tool": "says no class" })));
    }
}
