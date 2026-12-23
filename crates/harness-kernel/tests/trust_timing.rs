//! How long the permission check takes over the socket (plan §7.8: at most 5 ms at p95). The numbers are printed for the build
//! report. Nothing here fails because a machine is slow: the test checks that each answer is the right one.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{ok, project, run_in, session, shell, start_on_machine};
use common::{Client, Home};
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

const CALLS: usize = 300;

fn percentile(sorted: &[f64], hundredths: usize) -> f64 {
    sorted[(sorted.len() - 1) * hundredths / 100]
}

fn measure(client: &mut Client, title: &str, questions: &[(Value, &str)]) {
    let mut millis = Vec::with_capacity(CALLS);
    for number in 0..CALLS {
        let (request, expected) = &questions[number % questions.len()];
        let params = json!({"run_id": "run-1", "request": request});
        let begin = Instant::now();
        let answer = client.call("trust.check_permission", params);
        millis.push(begin.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(answer["result"]["verdict"], json!(expected), "{answer}");
    }
    millis.sort_by(f64::total_cmp);
    println!(
        "trust.check_permission, {title}, {CALLS} calls: p50 {:.3} ms, p95 {:.3} ms, longest {:.3} ms",
        percentile(&millis, 50),
        percentile(&millis, 95),
        percentile(&millis, 100)
    );
}

fn questions(root: &std::path::Path) -> Vec<(Value, &'static str)> {
    let file = |name: &str| root.join(name).to_str().unwrap().to_owned();
    vec![
        (shell("git status"), "allow"),
        (shell("ls -la src | head -20"), "allow"),
        (shell("git push origin main"), "ask"),
        (shell("rm -rf /"), "deny"),
        (
            shell("for f in src/*.rs; do wc -l \"$f\"; done > lines.txt; cat lines.txt"),
            "ask",
        ),
        (
            json!({"permission": "fs_read", "tool_class": "read", "paths": [file("notes.md")]}),
            "allow",
        ),
        (
            json!({"permission": "fs_write", "tool_class": "edit", "paths": [file("src/νέο.rs")]}),
            "ask",
        ),
    ]
}

#[test]
fn the_permission_check_is_timed_with_the_drive_and_with_a_writer_beside_it() {
    let home = Home::new();
    // A kernel of a release waits for the drive at each commit, and so does this one.
    let _kernel = start_on_machine(&home, &[("HARNESS_FULL_FLUSH", "1")]);
    let mut system = home.system();
    let root = project(&home);
    run_in(&mut system, "run-1", &root, "ask");
    let questions = questions(&root);
    measure(&mut system, "the built-in rules", &questions);

    let mut rules = String::from("version = 1\npolicy_version = \"1.0.0\"\n");
    for number in 0..200 {
        write!(
            rules,
            "[[command]]\nid = \"own-{number}\"\ndecision = \"ask\"\nprefix = [\"tool-{number}\"]\n\
             reason = \"Ρώτησέ με.\"\nmatch = [\"tool-{number} x\"]\nnot_match = [\"ls\"]\n"
        )
        .unwrap();
    }
    home.config("rules.toml", &rules);
    measure(&mut system, "with 200 rules of the owner", &questions);

    let over = AtomicBool::new(false);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            let mut writer = home.system();
            session(&mut writer, "sess-writer", "tui");
            let mut written = 0;
            while !over.load(Ordering::Relaxed) || written == 0 {
                ok(
                    &mut writer,
                    "ledger.append_entry",
                    json!({"session_id": "sess-writer", "turn_index": written, "role": "user", "body": "γραμμή"}),
                );
                written += 1;
            }
            println!("another client wrote {written} entries meanwhile");
        });
        measure(&mut system, "while another client writes", &questions);
        over.store(true, Ordering::Relaxed);
    });
}
