//! The harness does not run after its own tail: where work comes from, how often one case and one part are tried, and how many
//! trials a day has.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::ledger::{HOUR, NOW, World};
use harness_guards::killswitch::{KillSwitch, Part};
use harness_guards::limits::Trials;
use harness_guards::loops::{self, Ask};
use harness_ledger::runs::{self, CancelRun, CommandKey};
use harness_protocol::contracts_generated::telemetry_generated::OriginId;
use serde_json::json;
use std::sync::Barrier;
use std::sync::atomic::{AtomicUsize, Ordering};

const IGNORED: [OriginId; 6] = [
    OriginId::EvalRun,
    OriginId::EvolveTrial,
    OriginId::GrowthTrial,
    OriginId::CuratorJob,
    OriginId::Replay,
    OriginId::Test,
];

fn ask(cluster: &str, artifact: &str) -> Ask {
    Ask {
        cluster_id: cluster.into(),
        artifact_id: artifact.into(),
        part: Part::Evolution,
        run_id: "of-a-person".into(),
    }
}

/// A home where both parts are on, with a run that a person started.
fn world() -> World {
    let world = World::new();
    switch(&world, true, true);
    world.run("of-a-person", None, &json!({}));
    world
}

fn switch(world: &World, evolution: bool, growth: bool) {
    world.home.write(
        "killswitch.json",
        json!({"evolution_enabled": evolution, "growth_enabled": growth}).to_string(),
    );
}

fn begin(world: &World, limits: &Trials, ask: &Ask) -> &'static str {
    let switch = KillSwitch::of(world.home.path());
    let done = world
        .ledger
        .write(|tx| loops::begin_in(&world.ledger, tx, &switch, limits, ask));
    done.map_or_else(|error| error.code(), |_| "ok")
}

#[test]
fn work_of_a_person_or_a_schedule_may_lead_to_a_trial() {
    let world = world();
    world.run_from("nightly", None, Some(OriginId::CronRun));
    world.run_from("below", Some("nightly"), Some(OriginId::User));
    for (number, run) in ["of-a-person", "nightly", "below"].into_iter().enumerate() {
        let ask = Ask {
            run_id: run.into(),
            ..ask(&format!("case-{number}"), &format!("part-{number}"))
        };
        assert_eq!(begin(&world, &Trials::default(), &ask), "ok", "{run}");
    }
}

/// The run says `user`, and the ledger knows what stands above it.
#[test]
fn work_of_the_harness_for_itself_and_everything_below_it_leads_to_none() {
    let world = world();
    for origin in IGNORED {
        let name = |level: &str| format!("{level}-{origin:?}");
        let (top, child, grandchild) = (name("top"), name("child"), name("grandchild"));
        world.run_from(&top, Some("of-a-person"), Some(origin));
        world.run_from(&child, Some(&top), Some(OriginId::User));
        world.run_from(&grandchild, Some(&child), Some(OriginId::CronRun));
        for run_id in [top, child, grandchild] {
            let ask = Ask {
                run_id,
                ..ask("case", "part")
            };
            assert_eq!(
                begin(&world, &Trials::default(), &ask),
                "ERR_ORIGIN_IGNORED",
                "{}",
                ask.run_id
            );
        }
    }
    // None of them was counted.
    assert_eq!(
        begin(&world, &Trials::default(), &ask("case", "part")),
        "ok"
    );
}

#[test]
fn a_run_that_nobody_knows_leads_to_no_trial() {
    let world = world();
    let ask = Ask {
        run_id: "nobody".into(),
        ..ask("case", "part")
    };
    assert_eq!(begin(&world, &Trials::default(), &ask), "ERR_NOT_FOUND");
}

/// Nobody works for it any more, so a trial in its name would be work that nobody asked for.
#[test]
fn a_run_that_has_ended_begins_no_trial() {
    let world = world();
    let cancel = CancelRun {
        key: CommandKey {
            principal: "owner".into(),
            command_id: "cmd-cancel".into(),
        },
        run_id: "of-a-person".into(),
        reason: "user_cancelled".into(),
        note: None,
    };
    runs::cancel(&world.ledger, &cancel).unwrap();
    let limits = Trials::default();
    assert_eq!(
        begin(&world, &limits, &ask("case", "part")),
        "ERR_INVALID_TRANSITION"
    );
    // It was not counted, so the part does not rest and another run may ask.
    world.run("another", None, &json!({}));
    let ask = Ask {
        run_id: "another".into(),
        ..ask("case", "part")
    };
    assert_eq!(begin(&world, &limits, &ask), "ok");
}

#[test]
fn each_part_has_its_switch_and_a_refused_trial_is_not_counted() {
    let world = world();
    let limits = Trials {
        max_per_day: 1,
        ..Trials::default()
    };
    let grow = Ask {
        part: Part::Growth,
        ..ask("case", "new-part")
    };
    switch(&world, false, true);
    assert_eq!(
        begin(&world, &limits, &ask("case", "part")),
        "ERR_EVOLUTION_OFF"
    );
    switch(&world, true, false);
    assert_eq!(begin(&world, &limits, &grow), "ERR_GROWTH_OFF");
    world.home.write("killswitch.json", "{");
    assert_eq!(
        begin(&world, &limits, &ask("case", "part")),
        "ERR_EVOLUTION_OFF"
    );
    switch(&world, false, true);
    assert_eq!(begin(&world, &limits, &grow), "ok");
}

#[test]
fn a_case_has_three_trials_for_ever() {
    let world = world();
    for (number, part) in ["a", "b", "c"].iter().enumerate() {
        assert_eq!(
            begin(&world, &Trials::default(), &ask("case", part)),
            "ok",
            "{number}"
        );
    }
    assert_eq!(
        begin(&world, &Trials::default(), &ask("case", "d")),
        "ERR_TRIAL_LIMIT"
    );
    world.clock.set(NOW + 1000 * 24 * HOUR);
    assert_eq!(
        begin(&world, &Trials::default(), &ask("case", "d")),
        "ERR_TRIAL_LIMIT"
    );
    assert_eq!(
        begin(&world, &Trials::default(), &ask("another", "d")),
        "ok"
    );
}

#[test]
fn a_part_rests_for_a_day_to_the_millisecond() {
    let world = world();
    let limits = Trials::default();
    assert_eq!(begin(&world, &limits, &ask("one", "Part")), "ok");
    for now in [NOW, NOW + 24 * HOUR - 1, NOW - 1, NOW - 90 * 24 * HOUR] {
        world.clock.set(now);
        // The other spelling is the same folder on the usual disk.
        assert_eq!(begin(&world, &limits, &ask("two", "part")), "ERR_COOLDOWN");
    }
    world.clock.set(NOW + 24 * HOUR);
    assert_eq!(begin(&world, &limits, &ask("two", "part")), "ok");
}

#[test]
fn a_day_has_its_trials_and_a_jump_back_gives_no_more() {
    let world = world();
    let limits = Trials {
        max_per_day: 2,
        ..Trials::default()
    };
    assert_eq!(begin(&world, &limits, &ask("1", "1")), "ok");
    assert_eq!(begin(&world, &limits, &ask("2", "2")), "ok");
    assert_eq!(begin(&world, &limits, &ask("3", "3")), "ERR_TRIAL_LIMIT");
    world.clock.set(NOW - 24 * HOUR);
    assert_eq!(begin(&world, &limits, &ask("3", "3")), "ERR_TRIAL_LIMIT");
    world.clock.set(NOW + 6 * HOUR);
    assert_eq!(begin(&world, &limits, &ask("3", "3")), "ok");
}

#[test]
fn of_many_that_want_the_last_trial_one_gets_it() {
    let world = world();
    let limits = Trials {
        max_per_day: 1,
        ..Trials::default()
    };
    let (won, gate) = (AtomicUsize::new(0), Barrier::new(20));
    std::thread::scope(|scope| {
        for number in 0..20 {
            let (world, limits, won, gate) = (&world, &limits, &won, &gate);
            scope.spawn(move || {
                gate.wait();
                let done = begin(
                    world,
                    limits,
                    &ask(&format!("c{number}"), &format!("a{number}")),
                );
                won.fetch_add(usize::from(done == "ok"), Ordering::SeqCst);
            });
        }
    });
    assert_eq!(won.into_inner(), 1);
}
