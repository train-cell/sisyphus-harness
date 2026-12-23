//! Sessions, the session tree with its search, and turn snapshots with fork copies.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use harness_ledger::entries::{self, NewEntry};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::snapshots::{self, NewSnapshot};
use harness_protocol::contracts_generated::run_generated::{RunMode, SessionStatus, Surface};
use serde_json::json;

fn new_session(id: &str) -> NewSession {
    NewSession {
        session_id: Some(id.into()),
        surface: Surface::Tui,
        mode: RunMode::Ask,
        model_profile: "profile-one".into(),
        project_id: Some("project-one".into()),
        repo_root: Some("/Users/example/project".into()),
        worktree_path: None,
        git_branch: Some("main".into()),
    }
}

fn entry(session: &str, parent: Option<&str>, turn: i64, role: &str, body: &str) -> NewEntry {
    NewEntry {
        entry_id: None,
        session_id: session.into(),
        parent_entry_id: parent.map(str::to_owned),
        turn_index: turn,
        role: role.into(),
        body: body.into(),
        project_id: Some("project-one".into()),
    }
}

fn snapshot(session: &str, turn: i64, parent: Option<&str>) -> NewSnapshot {
    NewSnapshot {
        session_id: session.into(),
        turn_index: turn,
        parent_snapshot_id: parent.map(str::to_owned),
        project_id: Some("project-one".into()),
        git_branch: Some("main".into()),
        git_head_sha: Some("abc123".into()),
        model_id: "model-one".into(),
        tokenizer_profile_id: "tok-one".into(),
        context_budget: json!({ "system": 120, "history": 800 }),
        messages_manifest: json!([{ "handle": "evidence://one", "sha256": "0".repeat(64) }]),
        hooks_executed: json!([{ "hook": "SessionStart", "decision": "allow", "ms": 3 }]),
        compaction_diff: None,
        pinned_state: json!({ "goal": "Διόρθωσε" }),
    }
}

#[test]
fn a_session_is_created_read_and_listed_for_its_project() {
    let (_home, ledger) = fresh();
    let created = sessions::create(&ledger, &new_session("session-one")).unwrap();
    assert_eq!(created.status, SessionStatus::Active);
    assert_eq!(created.surface, Surface::Tui);
    assert_eq!(sessions::get(&ledger, "session-one").unwrap(), created);
    sessions::create(&ledger, &new_session("session-two")).unwrap();
    let listed = sessions::list(&ledger, Some("project-one"), 10).unwrap();
    assert_eq!(listed.len(), 2);
    assert!(
        sessions::list(&ledger, Some("other-project"), 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn an_id_that_exists_is_a_conflict_and_a_missing_session_is_not_found() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    assert_eq!(
        sessions::create(&ledger, &new_session("session-one"))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
    assert_eq!(
        sessions::get(&ledger, "no-such").unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn an_archived_session_is_final() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    let archived =
        sessions::set_status(&ledger, "session-one", SessionStatus::Archived, None).unwrap();
    assert_eq!(archived.status, SessionStatus::Archived);
    let error =
        sessions::set_status(&ledger, "session-one", SessionStatus::Active, None).unwrap_err();
    assert_eq!(error.code(), "ERR_INVALID_TRANSITION");
}

#[test]
fn a_branch_is_the_path_from_the_root_to_its_leaf() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    let root =
        entries::append(&ledger, &entry("session-one", None, 1, "user", "Γεια σου")).unwrap();
    let reply = entries::append(
        &ledger,
        &entry("session-one", Some(&root.entry_id), 2, "assistant", "Γεια"),
    )
    .unwrap();
    let left = entries::append(
        &ledger,
        &entry("session-one", Some(&reply.entry_id), 3, "user", "αριστερά"),
    )
    .unwrap();
    let right = entries::append(
        &ledger,
        &entry("session-one", Some(&reply.entry_id), 3, "user", "δεξιά"),
    )
    .unwrap();
    let path: Vec<String> = entries::branch(&ledger, &left.entry_id)
        .unwrap()
        .into_iter()
        .map(|e| e.entry_id)
        .collect();
    assert_eq!(
        path,
        vec![
            root.entry_id.clone(),
            reply.entry_id.clone(),
            left.entry_id.clone()
        ]
    );
    let other: Vec<String> = entries::branch(&ledger, &right.entry_id)
        .unwrap()
        .into_iter()
        .map(|e| e.entry_id)
        .collect();
    assert_eq!(
        other[..2],
        path[..2],
        "both branches share the root and the reply"
    );
    assert_eq!(
        entries::branch(&ledger, "missing").unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_parent_from_another_session_or_an_unknown_role_is_refused() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    sessions::create(&ledger, &new_session("session-two")).unwrap();
    let parent = entries::append(&ledger, &entry("session-one", None, 1, "user", "a")).unwrap();
    let wrong = entries::append(
        &ledger,
        &entry("session-two", Some(&parent.entry_id), 1, "user", "b"),
    )
    .unwrap_err();
    assert_eq!(
        wrong.code(),
        "ERR_NOT_FOUND",
        "as for an entry that nobody has"
    );
    let role = entries::append(&ledger, &entry("session-one", None, 1, "system", "c")).unwrap_err();
    assert_eq!(role.code(), "ERR_SCHEMA_ENUM");
}

#[test]
fn greek_search_finds_the_word_without_its_accent_and_puts_the_exact_accent_first() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    entries::append(
        &ledger,
        &entry("session-one", None, 1, "user", "Η μνήμη του Σίσυφος"),
    )
    .unwrap();
    entries::append(
        &ledger,
        &entry("session-one", None, 2, "user", "ποτέ δεν ξέρω"),
    )
    .unwrap();
    entries::append(
        &ledger,
        &entry("session-one", None, 3, "user", "Πότε θα είναι;"),
    )
    .unwrap();

    assert_eq!(
        entries::search(&ledger, "session-one", "μνημη", 10)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        entries::search(&ledger, "session-one", "ΣΙΣΥΦΟΣ", 10)
            .unwrap()
            .len(),
        1
    );
    let exact = entries::search(&ledger, "session-one", "πότε", 10).unwrap();
    assert_eq!(exact.len(), 2, "both accent forms match the folded word");
    assert!(exact[0].exact, "the exact accented match ranks first");
    assert!(
        entries::search(&ledger, "session-one", "NOT", 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_code_word_is_found_by_its_parts_and_by_its_whole_path() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    entries::append(
        &ledger,
        &entry(
            "session-one",
            None,
            1,
            "tool",
            "άνοιξε το src/main_loop.rs και parseRequest",
        ),
    )
    .unwrap();
    assert_eq!(
        entries::search(&ledger, "session-one", "parse request", 10)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        entries::search(&ledger, "session-one", "main_loop", 10)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        entries::search(&ledger, "session-one", "   ", 10)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn a_fork_copies_entries_and_snapshots_up_to_its_turn_and_leaves_the_original_alone() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    let one = entries::append(&ledger, &entry("session-one", None, 1, "user", "πρώτο")).unwrap();
    entries::append(
        &ledger,
        &entry(
            "session-one",
            Some(&one.entry_id),
            2,
            "assistant",
            "δεύτερο",
        ),
    )
    .unwrap();
    let first = snapshots::save(&ledger, &snapshot("session-one", 1, None))
        .unwrap()
        .0;
    snapshots::save(
        &ledger,
        &snapshot("session-one", 2, Some(&first.snapshot_id)),
    )
    .unwrap();

    let forked = sessions::fork(&ledger, "session-one", 1, Some("session-fork".into())).unwrap();
    assert_eq!(forked.parent_session_id.as_deref(), Some("session-one"));
    assert_eq!(forked.forked_from_turn, Some(1));
    assert!(
        snapshots::get(&ledger, "session-fork", 2).is_err(),
        "turn 2 is not in the fork"
    );
    let copied = snapshots::get(&ledger, "session-fork", 1).unwrap();
    assert_ne!(
        copied.snapshot_id, first.snapshot_id,
        "the copy has its own ID"
    );
    assert_eq!(copied.context_budget, first.context_budget);
    assert_eq!(
        entries::search(&ledger, "session-fork", "πρώτο", 10)
            .unwrap()
            .len(),
        1
    );
    assert!(
        entries::search(&ledger, "session-fork", "δεύτερο", 10)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        entries::search(&ledger, "session-one", "δεύτερο", 10)
            .unwrap()
            .len(),
        1,
        "the original keeps it"
    );
    assert_eq!(
        sessions::fork(&ledger, "session-one", -1, None)
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn a_snapshot_saved_twice_with_the_same_content_is_replayed_and_other_content_conflicts() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    let (first, replayed) = snapshots::save(&ledger, &snapshot("session-one", 1, None)).unwrap();
    assert!(!replayed);
    let (again, replayed) = snapshots::save(&ledger, &snapshot("session-one", 1, None)).unwrap();
    assert!(replayed);
    assert_eq!(again.snapshot_id, first.snapshot_id);
    let mut other = snapshot("session-one", 1, None);
    other.context_budget = json!({ "system": 1 });
    assert_eq!(
        snapshots::save(&ledger, &other).unwrap_err().code(),
        "ERR_COMMAND_CONFLICT"
    );
}

#[test]
fn a_snapshot_names_its_session_and_a_missing_turn_is_not_found() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    snapshots::save(&ledger, &snapshot("session-one", 1, None)).unwrap();
    assert_eq!(
        snapshots::get(&ledger, "session-one", 9)
            .unwrap_err()
            .code(),
        "ERR_NOT_FOUND"
    );
    assert_eq!(
        snapshots::get(&ledger, "session-one", 1)
            .unwrap()
            .pinned_state,
        json!({ "goal": "Διόρθωσε" })
    );
}

#[test]
fn an_entry_stores_the_digest_of_its_body_and_not_the_body() {
    use sha2::{Digest, Sha256};
    let (home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    let body = "μυστική φράση 12345";
    let stored = entries::append(&ledger, &entry("session-one", None, 1, "user", body)).unwrap();
    let expected: String = Sha256::digest(body.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    assert_eq!(
        stored.content_sha256, expected,
        "the digest is SHA-256 of the body bytes"
    );
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let mut statement = connection.prepare("SELECT * FROM session_entries").unwrap();
    let names: Vec<String> = statement.column_names().map(str::to_owned).collect();
    let row: Vec<String> = statement
        .query_row([], |row| {
            (0..names.len())
                .map(|index| {
                    row.get::<_, rusqlite::types::Value>(index)
                        .map(|value| format!("{value:?}"))
                })
                .collect::<rusqlite::Result<Vec<String>>>()
        })
        .unwrap();
    assert!(
        row.iter().all(|cell| !cell.contains("μυστική")),
        "no column of the entry row holds the body"
    );
}

#[test]
fn polytonic_greek_is_found_by_its_plain_letters() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-one")).unwrap();
    entries::append(
        &ledger,
        &entry("session-one", None, 1, "user", "Ἀθῆναι, ᾅδης"),
    )
    .unwrap();
    assert_eq!(
        entries::search(&ledger, "session-one", "αθηναι", 10)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        entries::search(&ledger, "session-one", "αδης", 10)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_status_change_with_a_stale_expected_status_is_refused_and_changes_nothing() {
    let (_home, ledger) = fresh();
    sessions::create(&ledger, &new_session("session-stale")).unwrap();
    // The caller saw the session as archived, but it is active: refused, and the status stays.
    let refused = sessions::set_status(
        &ledger,
        "session-stale",
        SessionStatus::Archived,
        Some(SessionStatus::Archived),
    )
    .unwrap_err();
    assert_eq!(refused.code(), "ERR_STALE_BASE");
    assert_eq!(
        sessions::get(&ledger, "session-stale").unwrap().status,
        SessionStatus::Active
    );
}
