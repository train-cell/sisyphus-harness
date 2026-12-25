//! The mark of a device that acts for the owner: kept as it was given, gone with its device, and not brought back by a backup.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Home, fresh, open_at};
use harness_ledger::Ledger;
use harness_ledger::devices::{self, DeviceRecord};
use harness_ledger::sealed_approvals::{Mark, check_mark};
use rusqlite::Connection;

const GREEK: &str = "Το κινητό της Μαρίας";

fn world() -> (Home, Ledger) {
    let (home, ledger) = fresh();
    assert_eq!(check_mark(&ledger).unwrap(), Mark::Kept);
    (home, ledger)
}

fn hash(digit: char) -> String {
    digit.to_string().repeat(64)
}

fn ids(rows: Vec<DeviceRecord>) -> Vec<String> {
    rows.into_iter().map(|row| row.device_id).collect()
}

#[test]
fn a_mark_comes_back_as_it_was_given_and_goes_with_its_device() {
    let (_home, ledger) = world();
    let plain = devices::pair(&ledger, "dev-b", GREEK, &hash('b')).unwrap();
    assert_eq!(plain.owner_mark, None);
    let marked = devices::pair_with(&ledger, "dev-a", "Tablet", &hash('a'), Some("seal")).unwrap();
    assert_eq!(marked.owner_mark.as_deref(), Some("seal"));
    assert_eq!(devices::marked(&ledger).unwrap(), [marked]);
    assert!(devices::set_owner_mark(&ledger, "dev-b", Some("other")).unwrap());
    let both = devices::marked(&ledger).unwrap();
    assert_eq!(both[1].device_name, GREEK);
    assert_eq!(both[1].owner_mark.as_deref(), Some("other"));
    assert_eq!(ids(both), ["dev-a", "dev-b"]);
    assert!(devices::set_owner_mark(&ledger, "dev-a", None).unwrap());
    assert_eq!(ids(devices::marked(&ledger).unwrap()), ["dev-b"]);
    let gone = devices::revoke(&ledger, "dev-b").unwrap();
    assert_eq!(gone.owner_mark, None);
    assert!(devices::marked(&ledger).unwrap().is_empty());
    // Nobody gives a mark to a device that was removed or that never was.
    for id in ["dev-b", "dev-none"] {
        assert!(!devices::set_owner_mark(&ledger, id, Some("seal")).unwrap());
    }
    assert!(devices::marked(&ledger).unwrap().is_empty());
}

/// In the backup the device still acts for the owner. Since then the owner has taken that back, or removed the device.
#[test]
fn a_restored_backup_brings_no_mark_back() {
    let changes: [fn(&Ledger); 2] = [
        |ledger| assert!(devices::set_owner_mark(ledger, "dev-a", None).unwrap()),
        |ledger| drop(devices::revoke(ledger, "dev-a").unwrap()),
    ];
    for change in changes {
        let (home, ledger) = world();
        devices::pair_with(&ledger, "dev-a", GREEK, &hash('a'), Some("seal")).unwrap();
        let copy = home.dir.path().join("backup.sqlite");
        let raw = Connection::open(home.ledger_path()).unwrap();
        raw.execute("VACUUM INTO ?1", [copy.to_str().unwrap()])
            .unwrap();
        drop(raw);
        change(&ledger);
        drop(ledger);
        for end in ["-wal", "-shm"] {
            let side = home.state_dir().join(format!("ledger.sqlite{end}"));
            if side.exists() {
                std::fs::remove_file(side).unwrap();
            }
        }
        // Over the same file, so only the count can tell.
        std::fs::copy(&copy, home.ledger_path()).unwrap();
        let ledger = open_at(&home.ledger_path());
        assert_eq!(devices::marked(&ledger).unwrap().len(), 1);
        let back = Mark::WentBack {
            ended: 0,
            unmarked: 1,
        };
        assert_eq!(check_mark(&ledger).unwrap(), back);
        assert!(devices::marked(&ledger).unwrap().is_empty());
        assert_eq!(check_mark(&ledger).unwrap(), Mark::Kept);
    }
}

/// A home from before this migration: its question has the first seal, and its device acts for nobody.
#[test]
fn an_older_home_keeps_its_questions_and_gives_nobody_a_mark() {
    let home = Home::new();
    std::fs::create_dir_all(home.state_dir()).unwrap();
    let raw = Connection::open(home.ledger_path()).unwrap();
    raw.execute_batch(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY CHECK (version >= 1), name TEXT NOT NULL,
             sha256 TEXT NOT NULL CHECK (length(sha256) = 64), applied_utc TEXT NOT NULL);",
    )
    .unwrap();
    for step in &harness_ledger::MIGRATIONS[..2] {
        raw.execute_batch(step.sql).unwrap();
        raw.execute(
            "INSERT INTO schema_migrations VALUES (?1, ?2, ?3, '2026-12-23T18:00:00.000Z')",
            rusqlite::params![step.version, step.name, common::hash_of(step.sql)],
        )
        .unwrap();
    }
    let record = serde_json::json!({
        "approval_id": "apr-old", "session_id": "sess-old", "project_id": "project-one", "kind": "tool_exec",
        "summary": "Τρέχει μια εντολή", "payload": {}, "payload_sha256": hash('0'), "principal": "owner",
        "target": "shell", "scopes": ["src"], "policy_version": "1.0.0", "nonce": hash('1'), "receipt_mac": hash('a'),
        "expires_at_utc": "2026-12-23T19:00:00Z", "status": "pending", "decision_revision": 0,
        "resolved_by_surface": null, "base_revision": null, "issuer": {"kind": "worker", "id": "w1"},
        "created_at": "2026-12-23T18:00:00Z",
    });
    raw.execute_batch(&format!(
        "INSERT INTO sessions (session_id, surface, mode, model_profile, project_id, status, created_at, updated_at)
             VALUES ('sess-old', 'tui', 'ask', 'default', 'project-one', 'active', '2026-12-23T18:00:00.000Z', '2026-12-23T18:00:00.000Z');
         INSERT INTO pending_approvals (approval_id, session_id, kind, summary, payload_json, payload_sha256, principal, target,
             scopes_json, policy_version, nonce, receipt_mac, expires_at_utc, status, created_at)
             VALUES ('apr-old', 'sess-old', 'tool_exec', 'x', '{{}}', '{0}', 'owner', 'shell', '[\"src\"]', '1.0.0', '{1}', '{2}',
                     '2026-12-23T19:00:00.000Z', 'pending', '2026-12-23T18:00:00.000Z');
         INSERT INTO sealed_approvals (approval_id, record_json, decision_revision) VALUES ('apr-old', '{record}', 0);
         INSERT INTO paired_devices (device_id, device_name, token_sha256, paired_at_utc)
             VALUES ('dev-old', '{GREEK}', '{0}', '2026-12-23T18:00:00.000Z');",
        hash('0'), hash('1'), hash('a'),
    ))
    .unwrap();
    drop(raw);
    let ledger = Ledger::open(
        &home.ledger_path(),
        std::sync::Arc::new(harness_ledger::FixedClock::new(common::START_MS)),
        std::sync::Arc::new(harness_ledger::FixedIds::new()),
    )
    .unwrap();
    let newest = harness_ledger::MIGRATIONS.last().unwrap().version;
    assert_eq!(ledger.schema_version().unwrap(), newest);
    let open = harness_ledger::sealed_approvals::open(&ledger).unwrap();
    assert_eq!(open.good.len(), 1);
    assert_eq!(open.good[0].bound, None);
    assert_eq!(serde_json::to_value(&open.good[0].record).unwrap(), record);
    let device = devices::get(&ledger, "dev-old").unwrap();
    assert_eq!(
        (device.device_name.as_str(), device.owner_mark),
        (GREEK, None)
    );
    assert!(devices::marked(&ledger).unwrap().is_empty());
}
