//! The search over past conversations through the socket (plan §9.1 "Session search", H7): the hit names the exact characters of
//! the original text, a program stays in one project, and the owner looks into all of them only by saying so.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::{Value, json};

fn with_token(home: &Home, token: &str) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token(token)));
    client
}

fn ok(client: &mut Client, method: &str, params: Value) -> Value {
    let answer = client.call(method, params);
    assert!(answer.get("result").is_some(), "{method}: {answer}");
    answer["result"].clone()
}

fn code(answer: &Value) -> &str {
    answer["error"]["data"]["code"]
        .as_str()
        .unwrap_or("no error")
}

fn begin(system: &mut Client, session: &str, project: Option<&str>) {
    let mut params =
        json!({"session_id": session, "surface": "tui", "mode": "ask", "model_profile": "default"});
    if let Some(project) = project {
        params["project_id"] = json!(project);
    }
    ok(system, "ledger.session_create", params);
}

fn say(system: &mut Client, entry: &str, session: &str, turn: i64, role: &str, body: &str) {
    let params = json!({"entry_id": entry, "session_id": session, "turn_index": turn, "role": role, "body": body,
        "command_id": format!("cmd-{entry}")});
    ok(system, "ledger.append_entry", params);
}

/// The original text of a place, read as every client reads it.
fn text_of(client: &mut Client, place: &Value) -> String {
    let asked = json!({"sha256": place["content_sha256"], "project_id": place["project_id"]});
    let blob = ok(client, "store.get_blob", asked);
    let hex = blob["data_hex"].as_str().unwrap();
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    String::from_utf8(bytes).unwrap()
}

#[test]
fn a_hit_leads_to_the_exact_characters_of_the_entry() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = with_token(&home, "system.token");
    begin(&mut system, "sess-1", Some("proj-alpha"));
    let long = "Άλλα λόγια πριν από αυτό που ψάχνουμε. ".repeat(40);
    let body = format!("{long}Οι θύρες 😀 του διακομιστή είναι 4470 και 8642. {long}");
    say(&mut system, "entry-1", "sess-1", 0, "user", "Ποια θέλουμε;");
    say(&mut system, "entry-2", "sess-1", 0, "assistant", &body);
    say(&mut system, "entry-3", "sess-1", 1, "user", "Ευχαριστώ");

    // The other form of the word comes from the search rules of the harness.
    let page = ok(
        &mut system,
        "ledger.session_search",
        json!({"project_id": "proj-alpha", "query": "θύρα διακομιστή", "limit": 5}),
    );
    assert_eq!(page["items"].as_array().map(Vec::len), Some(1), "{page}");
    assert_eq!(page["next_cursor"], Value::Null);
    let hit = &page["items"][0];
    assert_eq!(hit["entry_id"], json!("entry-2"));
    assert_eq!(hit["role"], json!("assistant"));
    assert_eq!(hit["surface"], json!("tui"));
    assert_eq!(
        hit["score"]["reason"],
        json!("other forms of the words: θύρες")
    );

    let asked = json!({"entry_id": "entry-2", "project_id": "proj-alpha"});
    let place = ok(&mut system, "ledger.get_entry", asked);
    assert_eq!(
        (&place["session_id"], &place["turn_index"]),
        (&json!("sess-1"), &json!(0))
    );
    assert_eq!(place["surface"], json!("tui"));
    let text = text_of(&mut system, &place);
    assert_eq!(text, body);
    let (start, end) = (hit["start"].as_u64().unwrap(), hit["end"].as_u64().unwrap());
    let cut: String = text
        .chars()
        .skip(usize::try_from(start).unwrap())
        .take(usize::try_from(end - start).unwrap())
        .collect();
    assert!(cut.contains("Οι θύρες 😀 του διακομιστή"), "{cut}");
    assert_eq!(hit["passage"], json!(format!("…{cut}…")));
}

#[test]
fn a_program_stays_in_one_project_and_the_owner_asks_for_all_of_them() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = with_token(&home, "system.token");
    let mut owner = with_token(&home, "owner.token");
    for (number, project) in [Some("proj-alpha"), Some("proj-beta"), None]
        .into_iter()
        .enumerate()
    {
        let session = format!("sess-{number}");
        begin(&mut system, &session, project);
        say(
            &mut system,
            &format!("entry-{number}"),
            &session,
            0,
            "user",
            "Το ίδιο μυστικό",
        );
    }
    let ids = |page: &Value| -> Vec<String> {
        let mut ids: Vec<String> = page["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|hit| hit["entry_id"].as_str().unwrap().to_owned())
            .collect();
        ids.sort();
        ids
    };
    let asked = |scope: Value| {
        let mut params = json!({"query": "μυστικό", "limit": 10});
        params
            .as_object_mut()
            .unwrap()
            .extend(scope.as_object().unwrap().clone());
        params
    };
    let one = json!({"project_id": "proj-alpha"});
    let all = json!({"all_projects": true});
    for client in [&mut system, &mut owner] {
        let page = ok(client, "ledger.session_search", asked(one.clone()));
        assert_eq!(ids(&page), ["entry-0"]);
        let page = ok(
            client,
            "ledger.session_search",
            asked(json!({"project_id": "home"})),
        );
        assert_eq!(ids(&page), ["entry-2"]);
        for unclear in [
            json!({}),
            json!({"project_id": "proj-alpha", "all_projects": true}),
        ] {
            let refused = client.call("ledger.session_search", asked(unclear));
            assert_eq!(code(&refused), "ERR_CONTRACT_RULE", "{refused}");
        }
    }
    let page = ok(&mut owner, "ledger.session_search", asked(all.clone()));
    assert_eq!(ids(&page), ["entry-0", "entry-1", "entry-2"]);
    let refused = system.call("ledger.session_search", asked(all));
    assert_eq!(code(&refused), "ERR_DENIED");
    let refused = system.call(
        "ledger.get_entry",
        json!({"entry_id": "entry-1", "all_projects": true}),
    );
    assert_eq!(code(&refused), "ERR_DENIED");
    ok(
        &mut owner,
        "ledger.get_entry",
        json!({"entry_id": "entry-1", "all_projects": true}),
    );

    // A foreign entry and one that never was give the same answer.
    let answers: Vec<String> = ["entry-1", "entry-9"]
        .map(|entry| {
            let asked = json!({"entry_id": entry, "project_id": "proj-alpha"});
            let answer = system.call("ledger.get_entry", asked);
            answer["error"].to_string().replace(entry, "X")
        })
        .to_vec();
    assert_eq!(answers[0], answers[1]);
    assert!(answers[0].contains("ERR_NOT_FOUND"), "{}", answers[0]);
}

#[test]
fn nobody_without_a_token_searches_and_a_wrong_filter_is_refused() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut stranger = Client::connect(&home.socket());
    stranger.handshake(None);
    let asked = json!({"project_id": "proj-alpha", "query": "λέξη", "limit": 5});
    for (method, params) in [
        ("ledger.session_search", asked.clone()),
        (
            "ledger.get_entry",
            json!({"entry_id": "entry-1", "project_id": "proj-alpha"}),
        ),
    ] {
        let refused = stranger.call(method, params);
        assert_eq!(refused["error"]["code"], json!(-32001), "{refused}");
    }
    let mut system = with_token(&home, "system.token");
    for (member, value) in [
        ("roles", json!(["boss"])),
        ("outcome", json!("running")),
        ("since", json!("yesterday")),
        ("cursor", json!("nonsense")),
        ("limit", json!(0)),
        ("query", json!("…")),
        ("rules", json!({"version": 1})),
        ("may_leave", json!("no")),
        ("except_session_id", json!(7)),
    ] {
        let mut params = asked.clone();
        params[member] = value;
        let refused = system.call("ledger.session_search", params);
        assert!(refused.get("error").is_some(), "{member}: {refused}");
    }
    let roles = json!({"project_id": "proj-alpha", "query": "λέξη", "limit": 5, "roles": ["user", "steer"], "outcome": "failed"});
    let page = ok(&mut system, "ledger.session_search", roles);
    assert_eq!(page, json!({"items": [], "next_cursor": null}));
}

/// Which conversations these are, the tests of the ledger say. Here nothing of the wish is lost on its way to it.
#[test]
fn a_caller_that_sends_words_away_gets_nothing_that_stays_here() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = with_token(&home, "system.token");
    for session in ["sess-1", "sess-2"] {
        begin(&mut system, session, Some("proj-alpha"));
        say(
            &mut system,
            &format!("entry-{session}"),
            session,
            0,
            "user",
            "Ο κωδικός της πόρτας",
        );
    }
    let mut found = |more: Value| -> Vec<String> {
        let mut params = json!({"project_id": "proj-alpha", "query": "κωδικός", "limit": 5});
        params
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        let page = ok(&mut system, "ledger.session_search", params);
        let hits = page["items"].as_array().unwrap().iter();
        hits.map(|hit| hit["entry_id"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(found(json!({"may_leave": false})).len(), 2);
    assert_eq!(
        found(json!({"except_session_id": "sess-2"})),
        ["entry-sess-1"]
    );
    // No run was in them, so nobody knows that their words have ever left this computer.
    assert!(found(json!({"may_leave": true})).is_empty());
    let mut entry =
        json!({"entry_id": "entry-sess-1", "project_id": "proj-alpha", "may_leave": false});
    ok(&mut system, "ledger.get_entry", entry.clone());
    entry["may_leave"] = json!(true);
    let hidden = system.call("ledger.get_entry", entry.clone());
    entry["entry_id"] = json!("entry-none");
    let missing = system.call("ledger.get_entry", entry);
    assert_eq!(code(&hidden), "ERR_NOT_FOUND");
    assert_eq!(
        hidden["error"].to_string().replace("entry-sess-1", "X"),
        missing["error"].to_string().replace("entry-none", "X")
    );
}

#[test]
fn a_hit_without_its_text_is_still_a_place() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = with_token(&home, "system.token");
    begin(&mut system, "sess-1", Some("proj-alpha"));
    say(
        &mut system,
        "entry-1",
        "sess-1",
        4,
        "user",
        "Χαμένο κείμενο",
    );
    let asked = json!({"entry_id": "entry-1", "project_id": "proj-alpha"});
    let place = ok(&mut system, "ledger.get_entry", asked);
    let digest = place["content_sha256"].as_str().unwrap();
    let mut gone = 0;
    let mut folders = vec![home.path()];
    while let Some(folder) = folders.pop() {
        for item in std::fs::read_dir(folder).unwrap() {
            let path = item.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else if path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .contains(&digest[2..])
            {
                std::fs::remove_file(path).unwrap();
                gone += 1;
            }
        }
    }
    assert_eq!(gone, 1, "the file of the text");
    let page = ok(
        &mut system,
        "ledger.session_search",
        json!({"project_id": "proj-alpha", "query": "χαμένο", "limit": 5}),
    );
    let hit = &page["items"][0];
    assert_eq!(hit["turn_index"], json!(4), "{page}");
    assert_eq!(
        (&hit["passage"], &hit["start"], &hit["end"]),
        (&json!(""), &json!(0), &json!(0))
    );
}

/// A window that begins in the middle of a stored secret would show the rest of it, and nobody could tell any more what that is. So the
/// secrets go out of the whole text before the window is cut.
#[test]
fn a_passage_that_begins_in_the_middle_of_a_secret_says_nothing_of_it() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = with_token(&home, "system.token");
    let mut owner = with_token(&home, "owner.token");
    // Made here, so that no secret stands in a file. The index sees nine words in it.
    let own = (1..10)
        .map(|at| format!("part{at}x"))
        .collect::<Vec<_>>()
        .join("-");
    let wish = json!({"name": "provider.demo", "value": own});
    ok(&mut owner, "trust.secret_set", wish);
    begin(&mut system, "sess-1", Some("proj-alpha"));
    let before = "άλλα λόγια πριν ".repeat(20);
    let after = " και άλλα μετά".repeat(20);
    for (at, words) in ["", "δύο λέξεις ", "και τώρα πέντε λέξεις εδώ "]
        .iter()
        .enumerate()
    {
        let body = format!("{before}{own} {words}βρεςεδώ **ναι**{after}");
        let entry = format!("entry-{at}");
        say(&mut system, &entry, "sess-1", 0, "user", &body);
    }
    let page = ok(
        &mut system,
        "ledger.session_search",
        json!({"project_id": "proj-alpha", "query": "βρεςεδώ", "limit": 5}),
    );
    let hits = page["items"].as_array().unwrap();
    assert_eq!(hits.len(), 3, "{page}");
    for hit in hits {
        let passage = hit["passage"].as_str().unwrap();
        assert!(!passage.contains("part"), "{passage}");
        assert!(passage.starts_with("…*** "), "{passage}");
        assert!(passage.contains("βρεςεδώ **ναι** και"), "{passage}");
        // The place is still the one in the text as it was written.
        let asked = json!({"entry_id": hit["entry_id"], "project_id": "proj-alpha"});
        let entry = ok(&mut system, "ledger.get_entry", asked);
        let whole: Vec<char> = text_of(&mut system, &entry).chars().collect();
        let place = |name: &str| usize::try_from(hit[name].as_u64().unwrap()).unwrap();
        let written: String = whole[place("start")..place("end")].iter().collect();
        assert!(written.contains("part9x "), "{written}");
        assert!(written.contains("βρεςεδώ **ναι** και"), "{written}");
    }
}
