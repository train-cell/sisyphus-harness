//! What the kernel makes of the pairs of a model without a tokenizer file (plan H3, H6, M5.6): it says what was learned, it counts with it
//! only for whoever asks for it, and it never switches anything on. The numbers come from a real tokenizer file that plays the provider.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;
#[path = "../../harness-tokenizer/tests/common/mod.rs"]
mod files;
#[path = "../../harness-tokenizer/tests/growth/player.rs"]
mod player;

use common::in_process::{World, call};
use files::tokenizer;
use harness_ledger::clock::{utc_millis, utc_text};
use harness_ledger::snapshots::{self, NewSnapshot};
use harness_ledger::token_pairs::{self, ModelOf, TokenPair, Told};
use harness_protocol::contracts_generated::tokenizer_generated::TextClass;
use harness_tokenizer::growth::{Pair, weigh_body};
use player::{DAY, Dice, EVERYDAY, Part, Provider, Session, history};
use serde_json::{Value, json};
use std::sync::Arc;

const CALIBRATED: &str = "tokenizer.calibrated";

fn model(version: &str) -> ModelOf {
    ModelOf {
        provider_id: "cloud".into(),
        model_id: "big".into(),
        model_version: version.into(),
        quantization: None,
    }
}

fn now_ms(world: &World) -> i64 {
    utc_millis(&world.app.ledger.now()).unwrap()
}

/// Puts pairs into the ledger with their own times, as if the days had passed.
fn seed(world: &World, model: &ModelOf, pairs: &[Pair]) {
    let mut raw = rusqlite::Connection::open(world.app.ledger.path()).unwrap();
    let tx = raw.transaction().unwrap();
    for pair in pairs {
        let [greek, english, code, mixed, tools] = pair.guesses.map(|guess| guess as i64);
        let (reported, window) = (
            pair.reported.map(|n| n as i64),
            pair.window.map(|n| n as i64),
        );
        tx.execute(
            "INSERT INTO token_pairs (provider_id, model_id, model_version, quantization, greek_tokens, english_tokens,
                 code_tokens, mixed_tokens, tool_tokens, bound_tokens, reported_tokens, window_tokens, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            rusqlite::params![
                model.provider_id, model.model_id, model.model_version, model.quantization, greek, english, code, mixed,
                tools, pair.bound as i64, reported, window, utc_text(pair.at_ms)
            ],
        )
        .unwrap();
    }
    tx.commit().unwrap();
}

/// Forty sessions of forty days, of which the last one was yesterday.
fn weeks(world: &World, provider: &Provider, seed: u64) -> Vec<Pair> {
    history(provider, seed, 40, 12, now_ms(world) - 41 * DAY)
}

fn drift(world: &World) -> Value {
    let mut system = world.session("system.token");
    let wish = json!({"provider_id": "cloud", "model_id": "big"});
    call(&mut system, "tokenizer.calibrate_drift", wish)
}

fn switch(world: &World, model_id: &str, is_on: bool) {
    let mut owner = world.session("owner.token");
    let value = |is_on: bool| json!({"kind": "switch", "value": is_on});
    let wish = json!({"flag_id": CALIBRATED, "model_id": model_id, "value": value(is_on), "default_value": value(false),
        "proven_benefit": false});
    call(&mut owner, "flags.set", wish);
}

fn number(of: &Value) -> f64 {
    of.as_f64().unwrap_or_else(|| panic!("{of} is no number"))
}

#[test]
fn drift_says_what_was_learned_and_that_it_is_not_in_use() {
    let world = World::new();
    seed(
        &world,
        &model("v7"),
        &weeks(&world, &Provider::of_today(), 1),
    );
    let told = drift(&world);
    assert_eq!(told["model_version"], json!("v7"));
    assert_eq!(
        told["quantization"],
        Value::Null,
        "the server does not say it"
    );
    assert!(told["pairs"].as_u64().unwrap() > 400, "{told}");
    assert!(number(&told["error_before_pct"]) > 10.0, "{told}");
    assert!(number(&told["error_after_pct"]) < 2.0, "{told}");
    assert!(
        (5.0..=100.0).contains(&number(&told["margin_pct"])),
        "{told}"
    );
    // It is ready, and nobody has switched it on. That is for a person or for the flag lab.
    let state = |told: &Value| {
        (
            told["is_ready"].clone(),
            told["is_switched_on"].clone(),
            told["in_use"].clone(),
            told["why"].clone(),
        )
    };
    let ready_and_off = (
        json!(true),
        json!(false),
        json!(false),
        json!("switched_off"),
    );
    assert_eq!(state(&told), ready_and_off);
    // The row for this model goes above the one for every model.
    switch(&world, "*", true);
    assert_eq!(
        state(&drift(&world)),
        (json!(true), json!(true), json!(true), Value::Null)
    );
    switch(&world, "big", false);
    assert_eq!(state(&drift(&world)), ready_and_off);
}

#[test]
fn drift_says_why_there_is_no_correction() {
    let world = World::new();
    let provider = Provider::of_today();
    let why = |told: &Value| {
        (
            told["is_ready"].clone(),
            told["in_use"].clone(),
            told["why"].clone(),
        )
    };
    let nothing = drift(&world);
    assert_eq!(
        (nothing["pairs"].clone(), why(&nothing)),
        (json!(0), (json!(false), json!(false), json!("too_few")))
    );
    assert_eq!(
        (&nothing["model_version"], &nothing["error_before_pct"]),
        (&Value::Null, &Value::Null)
    );
    switch(&world, "big", true);
    // All of one day: the same work can go on for hours, and then it proves nothing about another day.
    let today = now_ms(&world) - 3_600_000;
    let one_day: Vec<Pair> = weeks(&world, &provider, 2)
        .into_iter()
        .take(60)
        .zip(0..)
        .map(|(pair, minute)| Pair {
            at_ms: today + minute * 1_000,
            ..pair
        })
        .collect();
    seed(&world, &model("v7"), &one_day);
    assert_eq!(
        why(&drift(&world)),
        (json!(false), json!(false), json!("too_soon"))
    );
}

#[test]
fn a_new_pair_counts_at_once_and_without_one_nothing_is_worked_out_again() {
    let world = World::new();
    seed(
        &world,
        &model("v7"),
        &weeks(&world, &Provider::of_today(), 3),
    );
    let learned = || {
        world
            .app
            .growth
            .learned(&world.app.ledger, &model("v7"))
            .unwrap()
    };
    let first = learned();
    assert!(first.correction.is_some());
    assert!(Arc::ptr_eq(&first, &learned()), "it was worked out again");
    // Behind the same name stands another tokenizer now. Its first requests end the correction.
    let (other, mut dice) = (Provider::of_yesterday(), Dice(9));
    let mut session = Session::new(&other);
    for turn in 0..6 {
        session.turn(&other, &mut dice, Part::Seen, &EVERYDAY);
        seed(&world, &model("v7"), &[session.pair(now_ms(&world) + turn)]);
    }
    assert!(learned().correction.is_none());
    let told = drift(&world);
    assert_eq!(
        (&told["is_ready"], &told["why"]),
        (&json!(false), &json!("drifted"))
    );
}

/// The clock of the computer was ahead for a while and is right again. The rows of that time are older than those that came after them.
#[test]
fn a_clock_that_was_ahead_hides_nothing_that_came_after_it_and_makes_no_days() {
    let provider = Provider::of_today();
    let ahead = |pair: Pair, days: i64| Pair {
        at_ms: pair.at_ms + days * DAY,
        ..pair
    };
    let world = World::new();
    let mut pairs = weeks(&world, &provider, 11);
    let from = pairs.len() - 60;
    for pair in &mut pairs[from..] {
        *pair = ahead(*pair, 365);
    }
    seed(&world, &model("v7"), &pairs);
    assert_eq!(drift(&world)["is_ready"], json!(true));
    let last = pairs[pairs.len() - 1];
    let refused = Pair {
        at_ms: now_ms(&world),
        window: last.reported.map(|real| real * 3),
        reported: None,
        ..last
    };
    seed(&world, &model("v7"), &[refused]);
    assert_eq!(drift(&world)["why"], json!("refused"));

    // Sixty requests of one hour. In the middle of it the clock went back by ten days.
    let world = World::new();
    let hour: Vec<Pair> = (weeks(&world, &provider, 12).into_iter().take(60).zip(0..))
        .map(|(pair, minute)| Pair {
            at_ms: now_ms(&world) - 3_600_000
                + minute * 1_000
                + if minute < 30 { 10 * DAY } else { 0 },
            ..pair
        })
        .collect();
    seed(&world, &model("v7"), &hour);
    assert_eq!(drift(&world)["why"], json!("too_soon"));
}

#[test]
fn another_version_or_quantization_begins_anew() {
    let world = World::new();
    seed(
        &world,
        &model("v7"),
        &weeks(&world, &Provider::of_today(), 4),
    );
    let few: Vec<Pair> = weeks(&world, &Provider::of_today(), 5)
        .into_iter()
        .take(3)
        .collect();
    seed(&world, &model("v8"), &few);
    // The newest one is the version that the model has now.
    let told = drift(&world);
    assert_eq!(
        (&told["model_version"], &told["pairs"], &told["why"]),
        (&json!("v8"), &json!(3), &json!("too_few"))
    );
    let smaller = ModelOf {
        quantization: Some("q4".into()),
        ..model("v7")
    };
    let of = |model: &ModelOf| world.app.growth.learned(&world.app.ledger, model).unwrap();
    assert!(of(&model("v7")).correction.is_some());
    assert!(of(&smaller).correction.is_none());
}

/// The count of a text, as the program asks for it. `calibrated` is what it adds when the switch is on in its run.
fn count(world: &World, text: &str, calibrated: Option<&ModelOf>) -> Value {
    count_as(world, text, None, calibrated)
}

fn count_as(
    world: &World,
    text: &str,
    told: Option<TextClass>,
    calibrated: Option<&ModelOf>,
) -> Value {
    let mut system = world.session("system.token");
    let mut wish = json!({"text": text, "serialized": false});
    if let Some(told) = told {
        wish["text_class"] = json!(told);
    }
    if let Some(model) = calibrated {
        wish["calibrated"] = json!(model);
    }
    call(&mut system, "tokenizer.count", wish)
}

#[test]
fn a_count_takes_the_correction_only_for_whoever_asks_for_it() {
    let world = World::new();
    let provider = Provider::of_today();
    seed(&world, &model("v7"), &weeks(&world, &provider, 6));
    // Texts that the pairs have not seen, all of one conversation.
    let mut session = Session::new(&provider);
    let mut dice = Dice(77);
    for _ in 0..12 {
        session.turn(&provider, &mut dice, Part::Unseen, &EVERYDAY);
    }
    let real = session.real as f64;
    let (mut plain, mut learned, mut upper) = (0.0, 0.0, 0.0);
    for (text, told) in &session.asked {
        let before = count_as(&world, text, *told, None);
        let after = count_as(&world, text, *told, Some(&model("v7")));
        assert_eq!(before["profile_id"], json!("estimate-without-tokenizer"));
        assert_eq!(after["profile_id"], json!("estimate-calibrated"));
        assert_eq!(
            (&before["method"], &after["method"]),
            (&json!("estimated"), &json!("estimated"))
        );
        assert!(number(&after["upper_bound"]) >= number(&after["tokens"]));
        assert!(number(&after["error_margin_pct"]) > 0.0);
        plain += number(&before["tokens"]);
        learned += number(&after["tokens"]);
        upper += number(&after["upper_bound"]);
    }
    assert!((plain - real).abs() / real > 0.10, "{plain} {real}");
    assert!((learned - real).abs() / real < 0.05, "{learned} {real}");
    assert!(upper >= real, "{upper} {real}");
}

#[test]
fn without_a_correction_the_count_is_the_plain_one_to_the_last_byte() {
    let world = World::new();
    seed(
        &world,
        &model("v7"),
        &weeks(&world, &Provider::of_today(), 7),
    );
    let text = "Η μνήμη remembers fn main() { }";
    let plain = count(&world, text, None).to_string();
    // The switch in the ledger alone changes no count: a run says itself what is on in it, and a measurement can have said no.
    switch(&world, "*", true);
    assert_eq!(count(&world, text, None).to_string(), plain);
    for other in [
        model("v8"),
        ModelOf {
            quantization: Some("q4".into()),
            ..model("v7")
        },
    ] {
        assert_eq!(
            count(&world, text, Some(&other)).to_string(),
            plain,
            "{other:?}"
        );
    }
    assert_ne!(count(&world, text, Some(&model("v7"))).to_string(), plain);
}

#[test]
fn a_tokenizer_file_counts_better_than_what_was_learned() {
    let world = World::new();
    seed(
        &world,
        &model("v7"),
        &weeks(&world, &Provider::of_today(), 8),
    );
    let models = tempfile::TempDir::new().unwrap();
    files::model(models.path(), "big", &tokenizer(&["remembers"]), None);
    let mut system = world.session("system.token");
    let found = call(
        &mut system,
        "tokenizer.discover_local",
        json!({"root": models.path(), "model_id": "big"}),
    );
    let id = &found["profiles"][0]["profile"]["profile_id"];
    let mut by_file = |calibrated: Value| {
        let wish = json!({"text": "She remembers", "serialized": false, "profile_id": id, "calibrated": calibrated});
        call(&mut system, "tokenizer.count", wish)
    };
    let counted = by_file(Value::Null);
    assert_eq!(&counted["profile_id"], id);
    assert_eq!(by_file(json!(model("v7"))), counted);
}

/// A request whose plain guess is `guess` in a window of 10000.
fn request(at_ms: i64, guess: u64, reported: Option<u64>) -> Pair {
    Pair {
        at_ms,
        guesses: [0, guess, 0, 0, 0],
        bound: guess * 2,
        reported,
        window: Some(10_000),
    }
}

/// A turn of a conversation, with what was believed about its request. The one of a compaction has the size after it.
fn turn(world: &World, index: i64, history: i64, was_shortened: bool) {
    let snapshot = NewSnapshot {
        session_id: "sess-7".into(),
        turn_index: index,
        parent_snapshot_id: None,
        project_id: None,
        git_branch: None,
        git_head_sha: None,
        model_id: "big".into(),
        tokenizer_profile_id: "estimate-without-tokenizer".into(),
        context_budget: json!({"system": 1000, "procedural": 0, "working": 0, "skills": 0, "history": history, "output_reserve": 1000}),
        messages_manifest: json!([]),
        hooks_executed: json!([]),
        compaction_diff: was_shortened.then(|| json!({"all_pinned_match": true})),
        pinned_state: json!({}),
    };
    snapshots::save(&world.app.ledger, &snapshot).unwrap();
}

#[test]
fn worth_it_counts_what_a_better_count_would_have_saved_and_switches_nothing_on() {
    let world = World::new();
    let (now, long_ago) = (now_ms(&world), now_ms(&world) - 31 * DAY);
    let nothing = json!({"near_full": 0, "refused": 0, "too_early": 0});
    assert_eq!(
        (&drift(&world)["worth_it"], &drift(&world)["worth"]),
        (&json!(0), &nothing)
    );
    seed(
        &world,
        &model("v7"),
        &[
            // Wrong by 12 percent, nearly full.
            request(now - DAY, 10_000, Some(8_900)),
            request(now - 2 * DAY, 10_000, Some(8_901)),
            // Nearly full and right, wrong and not full, and too long ago.
            request(now - DAY, 9_000, Some(8_900)),
            request(now - DAY, 5_000, Some(2_500)),
            request(long_ago, 10_000, Some(8_900)),
            request(long_ago, 9_500, None),
        ],
    );
    // Another version was refused. It is the same model to the person.
    seed(&world, &model("v8"), &[request(now - DAY, 9_000, None)]);
    // The conversation was shortened at 8000 of 10000, and half of the bound was real.
    turn(&world, 1, 3_000, false);
    turn(&world, 2, 6_000, false);
    turn(&world, 3, 500, true);
    let told = drift(&world);
    assert_eq!(
        told["worth"],
        json!({"near_full": 2, "refused": 1, "too_early": 1}),
        "{told}"
    );
    assert_eq!(told["worth_it"], json!(4));
    // It is only said. The person or the flag lab switches it on.
    let mut system = world.session("system.token");
    assert_eq!(
        call(&mut system, "flags.list", json!({}))["items"],
        json!([])
    );
    assert_eq!(
        (&told["is_switched_on"], &told["in_use"]),
        (&json!(false), &json!(false))
    );
}

/// The best and the middle one of many, in microseconds. The best one says what the work costs, the middle one what the computer adds.
fn timed(mut work: impl FnMut()) -> (f64, f64) {
    let mut times: Vec<f64> = (0..101)
        .map(|_| {
            let from = std::time::Instant::now();
            work();
            from.elapsed().as_secs_f64() * 1e6
        })
        .collect();
    times.sort_by(f64::total_cmp);
    (times[0], times[50])
}

/// What one call costs more than before, for a request of 100 KB: its text is made, weighed, and its row is written into the full table.
/// The transaction was there before. In a debug build the numbers mean nothing, so only a release build is held to the limit.
#[test]
fn the_cost_of_one_call_is_below_a_millisecond_for_100_kb() {
    let world = World::new();
    let ledger = &world.app.ledger;
    seed(
        &world,
        &model("v7"),
        &vec![request(now_ms(&world), 900, Some(800)); 500],
    );
    // The run has worked for hours: it has said which model it has, and then came 5000 other events.
    let mut worker = world.worker();
    call(
        &mut worker,
        "run.append_event",
        json!({"run_id": common::in_process::RUN, "event_type": "status", "payload": {"phase": "setup", "model": "cloud/big",
            "model_version": "v7", "model_quantization": null, "context_window": 128_000}}),
    );
    let mut known =
        token_pairs::setup_of(ledger, common::in_process::RUN, &Told::default()).unwrap();
    ledger
        .write(|tx| {
            let payload = json!({"payload": {"phase": "answer", "message": ["word ".repeat(400)]}}).to_string();
            for next in 1..=5_000_i64 {
                tx.execute(
                    "INSERT INTO stream_events (session_id, run_id, run_seq, ts_utc, event_type, payload_json)
                     SELECT session_id, run_id, run_seq + ?2, ts_utc, event_type, ?3 FROM stream_events
                     WHERE run_id = ?1 AND run_seq = ?4",
                    rusqlite::params![common::in_process::RUN, next, payload, known.upto],
                )?;
            }
            Ok(())
        })
        .unwrap();
    // The request before the one that is measured has read them.
    known = token_pairs::setup_of(ledger, common::in_process::RUN, &known).unwrap();
    // Everyday work: code, JSON, English and Greek, as it grows in a conversation.
    let provider = Provider::of_today();
    let (mut session, mut dice) = (Session::new(&provider), Dice(5));
    while session.body().len() < 100_000 {
        session.turn(&provider, &mut dice, Part::Seen, &EVERYDAY);
    }
    let body: Value = serde_json::from_str(&session.body()).unwrap();
    let text = body.to_string();
    let weighed = weigh_body(&text).unwrap();
    let pair = TokenPair {
        guesses: weighed.guesses().map(|guess| guess as i64),
        bound: weighed.bound() as i64,
        reported: Some(session.real as i64),
        window: Some(128_000),
    };
    let written = timed(|| assert!(!body.to_string().is_empty()));
    let read = timed(|| {
        let told = token_pairs::setup_of(ledger, common::in_process::RUN, &known).unwrap();
        assert_eq!(told.setup.unwrap().model_version, "v7");
    });
    let weighed = timed(|| assert!(weigh_body(&text).is_some()));
    // In one transaction, so that the disk, for which the settlement waits anyway, is not in the number.
    let mut kept = (0.0, 0.0);
    ledger
        .write(|tx| {
            kept = timed(|| token_pairs::keep_in(ledger, tx, &model("v7"), &pair).unwrap());
            Ok(())
        })
        .unwrap();
    let all = written.0 + read.0 + weighed.0 + kept.0;
    let middle = written.1 + read.1 + weighed.1 + kept.1;
    println!(
        "{} bytes, best (middle) in µs: text {:.0} ({:.0}), setup {:.0} ({:.0}), weigh {:.0} ({:.0}), row {:.0} ({:.0}), all {all:.0} ({middle:.0})",
        text.len(),
        written.0,
        written.1,
        read.0,
        read.1,
        weighed.0,
        weighed.1,
        kept.0,
        kept.1
    );
    assert!(cfg!(debug_assertions) || all < 1_000.0, "{all} µs");
}
