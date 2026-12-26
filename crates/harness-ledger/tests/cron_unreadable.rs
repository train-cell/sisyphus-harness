//! A job whose stored row cannot be read (plan §13): it stops only itself, the list names it, and a person can pause it.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use harness_ledger::cron::{
    self, Ending, HistoryQuery, JobRecord, MissedRunPolicy, Moment, NewJob, OriginKind,
};
use harness_ledger::{Ledger, LedgerError, Result, lists};
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use serde_json::{Map, json};

const SCHEDULED: &str = "2026-03-29T00:30:00.000Z";
const LATER: &str = "2026-03-30T00:30:00.000Z";

/// One change of a row, and the member that the list names for it.
const BROKEN: [(&str, &str); 11] = [
    ("trigger_json = '{\"kind\":\"yearly\"}'", "/trigger"),
    ("trigger_json = '{\"kind\":'", "/trigger"),
    ("timezone = '+03:00'", "/timezone"),
    ("quiet_hours_json = '[]'", "/quiet_hours"),
    ("quiet_hours_json = x'00ff'", "/quiet_hours"),
    ("permissions_json = 'null'", "/permissions"),
    ("blueprint_sha256 = 'χωρίς'", "/blueprint_sha256"),
    ("next_run_utc = 'αύριο'", "/next_run_utc"),
    ("asked_utc = 7", "/asked_utc"),
    ("consecutive_failures = 'πολλές'", "/consecutive_failures"),
    ("name = CAST(x'ce9aff1b' AS TEXT)", "/name"),
];

fn register(ledger: &Ledger, name: &str) -> JobRecord {
    let job = NewJob {
        job_id: None,
        name: name.into(),
        trigger: json!({"kind": "cron_expression", "expression": "30 0 * * *"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of(name),
        delivery_channel: Some("chat-1".into()),
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: json!([]),
        next_run_utc: Some(SCHEDULED.into()),
    };
    cron::register(ledger, &job).unwrap()
}

fn damage(ledger: &Ledger, job: &JobRecord, change: &str) {
    let sql = format!("UPDATE cron_jobs SET {change} WHERE job_id = ?1");
    let changed = ledger.write(|tx| Ok(tx.execute(&sql, [&job.job_id])?));
    assert_eq!(changed.unwrap(), 1);
}

fn moment(job: &JobRecord) -> Moment {
    Moment {
        job_id: job.job_id.clone(),
        scheduled_utc: SCHEDULED.into(),
        at_utc: SCHEDULED.into(),
        next_run_utc: Some(LATER.into()),
        answers_utc: None,
        summary: Map::new(),
    }
}

/// A refusal that names the job, for a person and not as a fault of the kernel.
fn assert_says_unreadable<T: std::fmt::Debug>(refused: Result<T>, member: &str) {
    match refused.unwrap_err() {
        LedgerError::ContractRule { path, message } => {
            assert_eq!(path, "/job_id");
            assert!(message.contains(member), "{member}: {message}");
        }
        other => panic!("{member}: {other}"),
    }
}

#[test]
fn an_unreadable_job_is_named_in_the_list_and_the_others_stay() {
    for (change, member) in BROKEN {
        let (_home, ledger) = fresh();
        let jobs = ["πρώτη", "σπασμένη", "τρίτη"].map(|name| register(&ledger, name));
        damage(&ledger, &jobs[1], change);
        let page = lists::cron_jobs(&ledger, 10, None).unwrap();
        assert_eq!(page.items, [jobs[0].clone(), jobs[2].clone()], "{change}");
        let [broken] = page.unreadable.as_slice() else {
            panic!("{change}: {page:?}")
        };
        assert_eq!(
            (
                &broken.job_id,
                broken.enabled,
                broken.delivery_channel.as_deref()
            ),
            (&jobs[1].job_id, true, Some("chat-1")),
            "{change}"
        );
        assert!(
            broken.problem.starts_with(member),
            "{change}: {}",
            broken.problem
        );
        let name = if member == "/name" {
            "Κ\u{fffd}\u{fffd}"
        } else {
            "σπασμένη"
        };
        assert_eq!(broken.name, name, "{change}");
    }
}

#[test]
fn a_page_counts_unreadable_jobs_and_goes_on_behind_them() {
    let (_home, ledger) = fresh();
    let jobs = ["a", "b", "c", "d", "e"].map(|name| register(&ledger, name));
    for job in &jobs[1..3] {
        damage(&ledger, job, "trigger_json = '?'");
    }
    let (mut read, mut unreadable, mut cursor) = (vec![], vec![], None);
    for pages in 1.. {
        let page = lists::cron_jobs(&ledger, 2, cursor.as_deref()).unwrap();
        assert!(page.items.len() + page.unreadable.len() <= 2);
        read.extend(page.items.into_iter().map(|job| job.name));
        unreadable.extend(page.unreadable.into_iter().map(|job| job.name));
        cursor = page.next_cursor;
        if cursor.is_none() {
            assert_eq!(pages, 3);
            break;
        }
    }
    read.sort();
    unreadable.sort();
    assert_eq!(
        (read, unreadable),
        (
            vec!["a".to_owned(), "d".into(), "e".into()],
            vec!["b".to_owned(), "c".into()]
        )
    );
}

/// Damage can hit the ID as well. Nobody can ask for such a job, and the pages go on behind it and end.
#[test]
fn a_job_whose_id_is_damaged_is_in_the_list_and_the_others_stay() {
    for (change, member) in [
        ("job_id = CAST(x'6a6f622dff' AS TEXT)", "/job_id"),
        ("job_id = x'00ff'", "/job_id"),
        ("job_id = NULL", "/job_id"),
        ("job_id = ''", "/job_id"),
        ("job_id = 'job 1'", "/job_id"),
    ] {
        for limit in 1..=4 {
            let (_home, ledger) = fresh();
            let jobs = ["πρώτη", "σπασμένη", "τρίτη"].map(|name| register(&ledger, name));
            damage(&ledger, &jobs[1], change);
            let (mut read, mut unreadable, mut cursor) = (vec![], vec![], None);
            for pages in 1.. {
                assert!(pages <= 4, "{change}, {limit}: the pages do not end");
                let page = lists::cron_jobs(&ledger, limit, cursor.as_deref()).unwrap();
                read.extend(page.items);
                unreadable.extend(page.unreadable);
                cursor = page.next_cursor;
                if cursor.is_none() {
                    break;
                }
            }
            assert_eq!(read, [jobs[0].clone(), jobs[2].clone()], "{change}");
            let [broken] = unreadable.as_slice() else {
                panic!("{change}, {limit}: {unreadable:?}")
            };
            assert_eq!((broken.name.as_str(), broken.enabled), ("σπασμένη", true));
            assert!(broken.problem.starts_with(member), "{}", broken.problem);
        }
    }
}

/// A pause is what a person has left. Whatever would make the job run is refused, and says why.
#[test]
fn an_unreadable_job_can_be_paused_and_does_not_start() {
    for (change, member) in BROKEN {
        let (_home, ledger) = fresh();
        let job = register(&ledger, "σπασμένη");
        damage(&ledger, &job, change);
        let id = job.job_id.as_str();
        assert_says_unreadable(
            ledger.write(|tx| cron::trigger_now_in(&ledger, tx, id, None)),
            member,
        );
        assert_says_unreadable(cron::begin(&ledger, &moment(&job)), member);
        let pause = cron::Pause {
            at_utc: "2026-12-26T10:00:00.000Z".into(),
            by: cron::PausedBy::Owner,
        };
        let stale = ledger.write(|tx| cron::pause_in(tx, id, Some(false), &pause));
        assert_eq!(stale.unwrap_err().code(), "ERR_STALE_BASE");
        let paused = ledger
            .write(|tx| cron::pause_in(tx, id, Some(true), &pause))
            .unwrap();
        assert_eq!(paused, None, "{change}");
        assert!(!lists::cron_jobs(&ledger, 10, None).unwrap().unreadable[0].enabled);
        assert_says_unreadable(
            ledger.write(|tx| cron::resume_in(tx, id, None, None)),
            member,
        );
        assert!(!lists::cron_jobs(&ledger, 10, None).unwrap().unreadable[0].enabled);
    }
}

/// A moment without anybody, or somebody without a moment, is no word about who paused the job. It is named like every other damage, and a new
/// pause writes both halves.
#[test]
fn half_a_pause_is_damage_and_a_new_pause_mends_it() {
    for change in [
        "paused_utc = '2026-12-26T10:00:00.000Z'",
        "paused_by = 'owner'",
    ] {
        let (_home, ledger) = fresh();
        let job = register(&ledger, "μισή");
        damage(&ledger, &job, change);
        let page = lists::cron_jobs(&ledger, 10, None).unwrap();
        assert!(page.items.is_empty(), "{change}: {page:?}");
        assert!(
            page.unreadable[0].problem.starts_with("/paused"),
            "{change}: {}",
            page.unreadable[0].problem
        );
        assert_says_unreadable(cron::begin(&ledger, &moment(&job)), "/paused");
        let pause = cron::Pause {
            at_utc: "2026-12-26T11:00:00.000Z".into(),
            by: cron::PausedBy::Owner,
        };
        ledger
            .write(|tx| cron::pause_in(tx, &job.job_id, Some(true), &pause))
            .unwrap();
        let page = lists::cron_jobs(&ledger, 10, None).unwrap();
        assert_eq!(page.items[0].paused, Some(pause), "{change}");
        assert!(!page.items[0].enabled, "{change}");
    }
}

/// What the job did before stays readable, and a run that goes on can be ended.
#[test]
fn the_history_of_an_unreadable_job_is_read_and_its_run_ends() {
    let (_home, ledger) = fresh();
    let job = register(&ledger, "σπασμένη");
    let begun = cron::begin(&ledger, &moment(&job)).unwrap();
    damage(&ledger, &job, "trigger_json = '{}'");
    let ending = Ending {
        job_id: job.job_id.clone(),
        scheduled_utc: begun.scheduled_utc,
        lease_epoch: 0,
        status: CronStatus::Succeeded,
        at_utc: LATER.into(),
        tokens_used: None,
        delivery_status: None,
        summary: Map::new(),
    };
    cron::end(&ledger, &ending).unwrap();
    let query = |job_id: &str| HistoryQuery {
        job_id: job_id.into(),
        status: None,
        before_utc: None,
        limit: 10,
    };
    let rows = cron::history(&ledger, &query(&job.job_id)).unwrap();
    assert_eq!(rows[0].status, "succeeded");
    let nobody = cron::history(&ledger, &query("job-none"));
    assert_eq!(nobody.unwrap_err().code(), "ERR_NOT_FOUND");
}
