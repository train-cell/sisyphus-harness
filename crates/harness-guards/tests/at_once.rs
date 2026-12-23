//! How much may work at the same time: a measurement counts only up to what the machine itself says, and less while there is
//! less room.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_guards::at_once::{AtOnce, Machine};
use harness_guards::pressure::{Battery, Level, Reading};

const GIB: u64 = 1 << 30;

const FREE: Reading = Reading {
    memory: Some(Level::Normal),
    memory_free_percent: Some(60),
    memory_total_bytes: Some(16 * GIB),
    load_per_core: Some(0.3),
    gpu_busy_percent: Some(10),
    battery: Battery::None,
    heat: Some(Level::Normal),
};

const fn numbers(runs: u32, sandboxes: u32, test_jobs: u32, cron_jobs: u32) -> AtOnce {
    AtOnce {
        runs,
        sandboxes,
        test_jobs,
        cron_jobs,
    }
}

const fn machine(cores: u32, gib: u64) -> Machine {
    Machine {
        cores,
        memory_bytes: Some(gib * GIB),
    }
}

#[test]
fn nobody_measured_so_the_numbers_are_careful_and_never_zero() {
    let cases = [
        ("a small one", machine(2, 8), numbers(4, 2, 1, 1)),
        ("a large one", machine(18, 128), numbers(8, 8, 4, 1)),
        (
            "many cores and little memory",
            machine(8, 8),
            numbers(4, 2, 2, 1),
        ),
        (
            "one core and little memory",
            machine(1, 1),
            numbers(1, 1, 1, 1),
        ),
        (
            "nobody knows its memory",
            Machine {
                cores: 18,
                memory_bytes: None,
            },
            numbers(2, 1, 1, 1),
        ),
    ];
    for (name, machine, expected) in cases {
        assert_eq!(machine.careful(), expected, "{name}");
    }
}

/// A profile can be wrong, or come from a program that is.
#[test]
fn a_measured_number_is_never_more_than_the_machine_can_hold() {
    let huge = numbers(4096, 4096, 4096, 4096);
    let cases = [
        ("cores decide", machine(4, 128), numbers(8, 4, 4, 8)),
        ("memory decides", machine(64, 8), numbers(4, 2, 2, 4)),
        ("no memory to spare", machine(8, 1), numbers(1, 1, 1, 1)),
        (
            "nobody knows its memory",
            Machine {
                cores: 64,
                memory_bytes: None,
            },
            numbers(2, 1, 1, 2),
        ),
    ];
    for (name, machine, expected) in cases {
        assert_eq!(machine.at_most(huge), expected, "{name}");
    }
    let small = numbers(2, 3, 1, 1);
    assert_eq!(machine(18, 128).at_most(small), small, "a lower one counts");
    assert_eq!(
        machine(18, 128).at_most(numbers(0, 0, 0, 0)),
        numbers(1, 1, 1, 1),
        "zero would stop everything"
    );
}

/// Each number alone would fit. All of them work at the same time, and then the system and the programs of the owner still have
/// what is theirs. Only one of each is always allowed, also on a machine that is too small for it.
#[test]
fn everything_at_once_leaves_the_owner_what_is_kept_for_them() {
    let huge = numbers(4096, 4096, 4096, 4096);
    for cores in [1, 2, 4, 8, 10, 18, 64, 256] {
        for gib in [6, 8, 12, 16, 18, 24, 32, 64, 128, 512] {
            let machine = machine(cores, gib);
            for all in [machine.at_most(huge), machine.careful()] {
                // A test runs in the sandbox, so it is one of the commands, and the largest kind of them.
                let commands = u64::from(all.sandboxes.max(all.test_jobs));
                let needed = u64::from(all.runs) * GIB / 2 + commands * GIB;
                let kept = (4 * GIB).min(gib * GIB / 2).max(gib * GIB / 4);
                assert!(
                    needed + kept <= gib * GIB,
                    "{cores} cores and {gib} GiB: {all:?}"
                );
            }
        }
    }
}

#[test]
fn a_model_may_have_the_memory_that_nobody_else_keeps() {
    assert_eq!(machine(8, 8).most_model_bytes(), Some(4 * GIB));
    assert_eq!(machine(18, 128).most_model_bytes(), Some(96 * GIB));
    let unknown = Machine {
        cores: 8,
        memory_bytes: None,
    };
    assert_eq!(unknown.most_model_bytes(), None, "nobody can say");
}

#[test]
fn less_room_gives_less_and_a_person_always_finds_one_place() {
    let measured = numbers(6, 12, 9, 3);
    let with = |change: &dyn Fn(&mut Reading)| {
        let mut reading = FREE;
        change(&mut reading);
        measured.now(&reading, 0)
    };
    let half = numbers(3, 6, 5, 0);
    let one = numbers(1, 1, 1, 0);
    assert_eq!(with(&|_| {}), measured);
    assert_eq!(with(&|r| r.memory = Some(Level::Warning)), half);
    assert_eq!(with(&|r| r.memory = None), half);
    assert_eq!(with(&|r| r.memory = Some(Level::Critical)), one);
    assert_eq!(with(&|r| r.heat = Some(Level::Warning)), half);
    assert_eq!(with(&|r| r.heat = Some(Level::Critical)), one);
    assert_eq!(with(&|r| r.load_per_core = Some(2.0)), half);
    assert_eq!(with(&|r| r.load_per_core = None), half);
    assert_eq!(with(&|r| r.load_per_core = Some(f64::NAN)), half);
    // Many machines say nothing about heat. That alone changes nothing.
    assert_eq!(with(&|r| r.heat = None), measured);
    // One waiting program for each core is what a good measurement gives, so it only stops work that nobody waits for.
    let no_cron = numbers(6, 12, 9, 0);
    assert_eq!(with(&|r| r.load_per_core = Some(1.5)), no_cron);
    assert_eq!(
        with(&|r| r.battery = Battery::Battery { percent: 5 }),
        no_cron
    );
    assert_eq!(measured.now(&FREE, 1), no_cron, "a person goes first");
}
