//! `codeidx.*` over the socket (plan §7.5, H4): the kernel judges, the code program answers in the sandbox, and language servers
//! start only where the owner allows it and stop when nobody asks. `cargo build -p harness-codeidx` makes the code program.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    assert_unchanged, contract, ok, project, refused, run_in, session, start_calm, state, submit,
};
use common::sandbox::RUN;
use common::work::{receipt, token_of, worker};
use common::{Client, Home};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PATIENCE: Duration = Duration::from_secs(120);

fn write(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A small project in Python with a caller, a caller of the caller, and tests.
fn code_project(home: &Home) -> PathBuf {
    let root = project(home);
    write(&root, "src/__init__.py", "");
    write(
        &root,
        "src/vault.py",
        "def remember(text):\n    return text\n\n\ndef forget(text):\n    return None\n",
    );
    write(
        &root,
        "src/desk.py",
        "from src.vault import remember\n\n\ndef note(text):\n    return remember(text)\n",
    );
    write(
        &root,
        "src/shop.py",
        "from src.desk import note\n\n\ndef open_shop():\n    note('Καλημέρα')\n",
    );
    write(
        &root,
        "tests/test_vault.py",
        "from src.vault import remember\n\n\ndef test_remember():\n    assert remember('ναι') == 'ναι'\n",
    );
    root
}

fn lines(client: &mut Client, path: &str) -> Value {
    ok(
        client,
        "codeidx.read",
        json!({"run_id": RUN, "path": path, "from": 1, "count": 200}),
    )
}

fn patch(path: &str, base: &Value, edits: &Value) -> Value {
    json!({"run_id": RUN, "path": path, "base_sha256": base, "edits": edits})
}

#[test]
fn an_edit_by_anchors_is_proposed_and_a_stale_one_is_refused_and_nothing_is_written() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    let shown = lines(&mut system, "src/vault.py");
    assert_eq!(
        (&shown["count"], &shown["is_utf8"]),
        (&json!(6), &json!(true))
    );
    assert_eq!(shown["lines"][1]["text"], "    return text");
    let anchor = &shown["lines"][1]["anchor"];
    let edits =
        json!([{"op": "replace", "from": anchor, "text": "    return text.strip()  # χωρίς κενά"}]);
    let before = state(&home);
    let made = ok(
        &mut system,
        "codeidx.propose_patch",
        patch("src/vault.py", &shown["sha256"], &edits),
    );
    assert_eq!(
        (&made["added"], &made["removed"], &made["before_sha256"]),
        (&json!(1), &json!(1), &shown["sha256"])
    );
    assert!(
        made["diff"]
            .as_str()
            .unwrap()
            .contains("+    return text.strip()  # χωρίς κενά")
    );
    // The piece makes the new file out of the old one.
    let old = std::fs::read(root.join("src/vault.py")).unwrap();
    let place = |name: &str| usize::try_from(made[name].as_u64().unwrap()).unwrap();
    let hex = made["insert_hex"].as_str().unwrap();
    let new: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    let mut whole = old[..place("at")].to_vec();
    whole.extend(&new);
    whole.extend(&old[place("at") + place("remove")..]);
    let text = String::from_utf8(whole).unwrap();
    assert_eq!(
        text,
        String::from_utf8(old).unwrap().replacen(
            "return text",
            "return text.strip()  # χωρίς κενά",
            1
        )
    );
    // Somebody else changes the file: the version is another one, and the anchor of the changed line leads nowhere.
    write(
        &root,
        "src/vault.py",
        "def remember(text):\n    return None\n",
    );
    let old_base = patch("src/vault.py", &shown["sha256"], &edits);
    assert_eq!(
        refused(&mut system, "codeidx.propose_patch", old_base),
        "ERR_STALE_BASE"
    );
    let now = lines(&mut system, "src/vault.py");
    let old_anchor = patch("src/vault.py", &now["sha256"], &edits);
    assert_eq!(
        refused(&mut system, "codeidx.propose_patch", old_anchor),
        "ERR_STALE_ANCHOR"
    );
    let on_disk = std::fs::read_to_string(root.join("src/vault.py")).unwrap();
    assert_eq!(on_disk, "def remember(text):\n    return None\n");
    assert_unchanged(&home, &before);
}

#[test]
fn the_graph_finds_callers_and_tests_at_one_and_two_hops_and_says_what_it_does_not_know() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "plan");
    let graph = ok(&mut system, "codeidx.build_graph", json!({"run_id": RUN}));
    assert_eq!(
        (&graph["files"], &graph["is_complete"]),
        (&json!(5), &json!(true))
    );
    let ask = |client: &mut Client, hops: u8| {
        let wish = json!({"run_id": RUN, "symbols": ["remember"], "hops": hops});
        ok(client, "codeidx.impact", wish)
    };
    let names = |found: &Value| -> Vec<(String, u64)> {
        let hits = found.as_array().unwrap().iter();
        hits.map(|hit| {
            let name = hit["symbol"].as_str().unwrap().to_owned();
            (name, hit["hop"].as_u64().unwrap())
        })
        .collect()
    };
    let near = ask(&mut system, 1);
    assert_eq!(names(&near["callers"]), [("note".to_owned(), 1)]);
    assert_eq!(names(&near["tests"]), [("test_remember".to_owned(), 1)]);
    let far = ask(&mut system, 2);
    assert_eq!(
        names(&far["callers"]),
        [("note".to_owned(), 1), ("open_shop".to_owned(), 2)]
    );
    // A new file counts at the next question, and one that cannot be read whole makes the answer incomplete.
    write(
        &root,
        "src/late.py",
        "from src.vault import remember\n\n\ndef late(name):\n    getattr(remember, name)()\n    return remember(name\n",
    );
    let later = ask(&mut system, 1);
    assert_eq!(later["is_complete"], json!(false), "{later}");
    assert!(later["gap_count"].as_u64().unwrap() > 0);
    let found = ok(
        &mut system,
        "codeidx.search",
        json!({"run_id": RUN, "text": "forg", "limit": 5}),
    );
    assert_eq!(found["found"][0]["symbol"], "forget");
    let nobody = json!({"run_id": RUN, "symbols": ["κανείς"], "hops": 1});
    assert_eq!(
        refused(&mut system, "codeidx.impact", nobody),
        "ERR_CODE_UNKNOWN"
    );
    let far = json!({"run_id": RUN, "symbols": ["remember"], "hops": 3});
    assert_eq!(
        refused(&mut system, "codeidx.impact", far),
        "ERR_CODE_QUESTION"
    );
}

#[test]
fn what_the_rules_close_stays_closed_and_a_stored_secret_is_taken_out() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    let value = format!("{}{}", "sk-example-", "q8".repeat(12));
    ok(
        &mut home.owner(),
        "trust.secret_set",
        json!({"name": "a.key", "value": value}),
    );
    write(
        &root,
        "src/config.py",
        &format!("KEY = '{value}'\nNAME = 'Μαρία'\n"),
    );
    write(&root, ".env", "TOKEN=1\n");
    let outside = home.marker("outside.py");
    std::fs::write(&outside, "def outside():\n    pass\n").unwrap();
    std::os::unix::fs::symlink(&outside, root.join("src/link.py")).unwrap();
    run_in(&mut system, RUN, &root, "plan");

    let shown = lines(&mut system, "src/config.py");
    assert!(!shown.to_string().contains(&value), "{shown}");
    assert_eq!(shown["lines"][1]["text"], "NAME = 'Μαρία'");
    for (path, code) in [
        (".env", "ERR_DENIED"),
        ("../outside.py", "ERR_DENIED"),
        ("src/link.py", "ERR_DENIED"),
        ("src/λείπει.py", "ERR_EDIT_IO"),
        ("src", "ERR_EDIT_IO"),
    ] {
        let wish = json!({"run_id": RUN, "path": path, "from": 1, "count": 5});
        assert_eq!(refused(&mut system, "codeidx.read", wish), code, "{path}");
    }
    // What has changed is said by name, and only since an answer of the program that runs now.
    let mark = |client: &mut Client, since: &Value| {
        let wish = json!({"run_id": RUN, "since": since});
        ok(client, "codeidx.changes", wish)
    };
    let nothing = ok(&mut system, "codeidx.changes", json!({"run_id": RUN}));
    assert_eq!(nothing["is_known"], json!(false));
    write(&root, "src/νέο.py", "x = 1\n");
    assert_eq!(
        mark(&mut system, &nothing["mark"])["files"],
        json!([{"path": "src/νέο.py", "fate": "new"}])
    );
    assert_eq!(mark(&mut system, &json!("0-1"))["is_known"], json!(false));
    // A run that only plans gets no edit, not even as a proposal.
    let anchor = &shown["lines"][1]["anchor"];
    let edit = json!([{"op": "delete", "from": anchor}]);
    let wish = patch("src/config.py", &shown["sha256"], &edit);
    assert_eq!(
        refused(&mut system, "codeidx.propose_patch", wish),
        "ERR_DENIED"
    );
    // Only the runtime asks, and only for a run that is there.
    let wish = json!({"run_id": RUN});
    assert_eq!(
        refused(&mut home.owner(), "codeidx.build_graph", wish),
        "ERR_DENIED"
    );
    let stranger = json!({"run_id": "run-nobody"});
    assert_eq!(
        refused(&mut system, "codeidx.build_graph", stranger),
        "ERR_NOT_FOUND"
    );
}

/// A stand-in for a language server: it says every line back, with the folder that it sees and what it may do there.
const ECHO: &str = "touch new.txt 2>/dev/null && echo wrote; while read -r line; do echo \"$line in $PWD\"; done; echo bye";

fn settings(home: &Home, trusted: &Path, idle: u64) {
    home.config(
        "code.json",
        &json!({
            "trusted": [trusted],
            "servers": [
                {"language": "echo", "argv": ["/bin/sh", "-c", ECHO], "idle_seconds": idle},
                {"language": "broken", "argv": ["/bin/sh", "-c", "echo 'δεν ξεκινώ' >&2; exit 3"]},
                {"language": "deaf", "argv": ["/bin/sh", "-c", "exec 0<&-; while :; do sleep 1; done"], "idle_seconds": idle},
            ],
        })
        .to_string(),
    );
}

fn hex(text: &str) -> String {
    text.bytes().map(|byte| format!("{byte:02x}")).collect()
}

fn open(client: &mut Client, run: &str, language: &str) -> Value {
    ok(
        client,
        "codeidx.open_server",
        json!({"run_id": run, "language": language}),
    )["server_id"]
        .clone()
}

/// Everything that a server says until `is_enough`, and the last answer.
fn listen(
    client: &mut Client,
    server: &Value,
    is_enough: impl Fn(&str, &Value) -> bool,
) -> (String, Value) {
    let begin = Instant::now();
    let mut bytes = Vec::new();
    loop {
        let wish = json!({"run_id": RUN, "server_id": server, "wait_ms": 500});
        let answer = ok(client, "codeidx.talk_server", wish);
        let hex = answer["data_hex"].as_str().unwrap();
        bytes.extend(
            (0..hex.len())
                .step_by(2)
                .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap()),
        );
        let text = String::from_utf8(bytes.clone()).unwrap();
        if is_enough(&text, &answer) {
            return (text, answer);
        }
        assert!(
            begin.elapsed() < PATIENCE,
            "only this came: {text:?} {answer}"
        );
    }
}

fn say(client: &mut Client, server: &Value, text: &str) {
    let wish = json!({"run_id": RUN, "server_id": server, "send_hex": hex(text)});
    let answer = ok(client, "codeidx.talk_server", wish);
    assert_eq!(answer["has_ended"], json!(false), "{answer}");
}

#[test]
fn whoever_only_gives_bytes_takes_nothing_of_what_the_server_said() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    settings(&home, &root, 60);
    let server = open(&mut system, RUN, "echo");
    say(&mut system, &server, "γεια\n");
    listen(&mut system, &server, |text, _| text.contains("γεια in"));
    let count = 60;
    for line in 0..count {
        say(&mut system, &server, &format!("γραμμή {line}\n"));
        // By now the answer to the line before is there, and the next line would throw it away.
        std::thread::sleep(Duration::from_millis(5));
    }
    let last = format!("γραμμή {} in", count - 1);
    let (text, _) = listen(&mut system, &server, |text, _| text.contains(&last));
    let lines: Vec<&str> = text
        .lines()
        .filter(|line| line.contains("γραμμή"))
        .collect();
    assert_eq!(lines.len(), count, "{text}");
}

#[test]
fn a_language_server_starts_only_where_the_owner_trusts_and_changes_nothing() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    let wish = json!({"run_id": RUN, "language": "echo"});
    assert_eq!(
        refused(&mut system, "codeidx.open_server", wish.clone()),
        "ERR_NOT_FOUND",
        "without settings there is none"
    );
    let other = home.marker("another");
    std::fs::create_dir(&other).unwrap();
    settings(&home, &other, 60);
    assert_eq!(
        refused(&mut system, "codeidx.open_server", wish.clone()),
        "ERR_FOLDER_UNTRUSTED"
    );
    settings(&home, Path::new("/"), 60);
    assert_eq!(
        refused(&mut system, "codeidx.open_server", wish.clone()),
        "ERR_FOLDER_UNTRUSTED",
        "nobody trusts everything"
    );
    let file = home.path().join("config/code.json");
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o666)).unwrap();
    assert_eq!(
        refused(&mut system, "codeidx.open_server", wish.clone()),
        "ERR_SETTINGS_INVALID",
        "others can write this file"
    );
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
    settings(&home, root.parent().unwrap(), 60);
    let server = open(&mut system, RUN, "echo");
    say(&mut system, &server, "Γειά\n");
    let (said, _) = listen(&mut system, &server, |text, _| text.contains('\n'));
    assert_eq!(said, format!("Γειά in {}\n", root.display()));
    assert!(!root.join("new.txt").exists());
    // Another run knows nothing of it.
    let stranger = json!({"run_id": "run-2", "server_id": server});
    assert_eq!(
        refused(&mut system, "codeidx.talk_server", stranger),
        "ERR_NOT_FOUND"
    );
    let bad = json!({"run_id": RUN, "server_id": server, "send_hex": "0g"});
    assert_eq!(
        refused(&mut system, "codeidx.talk_server", bad),
        "ERR_SCHEMA_RANGE"
    );
    // A second one of the same language takes its place, and the first says its last words.
    let second = open(&mut system, RUN, "echo");
    let (said, last) = listen(&mut system, &server, |_, answer| {
        answer["has_ended"] == json!(true)
    });
    assert_eq!(said, "bye\n");
    assert!(
        last["why"].as_str().unwrap().contains("ended with code 0"),
        "{last}"
    );
    // It ends when somebody says so.
    let wish = json!({"run_id": RUN, "server_id": second, "stop": true});
    ok(&mut system, "codeidx.talk_server", wish);
    let (said, _) = listen(&mut system, &second, |_, answer| {
        answer["has_ended"] == json!(true)
    });
    assert_eq!(said, "bye\n");
}

#[test]
fn a_worktree_of_a_trusted_project_is_trusted_too() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let main = home.marker("main");
    std::fs::create_dir(&main).unwrap();
    let tree = home.marker("elsewhere");
    let git = |arguments: &[&str]| {
        let done = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@localhost", "-C"])
            .arg(&main)
            .args(arguments)
            .output()
            .unwrap();
        assert!(done.status.success(), "{done:?}");
    };
    write(&main, "a.py", "def one():\n    pass\n");
    git(&["init", "-q"]);
    git(&["add", "."]);
    git(&["commit", "-q", "-m", "x"]);
    git(&["worktree", "add", "-q", tree.to_str().unwrap()]);
    settings(&home, &main, 60);
    run_in(&mut system, RUN, &tree.canonicalize().unwrap(), "ask");
    let server = open(&mut system, RUN, "echo");
    say(&mut system, &server, "x\n");
    listen(&mut system, &server, |text, _| text.contains("elsewhere"));
    // The list of files comes from git, whose data lies beside the main checkout.
    write(&tree, ".gitignore", "left.py\n");
    write(&tree, "left.py", "def left():\n    pass\n");
    let graph = ok(&mut system, "codeidx.build_graph", json!({"run_id": RUN}));
    assert_eq!(graph["files"], json!(1), "{graph}");
}

#[test]
fn a_program_that_breaks_says_why_and_an_idle_or_deaf_one_ends() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    settings(&home, &root, 1);
    let ended = |_: &str, answer: &Value| answer["has_ended"] == json!(true);
    let broken = open(&mut system, RUN, "broken");
    let (_, last) = listen(&mut system, &broken, ended);
    let why = last["why"].as_str().unwrap();
    assert!(
        why.contains("code 3") && why.contains("δεν ξεκινώ"),
        "{why}"
    );
    // Somebody who only listens keeps nothing alive.
    let idle = open(&mut system, RUN, "echo");
    let (said, _) = listen(&mut system, &idle, ended);
    assert_eq!(said, "bye\n");
    let deaf = open(&mut system, RUN, "deaf");
    let (_, last) = listen(&mut system, &deaf, ended);
    assert!(
        last["why"].as_str().unwrap().contains("was stopped"),
        "{last}"
    );
}

#[test]
fn the_programs_of_a_run_end_with_it_and_the_kernel_leaves_none_behind() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    session(&mut system, "sess-run-1", "tui");
    let own = contract(
        RUN,
        "sess-run-1",
        root.to_str().unwrap(),
        json!({"max_tokens": 9}),
    );
    let token = token_of(&json!({"result": submit(&mut system, own, json!({}))}));
    settings(&home, &root, 600);
    let ended = |_: &str, answer: &Value| answer["has_ended"] == json!(true);
    let first = open(&mut system, RUN, "echo");
    let wish = json!({"command_id": "stop-1", "run_id": RUN});
    let stopped = ok(&mut system, "trust.kill_sandbox", wish);
    assert_eq!(stopped["stopped"], json!(1));
    listen(&mut system, &first, ended);
    // The run ends in the ordinary way: its programs are asked to end, and it starts none any more.
    let second = open(&mut system, RUN, "echo");
    let mut worker = worker(&home, &token);
    ok(
        &mut worker,
        "run.finish",
        json!({"command_id": "fin", "run_id": RUN, "receipt": receipt(RUN, "failed", Some("tests_failed"), "failed")}),
    );
    let (said, _) = listen(&mut system, &second, ended);
    assert_eq!(said, "bye\n");
    let wish = json!({"run_id": RUN, "language": "echo"});
    assert_eq!(
        refused(&mut system, "codeidx.open_server", wish),
        "ERR_INVALID_TRANSITION"
    );
    // A program that runs does not hold the end of the kernel up.
    session(&mut system, "sess-late", "tui");
    let late = contract(
        "run-late",
        "sess-late",
        root.to_str().unwrap(),
        json!({"max_tokens": 9}),
    );
    submit(&mut system, late, json!({}));
    open(&mut system, "run-late", "deaf");
    assert_eq!(kernel.stop(), Some(0));
}
