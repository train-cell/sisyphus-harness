//! The session as a tree (plan §7.6): entries of every branch in the order of time, the run and the exact message behind each, and a
//! fork that begins at any entry.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::runs::{RUN, SESSION, count, event, finish_with, move_to, setup, submit_goal};
use common::{hash_of, receipt};
use harness_ledger::entries::{self, NewEntry};
use harness_ledger::entry_tree::{self, EntryNode};
use harness_ledger::runs::{self, EventMessage, RunEntry};
use harness_ledger::{Ledger, LedgerError, sessions};
use harness_protocol::contracts_generated::run_generated::RunState;

/// An entry as a worker writes it, with its exact message. Gives its ID.
fn said(ledger: &Ledger, parent: Option<&str>, turn: i64, role: &str, body: &str) -> String {
    let message = EventMessage {
        project_id: "project-one".into(),
        content: Some(exact(body)),
        entry: Some(RunEntry {
            parent_entry_id: parent.map(str::to_owned),
            turn_index: turn,
            role: role.into(),
            body: body.into(),
        }),
        delivers: None,
    };
    let request = event(0, None, None, vec![]);
    let answer = runs::append_event_with(ledger, &request, Some(&message)).unwrap();
    answer.value.entry_id.unwrap()
}

fn exact(body: &str) -> String {
    format!("{{\"exact\":\"{body}\"}}")
}

fn all(ledger: &Ledger, session: &str) -> Vec<EntryNode> {
    entry_tree::nodes(ledger, session, 0, 100).unwrap().nodes
}

fn fork(
    ledger: &Ledger,
    source: &str,
    turn: i64,
    entry: &str,
    id: &str,
) -> Result<(), LedgerError> {
    ledger
        .write(|tx| sessions::fork_in(ledger, tx, source, turn, Some(entry), Some(id.to_owned())))
        .map(|_| ())
}

#[test]
fn every_branch_is_there_in_the_order_of_time_with_its_run_and_its_message() {
    let (_home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    move_to(&ledger, RunState::Running, 0);
    let root = said(&ledger, None, 1, "user", "διόρθωσε το τεστ");
    let left = said(&ledger, Some(&root), 1, "assistant", "one way");
    let right = said(&ledger, Some(&root), 2, "assistant", "άλλος δρόμος");
    let note = NewEntry {
        entry_id: None,
        session_id: SESSION.into(),
        parent_entry_id: Some(right.clone()),
        turn_index: 2,
        role: "summary".into(),
        body: "by hand".into(),
        project_id: None,
    };
    let by_hand = entries::append(&ledger, &note).unwrap().entry_id;

    let nodes = all(&ledger, SESSION);
    let ids: Vec<&str> = nodes
        .iter()
        .map(|node| node.entry.entry_id.as_str())
        .collect();
    assert_eq!(ids, [&root, &left, &right, &by_hand]);
    assert!(nodes.is_sorted_by(|a, b| a.seq < b.seq));
    assert_eq!(nodes[1].entry.parent_entry_id.as_ref(), Some(&root));
    assert_eq!(nodes[2].entry.parent_entry_id.as_ref(), Some(&root));
    let handle = format!("evidence://{}", hash_of(&exact("άλλος δρόμος")));
    assert_eq!(nodes[2].message, Some(vec![handle]));
    assert_eq!(nodes[2].run_id.as_deref(), Some(RUN));
    assert_eq!((&nodes[3].message, &nodes[3].run_id), (&None, &None));

    let page = entry_tree::nodes(&ledger, SESSION, nodes[0].seq, 2).unwrap();
    assert_eq!(page.nodes, nodes[1..3]);
    assert_eq!(page.open_runs, [RUN], "the run still works");
    let none = entry_tree::nodes(&ledger, "session-none", 0, 10).unwrap();
    assert_eq!((none.nodes, none.open_runs), (vec![], vec![]));
    let ended = receipt(RUN, "failed", Some("tool_failed"), &[("unit", "failed")]);
    finish_with(&ledger, "end", ended).unwrap();
    let after = entry_tree::nodes(&ledger, SESSION, 0, 0).unwrap();
    assert_eq!((after.nodes, after.open_runs), (vec![], vec![]));
}

#[test]
fn a_fork_at_an_entry_has_its_path_and_messages_and_a_fork_of_the_fork_too() {
    let (home, ledger) = setup();
    submit_goal(&ledger, "cmd-1", "Fix").unwrap();
    move_to(&ledger, RunState::Running, 0);
    let root = said(&ledger, None, 1, "user", "αρχή");
    let left = said(&ledger, Some(&root), 1, "assistant", "αριστερά");
    let right = said(&ledger, Some(&root), 1, "assistant", "δεξιά");
    said(&ledger, Some(&left), 2, "user", "left again");

    fork(&ledger, SESSION, 1, &right, "fork-1").unwrap();
    let copy = all(&ledger, "fork-1");
    let texts = |nodes: &[EntryNode]| -> Vec<String> {
        nodes
            .iter()
            .map(|node| node.entry.content_sha256.clone())
            .collect()
    };
    assert_eq!(
        texts(&copy),
        [hash_of("αρχή"), hash_of("δεξιά")],
        "no other branch"
    );
    let original = all(&ledger, SESSION);
    assert_eq!(
        copy[1].message, original[2].message,
        "the exact message is there"
    );
    assert_eq!(copy[1].run_id, None, "the run belongs to the first session");
    assert_eq!(
        copy[1].entry.parent_entry_id.as_ref(),
        Some(&copy[0].entry.entry_id)
    );

    fork(&ledger, "fork-1", 1, &copy[0].entry.entry_id, "fork-2").unwrap();
    let second = all(&ledger, "fork-2");
    assert_eq!(texts(&second), [hash_of("αρχή")]);
    assert_eq!(second[0].message, original[0].message);
    let made = sessions::get(&ledger, "fork-2").unwrap();
    assert_eq!(made.parent_session_id.as_deref(), Some("fork-1"));
    assert_eq!(
        all(&ledger, SESSION),
        original,
        "the first session is as it was"
    );

    // What a fork cannot be: at an entry of another session, of another turn, or of nobody.
    let before = count(&home, "sessions");
    let foreign = fork(&ledger, SESSION, 1, &copy[0].entry.entry_id, "bad").unwrap_err();
    assert_eq!(foreign.code(), "ERR_NOT_FOUND");
    assert_eq!(
        fork(&ledger, SESSION, 2, &right, "bad").unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(count(&home, "sessions"), before);
}
