//! What away mode does to this computer (plan §13): exactly one program keeps it awake, called as `caffeinate` is, and it ends with the kernel
//! also when the kernel is killed. No test here keeps a computer awake: `common/keeps-awake.sh` stands in for `caffeinate`.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{KEEPS_AWAKE, ok, start_calm, start_on_machine};
use common::{Home, Kernel};
use serde_json::{Value, json};
use std::process::Command;
use std::time::{Duration, Instant};

/// The command lines of the living programs that keep something awake for a kernel with this process number, whoever their parent is now.
fn keepers(kernel: u32) -> Vec<String> {
    let listed = Command::new("/bin/ps")
        .args(["-axww", "-o", "command="])
        .output()
        .unwrap();
    let ends = format!(" -w {kernel}");
    String::from_utf8_lossy(&listed.stdout)
        .lines()
        .filter(|line| line.contains(KEEPS_AWAKE) && line.ends_with(&ends))
        .map(str::to_owned)
        .collect()
}

/// Waits until so many of them live. A program needs a moment to become itself after its start.
fn wait_for(kernel: u32, many: usize) -> Vec<String> {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let found = keepers(kernel);
        if found.len() == many {
            return found;
        }
        assert!(Instant::now() < deadline, "{many} expected: {found:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn until(minutes: i64) -> Value {
    let end = time::OffsetDateTime::now_utc() + time::Duration::minutes(minutes);
    json!(harness_ledger::clock::utc_text(end.unix_timestamp() * 1000))
}

fn status(home: &Home) -> Value {
    ok(&mut home.owner(), "kernel.away_mode_status", json!({}))
}

fn kill(kernel: &mut Kernel) {
    kernel.child.kill().unwrap();
    kernel.child.wait().unwrap();
}

#[test]
fn it_is_one_program_called_as_caffeinate_is_and_a_change_of_the_plan_starts_no_second_one() {
    let home = Home::new();
    let kernel = start_calm(&home);
    let own = kernel.child.id();
    assert!(keepers(own).is_empty(), "nothing before away mode");
    let mut owner = home.owner();
    for minutes in [30, 60, 90] {
        let on = ok(
            &mut owner,
            "kernel.away_mode_set",
            json!({"until_utc": until(minutes)}),
        );
        assert_eq!(on["keeps_awake"], json!(true));
        let found = wait_for(own, 1);
        assert!(
            found[0].ends_with(&format!("{KEEPS_AWAKE} -di -w {own}")),
            "{found:?}"
        );
    }
    ok(
        &mut owner,
        "kernel.away_mode_set",
        json!({"until_utc": null}),
    );
    // The answer comes after the end of the program.
    assert!(keepers(own).is_empty());
}

#[test]
fn a_kernel_that_is_killed_leaves_none_behind_and_the_next_one_does_not_go_on_with_away_mode() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let own = kernel.child.id();
    let set = json!({"until_utc": until(60), "reason": "στη δουλειά"});
    ok(&mut home.owner(), "kernel.away_mode_set", set);
    wait_for(own, 1);
    kill(&mut kernel);
    wait_for(own, 0);

    let next = start_on_machine(&home, &[]);
    let after = status(&home);
    assert_eq!(
        (&after["is_on"], &after["keeps_awake"]),
        (&json!(false), &json!(false))
    );
    assert!(keepers(next.child.id()).is_empty());
}
