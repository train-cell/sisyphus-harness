//! Language servers that somebody uses badly, or that are bad themselves (plan §7.5, §6.3): what they say has no stored secret, they see
//! no more than the rules of now allow, and there are never many of them.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::code::{code_project, hex, lines, listen, open, say, write};
use common::machine::{ok, refused, run_in, start_calm, start_with_code_program};
use common::sandbox::RUN;
use common::{Client, Home};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

/// A stand-in for a language server: `say` gives the words back without an end of the line, `show` gives a file.
const TALKER: &str = "while read -r what rest; do case $what in \
    say) printf '%s' \"$rest\";; \
    show) cat \"$rest\" 2>/dev/null || printf 'closed';; \
    esac; printf '%s' ' .'; done; printf 'bye'";

fn settings(home: &Home, trusted: &Path) {
    let deaf = "exec 0<&-; while :; do sleep 1; done";
    home.config(
        "code.json",
        &json!({
            "trusted": [trusted],
            "servers": [
                {"language": "talker", "argv": ["/bin/sh", "-c", TALKER], "idle_seconds": 60},
                {"language": "deaf", "argv": ["/bin/sh", "-c", deaf], "idle_seconds": 60},
            ],
        })
        .to_string(),
    );
}

#[test]
fn a_stored_secret_is_taken_out_of_what_a_server_says_also_when_it_comes_in_two_pieces() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    let value = format!("{}{}", "sk-example-", "q8".repeat(12));
    let wish = json!({"name": "a.key", "value": value});
    ok(&mut home.owner(), "trust.secret_set", wish);
    write(
        &root,
        "src/config.py",
        &format!("KEY = '{value}' # μυστικό"),
    );
    run_in(&mut system, RUN, &root, "ask");
    settings(&home, &root);
    let server = open(&mut system, RUN, "talker");
    say(&mut system, &server, "show src/config.py\n");
    let (text, _) = listen(&mut system, &server, |text, _| text.ends_with(" ."));
    // The number of bytes stays: a language server counts them before it speaks.
    let hidden = "*".repeat(value.len());
    assert_eq!(text, format!("KEY = '{hidden}' # μυστικό ."));
    // The first half waits until it is clear what it is.
    let (first, second) = value.split_at(9);
    let script =
        format!("while :; do printf '{first}'; sleep 1; printf '{second} end '; sleep 9; done");
    home.config(
        "code.json",
        &json!({
            "trusted": [root],
            "servers": [{"language": "slow", "argv": ["/bin/sh", "-c", script], "idle_seconds": 60}],
        })
        .to_string(),
    );
    let slow = open(&mut system, RUN, "slow");
    let (text, _) = listen(&mut system, &slow, |text, _| text.contains("end"));
    assert_eq!(text, format!("{hidden} end "));
}

#[test]
fn a_server_does_not_read_on_with_rules_that_are_no_longer_true() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    write(&root, ".env", "TOKEN=1");
    write(&root, "src/plan.md", "σχέδιο");
    std::fs::hard_link(root.join(".env"), root.join("src/second.md")).unwrap();
    std::os::unix::fs::symlink(root.join(".env"), root.join("src/link.md")).unwrap();
    run_in(&mut system, RUN, &root, "ask");
    settings(&home, &root);
    let server = open(&mut system, RUN, "talker");
    for closed in [
        ".env",
        ".ENV",
        "src/../.env",
        "src/second.md",
        "src/link.md",
    ] {
        say(&mut system, &server, &format!("show {closed}\n"));
        let (text, _) = listen(&mut system, &server, |text, _| text.ends_with(" ."));
        assert_eq!(text, "closed .", "{closed}");
    }
    say(&mut system, &server, "show src/plan.md\n");
    let (text, _) = listen(&mut system, &server, |text, _| text.ends_with(" ."));
    assert_eq!(text, "σχέδιο .");
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.0\"\n[[path]]\nid = \"plans\"\ndecision = \"deny\"\nglobs = [\"**/plan.md\"]\n\
         reason = \"r\"\nmatch = [\"src/plan.md\"]\nnot_match = [\"src/a.md\"]\n",
    );
    let wish = json!({"run_id": RUN, "server_id": server, "send_hex": hex("show src/plan.md\n"), "wait_ms": 2000});
    assert_eq!(
        refused(&mut system, "codeidx.talk_server", wish),
        "ERR_CODE_STOPPED"
    );
    // The next one has the rules of now.
    let server = open(&mut system, RUN, "talker");
    say(&mut system, &server, "show src/plan.md\n");
    let (text, _) = listen(&mut system, &server, |text, _| text.ends_with(" ."));
    assert_eq!(text, "closed .");
}

/// How many programs of the run still ran when they were told to end.
fn killed(client: &mut Client, id: &str) -> Value {
    let wish = json!({"command_id": id, "run_id": RUN});
    ok(client, "trust.kill_sandbox", wish)["stopped"].clone()
}

#[test]
fn a_server_ends_as_soon_as_the_owner_takes_its_right_away() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    write(&root, "src/plan.md", "σχέδιο");
    run_in(&mut system, RUN, &root, "ask");
    let nothing_there = || std::fs::remove_file(home.path().join("config/rules.toml")).unwrap();
    let elsewhere = home.marker("elsewhere");
    std::fs::create_dir(&elsewhere).unwrap();
    for (case, code) in [
        ("trust", "ERR_FOLDER_UNTRUSTED"),
        ("rules", "ERR_RULES_INVALID"),
        ("settings", "ERR_SETTINGS_INVALID"),
        ("language", "ERR_NOT_FOUND"),
        ("program", "ERR_CODE_STOPPED"),
    ] {
        settings(&home, &root);
        let server = open(&mut system, RUN, "talker");
        say(&mut system, &server, "show src/plan.md\n");
        listen(&mut system, &server, |text, _| text.ends_with(" ."));
        match case {
            "trust" => settings(&home, &elsewhere),
            "rules" => home.config("rules.toml", "version = "),
            "settings" => home.config("code.json", "{"),
            "language" => home.config("code.json", &json!({"trusted": [root]}).to_string()),
            _ => home.config(
                "code.json",
                &json!({"trusted": [root], "servers": [{"language": "talker", "argv": ["/bin/cat"]}]}).to_string(),
            ),
        }
        let wish = json!({"run_id": RUN, "server_id": server, "send_hex": hex("show src/plan.md\n"), "wait_ms": 1000});
        assert_eq!(
            refused(&mut system, "codeidx.talk_server", wish),
            code,
            "{case}"
        );
        // Whoever only ends it needs no right.
        let wish = json!({"run_id": RUN, "server_id": server, "stop": true});
        ok(&mut system, "codeidx.talk_server", wish);
        if case == "rules" {
            nothing_there();
        }
        settings(&home, &root);
        let begin = Instant::now();
        let ended = |_: &str, answer: &Value| answer["has_ended"] == json!(true);
        listen(&mut system, &server, ended);
        assert!(begin.elapsed() < Duration::from_secs(30));
    }
}

#[test]
fn a_word_that_comes_after_the_rules_have_changed_is_not_given_out() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    write(&root, "src/plan.md", "σχέδιο");
    run_in(&mut system, RUN, &root, "ask");
    settings(&home, &root);
    let server = open(&mut system, RUN, "talker");
    say(&mut system, &server, "say ναι\n");
    listen(&mut system, &server, |text, _| text.ends_with(" ."));
    // One waits already when the owner closes the file.
    let mut waiting = home.system();
    let wish = json!({"run_id": RUN, "server_id": server, "wait_ms": 20000});
    let waiter = std::thread::spawn(move || waiting.call("codeidx.talk_server", wish));
    std::thread::sleep(Duration::from_millis(300));
    settings(&home, &home.marker("nowhere"));
    let wish = json!({"run_id": RUN, "server_id": server, "send_hex": hex("show src/plan.md\n")});
    system.call("codeidx.talk_server", wish);
    let answer = waiter.join().unwrap();
    let said = answer["result"]["data_hex"].as_str().unwrap_or_default();
    assert!(!said.contains(&hex("σχέδιο")), "{answer}");
}

/// How many programs have this word in their command line.
fn programs_with(word: &str) -> usize {
    let list = std::process::Command::new("/bin/ps")
        .args(["-axo", "command="])
        .output()
        .unwrap();
    let list = String::from_utf8_lossy(&list.stdout).into_owned();
    list.lines().filter(|line| line.contains(word)).count()
}

#[test]
fn a_kill_in_the_middle_of_a_question_starts_nothing_again() {
    let home = Home::new();
    // The program takes the question and never answers.
    let _kernel = start_with_code_program(&home, "while read -r question; do sleep 1000; done");
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    let program = home.marker("bin/harness-code");
    let program = program.to_str().unwrap();
    for round in 0..3 {
        let mut other = home.system();
        other.wait_up_to(Duration::from_secs(150));
        let asking =
            std::thread::spawn(move || other.call("codeidx.build_graph", json!({"run_id": RUN})));
        let begin = Instant::now();
        while programs_with(program) == 0 {
            assert!(
                begin.elapsed() < Duration::from_secs(60),
                "the program never began"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(killed(&mut system, &format!("kill-{round}")), json!(1));
        let answer = asking.join().unwrap();
        assert_eq!(
            answer["error"]["data"]["code"], "ERR_CODE_STOPPED",
            "{answer}"
        );
        assert_eq!(answer["error"]["data"]["retry"], "never", "{answer}");
        assert_eq!(killed(&mut system, &format!("left-{round}")), json!(0));
        assert_eq!(programs_with(program), 0);
    }
}

#[test]
fn no_more_programs_live_than_the_limit_says_also_while_they_end() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    settings(&home, &root);
    let wish = json!({"run_id": RUN, "language": "deaf"});
    let mut opened = 0;
    let refusal = loop {
        let answer = system.call("codeidx.open_server", wish.clone());
        match answer["error"]["data"]["code"].as_str() {
            None => opened += 1,
            Some(code) => break code.to_owned(),
        }
        assert!(opened <= 6, "{opened} programs run for one language");
    };
    assert_eq!(refusal, "ERR_PAUSED");
    // They end, and then there is room again.
    let begin = Instant::now();
    while !system.call("codeidx.open_server", wish.clone())["result"].is_object() {
        assert!(begin.elapsed() < Duration::from_secs(60));
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[test]
fn whoever_speaks_to_a_program_that_was_told_to_end_hears_that() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    settings(&home, &root);
    let server = open(&mut system, RUN, "deaf");
    let wish = json!({"run_id": RUN, "server_id": server, "stop": true});
    ok(&mut system, "codeidx.talk_server", wish);
    let wish = json!({"run_id": RUN, "server_id": server, "send_hex": hex("χαμένο")});
    assert_eq!(
        refused(&mut system, "codeidx.talk_server", wish),
        "ERR_CODE_STOPPED"
    );
}

#[test]
fn a_secret_between_two_changed_places_stays_in_the_kernel() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    let value = format!("{}{}", "sk-example-", "q8".repeat(12));
    let wish = json!({"name": "a.key", "value": value});
    ok(&mut home.owner(), "trust.secret_set", wish);
    write(
        &root,
        "src/config.py",
        &format!("πρώτη = 1\nKEY = '{value}'\nlast = 1\n"),
    );
    run_in(&mut system, RUN, &root, "ask");
    let shown = lines(&mut system, "src/config.py");
    let edit = |line: usize, text: &str| json!({"op": "replace", "from": shown["lines"][line]["anchor"], "text": text});
    let mut propose = |edits: Value| {
        let wish = json!({"run_id": RUN, "path": "src/config.py", "base_sha256": shown["sha256"], "edits": edits});
        system.call("codeidx.propose_patch", wish)
    };
    let both = propose(json!([edit(0, "πρώτη = 2"), edit(2, "last = 2")]));
    assert!(!both.to_string().contains(&hex(&value)), "{both}");
    assert_eq!(both["error"]["data"]["code"], "ERR_EDIT_INVALID", "{both}");
    for one in [edit(0, "πρώτη = 2"), edit(2, "last = 2")] {
        let made = propose(json!([one]));
        assert!(made["result"]["insert_hex"].is_string(), "{made}");
    }
    // Whoever sends the secret has it already, and gets the piece for the file as it is.
    let own = propose(json!([edit(1, &format!("KEY = '{value}'  # νέο"))]));
    assert!(own["result"].is_object(), "{own}");
    assert!(!own["result"]["diff"].to_string().contains(&value), "{own}");
}

#[test]
fn a_file_that_nobody_can_be_asked_about_is_closed_in_an_evaluation() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    write(&root, "src/private.py", "def hidden_name(): ...\n");
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.0\"\n[[path]]\nid = \"private\"\ndecision = \"ask\"\naccess = [\"read\"]\n\
         globs = [\"src/private.py\"]\nreason = \"r\"\nmatch = [\"src/private.py\"]\nnot_match = [\"src/a.py\"]\n",
    );
    for (run, mode, count) in [("run-eval", "sandbox_eval", 0), (RUN, "ask", 1)] {
        run_in(&mut system, run, &root, mode);
        let wish = json!({"run_id": run, "text": "hidden_name", "limit": 5});
        let found = ok(&mut system, "codeidx.search", wish);
        assert_eq!(
            found["found"].as_array().unwrap().len(),
            count,
            "{mode}: {found}"
        );
    }
}

#[test]
fn a_trusted_folder_is_named_from_the_top_of_the_disk() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    // The way from the folder that the kernel happens to run in leads to the project.
    let up: std::path::PathBuf = std::env::current_dir()
        .unwrap()
        .components()
        .skip(1)
        .map(|_| "..")
        .collect();
    let relative = up.join(root.strip_prefix("/").unwrap());
    assert!(relative.join("src").is_dir());
    settings(&home, &relative);
    let wish = json!({"run_id": RUN, "language": "talker"});
    assert_eq!(
        refused(&mut system, "codeidx.open_server", wish),
        "ERR_FOLDER_UNTRUSTED"
    );
}

#[test]
fn a_project_whose_git_data_lies_elsewhere_is_read_without_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    let data = home.marker("data.git");
    let done = std::process::Command::new("git")
        .args(["init", "-q", "--separate-git-dir"])
        .args([&data, &root])
        .output()
        .unwrap();
    assert!(done.status.success(), "{done:?}");
    run_in(&mut system, RUN, &root, "ask");
    let graph = ok(&mut system, "codeidx.build_graph", json!({"run_id": RUN}));
    assert_eq!(graph["files"], json!(5), "{graph}");
    // It opens nothing: the owner trusts the folder with the data, and the project is another one.
    settings(&home, &data);
    let wish = json!({"run_id": RUN, "language": "talker"});
    assert_eq!(
        refused(&mut system, "codeidx.open_server", wish),
        "ERR_FOLDER_UNTRUSTED"
    );
    settings(&home, &root);
    let server: Value = open(&mut system, RUN, "talker");
    say(&mut system, &server, "say ναι\n");
    listen(&mut system, &server, |text, _| text.contains("ναι"));
}

#[test]
fn what_the_rules_close_is_missing_in_the_graph_and_the_graph_says_so() {
    for with_git in [false, true] {
        let home = Home::new();
        let _kernel = start_calm(&home);
        let mut system = home.system();
        let root = code_project(&home);
        let caller = "from src.vault import forget\n\n\ndef hidden_caller():\n    forget('x')\n";
        write(&root, "κλειστό/deep/one.py", caller);
        write(&root, "src/keys.py", caller);
        if with_git {
            let done = std::process::Command::new("git")
                .args(["init", "-q"])
                .arg(&root)
                .output()
                .unwrap();
            assert!(done.status.success(), "{done:?}");
        }
        home.config(
            "rules.toml",
            "version = 1\npolicy_version = \"1.0.0\"\n[[path]]\nid = \"closed\"\ndecision = \"deny\"\n\
             globs = [\"κλειστό/**\", \"**/keys.py\"]\nreason = \"r\"\nmatch = [\"κλειστό/a.md\", \"src/keys.py\"]\nnot_match = [\"src/a.md\"]\n",
        );
        run_in(&mut system, RUN, &root, "ask");
        let graph = ok(&mut system, "codeidx.build_graph", json!({"run_id": RUN}));
        println!("{with_git}: {graph}");
        assert_eq!(graph["is_complete"], json!(false), "{graph}");
        let wish = json!({"run_id": RUN, "symbols": ["forget"], "hops": 1});
        let impact = ok(&mut system, "codeidx.impact", wish);
        println!("{impact}");
        assert_eq!(impact["is_complete"], json!(false), "{impact}");
        let wish = json!({"run_id": RUN, "text": "hidden_caller", "limit": 5});
        assert_eq!(ok(&mut system, "codeidx.search", wish)["found"], json!([]));
    }
}

#[test]
fn the_list_of_changes_names_nothing_closed_and_no_secret_and_ends_with_the_rules() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    let value = format!("{}{}", "sk-example-", "q8".repeat(12));
    let wish = json!({"name": "a.key", "value": value});
    ok(&mut home.owner(), "trust.secret_set", wish);
    write(&root, ".env", "A=1\n");
    write(&root, "src/plan.md", "σχέδιο");
    run_in(&mut system, RUN, &root, "ask");
    let since = |client: &mut Client, mark: &Value| {
        let wish = json!({"run_id": RUN, "since": mark});
        ok(client, "codeidx.changes", wish)
    };
    let first = ok(&mut system, "codeidx.changes", json!({"run_id": RUN}));
    write(&root, ".env", "A=1234\n");
    write(&root, "src/.env.local", "B=1\n");
    write(&root, &format!("src/{value}.py"), "x = 1\n");
    write(&root, "src/plan.md", "άλλο σχέδιο");
    let second = since(&mut system, &first["mark"]);
    assert_eq!(second["is_known"], json!(true));
    let names = second["files"].to_string();
    assert!(names.contains("src/plan.md"), "{names}");
    assert!(
        !names.contains(".env") && !names.contains(&value),
        "{names}"
    );
    assert_eq!(second["files"].as_array().unwrap().len(), 2, "{names}");
    // A file that the owner closes now is named no more, and nobody takes the short list for all that has changed.
    home.config(
        "rules.toml",
        "version = 1\npolicy_version = \"1.0.0\"\n[[path]]\nid = \"plans\"\ndecision = \"deny\"\nglobs = [\"**/plan.md\"]\n\
         reason = \"r\"\nmatch = [\"src/plan.md\"]\nnot_match = [\"src/a.md\"]\n",
    );
    write(&root, "src/plan.md", "μυστικό σχέδιο");
    let third = since(&mut system, &second["mark"]);
    assert_eq!(
        (&third["is_known"], &third["files"]),
        (&json!(false), &json!([]))
    );
    write(&root, "src/plan.md", "σχέδιο που δεν βλέπει κανείς");
    assert_eq!(since(&mut system, &third["mark"])["files"], json!([]));
}
