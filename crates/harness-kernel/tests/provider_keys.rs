//! Several keys of one provider (plan §5.4 "Provider broker", D243). The run says which one of the owner's list a request takes. The kernel adds it,
//! writes its name down, and gives a run no other key.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::provider::{Provider, answer, home_with, models, question, reserve};
use common::work::{contract, ok, system, token_of, worker};
use common::{Client, Home, Kernel, start};
use serde_json::{Value, json};

const RUN: &str = "run-1";

fn key(name: &str) -> String {
    format!("{}{name}-{}", "sk-example-", "q7".repeat(9))
}

/// A run that may ask the provider `cloud`, whose settings have these members in the place of its one key.
fn begun(provider: &Provider, members: &Value) -> (Home, Kernel, Client) {
    let home = home_with(&provider.address());
    let kernel = start(&home);
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    for name in ["work", "own", "tickets"] {
        ok(owner.call(
            "trust.secret_set",
            json!({"name": name, "value": key(name)}),
        ));
    }
    write(&home, provider, members);
    let mut contract = contract(RUN);
    contract["privacy"] = json!({"local_only": false, "allowed_providers": ["cloud"]});
    let mut system = system(&home);
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    let run = system.call(
        "run.submit",
        json!({"command_id": "submit-1", "contract": contract}),
    );
    let worker = worker(&home, &token_of(&run));
    (home, kernel, worker)
}

fn write(home: &Home, provider: &Provider, members: &Value) {
    let mut file = models(&provider.address());
    let one = file["providers"][0].as_object_mut().unwrap();
    one.remove("secret");
    one.extend(members.as_object().unwrap().clone());
    home.config("models.json", &file.to_string());
}

/// Sends a question with this key and reads its whole answer. The code when it was refused.
fn ask(home: &Home, worker: &mut Client, key: &Value) -> Result<Value, String> {
    let entry_id = reserve(home, RUN, json!({}));
    ask_for(worker, &json!(entry_id), key)
}

fn ask_for(worker: &mut Client, entry_id: &Value, key: &Value) -> Result<Value, String> {
    let mut wish = json!({"run_id": RUN, "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": question("Καλημέρα")});
    if !key.is_null() {
        wish["key_name"] = key.clone();
    }
    let begun = worker.call("provider.open_request", wish);
    let Some(id) = begun["result"]["request_id"].as_str() else {
        return Err(begun["error"]["data"]["code"]
            .as_str()
            .unwrap_or_default()
            .to_owned());
    };
    loop {
        let read = json!({"run_id": RUN, "request_id": id, "wait_ms": 5_000});
        let piece = ok(worker.call("provider.read_answer", read));
        if piece["has_ended"] == json!(true) {
            return Ok(piece);
        }
    }
}

#[test]
fn a_request_takes_the_key_that_the_run_names_out_of_the_list_of_the_owner_and_no_other_one() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let (home, _kernel, mut worker) = begun(&provider, &json!({"keys": ["work", "own"]}));
    let used = || {
        let got = provider.got();
        let of = |name: &str| {
            got.iter()
                .filter(|one| one.header("authorization") == Some(&format!("Bearer {}", key(name))))
                .count()
        };
        (of("work"), of("own"), got.len())
    };
    // Whoever names none gets the first one.
    ask(&home, &mut worker, &Value::Null).unwrap();
    ask(&home, &mut worker, &json!("work")).unwrap();
    ask(&home, &mut worker, &json!("own")).unwrap();
    assert_eq!(used(), (2, 1, 3));
    // It is stored, and the owner has not given it to this provider.
    for name in ["tickets", "nothing", ""] {
        assert_eq!(
            ask(&home, &mut worker, &json!(name)).unwrap_err(),
            "ERR_DENIED"
        );
    }
    assert_eq!(used().2, 3);
    // A name that is refused uses nothing up: the same reservation still pays for the right one.
    let entry_id = json!(reserve(&home, RUN, json!({})));
    let refused = ask_for(&mut worker, &entry_id, &json!("tickets"));
    assert_eq!(refused.unwrap_err(), "ERR_DENIED");
    ask_for(&mut worker, &entry_id, &json!("own")).unwrap();
    assert_eq!(used(), (2, 2, 4));
    // The money and the use are those of the provider, and which key a request had is known.
    let wish = json!({"provider_id": "cloud", "tokens_high": 0, "cost_usd_high": 0});
    let budget = ok(system(&home).call("guards.owner_budget", wish));
    assert_eq!(
        budget["keys"],
        json!([
            {"provider_id": "cloud", "key": "own", "requests": 2},
            {"provider_id": "cloud", "key": "work", "requests": 2},
        ])
    );
    // A change of the list counts for the next request.
    write(&home, &provider, &json!({"keys": ["own"]}));
    assert_eq!(
        ask(&home, &mut worker, &json!("work")).unwrap_err(),
        "ERR_DENIED"
    );
    write(&home, &provider, &json!({"secret": "work"}));
    ask(&home, &mut worker, &json!("work")).unwrap();
    assert_eq!(
        ask(&home, &mut worker, &json!("own")).unwrap_err(),
        "ERR_DENIED"
    );
    assert_eq!(used(), (3, 2, 5));
}

#[test]
fn a_list_of_keys_that_can_be_read_in_two_ways_stops_the_whole_file() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let (home, _kernel, mut worker) = begun(&provider, &json!({"keys": ["work"]}));
    let many: Vec<String> = (0..9).map(|at| format!("key-{at}")).collect();
    for members in [
        json!({"keys": []}),
        json!({"keys": ["work", "work"]}),
        json!({"keys": ["work"], "secret": "work"}),
        json!({"keys": ["work", "Not A Name"]}),
        json!({"keys": many}),
    ] {
        write(&home, &provider, &members);
        let refused = ask(&home, &mut worker, &json!("work")).unwrap_err();
        assert_eq!(refused, "ERR_SETTINGS_INVALID", "{members}");
    }
    assert!(provider.got().is_empty());
}
