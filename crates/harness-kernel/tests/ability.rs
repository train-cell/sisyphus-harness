//! What this computer can do (plan Appendix J1): who may say it, what is refused, what counts, and what counts when nobody has
//! measured.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::ability::{measured, numbers};
use common::machine::{
    contract, ok, person_with_run, refused, session, start_calm, start_on_machine, submit,
};
use common::work::{code_of, moves, until_lost, worker};
use common::{Client, Home};
use serde_json::{Value, json};

fn stored(home: &Home, change: &str) {
    let raw = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    raw.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
    raw.execute(change, []).unwrap();
}

/// The machine of `Home::calm` has memory for more of them than this.
fn careful_runs() -> Value {
    let cores = std::thread::available_parallelism().unwrap().get();
    json!(cores.clamp(4, 8).min(cores * 2))
}

#[test]
fn nobody_measured_and_the_kernel_says_so_with_careful_numbers() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    for mut client in [home.owner(), home.system()] {
        let answer = ok(&mut client, "ability.hardware", json!({}));
        assert_eq!(answer["newest"], Value::Null);
        let now = &answer["at_once"];
        assert_eq!(now["basis"], json!("careful"));
        assert_eq!(
            (&now["runs"], &now["cron_jobs"]),
            (&careful_runs(), &json!(1))
        );
    }
}

#[test]
fn a_measurement_comes_back_with_its_age_and_its_numbers_count() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let mut profile = measured([2, 1, 1, 1]);
    profile["command_id"] = json!("cmd-1");
    let first = ok(&mut system, "ability.record_hardware", profile.clone());
    assert_eq!(first["kept"], json!(1));
    assert_eq!(ok(&mut system, "ability.record_hardware", profile), first);
    let answer = ok(&mut home.owner(), "ability.hardware", json!({}));
    let newest = &answer["newest"];
    assert_eq!(newest["profile"], measured([2, 1, 1, 1]));
    assert_eq!(newest["changed"], json!([]));
    // The profile says when it was measured: in the past, whenever this test runs.
    assert!(newest["age_seconds"].as_i64().unwrap() > 0, "{newest}");
    assert_eq!(answer["at_once"], numbers("measured", [2, 1, 1, 1]));
    assert_eq!(answer["limits"], answer["at_once"]);
}

#[test]
fn a_number_that_this_machine_cannot_hold_is_not_believed() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([4096, 4096, 4096, 4096]),
    );
    let answer = ok(&mut system, "ability.hardware", json!({}));
    assert_eq!(answer["newest"]["profile"]["limits"]["runs"], json!(4096));
    // The described machine has less than 16 GiB of memory, and 4 GiB of them stay free.
    for name in ["runs", "sandboxes", "cron_jobs"] {
        let number = answer["at_once"][name].as_u64().unwrap();
        assert!((1..=24).contains(&number), "{name}: {answer}");
    }
    assert!(answer["at_once"]["test_jobs"].as_u64().unwrap() <= 12);
    // Whoever shows the limits to a person shows these and not those of the profile.
    assert_eq!(answer["limits"], answer["at_once"]);
}

#[test]
fn a_profile_of_another_computer_is_refused_and_nothing_is_kept() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    for (name, value) in [
        ("os_version", json!("1.0.0")),
        ("cores", json!(3000)),
        ("memory_bytes", json!(1_000_000)),
        (
            "arch",
            json!(if cfg!(target_arch = "aarch64") {
                "x64"
            } else {
                "arm64"
            }),
        ),
        (
            "os",
            json!(if cfg!(target_os = "macos") {
                "linux"
            } else {
                "macos"
            }),
        ),
    ] {
        let mut profile = measured([2, 2, 2, 1]);
        profile["machine"][name] = value;
        let answer = system.call("ability.record_hardware", profile);
        let error = &answer["error"];
        assert_eq!(error["data"]["code"], json!("ERR_CONTRACT_RULE"), "{name}");
        let message = error["message"].as_str().unwrap();
        assert!(message.contains(&format!("/machine/{name}")), "{message}");
    }
    let mut named = measured([2, 2, 2, 1]);
    named["machine"]["host_name"] = json!("studio");
    assert_eq!(
        refused(&mut system, "ability.record_hardware", named),
        "ERR_SCHEMA_UNKNOWN_FIELD"
    );
    let answer = ok(&mut system, "ability.hardware", json!({}));
    assert_eq!(answer["newest"], Value::Null);
}

#[test]
fn only_the_runtime_records_and_a_worker_does_neither() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    assert_eq!(
        refused(
            &mut home.owner(),
            "ability.record_hardware",
            measured([2, 2, 2, 1])
        ),
        "ERR_DENIED"
    );
    let mut system = home.system();
    session(&mut system, "sess-1", "tui");
    let run = contract("run-1", "sess-1", "/Users/example/project", json!({}));
    let submitted = submit(&mut system, run, json!({}));
    let mut worker = Client::connect(&home.socket());
    worker.handshake(submitted["run_token"].as_str());
    for (method, params) in [
        ("ability.record_hardware", measured([2, 2, 2, 1])),
        ("ability.hardware", json!({})),
    ] {
        assert_eq!(refused(&mut worker, method, params), "ERR_DENIED");
    }
}

/// A result counts for this version of the system only.
#[test]
fn after_an_update_of_the_system_the_old_measurement_is_shown_and_does_not_count() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([1, 1, 1, 1]),
    );
    stored(
        &home,
        "UPDATE hardware_profiles SET profile_json = json_set(profile_json, '$.machine.os_version', '1.0.0')",
    );
    let answer = ok(&mut system, "ability.hardware", json!({}));
    assert_eq!(answer["newest"]["changed"], json!(["os_version"]));
    for which in ["limits", "at_once"] {
        assert_eq!(answer[which]["basis"], json!("careful"));
        assert_eq!(answer[which]["runs"], careful_runs());
    }
}

/// The clock was a year ahead at the measurement and is right again. The limits are still those of this computer.
#[test]
fn a_measurement_from_a_time_to_come_counts_and_has_no_age() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let profile = measured([1, 1, 1, 1]);
    ok(&mut system, "ability.record_hardware", profile);
    let later = "UPDATE hardware_profiles SET measured_utc = '2999-12-23T10:00:00.000Z'";
    stored(&home, later);
    let answer = ok(&mut system, "ability.hardware", json!({}));
    assert_eq!(answer["newest"]["age_seconds"], Value::Null);
    assert_eq!(answer["limits"], numbers("measured", [1, 1, 1, 1]));
}

/// Nobody hears that nothing was measured while the row is there and does not read. Work goes on with careful numbers, and the next
/// measurement counts again.
#[test]
fn a_damaged_measurement_is_named_and_stops_no_work() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let profile = || measured([1, 1, 1, 1]);
    assert_eq!(
        ok(&mut system, "ability.hardware", json!({}))["is_damaged"],
        json!(false)
    );
    ok(&mut system, "ability.record_hardware", profile());
    for damage in ["'{'", "CAST(X'7BFF7D' AS TEXT)"] {
        stored(
            &home,
            &format!("UPDATE hardware_profiles SET profile_json = {damage}"),
        );
        let answer = ok(&mut home.owner(), "ability.hardware", json!({}));
        assert_eq!(
            (&answer["is_damaged"], &answer["newest"]),
            (&json!(true), &Value::Null)
        );
        for which in ["limits", "at_once"] {
            assert_eq!(answer[which]["basis"], json!("careful"));
            assert_eq!(answer[which]["runs"], careful_runs());
        }
    }
    session(&mut system, "sess-cron", "cron");
    let run = contract("run-cron", "sess-cron", "/Users/example/p", json!({}));
    submit(&mut system, run, json!({}));
    ok(&mut system, "ability.record_hardware", profile());
    let answer = ok(&mut system, "ability.hardware", json!({}));
    assert_eq!(answer["is_damaged"], json!(false));
    assert_eq!(answer["limits"], numbers("measured", [1, 1, 1, 1]));
}

#[test]
fn the_numbers_fall_while_the_machine_has_less_room() {
    let home = Home::new();
    home.calm();
    home.machine("proc/loadavg", "4000.00 0.05 0.01 1/500 12345\n");
    let _kernel = start_on_machine(&home, &[]);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([2, 2, 2, 2]),
    );
    let answer = ok(&mut system, "ability.hardware", json!({}));
    assert_eq!(answer["at_once"], numbers("measured", [1, 1, 1, 0]));
    assert_eq!(answer["limits"], numbers("measured", [2, 2, 2, 2]));
}

/// Work that nobody waits for does not begin when as many runs live as the machine has room for. A person is never told that.
#[test]
fn a_run_that_nobody_waits_for_begins_only_while_there_is_room_for_another() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([2, 1, 1, 1]),
    );
    session(&mut system, "sess-eval", "eval");
    let of_eval = |id: &str| contract(id, "sess-eval", "/Users/example/p", json!({}));
    submit(&mut system, of_eval("run-1"), json!({}));
    submit(&mut system, of_eval("run-2"), json!({}));
    let third = json!({"command_id": "cmd-run-3", "contract": of_eval("run-3")});
    assert_eq!(
        refused(&mut system, "run.submit", third.clone()),
        "ERR_PAUSED"
    );
    // The first answer comes again, however full it is.
    submit(&mut system, of_eval("run-2"), json!({}));
    person_with_run(&home, "run-person", json!({}));
    let cancel = |run: &str| json!({"command_id": format!("end-{run}"), "run_id": run});
    for run in ["run-1", "run-person"] {
        ok(&mut home.owner(), "run.cancel", cancel(run));
    }
    ok(&mut system, "run.submit", third);
}

/// A run that waits for the one below it does no work meanwhile. If its own place counted against that one, both would wait for
/// ever, and with a single place no run of the background could ever ask for another.
#[test]
fn a_run_below_takes_over_the_place_of_the_run_that_waits_for_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([2, 1, 1, 1]),
    );
    session(&mut system, "sess-eval", "eval");
    let ask = |id: &str, parent: Option<&str>| {
        let contract = contract(id, "sess-eval", "/Users/example/p", json!({}));
        let mut ask = json!({"command_id": format!("cmd-{id}"), "contract": contract});
        if let Some(parent) = parent {
            ask["parent_run_id"] = json!(parent);
        }
        ask
    };
    for run in ["run-1", "run-2"] {
        ok(&mut system, "run.submit", ask(run, None));
    }
    // Both places are taken by runs that only wait now. Each of them gets one run below it, and no second one.
    for run in ["run-1", "run-2"] {
        let below = |number: u8| ask(&format!("{run}-{number}"), Some(run));
        ok(&mut system, "run.submit", below(1));
        assert_eq!(refused(&mut system, "run.submit", below(2)), "ERR_PAUSED");
    }
    assert_eq!(
        refused(&mut system, "run.submit", ask("run-3", None)),
        "ERR_PAUSED"
    );
}

/// A run of the background that stopped takes a place again when it gets a new worker, however it stopped. Otherwise everything that
/// paused, or that a restart of the kernel left without a worker, could come back at the same moment.
#[test]
fn a_run_that_nobody_waits_for_gets_a_new_worker_only_while_there_is_room_for_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([2, 1, 1, 1]),
    );
    session(&mut system, "sess-eval", "eval");
    let of_eval = |id: &str| contract(id, "sess-eval", "/Users/example/p", json!({}));
    let begin = |system: &mut Client, id: &str| {
        let submitted = submit(system, of_eval(id), json!({}));
        worker(&home, submitted["run_token"].as_str().unwrap())
    };
    let mut paused = begin(&mut system, "run-paused");
    for state in ["running", "paused"] {
        ok(&mut paused, "run.append_event", moves("run-paused", state));
    }
    let stopped = [paused, begin(&mut system, "run-crashed")];
    // A person's run stops as well.
    session(&mut system, "sess-person", "tui");
    let of_person = contract("run-person", "sess-person", "/Users/example/p", json!({}));
    submit(&mut system, of_person, json!({}));
    drop(stopped);
    let ask = |run: &str| json!({"command_id": format!("again-{run}"), "run_id": run});
    // Two others take the places as soon as the first two count as lost.
    let begun = until_lost(|| {
        let next = json!({"command_id": "cmd-run-1", "contract": of_eval("run-1")});
        let answer = system.call("run.submit", next);
        let is_full = code_of(&answer) == "ERR_PAUSED";
        if is_full {
            json!({"error": {"data": {"code": "ERR_WORKER_ALIVE"}}})
        } else {
            answer
        }
    });
    let first = worker(&home, begun["result"]["run_token"].as_str().unwrap());
    let _second = begin(&mut system, "run-2");
    for (method, run) in [
        ("run.resume", "run-paused"),
        ("run.take_over", "run-crashed"),
    ] {
        let answer = system.call(method, ask(run));
        assert_eq!(code_of(&answer), "ERR_PAUSED", "{method}: {answer}");
        assert_eq!(answer["error"]["data"]["retry"], json!("safe"));
        let message = answer["error"]["message"].as_str().unwrap();
        assert!(message.contains("room for 2"), "{message}");
    }
    // Nobody tells a person that. The kernel gives this run to its new worker, however full it is.
    let of_person = until_lost(|| system.call("run.take_over", ask("run-person")));
    assert_eq!(of_person["result"]["run"]["lease_epoch"], json!(1));
    let cancel = |run: &str| json!({"command_id": format!("end-{run}"), "run_id": run});
    for run in ["run-1", "run-person"] {
        ok(&mut home.owner(), "run.cancel", cancel(run));
    }
    drop(first);
    let resumed = ok(&mut system, "run.resume", ask("run-paused"));
    assert_eq!(resumed["run"]["state"], json!("queued"));
    let _third = worker(&home, resumed["run_token"].as_str().unwrap());
    assert_eq!(
        refused(&mut system, "run.take_over", ask("run-crashed")),
        "ERR_PAUSED"
    );
    // The first answer comes again, however full it is.
    let repeated = ok(&mut system, "run.resume", ask("run-paused"));
    assert_eq!(repeated, resumed);
}

/// A run and the one below it share one place, whichever of the two comes back. If the run above needed a place of its own, it could
/// not come back to hear the answer.
#[test]
fn a_run_comes_back_above_and_below_a_living_one_without_a_place_of_its_own() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([1, 1, 1, 1]),
    );
    session(&mut system, "sess-eval", "eval");
    let of_eval = |id: &str| contract(id, "sess-eval", "/Users/example/p", json!({}));
    let above = submit(&mut system, of_eval("run-above"), json!({}));
    let above = worker(&home, above["run_token"].as_str().unwrap());
    let more = json!({"parent_run_id": "run-above"});
    let below = submit(&mut system, of_eval("run-below"), more);
    let below = worker(&home, below["run_token"].as_str().unwrap());
    let ask = |id: &str, run: &str| json!({"command_id": id, "run_id": run});
    drop(above);
    let above = until_lost(|| system.call("run.take_over", ask("take-1", "run-above")));
    let _above = worker(&home, above["result"]["run_token"].as_str().unwrap());
    drop(below);
    let below = until_lost(|| system.call("run.take_over", ask("take-2", "run-below")));
    assert_eq!(below["result"]["run"]["lease_epoch"], json!(1), "{below}");
}

/// The session of the calendar says what a run is for. What the run says about itself does not make it a run of a person.
#[test]
fn a_scheduled_run_that_calls_itself_one_of_a_person_waits_for_room_too() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    ok(
        &mut system,
        "ability.record_hardware",
        measured([1, 1, 1, 1]),
    );
    session(&mut system, "sess-cron", "cron");
    let run = |id: &str| contract(id, "sess-cron", "/Users/example/p", json!({}));
    submit(&mut system, run("run-1"), json!({"origin_id": "user"}));
    let second = json!({"command_id": "cmd-2", "contract": run("run-2"), "origin_id": "user"});
    assert_eq!(refused(&mut system, "run.submit", second), "ERR_PAUSED");
}

/// The size of a model is a limit too. Nothing lowers it later, so a size that this computer cannot hold is refused.
#[test]
fn a_model_that_this_computer_cannot_hold_is_refused() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let with = |bytes: u64| {
        let mut profile = measured([1, 1, 1, 1]);
        profile["limits"]["local_model_bytes"] = json!(bytes);
        profile
    };
    let answer = system.call("ability.record_hardware", with(16_000_000_000));
    assert_eq!(
        answer["error"]["data"]["code"],
        json!("ERR_CONTRACT_RULE"),
        "{answer}"
    );
    let message = answer["error"]["message"].as_str().unwrap();
    assert!(message.contains("/limits/local_model_bytes"), "{message}");
    ok(&mut system, "ability.record_hardware", with(10_000_000_000));
}

/// While the system does not say how much memory there is, no size of a model can be believed. A measurement without one is kept.
#[test]
fn a_model_is_refused_while_nobody_knows_the_memory() {
    let home = Home::new();
    home.machine("proc/loadavg", "0.00 0.05 0.01 1/500 12345\n");
    std::fs::create_dir_all(home.machine_folder().join("sys/class/power_supply")).unwrap();
    let _kernel = start_on_machine(&home, &[]);
    let mut system = home.system();
    let mut profile = measured([1, 1, 1, 1]);
    profile["limits"]["local_model_bytes"] = json!(1_000_000_000_u64);
    let answer = system.call("ability.record_hardware", profile.clone());
    let message = answer["error"]["message"].as_str().unwrap();
    assert!(message.contains("/limits/local_model_bytes"), "{message}");
    profile["limits"]["local_model_bytes"] = Value::Null;
    ok(&mut system, "ability.record_hardware", profile);
}
