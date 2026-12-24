//! Programs that talk a lot. Real logs of make, go, cargo, vitest and node had these forms, with neutral paths: hundreds of lines
//! that look like a total or like a step, and among them the only one that says what is wrong.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_tokenizer::filters::{Format, filter};
use std::fmt::Display;

/// So many lines, each made from its number.
fn each<Line: Display>(count: usize, line: impl Fn(usize) -> Line) -> String {
    (0..count).map(|at| format!("{}\n", line(at))).collect()
}

/// In a small room and in a larger one, all of these parts are there.
#[track_caller]
fn says(text: &str, format: Format, parts: &[&str]) {
    for room in [2_000, 7_000] {
        let filtered = filter(text, room);
        assert_eq!(filtered.format, format);
        assert!(filtered.text.len() <= room);
        for part in parts {
            assert!(
                filtered.text.contains(part),
                "no {part:?} within {room} in:\n{}",
                filtered.text
            );
        }
    }
}

#[test]
fn an_error_of_clang_is_shown_among_the_totals_of_four_hundred_files() {
    let warning = |at: usize| {
        format!(
            "f{at}.c:3:7: warning: unused variable 'unused_{at}' [-Wunused-variable]\n    3 |   int unused_{at};\n      |       ^~~~~~~~\n1 warning generated."
        )
    };
    let text = format!(
        "{}f400.c:4:20: error: use of undeclared identifier 'σύνολο'\n    4 |   int x = \"text\" + σύνολο;\n      |                    ^~~~~~\n1 error generated.\nmake: *** [f400.o] Error 1\n{}make: Target `all' not remade because of errors.\n",
        each(250, warning),
        each(150, |at| warning(at + 401))
    );
    says(
        &text,
        Format::Compiler,
        &[
            "f400.c:4:20: error: use of undeclared identifier 'σύνολο'",
            "int x = \"text\" + σύνολο;",
            "make: *** [f400.o] Error 1",
        ],
    );
}

#[test]
fn a_failing_check_of_go_is_shown_among_the_totals_that_another_one_prints() {
    let text = format!(
        "=== RUN   TestImport\n{}--- PASS: TestImport (0.00s)\n=== RUN   TestAdd\n    a_test.go:16: add(1, 2) = 3, want 4\n--- FAIL: TestAdd (0.00s)\nFAIL\nFAIL\texample.com/demo\t0.260s\nFAIL\n",
        each(600, |at| format!("batch {at}: 100 rows, 0 errors"))
    );
    says(
        &text,
        Format::Go,
        &[
            "--- FAIL: TestAdd",
            "a_test.go:16: add(1, 2) = 3, want 4",
            "FAIL\texample.com/demo",
        ],
    );
}

#[test]
fn a_failing_check_of_cargo_is_shown_among_the_totals_that_another_one_prints() {
    let text = format!(
        "\nrunning 2 tests\ntest a_import ... {}ok\ntest b_add ... \nthread 'b_add' (91961047) panicked at src/lib.rs:5:14:\nassertion `left == right` failed: the sum\n  left: 3\n right: 4\nnote: run with `RUST_BACKTRACE=1` environment variable to display a backtrace\nFAILED\n\nfailures:\n\nfailures:\n    b_add\n\ntest result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\nerror: test failed, to rerun pass `--lib`\n",
        each(600, |at| format!("batch {at}: 100 passed, 0 failed"))
    );
    says(
        &text,
        Format::Cargo,
        &[
            "    b_add",
            "src/lib.rs:5:14",
            "failed: the sum",
            "left: 3",
            "right: 4",
            "1 passed; 1 failed",
        ],
    );
}

#[test]
fn a_failing_check_of_vitest_is_shown_among_the_totals_that_others_print() {
    let text = format!(
        "\n RUN  v5.1.2 /Users/example/shop\n\n{} ❯ a/a.test.ts (301 tests | 1 failed) 12ms\n{}     × adds 3ms\n\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  a/a.test.ts > adds\nAssertionError: expected 3 to be 4 // Object.is equality\n\n- Expected\n+ Received\n\n- 4\n+ 3\n\n ❯ a/a.test.ts:3:36\n      2| \n      3| test(\"adds\", () => {{ expect(1 + 2).toBe(4); }});\n       |                                    ^\n\n⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯\n\n\n Test Files  1 failed (1)\n      Tests  1 failed | 300 passed (301)\n   Start at  04:11:26\n   Duration  119ms\n",
        each(300, |at| format!(
            "stdout | a/a.test.ts > ok {at}\nimport {at}\n\nrow {at}: 12 passed, 0 failed\n"
        )),
        each(300, |at| format!("   ✓ ok {at} 0ms")),
    );
    says(
        &text,
        Format::Vitest,
        &[
            " FAIL  a/a.test.ts > adds",
            "expected 3 to be 4",
            "a/a.test.ts:3:36",
            "1 failed | 300 passed (301)",
        ],
    );
}

#[test]
fn a_failing_check_of_node_is_shown_with_its_name_among_the_totals_that_others_print() {
    let failed = "✖ πρόσθεση δύο αριθμών (0.406667ms)";
    let text = format!(
        "{}{}{failed}\n{}ℹ tests 601\nℹ suites 0\nℹ pass 600\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 90.36725\n\n✖ failing tests:\n\ntest at a.test.mjs:2:25\n{failed}\n  AssertionError [ERR_ASSERTION]: 2 == 1\n      at TestContext.<anonymous> (file:///Users/example/shop/a.test.mjs:2:96)\n      at Test.runInAsyncScope (node:internal/test_runner/test:897:14)\n      at Test.run (node:internal/test_runner/test:1447:25)\n      at async Test.processPendingSubtests (node:internal/test_runner/test:1019:7) {{\n    generatedMessage: true,\n    code: 'ERR_ASSERTION',\n    actual: 2,\n    expected: 1,\n    operator: '==',\n    diff: 'simple'\n  }}\n",
        each(600, |at| format!("batch {at}: 0 errors")),
        each(300, |at| format!("✔ check {at} (0.008875ms)")),
        each(300, |at| format!("✔ check {} (0.005042ms)", at + 300)),
    );
    says(
        &text,
        Format::Trace,
        &[
            failed,
            "AssertionError [ERR_ASSERTION]: 2 == 1",
            "a.test.mjs:2:96",
        ],
    );
    let filtered = filter(&text, 7_000);
    assert!(!filtered.text.contains("✔ check 1 "), "{}", filtered.text);
    let passed = filtered
        .left_out
        .iter()
        .find(|left| left.what == "passed tests");
    assert_eq!(passed.map(|left| left.count), Some(600));
}

#[test]
fn a_failing_check_in_an_object_with_one_member_for_each_name_is_shown() {
    let checks = |bad: &str| {
        let member = |at: usize| match at {
            300 => format!("\"test_μνήμη\": {bad}"),
            _ => format!("\"test_{at}\": {{\"status\": \"passed\", \"message\": \"\"}}"),
        };
        let members: Vec<String> = (0..500).map(member).collect();
        format!("{{\"tests\": {{{}}}}}", members.join(", "))
    };
    // The member itself can say it, or what is in it.
    for bad in [
        "{\"status\": \"failed\", \"message\": \"assert 3 == 4\"}",
        "[{\"error\": \"assert 3 == 4\"}]",
    ] {
        says(
            &checks(bad),
            Format::Json,
            &["\"test_0\"", "\"test_μνήμη\"", "assert 3 == 4"],
        );
    }
    let last = format!(
        "{{{}\"errors\": [\"assert 3 == 4\"]}}",
        each(500, |at| format!("\"name_{at}\": \"τιμή {at}\","))
    );
    says(&last, Format::Json, &["\"name_0\"", "assert 3 == 4"]);
}

#[test]
fn an_error_in_a_list_of_sentences_is_shown() {
    let rows = |from: usize| each(500, |at| format!("\"row {} is there\",", at + from));
    let text = format!(
        "[{}\"ERROR: ο δίσκος γέμισε\",{}\"end\"]",
        rows(0),
        rows(500)
    );
    says(
        &text,
        Format::Json,
        &["\"row 0 is there\"", "ERROR: ο δίσκος γέμισε"],
    );
}

#[test]
fn a_step_that_failed_is_no_step() {
    let bad = "  Building wheel for bad (setup.py): finished with status 'error'";
    let text = format!(
        "{}{bad}\nsrc/bad.c:3:10: fatal error: 'x.h' file not found\n{}",
        each(150, |at| format!(
            "  Building wheel for pkg{at} (setup.py): finished with status 'done'"
        )),
        each(150, |at| format!("Installing pkg{at}")),
    );
    says(
        &text,
        Format::Compiler,
        &[bad, "src/bad.c:3:10: fatal error"],
    );
    assert!(!filter(&text, 7_000).text.contains("Installing pkg7"));

    let bad = "Linking CXX executable app failed: undefined symbol _σύνολο";
    let text = format!(
        "{}{bad}\na.c:1:2: warning: unused\n{}",
        each(290, |at| format!(
            "[ {}%] Building C object f{at}.c.o",
            at / 3
        )),
        each(2_000, |at| format!("line {at} of a script")),
    );
    says(&text, Format::Compiler, &[bad]);
}
