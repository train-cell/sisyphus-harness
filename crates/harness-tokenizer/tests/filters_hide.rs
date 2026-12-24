//! No filter hides a failure (plan 8.4, H6). The outputs here have the form that the real programs write, with what makes a filter
//! stumble: checks that print the words of a test program, long recursions, and hundreds of lines that say nothing.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_tokenizer::count::guess;
use harness_tokenizer::filters::{Format, filter};
use std::fmt::Write as _;

#[track_caller]
fn short(text: &str, room: usize, format: Format, parts: &[&str]) -> String {
    let filtered = filter(text, room);
    assert_eq!(filtered.format, format);
    assert!(filtered.text.len() <= room);
    for part in parts {
        assert!(
            filtered.text.contains(part),
            "no {part:?} in:\n{}",
            filtered.text
        );
    }
    filtered.text
}

/// Checks that pass, as pytest names them with `-v`.
fn passed(count: usize) -> String {
    (0..count).fold(String::new(), |mut text, at| {
        let _ = writeln!(text, "tests/test_a.py::test_{at} PASSED [ 50%]");
        text
    })
}

#[test]
fn what_a_check_of_pytest_prints_does_not_end_the_list_of_failures() {
    let mut text = format!(
        "===== test session starts =====\n{}===== FAILURES =====\n",
        passed(200)
    );
    let printed = [
        "=== 700 passed in 0.01s ===",
        "=== test session starts ===\ntests/inner.py . [100%]\n=== 1 passed in 0.01s ===",
        "=== PASSES ===",
        "=== short test summary info ===\nPASSED tests/inner.py::test_x",
        "[lines 3-400 left out]\nall passed",
    ];
    for (at, said) in printed.iter().enumerate() {
        let _ = write!(
            text,
            "_____ test_λάθος{at} _____\n\n    def test_λάθος{at}():\n>       assert {at} == 9\nE       assert {at} == 9\n\ntests/test_b.py:1{at}: AssertionError\n----- Captured stdout call -----\n{said}\n"
        );
        for line in 0..60 {
            let _ = writeln!(text, "printed line {line} of the check");
        }
    }
    text.push_str("===== 5 failed, 200 passed in 1.02s =====\n");
    let shown = short(
        &text,
        2_000,
        Format::Pytest,
        &["5 failed, 200 passed in 1.02s"],
    );
    for at in 0..printed.len() {
        for part in [
            format!("test_λάθος{at} "),
            format!("E       assert {at} == 9"),
            format!("tests/test_b.py:1{at}: AssertionError"),
        ] {
            assert!(shown.contains(&part), "no {part:?} in:\n{shown}");
        }
    }
}

#[test]
fn a_long_recursion_in_pytest_leaves_room_for_the_checks_after_it() {
    for tail in [
        "E       ZeroDivisionError: division by zero\n\ntests/test_a.py:3: ZeroDivisionError\n",
        // With `--tb=short` the last frame is the place.
        "tests/test_a.py:3: in g\n    1 / 0\nE   ZeroDivisionError: division by zero\n",
    ] {
        let text = format!(
            "===== FAILURES =====\n_____ test_deep _____\n{}{tail}_____ test_after _____\n>       assert 1 == 2\nE       assert 1 == 2\n\ntests/test_z.py:7: AssertionError\n===== 2 failed in 0.1s =====\n",
            "tests/test_a.py:21: in f\n    return f(n - 1)\n           ^^^^^^^^\n".repeat(900)
        );
        short(
            &text,
            1_000,
            Format::Pytest,
            &[
                "test_deep",
                "ZeroDivisionError: division by zero",
                "tests/test_a.py:3: ",
                "test_after",
                "E       assert 1 == 2",
                "tests/test_z.py:7: AssertionError",
            ],
        );
    }
}

#[test]
fn a_native_traceback_in_pytest_keeps_the_own_frame_and_the_message() {
    let library = "  File \"/venv/lib/python3.12/site-packages/_pytest/runner.py\", line 361, in from_call\n    result = func()\n             ^^^^^^\n".repeat(30);
    let text = format!(
        "===== FAILURES =====\n_____ test_load _____\nTraceback (most recent call last):\n{library}  File \"/Users/example/demo/tests/test_a.py\", line 8, in test_load\n    load('ρυθμίσεις.json')\nFileNotFoundError: δεν υπάρχει\n===== 1 failed in 0.1s =====\n"
    );
    let shown = short(
        &text,
        900,
        Format::Pytest,
        &[
            "demo/tests/test_a.py\", line 8, in test_load",
            "FileNotFoundError: δεν υπάρχει",
        ],
    );
    assert!(!shown.contains("runner.py"), "{shown}");
}

#[test]
fn a_file_of_pytest_in_which_a_check_failed_is_named_without_a_summary() {
    let mut text = String::from("===== test session starts =====\ncollected 9000 items\n\n");
    for at in 0..300 {
        let dots = if at == 177 { "...F.." } else { "......" };
        let _ = writeln!(text, "tests/test_{at}.py {dots} [ 50%]");
    }
    text.push_str("===== 1 failed, 1799 passed in 1.02s =====\n");
    short(&text, 1_000, Format::Pytest, &["tests/test_177.py ...F.."]);
}

#[test]
fn checks_that_run_beside_each_other_in_pytest_are_counted_as_passed() {
    let text = format!(
        "===== test session starts =====\n{}[gw1] [ 99%] FAILED tests/test_a.py::test_λάθος \n===== 1 failed, 300 passed in 1.02s =====\n",
        "[gw0] [ 50%] PASSED tests/test_a.py::test_x \n".repeat(300)
    );
    let shown = short(
        &text,
        1_000,
        Format::Pytest,
        &["FAILED tests/test_a.py::test_λάθος"],
    );
    assert!(!shown.contains("PASSED"), "{shown}");
}

/// Lines that nobody knows anything about.
fn steps(count: usize) -> String {
    (0..count).fold(String::new(), |mut text, at| {
        let _ = writeln!(text, "building part {at}");
        text
    })
}

#[test]
fn the_message_of_a_recursion_in_python_is_shown() {
    let frame = "  File \"/Users/example/demo/a.py\", line 2, in f\n    return f(n - 1)\n           ^^^^^^^^\n";
    let text = format!(
        "{}Traceback (most recent call last):\n  File \"/Users/example/demo/a.py\", line 9, in <module>\n    f(900)\n{}  [Previous line repeated 996 more times]\ndemo.Stopped: πολύ βαθιά\n{}",
        steps(400),
        frame.repeat(3),
        steps(400)
    );
    short(
        &text,
        700,
        Format::Trace,
        &["a.py\", line 9", "demo.Stopped: πολύ βαθιά"],
    );
}

#[test]
fn a_trace_of_javascript_goes_on_after_the_frames_that_were_joined() {
    let text = format!(
        "{}Error: δεν διαβάζεται\n    at check (/Users/example/demo/a.mjs:4:29)\n    ... 3 lines matching cause stack trace ...\n    at async run (node:internal/main:105:5) {{\n  [cause]: RangeError: βάθος\n      at check (/Users/example/demo/b.mjs:4:83)\n}}\n{}",
        steps(400),
        steps(400)
    );
    let shown = short(
        &text,
        600,
        Format::Trace,
        &[
            "Error: δεν διαβάζεται",
            "a.mjs:4:29",
            "[cause]: RangeError: βάθος",
            "b.mjs:4:83",
        ],
    );
    assert!(!shown.contains("lines matching"), "{shown}");
}

#[test]
fn a_check_of_vitest_that_nobody_waited_for_is_shown_with_its_place() {
    let mut text = String::from(" RUN  v5.1.2 /Users/example/demo\n\n");
    for at in 0..400 {
        let _ = writeln!(text, " ✓ a.test.ts > περνά {at} 0ms");
    }
    for line in 0..60 {
        let _ = writeln!(text, "stdout | a.test.ts > περνά {line}\nτυπώνει {line}\n");
    }
    text.push_str("⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯\n\nVitest caught 2 unhandled errors during the test run.\nThis might cause false positive tests.\n\n");
    for (title, error, place) in [
        (
            "Uncaught Exception",
            "Error: δεν το έπιασε κανείς",
            "Timeout._onTimeout b.test.ts:3:28",
        ),
        (
            "Unhandled Rejection",
            "TypeError: nobody waits",
            "c.test.ts:7:54",
        ),
    ] {
        let _ = write!(
            text,
            "⎯⎯⎯⎯⎯ {title} ⎯⎯⎯⎯⎯\n{error}\n ❯ {place}\n      1| import {{ it }} from \"vitest\";\n      2|   later();\n       |   ^\n ❯ listOnTimeout node:internal/timers:685:17\n\nThe last test to run before this error was \"περνά 3\". This means either:\n- the error was thrown while Vitest was running this test, or\n- the error was thrown after the test completed.\n"
        );
    }
    text.push_str("⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯\n\n\n Test Files  1 passed (1)\n      Tests  400 passed (400)\n     Errors  2 errors\n");
    let shown = short(
        &text,
        900,
        Format::Vitest,
        &[
            "caught 2 unhandled errors",
            "Error: δεν το έπιασε κανείς",
            "b.test.ts:3:28",
            "TypeError: nobody waits",
            "c.test.ts:7:54",
            "Errors  2 errors",
        ],
    );
    assert!(!shown.contains("node:internal"), "{shown}");
}

#[test]
fn what_passing_checks_of_go_have_said_takes_no_room_from_the_failing_ones() {
    // With -v the results of the parts come after all that the parts have said.
    let mut text = String::from("=== RUN   TestMany\n");
    for at in 0..300 {
        let _ = write!(
            text,
            "=== RUN   TestMany/{at}\n    a_test.go:5: fine {at}\n"
        );
    }
    text.push_str("=== RUN   TestLater\n=== PAUSE TestLater\n--- PASS: TestMany (0.00s)\n");
    for at in 0..300 {
        let _ = writeln!(text, "    --- PASS: TestMany/{at} (0.00s)");
    }
    text.push_str("=== RUN   TestTotal\n    a_test.go:9: got 250, want 350\n        δεύτερη γραμμή\n--- FAIL: TestTotal (0.00s)\n=== CONT  TestLater\n    a_test.go:12: timed out\n--- FAIL: TestLater (0.01s)\nFAIL\nFAIL\texample.com/totals\t0.1s\nFAIL\n");
    let shown = short(
        &text,
        600,
        Format::Go,
        &[
            "a_test.go:9: got 250, want 350",
            "δεύτερη γραμμή",
            "--- FAIL: TestTotal",
            "a_test.go:12: timed out",
            "--- FAIL: TestLater",
        ],
    );
    assert!(!shown.contains("fine 7"), "{shown}");
}

#[test]
fn a_check_of_go_that_never_ended_is_not_taken_for_one_of_the_next_package() {
    let fine = (0..300).fold(String::new(), |mut text, at| {
        let _ = write!(
            text,
            "=== RUN   Test{at}\n    b_test.go:9: fine {at}\n--- PASS: Test{at} (0.00s)\n"
        );
        text
    });
    // The time was over, so nothing says how it went. The other package has a check with the same name.
    let text = format!(
        "{fine}=== RUN   TestStart\n    a_test.go:5: waits for δεύτερος\npanic: test timed out after 1s\nFAIL\texample.com/a\t1.0s\n=== RUN   TestStart\n--- PASS: TestStart (0.00s)\n{fine}ok  \texample.com/b\t0.1s\nFAIL\n"
    );
    short(
        &text,
        450,
        Format::Go,
        &["a_test.go:5: waits for δεύτερος", "panic: test timed out"],
    );
}

#[test]
fn a_race_in_go_is_shown_with_both_places_and_without_the_frames_of_the_library() {
    let library = "  testing.tRunner()\n      /usr/local/go/src/testing/testing.go:2195 +0x164\n";
    let text = format!(
        "==================\nWARNING: DATA RACE\nRead at 0x00c0000123a8 by goroutine 8:\n  example.com/race.TestRace.func1()\n      /Users/example/demo/a.go:3 +0x30\n{0}\nPrevious write at 0x00c0000123a8 by goroutine 7:\n  example.com/race.TestRace()\n      /Users/example/demo/b.go:9 +0x100\n{0}==================\n--- FAIL: TestRace (0.00s)\n    testing.go:1867: race detected during execution of test\nFAIL\nFAIL\texample.com/race\t0.270s\nFAIL\n",
        library.repeat(12)
    );
    let shown = short(
        &text,
        800,
        Format::Go,
        &[
            "WARNING: DATA RACE",
            "Read at 0x00c0000123a8",
            "demo/a.go:3",
            "Previous write at 0x00c0000123a8",
            "demo/b.go:9",
            "--- FAIL: TestRace",
            "race detected during execution of test",
        ],
    );
    assert!(!shown.contains("tRunner"), "{shown}");
}

#[test]
fn a_test_program_of_cargo_that_died_is_shown_with_its_signal() {
    let ok = |name: &str, count: usize| {
        (0..count).fold(String::new(), |mut text, at| {
            let _ = writeln!(text, "test {name}::ok_{at} ... ok");
            text
        })
    };
    let printed = (0..80).fold(String::new(), |mut text, at| {
        let _ = writeln!(text, "printed {at}");
        text
    });
    let text = format!(
        "running 301 tests\n{}\nfailures:\n\n---- a::result stdout ----\n{printed}Error: \"επιστρέφει λάθος\"\n\n\nfailures:\n    a::result\n\ntest result: FAILED. 300 passed; 1 failed; 0 ignored\n\nerror: test failed, to rerun pass `--lib`\n     Running tests/abort.rs (target/debug/deps/abort-1)\n\nrunning 90 tests\n{}error: test failed, to rerun pass `--test abort`\n\nCaused by:\n  process didn't exit successfully: `/Users/example/demo/target/debug/deps/abort-1` (signal: 6, SIGABRT: process abort signal)\n",
        ok("a", 300),
        ok("b", 70)
    );
    short(
        &text,
        600,
        Format::Cargo,
        &[
            "---- a::result stdout ----",
            "Error: \"επιστρέφει λάθος\"",
            "to rerun pass `--test abort`",
            "signal: 6, SIGABRT",
        ],
    );
}

#[test]
fn errors_of_a_log_that_differ_only_in_their_numbers_are_shown_while_there_is_room() {
    let mut text = String::new();
    for at in 0..2_000 {
        let _ = writeln!(text, "2026-03-02T10:00:01Z INFO request {at} served");
        if at % 400 == 0 {
            let _ = writeln!(
                text,
                "2026-03-02T10:00:01Z ERROR no answer at src/f{at}.ts:{at}"
            );
        }
    }
    short(
        &text,
        4_000,
        Format::Log,
        &[
            "src/f0.ts:0",
            "src/f400.ts:400",
            "src/f800.ts:800",
            "src/f1600.ts:1600",
        ],
    );
}

/// What the first and the last bytes of a text cost, when nobody filters it.
fn plain_cost(text: &str, room: usize) -> u64 {
    let near = |mut at: usize| {
        while !text.is_char_boundary(at) {
            at -= 1;
        }
        at
    };
    let (head, tail) = (near(room * 2 / 5), near(text.len() - room * 3 / 5));
    guess(&text[..head]).tokens + guess(&text[tail..]).tokens
}

#[test]
fn a_filtered_output_costs_no_more_than_its_two_ends() {
    // The ends are sentences. The names and places that a filter looks for are signs and numbers.
    let prose = (0..400).fold(String::new(), |mut text, _| {
        text.push_str(
            "+understanding everything somebody has written before without looking elsewhere\n",
        );
        text
    });
    let places = (0..3_000).fold(String::new(), |mut text, at| {
        let _ = write!(
            text,
            "diff --git a/x{at}.c b/x{at}.c\n--- a/x{at}.c\n+++ b/x{at}.c\n@@ -{at},2 +{at},2 @@ f{at}(){{\n-a[{at}]=({at}<<2)^0x{at:x};\n+a[{at}]=({at}<<3)^0x{at:x};\n }}\n"
        );
        text
    });
    let ends = "diff --git a/λ.md b/λ.md\n--- a/λ.md\n+++ b/λ.md\n@@ -0,0 +1,400 @@\n";
    let diff = format!("{ends}{prose}{places}{ends}{prose}");
    let words =
        "\"understanding everything somebody has written before without looking elsewhere\","
            .repeat(300);
    let numbers = (0..20_000).fold(String::new(), |mut text, at| {
        let _ = write!(text, "{{\"a\":[{at},-{at}.5],\"b\":{{\"c\":{at}}}}},");
        text
    });
    let tree = format!("[{words}{numbers}{words}0]");
    for (text, format) in [(diff, Format::Diff), (tree, Format::Json)] {
        for room in [2_000, 8_000, 30_000] {
            let filtered = filter(&text, room);
            assert_eq!(filtered.format, format);
            let (cost, most) = (guess(&filtered.text).tokens, plain_cost(&text, room));
            assert!(
                cost <= most,
                "{format:?} within {room}: {cost} and not {most}"
            );
        }
    }
}

#[test]
fn a_tree_that_was_written_anew_is_not_called_whole() {
    let members = (0..100).fold(String::new(), |mut text, at| {
        let _ = write!(
            text,
            "{}\"k{at}\"  :   {at}",
            if at == 0 { "" } else { "    ,\n\n" }
        );
        text
    });
    let text = format!("{{{members}}}");
    let filtered = filter(&text, 1_900);
    assert_eq!((filtered.format, filtered.shown), (Format::Json, 100));
    assert!(filtered.left_out.is_empty());
    // The model would take it for the file itself, and an edit would not find its text.
    assert!(!filtered.is_whole && filtered.text != text);
}
