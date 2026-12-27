//! Cron: one execution per planned UTC moment, a plan that only goes forward, a stale worker cannot finish. Memory: visibility before
//! indexing, probation and rejection, private paths refused, Greek search.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use common::notes::{confirmed, find, note};
use harness_ledger::Ledger;
use harness_ledger::cron::{
    self, Ending, ExecutionRecord, HistoryQuery, JobRecord, MissedRunPolicy, Moment, NewJob,
    OriginKind, Pause, PausedBy,
};
use harness_ledger::memory::{self, By};
use harness_protocol::contracts_generated::cron_generated::CronStatus;
use serde_json::{Map, Value, json};

const SCHEDULED: &str = "2026-03-29T00:30:00.000Z";
const LATER: &str = "2026-03-29T01:30:00.000Z";
const AFTER: &str = "2026-03-30T00:30:00.000Z";

fn job(name: &str) -> NewJob {
    NewJob {
        job_id: None,
        name: name.into(),
        trigger: serde_json::json!({"kind": "cron_expression", "expression": "30 0 * * *"}),
        timezone: "Europe/Athens".into(),
        origin_kind: OriginKind::Human,
        blueprint_sha256: common::hash_of(name),
        delivery_channel: Some("whatsapp".into()),
        quiet_hours: None,
        missed_run_policy: MissedRunPolicy::Skip,
        permissions: serde_json::json!([]),
        next_run_utc: Some(SCHEDULED.into()),
    }
}

#[test]
fn a_job_has_one_unique_name_and_starts_enabled() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("Καθημερινή σύνοψη")).unwrap();
    assert!(registered.enabled);
    assert_eq!(registered.consecutive_failures, 0);
    assert_eq!(
        cron::register(&ledger, &job("Καθημερινή σύνοψη"))
            .unwrap_err()
            .code(),
        "ERR_COMMAND_CONFLICT"
    );
}

/// The moment `scheduled` as a scheduler decides it one second later, with `next` as the plan after it.
fn moment(job: &JobRecord, scheduled: &str, next: Option<&str>) -> Moment {
    Moment {
        job_id: job.job_id.clone(),
        scheduled_utc: scheduled.into(),
        at_utc: scheduled.replace(":00.000Z", ":01.000Z"),
        next_run_utc: next.map(str::to_owned),
        answers_utc: None,
        summary: Map::new(),
    }
}

fn ending(begun: &ExecutionRecord, status: CronStatus, tokens_used: Option<i64>) -> Ending {
    Ending {
        job_id: begun.job_id.clone(),
        scheduled_utc: begun.scheduled_utc.clone(),
        lease_epoch: begun.lease_epoch,
        status,
        at_utc: begun.started_utc.replace(":01.000Z", ":45.000Z"),
        tokens_used,
        delivery_status: None,
        summary: Map::new(),
    }
}

fn all(ledger: &Ledger, job: &JobRecord) -> Vec<ExecutionRecord> {
    history(ledger, job, None, None, 100).unwrap()
}

fn history(
    ledger: &Ledger,
    job: &JobRecord,
    status: Option<CronStatus>,
    before_utc: Option<&str>,
    limit: u32,
) -> harness_ledger::Result<Vec<ExecutionRecord>> {
    let query = HistoryQuery {
        job_id: job.job_id.clone(),
        status,
        before_utc: before_utc.map(str::to_owned),
        limit,
    };
    cron::history(ledger, &query)
}

fn code<T: std::fmt::Debug>(result: harness_ledger::Result<T>) -> &'static str {
    result.unwrap_err().code()
}

fn members(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(members) => members,
        other => panic!("no object: {other}"),
    }
}

#[test]
fn a_scheduled_moment_is_claimed_once_however_often_it_is_woken() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let first = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(LATER))).unwrap();
    assert_eq!(
        (first.status.as_str(), first.finished_utc.as_deref()),
        ("running", None)
    );
    assert_eq!(first.tokens_used, None, "unknown is not zero");
    for _ in 0..3 {
        let again = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(LATER)));
        assert_eq!(code(again), "ERR_COMMAND_CONFLICT");
    }
    let planned = cron::job(&ledger, &registered.job_id).unwrap();
    assert_eq!(planned.next_run_utc.as_deref(), Some(LATER));
    cron::end(&ledger, &ending(&first, CronStatus::Succeeded, Some(1))).unwrap();
    cron::begin(&ledger, &moment(&registered, LATER, Some(AFTER))).unwrap();
    assert_eq!(
        all(&ledger, &registered).len(),
        2,
        "the next moment is a new logical run"
    );
}

#[test]
fn of_two_schedulers_with_one_moment_one_begins_it() {
    let (home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let begun: usize = std::thread::scope(|scope| {
        let schedulers: Vec<_> = (0..8)
            .map(|_| {
                let path = home.ledger_path();
                let moment = moment(&registered, SCHEDULED, Some(LATER));
                scope.spawn(move || {
                    let own = common::open_at(&path);
                    usize::from(cron::begin(&own, &moment).is_ok())
                })
            })
            .collect();
        schedulers.into_iter().map(|one| one.join().unwrap()).sum()
    });
    assert_eq!(begun, 1);
    assert_eq!(all(&ledger, &registered).len(), 1);
}

#[test]
fn a_moment_before_the_plan_was_decided_already_and_a_clock_set_back_repeats_nothing() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    // One report stands for all missed moments, so the ones before it have no row of their own.
    let skipped = Moment {
        summary: members(json!({"missed": 3})),
        ..moment(&registered, LATER, Some(AFTER))
    };
    let skipped = cron::open(&ledger, &skipped, CronStatus::SkippedMissed).unwrap();
    assert_eq!(skipped.finished_utc.as_ref(), Some(&skipped.started_utc));
    assert_eq!(skipped.summary, json!({"missed": 3}));
    let earlier = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(LATER)));
    assert_eq!(code(earlier), "ERR_COMMAND_CONFLICT");
    let job = cron::job(&ledger, &registered.job_id).unwrap();
    assert_eq!(
        (job.last_run_utc, job.next_run_utc.as_deref()),
        (None, Some(AFTER)),
        "a skipped moment is no run"
    );
}

#[test]
fn a_job_without_a_plan_begins_nothing_and_a_plan_goes_forward() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let back = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(SCHEDULED)));
    assert_eq!(code(back), "ERR_CONTRACT_RULE");
    let early = Moment {
        at_utc: "2026-03-29T00:29:59.000Z".into(),
        ..moment(&registered, SCHEDULED, Some(LATER))
    };
    assert_eq!(code(cron::begin(&ledger, &early)), "ERR_CONTRACT_RULE");
    let last = cron::begin(&ledger, &moment(&registered, SCHEDULED, None)).unwrap();
    cron::end(&ledger, &ending(&last, CronStatus::Succeeded, None)).unwrap();
    let more = cron::begin(&ledger, &moment(&registered, LATER, None));
    assert_eq!(code(more), "ERR_COMMAND_CONFLICT", "a timer runs once");
    let asked = ledger.write(|tx| cron::trigger_now_in(&ledger, tx, &registered.job_id, None));
    let asked = asked.unwrap().asked_utc;
    assert!(asked.is_some(), "a person can still ask for one more run");
}

/// Only a plan that stands at a moment with an execution, or before it, goes on. A second scheduler that comes late moves nothing.
#[test]
fn only_a_plan_that_stands_at_a_decided_moment_passes_it() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let pass = |scheduled: &str, next: Option<&str>| {
        let moment = moment(&registered, scheduled, next);
        ledger
            .write(|tx| cron::pass_decided_in(tx, &moment))
            .unwrap();
        cron::job(&ledger, &registered.job_id).unwrap().next_run_utc
    };
    let plan = pass(SCHEDULED, Some(AFTER));
    assert_eq!(plan.as_deref(), Some(SCHEDULED), "nobody has decided it");
    cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(LATER))).unwrap();
    let plan = pass(SCHEDULED, Some(AFTER));
    assert_eq!(plan.as_deref(), Some(LATER), "the plan is behind it");
    let other = cron::register(&ledger, &job("other")).unwrap();
    ledger
        .write(|tx| cron::resume_in(tx, &registered.job_id, None, Some(SCHEDULED)))
        .unwrap();
    assert_eq!(pass(SCHEDULED, None), None, "nothing comes after it");
    let other = cron::job(&ledger, &other.job_id).unwrap();
    assert_eq!(other.next_run_utc.as_deref(), Some(SCHEDULED));
}

#[test]
fn a_job_runs_once_at_a_time() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let first = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(LATER))).unwrap();
    let second = cron::begin(&ledger, &moment(&registered, LATER, Some(AFTER)));
    assert_eq!(code(second), "ERR_INVALID_TRANSITION");
    cron::end(&ledger, &ending(&first, CronStatus::Cancelled, None)).unwrap();
    cron::begin(&ledger, &moment(&registered, LATER, Some(AFTER))).unwrap();
}

/// Many jobs have the same moment, for example every full hour. The end of one says nothing about the others.
#[test]
fn jobs_with_the_same_moment_end_and_fail_each_for_itself() {
    let (_home, ledger) = fresh();
    let jobs = ["πρωινή", "nightly"].map(|name| cron::register(&ledger, &job(name)).unwrap());
    let begun = jobs.each_ref().map(|job| {
        let mut first = cron::begin(&ledger, &moment(job, SCHEDULED, Some(LATER))).unwrap();
        if job.name == "nightly" {
            let take = |tx: &harness_ledger::Transaction<'_>| {
                cron::take_over_in(tx, &job.job_id, SCHEDULED, 0)
            };
            first = ledger.write(take).unwrap();
        }
        first
    });
    assert_eq!(begun.each_ref().map(|open| open.lease_epoch), [0, 1]);
    for (open, other) in [(&begun[0], &begun[1]), (&begun[1], &begun[0])] {
        let before = cron::job(&ledger, &other.job_id).unwrap();
        let ended = cron::end(&ledger, &ending(open, CronStatus::Failed, None)).unwrap();
        assert_eq!(ended.exec_id, open.exec_id);
        assert_eq!(cron::job(&ledger, &other.job_id).unwrap(), before);
        let failed = cron::job(&ledger, &open.job_id).unwrap();
        assert_eq!(failed.consecutive_failures, 1);
    }
}

#[test]
fn an_execution_ends_only_with_a_status_of_an_end() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let begun = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(LATER))).unwrap();
    for status in [CronStatus::Running, CronStatus::SkippedMissed] {
        let refused = cron::end(&ledger, &ending(&begun, status, None));
        assert_eq!(code(refused), "ERR_CONTRACT_RULE");
    }
    assert_eq!(all(&ledger, &registered), [begun]);
}

#[test]
fn a_paused_job_claims_nothing_and_resumes_on_its_next_moment() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    cron::set_enabled(&ledger, &registered.job_id, false, None).unwrap();
    let paused = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(LATER)));
    assert_eq!(code(paused), "ERR_INVALID_TRANSITION");
    // The new plan leaves the moments of the pause out. Without one the old plan stays.
    let resumed = ledger
        .write(|tx| cron::resume_in(tx, &registered.job_id, Some(false), Some(LATER)))
        .unwrap();
    assert_eq!(resumed.next_run_utc.as_deref(), Some(LATER));
    let kept = cron::set_enabled(&ledger, &registered.job_id, true, Some(true)).unwrap();
    assert_eq!(kept.unwrap().next_run_utc.as_deref(), Some(LATER));
    cron::begin(&ledger, &moment(&registered, LATER, Some(AFTER))).unwrap();
}

/// A plan that a wrong clock left far ahead comes back. That is no resume: the failures stay, a paused job stays paused, and a plan that
/// has changed since the caller saw it is left alone.
#[test]
fn an_active_job_is_planned_again_from_the_plan_that_the_caller_saw() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let begun = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(AFTER))).unwrap();
    cron::end(&ledger, &ending(&begun, CronStatus::Failed, None)).unwrap();
    let again = |saw: &str, next: &str| {
        ledger.write(|tx| cron::plan_again_in(tx, &registered.job_id, saw, next))
    };
    assert_eq!(code(again(LATER, SCHEDULED)), "ERR_STALE_BASE");
    let planned = again(AFTER, LATER).unwrap();
    assert_eq!(
        (
            planned.next_run_utc.as_deref(),
            planned.consecutive_failures
        ),
        (Some(LATER), 1)
    );
    assert_eq!(code(again(AFTER, LATER)), "ERR_STALE_BASE");
    cron::set_enabled(&ledger, &registered.job_id, false, None).unwrap();
    assert_eq!(code(again(LATER, AFTER)), "ERR_INVALID_TRANSITION");
    let kept = cron::job(&ledger, &registered.job_id).unwrap();
    assert_eq!(
        (kept.enabled, kept.next_run_utc.as_deref()),
        (false, Some(LATER))
    );
}

#[test]
fn a_finished_execution_records_its_result_and_failures_in_a_row_are_counted() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let begun = Moment {
        summary: members(json!({"missed": 2, "text": "άρχισε"})),
        ..moment(&registered, SCHEDULED, Some(LATER))
    };
    let first = cron::begin(&ledger, &begun).unwrap();
    let failed = cron::end(
        &ledger,
        &Ending {
            summary: members(json!({"text": "δεν βρέθηκε το αρχείο"})),
            delivery_status: Some("queued".into()),
            ..ending(&first, CronStatus::Failed, Some(120))
        },
    )
    .unwrap();
    assert_eq!(
        (failed.status.as_str(), failed.tokens_used),
        ("failed", Some(120))
    );
    assert_eq!(failed.delivery_status.as_deref(), Some("queued"));
    assert_eq!(
        failed.summary,
        json!({"missed": 2, "text": "δεν βρέθηκε το αρχείο"}),
        "what was said at the start stays"
    );
    let failures = |ledger: &Ledger| {
        let job = cron::job(ledger, &registered.job_id).unwrap();
        (job.consecutive_failures, job.last_run_utc)
    };
    assert_eq!(failures(&ledger), (1, Some(SCHEDULED.into())));
    let second = cron::begin(&ledger, &moment(&registered, LATER, Some(AFTER))).unwrap();
    cron::end(&ledger, &ending(&second, CronStatus::Succeeded, Some(80))).unwrap();
    assert_eq!(failures(&ledger), (0, Some(LATER.into())));
    let twice = cron::end(&ledger, &ending(&second, CronStatus::Succeeded, Some(80)));
    assert_eq!(
        code(twice),
        "ERR_INVALID_TRANSITION",
        "a finished execution is final"
    );
}

#[test]
fn five_failures_in_a_row_pause_a_job_and_a_resume_begins_to_count_again() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let at = |minute: u32| format!("2026-03-29T01:{minute:02}:00.000Z");
    let run = |minute: u32, status: CronStatus| {
        let next = at(minute + 1);
        let begun = cron::begin(&ledger, &moment(&registered, &at(minute), Some(&next))).unwrap();
        cron::end(&ledger, &ending(&begun, status, None)).unwrap();
        let job = cron::job(&ledger, &registered.job_id).unwrap();
        (job.enabled, job.consecutive_failures)
    };
    for failure in 1..=4 {
        assert_eq!(run(failure, CronStatus::Failed), (true, i64::from(failure)));
    }
    // Somebody stopped it: that is neither a failure nor a success.
    assert_eq!(run(5, CronStatus::Cancelled), (true, 4));
    assert_eq!(run(6, CronStatus::Failed), (false, 5));
    let paused = cron::job(&ledger, &registered.job_id).unwrap().paused;
    assert_eq!(paused.unwrap().by, PausedBy::Failures);
    let paused = cron::begin(&ledger, &moment(&registered, &at(7), None));
    assert_eq!(code(paused), "ERR_INVALID_TRANSITION");
    cron::set_enabled(&ledger, &registered.job_id, true, None).unwrap();
    assert_eq!(run(7, CronStatus::Failed), (true, 1));
}

/// The owner pauses a job while its run works, and that run is the fifth in a row that fails: it is still the owner who has paused the job.
#[test]
fn the_failure_of_a_run_takes_no_pause_from_whoever_made_it() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let begin = |minute: u32| {
        let at = |minute: u32| format!("2026-03-29T01:{minute:02}:00.000Z");
        let next = at(minute + 1);
        cron::begin(&ledger, &moment(&registered, &at(minute), Some(&next))).unwrap()
    };
    let fail = |begun: &ExecutionRecord| {
        cron::end(&ledger, &ending(begun, CronStatus::Failed, None)).unwrap();
    };
    for minute in 1..=4 {
        fail(&begin(minute));
    }
    let last = begin(5);
    let paused = cron::set_enabled(&ledger, &registered.job_id, false, None).unwrap();
    let pause = paused.unwrap().paused.unwrap();
    assert_eq!(pause.by, PausedBy::Owner);
    fail(&last);
    let job = cron::job(&ledger, &registered.job_id).unwrap();
    assert_eq!((job.enabled, job.consecutive_failures), (false, 5));
    assert_eq!(job.paused, Some(pause));
}

/// A pause says who made it and when, the first word for it stays, and a resume forgets it.
#[test]
fn a_pause_names_who_made_it_until_the_job_runs_again() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("νυχτερινή")).unwrap();
    assert_eq!(registered.paused, None);
    let pause = |at_utc: &str, by: PausedBy| Pause {
        at_utc: at_utc.into(),
        by,
    };
    let first = pause("2026-12-26T10:00:00.000Z", PausedBy::Program);
    let later = pause("2026-12-26T11:00:00.000Z", PausedBy::Owner);
    for by in [&first, &later] {
        let paused = ledger.write(|tx| cron::pause_in(tx, &registered.job_id, None, by));
        assert_eq!(paused.unwrap().unwrap().paused.as_ref(), Some(&first));
    }
    let resumed = cron::set_enabled(&ledger, &registered.job_id, true, None).unwrap();
    assert_eq!(resumed.unwrap().paused, None);
}

#[test]
fn a_worker_with_an_old_lease_cannot_finish_an_execution() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let begun = cron::begin(&ledger, &moment(&registered, SCHEDULED, Some(LATER))).unwrap();
    let take = |lease| ledger.write(|tx| cron::take_over_in(tx, &begun.job_id, SCHEDULED, lease));
    let taken = take(0).unwrap();
    assert_eq!((taken.lease_epoch, taken.status.as_str()), (1, "running"));
    assert_eq!(code(take(0)), "ERR_STALE_LEASE", "one takes it over");
    let old = cron::end(&ledger, &ending(&begun, CronStatus::Succeeded, Some(1)));
    assert_eq!(code(old), "ERR_STALE_LEASE");
    cron::end(&ledger, &ending(&taken, CronStatus::Failed, None)).unwrap();
    assert_eq!(code(take(1)), "ERR_INVALID_TRANSITION", "it is over");
    let nothing = ledger.write(|tx| cron::take_over_in(tx, &begun.job_id, LATER, 0));
    assert_eq!(code(nothing), "ERR_NOT_FOUND");
}

#[test]
fn the_history_is_given_in_pages_and_by_status() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    let skipped = moment(&registered, SCHEDULED, Some(LATER));
    cron::open(&ledger, &skipped, CronStatus::SkippedQuiet).unwrap();
    cron::begin(&ledger, &moment(&registered, LATER, Some(AFTER))).unwrap();
    let moments = |status, before, limit| -> Vec<String> {
        let page = history(&ledger, &registered, status, before, limit).unwrap();
        page.into_iter().map(|one| one.scheduled_utc).collect()
    };
    assert_eq!(moments(None, None, 10), [LATER, SCHEDULED]);
    assert_eq!(moments(None, None, 1), [LATER]);
    assert_eq!(moments(None, Some(LATER), 1), [SCHEDULED]);
    assert_eq!(moments(Some(CronStatus::Running), None, 10), [LATER]);
    let none = history(&ledger, &registered, None, None, 0);
    assert_eq!(code(none), "ERR_CONTRACT_RULE");
    let stranger = JobRecord {
        job_id: "job-of-nobody".into(),
        ..registered
    };
    let nobody = history(&ledger, &stranger, None, None, 1);
    assert_eq!(code(nobody), "ERR_NOT_FOUND");
}

#[test]
fn a_scheduled_moment_that_is_not_utc_is_refused() {
    let (_home, ledger) = fresh();
    let registered = cron::register(&ledger, &job("daily")).unwrap();
    for wrong in ["2026-03-29 00:30", "2026-03-29T00:30:00+02:00", "αύριο"] {
        let moment = Moment {
            at_utc: LATER.into(),
            ..moment(&registered, wrong, None)
        };
        assert_eq!(
            code(cron::begin(&ledger, &moment)),
            "ERR_CONTRACT_RULE",
            "{wrong}"
        );
    }
}

#[test]
fn private_and_escaping_paths_are_refused_before_anything_is_indexed() {
    let (_home, ledger) = fresh();
    for path in [
        "private/20_semantic/diary.md",
        "20_semantic/private/x.md",
        // The same folder on the usual macOS disk.
        "Private/diary.md",
        "20_semantic/PRIVATE/x.md",
        "20_semantic/../outside.md",
        "/20_semantic/x.md",
        "",
    ] {
        let draft = memory::NoteDraft {
            note_id: "note-1".into(),
            ..note(path, "t", "σώμα")
        };
        let error = memory::upsert(&ledger, &draft).unwrap_err();
        assert_eq!(error.code(), "ERR_CONTRACT_RULE", "{path:?} is refused");
    }
    assert!(find(&ledger, "σώμα", false).is_empty());
}

#[test]
fn greek_search_finds_a_note_without_its_accents_and_stays_in_its_project() {
    let (_home, ledger) = fresh();
    confirmed(
        &ledger,
        &note(
            "20_semantic/synopsi.md",
            "Σίσυφος",
            "Η μνήμη του Σίσυφου είναι καλή",
        ),
    );
    assert_eq!(find(&ledger, "μνημη", true).len(), 1);
    assert_eq!(find(&ledger, "ΣΙΣΥΦΟΥ", true).len(), 1);
    assert!(
        memory::search(
            &ledger,
            &memory::Search {
                project_id: "project-two",
                query: "μνημη",
                words: &memory::words("μνημη"),
                for_ai: true,
                limit: 10,
                among: None,
            }
        )
        .unwrap()
        .is_empty()
    );
}

#[test]
fn a_probationary_note_is_not_retrieved_by_the_ai_until_it_is_approved() {
    let (_home, ledger) = fresh();
    let draft = note(
        "20_semantic/proposal.md",
        "Πρόταση",
        "νέος κανόνας για τον χρήστη",
    );
    let proposed = memory::upsert(&ledger, &draft).unwrap();
    assert!(find(&ledger, "κανόνας", true).is_empty());
    assert_eq!(
        find(&ledger, "κανόνας", false).len(),
        1,
        "a person still sees it"
    );
    let claim = &proposed.content_sha256;
    memory::approve(&ledger, &proposed.note_id, claim, By::Owner).unwrap();
    assert_eq!(find(&ledger, "κανόνας", true).len(), 1);
    assert_eq!(
        memory::approve(&ledger, &proposed.note_id, claim, By::Owner)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_note_marked_for_no_ai_is_never_retrieved_by_the_ai() {
    let (_home, ledger) = fresh();
    let mut draft = note(
        "10_episodic/private-ish.md",
        "Σημείωση",
        "μυστική λεπτομέρεια",
    );
    draft.ai_visible = false;
    memory::upsert(&ledger, &draft).unwrap();
    assert!(find(&ledger, "μυστική", true).is_empty());
    assert_eq!(find(&ledger, "μυστική", false).len(), 1);
}

#[test]
fn a_rejected_note_is_kept_for_inspection_and_stays_rejected_when_it_is_read_in_again() {
    let (_home, ledger) = fresh();
    let stored = memory::upsert(
        &ledger,
        &note("20_semantic/wrong.md", "Λάθος", "λάθος γεγονός"),
    )
    .unwrap();
    let claim = &stored.content_sha256;
    let rejected =
        memory::reject(&ledger, &stored.note_id, claim, "διορθώθηκε", By::Owner).unwrap();
    assert!(rejected.valid_to.is_some());
    assert_eq!(rejected.expired_reason.as_deref(), Some("διορθώθηκε"));
    assert!(find(&ledger, "λάθος", true).is_empty());
    memory::upsert(
        &ledger,
        &note("20_semantic/wrong.md", "Λάθος", "λάθος γεγονός"),
    )
    .unwrap();
    assert!(
        find(&ledger, "λάθος", true).is_empty(),
        "re-reading it does not revive it"
    );
    assert_eq!(
        memory::reject(&ledger, &stored.note_id, claim, "ξανά", By::Owner)
            .unwrap_err()
            .code(),
        "ERR_INVALID_TRANSITION"
    );
}

#[test]
fn a_changed_note_is_found_by_its_new_text_and_not_its_old_one() {
    let (_home, ledger) = fresh();
    memory::upsert(
        &ledger,
        &note("20_semantic/change.md", "Αλλαγή", "παλιό κείμενο εδώ"),
    )
    .unwrap();
    memory::upsert(
        &ledger,
        &note("20_semantic/change.md", "Αλλαγή", "νέο κείμενο εκεί"),
    )
    .unwrap();
    assert!(find(&ledger, "παλιό", false).is_empty());
    assert_eq!(find(&ledger, "νέο", false).len(), 1);
}

#[test]
fn an_empty_search_is_refused() {
    let (_home, ledger) = fresh();
    for (query, limit) in [("  ", 10), ("?!", 10), ("λέξη", 0), ("λέξη", 101)] {
        let asked = memory::Search {
            project_id: "project-one",
            query,
            words: &memory::words(query),
            for_ai: true,
            limit,
            among: None,
        };
        let refused = memory::search(&ledger, &asked).unwrap_err();
        assert_eq!(refused.code(), "ERR_CONTRACT_RULE", "{query:?} {limit}");
    }
}

#[test]
fn a_search_hit_carries_a_passage_and_the_parts_of_its_score_each_from_zero_to_one() {
    let (_home, ledger) = fresh();
    confirmed(
        &ledger,
        &note(
            "20_semantic/synopsi-hit.md",
            "Σίσυφος",
            "Η μνήμη του Σίσυφου είναι καλή",
        ),
    );
    let hits = find(&ledger, "μνημη", true);
    assert_eq!(hits.len(), 1, "one note matches");
    let hit = &hits[0];
    assert_eq!(hit.rel_path, "20_semantic/synopsi-hit.md");
    // The passage is the original text of the note: the capitals and accents of the body, not the folded index.
    assert_eq!(hit.passage, "Η μνήμη του Σίσυφου είναι καλή");
    assert!(!hit.stale, "a note that has not expired is not stale");
    assert_eq!(
        hit.search_mode, "keyword",
        "keyword is the only mode before embeddings"
    );
    assert_eq!(hit.score.semantic, None, "no embedding was used");
    assert_eq!(
        hit.score.reason, "the words, with other accents or signs between them",
        "the question had no accents"
    );
    for part in [hit.score.lexical, hit.score.exact_terms, hit.score.fused] {
        assert!(
            (0.0..=1.0).contains(&part),
            "every part is from 0 to 1: {part}"
        );
    }
    assert!(
        hit.score.lexical > 0.0,
        "the keyword part is positive for a match"
    );
    assert!(hit.conflicts_with.is_empty());
}
