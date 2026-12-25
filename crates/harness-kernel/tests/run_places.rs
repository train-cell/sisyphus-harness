//! Of the runs of one task no two write in one place at once (decision D32), against the real kernel and real commands: a command that was
//! told to stop writes on for some seconds, and until then its place is not free, whoever asks and whatever ended its run.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::below::{LEAD, STUBBORN, begin, cancel, command, lines, refusal, wait_for_lines, wish};
use common::machine::{
    contract, copy_of, ok, project, refused, repository, session, start_calm, start_on_machine,
    submitted_in,
};
use common::{Client, Home, work};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

/// The first answer to a wish that is not `ERR_WRITE_TAKEN`, and how many lines the log has then.
fn when_free(home: &Home, run: &str, root: &Path, above: &str) -> (Value, usize) {
    let mut body = wish(run, root, &json!({"editable_scope": ["src"]}));
    body["contract"]["session_id"] = json!(format!("sess-{LEAD}"));
    body["parent_run_id"] = json!(above);
    let begun = Instant::now();
    loop {
        let answer = home.system().call("run.submit", body.clone());
        if answer.get("result").is_some() {
            return (answer["result"].clone(), lines(root));
        }
        assert_eq!(work::code_of(&answer), "ERR_WRITE_TAKEN", "{answer}");
        assert!(begun.elapsed() < Duration::from_secs(90), "{answer}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A helper with a command that writes, and its token.
fn writing_helper(home: &Home, root: &Path) -> (String, impl FnOnce() -> Value + Send + use<>) {
    let mut system = home.system();
    session(&mut system, "sess-run-a", "tui");
    let wish = wish("run-a", root, &json!({"editable_scope": ["src"]}));
    let grant = ok(&mut system, "run.submit", wish);
    let token = grant["run_token"].as_str().unwrap().to_owned();
    (token, command(home, "run-a", STUBBORN))
}

/// The wish to end a run as failed while its command still runs.
fn failed(home: &Home, run: &str) -> Value {
    let review = ok(&mut home.system(), "run.review", json!({"run_id": run}));
    let effect = &review["effects"][0];
    let mut receipt = work::receipt(run, "failed", Some("model_unavailable"), "failed");
    receipt["approvals"] = json!([effect["approval_id"]]);
    receipt["outstanding_effects"] = json!([{
        "effect_id": effect["effect_id"], "run_id": run, "kind": effect["kind"], "target": effect["target"],
        "state": effect["state"], "approval_id": effect["approval_id"],
    }]);
    json!({"command_id": format!("end-{run}"), "run_id": run, "receipt": receipt})
}

fn patient(mut client: Client) -> Client {
    client.wait_up_to(Duration::from_secs(60));
    client
}

#[test]
fn the_place_of_a_lost_helper_is_free_when_its_command_has_ended() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    let (_, run) = writing_helper(&home, &root);
    let written = std::thread::scope(|scope| {
        let running = scope.spawn(run);
        wait_for_lines(&root);
        let closing = scope.spawn(|| {
            let mut owner = patient(home.owner());
            let close = json!({"command_id": "cmd-close", "run_id": "run-a"});
            work::ok(work::until_lost(|| owner.call("run.close", close.clone())));
        });
        let (_, written) = when_free(&home, "run-b", &root, LEAD);
        closing.join().unwrap();
        running.join().unwrap();
        written
    });
    assert_eq!(
        lines(&root),
        written,
        "the closed helper wrote on in the place of the next one"
    );
    // What became of the command is for a person to say.
    let effect =
        || ok(&mut home.system(), "run.review", json!({"run_id": "run-a"}))["effects"][0].clone();
    assert_eq!(effect()["state"], json!("unknown"));
    let settle =
        json!({"command_id": "cmd-look", "run_id": "run-a", "effect_id": effect()["effect_id"]});
    ok(&mut home.owner(), "run.reconcile", settle);
    assert_eq!(effect()["state"], json!("reconciled"));
}

/// The next worker gets the run, and before the old command has ended somebody cancels it.
#[test]
fn the_place_of_a_run_that_changed_hands_is_free_when_its_old_command_has_ended() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    let (_, run) = writing_helper(&home, &root);
    let written = std::thread::scope(|scope| {
        let running = scope.spawn(run);
        wait_for_lines(&root);
        let taking = scope.spawn(|| {
            let mut system = patient(home.system());
            let take = json!({"command_id": "cmd-take", "run_id": "run-a"});
            work::ok(work::until_lost(|| {
                system.call("run.take_over", take.clone())
            }));
        });
        let run = || ok(&mut home.system(), "run.get", json!({"run_id": "run-a"}));
        while run()["lease_epoch"] == json!(0) {
            std::thread::sleep(Duration::from_millis(5));
        }
        cancel(&home, "run-a");
        let (_, written) = when_free(&home, "run-b", &root, LEAD);
        taking.join().unwrap();
        running.join().unwrap();
        written
    });
    assert_eq!(
        lines(&root),
        written,
        "the old worker wrote on in the place of run-b"
    );
    let review = ok(&mut home.system(), "run.review", json!({"run_id": "run-a"}));
    assert_eq!(review["effects"][0]["state"], json!("unknown"), "{review}");
}

#[test]
fn whoever_takes_over_waits_for_the_command_of_the_failed_run() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    let (token, run) = writing_helper(&home, &root);
    let written = std::thread::scope(|scope| {
        let running = scope.spawn(run);
        wait_for_lines(&root);
        let ending = scope.spawn(|| {
            let mut worker = patient(work::worker(&home, &token));
            work::ok(worker.call("run.append_event", work::moves("run-a", "running")));
            work::ok(worker.call("run.finish", failed(&home, "run-a")));
        });
        let state = || ok(&mut home.system(), "run.get", json!({"run_id": "run-a"}));
        while state()["state"] != json!("failed") {
            std::thread::sleep(Duration::from_millis(5));
        }
        let (_, written) = when_free(&home, "run-a2", &root, "run-a");
        ending.join().unwrap();
        running.join().unwrap();
        written
    });
    assert_eq!(
        lines(&root),
        written,
        "the failed run wrote on in the place of the next one"
    );
}

/// The other order of `the_lead_writes_nothing_where_its_helper_works`.
#[test]
fn a_helper_gets_no_place_in_which_a_command_of_its_lead_writes() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::write(root.join("src/one"), "").unwrap();
    repository(&root);
    let copy = copy_of(&home, &root, "copy");
    submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    let run = command(&home, LEAD, STUBBORN);
    std::thread::scope(|scope| {
        let running = scope.spawn(run);
        wait_for_lines(&root);
        let taken = refusal(&home, "run-a", &root, &json!({"editable_scope": ["src"]}));
        assert_eq!(taken["data"]["code"], json!("ERR_WRITE_TAKEN"), "{taken}");
        // In a copy it disturbs nobody, and neither does one that only looks.
        begin(&home, "run-b", &copy, &["src"]);
        begin(&home, "run-c", &root, &[]);
        cancel(&home, LEAD);
        running.join().unwrap();
    });
}

/// The answer of `run.finish` waits for a stubborn command of a helper. The own command of the run is not left alone until then.
#[test]
fn the_own_command_of_a_run_that_has_ended_stops_at_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    std::fs::write(root.join("src/one"), "").unwrap();
    repository(&root);
    let copy = copy_of(&home, &root, "copy");
    let lead = submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    begin(&home, "run-a", &copy, &["src"]);
    let gentle = command(
        &home,
        LEAD,
        "while :; do echo a >> src/log; sleep 0.1; done",
    );
    let stubborn = command(&home, "run-a", STUBBORN);
    std::thread::scope(|scope| {
        let own = scope.spawn(move || {
            gentle();
            Instant::now()
        });
        let below = scope.spawn(move || {
            stubborn();
            Instant::now()
        });
        wait_for_lines(&root);
        wait_for_lines(&copy);
        let mut worker = patient(work::worker(&home, lead["run_token"].as_str().unwrap()));
        work::ok(worker.call("run.append_event", work::moves(LEAD, "running")));
        work::ok(worker.call("run.finish", failed(&home, LEAD)));
        let (own, below) = (own.join().unwrap(), below.join().unwrap());
        assert!(own < below, "it waited for the command of the helper");
        assert!(below - own > Duration::from_secs(2), "{:?}", below - own);
    });
}

/// The kernel runs the command and knows when it has ended. A word of the worker does not free the place before.
#[test]
fn a_worker_does_not_settle_a_command_that_still_runs() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    let (token, run) = writing_helper(&home, &root);
    let written = std::thread::scope(|scope| {
        let running = scope.spawn(run);
        wait_for_lines(&root);
        let review = ok(&mut home.system(), "run.review", json!({"run_id": "run-a"}));
        for outcome in ["confirmed", "unknown"] {
            let settle = json!({"command_id": format!("cmd-{outcome}"), "run_id": "run-a",
                                "effect_id": review["effects"][0]["effect_id"], "outcome": outcome});
            let mut worker = work::worker(&home, &token);
            assert_eq!(
                refused(&mut worker, "run.settle_effect", settle),
                "ERR_PAUSED"
            );
        }
        cancel(&home, "run-a");
        let (_, written) = when_free(&home, "run-b", &root, LEAD);
        running.join().unwrap();
        written
    });
    assert_eq!(
        lines(&root),
        written,
        "run-a wrote on in the place of run-b"
    );
}

/// Another program holds the ledger just when a command has ended, so nobody can write down how. The place does not stay taken for ever.
#[test]
fn an_end_that_could_not_be_written_down_is_written_later() {
    let home = Home::new();
    home.calm();
    let go = home.marker("go");
    let hold = format!("kernel.sandbox.after_run:{}", go.display());
    let _kernel = start_on_machine(&home, &[("HARNESS_HOLD", &hold)]);
    let root = project(&home);
    let lead = submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    let run = command(&home, LEAD, "for i in 1 2 3; do echo a >> src/log; done");
    std::thread::scope(|scope| {
        let running = scope.spawn(run);
        let has_ended = home.marker("go.here");
        while !has_ended.exists() {
            std::thread::sleep(Duration::from_millis(5));
        }
        let ledger = home.path().join("state/ledger.sqlite");
        let other = rusqlite::Connection::open(ledger).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        std::fs::write(&go, "").unwrap();
        assert_eq!(work::code_of(&running.join().unwrap()), "ERR_LOCKED");
        other.execute_batch("ROLLBACK").unwrap();
    });
    // No worker says what became of it, and nobody ends the run.
    let review = || ok(&mut home.system(), "run.review", json!({"run_id": LEAD}));
    let begun = Instant::now();
    while review()["effects"][0]["state"] == json!("dispatched") {
        assert!(begun.elapsed() < Duration::from_secs(60), "{}", review());
        std::thread::sleep(Duration::from_millis(50));
    }
    let effect = review()["effects"][0].clone();
    assert_eq!(effect["state"], json!("unknown"), "{effect}");
    // Then the owner can look at it, the run goes on, and a helper gets the place.
    let look = json!({"command_id": "cmd-look", "run_id": LEAD, "effect_id": effect["effect_id"]});
    ok(&mut home.owner(), "run.reconcile", look);
    let mut worker = work::worker(&home, lead["run_token"].as_str().unwrap());
    work::ok(worker.call("run.append_event", work::moves(LEAD, "running")));
    when_free(&home, "run-a", &root, LEAD);
}

/// A run has failed, another one took over and works. The end of the first one is asked for once more: its caller had heard no answer.
fn asked_twice(method: &str) {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let lead = submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    let mut caller = if method == "run.close" {
        patient(home.owner())
    } else {
        patient(work::worker(&home, lead["run_token"].as_str().unwrap()))
    };
    let mut wish_of_end = json!({"command_id": "cmd-end", "run_id": LEAD});
    if method == "run.finish" {
        work::ok(caller.call("run.append_event", work::moves(LEAD, "running")));
        wish_of_end["receipt"] = work::receipt(LEAD, "failed", Some("model_unavailable"), "failed");
    }
    let first = work::ok(work::until_lost(|| {
        caller.call(method, wish_of_end.clone())
    }));
    let (next, _) = when_free(&home, "run-next", &root, LEAD);
    let mut worker = work::worker(&home, next["run_token"].as_str().unwrap());
    work::ok(worker.call("run.append_event", work::moves("run-next", "running")));
    when_free(&home, "run-helper", &root, "run-next");
    let run = command(
        &home,
        "run-helper",
        "for i in 1 2 3 4 5 6 7 8 9; do echo a >> src/log; sleep 0.3; done",
    );
    std::thread::scope(|scope| {
        let running = scope.spawn(run);
        wait_for_lines(&root);
        assert_eq!(work::ok(caller.call(method, wish_of_end.clone())), first);
        let answer = running.join().unwrap();
        assert_eq!(answer["result"]["end"], json!("exited"), "{answer}");
    });
    assert_eq!(lines(&root), 9);
    // And something new can begin.
    let next = command(&home, "run-next", "for i in 1; do echo a; done")();
    assert_eq!(
        work::code_of(&next),
        "ERR_WRITE_TAKEN",
        "its helper has the place: {next}"
    );
}

#[test]
fn a_repeated_finish_ends_nothing_of_the_run_that_took_over() {
    asked_twice("run.finish");
}

#[test]
fn a_repeated_close_ends_nothing_of_the_run_that_took_over() {
    asked_twice("run.close");
}

/// An archive that somebody has unpacked can hold such a folder. One answer at a time is given for new runs, so nobody else would get one.
#[test]
fn a_pipe_in_the_git_data_does_not_hold_the_kernel() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    submitted_in(&mut home.system(), LEAD, &root, "accept_edits");
    let copy = home.marker("copy");
    std::fs::create_dir_all(copy.join("d")).unwrap();
    std::fs::write(copy.join(".git"), "gitdir: d\n").unwrap();
    let mode = nix::sys::stat::Mode::from_bits_truncate(0o600);
    for name in ["gitdir", "commondir", "HEAD"] {
        nix::unistd::mkfifo(&copy.join("d").join(name), mode).unwrap();
    }
    for folder in [&copy, &root] {
        if folder == &root {
            std::fs::rename(copy.join(".git"), root.join(".git")).unwrap();
            std::fs::rename(copy.join("d"), root.join("d")).unwrap();
        }
        let begun = Instant::now();
        let mut system = home.system();
        system.wait_up_to(Duration::from_secs(20));
        let mut body = wish("run-a", folder, &json!({"editable_scope": ["src"]}));
        body["contract"]["session_id"] = json!(format!("sess-{LEAD}"));
        // The folder of the lead is no copy, so nothing has to be read. The other one is refused.
        let answer = system.call("run.submit", body);
        assert_eq!(answer.get("error").is_none(), folder == &root, "{answer}");
        assert!(begun.elapsed() < Duration::from_secs(10));
    }
    let mut system = home.system();
    session(&mut system, "sess-other", "tui");
    let elsewhere = home.marker("elsewhere");
    let body = contract(
        "run-other",
        "sess-other",
        elsewhere.to_str().unwrap(),
        json!({}),
    );
    ok(
        &mut system,
        "run.submit",
        json!({"command_id": "cmd-other", "contract": body}),
    );
}
