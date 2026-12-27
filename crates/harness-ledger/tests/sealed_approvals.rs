//! The rows behind the approvals of `harness-trust`: kept exactly as sealed, changed only by whoever saw the last state, used
//! together with their effect, and ended when the ledger comes back from a backup.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{START_MS, fresh_clocked, open_at, runs as run_help, seed_session_on};
use harness_ledger::effects::{self, NewEffect};
use harness_ledger::sealed_approvals::{self as sealed, Row, Use};
use harness_ledger::{Ledger, LedgerError, Space, approvals, runs};
use harness_protocol::contracts_generated::eval_generated::ApprovalStatus;
use harness_protocol::contracts_generated::run_generated::EffectState;
use rusqlite::Connection;
use serde_json::json;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

/// A record as `harness-trust` writes it, with a time form that the ledger itself does not use.
fn record(id: &str, run: Option<&str>) -> Row {
    let mut value = json!({
        "approval_id": id, "session_id": run_help::SESSION, "project_id": "project-one", "kind": "tool_exec",
        "summary": "Τρέχει μια εντολή", "payload": {"command": "make δοκιμή", "z": 1, "a": 1.5},
        "payload_sha256": "0".repeat(64), "principal": "owner", "target": "shell", "scopes": ["src"],
        "policy_version": "1.0.0", "nonce": format!("{id}{}", "0".repeat(32)), "receipt_mac": "a".repeat(64),
        "expires_at_utc": "2026-12-23T19:00:00.5Z", "status": "pending", "decision_revision": 0,
        "issuer": {"kind": "worker", "id": "w1"}, "created_at": "2026-12-23T18:00:00Z",
    });
    if let Some(run) = run {
        value["run_id"] = json!(run);
    }
    Row {
        record: serde_json::from_value(value).unwrap(),
        bound: Some(json!({"owner_devices": ["dev-one"], "answered_by": null})),
    }
}

fn after(row: &Row, status: ApprovalStatus, seal: char) -> Row {
    let mut next = row.clone();
    next.record.status = status;
    next.record.decision_revision += 1;
    next.record.receipt_mac.0 = seal.to_string().repeat(64);
    let by = json!({"kind": "device", "id": "dev-one"});
    next.bound = Some(json!({"owner_devices": ["dev-one"], "answered_by": by}));
    next
}

fn used(row: &Row) -> Row {
    let mut next = after(row, ApprovalStatus::Approved, 'c');
    next.record.consumed_at_utc = Some(row.record.created_at.clone());
    next
}

fn effect() -> NewEffect {
    NewEffect {
        kind: "tool_exec".into(),
        target: "shell".into(),
        before_sha256: None,
        after_sha256: None,
        approval_id: None,
    }
}

fn world() -> (
    common::Home,
    Ledger,
    std::sync::Arc<harness_ledger::FixedClock>,
) {
    let (home, ledger, clock) = fresh_clocked();
    seed_session_on(&ledger, run_help::SESSION);
    run_help::submit_goal(&ledger, "c1", "Τρέξε τα tests").unwrap();
    (home, ledger, clock)
}

#[test]
fn a_record_comes_back_exactly_as_it_was_sealed() {
    let (_home, ledger, _clock) = world();
    let one = record("apr-one", Some(run_help::RUN));
    sealed::insert(&ledger, &one).unwrap();
    assert_eq!(sealed::load(&ledger, "apr-one").unwrap().unwrap().row, one);
    assert_eq!(
        sealed::open(&ledger).unwrap().good,
        std::slice::from_ref(&one)
    );
    assert!(sealed::load(&ledger, "apr-two").unwrap().is_none());
    // The table of Appendix A says the same, in the time form of the ledger.
    let row = approvals::get(&ledger, "apr-one").unwrap();
    assert_eq!(row.expires_at_utc, "2026-12-23T19:00:00.500Z");
    assert_eq!(row.summary, one.record.summary);
}

/// A row from before there was a list of devices has nothing beside its record, and it comes back like that.
#[test]
fn a_record_with_the_first_seal_has_nothing_beside_it() {
    let (_home, ledger, _clock) = world();
    let mut old = record("apr-old", Some(run_help::RUN));
    old.bound = None;
    sealed::insert(&ledger, &old).unwrap();
    let stored = sealed::load(&ledger, "apr-old").unwrap().unwrap();
    assert_eq!(stored.row, old);
    let yes = after(&old, ApprovalStatus::Approved, 'b');
    assert!(sealed::swap(&ledger, &old, &yes, None).unwrap());
    let stored = sealed::load(&ledger, "apr-old").unwrap().unwrap();
    assert_eq!(stored.row, yes);
}

#[test]
fn a_row_that_is_no_record_any_more_does_not_hide_the_others() {
    let (home, ledger, _clock) = world();
    let rows = ["apr-one", "apr-two", "apr-three"].map(|id| record(id, Some(run_help::RUN)));
    for row in &rows {
        sealed::insert(&ledger, row).unwrap();
    }
    let raw = Connection::open(home.ledger_path()).unwrap();
    for sql in [
        "UPDATE sealed_approvals SET record_json = '{}' WHERE approval_id = 'apr-one'",
        "UPDATE sealed_approvals SET bound_json = '{' WHERE approval_id = 'apr-two'",
    ] {
        assert_eq!(raw.execute(sql, []).unwrap(), 1);
    }
    let lists = [
        sealed::open(&ledger).unwrap(),
        sealed::of_run(&ledger, run_help::RUN).unwrap(),
    ];
    for found in lists {
        assert_eq!(found.good, std::slice::from_ref(&rows[2]));
        let mut unreadable = found.unreadable;
        unreadable.sort();
        assert_eq!(unreadable, ["apr-one", "apr-two"]);
    }
    let error = sealed::load(&ledger, "apr-one").unwrap_err();
    assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
}

#[test]
fn a_run_shows_what_was_asked_in_it_also_when_it_is_over() {
    let (_home, ledger, clock) = world();
    let [one, two, free] = [
        record("apr-one", Some(run_help::RUN)),
        record("apr-two", Some(run_help::RUN)),
        record("apr-free", None),
    ];
    for row in [&one, &two, &free] {
        sealed::insert(&ledger, row).unwrap();
    }
    let denied = after(&one, ApprovalStatus::Denied, 'b');
    assert!(sealed::swap(&ledger, &one, &denied, None).unwrap());
    let of_run = || sealed::of_run(&ledger, run_help::RUN).unwrap().good;
    assert_eq!(of_run(), [denied.clone(), two]);
    assert!(sealed::of_run(&ledger, "run-none").unwrap().good.is_empty());
    // The question that nobody answered in time was ended by the ledger.
    clock.advance(3_600_500);
    approvals::expire_due(&ledger).unwrap();
    assert_eq!(of_run(), [denied]);
}

#[test]
fn a_number_or_a_nonce_is_taken_for_ever() {
    let (_home, ledger, _clock) = world();
    let one = record("apr-one", None);
    sealed::insert(&ledger, &one).unwrap();
    let denied = after(&one, ApprovalStatus::Denied, 'b');
    assert!(sealed::swap(&ledger, &one, &denied, None).unwrap());
    let mut same_nonce = record("apr-two", None);
    same_nonce.record.nonce = one.record.nonce.clone();
    for again in [&one, &same_nonce] {
        assert_eq!(
            sealed::insert(&ledger, again).unwrap_err().code(),
            "ERR_COMMAND_CONFLICT"
        );
    }
    let mut lost = record("apr-three", None);
    lost.record.session_id.0 = "no-such-session".into();
    assert_eq!(
        sealed::insert(&ledger, &lost).unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn only_the_last_state_can_be_changed() {
    let (_home, ledger, _clock) = world();
    let one = record("apr-one", Some(run_help::RUN));
    sealed::insert(&ledger, &one).unwrap();
    let yes = after(&one, ApprovalStatus::Approved, 'b');
    // Another seal or another revision is another state.
    let mut other_seal = one.clone();
    other_seal.record.receipt_mac.0 = "f".repeat(64);
    let mut later = one.clone();
    later.record.decision_revision = 5;
    for wrong in [&other_seal, &later] {
        assert!(!sealed::swap(&ledger, wrong, &yes, None).unwrap());
    }
    assert!(sealed::swap(&ledger, &one, &yes, None).unwrap());
    assert!(
        !sealed::swap(
            &ledger,
            &one,
            &after(&one, ApprovalStatus::Denied, 'd'),
            None
        )
        .unwrap()
    );
    assert_eq!(sealed::load(&ledger, "apr-one").unwrap().unwrap().row, yes);
    assert_eq!(
        approvals::get(&ledger, "apr-one").unwrap().status,
        approvals::ApprovalStatus::Approved
    );
}

#[test]
fn of_many_answers_at_once_one_counts() {
    let (_home, ledger, _clock) = world();
    let one = record("apr-one", Some(run_help::RUN));
    sealed::insert(&ledger, &one).unwrap();
    let won = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for number in 0..16_u8 {
            let (ledger, one, won) = (&ledger, &one, &won);
            scope.spawn(move || {
                let status = if number % 2 == 0 {
                    ApprovalStatus::Approved
                } else {
                    ApprovalStatus::Denied
                };
                let to = after(one, status, char::from(b'a' + number % 6));
                won.fetch_add(
                    usize::from(sealed::swap(ledger, one, &to, None).unwrap()),
                    Ordering::SeqCst,
                );
            });
        }
    });
    assert_eq!(won.load(Ordering::SeqCst), 1);
}

#[test]
fn a_use_and_its_effect_are_one_step() {
    let (home, ledger, _clock) = world();
    let one = record("apr-one", Some(run_help::RUN));
    sealed::insert(&ledger, &one).unwrap();
    let yes = after(&one, ApprovalStatus::Approved, 'b');
    sealed::swap(&ledger, &one, &yes, None).unwrap();
    let effect = effect();
    let spent = used(&yes);
    let with = |lease_epoch| Use {
        lease_epoch,
        effect: &effect,
    };
    // A worker without the lease of the run uses nothing, and neither the approval nor the effects show a trace of it.
    assert_eq!(
        sealed::swap(&ledger, &yes, &spent, Some(&with(9)))
            .unwrap_err()
            .code(),
        "ERR_STALE_LEASE"
    );
    assert_eq!(sealed::load(&ledger, "apr-one").unwrap().unwrap().row, yes);
    assert_eq!(run_help::count(&home, "effects"), 0);

    assert!(sealed::swap(&ledger, &yes, &spent, Some(&with(0))).unwrap());
    let written = effects::list_for_run(&ledger, run_help::RUN).unwrap();
    assert_eq!(written.len(), 1);
    assert_eq!(written[0].state, EffectState::Prepared);
    assert_eq!(written[0].approval_id.as_deref(), Some("apr-one"));
    assert_eq!(
        sealed::effect_of(&ledger, "apr-one").unwrap(),
        Some(written[0].clone())
    );
    // A second use changes nothing.
    assert!(!sealed::swap(&ledger, &yes, &spent, Some(&with(0))).unwrap());
    assert_eq!(run_help::count(&home, "effects"), 1);
    assert!(sealed::open(&ledger).unwrap().good.is_empty());
}

/// The answer to a change of the harness (D67): both stand, or none of them.
#[test]
fn an_answer_and_what_is_written_with_it_are_one_step() {
    let (home, ledger, _clock) = world();
    let one = record("apr-one", None);
    sealed::insert(&ledger, &one).unwrap();
    let yes = used(&one);
    let note = |tx: &harness_ledger::Transaction<'_>| -> harness_ledger::Result<()> {
        tx.execute("UPDATE sessions SET git_branch = 'με-την-απάντηση'", [])?;
        Ok(())
    };
    let written = || run_help::count(&home, "sessions WHERE git_branch = 'με-την-απάντηση'");
    let refused = sealed::swap_with(&ledger, Space::Normal, &one, &yes, |tx| {
        note(tx)?;
        Err(LedgerError::StaleBase)
    });
    assert_eq!(refused.unwrap_err().code(), "ERR_STALE_BASE");
    assert_eq!(sealed::load(&ledger, "apr-one").unwrap().unwrap().row, one);
    assert_eq!(written(), 0);
    // Whoever saw another state writes neither of the two.
    assert!(!sealed::swap_with(&ledger, Space::Normal, &yes, &yes, note).unwrap());
    assert_eq!(written(), 0);

    assert!(sealed::swap_with(&ledger, Space::Normal, &one, &yes, note).unwrap());
    assert_eq!(sealed::load(&ledger, "apr-one").unwrap().unwrap().row, yes);
    assert_eq!(written(), 1);
}

#[test]
fn an_approval_without_a_run_has_no_effect_and_a_run_that_ended_gets_no_yes() {
    let (_home, ledger, _clock) = world();
    let free = record("apr-free", None);
    sealed::insert(&ledger, &free).unwrap();
    let yes = after(&free, ApprovalStatus::Approved, 'b');
    sealed::swap(&ledger, &free, &yes, None).unwrap();
    let effect = effect();
    let use_it = Use {
        lease_epoch: 0,
        effect: &effect,
    };
    assert_eq!(
        sealed::swap(&ledger, &yes, &used(&yes), Some(&use_it))
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );

    let late = record("apr-late", Some(run_help::RUN));
    sealed::insert(&ledger, &late).unwrap();
    runs::cancel(
        &ledger,
        &runs::CancelRun {
            key: run_help::key("cancel"),
            run_id: run_help::RUN.into(),
            reason: "user_cancelled".into(),
            note: None,
        },
    )
    .unwrap();
    assert_eq!(
        sealed::swap(
            &ledger,
            &late,
            &after(&late, ApprovalStatus::Approved, 'b'),
            None
        )
        .unwrap_err()
        .code(),
        "ERR_INVALID_TRANSITION"
    );
    // "No" is always possible.
    assert!(
        sealed::swap(
            &ledger,
            &late,
            &after(&late, ApprovalStatus::Denied, 'b'),
            None
        )
        .unwrap()
    );
}

/// The table that everybody reads and the sealed record can only agree or end the approval.
#[test]
fn an_approval_that_the_ledger_ended_is_over_whatever_its_record_says() {
    let (_home, ledger, clock) = world();
    let one = record("apr-one", Some(run_help::RUN));
    sealed::insert(&ledger, &one).unwrap();
    clock.advance(3_600_500);
    assert_eq!(approvals::expire_due(&ledger).unwrap(), 1);
    let stored = sealed::load(&ledger, "apr-one").unwrap().unwrap();
    assert!(stored.is_ended);
    assert!(sealed::open(&ledger).unwrap().good.is_empty());
    clock.advance(-3_600_500);
    let yes = after(&one, ApprovalStatus::Approved, 'b');
    assert!(!sealed::swap(&ledger, &one, &yes, None).unwrap());
}

#[test]
fn wrong_codes_are_counted_for_each_person_and_forgotten_after_a_while() {
    let (_home, ledger, _clock) = world();
    let take = |who: &str, now| sealed::take_try(&ledger, who, now, 900_000, 5).unwrap();
    for number in 0..5 {
        assert!(take("owner", START_MS + number));
    }
    assert!(!take("owner", START_MS + 10));
    assert!(take("dev-one", START_MS + 10));
    // A clock that goes back forgets nothing.
    assert!(!take("owner", START_MS - 86_400_000));
    assert!(take("owner", START_MS + 900_000));
    sealed::clear_tries(&ledger, "owner").unwrap();
    for number in 0..5 {
        assert!(take("owner", START_MS + 900_010 + number));
    }
    assert!(!take("owner", START_MS + 900_020));
}

// The ledger never goes back in time.

/// One question, one yes, one use, and one open question, with a copy of the file after each step.
fn history(home: &common::Home, ledger: &Ledger) -> Vec<std::path::PathBuf> {
    let copy = |name: &str| {
        let to = home.dir.path().join(name);
        Connection::open(home.ledger_path())
            .unwrap()
            .execute("VACUUM INTO ?1", [to.to_str().unwrap()])
            .unwrap();
        to
    };
    let one = record("apr-one", Some(run_help::RUN));
    sealed::insert(ledger, &one).unwrap();
    let yes = after(&one, ApprovalStatus::Approved, 'b');
    sealed::swap(ledger, &one, &yes, None).unwrap();
    let approved = copy("approved.sqlite");
    let effect = effect();
    let use_it = Use {
        lease_epoch: 0,
        effect: &effect,
    };
    assert!(sealed::swap(ledger, &yes, &used(&yes), Some(&use_it)).unwrap());
    vec![approved]
}

fn put_back(home: &common::Home, copy: &std::path::Path, over_the_same_file: bool) {
    for end in ["-wal", "-shm"] {
        let side = home.state_dir().join(format!("ledger.sqlite{end}"));
        if side.exists() {
            fs::remove_file(side).unwrap();
        }
    }
    if over_the_same_file {
        fs::copy(copy, home.ledger_path()).unwrap();
    } else {
        let next = home.state_dir().join("next.sqlite");
        fs::copy(copy, &next).unwrap();
        fs::rename(next, home.ledger_path()).unwrap();
    }
}

#[test]
fn a_restored_backup_ends_every_open_approval() {
    for over_the_same_file in [true, false] {
        let (home, ledger, _clock) = world();
        assert_eq!(sealed::check_mark(&ledger).unwrap(), sealed::Mark::Kept);
        let approved = history(&home, &ledger).remove(0);
        drop(ledger);
        put_back(&home, &approved, over_the_same_file);
        // In the backup the yes is not used yet, with a right seal. It would work a second time.
        let ledger = open_at(&home.ledger_path());
        assert_eq!(sealed::open(&ledger).unwrap().good.len(), 1);
        assert_eq!(
            sealed::check_mark(&ledger).unwrap(),
            sealed::Mark::WentBack {
                ended: 1,
                unmarked: 0
            }
        );
        assert!(sealed::open(&ledger).unwrap().good.is_empty());
        assert!(sealed::load(&ledger, "apr-one").unwrap().unwrap().is_ended);
        drop(ledger);
        // The next start finds nothing new, and new questions work.
        let ledger = open_at(&home.ledger_path());
        assert_eq!(sealed::check_mark(&ledger).unwrap(), sealed::Mark::Kept);
        sealed::insert(&ledger, &record("apr-new", None)).unwrap();
        drop(ledger);
        let ledger = open_at(&home.ledger_path());
        assert_eq!(sealed::check_mark(&ledger).unwrap(), sealed::Mark::Kept);
        assert_eq!(sealed::open(&ledger).unwrap().good.len(), 1);
    }
}

/// A whole `state/` folder from a backup brings its mark along. The mark names the file that it was written for.
#[test]
fn a_restored_folder_with_its_old_mark_ends_them_too() {
    let (home, ledger, _clock) = world();
    sealed::check_mark(&ledger).unwrap();
    let one = record("apr-one", Some(run_help::RUN));
    sealed::insert(&ledger, &one).unwrap();
    let yes = after(&one, ApprovalStatus::Approved, 'b');
    sealed::swap(&ledger, &one, &yes, None).unwrap();
    drop(ledger);
    let saved = home.dir.path().join("saved");
    fs::create_dir(&saved).unwrap();
    for entry in fs::read_dir(home.state_dir()).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_file() {
            fs::copy(entry.path(), saved.join(entry.file_name())).unwrap();
        }
    }
    let ledger = open_at(&home.ledger_path());
    let effect = effect();
    let use_it = Use {
        lease_epoch: 0,
        effect: &effect,
    };
    sealed::swap(&ledger, &yes, &used(&yes), Some(&use_it)).unwrap();
    drop(ledger);
    // The old folder stays beside it, as a restore program leaves it, so its file numbers are not free.
    fs::rename(home.state_dir(), home.dir.path().join("state.before")).unwrap();
    fs::rename(&saved, home.state_dir()).unwrap();
    let ledger = open_at(&home.ledger_path());
    assert_eq!(
        sealed::check_mark(&ledger).unwrap(),
        sealed::Mark::WentBack {
            ended: 1,
            unmarked: 0
        }
    );
}

#[test]
fn a_mark_that_is_gone_or_damaged_or_ahead_ends_them() {
    let ahead = |text: &str| {
        let mut mark: serde_json::Value = serde_json::from_str(text).unwrap();
        mark["changes"] = json!(mark["changes"].as_i64().unwrap() + 1);
        Some(mark.to_string())
    };
    type Change<'a> = &'a dyn Fn(&str) -> Option<String>;
    let changes: [Change<'_>; 5] = [
        &|_| None,
        &|_| Some(String::new()),
        &|text| Some(text.replace("\"lineage\":\"", "\"lineage\":\"0")),
        &|_| Some("[]".into()),
        // A crash between the mark and the commit looks like this as well. Asking once more is the careful answer.
        &ahead,
    ];
    for change in changes {
        let (home, ledger, _clock) = world();
        sealed::check_mark(&ledger).unwrap();
        sealed::insert(&ledger, &record("apr-one", None)).unwrap();
        drop(ledger);
        let mark = home.state_dir().join("approvals.mark");
        let text = fs::read_to_string(&mark).unwrap();
        match change(&text) {
            Some(text) => fs::write(&mark, text).unwrap(),
            None => fs::remove_file(&mark).unwrap(),
        }
        let ledger = open_at(&home.ledger_path());
        assert_eq!(
            sealed::check_mark(&ledger).unwrap(),
            sealed::Mark::WentBack {
                ended: 1,
                unmarked: 0
            }
        );
        drop(ledger);
        let ledger = open_at(&home.ledger_path());
        assert_eq!(sealed::check_mark(&ledger).unwrap(), sealed::Mark::Kept);
    }
}
