//! Away mode: it lasts as long as was said and not longer, it ends on a low battery, it allows only what was named, and the
//! program that keeps the machine awake is there exactly as long as the mode is on.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_guards::Code;
use harness_guards::away::{Away, Ended, Keeper, Moment, Plan, Work};
use harness_guards::limits::Cap;
use harness_guards::pressure::Battery;
use nix::fcntl::{FcntlArg, FdFlag, fcntl};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use std::os::fd::AsRawFd;
use std::time::{Duration, Instant};

const MAINS: Battery = Battery::Mains { percent: Some(50) };
const NOW: Moment = Moment {
    wall_ms: 1_798_048_800_000,
    steady_ms: 5_000_000,
};
const HOUR: i64 = 3600 * 1000;

/// A program that does nothing for ten minutes, in the place of the one that keeps the screen on.
fn away() -> Away {
    Away::new(Keeper::Program("/bin/sleep".into(), vec!["600".into()]))
}

fn plan(hours: i64) -> Plan {
    Plan {
        until_ms: NOW.wall_ms + hours * HOUR,
        may_run: vec![Work::Cron],
        limit: Cap::default(),
        reason: None,
    }
}

fn later(hours: i64) -> Moment {
    Moment {
        wall_ms: NOW.wall_ms + hours * HOUR,
        steady_ms: NOW.steady_ms + u64::try_from(hours * HOUR).unwrap(),
    }
}

fn is_alive(pid: u32) -> bool {
    kill(Pid::from_raw(i32::try_from(pid).unwrap()), None).is_ok()
}

fn wait_until(what: &str, is_so: impl Fn() -> bool) {
    let begin = Instant::now();
    while !is_so() {
        assert!(begin.elapsed() < Duration::from_secs(120), "{what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn it_begins_lasts_and_ends_by_itself() {
    let away = away();
    assert!(!away.look(NOW, MAINS).is_on);
    let status = away.begin(plan(2), NOW, MAINS, 0).unwrap();
    assert!(status.is_on && status.keeps_awake);
    let pid = away.keeper_pid().unwrap();
    assert!(is_alive(pid));
    let mut last = later(2);
    last.wall_ms -= 1;
    last.steady_ms -= 1;
    assert!(away.look(last, MAINS).is_on);
    let status = away.look(later(2), MAINS);
    assert!(!status.is_on && !status.keeps_awake);
    assert_eq!(status.ended, Some(Ended::Time));
    assert_eq!(status.ended_ms, Some(later(2).wall_ms));
    // The program was stopped and collected, so its number is free.
    assert!(!is_alive(pid));
    assert_eq!(away.keeper_pid(), None);
}

#[test]
fn a_clock_that_is_set_back_does_not_make_it_longer() {
    let away = away();
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    let back = Moment {
        wall_ms: NOW.wall_ms - 1000 * HOUR,
        ..later(2)
    };
    assert_eq!(away.look(back, MAINS).ended, Some(Ended::Time));
    // The machine slept: the steady clock stood still, and the time of the wall is over.
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    let slept = Moment {
        wall_ms: later(2).wall_ms,
        ..NOW
    };
    assert_eq!(away.look(slept, MAINS).ended, Some(Ended::Time));
}

#[test]
fn below_twenty_percent_it_ends_and_does_not_begin() {
    let away = away();
    away.begin(plan(2), NOW, Battery::Battery { percent: 20 }, 0)
        .unwrap();
    assert!(away.look(NOW, Battery::Battery { percent: 20 }).is_on);
    let status = away.look(NOW, Battery::Battery { percent: 19 });
    assert_eq!((status.is_on, status.ended), (false, Some(Ended::Battery)));
    // More charge does not bring it back: a person begins it.
    assert!(!away.look(NOW, MAINS).is_on);
    for low in [Battery::Battery { percent: 19 }, Battery::Unknown] {
        let error = away.begin(plan(2), NOW, low, 0).unwrap_err();
        assert_eq!(error.code(), Code::AwayRefused);
        assert_eq!(away.keeper_pid(), None);
    }
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    assert_eq!(away.look(NOW, Battery::Unknown).ended, Some(Ended::Battery));
}

#[test]
fn a_person_ends_it_and_a_second_begin_replaces_the_first() {
    let away = away();
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    let first = away.keeper_pid().unwrap();
    let status = away.begin(plan(5), NOW, MAINS, 3).unwrap();
    assert_eq!(status.until_ms, Some(later(5).wall_ms));
    // One program for one mode.
    assert_eq!(away.keeper_pid(), Some(first));
    let status = away.end(later(1));
    assert_eq!((status.is_on, status.ended), (false, Some(Ended::Person)));
    assert!(!is_alive(first));
    assert!(!away.end(later(2)).is_on);
}

/// Somebody who hears a wish late asks whether it is older than the end.
#[test]
fn it_says_when_it_ended_until_the_next_one_begins() {
    let away = away();
    let ended = |now, battery| {
        let status = away.look(now, battery);
        (status.ended, status.ended_ms)
    };
    assert_eq!(ended(NOW, MAINS), (None, None));
    // An end of nothing is no end.
    assert_eq!(away.end(NOW).ended_ms, None);

    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    assert_eq!(ended(later(1), MAINS), (None, None));
    let status = away.end(later(1));
    assert_eq!(status.ended_ms, Some(later(1).wall_ms));
    // Later looks and a second end do not move it.
    away.end(later(3));
    let person = (Some(Ended::Person), Some(later(1).wall_ms));
    assert_eq!(ended(later(4), MAINS), person);

    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    assert_eq!(ended(NOW, MAINS), (None, None));
    let low = Battery::Battery { percent: 19 };
    let battery = (Some(Ended::Battery), Some(later(1).wall_ms));
    assert_eq!(ended(later(1), low), battery);

    // The machine slept over the end, and nobody looked before the morning.
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    let time = (Some(Ended::Time), Some(later(2).wall_ms));
    assert_eq!(ended(later(9), MAINS), time);
    // Somebody has set the clock of the wall back meanwhile.
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    let back = Moment {
        wall_ms: NOW.wall_ms - HOUR,
        ..later(2)
    };
    let set_back = (Some(Ended::Time), Some(back.wall_ms));
    assert_eq!(ended(back, MAINS), set_back);
}

#[test]
fn an_end_that_makes_no_sense_is_refused() {
    let away = away();
    for hours in [0, -1, 24 * 7 + 1] {
        let error = away.begin(plan(hours), NOW, MAINS, 0).unwrap_err();
        assert_eq!(error.code(), Code::InvalidInput, "{hours}");
    }
    away.begin(plan(24 * 7), NOW, MAINS, 0).unwrap();
    let mut endless = plan(1);
    endless.until_ms = i64::MAX;
    assert!(away.begin(endless, NOW, MAINS, 0).is_err());
    // A refused change leaves the mode as it was.
    assert_eq!(away.look(NOW, MAINS).until_ms, Some(later(24 * 7).wall_ms));
}

#[test]
fn while_it_is_on_only_named_work_begins_by_itself() {
    let away = away();
    for work in [Work::Cron, Work::Trials] {
        away.allow(work, NOW, MAINS).unwrap();
    }
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    away.allow(Work::Cron, NOW, MAINS).unwrap();
    let error = away.allow(Work::Trials, NOW, MAINS).unwrap_err();
    assert_eq!(error.code(), Code::AwayRefused);
    // It asks for the end as well, not only when somebody looks at the status.
    away.allow(Work::Trials, later(2), MAINS).unwrap();
}

#[test]
fn its_limit_counts_from_its_begin() {
    let away = away();
    assert_eq!(away.limit(NOW, MAINS), None);
    let cap = Cap {
        max_tokens: Some(500),
        max_cost_usd: None,
    };
    let limited = Plan {
        limit: cap,
        ..plan(2)
    };
    away.begin(limited.clone(), NOW, MAINS, 7).unwrap();
    assert_eq!(away.limit(NOW, MAINS), Some((7, cap)));
    // Asking for more time does not start the count again.
    away.begin(limited, NOW, MAINS, 99).unwrap();
    assert_eq!(away.limit(NOW, MAINS), Some((7, cap)));
    assert_eq!(away.limit(later(2), MAINS), None);
}

#[test]
fn the_reason_of_the_owner_is_shown_until_the_end() {
    let away = away();
    let because = |text: &str| Plan {
        reason: Some(text.into()),
        ..plan(2)
    };
    for wrong in ["", "two\nlines", &"α".repeat(201)] {
        let refused = away.begin(because(wrong), NOW, MAINS, 0).unwrap_err();
        assert_eq!(refused.code(), Code::InvalidInput, "{wrong:?}");
    }
    assert!(!away.look(NOW, MAINS).is_on);
    let status = away.begin(because("στο γραφείο"), NOW, MAINS, 0).unwrap();
    assert_eq!(status.reason.as_deref(), Some("στο γραφείο"));
    away.begin(because(&"α".repeat(200)), NOW, MAINS, 0)
        .unwrap();
    assert_eq!(away.look(later(3), MAINS).reason, None);
}

#[test]
fn a_program_that_dies_is_started_again_and_one_that_is_missing_begins_nothing() {
    let away = away();
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    let first = away.keeper_pid().unwrap();
    kill(
        Pid::from_raw(i32::try_from(first).unwrap()),
        Signal::SIGKILL,
    )
    .unwrap();
    wait_until("the program is started again", || {
        away.look(NOW, MAINS);
        away.keeper_pid().is_some_and(|pid| pid != first)
    });
    assert!(away.look(NOW, MAINS).keeps_awake);

    let broken = Away::new(Keeper::Program(
        "/usr/bin/no-such-program".into(),
        Vec::new(),
    ));
    let error = broken.begin(plan(2), NOW, MAINS, 0).unwrap_err();
    assert_eq!(error.code(), Code::Unavailable);
    assert!(!broken.look(NOW, MAINS).is_on);
}

#[test]
fn the_program_ends_with_its_owner() {
    let away = away();
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    let pid = away.keeper_pid().unwrap();
    drop(away);
    assert!(!is_alive(pid));
}

/// It lives for hours. With a pipe of a command that starts at the same moment it would keep that command waiting.
#[test]
fn the_program_has_no_open_file_of_its_owner() {
    let folder = tempfile::tempdir().unwrap();
    let mark = folder.path().join("ready");
    let file = std::fs::File::open("/dev/null").unwrap();
    fcntl(&file, FcntlArg::F_SETFD(FdFlag::empty())).unwrap();
    // It says whether it has the file. Nothing may be redirected while it asks: the shell of macOS keeps its own input or output under the
    // number 10 meanwhile, and the file of this test can have that number.
    let text = "has=closed; [ -e \"/dev/fd/$1\" ] && has=open; echo \"$has\" > \"$2.new\"
        mv \"$2.new\" \"$2\"; exec sleep 600";
    let number = file.as_raw_fd().to_string();
    let words = ["-c", text, "sh", &number, mark.to_str().unwrap()];
    let away = Away::new(Keeper::Program(
        "/bin/sh".into(),
        words.map(Into::into).to_vec(),
    ));
    away.begin(plan(2), NOW, MAINS, 0).unwrap();
    wait_until("the program says what it has", || mark.exists());
    assert_eq!(std::fs::read_to_string(&mark).unwrap(), "closed\n");
}

/// Where no program is known, the mode works and says that the machine may fall asleep.
#[test]
fn without_a_program_it_says_that_the_machine_may_sleep() {
    let away = Away::new(Keeper::NotSupported);
    let status = away.begin(plan(2), NOW, MAINS, 0).unwrap();
    assert_eq!((status.is_on, status.keeps_awake), (true, false));
}
