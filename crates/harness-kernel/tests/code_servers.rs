//! Language servers that somebody uses badly, or that are bad themselves (plan §7.5, §6.3): what they say has no stored secret, they see
//! no more than the rules of now allow, and there are never many of them.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::code::{code_project, listen, open, say, write};
use common::machine::{ok, refused, run_in, start_calm};
use common::sandbox::RUN;
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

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
    let wish = json!({"run_id": RUN, "server_id": server, "send_hex": common::code::hex("show src/plan.md\n"), "wait_ms": 2000});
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

#[test]
fn whoever_opens_again_and_again_does_not_fill_the_machine() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = code_project(&home);
    run_in(&mut system, RUN, &root, "ask");
    settings(&home, &root);
    let mut opened = 0;
    let refusal = loop {
        let wish = json!({"run_id": RUN, "language": "deaf"});
        let answer = system.call("codeidx.open_server", wish);
        match answer["error"]["data"]["code"].as_str() {
            None => opened += 1,
            Some(code) => break code.to_owned(),
        }
        assert!(opened <= 12, "{opened} programs run for one language");
    };
    assert_eq!(refusal, "ERR_PAUSED");
    // They end, and then there is room again.
    let begin = std::time::Instant::now();
    loop {
        let wish = json!({"run_id": RUN, "language": "talker"});
        if system.call("codeidx.open_server", wish)["result"].is_object() {
            break;
        }
        assert!(begin.elapsed() < Duration::from_secs(60));
        std::thread::sleep(Duration::from_millis(200));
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
