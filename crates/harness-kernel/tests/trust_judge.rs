//! Questions about one action, Ring 0 and the secrets of the owner, over the socket (plan §6.2, Appendix B).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::machine::{assert_unchanged, ok, project, refused, run_in, shell, start_calm, state};
use harness_kernel::table::{METHODS, Who};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

fn verdict(answer: &Value) -> &str {
    answer["verdict"].as_str().unwrap()
}

#[test]
fn the_rules_answer_for_the_run_that_the_kernel_knows() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    run_in(&mut system, "run-ask", &root, "ask");
    run_in(&mut system, "run-plan", &root, "plan");
    let mut ask = |run: &str, request: Value| {
        let question = json!({"run_id": run, "request": request});
        ok(&mut system, "trust.check_permission", question)
    };
    let allowed = ask("run-ask", shell("git status --short"));
    assert_eq!(
        (verdict(&allowed), &allowed["ring"]),
        ("allow", &Value::Null)
    );
    assert!(!allowed["policy_version"].as_str().unwrap().is_empty());
    let asked = ask("run-ask", shell("sh φτιάξε.sh"));
    assert_eq!(verdict(&asked), "ask");
    let ring3 = ask("run-ask", shell("git push origin main"));
    assert_eq!(
        (&ring3["ring"], &ring3["answered_by"]),
        (&json!("ring_3"), &json!("person"))
    );
    // The mode comes from the contract in the ledger. The same action, and another run.
    let write = json!({"permission": "fs_write", "tool_class": "write", "paths": ["src/a.txt"]});
    assert_ne!(verdict(&ask("run-ask", write.clone())), "deny");
    assert_eq!(verdict(&ask("run-plan", write)), "deny");
    for strange in [
        json!({"permission": "fs_write", "tool_class": "write", "paths": ["../έξω.txt"]}),
        json!({"permission": "root", "tool_class": "shell"}),
        json!({"permission": "fs_read", "tool_class": "read", "paths": ["a"], "mode": "worktree"}),
        json!("ls"),
        json!(null),
    ] {
        assert_eq!(
            verdict(&ask("run-ask", strange.clone())),
            "deny",
            "{strange}"
        );
    }
}

#[test]
fn the_rules_of_the_owner_count_at_once_and_a_broken_file_allows_nothing() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    run_in(&mut system, "run-1", &root, "ask");
    let question = json!({"run_id": "run-1", "request": shell("git status")});
    let before = ok(&mut system, "trust.check_permission", question.clone());
    assert_eq!(verdict(&before), "allow");
    home.config(
        "rules.toml",
        r#"
version = 1
policy_version = "1.0.0"
[[command]]
id = "όχι-git"
decision = "deny"
prefix = ["git"]
reason = "Όχι τώρα."
match = ["git status"]
not_match = ["ls"]
"#
        .replace("όχι-git", "no-git")
        .as_str(),
    );
    let after = ok(&mut system, "trust.check_permission", question.clone());
    assert_eq!(
        (verdict(&after), after["reason"].as_str()),
        ("deny", Some("Όχι τώρα."))
    );
    assert_ne!(before["policy_version"], after["policy_version"]);
    // A file that is there and says nothing clear may have forbidden this.
    for broken in ["version = ", "version = 1\n[[command]]\nid = 'x'\n"] {
        home.config("rules.toml", broken);
        assert_eq!(
            refused(&mut system, "trust.check_permission", question.clone()),
            "ERR_RULES_INVALID"
        );
    }
    std::fs::remove_file(home.path().join("config/rules.toml")).unwrap();
    std::os::unix::fs::symlink("/dev/null", home.path().join("config/rules.toml")).unwrap();
    assert_eq!(
        refused(&mut system, "trust.check_permission", question.clone()),
        "ERR_RULES_INVALID"
    );
    std::fs::remove_file(home.path().join("config/rules.toml")).unwrap();
    assert_eq!(
        verdict(&ok(&mut system, "trust.check_permission", question)),
        "allow"
    );
}

#[test]
fn a_path_of_ring_0_is_known_and_an_unclear_path_counts_as_one() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut ask = |path: &Path| {
        let path = path.to_str().unwrap();
        ok(&mut system, "trust.check_ring0_path", json!({"path": path}))
    };
    let own = ask(&checkout.join("crates/harness-kernel/src/lib.rs"));
    assert_eq!(
        (&own["is_ring0"], &own["unclear"]),
        (&json!(true), &Value::Null)
    );
    assert!(own["checkout"].is_string());
    let project = project(&home);
    assert_eq!(ask(&project.join("notes.md"))["is_ring0"], json!(false));
    let unclear = ask(Path::new("relative/path"));
    assert_eq!(unclear["is_ring0"], json!(true));
    assert!(unclear["unclear"].is_string(), "{unclear}");
}

/// Cargo writes beside each program which files it was built from, the ones of our other crates and the texts inside of them too. Whoever
/// writes one of them writes the next kernel. This is what the compiler has read; `scripts/tests/test_ring0_sources.py` reads the sources.
#[test]
fn every_file_that_this_kernel_was_built_from_is_ring_0() {
    let list = Path::new(env!("CARGO_BIN_EXE_harness-kernel")).with_extension("d");
    let text = std::fs::read_to_string(list).unwrap();
    // `program: file file`, and a space in a name stands there as `\ `.
    let (_, files) = text.trim_end().split_once(": ").unwrap();
    let files: Vec<PathBuf> = files
        .replace("\\ ", "\0")
        .split(' ')
        .map(|name| Path::new(&name.replace('\0', " ")).canonicalize().unwrap())
        .collect();
    for inside in ["defaults/permissions/default.toml", "policy/ring0.toml"] {
        assert!(files.iter().any(|file| file.ends_with(inside)), "{inside}");
    }
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let is_free = |file: &&PathBuf| {
        let asked = json!({"path": file.to_str().unwrap()});
        let said = ok(&mut system, "trust.check_ring0_path", asked);
        said["is_ring0"] != json!(true) || !said["checkout"].is_string()
    };
    let free: Vec<_> = files.iter().filter(is_free).collect();
    assert!(free.is_empty(), "{free:?}");
}

#[test]
fn only_the_owner_gives_a_secret_and_nothing_shows_it_again() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut owner, mut system) = (home.owner(), home.system());
    let value = format!("{}-{}", "sk-δοκιμή", "f3".repeat(16));
    let set = |name: &str| json!({"name": name, "value": value});
    let before = state(&home);
    assert_eq!(
        refused(&mut system, "trust.secret_set", set("provider.example")),
        "ERR_DENIED"
    );
    // A name that is wrong must not bring the value into the error either.
    for wrong in [
        json!({"name": "ΑΒΓ", "value": value}),
        json!({"name": value, "value": value}),
        json!({"name": "a", "value": [value]}),
        json!({"name": "a", "value": value, "more": value}),
        json!({"name": "a", "value": value, "command_id": "cmd-1"}),
        json!({"name": "a", "value": ""}),
    ] {
        let answer = owner.call("trust.secret_set", wrong);
        assert!(answer.get("error").is_some(), "{answer}");
        assert!(!answer.to_string().contains(&value), "{answer}");
    }
    assert_unchanged(&home, &before);
    let answer = ok(&mut owner, "trust.secret_set", set("provider.example"));
    assert_eq!(answer, json!({"name": "provider.example", "is_set": true}));
    let status = |client: &mut common::Client, name: &str| {
        ok(client, "trust.secret_status", json!({"name": name}))["is_set"].clone()
    };
    assert_eq!(status(&mut system, "provider.example"), json!(true));
    assert_eq!(status(&mut system, "provider.other"), json!(false));
    let digest = harness_protocol::canonical::canonical_sha256(&json!(value));
    let request = harness_protocol::canonical::canonical_sha256(&set("provider.example"));
    let mut files = state(&home);
    for name in ["run", "logs"] {
        for entry in std::fs::read_dir(home.path().join(name)).unwrap() {
            let path = entry.unwrap().path();
            if path.is_file() {
                files.insert(path.display().to_string(), std::fs::read(&path).unwrap());
            }
        }
    }
    for (name, bytes) in files {
        for text in [&value, &digest, &request] {
            let is_there = bytes
                .windows(text.len())
                .any(|part| part == text.as_bytes());
            assert!(!is_there, "{name} has a trace of the secret");
        }
    }
    let drop = json!({"command_id": "cmd-drop", "name": "provider.example"});
    assert_eq!(
        ok(&mut system, "trust.secret_delete", drop.clone())["deleted"],
        json!(true)
    );
    assert_eq!(status(&mut owner, "provider.example"), json!(false));
    ok(&mut owner, "trust.secret_set", set("provider.example"));
    // The first command comes again, late: the new secret stays.
    assert_eq!(
        ok(&mut system, "trust.secret_delete", drop)["deleted"],
        json!(true)
    );
    assert_eq!(status(&mut owner, "provider.example"), json!(true));
}

#[test]
fn a_program_of_the_harness_reaches_no_method_that_speaks_for_a_person() {
    let of = |name: &str| METHODS.iter().find(|spec| spec.name == name).unwrap().who;
    assert_eq!(of("trust.secret_set"), [Who::Owner]);
    assert_eq!(of("trust.secret_command"), [Who::Owner]);
    assert_eq!(of("trust.approval_resolve"), [Who::Owner, Who::Device]);
    for spec in METHODS
        .iter()
        .filter(|spec| spec.name.starts_with("trust."))
    {
        assert!(!spec.who.contains(&Who::Worker), "{}", spec.name);
        assert!(!spec.who.contains(&Who::Anonymous), "{}", spec.name);
    }
    let answered: Vec<&str> = METHODS
        .iter()
        .filter(|spec| spec.who.contains(&Who::Device))
        .map(|spec| spec.name)
        .collect();
    // The last two are for a device with the mark of the owner alone (D67), and `change_answers_callers.rs` shows it.
    assert_eq!(
        answered,
        [
            "kernel.ping",
            "kernel.version",
            "trust.approval_resolve",
            "promotion.reject",
            "promotion.roll_back"
        ]
    );
}
