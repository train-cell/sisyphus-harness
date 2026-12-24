//! The filters read whatever a program has written, so their time must grow in line with the size of the text and with nothing
//! else. This file has one test, so that nothing else uses processor time meanwhile.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_tokenizer::filters::filter;

/// What the model reads of one result today.
const ROOM: usize = 16_384;

#[test]
fn the_time_grows_in_line_with_the_size_whatever_the_text_is() {
    a_log_of_fifty_megabytes();
    hostile_texts();
}

/// The processor time of the work, so that a busy computer changes nothing.
fn seconds(work: impl FnOnce()) -> f64 {
    use nix::sys::resource::{UsageWho, getrusage};
    use nix::sys::time::TimeValLike;
    let used = || {
        let usage = getrusage(UsageWho::RUSAGE_SELF).expect("a look");
        (usage.user_time() + usage.system_time()).num_microseconds()
    };
    let before = used();
    work();
    f64::from(i32::try_from(used() - before).expect("a short time")) / 1e6
}

/// A log of a test program with one failing check in its middle.
fn long_log(bytes: usize) -> String {
    let mut text = String::with_capacity(bytes + 1_000);
    text.push_str("running 900000 tests\n");
    let mut at = 0;
    while text.len() < bytes / 2 {
        text.push_str(&format!("test σύνολα::περίπτωση_{at} ... ok\n"));
        at += 1;
    }
    text.push_str("test σύνολα::αθροίζει ... FAILED\n");
    while text.len() < bytes {
        text.push_str(&format!("test σύνολα::περίπτωση_{at} ... ok\n"));
        at += 1;
    }
    text.push_str("\nfailures:\n\n---- σύνολα::αθροίζει stdout ----\nthread 'σύνολα::αθροίζει' panicked at src/σύνολα.rs:42:9:\nassertion `left == right` failed\n  left: 1249\n right: 1250\n\ntest result: FAILED. 899999 passed; 1 failed; 0 ignored\n");
    text
}

fn a_log_of_fifty_megabytes() {
    let (small, large) = (long_log(5 << 20), long_log(50 << 20));
    let short = seconds(|| drop(filter(&small, ROOM)));
    let mut filtered = None;
    let long = seconds(|| filtered = Some(filter(&large, ROOM)));
    let filtered = filtered.expect("an output");
    for part in [
        "src/σύνολα.rs:42:9",
        "left: 1249",
        "right: 1250",
        "899999 passed; 1 failed",
    ] {
        assert!(filtered.text.contains(part), "no {part}: {}", filtered.text);
    }
    assert!(filtered.text.len() < 1_000, "{}", filtered.text);
    // Ten times the text may take twenty times as long, but not a hundred times.
    assert!(long < short * 20.0 + 0.2, "{short} s and {long} s");
}

fn hostile_texts() {
    const SIZE: usize = 4 << 20;
    let ordinary = seconds(|| drop(filter(&long_log(SIZE), ROOM)));
    let repeated = |piece: &str| piece.repeat(SIZE / piece.len());
    let hostile = [
        repeated("\n"),
        repeated("a"),
        repeated("a:1"),
        repeated("\u{1b}["),
        repeated("\u{1b}]"),
        repeated("\r"),
        repeated("a\r"),
        repeated("\u{1b}]a\u{1b}"),
        repeated("E   "),
        repeated("--- "),
        repeated("error error "),
        repeated("    at f (a.js:1:1)\n"),
        repeated("Traceback (most recent call last):\n"),
        repeated("  File \"a.py\", line 1, in f\n"),
        repeated("diff --git a/x b/x\n"),
        repeated("@@ -1 +1 @@\n"),
        repeated("____ a ____\n"),
        repeated("=== a ===\n"),
        repeated("=== RUN a\n    a_test.go:1: x\n"),
        repeated("{\"a\":["),
        format!("[{}1]", repeated("1,")),
        format!("{}{}", "[".repeat(100), "]".repeat(100)),
        repeated("σφάλμα "),
        repeated("👩‍👩‍👧‍👦"),
    ];
    for text in &hostile {
        let start: String = text.chars().take(20).collect();
        let mut filtered = None;
        let time = seconds(|| filtered = Some(filter(text, ROOM)));
        assert!(filtered.expect("an output").text.len() <= ROOM);
        assert!(
            time < ordinary * 25.0 + 1.0,
            "{start:?} takes {time} s, and not {ordinary} s"
        );
    }
}
