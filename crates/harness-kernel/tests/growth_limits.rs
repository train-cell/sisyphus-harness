//! What may teach the kernel how a model counts, and what it may cost (plan H6, §8.5, M5.6): only the run that has paid for a request says
//! what was in it, nothing of an answer stays for it, and a full disk or a wrong clock makes no harm of a row.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::in_process::{RUN, World, call};
use common::provider::{Provider, answer, key, models};
use harness_kernel::session::Session;
use harness_ledger::token_pairs::{self, Kept};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{Duration, Instant};

const WORDS: &str = "Η πορτοκαλιά αλεπού remembers nothing";

/// A run that has said which model it has, and its worker.
fn begun(world: &World) -> Session {
    // The day has room for many reservations.
    world
        .home
        .config("limits.json", "{\"day\": {\"max_cost_usd\": null}}");
    let mut worker = world.worker();
    call(
        &mut worker,
        "run.append_event",
        json!({"run_id": RUN, "event_type": "status", "payload": {"phase": "setup", "model": "cloud/big",
            "model_version": "v7", "model_quantization": null, "context_window": 8192}}),
    );
    worker
}

fn body(text: &str) -> Value {
    json!({"model": "big", "max_tokens": 100, "messages": [{"role": "user", "content": text}]})
}

/// The name of a new reservation for a request to this model.
fn reserved(world: &World, attempt: i64, provider_id: &str, model_id: &str) -> String {
    let wish = json!({"run_id": RUN, "lease_epoch": 0, "attempt": attempt, "provider_id": provider_id, "model_id": model_id,
        "tokens_high": 10_000, "cost_usd_high": 0.5});
    let entry = call(&mut world.session("system.token"), "guards.reserve", wish);
    entry["entry_id"].as_str().unwrap().to_owned()
}

fn settled(world: &World, entry_id: &str, input_tokens: i64) -> Value {
    let wish = json!({"run_id": RUN, "lease_epoch": 0, "entry_id": entry_id, "outcome": "used", "tokens": 50, "cost_usd": 0.1,
        "input_tokens": input_tokens});
    call(&mut world.session("system.token"), "guards.settle", wish)
}

/// What the run says about a request that it has sent itself. Whether it was heard.
fn shown(worker: &mut Session, entry_id: &str, provider: &str, model_id: &str) -> bool {
    let wish = json!({"run_id": RUN, "entry_id": entry_id, "provider": provider, "model_id": model_id, "body": body(WORDS).to_string()});
    let told = call(worker, "tokenizer.weigh_request", wish);
    told["is_weighed"].as_bool().unwrap()
}

fn rows(world: &World) -> Vec<Kept> {
    token_pairs::of_model(&world.app.ledger, "cloud", "big").unwrap()
}

/// A worker that says a thousand names of reservations that nobody has made would push the real requests of all runs out of the list.
#[test]
fn a_run_is_heard_only_about_a_reservation_that_it_has_and_that_is_open() {
    let world = World::new();
    let mut worker = begun(&world);
    let entry = reserved(&world, 1, "cloud", "big");
    assert!(shown(&mut worker, &entry, "cloud", "big"));
    for number in 0..300 {
        let made_up = format!("budget-made-up-{number}");
        assert!(!shown(&mut worker, &made_up, "cloud", "big"), "{number}");
    }
    // The budget was taken for another model, or from another provider: this is not the request that it pays for.
    for (attempt, provider, model) in [(2, "cloud", "small"), (3, "far", "big")] {
        let other = reserved(&world, attempt, provider, model);
        assert!(
            !shown(&mut worker, &other, "cloud", "big"),
            "{provider}/{model}"
        );
    }
    settled(&world, &entry, 40);
    assert_eq!(rows(&world).len(), 1, "the request was pushed out");
    assert!(!shown(&mut worker, &entry, "cloud", "big"), "it is over");
}

/// A run that asks a provider through the kernel, in the process of the test.
fn asking(address: &str) -> (World, Session) {
    let world = World::new();
    world
        .home
        .config("models.json", &models(address).to_string());
    let raw = rusqlite::Connection::open(world.app.ledger.path()).unwrap();
    // The example contract stays on this computer and names no provider.
    let privacy = json!({"local_only": false, "allowed_providers": ["cloud"]}).to_string();
    let changed = raw
        .execute(
            "UPDATE runs SET contract_json = json_set(contract_json, '$.privacy', json(?1)) WHERE run_id = ?2",
            [privacy.as_str(), RUN],
        )
        .unwrap();
    assert_eq!(changed, 1);
    call(
        &mut world.session("owner.token"),
        "trust.secret_set",
        json!({"name": "cloud-key", "value": key()}),
    );
    let worker = begun(&world);
    (world, worker)
}

/// Sends a request through the kernel and waits for the end of its answer without reading it. The name of the request.
fn carried(world: &World, worker: &mut Session, entry_id: &str) -> String {
    let wish = json!({"run_id": RUN, "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": body(WORDS)});
    let id = call(worker, "provider.open_request", wish)["request_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let flight = world.app.flights.get(RUN, 0, &id).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    // It takes no byte, so the answer stays where it is.
    while flight.take(0, Duration::ZERO, &|| false).head.is_none() {
        assert!(Instant::now() < deadline, "no answer comes");
        std::thread::sleep(Duration::from_millis(5));
    }
    id
}

#[test]
fn what_the_kernel_has_carried_itself_no_run_tells_it_again() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let (world, mut worker) = asking(&provider.address());
    let entry = reserved(&world, 1, "cloud", "big");
    carried(&world, &mut worker, &entry);
    let false_words = json!({"run_id": RUN, "entry_id": entry, "provider": "cloud", "model_id": "big",
        "body": body(&WORDS.repeat(50)).to_string()});
    let told = call(&mut worker, "tokenizer.weigh_request", false_words);
    assert_eq!(told, json!({"is_weighed": false}));
    settled(&world, &entry, 40);
    let [row] = rows(&world).try_into().unwrap();
    let guessed: i64 = row.pair.guesses.iter().sum();
    assert!((10..100).contains(&guessed), "{guessed}");
}

/// The words of an answer belong to the run that has asked. When the kernel forgets a request, they are gone, also when its budget was
/// never settled because the worker died.
#[test]
fn nothing_of_an_answer_stays_in_memory_for_a_row() {
    let provider = Provider::saying(answer("200 OK", "", "{\"secret\": \"words\"}"));
    let (world, mut worker) = asking(&provider.address());
    let first = reserved(&world, 1, "cloud", "big");
    let id = carried(&world, &mut worker, &first);
    let kept = Arc::downgrade(&world.app.flights.get(RUN, 0, &id).unwrap());
    // The kernel remembers the newest 16 of a run that have ended.
    for attempt in 2..=20 {
        let entry = reserved(&world, attempt, "cloud", "big");
        carried(&world, &mut worker, &entry);
    }
    assert!(world.app.flights.get(RUN, 0, &id).is_err());
    assert!(kept.upgrade().is_none(), "the answer is still in memory");
    // The row does not need them.
    settled(&world, &first, 40);
    assert_eq!(rows(&world).len(), 1);
}

/// A model can write about its window in an answer. Only the words of a refusal say that a request was too long.
#[test]
fn an_answer_about_the_context_window_is_no_refusal() {
    let provider = Provider::saying(answer("200 OK", "", "{\"text\": \"the context window\"}"));
    let (world, mut worker) = asking(&provider.address());
    let entry = reserved(&world, 1, "cloud", "big");
    let id = carried(&world, &mut worker, &entry);
    let flight = world.app.flights.get(RUN, 0, &id).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    while flight
        .take(1 << 16, Duration::from_millis(50), &|| false)
        .end
        .is_none()
    {
        assert!(Instant::now() < deadline, "the answer has no end");
    }
    assert!(!flight.was_too_long());
}

/// The reserve of the disk is for the end of what has begun (Appendix A, "Storage limits"). The settlement is that, and the row is not.
#[test]
fn on_a_full_disk_the_money_is_settled_and_no_row_is_written() {
    let world = World::new();
    let mut worker = begun(&world);
    let entry = reserved(&world, 1, "cloud", "big");
    assert!(shown(&mut worker, &entry, "cloud", "big"));
    world.app.ledger.set_min_free_bytes(u64::MAX);
    assert_eq!(settled(&world, &entry, 40)["kind"], json!("settled"));
    assert_eq!(rows(&world), []);
    world.app.ledger.set_min_free_bytes(0);
    let entry = reserved(&world, 2, "cloud", "big");
    assert!(shown(&mut worker, &entry, "cloud", "big"));
    settled(&world, &entry, 40);
    assert_eq!(rows(&world).len(), 1);
}
