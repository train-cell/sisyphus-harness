//! `guards.acquire_lock` and `guards.release_lock` over the socket: locks that end with their connection, and the whole
//! admission of a trial (plan §10.6).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{contract, ok, refused, session, start_calm, start_on_machine, submit};
use common::{Client, Home};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

fn lock(name: &str) -> Value {
    json!([{"kind": "artifact", "name": name}])
}

/// A run of a job of the schedule, so that nobody waits for it.
fn nightly(client: &mut Client) {
    session(client, "sess-cron", "cron");
    submit(
        client,
        contract("run-nightly", "sess-cron", "/Users/example/p", json!({})),
        json!({}),
    );
}

fn trial(command: &str, artifact: &str, run: &str) -> Value {
    json!({"command_id": command, "locks": lock(artifact), "owner": "scheduler",
           "trial": {"cluster_id": "case-1", "artifact_id": artifact, "part": "evolution", "run_id": run}})
}

#[test]
fn a_lock_belongs_to_its_connection_and_ends_with_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut one, mut two) = (home.system(), home.system());
    let ask = json!({"locks": lock("skill.a"), "owner": "one"});
    assert_eq!(
        ok(&mut one, "guards.acquire_lock", ask.clone())["locks"],
        lock("skill.a")
    );
    // The same question again is no second lock, and the disk ignores case.
    ok(&mut one, "guards.acquire_lock", ask.clone());
    let same = json!({"locks": lock("SKILL.A"), "owner": "two"});
    assert_eq!(
        refused(&mut two, "guards.acquire_lock", same.clone()),
        "ERR_LOCKED"
    );
    let release = json!({"locks": lock("skill.a"), "owner": "one"});
    // Nobody lets go of the lock of somebody else.
    assert_eq!(
        ok(&mut two, "guards.release_lock", release.clone())["released"],
        json!(false)
    );
    assert_eq!(
        refused(&mut two, "guards.acquire_lock", same.clone()),
        "ERR_LOCKED"
    );
    assert_eq!(
        ok(&mut one, "guards.release_lock", release)["released"],
        json!(true)
    );
    ok(&mut two, "guards.acquire_lock", same);
    // A client that is gone holds nothing. Its connection needs a moment to notice.
    drop(two);
    let deadline = Instant::now() + Duration::from_secs(120);
    while one
        .call("guards.acquire_lock", ask.clone())
        .get("result")
        .is_none()
    {
        assert!(Instant::now() < deadline, "the lock stayed");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// `daemon status` asks this: it takes nothing, so it cannot make a second program believe that one works already.
#[test]
fn who_holds_a_lock_is_told_without_touching_it_and_nobody_after_its_connection() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut one, mut owner) = (home.system(), home.owner());
    let name = json!({"kind": "resource", "name": "daemon"});
    let holder =
        |client: &mut Client| ok(client, "guards.lock_holder", name.clone())["holder"].clone();
    assert_eq!(holder(&mut owner), Value::Null);
    let ask = json!({"locks": [name], "owner": "daemon-1"});
    let now = || {
        let now = time::OffsetDateTime::now_utc();
        harness_ledger::clock::utc_text(now.unix_timestamp() * 1000 + i64::from(now.millisecond()))
    };
    // Nobody has it, although somebody has just looked.
    let before = now();
    ok(&mut one, "guards.acquire_lock", ask.clone());
    let after = now();
    let found = holder(&mut owner);
    assert_eq!(found["owner"], json!("daemon-1"));
    let since = found["since_utc"].as_str().unwrap().to_owned();
    assert!(since.ends_with('Z') && since.len() == 24, "{since}");
    assert!(
        before <= since && since <= after,
        "{before} {since} {after}"
    );
    // Asking for it again is not a new beginning.
    ok(&mut one, "guards.acquire_lock", ask);
    assert_eq!(holder(&mut owner), found);
    assert_eq!(
        ok(
            &mut owner,
            "guards.lock_holder",
            json!({"kind": "resource", "name": "other"})
        )["holder"],
        Value::Null
    );
    drop(one);
    let deadline = Instant::now() + Duration::from_secs(120);
    while holder(&mut owner) != Value::Null {
        assert!(Instant::now() < deadline, "it is still held");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// One program may hold one connection for many runs. Two of them are two owners.
#[test]
fn two_owners_of_one_connection_do_not_share_a_lock() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut client = home.system();
    let ask = |owner: &str| json!({"locks": lock("skill.a"), "owner": owner});
    ok(&mut client, "guards.acquire_lock", ask("run-1"));
    assert_eq!(
        refused(&mut client, "guards.acquire_lock", ask("run-2")),
        "ERR_LOCKED"
    );
    // The one that was refused cleans up, and the lock of the other stays.
    let released = ok(&mut client, "guards.release_lock", ask("run-2"));
    assert_eq!(released["released"], json!(false));
    assert_eq!(
        refused(&mut client, "guards.acquire_lock", ask("run-2")),
        "ERR_LOCKED"
    );
    let released = ok(&mut client, "guards.release_lock", ask("run-1"));
    assert_eq!(released["released"], json!(true));
    ok(&mut client, "guards.acquire_lock", ask("run-2"));
    // The order of the locks is a rule for each owner, not for the program that carries their calls.
    let project = json!({"locks": [{"kind": "project", "name": "p"}], "owner": "run-1"});
    ok(&mut client, "guards.acquire_lock", project);
}

#[test]
fn only_the_system_takes_locks_and_the_order_is_kept() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let ask = json!({"locks": lock("skill.a"), "owner": "x"});
    assert_eq!(
        refused(&mut home.owner(), "guards.acquire_lock", ask.clone()),
        "ERR_DENIED"
    );
    let mut system = home.system();
    ok(&mut system, "guards.acquire_lock", ask);
    let earlier = json!({"locks": [{"kind": "project", "name": "p"}], "owner": "x"});
    assert_eq!(
        refused(&mut system, "guards.acquire_lock", earlier),
        "ERR_LOCK_ORDER"
    );
    for wrong in [
        json!({"locks": [], "owner": "x"}),
        json!({"locks": [{"kind": "house", "name": "p"}], "owner": "x"}),
        json!({"locks": lock("a"), "owner": "x", "wait_ms": -1}),
        json!({"locks": lock("a"), "owner": "x", "wait_ms": 300_001}),
        json!({"locks": lock("a"), "owner": "x", "colour": 1}),
    ] {
        let answer = system.call("guards.acquire_lock", wrong.clone());
        assert_eq!(answer["error"]["code"], json!(-32602), "{wrong}: {answer}");
    }
}

#[test]
fn a_trial_is_counted_once_for_its_command_and_its_part_rests() {
    let home = Home::new();
    home.switches(true, false);
    let _kernel = start_calm(&home);
    let mut system = home.system();
    nightly(&mut system);
    let first = ok(
        &mut system,
        "guards.acquire_lock",
        trial("cmd-1", "skill.a", "run-nightly"),
    );
    assert_eq!(first["trial"]["cluster_id"], json!("case-1"));
    // The answer was lost and the client comes back on a new connection.
    drop(system);
    let mut system = home.system();
    let deadline = Instant::now() + Duration::from_secs(120);
    let again = loop {
        let answer = system.call(
            "guards.acquire_lock",
            trial("cmd-1", "skill.a", "run-nightly"),
        );
        if let Some(result) = answer.get("result") {
            break result.clone();
        }
        assert_eq!(
            answer["error"]["data"]["code"],
            json!("ERR_LOCKED"),
            "{answer}"
        );
        assert!(Instant::now() < deadline, "the lock stayed");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(again, first);
    assert_eq!(
        refused(
            &mut system,
            "guards.acquire_lock",
            trial("cmd-1", "skill.b", "run-nightly")
        ),
        "ERR_COMMAND_CONFLICT"
    );
    ok(
        &mut system,
        "guards.release_lock",
        json!({"locks": lock("skill.a"), "owner": "scheduler"}),
    );
    assert_eq!(
        refused(
            &mut system,
            "guards.acquire_lock",
            trial("cmd-2", "skill.a", "run-nightly")
        ),
        "ERR_COOLDOWN"
    );
    // The refused trial did not keep the lock.
    ok(
        &mut home.system(),
        "guards.acquire_lock",
        json!({"locks": lock("skill.a"), "owner": "x"}),
    );
    let mut unnamed = trial("", "skill.c", "run-nightly");
    unnamed.as_object_mut().unwrap().remove("command_id");
    let answer = system.call("guards.acquire_lock", unnamed);
    assert_eq!(answer["error"]["code"], json!(-32602), "{answer}");
}

/// The run says `user`. The kernel knows that the run above it is a trial.
#[test]
fn a_client_cannot_hide_where_the_work_comes_from() {
    let home = Home::new();
    home.switches(true, true);
    let _kernel = start_calm(&home);
    let mut system = home.system();
    nightly(&mut system);
    let run = |id: &str| contract(id, "sess-cron", "/Users/example/p", json!({}));
    submit(
        &mut system,
        run("run-trial"),
        json!({"origin_id": "evolve_trial"}),
    );
    let child = json!({"origin_id": "user", "parent_run_id": "run-trial"});
    submit(&mut system, run("run-child"), child);
    for source in ["run-trial", "run-child"] {
        assert_eq!(
            refused(
                &mut system,
                "guards.acquire_lock",
                trial("cmd-1", "skill.a", source)
            ),
            "ERR_ORIGIN_IGNORED"
        );
    }
    let mut lying = trial("cmd-1", "skill.a", "run-child");
    lying["trial"]["origins"] = json!(["user"]);
    let answer = system.call("guards.acquire_lock", lying);
    assert_eq!(answer["error"]["code"], json!(-32602), "{answer}");
    session(&mut system, "sess-eval", "eval");
    let of_eval = contract("run-eval", "sess-eval", "/Users/example/p", json!({}));
    submit(&mut system, of_eval, json!({"origin_id": "user"}));
    assert_eq!(
        refused(
            &mut system,
            "guards.acquire_lock",
            trial("cmd-1", "skill.a", "run-eval")
        ),
        "ERR_ORIGIN_IGNORED"
    );
    ok(
        &mut system,
        "guards.acquire_lock",
        trial("cmd-1", "skill.a", "run-nightly"),
    );
}

#[test]
fn a_trial_needs_its_switch_room_on_the_machine_and_nobody_who_waits() {
    let home = Home::new();
    home.calm();
    home.battery(10);
    let _kernel = start_on_machine(&home, &[]);
    let mut system = home.system();
    nightly(&mut system);
    let ask = |system: &mut Client| {
        refused(
            system,
            "guards.acquire_lock",
            trial("cmd-1", "skill.a", "run-nightly"),
        )
    };
    assert_eq!(ask(&mut system), "ERR_PAUSED");
    home.battery(90);
    wait_for_a_new_reading();
    assert_eq!(ask(&mut system), "ERR_EVOLUTION_OFF");
    home.config("killswitch.json", "[true,true]");
    assert_eq!(ask(&mut system), "ERR_EVOLUTION_OFF");
    home.switches(true, false);
    session(&mut system, "sess-person", "tui");
    submit(
        &mut system,
        contract("run-person", "sess-person", "/Users/example/p", json!({})),
        json!({}),
    );
    assert_eq!(ask(&mut system), "ERR_PAUSED");
    let cancel = json!({"command_id": "cmd-c", "run_id": "run-person", "reason": "enough"});
    ok(&mut home.owner(), "run.cancel", cancel);
    ok(
        &mut system,
        "guards.acquire_lock",
        trial("cmd-1", "skill.a", "run-nightly"),
    );
}

/// The kernel keeps a reading for one second.
fn wait_for_a_new_reading() {
    std::thread::sleep(Duration::from_millis(1100));
}
