//! A request to a provider needs a reservation of its own (plan §8.5 and H8, chunk M2.2). The kernel looks at the reservation itself: the
//! worker that sends is not the one that says what a run may spend.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::wait_death;
use common::provider::{Provider, answer, home_with, keep_key, models, question, reserve};
use common::work::{code_of, contract, ok, system, token_of, until_lost, worker};
use common::{Client, Home, start};
use serde_json::{Value, json};
use std::sync::Barrier;
use std::time::{Duration, Instant};

const RUN: &str = "run-1";
/// What `question("a")` can cost at most by the prices of the test: 100 tokens to write, and each byte of the body twice.
const MOST_USD: f64 = 0.008_178;

fn submit(system: &mut Client, run_id: &str, caps: Value) -> String {
    let mut contract = contract(run_id);
    contract["privacy"] = json!({"local_only": false, "allowed_providers": ["cloud", "other"]});
    contract["caps"] = caps;
    // The session is there already for a second run.
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    token_of(&system.call(
        "run.submit",
        json!({"command_id": format!("submit-{run_id}"), "contract": contract}),
    ))
}

fn ask(run_id: &str, entry_id: &str) -> Value {
    json!({"run_id": run_id, "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": question("a")})
}

fn with(mut wish: Value, member: &str, value: Value) -> Value {
    wish[member] = value;
    wish
}

/// Waits for the end of a request that was opened: its status, and the code of its failure.
fn end_of(worker: &mut Client, run_id: &str, begun: Value) -> (Option<u64>, String) {
    let id = ok(begun)["request_id"].clone();
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        assert!(Instant::now() < deadline, "no end");
        let wish = json!({"run_id": run_id, "request_id": id, "wait_ms": 5_000});
        let piece = ok(worker.call("provider.read_answer", wish));
        if piece["has_ended"] == json!(true) {
            let failed = piece["failed"].to_string();
            return (piece["status"].as_u64(), failed);
        }
    }
}

/// Without `limits.json` nothing may cost money. The contract has room for one request, and the kernel refuses to reserve for it.
#[test]
fn no_request_leaves_without_a_reservation() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = Home::new();
    home.config("models.json", &models(&provider.address()).to_string());
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(
        &mut system,
        RUN,
        json!({"max_cost_usd": MOST_USD + 0.000_1}),
    );
    let wish = json!({"run_id": RUN, "lease_epoch": 0, "attempt": 1, "provider_id": "cloud", "model_id": "big",
                      "tokens_high": 1_000, "cost_usd_high": MOST_USD});
    assert_eq!(
        code_of(&system.call("guards.reserve", wish)),
        "ERR_BUDGET_EXHAUSTED"
    );
    let mut worker = worker(&home, &token);
    let mut without = ask(RUN, "");
    without.as_object_mut().unwrap().remove("entry_id");
    for wish in [
        without.clone(),
        with(without, "entry_id", Value::Null),
        ask(RUN, ""),
        ask(RUN, "budget-that-nobody-has"),
    ] {
        let answer = worker.call("provider.open_request", wish);
        assert_eq!(code_of(&answer), "ERR_NOT_RESERVED", "{answer}");
    }
    assert!(provider.got().is_empty());
}

#[test]
fn a_reservation_pays_for_one_request_also_when_two_come_at_once() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_of_two(&provider);
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let token = submit(&mut system, RUN, json!({}));
    let mut mine = worker(&home, &token);
    let entry = reserve(&home, RUN, json!({}));
    let begun = mine.call("provider.open_request", ask(RUN, &entry));
    assert_eq!(end_of(&mut mine, RUN, begun).0, Some(200));
    let answer = mine.call("provider.open_request", ask(RUN, &entry));
    assert_eq!(code_of(&answer), "ERR_NOT_RESERVED");
    assert!(answer.to_string().contains("used already"), "{answer}");

    for round in 0..5 {
        let entry = reserve(&home, RUN, json!({}));
        let together = Barrier::new(6);
        let good = std::thread::scope(|scope| {
            let asked: Vec<_> = (0..6)
                .map(|_| {
                    scope.spawn(|| {
                        let mut one = worker(&home, &token);
                        together.wait();
                        let begun = one.call("provider.open_request", ask(RUN, &entry));
                        if begun.get("error").is_some() {
                            assert_eq!(code_of(&begun), "ERR_NOT_RESERVED");
                            return 0;
                        }
                        assert_eq!(end_of(&mut one, RUN, begun).0, Some(200));
                        1
                    })
                })
                .collect();
            asked
                .into_iter()
                .map(|one| one.join().unwrap())
                .sum::<i32>()
        });
        assert_eq!(good, 1, "round {round}");
    }
    assert_eq!(provider.got().len(), 6);
}

#[test]
fn a_reservation_that_was_settled_or_given_back_pays_for_nothing() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_of_two(&provider);
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let mut mine = worker(&home, &submit(&mut system, RUN, json!({})));
    for end in [
        json!({"outcome": "used", "tokens": 1, "cost_usd": 0.0}),
        json!({"outcome": "not_made"}),
        json!({"outcome": "unknown"}),
    ] {
        let entry = reserve(&home, RUN, json!({}));
        let mut settle = json!({"run_id": RUN, "lease_epoch": 0, "entry_id": entry});
        settle
            .as_object_mut()
            .unwrap()
            .extend(end.as_object().unwrap().clone());
        ok(system.call("guards.settle", settle));
        let answer = mine.call("provider.open_request", ask(RUN, &entry));
        assert_eq!(code_of(&answer), "ERR_NOT_RESERVED", "{end}");
    }
    assert!(provider.got().is_empty());
}

#[test]
fn a_reservation_belongs_to_one_run_one_provider_and_one_model() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_of_two(&provider);
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let mut mine = worker(&home, &submit(&mut system, RUN, json!({})));
    submit(&mut system, "run-2", json!({}));
    let foreign = reserve(&home, "run-2", json!({}));
    let refused = |worker: &mut Client, wish: Value| {
        let answer = worker.call("provider.open_request", wish);
        assert_eq!(code_of(&answer), "ERR_NOT_RESERVED", "{answer}");
        answer["error"]["message"].as_str().unwrap().to_owned()
    };
    // The run learns nothing about the budget of another run: the words are those for a name that nobody has.
    assert_eq!(
        refused(&mut mine, ask(RUN, &foreign)),
        refused(&mut mine, ask(RUN, "budget-that-nobody-has"))
    );
    let other_provider = reserve(&home, RUN, json!({"provider_id": "other"}));
    refused(&mut mine, ask(RUN, &other_provider));
    let other_model = reserve(&home, RUN, json!({"model_id": "small"}));
    refused(&mut mine, ask(RUN, &other_model));
    // Whoever reserved it did not say for which model.
    let nameless = reserve(&home, RUN, json!({"model_id": null}));
    refused(&mut mine, ask(RUN, &nameless));
    assert!(provider.got().is_empty());
    // Nothing of that has used them up.
    let begun = mine.call(
        "provider.open_request",
        with(ask(RUN, &other_provider), "provider", json!("other")),
    );
    assert_eq!(end_of(&mut mine, RUN, begun).0, Some(200));
}

#[test]
fn a_request_stays_below_what_was_reserved_for_it() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_of_two(&provider);
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    let mut mine = worker(
        &home,
        &submit(&mut system, RUN, json!({"max_cost_usd": 5.0})),
    );
    let mut sent = |more: Value| {
        let entry = reserve(&home, RUN, more);
        let begun = mine.call("provider.open_request", ask(RUN, &entry));
        end_of(&mut mine, RUN, begun)
    };
    // One millionth less than it can cost, and the run itself has far more. A price that nobody knew has reserved no money. And one
    // token less than it can have: 100 may be written, and the question has 89 bytes.
    for less in [
        json!({"cost_usd_high": 0.008_177}),
        json!({"cost_usd_high": 0.0}),
        json!({"cost_usd_high": null}),
        json!({"tokens_high": 129}),
    ] {
        let (status, failed) = sent(less.clone());
        assert_eq!(status, None, "{less}");
        assert!(
            failed.contains("ERR_DENIED") && failed.contains("are allowed"),
            "{failed}"
        );
    }
    assert!(provider.got().is_empty());
    let (status, failed) = sent(json!({"cost_usd_high": MOST_USD, "tokens_high": 130}));
    assert_eq!((status, failed.as_str()), (Some(200), "null"));
}

#[test]
fn a_reservation_from_before_a_restart_or_of_a_lost_worker_pays_for_nothing() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_of_two(&provider);
    let mut kernel = start(&home);
    keep_key(&home);
    let mut first = system(&home);
    let mut mine = worker(&home, &submit(&mut first, RUN, json!({})));
    let used = reserve(&home, RUN, json!({}));
    let begun = mine.call("provider.open_request", ask(RUN, &used));
    assert_eq!(end_of(&mut mine, RUN, begun).0, Some(200));
    let unused = reserve(&home, RUN, json!({}));
    kernel.child.kill().unwrap();
    wait_death(&mut kernel);

    let _next = start(&home);
    keep_key(&home);
    let mut again = system(&home);
    let take = json!({"command_id": "take", "run_id": RUN});
    let taken = until_lost(|| again.call("run.take_over", take.clone()));
    let mut next = worker(&home, &token_of(&taken));
    for entry in [&used, &unused] {
        let answer = next.call("provider.open_request", ask(RUN, entry));
        assert_eq!(code_of(&answer), "ERR_NOT_RESERVED");
    }
    assert_eq!(provider.got().len(), 1);
    let own = reserve(&home, RUN, json!({}));
    let begun = next.call("provider.open_request", ask(RUN, &own));
    assert_eq!(end_of(&mut next, RUN, begun).0, Some(200));
}

/// A home whose owner has the provider under two names, and has allowed money.
fn home_of_two(provider: &Provider) -> Home {
    let mut file = models(&provider.address());
    let mut other = file["providers"][0].clone();
    other["id"] = json!("other");
    file["providers"].as_array_mut().unwrap().push(other);
    let home = home_with(&provider.address());
    home.config("models.json", &file.to_string());
    home
}

/// The data of a picture, as long as this. The broker reads no picture: a number of its owner says what one costs.
fn picture(data: &str) -> Value {
    json!({"type": "image_url", "image_url": {"url": format!("data:image/png;base64,{data}")}})
}

/// `most_tokens_per_picture` in `config/models.json`. The kernel reads the file again for each request.
#[test]
fn a_picture_goes_only_to_a_model_of_which_its_owner_has_said_what_one_costs() {
    const EACH: usize = 1_600;
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    keep_key(&home);
    let token = submit(&mut system(&home), RUN, json!({}));
    let mut mine = worker(&home, &token);
    let say = |cost: Value| {
        let mut file = models(&provider.address());
        if !cost.is_null() {
            file["providers"][0]["models"][0]["most_tokens_per_picture"] = cost;
        }
        home.config("models.json", &file.to_string());
    };
    let data = "QUJD".repeat(5_000);
    let text = json!({"type": "text", "text": "Τι δείχνει;"});
    let of_the_person = |count: usize| {
        let mut parts = vec![text.clone()];
        parts.extend((0..count).map(|_| picture(&data)));
        with(
            question("a"),
            "messages",
            json!([{"role": "user", "content": parts}]),
        )
    };
    let of_a_tool = with(
        question("a"),
        "messages",
        json!([
            {"role": "user", "content": "Δες το."},
            {"role": "assistant", "content": null, "tool_calls": [
                {"id": "c1", "type": "function", "function": {"name": "read", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "c1", "content": [text.clone(), picture(&data)]},
        ]),
    );
    let mut sent = |body: &Value, tokens: usize| {
        let entry = reserve(&home, RUN, json!({"tokens_high": tokens}));
        let wish = with(ask(RUN, &entry), "body", body.clone());
        let begun = mine.call("provider.open_request", wish);
        if begun.get("error").is_some() {
            return (None, begun.to_string());
        }
        end_of(&mut mine, RUN, begun)
    };

    // As the file is today: nobody has said it.
    let (status, why) = sent(&of_the_person(1), 1_000_000);
    assert_eq!(status, None, "{why}");
    assert!(why.contains("has no price for a picture"), "{why}");

    // Its data costs nothing by its length, and each picture what the owner has written.
    say(json!(EACH));
    for (body, count) in [
        (of_the_person(1), 1),
        (of_the_person(10), 10),
        (of_a_tool, 1),
    ] {
        let words = body.to_string().len() - count * data.len();
        let exact = words.div_ceil(3) + count * EACH + 100;
        let (status, why) = sent(&body, exact - 1);
        assert_eq!(status, None, "{count}");
        assert!(
            why.contains("ERR_DENIED") && why.contains("are allowed"),
            "{why}"
        );
        assert_eq!(sent(&body, exact).0, Some(200), "{count}");
        let got: Value = serde_json::from_slice(&provider.got().pop().unwrap().body).unwrap();
        assert_eq!(got, body, "{count}");
    }
    assert_eq!(provider.got().len(), 3);

    // One that the provider would have to fetch, and one that can hold a program, go to nobody.
    for url in [
        "https://pictures.example/a.png",
        "data:image/svg+xml;base64,QUJD",
        "data:image/png,QUJD",
    ] {
        let strange = json!([{"type": "image_url", "image_url": {"url": url}}]);
        let body = with(
            question("a"),
            "messages",
            json!([{"role": "user", "content": strange}]),
        );
        let (status, why) = sent(&body, 1_000_000);
        assert_eq!(status, None, "{url}");
        assert!(why.contains("a picture must be inline"), "{url}: {why}");
    }

    // A number that is none closes the whole file, as every wrong setting does.
    for wrong in [json!(0), json!(-1), json!(1.5), json!("1600"), json!(true)] {
        say(wrong.clone());
        let (status, why) = sent(&question("a"), 1_000_000);
        assert_eq!(status, None, "{wrong}");
        assert!(why.contains("ERR_SETTINGS_INVALID"), "{wrong}: {why}");
    }
    say(Value::Null);
    let (status, why) = sent(&of_the_person(1), 1_000_000);
    assert_eq!(status, None, "{why}");
    assert_eq!(provider.got().len(), 3);
}
