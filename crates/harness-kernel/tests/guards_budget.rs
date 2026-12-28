//! `guards.check_budget`, `guards.reserve`, `guards.settle` and the limits of away mode over the socket (H8, plan §13).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    contract, ok, person_with_run, refused, start_calm, start_on_machine, submit,
};
use common::{Client, Home};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier};

const RUN: &str = "run-one";

fn wish(attempt: i64, tokens: i64, cost: Option<f64>) -> Value {
    json!({"run_id": RUN, "lease_epoch": 0, "attempt": attempt, "provider_id": "local", "tokens_high": tokens,
           "cost_usd_high": cost})
}

fn world(caps: Value) -> (Home, common::Kernel) {
    let home = Home::new();
    let kernel = start_calm(&home);
    person_with_run(&home, RUN, caps);
    (home, kernel)
}

fn limit<'a>(answer: &'a Value, path: &str) -> &'a Value {
    let limits = answer["limits"].as_array().unwrap();
    limits.iter().find(|limit| limit["path"] == path).unwrap()
}

#[test]
fn with_the_defaults_a_local_call_runs_and_nothing_costs_money() {
    let (home, _kernel) = world(json!({"max_tokens": 1000}));
    let mut system = home.system();
    let check = ok(&mut system, "guards.check_budget", wish(1, 100, Some(0.0)));
    assert_eq!(check["fits"], json!(true));
    assert_eq!(
        limit(&check, "/day/max_cost_usd"),
        &json!({"path": "/day/max_cost_usd", "value": 0, "set_by": "default"})
    );
    let entry = ok(&mut system, "guards.reserve", wish(1, 100, Some(0.0)));
    let settle = json!({"run_id": RUN, "lease_epoch": 0, "entry_id": entry["entry_id"], "outcome": "used",
                        "tokens": 80, "cost_usd": 0.0});
    assert_eq!(
        ok(&mut system, "guards.settle", settle)["kind"],
        json!("settled")
    );
    assert_eq!(
        refused(&mut system, "guards.reserve", wish(2, 100, None)),
        "ERR_PRICE_UNKNOWN"
    );
    assert_eq!(
        refused(&mut system, "guards.reserve", wish(2, 100, Some(0.01))),
        "ERR_BUDGET_EXHAUSTED"
    );
    let check = ok(&mut system, "guards.check_budget", wish(2, 100, Some(0.01)));
    assert_eq!(
        (&check["fits"], &check["refusal"]["code"]),
        (&json!(false), &json!("ERR_BUDGET_EXHAUSTED"))
    );
    assert_eq!(check["run"]["settled_tokens"], json!(80));
}

/// Whoever chooses a model has no run yet, and may ask what the owner still allows. The answer is the one that a run would get.
#[test]
fn what_the_owner_allows_is_known_before_there_is_a_run() {
    let (home, _kernel) = world(json!({"max_tokens": 100_000}));
    home.config(
        "limits.json",
        r#"{"day":{"max_cost_usd":1.0},"month":{"max_tokens":5000}}"#,
    );
    let mut system = home.system();
    let ask = |tokens: i64, cost: Option<f64>| json!({"provider_id": "local", "tokens_high": tokens, "cost_usd_high": cost});
    let first = ok(&mut system, "guards.owner_budget", ask(100, Some(0.7)));
    assert_eq!(
        (&first["fits"], &first["refusal"]),
        (&json!(true), &Value::Null)
    );
    ok(&mut system, "guards.reserve", wish(1, 4000, Some(0.7)));
    let money = ok(&mut system, "guards.owner_budget", ask(100, Some(0.7)));
    assert_eq!(
        money["refusal"]["message"],
        json!("today: no money is left")
    );
    assert_eq!(money["day"]["cost_known_usd"], json!(0.7));
    let tokens = ok(&mut system, "guards.owner_budget", ask(1001, Some(0.0)));
    assert_eq!(
        tokens["refusal"]["message"],
        json!("this month: no tokens are left")
    );
    // Nothing was reserved by asking, and what costs nothing still fits.
    let free = ok(&mut system, "guards.owner_budget", ask(1000, Some(0.0)));
    assert_eq!(
        (&free["fits"], &free["month"]["reserved_tokens"]),
        (&json!(true), &json!(4000))
    );
    // A person may look at it too. A program that works on a run may not.
    let mut owner = home.owner();
    assert_eq!(
        ok(&mut owner, "guards.owner_budget", ask(1000, Some(0.0)))["fits"],
        json!(true)
    );
}

/// The owner adds a limit of tokens while the kernel runs. That allows no money, and the answer says who set what.
#[test]
fn a_limit_of_tokens_does_not_lift_the_limit_of_money() {
    let (home, _kernel) = world(json!({}));
    home.config("limits.json", r#"{"day":{"max_tokens":1000000}}"#);
    let mut system = home.system();
    let check = ok(&mut system, "guards.check_budget", wish(1, 100, Some(1.0)));
    assert_eq!(check["fits"], json!(false));
    assert_eq!(
        limit(&check, "/day/max_cost_usd")["set_by"],
        json!("default")
    );
    assert_eq!(
        limit(&check, "/day/max_tokens"),
        &json!({"path": "/day/max_tokens", "value": 1_000_000, "set_by": "owner"})
    );
    assert_eq!(
        refused(&mut system, "guards.reserve", wish(1, 100, Some(1.0))),
        "ERR_BUDGET_EXHAUSTED"
    );
    home.config("limits.json", r#"{"day":{"max_cost_usd":null}}"#);
    ok(&mut system, "guards.reserve", wish(1, 100, Some(1.0)));
    home.config("limits.json", "{");
    assert_eq!(
        refused(&mut system, "guards.reserve", wish(2, 1, Some(0.0))),
        "ERR_SETTINGS_INVALID"
    );
    assert_eq!(
        refused(&mut system, "guards.check_budget", wish(2, 1, Some(0.0))),
        "ERR_SETTINGS_INVALID"
    );
}

/// A repeat with the same command takes nothing twice. A worker that lost its lease takes nothing.
#[test]
fn a_reservation_is_made_once_for_its_command_and_only_with_the_lease() {
    let (home, _kernel) = world(json!({"max_tokens": 150}));
    let mut system = home.system();
    let mut ask = wish(1, 100, Some(0.0));
    ask["command_id"] = json!("cmd-r1");
    let first = ok(&mut system, "guards.reserve", ask.clone());
    assert_eq!(ok(&mut system, "guards.reserve", ask), first);
    assert_eq!(
        refused(&mut system, "guards.reserve", wish(2, 100, Some(0.0))),
        "ERR_BUDGET_EXHAUSTED"
    );
    let mut stale = wish(2, 1, Some(0.0));
    stale["lease_epoch"] = json!(7);
    assert_eq!(
        refused(&mut system, "guards.reserve", stale),
        "ERR_STALE_LEASE"
    );
    let settle = |run: &str, more: Value| {
        let mut ask = json!({"run_id": run, "lease_epoch": 0, "entry_id": first["entry_id"], "outcome": "not_made"});
        for (name, value) in more.as_object().unwrap() {
            ask[name] = value.clone();
        }
        ask
    };
    // The entry of another run is no entry of this one, and it stays as it was.
    let other = json!({"run_id": "run-other", "lease_epoch": 0, "entry_id": first["entry_id"], "outcome": "not_made"});
    assert_eq!(
        refused(&mut system, "guards.settle", other),
        "ERR_NOT_FOUND"
    );
    let odd = system.call("guards.settle", settle(RUN, json!({"tokens": 3})));
    assert_eq!(odd["error"]["code"], json!(-32602), "{odd}");
    assert_eq!(
        refused(&mut system, "guards.reserve", wish(2, 100, Some(0.0))),
        "ERR_BUDGET_EXHAUSTED"
    );
    assert_eq!(
        ok(&mut system, "guards.settle", settle(RUN, json!({})))["kind"],
        json!("refunded")
    );
    let second = ok(&mut system, "guards.reserve", wish(2, 100, Some(0.0)));
    // Only a call that can have used something has an upper bound, and with it the charge counts less.
    let end = |outcome: &str| json!({"run_id": RUN, "lease_epoch": 0, "entry_id": second["entry_id"], "outcome": outcome, "at_most_tokens": 30});
    let odd = system.call("guards.settle", end("not_made"));
    assert_eq!(odd["error"]["code"], json!(-32602), "{odd}");
    let left = ok(&mut system, "guards.settle", end("unknown"));
    assert_eq!(
        (left["kind"].clone(), left["tokens"].clone()),
        (json!("uncertain"), json!(30))
    );
    ok(&mut system, "guards.reserve", wish(3, 120, Some(0.0)));
}

#[test]
fn of_twenty_clients_that_want_the_last_unit_one_gets_it() {
    let (home, _kernel) = world(json!({"max_tokens": 1}));
    let (won, gate) = (Arc::new(AtomicUsize::new(0)), Arc::new(Barrier::new(20)));
    std::thread::scope(|scope| {
        for attempt in 0..20 {
            let mut system = home.system();
            let (won, gate) = (Arc::clone(&won), Arc::clone(&gate));
            scope.spawn(move || {
                gate.wait();
                let answer = system.call("guards.reserve", wish(attempt, 1, Some(0.0)));
                if answer.get("result").is_some() {
                    won.fetch_add(1, Ordering::SeqCst);
                } else {
                    assert_eq!(
                        answer["error"]["data"]["code"],
                        json!("ERR_BUDGET_EXHAUSTED"),
                        "{answer}"
                    );
                }
            });
        }
    });
    assert_eq!(won.load(Ordering::SeqCst), 1);
}

fn now_ms() -> i64 {
    i64::try_from(time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000).unwrap()
}

fn in_seconds(seconds: i64) -> String {
    let now = time::OffsetDateTime::now_utc() + time::Duration::seconds(seconds);
    harness_ledger::clock::utc_text(now.unix_timestamp() * 1000)
}

#[test]
fn away_mode_has_its_own_limit_from_the_moment_it_begins() {
    let (home, _kernel) = world(json!({}));
    let mut system = home.system();
    ok(&mut system, "guards.reserve", wish(1, 100, Some(0.0)));
    let set = json!({"command_id": "cmd-away", "until_utc": in_seconds(3600), "may_run": ["cron"], "max_tokens": 50, "reason": "στο γραφείο"});
    let on = ok(&mut home.owner(), "kernel.away_mode_set", set);
    assert_eq!(
        (&on["is_on"], &on["keeps_awake"], &on["reason"]),
        (&json!(true), &json!(true), &json!("στο γραφείο"))
    );
    ok(&mut system, "guards.reserve", wish(2, 40, Some(0.0)));
    assert_eq!(
        refused(&mut system, "guards.reserve", wish(3, 11, Some(0.0))),
        "ERR_BUDGET_EXHAUSTED"
    );
    assert_eq!(
        ok(&mut system, "guards.check_budget", wish(3, 11, Some(0.0)))["fits"],
        json!(false)
    );
    ok(&mut system, "guards.reserve", wish(3, 10, Some(0.0)));
    assert_eq!(on["ended_utc"], json!(null));
    let before = now_ms();
    let off = ok(
        &mut home.owner(),
        "kernel.away_mode_set",
        json!({"until_utc": null}),
    );
    assert_eq!(
        (&off["is_on"], &off["ended"]),
        (&json!(false), &json!("person"))
    );
    // Whoever hears an older wish of the owner late can tell that it is older.
    let ended = off["ended_utc"].as_str().map(str::to_owned);
    let status = ok(&mut system, "kernel.away_mode_status", json!({}));
    assert_eq!(status["ended_utc"].as_str().map(str::to_owned), ended);
    let ended = harness_ledger::clock::utc_millis(&ended.unwrap()).unwrap();
    assert!((before..=now_ms()).contains(&ended), "{ended}");
    ok(&mut system, "guards.reserve", wish(4, 100, Some(0.0)));
}

#[test]
fn away_mode_ends_with_the_battery_and_its_program_with_it() {
    let home = Home::new();
    home.calm();
    home.battery(60);
    let mut kernel = start_on_machine(&home, &[]);
    let mut owner = home.owner();
    let set = |minutes: i64| json!({"until_utc": in_seconds(minutes * 60)});
    let on = ok(&mut owner, "kernel.away_mode_set", set(30));
    assert_eq!(on["is_on"], json!(true));
    assert_eq!(children(&kernel).len(), 1, "one program keeps it awake");
    home.battery(19);
    // Nobody asks: the kernel looks by itself.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
    while !children(&kernel).is_empty() {
        assert!(
            std::time::Instant::now() < deadline,
            "the program still runs"
        );
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let status = ok(&mut owner, "kernel.away_mode_status", json!({}));
    assert_eq!(
        (&status["is_on"], &status["ended"]),
        (&json!(false), &json!("battery"))
    );
    assert_eq!(
        refused(&mut owner, "kernel.away_mode_set", set(30)),
        "ERR_AWAY_REFUSED"
    );
    for wrong in [
        json!({}),
        set(-1),
        set(8 * 24 * 60),
        json!({"until_utc": "tomorrow"}),
        json!({"until_utc": null, "max_tokens": 1}),
        json!({"until_utc": null, "reason": "back"}),
        json!({"until_utc": in_seconds(60), "reason": "two\nlines"}),
        json!({"until_utc": in_seconds(60), "max_tokens": -1}),
        json!({"until_utc": in_seconds(60), "may_run": ["everything"]}),
    ] {
        let answer = owner.call("kernel.away_mode_set", wrong.clone());
        assert_eq!(answer["error"]["code"], json!(-32602), "{wrong}: {answer}");
    }
    home.battery(60);
    std::thread::sleep(std::time::Duration::from_millis(1100));
    ok(&mut owner, "kernel.away_mode_set", set(30));
    let [child] = children(&kernel)[..] else {
        panic!("one program")
    };
    assert_eq!(kernel.stop(), Some(0));
    assert!(!is_alive(child), "the program ends with the kernel");
}

/// The processes that this kernel started.
fn children(kernel: &common::Kernel) -> Vec<i32> {
    let listed = std::process::Command::new("/bin/ps")
        .args(["-A", "-o", "pid=,ppid="])
        .output()
        .unwrap();
    let parent = kernel.child.id().to_string();
    String::from_utf8(listed.stdout)
        .unwrap()
        .lines()
        .filter_map(|line| {
            let mut numbers = line.split_whitespace();
            let (pid, ppid) = (numbers.next()?, numbers.next()?);
            (ppid == parent).then(|| pid.parse().unwrap())
        })
        .collect()
}

fn is_alive(pid: i32) -> bool {
    nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid), None).is_ok()
}

#[test]
fn the_resource_status_says_what_the_machine_says() {
    let home = Home::new();
    home.calm();
    home.battery(15);
    let _kernel = start_on_machine(&home, &[]);
    let status = ok(&mut home.system(), "kernel.resource_status", json!({}));
    let machine = &status["machine"];
    assert_eq!(
        (
            &machine["memory"],
            &machine["power"],
            &machine["battery_percent"]
        ),
        (&json!("normal"), &json!("battery"), &json!(15))
    );
    assert_eq!(machine["background_waits_for"], json!(["battery"]));
    assert_eq!(machine["away"]["is_on"], json!(false));
}

/// The owner limits a turn and a month while the kernel runs. The answer shows what both have used.
#[test]
fn a_turn_and_a_month_have_their_own_limits_and_their_own_sums() {
    let (home, _kernel) = world(json!({}));
    home.config(
        "limits.json",
        r#"{"day":{"max_cost_usd":5},"turn":{"max_tokens":100},"month":{"max_cost_usd":1}}"#,
    );
    let mut system = home.system();
    let in_turn = |attempt, turn, tokens, cost| {
        let mut wish = wish(attempt, tokens, Some(cost));
        wish["turn"] = json!(turn);
        wish
    };
    ok(&mut system, "guards.reserve", in_turn(1, 0, 60, 0.5));
    let check = ok(&mut system, "guards.check_budget", in_turn(2, 0, 50, 0.0));
    assert_eq!(check["fits"], json!(false));
    assert_eq!(check["turn"]["reserved_tokens"], json!(60));
    assert_eq!(check["month"]["cost_known_usd"], json!(0.5));
    assert_eq!(
        limit(&check, "/turn/max_tokens"),
        &json!({"path": "/turn/max_tokens", "value": 100, "set_by": "owner"})
    );
    let said = check["refusal"]["message"].as_str().unwrap();
    assert!(said.contains("this turn"), "{said}");
    let entry = ok(&mut system, "guards.reserve", in_turn(2, 1, 100, 0.5));
    assert_eq!(entry["turn"], json!(1));
    assert_eq!(
        refused(&mut system, "guards.reserve", in_turn(3, 2, 1, 0.01)),
        "ERR_BUDGET_EXHAUSTED"
    );
}

/// Two helpers work at the same time. Each has room below its own limit, and both together have less than they want.
#[test]
fn two_helpers_at_once_cannot_go_past_the_limit_of_the_task_above_them() {
    let (home, _kernel) = world(json!({"max_tokens": 1000}));
    let helpers = ["run-left", "run-right"];
    let mut system = home.system();
    for helper in helpers {
        let caps = json!({"max_tokens": 1000});
        let mut below = contract(helper, "sess-person", "/Users/example/project", caps);
        below["editable_scope"] = json!([helper]);
        submit(&mut system, below, json!({"parent_run_id": RUN}));
    }
    let gate = Arc::new(Barrier::new(helpers.len()));
    let reserved = std::thread::scope(|scope| {
        let work = |helper: &'static str| {
            let mut client = home.system();
            let gate = Arc::clone(&gate);
            scope.spawn(move || {
                gate.wait();
                let mut won = 0;
                for attempt in 1..=10 {
                    let mut wish = wish(attempt, 90, Some(0.0));
                    wish["run_id"] = json!(helper);
                    let answer = client.call("guards.reserve", wish);
                    if answer.get("result").is_some() {
                        won += 90;
                    } else {
                        let code = &answer["error"]["data"]["code"];
                        assert_eq!(code, "ERR_BUDGET_EXHAUSTED", "{answer}");
                    }
                }
                won
            })
        };
        let both = helpers.map(work);
        both.into_iter().map(|one| one.join().unwrap()).sum::<i64>()
    });
    // Eleven times 90 fits into 1,000, and a twelfth time does not.
    assert_eq!(reserved, 990);
    let check = ok(&mut system, "guards.check_budget", wish(99, 11, Some(0.0)));
    assert_eq!(check["fits"], json!(false), "{check}");
}

/// The kernel dies while a model answers. Nobody knows what the call has used, so what was held for it stays counted, also for whoever
/// asks after the new start, until somebody says what it was.
#[test]
fn a_kernel_that_dies_between_reserve_and_settle_keeps_the_reservation() {
    let home = Home::new();
    let first = start_calm(&home);
    person_with_run(&home, RUN, json!({"max_tokens": 1000}));
    let mut system = home.system();
    let held = ok(&mut system, "guards.reserve", wish(1, 700, Some(0.0)));
    // A SIGKILL, as `Kernel` gives it when it is dropped.
    drop(first);
    let _second = start_calm(&home);
    let mut system = home.system();
    assert_eq!(
        refused(&mut system, "guards.reserve", wish(2, 400, Some(0.0))),
        "ERR_BUDGET_EXHAUSTED"
    );
    let entry = &held["entry_id"];
    let settle = json!({"run_id": RUN, "lease_epoch": 0, "entry_id": entry, "outcome": "used",
                        "tokens": 200, "cost_usd": 0.0});
    ok(&mut system, "guards.settle", settle);
    ok(&mut system, "guards.reserve", wish(2, 400, Some(0.0)));
    let check = ok(&mut system, "guards.check_budget", wish(3, 400, Some(0.0)));
    assert_eq!(
        (&check["fits"], &check["run"]["settled_tokens"]),
        (&json!(true), &json!(200))
    );
}

/// Whoever chooses a model asks before there is a run. An answer that forgets a limit sends the task to a model that then gets nothing.
#[test]
fn the_question_before_a_run_knows_every_limit_that_a_reservation_meets() {
    let (home, _kernel) = world(json!({}));
    let mut system = home.system();
    let before =
        |tokens| json!({"provider_id": "local", "tokens_high": tokens, "cost_usd_high": 0.0});
    let fits = |system: &mut Client, tokens| {
        ok(system, "guards.owner_budget", before(tokens))["fits"].clone()
    };
    assert_eq!(fits(&mut system, 100), json!(true));
    let set = json!({"command_id": "cmd-away", "until_utc": in_seconds(3600), "may_run": ["cron"], "max_tokens": 50});
    ok(&mut home.owner(), "kernel.away_mode_set", set);
    let told = ok(&mut system, "guards.owner_budget", before(100));
    assert_eq!(told["fits"], json!(false));
    let done = system.call("guards.reserve", wish(1, 100, Some(0.0)));
    assert_eq!(told["refusal"]["message"], done["error"]["message"]);
    // What was reserved since then counts, and exactly the rest still fits.
    ok(&mut system, "guards.reserve", wish(1, 20, Some(0.0)));
    assert_eq!(fits(&mut system, 30), json!(true));
    assert_eq!(fits(&mut system, 31), json!(false));
}

/// A negative size would fit into every limit, so no question takes one.
#[test]
fn a_size_that_no_call_can_have_is_no_question() {
    let (home, _kernel) = world(json!({}));
    let mut system = home.system();
    for (tokens, cost) in [(-1, 0.0), (10, -5.0), (10, 1e9)] {
        let mut wrong = wish(1, tokens, Some(cost));
        for method in ["guards.reserve", "guards.check_budget"] {
            let code = refused(&mut system, method, wrong.clone());
            assert_eq!(code, "ERR_SCHEMA_RANGE", "{method} {tokens} {cost}");
        }
        wrong = json!({"provider_id": "local", "tokens_high": tokens, "cost_usd_high": cost});
        let code = refused(&mut system, "guards.owner_budget", wrong);
        assert_eq!(code, "ERR_SCHEMA_RANGE", "{tokens} {cost}");
    }
}

/// The clock of this test cannot be moved, so an entry of a far day is put into the ledger by hand. The way out is read while the kernel runs.
#[test]
fn a_far_day_of_the_clock_is_named_and_the_owner_calls_it_wrong_without_a_new_start() {
    let (home, _kernel) = world(json!({}));
    let set = |more: &str| {
        home.config(
            "limits.json",
            &format!(r#"{{"day":{{"max_tokens":100}}{more}}}"#),
        )
    };
    set("");
    let mut system = home.system();
    ok(&mut system, "guards.reserve", wish(1, 60, Some(0.0)));
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let change = "UPDATE budget_entries SET day_utc = '2099-01-01'";
    assert_eq!(ledger.execute(change, []).unwrap(), 1);
    let before = json!({"provider_id": "local", "tokens_high": 50, "cost_usd_high": 0.0});
    for (method, asked) in [
        ("guards.check_budget", wish(2, 50, Some(0.0))),
        ("guards.owner_budget", before.clone()),
    ] {
        let told = ok(&mut system, method, asked);
        assert_eq!(told["fits"], json!(false), "{method}");
        assert_eq!(told["later_day"], json!("2099-01-01"));
        assert_eq!(told["later_month"], json!("2099-01-01"));
        let said = told["refusal"]["message"].as_str().unwrap();
        assert!(
            said.ends_with("add that day to wrong_days in config/limits.json"),
            "{said}"
        );
    }
    set(r#","wrong_days":["2099-01-01"]"#);
    let told = ok(&mut system, "guards.owner_budget", before);
    assert_eq!(
        (&told["fits"], &told["later_day"]),
        (&json!(true), &Value::Null)
    );
    assert_eq!(limit(&told, "/wrong_days")["set_by"], json!("owner"));
    ok(&mut system, "guards.reserve", wish(2, 100, Some(0.0)));
}
