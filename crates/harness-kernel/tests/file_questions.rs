//! Questions about files over the socket (finding H2 of the audit): a change of files waits in the kernel like a command, with its lines, so
//! every surface of the person can answer it. The yes is worth something for exactly these files and once.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::devices::{answer_of, connect, pair_with};
use common::machine::{
    PROJECT, assert_unchanged, decision, ok, project, refused, run_in, start_calm, state,
};
use common::{Client, Home};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const RUN: &str = "run-1";
const NOTES: &str = "πρώτη γραμμή\nδεύτερη\nτρίτη\n";

fn sha(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The change of one file as a tool tells it: the bytes at one place go, and a text comes there.
fn edited(before: &str, from: &str, to: &str) -> Value {
    let at = before.find(from).unwrap();
    json!({
        "before_sha256": sha(before), "after_sha256": sha(&before.replacen(from, to, 1)),
        "edit": {"at": at, "gone": from.len(), "text": to},
    })
}

fn made(text: &str) -> Value {
    json!({"before_sha256": null, "after_sha256": sha(text), "edit": {"at": 0, "gone": 0, "text": text}})
}

fn wish(id: &str, lease: i64, tool: &str, files: &[(&Path, Value)]) -> Value {
    let paths: Vec<&Path> = files.iter().map(|(path, _)| *path).collect();
    let changes: Vec<&Value> = files.iter().map(|(_, change)| change).collect();
    json!({
        "command_id": id, "run_id": RUN, "lease_epoch": lease,
        "request": {"permission": "fs_write", "tool_class": "edit", "paths": paths},
        "change": {"tool": tool, "files": changes},
    })
}

/// The same change without its lines, as whoever is about to write names it, with the yes.
fn used(id: &str, wish: &Value, question: &Value) -> Value {
    let mut used = wish.clone();
    used["command_id"] = json!(id);
    used["approval_id"] = question["approval"]["approval_id"].clone();
    for file in used["change"]["files"].as_array_mut().unwrap() {
        file.as_object_mut().unwrap().remove("edit");
    }
    used
}

fn asked(client: &mut Client, wish: &Value) -> Value {
    ok(client, "trust.approval_create", wish.clone())
}

fn answered(home: &Home, question: &Value, yes: bool) {
    let answer = decision(&question["approval"]["approval_id"], yes, 0);
    ok(&mut home.owner(), "trust.approval_resolve", answer);
}

/// What a person reads: for each file its lines.
fn lines(client: &mut Client, question: &Value) -> Value {
    let digest = &question["approval"]["payload"]["file_change"]["lines"];
    let blob = json!({"project_id": PROJECT, "sha256": digest});
    let hex = ok(client, "store.get_blob", blob)["data_hex"].clone();
    let hex = hex.as_str().unwrap();
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    serde_json::from_slice(&bytes).unwrap()
}

/// A project with one file in it, and a run that asks before each change.
fn begun(home: &Home) -> (Client, PathBuf, i64) {
    let root = project(home);
    std::fs::write(root.join("notes.md"), NOTES).unwrap();
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &root, "ask");
    (system, root, lease)
}

#[test]
fn a_change_of_files_waits_in_the_kernel_with_its_lines() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let (notes, new) = (root.join("notes.md"), root.join("src/νέο.txt"));
    let files = [
        (&*notes, edited(NOTES, "δεύτερη", "ΔΕΥΤΕΡΗ\nκαι μισή")),
        (&*new, made("ένα\n")),
    ];
    let ask = wish("cmd-1", lease, "edit", &files);
    let question = asked(&mut system, &ask);
    let record = &question["approval"];
    assert_eq!(
        record["summary"],
        json!(r#"Change in "Alpha" with edit: "notes.md" (+2 -1), "src/νέο.txt" (new, +1)"#)
    );
    assert_eq!(
        (&record["status"], &record["principal"], &record["scopes"]),
        (&json!("pending"), &json!("owner"), &json!(["fs_write"]))
    );
    let change = &record["payload"]["file_change"];
    assert_eq!(change["tool"], json!("edit"));
    assert_eq!(
        change["files"][0],
        json!({
            "path": "notes.md", "before_sha256": sha(NOTES), "after_sha256": files[0].1["after_sha256"],
            "added": 2, "removed": 1, "missing": 0, "partial": 0, "why": null,
        })
    );
    assert_eq!(change["files"][1]["before_sha256"], Value::Null);
    let line = |sign: &str, old: Value, now: Value, text: &str| json!({"sign": sign, "old": old, "now": now, "text": text});
    let shown = json!([
        {"path": "notes.md", "lines": [
            line(" ", json!(1), json!(1), "πρώτη γραμμή"), line("-", json!(2), json!(null), "δεύτερη"),
            line("+", json!(null), json!(2), "ΔΕΥΤΕΡΗ"), line("+", json!(null), json!(3), "και μισή"),
            line(" ", json!(3), json!(4), "τρίτη"),
        ]},
        {"path": "src/νέο.txt", "lines": [line("+", json!(null), json!(1), "ένα")]},
    ]);
    assert_eq!(lines(&mut home.owner(), &question), shown);
    // A repeat, and the same question under another number.
    for id in ["cmd-1", "cmd-2"] {
        let again = wish(id, lease, "edit", &files);
        assert_eq!(asked(&mut system, &again), question, "{id}");
    }
    let review = ok(&mut system, "run.review", json!({"run_id": RUN}));
    assert_eq!(review["approvals"]["questions"], json!([question]));
    let open = ok(&mut home.owner(), "trust.approval_list", json!({}));
    assert_eq!(open["questions"], json!([question]));
    // Nothing is written by a question.
    assert_eq!(std::fs::read_to_string(&notes).unwrap(), NOTES);
    assert!(!new.exists());
}

#[test]
fn a_yes_is_for_exactly_these_files_and_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let (notes, other) = (root.join("notes.md"), root.join("other.md"));
    std::fs::write(&other, NOTES).unwrap();
    let change = edited(NOTES, "δεύτερη", "2");
    let ask = wish("cmd-1", lease, "edit", &[(&notes, change.clone())]);
    let question = asked(&mut system, &ask);
    let use_it = used("use-1", &ask, &question);
    let refusal =
        |system: &mut Client, wish: &Value| refused(system, "trust.approval_use", wish.clone());
    assert_eq!(refusal(&mut system, &use_it), "ERR_APPROVAL_REQUIRED");
    answered(&home, &question, true);

    let but = |place: &str, value: Value| {
        let mut wish = use_it.clone();
        *wish.pointer_mut(place).unwrap() = value;
        wish
    };
    let as_other = edited(NOTES, "δεύτερη", "3")["after_sha256"].clone();
    for wrong in [
        but("/change/files/0/after_sha256", as_other),
        but("/change/files/0/before_sha256", json!(sha("άλλο"))),
        but("/change/tool", json!("write")),
        but("/request/paths/0", json!(other)),
        but("/request/tool_class", json!("write")),
    ] {
        assert_eq!(
            refusal(&mut system, &wrong),
            "ERR_APPROVAL_DRIFT",
            "{wrong}"
        );
    }
    // Somebody has changed the file since the question. When it is the old one again, so is the yes.
    std::fs::write(&notes, "κάτι άλλο\n").unwrap();
    assert_eq!(refusal(&mut system, &use_it), "ERR_APPROVAL_DRIFT");
    // Also when the caller says so: the person has seen another beginning.
    let as_now = but("/change/files/0/before_sha256", json!(sha("κάτι άλλο\n")));
    assert_eq!(refusal(&mut system, &as_now), "ERR_APPROVAL_DRIFT");
    std::fs::remove_file(&notes).unwrap();
    assert_eq!(refusal(&mut system, &use_it), "ERR_APPROVAL_DRIFT");
    std::fs::write(&notes, NOTES).unwrap();
    assert_eq!(
        refusal(&mut system, &but("/lease_epoch", json!(lease + 1))),
        "ERR_STALE_LEASE"
    );

    let done = ok(&mut system, "trust.approval_use", use_it.clone());
    assert_eq!(done["approval_id"], question["approval"]["approval_id"]);
    // A repeat of the same call hears the same, and another call finds the yes used.
    assert_eq!(ok(&mut system, "trust.approval_use", use_it.clone()), done);
    let again = but("/command_id", json!("use-2"));
    assert_eq!(refusal(&mut system, &again), "ERR_COMMAND_CONFLICT");
    let review = ok(&mut system, "run.review", json!({"run_id": RUN}));
    let given = &review["approvals"]["answers"][0];
    assert!(given["used_at"].is_string(), "{review}");
    // The use is no change that somebody has to look after: the files have effects of their own.
    let ledger = rusqlite::Connection::open(home.path().join("state/ledger.sqlite")).unwrap();
    let effect: (String, String) = ledger
        .query_row("SELECT kind, state FROM effects", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .unwrap();
    assert_eq!(
        effect,
        ("approved_files".to_owned(), "confirmed".to_owned())
    );
}

#[test]
fn a_no_and_the_yes_of_another_run_change_nothing() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let other = run_in(&mut system, "run-other", &root, "ask");
    let notes = root.join("notes.md");
    let ask = wish(
        "cmd-1",
        lease,
        "edit",
        &[(&notes, edited(NOTES, "δεύτερη", "2"))],
    );
    let question = asked(&mut system, &ask);
    let mut foreign = used("use-1", &ask, &question);
    foreign["run_id"] = json!("run-other");
    foreign["lease_epoch"] = json!(other);
    answered(&home, &question, true);
    assert_eq!(
        refused(&mut system, "trust.approval_use", foreign),
        "ERR_APPROVAL_DRIFT"
    );
    // The program went away before it wrote. Its next one asks the same and has the answer.
    let same = wish(
        "cmd-2",
        lease,
        "edit",
        &[(&notes, edited(NOTES, "δεύτερη", "2"))],
    );
    let had = asked(&mut system, &same);
    assert_eq!(had["approval"]["status"], json!("approved"));
    assert_eq!(
        had["approval"]["approval_id"],
        question["approval"]["approval_id"]
    );

    let second = wish(
        "cmd-3",
        lease,
        "edit",
        &[(&notes, edited(NOTES, "τρίτη", "3"))],
    );
    let question = asked(&mut system, &second);
    assert_eq!(question["approval"]["status"], json!("pending"));
    answered(&home, &question, false);
    assert_eq!(
        refused(
            &mut system,
            "trust.approval_use",
            used("use-3", &second, &question)
        ),
        "ERR_DENIED"
    );
}

#[test]
fn the_kernel_looks_at_the_files_itself() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let notes = root.join("notes.md");
    let right = wish(
        "cmd-1",
        lease,
        "edit",
        &[(&notes, edited(NOTES, "δεύτερη", "2"))],
    );
    let before = state(&home);
    let but = |place: &str, value: Value| {
        let mut wish = right.clone();
        match wish.pointer_mut(place) {
            Some(found) => *found = value,
            None => wish[&place[1..]] = value,
        }
        wish
    };
    let told = |name: &str, value: Value| {
        let mut wish = right.clone();
        wish["change"]["files"][0][name] = value;
        wish
    };
    let untold = |after: &str| {
        let mut wish = right.clone();
        wish["change"]["files"][0] =
            json!({"before_sha256": sha(NOTES), "after_sha256": after, "why": "private"});
        wish
    };
    let missing = |place: &str, name: &str| {
        let mut wish = right.clone();
        wish.pointer_mut(place)
            .unwrap()
            .as_object_mut()
            .unwrap()
            .remove(name);
        wish
    };
    for (wrong, code) in [
        // The file is another one than the tool has read.
        (
            but("/change/files/0/before_sha256", json!(sha("άλλο"))),
            "ERR_APPROVAL_DRIFT",
        ),
        (
            but("/change/files/0/before_sha256", Value::Null),
            "ERR_APPROVAL_DRIFT",
        ),
        (
            but("/request/paths/0", json!(root.join("none.md"))),
            "ERR_APPROVAL_DRIFT",
        ),
        // The lines are not those that the digest means.
        (
            but("/change/files/0/after_sha256", json!(sha("άλλο"))),
            "ERR_CONTRACT_RULE",
        ),
        (
            but("/change/files/0/edit/text", json!("3")),
            "ERR_CONTRACT_RULE",
        ),
        (
            but("/change/files/0/edit/at", json!(9_999)),
            "ERR_CONTRACT_RULE",
        ),
        (
            but("/change/files/0/edit/gone", json!(9_999)),
            "ERR_CONTRACT_RULE",
        ),
        (
            but("/change/files/0/after_sha256", json!("short")),
            "ERR_CONTRACT_RULE",
        ),
        (
            but("/change/files/0/after_sha256", json!(sha(NOTES))),
            "ERR_CONTRACT_RULE",
        ),
        (but("/change/files", json!([])), "ERR_CONTRACT_RULE"),
        (
            but("/change/tool", json!("a tool\nwith more")),
            "ERR_CONTRACT_RULE",
        ),
        (missing("", "change"), "ERR_CONTRACT_RULE"),
        (missing("/change/files/0", "edit"), "ERR_CONTRACT_RULE"),
        // A change that changes nothing, and a digest that is none beside lines that nobody shows.
        (
            wish("cmd-1", lease, "edit", &[(&notes, edited(NOTES, "", ""))]),
            "ERR_CONTRACT_RULE",
        ),
        (untold("short"), "ERR_CONTRACT_RULE"),
        (told("why", json!("because")), "ERR_SCHEMA_TYPE"),
        (told("why", json!("private")), "ERR_CONTRACT_RULE"),
        (told("mode", json!(0o644)), "ERR_SCHEMA_TYPE"),
        (but("/wall_ms", json!(1_000)), "ERR_CONTRACT_RULE"),
        (but("/background", json!(true)), "ERR_CONTRACT_RULE"),
        (
            but("/request/paths/0", json!(root.join(".env"))),
            "ERR_DENIED",
        ),
        (but("/request/paths/0", json!("../elsewhere")), "ERR_DENIED"),
        (
            but("/request/permission", json!("fs_read")),
            "ERR_CONTRACT_RULE",
        ),
        (but("/lease_epoch", json!(lease + 1)), "ERR_STALE_LEASE"),
    ] {
        let answer = system.call("trust.approval_create", wrong.clone());
        assert_eq!(
            answer["error"]["data"]["code"],
            json!(code),
            "{wrong} {answer}"
        );
    }
    assert_eq!(
        refused(&mut home.owner(), "trust.approval_create", right.clone()),
        "ERR_DENIED"
    );
    assert_unchanged(&home, &before);
    asked(&mut system, &right);
}

#[test]
fn no_stored_secret_is_in_the_lines() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let value = format!("{}{}", "sk-example-", "q9".repeat(12));
    let secret = json!({"name": "a.key", "value": value});
    ok(&mut home.owner(), "trust.secret_set", secret);
    let (notes, new) = (root.join("notes.md"), root.join("new.txt"));
    let text = format!("{NOTES}κλειδί = {value}\n");
    std::fs::write(&notes, &text).unwrap();
    let files = [
        (&*notes, edited(&text, "τρίτη", "3")),
        (&*new, made(&format!("a\nb {value} c\n"))),
    ];
    let question = asked(&mut system, &wish("cmd-1", lease, "edit", &files));
    let shown = lines(&mut home.owner(), &question).to_string();
    assert!(shown.contains("κλειδί = ****"), "{shown}");
    assert!(shown.contains("b ****"), "{shown}");
    assert!(shown.contains("* c"), "{shown}");
    // Whoever may say yes only to what they can read hears where something is covered.
    let change = &question["approval"]["payload"]["file_change"]["files"];
    assert_eq!(
        [&change[0]["partial"], &change[1]["partial"]],
        [&json!(1), &json!(1)]
    );
    let summary = question["approval"]["summary"].as_str().unwrap();
    assert!(
        summary.ends_with(". 2 of the shown lines are not whole"),
        "{summary}"
    );
    for (name, content) in state(&home) {
        let is_there = content
            .windows(value.len())
            .any(|part| part == value.as_bytes());
        // The store of the secrets of this test and the project are the only places.
        assert!(
            !is_there || name.contains("έργο") || name.contains("secret"),
            "{name}"
        );
    }
}

#[test]
fn a_long_change_says_what_is_not_shown() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let numbers = |count: usize| {
        (0..count)
            .map(|line| format!("{line}\n"))
            .collect::<String>()
    };
    let (many, wide, silent) = (
        root.join("many.txt"),
        root.join("wide.txt"),
        root.join("silent.txt"),
    );
    let mut hidden = made("όχι εδώ\n");
    hidden.as_object_mut().unwrap().remove("edit");
    hidden["why"] = json!("too_large");
    let files = [
        (&*many, made(&numbers(2_500))),
        (&*wide, made(&"α".repeat(5_000))),
        (&*silent, hidden),
    ];
    let question = asked(&mut system, &wish("cmd-1", lease, "write", &files));
    let change = &question["approval"]["payload"]["file_change"]["files"];
    assert_eq!(
        (&change[0]["added"], &change[0]["missing"]),
        (&json!(2_500), &json!(500))
    );
    // The room is for the whole question.
    assert_eq!(
        (&change[1]["added"], &change[1]["missing"]),
        (&json!(1), &json!(1))
    );
    assert_eq!(
        (&change[2]["added"], &change[2]["why"]),
        (&json!(null), &json!("too_large"))
    );
    let summary = question["approval"]["summary"].as_str().unwrap();
    assert!(
        summary.ends_with(
            r#""silent.txt" (new, its lines are not shown). 501 of these lines are not shown"#
        ),
        "{summary}"
    );
    let shown = lines(&mut system, &question);
    assert_eq!(shown[0]["lines"].as_array().unwrap().len(), 2_000);
    assert_eq!(shown[2]["lines"], json!([]));
    // One line alone is cut, and says so.
    let question = asked(
        &mut system,
        &wish(
            "cmd-2",
            lease,
            "write",
            &[(&wide, made(&"α".repeat(5_000)))],
        ),
    );
    let shown = lines(&mut system, &question);
    let text = shown[0]["lines"][0]["text"].as_str().unwrap();
    assert!(text.ends_with("α … and 3000 more characters"), "{text}");
    assert_eq!(
        question["approval"]["summary"],
        json!(
            r#"Change in "Alpha" with write: "wide.txt" (new, +1). 1 of the shown lines is not whole"#
        )
    );
}

#[test]
fn a_device_of_the_owner_answers_as_for_a_command() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let (phone, token) = pair_with(&home, "Κινητό", json!({"acts_for_owner": true}));
    let mut connection = connect(&home, &token);
    let notes = root.join("notes.md");
    let mut answer = |system: &mut Client, id: &str, to: &str| {
        let ask = wish(id, lease, "edit", &[(&notes, edited(NOTES, "δεύτερη", to))]);
        let question = asked(system, &ask);
        assert_eq!(question["owner_devices"], json!([phone]));
        let said = answer_of(&phone, &question);
        ok(&mut connection, "trust.approval_resolve", said);
        used(&format!("use-{id}"), &ask, &question)
    };
    let first = answer(&mut system, "cmd-1", "2");
    ok(&mut system, "trust.approval_use", first);
    // The owner has taken the mark back before the yes was used.
    let second = answer(&mut system, "cmd-2", "3");
    let back = json!({"device_id": phone, "acts_for_owner": false});
    ok(&mut home.owner(), "trust.device_pair", back);
    assert_eq!(
        refused(&mut system, "trust.approval_use", second),
        "ERR_DENIED"
    );
}

#[test]
fn what_runs_later_is_a_question_of_its_ring() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let flow = root.join(".github/workflows/ci.yml");
    let ask = wish("cmd-1", lease, "write", &[(&flow, made("on: push\n"))]);
    let question = asked(&mut system, &ask);
    answered(&home, &question, true);
    ok(
        &mut system,
        "trust.approval_use",
        used("use-1", &ask, &question),
    );
    // No review has a word about a file.
    let mut wish = ask;
    wish.as_object_mut().unwrap().remove("change");
    wish["files"] = json!([]);
    wish["model"] = json!("local/model");
    wish["reason"] = json!("fine");
    let code = refused(&mut system, "trust.review_allow", wish);
    assert!(
        ["ERR_APPROVAL_REQUIRED", "ERR_CONTRACT_RULE"].contains(&&*code),
        "{code}"
    );
}

#[test]
fn a_file_that_a_rule_of_the_person_keeps_waits_for_them_also_to_be_read() {
    let home = Home::new();
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.0\"\n[[path]]\nid = \"mine\"\ndecision = \"ask\"\nglobs = [\"notes.md\"]\nreason = \"Mine.\"\nmatch = [\"notes.md\"]\nnot_match = [\"a.md\"]\n",
    );
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let ask = json!({
        "command_id": "cmd-1", "run_id": RUN, "lease_epoch": lease,
        "request": {"permission": "fs_read", "tool_class": "read", "paths": [root.join("notes.md")]},
    });
    let question = asked(&mut system, &ask);
    assert_eq!(
        question["approval"]["summary"],
        json!(r#"Read in "Alpha": "notes.md""#)
    );
    assert_eq!(question["approval"]["scopes"], json!(["fs_read"]));
    let mut use_it = ask.clone();
    use_it["command_id"] = json!("use-1");
    use_it["approval_id"] = question["approval"]["approval_id"].clone();
    assert_eq!(
        refused(&mut system, "trust.approval_use", use_it.clone()),
        "ERR_APPROVAL_REQUIRED"
    );
    answered(&home, &question, true);
    let mut wider = use_it.clone();
    wider["request"]["paths"] = json!([root.join("notes.md"), root.join("src")]);
    assert_eq!(
        refused(&mut system, "trust.approval_use", wider),
        "ERR_APPROVAL_DRIFT"
    );
    ok(&mut system, "trust.approval_use", use_it);
    // Whoever reads has no change, and one that is told is not left out of the question without a word.
    let mut both = ask.clone();
    both["command_id"] = json!("cmd-3");
    both["change"] = json!({"tool": "read", "files": [edited(NOTES, "δεύτερη", "2")]});
    assert_eq!(
        refused(&mut system, "trust.approval_create", both),
        "ERR_CONTRACT_RULE"
    );
    // A file that nobody keeps is no question.
    let mut free = ask;
    free["command_id"] = json!("cmd-2");
    free["request"]["paths"] = json!([root.join("src")]);
    assert_eq!(
        refused(&mut system, "trust.approval_create", free),
        "ERR_CONTRACT_RULE"
    );
}

#[test]
fn a_rule_that_forbids_it_meanwhile_is_stronger_than_the_yes() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, root, lease) = begun(&home);
    let notes = root.join("notes.md");
    let change = edited(NOTES, "δεύτερη", "2");
    let ask = wish("cmd-1", lease, "edit", &[(&notes, change)]);
    let question = asked(&mut system, &ask);
    answered(&home, &question, true);
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.0\"\n[[path]]\nid = \"closed\"\ndecision = \"deny\"\nglobs = [\"notes.md\"]\nreason = \"Closed.\"\nmatch = [\"notes.md\"]\nnot_match = [\"a.md\"]\n",
    );
    assert_eq!(
        refused(
            &mut system,
            "trust.approval_use",
            used("use-1", &ask, &question)
        ),
        "ERR_DENIED"
    );
    let review = ok(&mut system, "run.review", json!({"run_id": RUN}));
    assert_eq!(review["approvals"]["answers"][0]["used_at"], Value::Null);
}
