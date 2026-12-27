//! The methods of the memory index through the socket (plan §9.1, H7 and Appendix B): who may call what, that the files of the vault
//! are read in and found, that a claim waits for a decision, and that nothing private is told to anybody.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{Client, Home, start};
use serde_json::{Value, json};

const PROJECT: &str = "proj-alpha";

fn with_token(home: &Home, token: &str) -> Client {
    let mut client = Client::connect(&home.socket());
    client.handshake(Some(&home.token(token)));
    client
}

fn owner(home: &Home) -> Client {
    with_token(home, "owner.token")
}

fn system(home: &Home) -> Client {
    with_token(home, "system.token")
}

fn code(reply: &Value) -> Value {
    reply["error"]["data"]["code"].clone()
}

/// A note as the vault sends it.
fn note(name: &str, layer: &str, body: &str) -> Value {
    let folder = match layer {
        "working" => "00_working",
        "episodic" => "10_episodic",
        "semantic" => "20_semantic",
        _ => "30_procedural",
    };
    json!({
        "note_id": format!("note-{name}"), "rel_path": format!("{folder}/{name}.md"), "source_sha256": "ab".repeat(32),
        "project_id": PROJECT, "layer": layer, "title": "Σημείωση", "body": body, "tags": [],
        "valid_from": "2026-01-02T10:00:00.000Z", "replaces": [], "derived_from": [], "pinned": false,
        "ai_visible": true, "probation": false, "origin_id": "user", "evidence": [], "confidence": 0.8,
    })
}

fn read_in(system: &mut Client, notes: &[Value]) -> Value {
    let reply = system.call(
        "memory.index_sync",
        json!({"project_id": PROJECT, "notes": notes}),
    );
    assert!(reply.get("error").is_none(), "{reply}");
    reply["result"].clone()
}

fn search(client: &mut Client, query: &str, for_ai: bool) -> Vec<Value> {
    let asked = json!({"project_id": PROJECT, "query": query, "for_ai": for_ai, "limit": 10});
    let reply = client.call("memory.fts_search", asked);
    reply["result"]
        .as_array()
        .unwrap_or_else(|| panic!("{reply}"))
        .clone()
}

fn ids(hits: &[Value]) -> Vec<&str> {
    hits.iter()
        .map(|hit| hit["note_id"].as_str().expect("an ID"))
        .collect()
}

#[test]
fn notes_are_read_in_and_a_claim_is_seen_by_the_ai_after_a_yes() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut owner, mut system) = (owner(&home), system(&home));
    let notes = [
        note("port", "semantic", "Η θύρα του API είναι 4470."),
        note("day", "episodic", "Μιλήσαμε για τις θύρες."),
    ];
    let done = read_in(&mut system, &notes);
    assert_eq!(
        done,
        json!({"indexed": 2, "removed": 0, "wanted": [], "refused": [], "projects": [PROJECT]})
    );

    // The other form of the word comes from the search rules of the harness.
    assert_eq!(ids(&search(&mut system, "θύρα", true)), ["note-day"]);
    assert_eq!(
        ids(&search(&mut owner, "ΘΥΡΑ", false)),
        ["note-port", "note-day"]
    );

    let listed = owner.call(
        "memory.list_probation",
        json!({"project_id": PROJECT, "limit": 5}),
    );
    let waiting = &listed["result"]["items"];
    assert_eq!(waiting.as_array().map(Vec::len), Some(1), "{listed}");
    let decision = json!({
        "note_id": waiting[0]["note_id"], "content_sha256": waiting[0]["content_sha256"], "command_id": "cmd-yes-1",
    });
    let yes = owner.call("memory.approve_probation", decision.clone());
    assert_eq!(yes["result"]["note"]["probation"], json!(false), "{yes}");
    assert_eq!(yes["result"]["still_in_force"], json!([]));
    let again = owner.call("memory.approve_probation", decision);
    assert_eq!(
        again["result"], yes["result"],
        "a repeated command changes nothing"
    );
    assert_eq!(
        ids(&search(&mut system, "θύρα", true)),
        ["note-port", "note-day"]
    );
}

#[test]
fn the_answer_to_a_yes_names_the_claim_that_still_stands_beside_it() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut owner, mut system) = (owner(&home), system(&home));
    let corrects = |name: &str, body: &str, other: &str| {
        let mut note = note(name, "semantic", body);
        note["replaces"] = json!([format!("note-{other}")]);
        note
    };
    let notes = [
        note("a", "semantic", "Η θύρα είναι 4400."),
        corrects("b", "Η θύρα είναι 4450.", "a"),
        corrects("c", "Η θύρα είναι 4470.", "b"),
    ];
    read_in(&mut system, &notes);
    let mut yes = |id: &str| {
        let note = owner.call("memory.get_note", json!({"note_id": id}));
        let decision = json!({"note_id": id, "content_sha256": note["result"]["content_sha256"], "command_id": format!("cmd-{id}")});
        let done = owner.call("memory.approve_probation", decision.clone());
        let again = owner.call("memory.approve_probation", decision);
        assert_eq!(again["result"], done["result"]);
        assert_eq!(done["result"]["note"]["note_id"], json!(id), "{done}");
        done["result"]["still_in_force"].clone()
    };
    assert_eq!(yes("note-a"), json!([]));
    assert_eq!(yes("note-c"), json!(["note-a"]));
    let mut found = ids(&search(&mut system, "θύρα", true))
        .into_iter()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    found.sort_unstable();
    assert_eq!(found, ["note-a", "note-c"]);
}

#[test]
fn a_decision_names_the_claim_that_was_looked_at_and_the_system_needs_sessions() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut owner, mut system) = (owner(&home), system(&home));
    read_in(
        &mut system,
        &[note("port", "semantic", "Η θύρα είναι 4470.")],
    );
    let claim =
        owner.call("memory.get_note", json!({"note_id": "note-port"}))["result"]["content_sha256"]
            .clone();
    let yes = |client: &mut Client, extra: Value| {
        let mut params = json!({"note_id": "note-port", "content_sha256": claim});
        params
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        code(&client.call("memory.approve_probation", params))
    };
    let other = json!({"content_sha256": "cd".repeat(32)});
    assert_eq!(yes(&mut owner, other), json!("ERR_STALE_BASE"));
    assert_eq!(yes(&mut system, json!({})), json!("ERR_APPROVAL_REQUIRED"));
    let invented = json!({"sessions": ["sess-1", "sess-2"]});
    assert_eq!(yes(&mut system, invented), json!("ERR_NOT_FOUND"));
    let named = json!({"sessions": ["sess-1", "sess-2"]});
    assert_eq!(yes(&mut owner, named), json!("ERR_CONTRACT_RULE"));
    assert!(search(&mut system, "θύρα", true).is_empty());
    let no = json!({"note_id": "note-port", "content_sha256": claim, "reason": "λάθος"});
    let no = owner.call("memory.reject_probation", no);
    assert_eq!(no["result"]["expired_reason"], json!("λάθος"), "{no}");
}

#[test]
fn only_the_system_reads_notes_in_and_nobody_without_a_token_sees_one() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut owner, mut system) = (owner(&home), system(&home));
    let notes = json!({"project_id": PROJECT, "notes": [note("day", "episodic", "κείμενο")]});
    assert_eq!(
        code(&owner.call("memory.index_sync", notes.clone())),
        json!("ERR_DENIED")
    );
    system.call("memory.index_sync", notes);
    let mut anonymous = Client::connect(&home.socket());
    anonymous.handshake(None);
    for (method, params) in [
        ("memory.list_probation", json!({"project_id": PROJECT})),
        ("memory.get_note", json!({"note_id": "note-day"})),
        (
            "memory.fts_search",
            json!({"project_id": PROJECT, "query": "κείμενο", "for_ai": true, "limit": 5}),
        ),
        (
            "memory.approve_probation",
            json!({"note_id": "note-day", "content_sha256": "ab".repeat(32)}),
        ),
    ] {
        let reply = anonymous.call(method, params);
        assert_eq!(
            code(&reply),
            json!("ERR_UNAUTHENTICATED"),
            "{method}: {reply}"
        );
    }
}

#[test]
fn what_does_not_fit_is_refused_by_name() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    let mut misspelt = note("day", "episodic", "κείμενο");
    misspelt["ai_visble"] = json!(false);
    let reply = system.call(
        "memory.index_sync",
        json!({"project_id": PROJECT, "notes": [misspelt]}),
    );
    assert_eq!(
        code(&reply),
        json!("ERR_SCHEMA_TYPE"),
        "a note with an unknown member is not guessed at: {reply}"
    );

    let mut hidden = note("diary", "episodic", "μυστικό");
    hidden["rel_path"] = json!("10_episodic/private/diary.md");
    let done = read_in(&mut system, &[hidden, note("day", "episodic", "κείμενο")]);
    assert_eq!(done["indexed"], json!(1));
    assert_eq!(done["refused"][0]["note_id"], json!("note-diary"), "{done}");
    assert!(!done.to_string().contains("μυστικό"));

    let asked = |rules: Value| json!({"project_id": PROJECT, "query": "κείμενα", "for_ai": true, "limit": 5, "rules": rules});
    let wrong = system.call("memory.fts_search", asked(json!({"words": 3})));
    assert_eq!(code(&wrong), json!("ERR_CONTRACT_RULE"), "{wrong}");
}

#[test]
fn the_notes_of_a_project_are_brought_in_line_with_its_files() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    read_in(
        &mut system,
        &[
            note("one", "episodic", "πρώτο"),
            note("two", "episodic", "δεύτερο"),
        ],
    );
    let files = json!({"project_id": PROJECT, "present": [
        {"note_id": "note-two", "source_sha256": "cd".repeat(32)},
        {"note_id": "note-new", "source_sha256": "ef".repeat(32)},
    ]});
    let done = system.call("memory.index_sync", files);
    assert_eq!(
        done["result"],
        json!({"indexed": 1, "removed": 1, "wanted": ["note-two", "note-new"], "refused": [], "projects": [PROJECT]}),
        "{done}"
    );
    let gone = system.call("memory.get_note", json!({"note_id": "note-one"}));
    assert_eq!(code(&gone), json!("ERR_NOT_FOUND"));
}

#[test]
fn a_forgotten_note_leaves_nothing_behind_in_the_state_of_a_running_kernel() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut owner, mut system) = (owner(&home), system(&home));
    let mut secret = note("safe", "semantic", "σώμαμυστικό8812");
    secret["title"] = json!("τίτλοςμυστικός7731");
    let sent = json!({"project_id": PROJECT, "notes": [secret], "command_id": "cmd-in"});
    system.call("memory.index_sync", sent);
    let claim =
        owner.call("memory.get_note", json!({"note_id": "note-safe"}))["result"]["content_sha256"]
            .clone();
    let no = json!({
        "note_id": "note-safe", "content_sha256": claim, "reason": "λόγοςμυστικός5520", "command_id": "cmd-no",
    });
    let done = owner.call("memory.reject_probation", no);
    assert!(done.get("error").is_none(), "{done}");
    search(&mut owner, "σώμαμυστικό8812", false);
    let state = home.path().join("state");
    let words = [
        "σώμαμυστικό8812",
        "σωμαμυστικο8812",
        "τίτλοςμυστικός7731",
        "λόγοςμυστικός5520",
    ];
    let left = |words: &[&str]| -> Vec<String> {
        let mut found = Vec::new();
        for folder in [state.clone(), home.path().join("logs")] {
            for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
                let Ok(bytes) = std::fs::read(entry.path()) else {
                    continue;
                };
                for word in words {
                    if bytes
                        .windows(word.len())
                        .any(|part| part == word.as_bytes())
                    {
                        found.push(format!("{word} in {}", entry.path().display()));
                    }
                }
            }
        }
        found
    };
    assert!(
        left(&words).len() >= words.len(),
        "the words are there before"
    );
    let gone = system.call(
        "memory.index_sync",
        json!({"project_id": PROJECT, "forget": ["note-safe"], "command_id": "cmd-out"}),
    );
    assert_eq!(gone["result"]["removed"], json!(1), "{gone}");
    assert_eq!(left(&words), Vec::<String>::new());
}

/// A call in which the caller says for which project it works.
fn claiming(client: &mut Client, project: &str, method: &str, params: &Value) -> Value {
    client.call_with(
        json!({"jsonrpc": "2.0", "id": "claim-1", "method": method, "params": params,
        "caller": {"principal": {"kind": "system", "id": "system"}, "project_id": project}}),
    )
}

#[test]
fn a_caller_that_works_for_one_project_gets_and_changes_nothing_of_another() {
    let home = Home::new();
    let _kernel = start(&home);
    let mut system = system(&home);
    read_in(
        &mut system,
        &[
            note("day", "episodic", "κρυφό"),
            note("fact", "semantic", "μυστικό"),
        ],
    );
    let stored = system.call("memory.get_note", json!({"note_id": "note-fact"}));
    let claim = stored["result"]["content_sha256"].clone();
    let asked = json!({"project_id": PROJECT, "query": "κρυφό", "for_ai": true, "limit": 5});
    let named = |id: &str| json!({"note_id": id});
    let yes = |id: &str| json!({"note_id": id, "content_sha256": claim, "sessions": ["sess-1", "sess-2"]});
    let no = |id: &str| json!({"note_id": id, "content_sha256": claim, "reason": "όχι"});

    let refused = claiming(&mut system, "proj-beta", "memory.fts_search", &asked);
    assert_eq!(code(&refused), json!("ERR_DENIED"));
    let all = json!({"project_id": PROJECT});
    let refused = claiming(&mut system, "proj-beta", "memory.graph", &all);
    assert_eq!(code(&refused), json!("ERR_DENIED"));
    let galaxy = claiming(&mut system, PROJECT, "memory.graph", &all);
    let nodes = galaxy["result"]["nodes"].as_array().expect("the notes");
    let mut titles: Vec<&str> = nodes
        .iter()
        .filter_map(|node| node["note_id"].as_str())
        .collect();
    titles.sort_unstable();
    assert_eq!(titles, ["note-day", "note-fact"], "{galaxy}");
    let stale = json!({"note_id": "note-fact", "content_sha256": "cd".repeat(32), "reason": "όχι"});
    for (method, params) in [
        ("memory.get_note", named("note-fact")),
        ("memory.approve_probation", yes("note-fact")),
        ("memory.reject_probation", no("note-fact")),
        ("memory.reject_probation", stale),
    ] {
        let foreign = claiming(&mut system, "proj-beta", method, &params);
        assert_eq!(code(&foreign), json!("ERR_NOT_FOUND"), "{method}");
        // The same words as for a note that never was.
        let mut nobody = params.clone();
        nobody["note_id"] = json!("note-gone");
        let nobody = claiming(&mut system, "proj-beta", method, &nobody).to_string();
        assert_eq!(
            foreign.to_string().replace("note-fact", "note-gone"),
            nobody
        );
    }
    let after = system.call("memory.get_note", json!({"note_id": "note-fact"}));
    assert_eq!(after["result"], stored["result"], "nothing was decided");

    // For its own project the same caller works as before, and the answer that is kept for a repeat is for it alone.
    assert_eq!(
        claiming(&mut system, PROJECT, "memory.get_note", &named("note-fact"))["result"],
        stored["result"]
    );
    let hits = claiming(&mut system, PROJECT, "memory.fts_search", &asked);
    assert_eq!(hits["result"][0]["note_id"], json!("note-day"));
    let mut once = no("note-fact");
    once["command_id"] = json!("cmd-no");
    let done = claiming(&mut system, PROJECT, "memory.reject_probation", &once);
    assert_eq!(done["result"]["expired_reason"], json!("όχι"));
    assert_eq!(
        claiming(&mut system, PROJECT, "memory.reject_probation", &once),
        done
    );
    let repeat = claiming(&mut system, "proj-beta", "memory.reject_probation", &once);
    assert_eq!(code(&repeat), json!("ERR_NOT_FOUND"));
}

/// As for the conversations (`session_search.rs`): the secrets go out of the whole note before its passage is cut.
#[test]
fn the_passage_of_a_note_that_begins_in_the_middle_of_a_secret_says_nothing_of_it() {
    let home = Home::new();
    let _kernel = start(&home);
    let (mut owner, mut system) = (owner(&home), system(&home));
    // Made here, so that no secret stands in a file. The index sees nine words in it.
    let own = (1..10)
        .map(|at| format!("part{at}x"))
        .collect::<Vec<_>>()
        .join("-");
    let kept = owner.call(
        "trust.secret_set",
        json!({"name": "provider.demo", "value": own}),
    );
    assert!(kept.get("error").is_none(), "{kept}");
    let before = "άλλα λόγια πριν ".repeat(20);
    let after = " και άλλα μετά".repeat(20);
    let body = format!("{before}{own} δύο λέξεις βρεςεδώ{after}");
    read_in(&mut system, &[note("key", "episodic", &body)]);
    let hits = search(&mut system, "βρεςεδώ", true);
    assert_eq!(ids(&hits), ["note-key"]);
    let passage = hits[0]["passage"].as_str().expect("a passage");
    assert!(
        passage.starts_with("…*** δύο λέξεις βρεςεδώ και"),
        "{passage}"
    );
}
