//! Blobs and projects (decision 0002): one row per content, one access row per project, the same refusal for
//! unknown and foreign content, the longer retention class wins, and reclaiming removes access rows too.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{fresh_clocked, hash_of};
use harness_ledger::blobs::{self, GRACE_SECONDS};
use harness_ledger::retention;

const ONE_DAY: i64 = 24 * 60 * 60;

#[test]
fn the_same_content_from_two_projects_is_one_row_with_two_access_rows() {
    let (home, ledger, _clock) = fresh_clocked();
    let digest = hash_of("Καλημέρα κόσμε");
    let first = blobs::put(&ledger, &digest, "project-one", 15, "session").unwrap();
    let second = blobs::put(&ledger, &digest, "project-two", 15, "session").unwrap();
    assert_eq!(first, second, "the content is the same record for both");
    assert!(blobs::has_access(&ledger, &digest, "project-one").unwrap());
    assert!(blobs::has_access(&ledger, &digest, "project-two").unwrap());
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let rows: i64 = connection
        .query_row("SELECT count(*) FROM blobs", [], |row| row.get(0))
        .unwrap();
    let access: i64 = connection
        .query_row("SELECT count(*) FROM blob_access", [], |row| row.get(0))
        .unwrap();
    assert_eq!((rows, access), (1, 2));
}

#[test]
fn a_project_reads_its_content_and_another_project_gets_the_same_refusal_as_unknown_content() {
    let (_home, ledger, _clock) = fresh_clocked();
    let digest = hash_of("μυστικό");
    blobs::put(&ledger, &digest, "project-one", 14, "session").unwrap();
    assert!(blobs::get(&ledger, &digest, "project-one").is_ok());
    let foreign = blobs::get(&ledger, &digest, "project-two").unwrap_err();
    let unknown = blobs::get(&ledger, &hash_of("δεν υπάρχει"), "project-two").unwrap_err();
    assert_eq!(foreign.code(), "ERR_NOT_FOUND");
    assert_eq!(unknown.code(), "ERR_NOT_FOUND");
    assert_eq!(
        foreign.to_string(),
        unknown.to_string(),
        "the two refusals read the same"
    );
}

#[test]
fn a_grant_needs_the_granting_project_to_read_the_content_first() {
    let (_home, ledger, _clock) = fresh_clocked();
    let digest = hash_of("σχέδιο");
    blobs::put(&ledger, &digest, "project-one", 12, "evidence").unwrap();
    assert_eq!(
        blobs::grant_access(&ledger, &digest, "project-three", "project-four")
            .unwrap_err()
            .code(),
        "ERR_NOT_FOUND"
    );
    blobs::grant_access(&ledger, &digest, "project-one", "project-two").unwrap();
    assert!(blobs::get(&ledger, &digest, "project-two").is_ok());
    assert!(!blobs::has_access(&ledger, &digest, "project-three").unwrap());
}

#[test]
fn the_longer_retention_class_wins_when_content_is_stored_again_and_the_shorter_never_replaces_it()
{
    let (_home, ledger, _clock) = fresh_clocked();
    let digest = hash_of("αρχείο");
    blobs::put(&ledger, &digest, "project-one", 6, "temporary").unwrap();
    let longer = blobs::put(&ledger, &digest, "project-two", 6, "evidence").unwrap();
    assert_eq!(longer.retention_class, "evidence");
    let shorter = blobs::put(&ledger, &digest, "project-one", 6, "temporary").unwrap();
    assert_eq!(
        shorter.retention_class, "evidence",
        "a shorter class does not shorten it"
    );
    assert_eq!(
        blobs::put(&ledger, &digest, "project-one", 6, "forever")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE",
        "an unknown class is refused"
    );
}

#[test]
fn the_same_digest_with_another_size_is_refused_and_a_bad_input_is_refused_before_storing() {
    let (_home, ledger, _clock) = fresh_clocked();
    let digest = hash_of("κείμενο");
    blobs::put(&ledger, &digest, "project-one", 7, "session").unwrap();
    assert_eq!(
        blobs::put(&ledger, &digest, "project-two", 8, "session")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        blobs::put(&ledger, "not-a-digest", "project-one", 1, "session")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        blobs::put(&ledger, &digest, "  ", 7, "session")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        blobs::put(&ledger, &digest, "project-one", -1, "session")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn an_unreferenced_blob_is_reclaimed_after_the_grace_period_with_its_access_rows() {
    let (home, ledger, clock) = fresh_clocked();
    let old = hash_of("παλιό");
    let kept = hash_of("κρατημένο");
    blobs::put(&ledger, &old, "project-one", 5, "session").unwrap();
    blobs::put(&ledger, &old, "project-two", 5, "session").unwrap();
    blobs::put(&ledger, &kept, "project-one", 9, "session").unwrap();
    blobs::add_ref(&ledger, &kept, "run", "run-one").unwrap();
    clock.advance((GRACE_SECONDS + ONE_DAY) * 1000);
    let reclaimed = blobs::reclaim(&ledger, &blobs::grace_cutoff(&ledger)).unwrap();
    assert_eq!(reclaimed, vec![old.clone()]);
    let connection = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let access_left: i64 = connection
        .query_row(
            "SELECT count(*) FROM blob_access WHERE sha256 = ?1",
            [&old],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        access_left, 0,
        "the access rows went with the blob, in the same transaction"
    );
    assert!(
        blobs::get(&ledger, &kept, "project-one").is_ok(),
        "a referenced blob stays"
    );
}

#[test]
fn a_blob_in_the_permanent_class_is_never_reclaimed() {
    let (_home, ledger, clock) = fresh_clocked();
    let digest = hash_of("μόνιμο");
    blobs::put(&ledger, &digest, "project-one", 6, "permanent").unwrap();
    clock.advance((GRACE_SECONDS + ONE_DAY) * 1000);
    assert!(
        blobs::reclaim(&ledger, &blobs::grace_cutoff(&ledger))
            .unwrap()
            .is_empty()
    );
    assert!(blobs::get(&ledger, &digest, "project-one").is_ok());
}

#[test]
fn a_reference_from_an_unknown_owner_or_to_missing_content_is_refused() {
    let (_home, ledger, _clock) = fresh_clocked();
    let digest = hash_of("ρήτρα");
    blobs::put(&ledger, &digest, "project-one", 5, "session").unwrap();
    assert_eq!(
        blobs::add_ref(&ledger, &digest, "stranger", "x")
            .unwrap_err()
            .code(),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        blobs::add_ref(&ledger, &hash_of("άλλο"), "run", "x")
            .unwrap_err()
            .code(),
        "ERR_NOT_FOUND"
    );
    blobs::add_ref(&ledger, &digest, "fork", "session-fork").unwrap();
    assert_eq!(
        blobs::remove_ref(&ledger, &digest, "fork", "session-fork").unwrap(),
        0
    );
}

#[test]
fn storing_the_same_content_again_renews_the_grace_period_of_that_project() {
    let (_home, ledger, clock) = fresh_clocked();
    let digest = hash_of("ξανά αποθηκευμένο");
    blobs::put(&ledger, &digest, "project-one", 9, "session").unwrap();
    clock.advance((GRACE_SECONDS + ONE_DAY) * 1000);
    blobs::put(&ledger, &digest, "project-one", 9, "session").unwrap();
    assert!(
        blobs::reclaim(&ledger, &blobs::grace_cutoff(&ledger))
            .unwrap()
            .is_empty(),
        "stored again today, so it is inside its grace period"
    );
    assert!(blobs::get(&ledger, &digest, "project-one").is_ok());
}

#[test]
fn pruning_expired_frames_leaves_blob_rows_to_the_store() {
    let (_home, ledger, clock) = fresh_clocked();
    let digest = hash_of("χωρίς αναφορά");
    blobs::put(&ledger, &digest, "project-one", 12, "session").unwrap();
    clock.advance((GRACE_SECONDS + ONE_DAY) * 1000);
    let report = retention::prune_expired(&ledger).unwrap();
    assert_eq!(report.frames_pruned, 0);
    assert!(
        blobs::get(&ledger, &digest, "project-one").is_ok(),
        "the store starts the blob cleanup, not the retention pass"
    );
}

#[test]
fn a_grant_does_not_renew_the_grace_period_of_the_content() {
    let (_home, ledger, clock) = fresh_clocked();
    let digest = hash_of("δωρεά πρόσβασης");
    blobs::put(&ledger, &digest, "project-one", 14, "session").unwrap();
    clock.advance((GRACE_SECONDS + ONE_DAY) * 1000);
    blobs::grant_access(&ledger, &digest, "project-one", "project-two").unwrap();
    assert_eq!(
        blobs::reclaim(&ledger, &blobs::grace_cutoff(&ledger)).unwrap(),
        vec![digest],
        "no project stored the content inside the grace period, so the grant does not keep it"
    );
}

#[test]
fn reclaim_keeps_a_blob_while_any_project_stored_it_after_the_cutoff() {
    let (_home, ledger, clock) = fresh_clocked();
    let digest = hash_of("δύο έργα");
    blobs::put(&ledger, &digest, "project-one", 8, "session").unwrap();
    clock.advance(2 * ONE_DAY * 1000);
    blobs::put(&ledger, &digest, "project-two", 8, "session").unwrap();
    // The cutoff is between the two stores: project-one is old, project-two is recent.
    let cutoff = harness_ledger::clock::utc_before(ledger.now_ms(), ONE_DAY);
    assert!(blobs::reclaim(&ledger, &cutoff).unwrap().is_empty());
    assert!(blobs::get(&ledger, &digest, "project-one").is_ok());
}

#[test]
fn reclaim_refuses_a_cutoff_that_is_not_utc_text() {
    let (_home, ledger, _clock) = fresh_clocked();
    assert_eq!(
        blobs::reclaim(&ledger, "χθες").unwrap_err().code(),
        "ERR_CONTRACT_RULE"
    );
}

/// `find` answers for any caller by digest: the row with the project that stored it first, or nothing. It
/// survives a restart, so the store can read content that an earlier start stored.
#[test]
fn find_returns_the_row_with_its_first_project_and_survives_a_reopen() {
    let (home, ledger, _clock) = fresh_clocked();
    let digest = hash_of("Καλημέρα");
    assert!(
        blobs::find(&ledger, &digest).unwrap().is_none(),
        "absent before any put"
    );
    blobs::put(&ledger, &digest, "project-one", 15, "session").unwrap();
    blobs::put(&ledger, &digest, "project-two", 15, "session").unwrap();
    let found = blobs::find(&ledger, &digest)
        .unwrap()
        .expect("the row is found");
    assert_eq!(found.sha256, digest);
    assert_eq!(
        found.project_id, "project-one",
        "the project that stored it first"
    );
    assert_eq!(
        (found.bytes, found.retention_class.as_str()),
        (15, "session")
    );
    drop(ledger);
    let reopened = common::open_at(&home.ledger_path());
    let again = blobs::find(&reopened, &digest)
        .unwrap()
        .expect("found after a reopen");
    assert_eq!(again, found);
}
