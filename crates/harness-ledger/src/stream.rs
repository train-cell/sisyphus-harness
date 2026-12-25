//! The replayable stream of run events, its coalesced token frames and its pruning (plan Appendix A,
//! "Storage limits" and "Retention").

use crate::codec::from_stored;
use crate::error::{LedgerError, Result};
use crate::ledger::{Ledger, Space};
use crate::runs::{Answer, EventDraft, RunRecord, insert_event, is_terminal, load};
use harness_protocol::contracts_generated::run_generated::{RunEvent, RunEventType};
use rusqlite::Transaction;
use rusqlite::params;
use serde_json::json;

/// Longest token frame, in Unicode code points. Token text is grouped up to this size, so that one
/// row never holds a single token.
pub const FRAME_CODE_POINTS: usize = 64;

/// Events of a run after `after_seq`, at most `limit`, in run order.
pub fn replay(ledger: &Ledger, run_id: &str, after_seq: i64, limit: u32) -> Result<Vec<RunEvent>> {
    ledger.read(|connection| events_on(connection, run_id, after_seq, limit))
}

/// What a reader of one run sees at one committed point, all read under the ledger lock in one go:
/// the run record of that commit (its `last_seq` is the committed high-water mark), the events after the
/// reader's cursor in run order, and whether they follow the cursor without a gap.
///
/// `contiguous` is false when a row between the cursor and the high-water mark is missing, or when the
/// cursor is ahead of the high-water mark. Such a reader cannot catch up from rows alone and must start
/// again from `record`.
pub struct Feed {
    pub record: RunRecord,
    pub events: Vec<RunEvent>,
    pub contiguous: bool,
}

/// The feed of a run after `after_seq`, at most `limit` events. See [`Feed`].
pub fn feed(ledger: &Ledger, run_id: &str, after_seq: i64, limit: u32) -> Result<Feed> {
    ledger.read(|connection| {
        let record = load(connection, run_id)?;
        let events = events_on(connection, run_id, after_seq, limit)?;
        let contiguous =
            after_seq <= record.last_seq && follows(after_seq, &events, record.last_seq);
        Ok(Feed {
            record,
            events,
            contiguous,
        })
    })
}

fn events_on(
    connection: &rusqlite::Connection,
    run_id: &str,
    after_seq: i64,
    limit: u32,
) -> Result<Vec<RunEvent>> {
    let mut statement = connection.prepare(
        "SELECT payload_json FROM stream_events WHERE run_id = ?1 AND run_seq > ?2
         ORDER BY run_seq LIMIT ?3",
    )?;
    let rows = statement.query_map(params![run_id, after_seq, i64::from(limit)], |row| {
        row.get::<_, String>(0)
    })?;
    let mut events = Vec::new();
    for text in rows {
        events.push(from_stored::<RunEvent>(&text?)?);
    }
    Ok(events)
}

/// True when `events`, the rows after `after_seq`, run on one by one without a missing sequence number.
/// With no rows, the cursor must already be at the high-water mark.
fn follows(after_seq: i64, events: &[RunEvent], head: i64) -> bool {
    if events.is_empty() {
        return head <= after_seq;
    }
    events
        .iter()
        .enumerate()
        .all(|(index, event)| event.run_seq == after_seq + 1 + index as i64)
}

/// Adds token text to a run as frames of at most 64 code points, each one event with its own sequence
/// number. Diagnostics are the first to go: on low disk nothing is written and the answer is 0 frames.
pub fn append_text(
    ledger: &Ledger,
    run_id: &str,
    lease_epoch: i64,
    text: &str,
) -> Result<Answer<usize>> {
    // Token frames are shed on low disk, before the write that would be refused (decision 0002, "Low disk").
    if ledger.disk_is_low()? {
        return Ok(Answer {
            value: 0,
            replayed: false,
        });
    }
    ledger.write_with(Space::Diagnostic, |tx| {
        append_text_in(ledger, tx, run_id, lease_epoch, text)
    })
}

pub fn append_text_in(
    ledger: &Ledger,
    tx: &Transaction<'_>,
    run_id: &str,
    lease_epoch: i64,
    text: &str,
) -> Result<Answer<usize>> {
    let frames = frames_of(text);
    let now = ledger.now();
    let record: RunRecord = load(tx, run_id)?;
    if record.lease_epoch != lease_epoch {
        return Err(LedgerError::StaleLease);
    }
    if is_terminal(record.state) {
        return Err(LedgerError::InvalidTransition {
            from: crate::codec::text_of(&record.state)?,
            to: "token_delta".into(),
        });
    }
    let mut written = 0;
    for frame in &frames {
        let draft = EventDraft {
            event_type: RunEventType::TokenDelta,
            payload: json!({ "text": frame }),
            handle: None,
            correlation_id: None,
        };
        // Reload each time: the sequence number moves with every frame.
        let current = load(tx, run_id)?;
        insert_event(tx, &current, &draft, None, &now)?;
        written += 1;
    }
    Ok(crate::runs::fresh(written))
}

/// Splits text into frames of at most `FRAME_CODE_POINTS` code points. A letter is one code point, so
/// Greek text is never cut inside a character.
#[must_use]
pub fn frames_of(text: &str) -> Vec<String> {
    let characters: Vec<char> = text.chars().collect();
    characters
        .chunks(FRAME_CODE_POINTS)
        .map(|chunk| chunk.iter().collect())
        .collect()
}

/// Removes the text of token frames of finished runs that are older than `before_utc`. The rows stay, so
/// the sequence of each run has no gaps; only the text goes. Control events are never touched.
pub fn prune_frames(ledger: &Ledger, before_utc: &str) -> Result<usize> {
    ledger.write(|tx| prune_frames_in(tx, before_utc))
}

pub fn prune_frames_in(tx: &Transaction<'_>, before_utc: &str) -> Result<usize> {
    let mut statement = tx.prepare(
        "SELECT seq_id, payload_json FROM stream_events
         WHERE event_type = 'token_delta' AND ts_utc < ?1
           AND run_id IN (SELECT run_id FROM runs WHERE state IN
             ('succeeded', 'failed', 'cancelled', 'budget_exhausted'))
           AND payload_json NOT LIKE '%\"pruned\":true%'",
    )?;
    let rows: Vec<(i64, String)> = statement
        .query_map([before_utc], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    drop(statement);
    let mut pruned = 0;
    for (seq_id, text) in rows {
        let mut event: serde_json::Value = crate::codec::parse_stored(&text)?;
        event["payload"] = json!({ "pruned": true });
        tx.execute(
            "UPDATE stream_events SET payload_json = ?2 WHERE seq_id = ?1",
            params![seq_id, crate::codec::canonical(&event)],
        )?;
        pruned += 1;
    }
    Ok(pruned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_keep_greek_letters_whole_and_stay_under_the_limit() {
        let text: String = "αβγδεζηθικλμνξοπρστυφχψω".repeat(10);
        let frames = frames_of(&text);
        assert_eq!(frames.len(), 4);
        assert!(
            frames
                .iter()
                .all(|frame| frame.chars().count() <= FRAME_CODE_POINTS)
        );
        assert_eq!(frames.concat(), text);
    }

    #[test]
    fn empty_text_makes_no_frame() {
        assert!(frames_of("").is_empty());
    }
}
