//! `tokenizer.compress_tool_output` through the real kernel (plan 8.4): a stored output of a run, shorter.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::work::{code_of, submitted, system, worker};
use common::{Client, Home};
use harness_kernel::counting::CountProcess;
use harness_tokenizer::count::{ReadError, Reader};
use harness_tokenizer::filters::filter;
use nix::sys::resource::{UsageWho, getrusage};
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::time::Duration;
use tempfile::TempDir;

/// The one fixed program that does what a file says (tests/counting.rs).
const ACTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/common/acts.sh");
const METHOD: &str = "tokenizer.compress_tool_output";

/// A run of two thousand tests, in which one fails.
fn log() -> String {
    let mut log = String::from("============ test session starts ============\n");
    for at in 0..2_000 {
        let _ = writeln!(log, "tests/test_a.py::test_{at} PASSED [ {}%]", at / 20);
    }
    log.push_str("tests/test_a.py::test_μνήμη FAILED [100%]\n");
    log.push_str(
        "============ FAILURES ============\n____ test_μνήμη ____\n\n    def test_μνήμη():\n",
    );
    log.push_str(">       assert add(1, 2) == 4\nE       assert 3 == 4\n\ntests/test_a.py:7: AssertionError\n");
    log.push_str("============ 1 failed, 2000 passed in 1.02s ============\n");
    log
}

fn stored(system: &mut Client, project: &str, text: &str) -> Value {
    let hex: String = text.bytes().map(|byte| format!("{byte:02x}")).collect();
    let answer = system.call(
        "store.put_blob",
        json!({"project_id": project, "retention_class": "evidence", "data_hex": hex}),
    );
    answer["result"]["sha256"].clone()
}

#[test]
fn a_long_output_of_a_run_is_short_and_the_whole_of_it_stays() {
    let home = Home::new();
    let _kernel = common::start(&home);
    let mut system = system(&home);
    submitted(&mut system, "run-1");
    let log = log();
    let digest = stored(&mut system, "proj-alpha", &log);
    let ask = json!({"run_id": "run-1", "sha256": digest, "room": 4_000});
    let answer = system.call(METHOD, ask);
    let short = &answer["result"];
    assert_eq!(short["format"], json!("pytest"), "{answer}");
    assert_eq!(short["is_whole"], json!(false));
    let text = short["text"].as_str().expect("a text");
    for part in [
        "test_μνήμη",
        "tests/test_a.py:7",
        "assert 3 == 4",
        "1 failed, 2000 passed",
    ] {
        assert!(text.contains(part), "{part} is in: {text}");
    }
    assert!(text.len() <= 4_000, "{}", text.len());
    let left: u64 = short["left_out"]
        .as_array()
        .expect("a list")
        .iter()
        .filter_map(|left| left["count"].as_u64())
        .sum();
    assert_eq!(
        short["lines"].as_u64(),
        short["shown"].as_u64().map(|shown| shown + left)
    );
    let whole = system.call(
        "store.get_blob",
        json!({"project_id": "proj-alpha", "sha256": digest, "offset": 0, "length": 1}),
    );
    assert_eq!(whole["result"]["total"], json!(log.len()));
}

#[test]
fn only_the_outputs_of_the_own_project_and_only_for_the_runtime() {
    let home = Home::new();
    let _kernel = common::start(&home);
    let mut system = system(&home);
    let token = submitted(&mut system, "run-1");
    let mine = stored(&mut system, "proj-alpha", "ένα δύο τρία");
    let other = stored(&mut system, "proj-beta", "of another project");
    let ask = |run: &str, digest: &Value, room: i64| json!({"run_id": run, "sha256": digest, "room": room});
    for (params, code) in [
        (ask("run-1", &other, 4_000), "ERR_NOT_FOUND"),
        (ask("run-2", &mine, 4_000), "ERR_NOT_FOUND"),
        (ask("run-1", &json!("ab"), 4_000), "ERR_SCHEMA_PATTERN"),
        (ask("run-1", &mine, 399), "ERR_SCHEMA_RANGE"),
        (ask("run-1", &mine, 2 << 20), "ERR_SCHEMA_RANGE"),
        (ask("run-1", &mine, -1), "ERR_SCHEMA_TYPE"),
    ] {
        let answer = system.call(METHOD, params.clone());
        assert_eq!(code_of(&answer), code, "{params}: {answer}");
    }
    let mut worker = worker(&home, &token);
    let answer = worker.call(METHOD, ask("run-1", &mine, 4_000));
    assert_eq!(code_of(&answer), "ERR_DENIED", "{answer}");
}

#[test]
fn the_process_gives_what_the_same_code_gives_here() {
    let apart = CountProcess::new(common::kernel_binary().into());
    let log = log();
    let short = apart.filter("a", &log, 2_000).expect("a short output");
    assert_eq!(short, filter(&log, 2_000));
}

/// A process that does what these lines say (tests/common/acts.sh).
fn acting(folder: &TempDir, lines: &str) -> CountProcess {
    fs::write(folder.path().join("lines"), lines).expect("the lines");
    let program = folder.path().join("program");
    symlink(ACTS, &program).expect("a link");
    CountProcess::new(program)
}

/// Counts everything as seven tokens, and does this with an output.
fn counts_and(output: &str) -> String {
    let counted = r#"{"counted":[{"tokens":7,"reformed":false}]}"#;
    format!(
        "while read -r line; do case \"$line\" in '{{\"filter\"'*) {output};; *) echo '{counted}';; esac; done"
    )
}

#[test]
fn an_output_that_takes_long_holds_nobody_who_counts() {
    let folder = TempDir::new().expect("a folder");
    let (begun, end) = (folder.path().join("begun"), folder.path().join("end"));
    let wait = format!(
        ": > '{}'; while [ ! -e '{}' ]; do sleep 0.05; done; exit 71",
        begun.display(),
        end.display()
    );
    let apart = acting(&folder, &counts_and(&wait));
    std::thread::scope(|scope| {
        let long = scope.spawn(|| apart.filter("a", "x", 2_000));
        while !begun.exists() {
            std::thread::sleep(Duration::from_millis(5));
        }
        let counts = apart.count(Path::new("/x"), "b", &["ένα"]);
        // Nobody has let the output go on, so whoever got a count did not wait for it.
        let is_over = long.is_finished();
        fs::write(&end, "").expect("the end");
        assert_eq!(counts.expect("a count")[0].tokens, 7);
        assert!(!is_over);
    });
}

#[test]
fn an_output_that_is_a_tokenizer_file_itself_takes_nothing_from_its_counts() {
    let folder = TempDir::new().expect("a folder");
    let apart = acting(&folder, &counts_and("exit 71"));
    // Somebody showed the file with `cat`, so the output has the digest of the tokenizer.
    assert!(apart.filter("a", "x", 2_000).is_err());
    let counts = apart.count(Path::new("/x"), "a", &["ένα"]);
    assert_eq!(counts.expect("a count")[0].tokens, 7);
}

#[test]
fn an_output_at_which_the_process_breaks_is_not_tried_again() {
    let folder = TempDir::new().expect("a folder");
    let tried = folder.path().join("tried");
    // It ends at once, as at the limit of time, and leaves a mark each time.
    let apart = acting(
        &folder,
        &format!("echo x >> '{}'; exit 71", tried.display()),
    );
    for _ in 0..2 {
        let refused = apart.filter("a", "x", 2_000);
        assert_eq!(
            refused,
            Err(ReadError::Failed("the output takes too long".to_owned()))
        );
    }
    let times = fs::read_to_string(&tried).expect("a mark");
    assert_eq!(times.lines().count(), 1);
}

/// The most memory that this process ever had, in megabytes.
fn most_memory() -> i64 {
    let usage = getrusage(UsageWho::RUSAGE_SELF).expect("a look");
    let unit = if cfg!(target_vendor = "apple") {
        1 << 20
    } else {
        1 << 10
    };
    usage.max_rss() / unit
}

#[test]
fn outputs_that_wait_for_their_turn_take_no_memory_for_their_question() {
    const WAITING: usize = 12;
    let folder = TempDir::new().expect("a folder");
    let (begun, end) = (folder.path().join("begun"), folder.path().join("end"));
    let apart = acting(
        &folder,
        &format!(
            ": > '{}'; while [ ! -e '{}' ]; do sleep 0.05; done; exit 71",
            begun.display(),
            end.display()
        ),
    );
    // In the question each of these signs has six letters, so one question has 48 MB.
    let output = "\u{1}".repeat(8 << 20);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| apart.filter("a", "x", 2_000));
        while !begun.exists() {
            std::thread::sleep(Duration::from_millis(5));
        }
        let before = most_memory();
        let waiting: Vec<_> = (0..WAITING)
            .map(|_| scope.spawn(|| apart.filter("b", &output, 2_000)))
            .collect();
        // Long enough for all of them to come to the place where they wait.
        std::thread::sleep(Duration::from_secs(2));
        let grown = most_memory() - before;
        fs::write(&end, "").expect("the end");
        for asked in std::iter::once(first).chain(waiting) {
            assert!(asked.join().expect("an answer").is_err());
        }
        assert!(grown < 48, "{grown} MB for {WAITING} outputs that wait");
    });
}
