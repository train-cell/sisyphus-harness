//! The filters against outputs that real programs have written (`tests/filters/*.txt`, with neutral paths). What somebody needs
//! to find the fault must be there: the failing check, its file and line, the code of the error and the first difference.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_tokenizer::filters::{Filtered, Format, HIDDEN, filter};
use proptest::prelude::*;

/// What the model reads of one result today.
const ROOM: usize = 16_384;

fn sample(name: &str) -> String {
    let path = format!("{}/tests/filters/{name}.txt", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(path).expect("a sample")
}

fn shown(name: &str, room: usize) -> Filtered {
    let filtered = filter(&sample(name), room);
    holds(&filtered, &sample(name), room);
    filtered
}

/// What is true for every output: it fits, and every line is either shown or counted.
fn holds(filtered: &Filtered, given: &str, room: usize) {
    assert!(
        filtered.text.len() <= room,
        "{} bytes for a room of {room}",
        filtered.text.len()
    );
    let out: u64 = filtered.left_out.iter().map(|left| left.count).sum();
    assert_eq!(filtered.shown + out, filtered.lines, "{filtered:?}");
    if filtered.is_whole {
        assert_eq!(out, 0);
    } else if !given.trim().is_empty() {
        // Signs that a terminal does not show leave no mark in the text. The answer says that it is not whole.
        let has_signs = given.contains(|sign: char| sign.is_control() && !"\n\t".contains(sign));
        let hidden = left_out(filtered, HIDDEN);
        let is_shown = has_signs && filtered.shown + hidden == filtered.lines;
        assert!(
            is_shown || filtered.text.contains("left out") || filtered.text.contains("more"),
            "nothing says that something is missing: {}",
            filtered.text
        );
    }
}

#[track_caller]
fn has(filtered: &Filtered, parts: &[&str]) {
    for part in parts {
        assert!(
            filtered.text.contains(part),
            "no {part:?} in:\n{}",
            filtered.text
        );
    }
}

#[track_caller]
fn has_not(filtered: &Filtered, parts: &[&str]) {
    for part in parts {
        assert!(
            !filtered.text.contains(part),
            "{part:?} stands in:\n{}",
            filtered.text
        );
    }
}

fn left_out(filtered: &Filtered, what: &str) -> u64 {
    let found = filtered.left_out.iter().find(|left| left.what == what);
    found.map_or(0, |left| left.count)
}

#[test]
fn pytest_keeps_every_failing_check_with_its_place_and_first_difference() {
    for name in ["pytest", "pytest-v"] {
        let filtered = shown(name, 4_000);
        assert_eq!(filtered.format, Format::Pytest, "{name}");
        has(
            &filtered,
            &[
                "test_total",
                "assert 350 == 1250",
                "tests/test_totals.py:19: AssertionError",
                "- Σύνολο για Άννα Μ.",
                "+ Σύνολο για Άννα",
                "{'b': [1, 2, 3]} != {'b': [1, 2, 4]}",
                "Expecting property name enclosed in double quotes: line 1 column 2 (char 1)",
                "tests/test_totals.py:31",
                "ERROR at setup of test_fixture",
                "RuntimeError: δεν υπάρχει βάση",
                "4 failed, 400 passed, 1 error",
            ],
        );
        has_not(&filtered, &["test_many[7]", "Decode a JSON document"]);
    }
    assert_eq!(left_out(&shown("pytest-v", 4_000), "passed tests"), 400);
}

#[test]
fn a_small_room_still_names_every_failing_check() {
    let filtered = shown("pytest-v", 1_000);
    has(
        &filtered,
        &[
            "test_total",
            "test_label",
            "test_dict",
            "test_error",
            "test_fixture",
            "4 failed",
        ],
    );
}

#[test]
fn vitest_keeps_every_failing_check_with_its_place_and_first_difference() {
    for name in ["vitest", "vitest-v", "vitest-color"] {
        let filtered = shown(name, 1_900);
        assert_eq!(filtered.format, Format::Vitest, "{name}");
        has(
            &filtered,
            &[
                "FAIL  totals.test.ts > τα σύνολα > αθροίζει όλες τις τιμές",
                "AssertionError: expected 250 to be 350",
                "- 350",
                "+ 250",
                "totals.test.ts:10:31",
                "totals.test.ts:13:54",
                "-     4,",
                "+     3,",
                "TypeError: δεν είναι αριθμός",
                "totals.test.ts:16:11",
                "3 failed | 201 passed (204)",
            ],
        );
        has_not(&filtered, &["μετράει 7", "\u{1b}"]);
    }
}

#[test]
fn cargo_keeps_every_failing_check_with_its_place_and_both_sides() {
    let filtered = shown("cargo", 1_200);
    assert_eq!(filtered.format, Format::Cargo);
    has(
        &filtered,
        &[
            "---- tests::sums_all stdout ----",
            "panicked at src/lib.rs:13:9:",
            "assertion `left == right` failed: όλες οι τιμές",
            "  left: 250",
            " right: 350",
            "panicked at src/lib.rs:18:14:",
            "called `Result::unwrap()` on an `Err` value: \"δεν είναι αριθμός\"",
            "test result: FAILED. 27 passed; 2 failed",
        ],
    );
    has_not(&filtered, &["tests::b4 ... ok", "RUST_BACKTRACE"]);
    assert_eq!(left_out(&filtered, "passed tests"), 27);
}

#[test]
fn go_keeps_the_lines_of_failing_checks_and_the_first_own_frame_of_a_panic() {
    for name in ["go", "go-v"] {
        let filtered = shown(name, 1_000);
        assert_eq!(filtered.format, Format::Go, "{name}");
        has(
            &filtered,
            &[
                "--- FAIL: TestTotal",
                "totals_test.go:10: Total() = 250, θέλουμε 350",
                "--- FAIL: TestMany/n40",
                "totals_test.go:18: n = 40",
                "panic: runtime error: slice bounds out of range [1:0]",
                "/Users/example/demo/go/totals.go:5",
                "FAIL\texample.com/totals",
            ],
        );
        has_not(&filtered, &["TestMany/n41", "testing.go:2125"]);
    }
}

#[test]
fn compilers_and_linters_keep_file_line_and_code() {
    let cases: [(&str, usize, &[&str]); 8] = [
        (
            "rustc",
            1_000,
            &[
                "error[E0106]: missing lifetime specifier",
                "--> src/lib.rs:6:18",
                "error[E0308]: mismatched types",
                "--> src/lib.rs:4:5",
                "error[E0382]: borrow of moved value: `a`",
                "--> src/lib.rs:12:16",
                "could not compile",
            ],
        ),
        (
            "clang",
            500,
            &[
                "a.c:2:22: error: incompatible pointer",
                "a.c:2:46: error: use of undeclared identifier 'y'",
                "a.c:2:58: error: expected ';'",
                "3 errors generated.",
            ],
        ),
        (
            "mypy",
            1_100,
            &[
                "tests/test_totals.py:8: error:",
                "[import-not-found]",
                "tests/test_totals.py:12: error:",
                "[no-untyped-def]",
            ],
        ),
        (
            "ruff",
            6_000,
            &[
                "INP001",
                "D103",
                "src/totals.py:4:5",
                "RUF001",
                "src/totals.py:9:21",
            ],
        ),
        (
            "ruff-c",
            3_800,
            &["src/totals.py:1:1: INP001", "src/totals.py:4:5: D103"],
        ),
        (
            "tsc",
            400,
            &[
                "bad.ts(1,7): error TS2322",
                "bad.ts(3,1): error TS2554",
                "bad.ts(6,66)",
            ],
        ),
        (
            "tsc-pretty",
            700,
            &[
                "bad.ts:1:7 - error TS2322:",
                "bad.ts:3:1 - error TS2554:",
                "bad.ts:6:66",
            ],
        ),
        (
            "biome",
            1_000,
            &[
                "bad.ts:1:7 lint/correctness/noUnusedVariables",
                "This variable count is unused.",
                "bad.ts:2:23 lint/correctness/noUnusedFunctionParameters",
                "Found 3 warnings.",
            ],
        ),
    ];
    for (name, room, parts) in cases {
        let filtered = shown(name, room);
        assert_eq!(filtered.format, Format::Compiler, "{name}");
        has(&filtered, parts);
    }
}

#[test]
fn a_stack_trace_keeps_the_message_and_the_frames_of_the_project() {
    let filtered = shown("trace-node", 700);
    assert_eq!(filtered.format, Format::Trace);
    has(
        &filtered,
        &[
            "Error: the settings cannot be read",
            "at main (file:///Users/example/demo/ts/throws.mjs:3:75)",
            "[cause]: Error: ENOENT: no such file or directory, open 'δεν-υπάρχει.json'",
        ],
    );
    has_not(&filtered, &["node:internal/modules/esm/loader"]);
    let filtered = shown("trace-py", 500);
    assert_eq!(filtered.format, Format::Trace);
    has(
        &filtered,
        &[
            "File \"<string>\", line 1, in <module>",
            "json.decoder.JSONDecodeError: Expecting property name",
        ],
    );
}

#[test]
fn colors_change_nothing_about_what_is_shown() {
    let plain = "running 3 tests\ntest a ... ok\ntest σύνολα::β ... FAILED\ntest c ... ok\n\nfailures:\n\n---- σύνολα::β stdout ----\nthread 'σύνολα::β' panicked at src/lib.rs:7:5:\nassertion failed: 1 == 2\n\ntest result: FAILED. 2 passed; 1 failed; 0 ignored\n";
    let red = |text: &str| format!("\u{1b}[31;1m{text}\u{1b}[0m");
    let colored = plain
        .replace("FAILED", &red("FAILED"))
        .replace("ok", &red("ok"))
        .replace(
            "src/lib.rs",
            "\u{1b}]8;;file:///x\u{1b}\\src/lib.rs\u{1b}]8;;\u{7}",
        )
        .replace('\n', "\r\n");
    assert_eq!(filter(&colored, 300), filter(plain, 300));
}

#[test]
fn of_a_line_that_was_written_over_only_the_last_state_counts() {
    let steps: String = (0..900).map(|at| format!("\r{at} of 900 files")).collect();
    let text = format!("{steps}\nΈτοιμο\n");
    let filtered = filter(&text, ROOM);
    assert_eq!(filtered.text, "899 of 900 files\nΈτοιμο\n");
    // The others are counted, because the terminal does not show them any more.
    assert_eq!(left_out(&filtered, HIDDEN), 899);
    assert!(!filtered.is_whole);
}

/// A text of an unknown program: no totals, no codes, no levels.
fn unknown(lines: usize, line: &str) -> String {
    (0..lines).map(|at| format!("{line} {at}\n")).collect()
}

#[test]
fn an_unknown_format_is_cut_at_both_ends_and_says_so() {
    for line in ["ο αμνός βόσκει 🐑", "👩‍👩‍👧‍👦🇬🇷", "plain words"]
    {
        let text = unknown(5_000, line);
        for room in 400..460 {
            let filtered = filter(&text, room);
            assert_eq!(filtered.format, Format::Text);
            holds(&filtered, &text, room);
            has(
                &filtered,
                &[&format!("{line} 0\n"), &format!("{line} 4999"), "unknown"],
            );
            assert!(!filtered.text.contains('\u{fffd}'));
        }
    }
}

#[test]
fn one_endless_line_is_cut_between_letters() {
    for letter in ["α", "🐑", "x", "e\u{301}"] {
        let text = letter.repeat(200_000);
        for room in 400..410 {
            let filtered = filter(&text, room);
            assert!(filtered.text.len() <= room);
            assert!(!filtered.is_whole);
            has(&filtered, &["more"]);
            let rest = filtered.text.replace(letter, "");
            assert!(rest.len() < 200, "{rest}");
        }
    }
}

#[test]
fn an_unknown_text_says_where_it_speaks_of_an_error() {
    for word in ["error: the disk is full", "σφάλμα: ο δίσκος γέμισε"] {
        let text = format!("{}{word}\n{}", unknown(800, "βήμα"), unknown(800, "βήμα"));
        let filtered = filter(&text, 600);
        assert_eq!(filtered.format, Format::Text);
        has(&filtered, &["line 801"]);
    }
}

#[test]
fn an_error_in_a_long_log_is_shown_and_repeated_lines_are_counted() {
    let mut text = String::new();
    for at in 0..20_000 {
        text.push_str(&format!(
            "2026-03-02T10:00:{:02}Z INFO request {at} served in {} ms\n",
            at % 60,
            at % 7
        ));
        if at == 9_000 {
            text.push_str(
                "2026-03-02T10:00:01Z ERROR ο δίσκος γέμισε: ENOSPC at src/store.ts:88\n",
            );
        }
        if at % 100 == 0 {
            text.push_str(&format!("2026-03-02T10:00:01Z WARN slow query {at}\n"));
        }
    }
    let filtered = filter(&text, 2_000);
    assert_eq!(filtered.format, Format::Log);
    holds(&filtered, &text, 2_000);
    has(
        &filtered,
        &[
            "ERROR ο δίσκος γέμισε: ENOSPC at src/store.ts:88",
            "request 19999",
        ],
    );
    assert!(left_out(&filtered, "repeated lines") > 19_000);
}

#[test]
fn a_diff_names_every_file_and_shows_changes_before_unchanged_lines() {
    let mut text = String::new();
    for file in 0..6 {
        text.push_str(&format!("diff --git a/src/μέρος{file}.rs b/src/μέρος{file}.rs\nindex 111..222 100644\n--- a/src/μέρος{file}.rs\n+++ b/src/μέρος{file}.rs\n"));
        for hunk in 0..4 {
            text.push_str(&format!(
                "@@ -{0},21 +{0},21 @@ fn part{hunk}()\n",
                hunk * 50 + 1
            ));
            for line in 0..10 {
                text.push_str(&format!("     let unchanged{line} = {hunk};\n"));
            }
            text.push_str(&format!(
                "-    let old = {file}{hunk};\n+    let new = {file}{hunk};\n"
            ));
            for line in 0..10 {
                text.push_str(&format!("     let unchanged{line} = {hunk};\n"));
            }
        }
    }
    text.push_str("diff --git a/Cargo.lock b/Cargo.lock\n--- a/Cargo.lock\n+++ b/Cargo.lock\n@@ -1,900 +1,900 @@\n");
    for line in 0..900 {
        text.push_str(&format!(
            "-checksum = \"{line}\"\n+checksum = \"{line}0\"\n"
        ));
    }
    let filtered = filter(&text, 4_500);
    assert_eq!(filtered.format, Format::Diff);
    holds(&filtered, &text, 4_500);
    for file in 0..6 {
        has(
            &filtered,
            &[
                &format!("b/src/μέρος{file}.rs"),
                &format!("+    let new = {file}3;"),
            ],
        );
    }
    has(&filtered, &["b/Cargo.lock", "@@ -51,21 +51,21 @@"]);
    assert!(left_out(&filtered, "lines of generated files") > 1_700);
    assert!(left_out(&filtered, "unchanged lines") > 300);
    // A diff that fits is the work itself, so nothing is taken out of it.
    let small: String = text
        .lines()
        .take(30)
        .map(|line| format!("{line}\n"))
        .collect();
    assert_eq!(filter(&small, ROOM).text, small);
}

#[test]
fn json_keeps_its_shape_and_the_elements_that_say_what_is_wrong() {
    let mut items: Vec<String> = (0..3_000)
        .map(|at| format!(r#"{{"filePath":"src/f{at}.ts","messages":[],"errorCount":0}}"#))
        .collect();
    items[1_500] = r#"{"filePath":"src/κακό.ts","messages":[{"ruleId":"no-undef","severity":2,"message":"το y δεν υπάρχει","line":12,"column":4}],"errorCount":1}"#.to_owned();
    let text = format!("[{}]", items.join(","));
    let filtered = filter(&text, 1_500);
    assert_eq!(filtered.format, Format::Json);
    assert!(filtered.text.len() <= 1_500);
    has(
        &filtered,
        &[
            "src/κακό.ts",
            "no-undef",
            "το y δεν υπάρχει",
            "12",
            "src/f0.ts",
            "more",
        ],
    );
    assert!(!filtered.is_whole);
    let long = format!(r#"{{"code":"E42","text":"{}"}}"#, "άλφα ".repeat(9_000));
    let filtered = filter(&long, 700);
    has(&filtered, &["\"code\"", "E42", "άλφα", "more letters"]);
}

#[test]
fn what_only_looks_like_json_is_cut_like_any_other_text() {
    let deep = "[".repeat(100_000);
    let filtered = filter(&deep, 800);
    assert_eq!(filtered.format, Format::Text);
    assert!(filtered.text.len() <= 800);
    // The end of it was never written, for example because the program was stopped.
    let cut = format!(r#"{{"items":[{}"#, r#"{"a":1},"#.repeat(9_000));
    assert_eq!(filter(&cut, 800).format, Format::Text);
}

#[test]
fn of_an_output_that_fits_only_lines_that_say_nothing_are_taken_out() {
    // A person looks at a file. One line in it looks like the end of a test log, and every line has a time and a number.
    let mut file = String::from("FAIL\texample.com/totals\t0.1s\n\n");
    for at in 0..200 {
        file.push_str(&format!("10:00:{:02}, {at}, {}\n", at % 60, at * 7));
    }
    for text in [&file, &file[30..]] {
        let filtered = filter(text, ROOM);
        assert!(filtered.is_whole, "{filtered:?}");
        assert_eq!(filtered.text, *text);
    }
    // Every line is there, so the empty lines between them stay as well.
    let filtered = filter(&sample("biome"), ROOM);
    assert_eq!(filtered.text, sample("biome"));
}

#[test]
fn a_diff_of_many_files_says_how_many_are_not_named() {
    let text: String = (0..900)
        .map(|at| format!("diff --git a/src/f{at}.rs b/src/f{at}.rs\n--- a/src/f{at}.rs\n+++ b/src/f{at}.rs\n@@ -1 +1 @@\n-old\n+new\n"))
        .collect();
    let filtered = filter(&text, 4_000);
    holds(&filtered, &text, 4_000);
    let named = filtered.text.matches("+++ b/src/").count() as u64;
    assert!(named > 80, "{named}");
    assert_eq!(left_out(&filtered, "files"), 900 - named);
}

#[test]
fn a_short_output_stays_as_it_is() {
    for text in ["", "\n", "ok\n", "Έγινε.\n", "test a ... ok\n"] {
        let filtered = filter(text, ROOM);
        assert_eq!(filtered.text, text);
        assert!(filtered.is_whole);
    }
}

/// Pieces of real outputs in any order, with letters of all kinds between them.
fn pieces() -> impl Strategy<Value = String> {
    let known = prop::sample::select(vec![
        "=== FAILURES ===",
        "____ test_a ____",
        "E   assert 1 == 2",
        "a.py:3: AssertionError",
        "test a ... ok",
        "test b ... FAILED",
        "---- b stdout ----",
        "failures:",
        "thread 'b' panicked at src/lib.rs:1:2:",
        "test result: FAILED. 1 passed; 1 failed",
        " FAIL  a.test.ts > b",
        " ❯ a.test.ts:1:2",
        "- 1",
        "+ 2",
        "Test Files  1 failed (1)",
        "--- FAIL: TestA (0.00s)",
        "=== RUN   TestA",
        "    a_test.go:1: x",
        "ok  \tpkg\t0.1s",
        "error[E0308]: mismatched types",
        " --> src/lib.rs:4:5",
        "a.ts(1,2): error TS1: x",
        "Traceback (most recent call last):",
        "  File \"a.py\", line 1, in f",
        "ValueError: x",
        "    at f (a.js:1:1)",
        "goroutine 1 [running]:",
        "\t/a/b.go:5 +0x1",
        "diff --git a/x b/x",
        "@@ -1,2 +1,2 @@",
        "+++ b/x",
        "2026-03-02T10:00:00Z ERROR x",
        "{\"a\": 1}",
        "[",
        "]",
        "",
        "\u{1b}[31mred\u{1b}[0m",
        "a\rb",
        "σφάλμα: δεν υπάρχει",
    ]);
    let line = prop_oneof![3 => known.prop_map(str::to_owned), 1 => "\\PC{0,60}", 1 => "[\\x00-\\x1fα-ω🐑]{0,20}"];
    prop::collection::vec(line, 0..80).prop_map(|lines| lines.join("\n"))
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(600))]
    #[test]
    fn whatever_comes_it_fits_and_nothing_is_lost_in_silence(text in pieces(), room in 400_usize..3_000) {
        let filtered = filter(&text, room);
        holds(&filtered, &text, room);
        let has_order = filtered.text.contains('\u{1b}');
        prop_assert!(!has_order);
        prop_assert_eq!(&filter(&text, room), &filtered);
    }
}
