//! Which places the owner can store, and what a command for one may look like. The cases stand in `evals/contracts/places`, and the organs
//! of the backends read the same ones where they decide the same thing.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::place_generated::Place;
use harness_trust::place::{self, Refusal};
use harness_trust::sandbox::container::{self, Container, Mount};
use serde_json::{Value, json};
use std::path::Path;

fn table(name: &str) -> Value {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../evals/contracts/places");
    serde_json::from_str(&std::fs::read_to_string(folder.join(name)).unwrap()).unwrap()
}

/// The place of a case: the one below `base`, with the members that the case changes.
fn place_of(table: &Value, case: &Value) -> Value {
    let mut place = table["base"][case["of"].as_str().unwrap()].clone();
    for (name, value) in case["change"].as_object().unwrap() {
        place[name] = value.clone();
    }
    place
}

#[test]
fn only_a_place_that_holds_can_be_stored() {
    let table = table("stored.json");
    let cases = table["cases"].as_array().unwrap();
    assert!(cases.len() >= 50, "{}", cases.len());
    for case in cases {
        let answer = place::parse(&place_of(&table, case));
        let code = answer.as_ref().err().map(Refusal::code);
        assert_eq!(code, case["refused"].as_str(), "{}", case["name"]);
    }
}

#[test]
fn two_places_never_have_one_name() {
    let table = table("stored.json");
    let [container, remote] = ["container", "remote"].map(|kind| table["base"][kind].clone());
    let mut twin = remote.clone();
    twin["name"] = container["name"].clone();
    let list = place::parse_list(&json!({"places": [container.clone(), remote]})).unwrap();
    assert_eq!(list.places.len(), 2);
    let refused = place::parse_list(&json!({"places": [container, twin]})).unwrap_err();
    assert_eq!(refused.code(), "ERR_SAME_NAME");
}

#[test]
fn a_command_for_a_place_is_a_program_with_its_words() {
    let long = "α".repeat(3000);
    let many = vec!["x"; 33];
    let much = vec!["y".repeat(4000); 5];
    let cases: Vec<(&str, Value, Option<&str>)> = vec![
        ("a program", json!(["pytest", "-q", "δοκιμές"]), None),
        (
            "words over two lines",
            json!(["python3", "-c", "a = 1\nprint(a)\n"]),
            None,
        ),
        ("a family", json!(["echo", "👩\u{200d}👧 καλημέρα"]), None),
        ("nothing", json!([]), Some("ERR_COMMAND")),
        ("an empty program", json!(["", "x"]), Some("ERR_COMMAND")),
        (
            "a program that is an option",
            json!(["--privileged"]),
            Some("ERR_COMMAND"),
        ),
        (
            "a program that is a variable",
            json!(["LD_PRELOAD=x", "true"]),
            Some("ERR_COMMAND"),
        ),
        (
            "a word that is too long",
            json!(["echo", long]),
            Some("ERR_COMMAND"),
        ),
        ("too many words", json!(many), Some("ERR_COMMAND")),
        ("too much in all", json!(much), Some("ERR_COMMAND")),
        (
            "a zero byte",
            json!(["echo", "a\u{0}b"]),
            Some("ERR_CONTROL"),
        ),
        (
            "a sign for a terminal",
            json!(["echo", "a\u{1b}[2Jb"]),
            Some("ERR_CONTROL"),
        ),
        (
            "a sign that nobody sees",
            json!(["echo", "a\u{200b}b"]),
            Some("ERR_HIDDEN_CHARACTER"),
        ),
        (
            "text that turns around",
            json!(["echo", "a\u{202e}b"]),
            Some("ERR_HIDDEN_CHARACTER"),
        ),
        (
            "a joint between letters",
            json!(["echo", "a\u{200d}b"]),
            Some("ERR_HIDDEN_CHARACTER"),
        ),
    ];
    for (name, argv, refused) in cases {
        let argv: Vec<String> = serde_json::from_value(argv).unwrap();
        let answer = place::check_argv(&argv);
        assert_eq!(answer.err().as_ref().map(Refusal::code), refused, "{name}");
    }
}

#[test]
fn a_command_starts_in_the_folder_of_its_place_or_below_it() {
    for good in [".", "src", "src/μονάδες", "a,b=c", "...three"] {
        assert_eq!(place::check_folder(good), Ok(()), "{good}");
    }
    for bad in [
        "", "..", "src/..", "../x", "/etc", "src//x", "src/", "./src", "~", "~/x", "a\nb",
        "a\u{0}b",
    ] {
        let refused = place::check_folder(bad).unwrap_err();
        assert_eq!(refused.code(), "ERR_FOLDER", "{bad:?}");
    }
}

#[test]
fn the_words_of_a_container_are_those_of_the_table() {
    let table = table("container.json");
    for case in table["cases"].as_array().unwrap() {
        let mut all = table["base"].clone();
        for (name, value) in case["change"].as_object().unwrap() {
            match value.as_object() {
                Some(members) => {
                    for (member, value) in members {
                        all[name][member] = value.clone();
                    }
                }
                None => all[name] = value.clone(),
            }
        }
        let Place::Container(place) = place::parse(&all["place"]).unwrap() else {
            panic!("{all}");
        };
        let argv: Vec<String> = serde_json::from_value(all["argv"].clone()).unwrap();
        let mounts: Vec<Mount> = serde_json::from_value(all["mounts"].clone()).unwrap();
        let answer = container::words(&Container {
            place: &place,
            argv: &argv,
            folder: all["folder"].as_str().unwrap(),
            name: all["name"].as_str().unwrap(),
            home: all["home"].as_str().unwrap(),
            user: all["user"].as_str().unwrap(),
            project: Path::new(all["project"].as_str().unwrap()),
            mounts: &mounts,
        });
        match case["refused"].as_str() {
            Some(code) => assert_eq!(answer.unwrap_err().code(), code, "{}", case["name"]),
            None => assert_eq!(json!(answer.unwrap()), case["words"], "{}", case["name"]),
        }
    }
}
