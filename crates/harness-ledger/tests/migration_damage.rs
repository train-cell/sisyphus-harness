//! Damage to the file itself: an index whose page is overwritten is refused as corrupt, and the damaged bytes are
//! kept for a person rather than replaced by a new ledger.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, open_at};
use rusqlite::{Connection, OpenFlags};

#[test]
fn a_corrupt_index_page_is_refused_as_corrupt_and_the_file_is_not_replaced() {
    let home = Home::new();
    let path = home.ledger_path();
    drop(open_at(&path));
    let index_page = {
        let connection =
            Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        connection
            .query_row(
                "SELECT rootpage FROM sqlite_master WHERE type = 'index' AND rootpage > 1 ORDER BY rootpage LIMIT 1",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
    };
    let page_size = {
        let connection =
            Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        connection
            .query_row("PRAGMA page_size", [], |row| row.get::<_, i64>(0))
            .unwrap()
    };
    let offset = ((index_page - 1) * page_size) as usize;
    let mut bytes = std::fs::read(&path).unwrap();
    bytes[offset..offset + page_size as usize].fill(0xAB);
    std::fs::write(&path, &bytes).unwrap();
    let damaged = bytes.clone();

    let error = harness_ledger::Ledger::open(
        &path,
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    )
    .err()
    .expect("a corrupt index is refused");
    assert_eq!(error.code(), "ERR_LEDGER_CORRUPT");
    assert_eq!(
        std::fs::read(&path).unwrap(),
        damaged,
        "the damaged file is kept as it was"
    );
}
