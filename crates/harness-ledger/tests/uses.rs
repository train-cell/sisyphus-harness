//! What a run used stands in its record with its end, and only real work counts for a flag (plan §4 rule 6, §10.7).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::desk::{Desk, TALK};
use common::{receipt, runs::key};
use harness_ledger::flags::{self, FlagSetting};
use harness_ledger::lists;
use harness_ledger::retention;
use harness_ledger::runs::{self, CancelRun, EventDraft, FinishRun, RunEventRequest};
use harness_ledger::used::{Used, UsedFlag, UsedPart, UsedParts};
use harness_protocol::contracts_generated::run_generated::{RunEventType, RunState, Surface};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use harness_protocol::decode::decode;
use serde_json::{Value, json};

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const REPAIR: &str = "runtime.check_repair";
const SKILLS: &str = "skills.fitting";

fn used(model: &str, flags: &[(&str, i64)], parts: &[(&str, Option<i64>)]) -> Used {
    let flags = flags.iter().map(|(id, times)| UsedFlag {
        flag_id: (*id).into(),
        times: *times,
    });
    let parts = parts.iter().map(|(id, tokens)| UsedPart {
        part_id: (*id).into(),
        tokens: *tokens,
    });
    Used {
        model_id: model.into(),
        flags: flags.collect(),
        parts: parts.collect(),
        offered: vec![],
    }
}

fn offering(ids: &[&str]) -> Used {
    Used {
        offered: ids.iter().map(|id| (*id).into()).collect(),
        ..used("small", &[], &[("skill.a", None)])
    }
}

fn end(desk: &Desk, run: &str, used: Option<&Used>) -> harness_ledger::Result<RunState> {
    end_as(desk, run, None, used)
}

/// It fails when a reason is given.
fn end_as(
    desk: &Desk,
    run: &str,
    reason: Option<&str>,
    used: Option<&Used>,
) -> harness_ledger::Result<RunState> {
    let (state, outcome) = match reason {
        None => ("succeeded", "passed"),
        Some(_) => ("failed", "failed"),
    };
    let request = FinishRun {
        key: key(&format!("end-{run}")),
        lease_epoch: 0,
        receipt: decode(&receipt(run, state, reason, &[("tests", outcome)])).unwrap(),
    };
    runs::finish_with(desk.ledger(), &request, used).map(|answer| answer.value.state)
}

fn finished(desk: &Desk, run: &str, session: &str, origin: Option<OriginId>, used: &Used) {
    desk.begin_as(run, session, "Διόρθωσε το test", None, origin);
    desk.go(run, RunState::Verifying);
    assert_eq!(end(desk, run, Some(used)).unwrap(), RunState::Succeeded);
}

fn on(desk: &Desk, flag: &str, model: &str) {
    let switch = |value: bool| json!({"kind": "switch", "value": value});
    let setting = FlagSetting {
        flag_id: flag.into(),
        model_id: model.into(),
        value: switch(true),
        default_value: switch(false),
        proven_benefit: false,
        evidence_run_id: None,
        expected: None,
    };
    flags::set(desk.ledger(), &setting).unwrap();
}

fn times(desk: &Desk, flag: &str, model: &str) -> i64 {
    flags::get(desk.ledger(), flag, model)
        .unwrap()
        .times_fired_30d
}

fn events(desk: &Desk, run: &str) -> Vec<Value> {
    let all = runs::events_after(desk.ledger(), run, 0, 100).unwrap();
    all.iter()
        .map(|one| serde_json::to_value(one).unwrap())
        .collect()
}

#[test]
fn what_a_run_used_stands_before_its_end_and_the_observer_is_told() {
    let desk = Desk::new();
    let mut said = used(
        "small",
        &[(REPAIR, 2)],
        &[("rule.learned-0a", None), ("skill.greek-dates", Some(210))],
    );
    said.offered = vec!["skill.money".into()];
    finished(&desk, "run-a", TALK, None, &said);
    let told = events(&desk, "run-a");
    let [.., before, last] = told.as_slice() else {
        panic!("there are too few events")
    };
    assert_eq!(last["event_type"], "done");
    assert_eq!(
        before["payload"],
        json!({"phase": "used", "used": {
            "model_id": "small",
            "flags": [{"flag_id": REPAIR, "times": 2}],
            "parts": [{"part_id": "rule.learned-0a", "tokens": null}, {"part_id": "skill.greek-dates", "tokens": 210}],
            "offered": ["skill.money"]
        }})
    );
    assert_eq!(desk.only().used, Some(said.into()));
}

#[test]
fn a_run_that_did_not_say_it_is_not_one_that_used_nothing() {
    let desk = Desk::new();
    desk.done("run-a", TALK, "Διόρθωσε το test");
    finished(&desk, "run-b", TALK, None, &used("small", &[], &[]));
    let page = desk.unread();
    let said: Vec<_> = page.runs.iter().map(|run| run.used.clone()).collect();
    assert_eq!(said, [None, Some(used("small", &[], &[]).into())]);
}

/// A helper of "first" and "first" itself, which fails. "second" takes the task over from it and ends it.
fn a_task_of_three(desk: &Desk, helper: Option<&Used>) -> Vec<Option<UsedParts>> {
    let with = |parts: &[(&str, Option<i64>)], offered: &[&str]| Used {
        offered: offering(offered).offered,
        ..used("small", &[(REPAIR, 1)], parts)
    };
    let left = Some("provider_overloaded");
    desk.begin("first", TALK, "Διόρθωσε το test", None);
    desk.begin("helper", TALK, "Δες το αρχείο", Some("first"));
    desk.go("helper", RunState::Verifying);
    end(desk, "helper", helper).unwrap();
    let first = with(&[("skill.b", Some(50))], &["skill.a", "skill.c"]);
    desk.go("first", RunState::Verifying);
    end_as(desk, "first", left, Some(&first)).unwrap();
    desk.begin("second", TALK, "Διόρθωσε το test", Some("first"));
    let second = with(&[("skill.a", Some(30)), ("skill.d", None)], &["skill.c"]);
    desk.go("second", RunState::Verifying);
    end(desk, "second", Some(&second)).unwrap();
    let page = desk.unread();
    assert_eq!(common::desk::ids(&page), ["helper", "first", "second"]);
    page.runs.into_iter().map(|run| run.used).collect()
}

#[test]
fn a_task_used_what_its_helpers_and_the_runs_before_it_used() {
    let helper = Used {
        offered: vec!["skill.b".into(), "skill.c".into()],
        ..used("small", &[(REPAIR, 1)], &[("skill.a", Some(100))])
    };
    let told = a_task_of_three(&Desk::new(), Some(&helper));
    let whole = Used {
        offered: vec!["skill.c".into()],
        ..used(
            "small",
            &[(REPAIR, 3)],
            &[
                ("skill.a", Some(130)),
                ("skill.b", Some(50)),
                ("skill.d", None),
            ],
        )
    };
    assert_eq!(told[0], Some(helper.into()));
    assert_eq!(told[2], Some(whole.into()));
}

#[test]
fn nothing_was_idle_in_a_task_of_which_one_run_did_not_say_what_it_used() {
    let told = a_task_of_three(&Desk::new(), None);
    assert_eq!(told[0], None);
    let second = told[2].as_ref().unwrap();
    let ids: Vec<_> = second
        .parts
        .iter()
        .map(|one| one.part_id.as_str())
        .collect();
    assert_eq!(ids, ["skill.a", "skill.b", "skill.d"]);
    assert_eq!(second.offered, Vec::<String>::new());
}

#[test]
fn a_flag_counts_for_its_model_and_for_all_of_them_in_the_last_thirty_days() {
    let desk = Desk::new();
    for model in ["*", "small", "large"] {
        on(&desk, REPAIR, model);
    }
    on(&desk, SKILLS, "*");
    finished(
        &desk,
        "run-a",
        TALK,
        None,
        &used("small", &[(REPAIR, 2)], &[]),
    );
    desk.clock().advance(10 * DAY_MS);
    finished(
        &desk,
        "run-b",
        TALK,
        None,
        &used("large", &[(REPAIR, 3)], &[]),
    );
    finished(
        &desk,
        "run-c",
        TALK,
        None,
        &used("large", &[(REPAIR, 1), (SKILLS, 1)], &[]),
    );
    let now = || ["*", "small", "large"].map(|model| times(&desk, REPAIR, model));
    assert_eq!((now(), times(&desk, SKILLS, "*")), ([6, 2, 4], 1));
    let listed = lists::flags(desk.ledger(), 10, None).unwrap().items;
    let listed: Vec<_> = listed
        .iter()
        .map(|row| {
            (
                row.flag_id.as_str(),
                row.model_id.as_str(),
                row.times_fired_30d,
            )
        })
        .collect();
    assert_eq!(
        listed,
        [
            (REPAIR, "*", 6),
            (REPAIR, "large", 4),
            (REPAIR, "small", 2),
            (SKILLS, "*", 1)
        ]
    );
    // A change of the flag keeps the figure. It is about what has happened.
    on(&desk, REPAIR, "small");
    assert_eq!(now(), [6, 2, 4]);
    // The day of the first run is the thirtieth back, and one day later it is over.
    desk.clock().advance(19 * DAY_MS);
    assert_eq!(now(), [6, 2, 4]);
    desk.clock().advance(DAY_MS);
    assert_eq!(now(), [4, 0, 4]);
}

#[test]
fn only_real_work_counts() {
    let desk = Desk::new();
    on(&desk, REPAIR, "*");
    let said = used("small", &[(REPAIR, 5)], &[("skill.greek-dates", Some(210))]);
    let not_real = [
        OriginId::EvolveTrial,
        OriginId::EvalRun,
        OriginId::Replay,
        OriginId::Test,
        OriginId::CuratorJob,
        OriginId::GrowthTrial,
    ];
    for (at, origin) in not_real.into_iter().enumerate() {
        finished(&desk, &format!("run-{at}"), TALK, Some(origin), &said);
    }
    desk.session("talk-eval", Surface::Eval);
    finished(&desk, "run-eval", "talk-eval", None, &said);
    assert_eq!(times(&desk, REPAIR, "*"), 0);
    // A job that the person has planned is work of the person.
    desk.session("talk-cron", Surface::Cron);
    finished(&desk, "run-cron", "talk-cron", None, &said);
    assert_eq!(times(&desk, REPAIR, "*"), 5);
}

#[test]
fn an_end_that_is_sent_twice_counts_once_and_a_refused_one_not_at_all() {
    let desk = Desk::new();
    on(&desk, REPAIR, "*");
    let said = used("small", &[(REPAIR, 2)], &[]);
    finished(&desk, "run-a", TALK, None, &said);
    assert_eq!(
        end(&desk, "run-a", Some(&said)).unwrap(),
        RunState::Succeeded
    );
    assert_eq!(times(&desk, REPAIR, "*"), 2);
    // The same command with another content is another request.
    let other = used("small", &[(REPAIR, 3)], &[]);
    let refused = end(&desk, "run-a", Some(&other)).unwrap_err();
    assert_eq!(refused.code(), "ERR_COMMAND_CONFLICT");
    // A run that may not end yet has used nothing yet.
    desk.begin("run-b", TALK, "Άλλη δουλειά", None);
    assert!(end(&desk, "run-b", Some(&said)).is_err());
    assert_eq!(times(&desk, REPAIR, "*"), 2);
    assert!(
        !events(&desk, "run-b")
            .iter()
            .any(|event| event["payload"]["phase"] == "used")
    );
}

#[test]
fn a_wrong_word_about_the_use_is_refused_and_the_run_can_still_end() {
    let desk = Desk::new();
    desk.begin("run-a", TALK, "Διόρθωσε το test", None);
    desk.go("run-a", RunState::Verifying);
    let long = "f".repeat(129);
    let many: Vec<_> = (0..257).map(|at| format!("skill.s{at}")).collect();
    let many: Vec<_> = many.iter().map(|id| (id.as_str(), None)).collect();
    let wrong = [
        used("*", &[], &[]),
        used("", &[], &[]),
        used("small", &[(REPAIR, 0)], &[]),
        used("small", &[(REPAIR, 1), (REPAIR, 1)], &[]),
        used("small", &[(&long, 1)], &[]),
        used("small", &[("a\nb", 1)], &[]),
        // The observer reads these names, so no words of a person fit into one.
        used("small", &[("διόρθωσε", 1)], &[]),
        used("small", &[], &[("skill.my secret", None)]),
        used("small", &[], &[("skill.a", Some(-1))]),
        used("small", &[], &[("skill.a", None), ("skill.a", Some(3))]),
        used("small", &[], &many),
        offering(&["skill.a"]),
        offering(&["skill.b", "skill.b"]),
        offering(&["my secret"]),
    ];
    for said in &wrong {
        let refused = end(&desk, "run-a", Some(said)).unwrap_err();
        assert_eq!(refused.code(), "ERR_CONTRACT_RULE", "{said:?}");
    }
    // A provider may call its model what it likes.
    let strange = used(&"Το μοντέλο μου (4 bit)".repeat(23), &[(REPAIR, 1)], &[]);
    assert_eq!(
        end(&desk, "run-a", Some(&strange)).unwrap(),
        RunState::Succeeded
    );
}

#[test]
fn only_the_end_of_a_run_says_what_it_used() {
    let desk = Desk::new();
    desk.begin("run-a", TALK, "Διόρθωσε το test", None);
    let request = RunEventRequest {
        key: None,
        run_id: "run-a".into(),
        lease_epoch: 0,
        draft: EventDraft {
            event_type: RunEventType::Status,
            payload: json!({"phase": "used", "used": used("small", &[], &[("skill.a", Some(5))])}),
            handle: None,
            correlation_id: None,
        },
        next_state: None,
        state_reason: None,
        effects: vec![],
    };
    // Its worker says it too early, and then a person stops the run. A stopped run says nothing.
    let early = runs::append_event(desk.ledger(), &request);
    let stop = CancelRun {
        key: key("stop"),
        run_id: "run-a".into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(desk.ledger(), &stop).unwrap();
    assert_eq!(desk.only().used, None);
    assert_eq!(early.unwrap_err().code(), "ERR_CONTRACT_RULE");
}

#[test]
fn what_a_clock_that_was_ahead_has_dated_is_not_of_the_last_thirty_days() {
    let desk = Desk::new();
    on(&desk, REPAIR, "*");
    let said = used("small", &[(REPAIR, 2)], &[]);
    desk.clock().advance(400 * DAY_MS);
    finished(&desk, "run-a", TALK, None, &said);
    assert_eq!(times(&desk, REPAIR, "*"), 2);
    desk.clock().advance(-400 * DAY_MS);
    assert_eq!(times(&desk, REPAIR, "*"), 0);
    finished(&desk, "run-b", TALK, None, &said);
    assert_eq!(times(&desk, REPAIR, "*"), 2);
}

#[test]
fn a_count_that_does_not_read_takes_no_flag_away() {
    let desk = Desk::new();
    on(&desk, REPAIR, "*");
    on(&desk, SKILLS, "*");
    let said = used("small", &[(REPAIR, 2), (SKILLS, 3)], &[]);
    finished(&desk, "run-a", TALK, None, &said);
    for damage in ["'δύο'", "x'00ff'", "2.5", "9e18"] {
        let connection = rusqlite::Connection::open(desk.file()).unwrap();
        connection
            .execute_batch(&format!(
                "PRAGMA ignore_check_constraints = ON;
                 UPDATE flag_uses SET times = {damage} WHERE flag_id = '{REPAIR}';
                 INSERT INTO flag_uses SELECT flag_id, 'large', day, times FROM flag_uses WHERE flag_id = '{REPAIR}'
                 ON CONFLICT DO UPDATE SET times = excluded.times;"
            ))
            .unwrap();
        let listed = lists::flags(desk.ledger(), 10, None);
        assert_eq!(
            listed.map(|page| page.items.len()).ok(),
            Some(2),
            "{damage}"
        );
        let known = flags::get(desk.ledger(), REPAIR, "*").unwrap();
        assert!(known.times_fired_30d >= 0, "{damage}");
        assert_eq!(times(&desk, SKILLS, "*"), 3, "{damage}");
    }
}

#[test]
fn a_run_counts_only_for_a_model_that_it_has_asked() {
    let desk = Desk::new();
    for model in ["*", "small", "large"] {
        on(&desk, REPAIR, model);
    }
    desk.begin("run-a", TALK, "Διόρθωσε το test", None);
    desk.decide("run-a");
    desk.go("run-a", RunState::Verifying);
    // The kernel has written down that "small" was asked. The run ends all the same.
    let said = used("large", &[(REPAIR, 2)], &[]);
    assert_eq!(
        end(&desk, "run-a", Some(&said)).unwrap(),
        RunState::Succeeded
    );
    let now = || ["*", "small", "large"].map(|model| times(&desk, REPAIR, model));
    assert_eq!(now(), [0, 0, 0]);
    desk.begin("run-b", TALK, "Διόρθωσε το test", None);
    desk.decide("run-b");
    desk.go("run-b", RunState::Verifying);
    end(&desk, "run-b", Some(&used("small", &[(REPAIR, 3)], &[]))).unwrap();
    assert_eq!(now(), [3, 3, 0]);
}

#[test]
fn the_days_that_no_figure_reads_any_more_are_taken_away() {
    let desk = Desk::new();
    on(&desk, REPAIR, "*");
    let rows = || -> i64 {
        let sql = "SELECT count(*) FROM flag_uses";
        rusqlite::Connection::open(desk.file())
            .unwrap()
            .query_row(sql, [], |row| row.get(0))
            .unwrap()
    };
    finished(
        &desk,
        "run-a",
        TALK,
        None,
        &used("small", &[(REPAIR, 2)], &[]),
    );
    desk.clock().advance(29 * DAY_MS);
    finished(
        &desk,
        "run-b",
        TALK,
        None,
        &used("small", &[(REPAIR, 1)], &[]),
    );
    assert_eq!(retention::prune_uses(desk.ledger()).unwrap(), 0);
    assert_eq!((rows(), times(&desk, REPAIR, "*")), (2, 3));
    desk.clock().advance(DAY_MS);
    assert_eq!(retention::prune_uses(desk.ledger()).unwrap(), 1);
    assert_eq!((rows(), times(&desk, REPAIR, "*")), (1, 1));
}
