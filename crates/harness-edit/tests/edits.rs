//! Each kind of edit, what is refused, and that every byte that nobody named stays (plan §7.5).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_edit::{Applied, Code, Edit, EditError, apply, digest, read};
use serde_json::{Value, json};

fn anchor(text: &[u8], line: usize) -> String {
    read(text, line, 1).unwrap().lines[0].anchor.clone()
}

fn edits(parts: &Value) -> Vec<Edit> {
    serde_json::from_value(parts.clone()).unwrap()
}

fn made(text: &[u8], parts: &Value) -> Result<Applied, EditError> {
    apply(text, &digest(text), &edits(parts))
}

fn after(text: &str, parts: &Value) -> String {
    String::from_utf8(made(text.as_bytes(), parts).unwrap().bytes).unwrap()
}

fn refused(text: &str, parts: &Value) -> (Code, String) {
    let error = made(text.as_bytes(), parts).unwrap_err();
    (error.code, error.message)
}

const TEXT: &str = "ένα\nδύο\nτρία\nτέσσερα\nπέντε\n";

#[test]
fn lines_are_replaced_put_in_and_taken_out_in_one_edit() {
    let at = |line| anchor(TEXT.as_bytes(), line);
    let done = made(
        TEXT.as_bytes(),
        &json!([
            {"op": "insert_before", "at": "end", "text": "έξι\n"},
            {"op": "replace", "from": at(2), "to": at(3), "text": "2\n2½\n3"},
            {"op": "insert_after", "at": "start", "text": "μηδέν"},
            {"op": "delete", "from": at(5)},
        ]),
    )
    .unwrap();
    let new = "μηδέν\nένα\n2\n2½\n3\nτέσσερα\nέξι\n";
    assert_eq!(String::from_utf8(done.bytes.clone()).unwrap(), new);
    assert_eq!((done.added, done.removed), (5, 3));
    assert_eq!(done.sha256, digest(new.as_bytes()));
    assert!(done.remarks.is_empty());
    assert_eq!(
        done.diff,
        "@@ -1,5 +1,7 @@\n+μηδέν\n ένα\n-δύο\n-τρία\n+2\n+2½\n+3\n τέσσερα\n-πέντε\n+έξι\n"
    );
    // The names in the answer are the ones that a new look gives, so nobody has to read the file again.
    let fresh = read(&done.bytes, 1, 100).unwrap();
    assert_eq!(done.near, fresh.lines);
    let next = json!([{"op": "delete", "from": done.near[0].anchor}]);
    apply(&done.bytes, &done.sha256, &edits(&next)).unwrap();
}

#[test]
fn a_file_that_was_changed_meanwhile_is_left_alone() {
    let (first, last) = (anchor(TEXT.as_bytes(), 1), anchor(TEXT.as_bytes(), 5));
    let parts =
        json!([{"op": "replace", "from": first, "text": "1"}, {"op": "delete", "from": last}]);
    let now = TEXT.replace("ένα", "άλλο");
    let error = apply(now.as_bytes(), &digest(TEXT.as_bytes()), &edits(&parts)).unwrap_err();
    assert_eq!(error.code, Code::StaleBase);
    assert!(
        error
            .message
            .contains("1 of the 2 named lines are still there"),
        "{error}"
    );
}

#[test]
fn one_part_that_does_not_fit_refuses_all_of_them() {
    let good = anchor(TEXT.as_bytes(), 1);
    let (code, message) = refused(
        TEXT,
        &json!([{"op": "delete", "from": good}, {"op": "delete", "from": "0000"}]),
    );
    assert_eq!(code, Code::StaleAnchor);
    assert!(message.starts_with("part 2 of 2: "), "{message}");
}

#[test]
fn two_parts_for_the_same_lines_are_refused_and_neighbours_are_not() {
    let at = |line| anchor(TEXT.as_bytes(), line);
    for parts in [
        json!([{"op": "replace", "from": at(2), "to": at(4), "text": "x"}, {"op": "delete", "from": at(3)}]),
        json!([{"op": "insert_after", "at": at(3), "text": "x"}, {"op": "delete", "from": at(2), "to": at(4)}]),
        json!([{"op": "delete", "from": at(2)}, {"op": "replace_text", "old": "δύο", "new": "2"}]),
    ] {
        assert_eq!(refused(TEXT, &parts).0, Code::Overlap, "{parts}");
    }
    let parts = json!([
        {"op": "insert_before", "at": at(3), "text": "β"}, {"op": "insert_after", "at": at(2), "text": "γ"},
        {"op": "delete", "from": at(3)}, {"op": "replace", "from": at(2), "text": "2"},
    ]);
    assert_eq!(after(TEXT, &parts), "ένα\n2\nβ\nγ\nτέσσερα\nπέντε\n");
}

#[test]
fn endings_the_mark_at_the_start_and_the_last_newline_stay() {
    let text = "\u{feff}a\r\nb\r\nc\n\nd";
    let at = |line| anchor(text.as_bytes(), line);
    let done = after(
        text,
        &json!([
            {"op": "insert_after", "at": at(1), "text": "x\ny\n"},
            {"op": "replace", "from": at(3), "text": "C\r\nC2"},
            {"op": "insert_before", "at": "end", "text": "e"},
        ]),
    );
    assert_eq!(done, "\u{feff}a\r\nx\r\ny\r\nb\r\nC\nC2\r\n\nd\ne");
    assert_eq!(
        after(
            "a\nb",
            &json!([{"op": "delete", "from": anchor(b"a\nb", 2)}])
        ),
        "a"
    );
    assert_eq!(
        after(
            "",
            &json!([{"op": "insert_after", "at": "start", "text": "νέο"}])
        ),
        "νέο\n"
    );
    let only = json!([{"op": "delete", "from": anchor("μία\n".as_bytes(), 1)}]);
    assert_eq!(after("μία\n", &only), "");
    let blank = json!([{"op": "insert_after", "at": "start", "text": "\n"}]);
    assert_eq!(after("a\n", &blank), "\na\n");
}

#[test]
fn old_text_has_to_stand_there_exactly_so_often() {
    let text = "let α = f(1);\nlet β = f(1);\n  f(2)\n";
    let one = |old: &str, new: &str| json!([{"op": "replace_text", "old": old, "new": new}]);
    assert_eq!(
        after(text, &one("β = f(1)", "β = g(1)")),
        "let α = f(1);\nlet β = g(1);\n  f(2)\n"
    );
    assert_eq!(
        after(text, &one(";\nlet β", ";\n\nlet γ")),
        "let α = f(1);\n\nlet γ = f(1);\n  f(2)\n"
    );
    assert_eq!(
        after(text, &one("let β = f(1);\n", "")),
        "let α = f(1);\n  f(2)\n"
    );
    assert_eq!(
        after(text, &one("  f(2)\n", "")),
        "let α = f(1);\nlet β = f(1);\n"
    );
    assert_eq!(
        after(text, &one("f(2)\n", "f(2)\nend\n")),
        "let α = f(1);\nlet β = f(1);\n  f(2)\nend\n"
    );
    let (code, message) = refused(text, &one("f(1)", "g(1)"));
    assert_eq!(code, Code::NoMatch);
    assert!(
        message.contains("2 times (lines 1, 2) and not 1"),
        "{message}"
    );
    let all = json!([{"op": "replace_text", "old": "f(", "new": "g(", "times": 3}]);
    assert_eq!(after(text, &all), "let α = g(1);\nlet β = g(1);\n  g(2)\n");
    let twice = json!([{"op": "replace_text", "old": "a", "new": "bb", "times": 3}]);
    assert_eq!(after("aa\na\n", &twice), "bbbb\nbb\n");
    for (old, part) in [
        ("f(3)", "is not in the file"),
        ("let β  = f(1);", "with other spaces or line breaks"),
        (
            "let α = f(1);\nlet γ = f(1);",
            "Its first line stands at line 1",
        ),
    ] {
        let (code, message) = refused(text, &one(old, "x"));
        assert_eq!(code, Code::NoMatch, "{old}");
        assert!(message.contains(part), "{old}: {message}");
    }
    for (old, new) in [("", "x"), ("f(1)", "f(1)")] {
        assert_eq!(refused(text, &one(old, new)).0, Code::Invalid);
    }
    let overlap = json!([{"op": "replace_text", "old": "aa", "new": "b", "times": 2}]);
    assert_eq!(refused("aaa\n", &overlap).0, Code::Overlap);
}

#[test]
fn old_text_with_newlines_fits_a_file_of_windows() {
    let text = "a\r\nb\r\nc\r\n";
    let parts = json!([{"op": "replace_text", "old": "a\nb", "new": "a\nx\nb"}]);
    assert_eq!(after(text, &parts), "a\r\nx\r\nb\r\nc\r\n");
}

#[test]
fn a_patch_fits_exactly_or_at_one_other_place_and_says_so() {
    let text = "1\n2\n3\n4\n5\n6\n7\n8\n";
    let patch = |patch: &str| json!([{"op": "patch", "patch": patch}]);
    let whole = "--- a/αρχείο\n+++ b/αρχείο\n@@ -2,3 +2,3 @@ fn x\n 2\n-3\n+τρία\n 4\n@@ -7,2 +7,3 @@\n 7\n+7½\n 8\n";
    let done = made(text.as_bytes(), &patch(whole)).unwrap();
    assert_eq!(
        String::from_utf8(done.bytes).unwrap(),
        "1\n2\nτρία\n4\n5\n6\n7\n7½\n8\n"
    );
    assert!(done.remarks.is_empty());
    // The numbers of lines in the header are wrong, as models often write them. The lines themselves count.
    let moved = made(text.as_bytes(), &patch("@@ -1,9 +1,9 @@\n 5\n-6\n")).unwrap();
    assert_eq!(
        String::from_utf8(moved.bytes).unwrap(),
        "1\n2\n3\n4\n5\n7\n8\n"
    );
    assert_eq!(moved.remarks.len(), 1);
    assert!(
        moved.remarks[0].contains("names line 1 and was used at line 5"),
        "{:?}",
        moved.remarks
    );
    assert_eq!(after("", &patch("@@ -0,0 +1,2 @@\n+a\n+b\n")), "a\nb\n");
    assert_eq!(
        after(text, &patch("@@ -8,0 +9 @@\n+9\n")),
        format!("{text}9\n")
    );
    for (wrong, code, part) in [
        (
            "@@ -2,1 +2,1 @@\n-δύο\n+2\n",
            Code::NoMatch,
            "hunk 1 are not in the file",
        ),
        ("@@ -9,0 +9 @@\n+x\n", Code::NoMatch, "the file has 8"),
        ("nothing\n", Code::Invalid, "no hunk"),
        ("@@ wrong @@\n+x\n", Code::Invalid, "no hunk header"),
        ("@@ -1 +1 @@\n1\n", Code::Invalid, "begins with none of"),
        ("@@ -1 +1 @@\n 1\n", Code::Invalid, "changes nothing"),
        (
            "--- a\n+++ b\n@@ -1 +1 @@\n-1\n+x\ndiff --git c d\n",
            Code::Invalid,
            "one file",
        ),
    ] {
        let (got, message) = refused(text, &patch(wrong));
        assert_eq!(got, code, "{wrong}");
        assert!(message.contains(part), "{wrong}: {message}");
    }
    let (code, message) = refused("a\nb\na\nb\nc\n", &patch("@@ -5 +5 @@\n-a\n+x\n"));
    assert_eq!(code, Code::NoMatch);
    assert!(message.contains("at 2 other places"), "{message}");
}

#[test]
fn a_patch_may_take_or_give_the_last_newline() {
    let patch = |patch: &str| json!([{"op": "patch", "patch": patch}]);
    let give = "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n";
    assert_eq!(after("a", &patch(give)), "a\n");
    let take = "@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n";
    assert_eq!(after("a\n", &patch(take)), "b");
    let not_there = "@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n";
    assert_eq!(refused("a\nc\n", &patch(not_there)).0, Code::Invalid);
}

#[test]
fn what_is_no_text_or_cannot_keep_the_new_text_is_refused() {
    let greek_of_windows = b"\xe1\xe2\n# x\n";
    let parts = |new: &str| json!([{"op": "replace_text", "old": "# x", "new": new}]);
    let done = made(greek_of_windows, &parts("# y")).unwrap();
    assert_eq!(done.bytes, b"\xe1\xe2\n# y\n");
    let error = made(greek_of_windows, &parts("# ψ")).unwrap_err();
    assert_eq!(error.code, Code::Encoding);
    assert_eq!(
        made(b"a\0b\n", &parts("y")).unwrap_err().code,
        Code::Encoding
    );
    assert_eq!(read(b"a\0b\n", 1, 1).unwrap_err().code, Code::Encoding);
    assert!(!read(greek_of_windows, 1, 1).unwrap().is_utf8);
}

#[test]
fn an_edit_that_says_nothing_or_too_much_is_refused() {
    let at = |line| anchor(TEXT.as_bytes(), line);
    for parts in [
        json!([]),
        json!([{"op": "replace", "from": at(1), "text": ""}]),
        json!([{"op": "insert_after", "at": at(1), "text": ""}]),
        json!([{"op": "replace", "from": at(3), "to": at(2), "text": "x"}]),
        json!([{"op": "replace", "from": at(1), "text": "ένα"}]),
        json!([{"op": "insert_after", "at": "end", "text": "x"}]),
    ] {
        assert_eq!(refused(TEXT, &parts).0, Code::Invalid, "{parts}");
    }
    for wrong in [
        json!([{"op": "replace", "from": "abcd", "text": "x", "force": true}]),
        json!([{"op": "rewrite", "text": "x"}]),
    ] {
        assert!(serde_json::from_value::<Vec<Edit>>(wrong).is_err());
    }
}

#[test]
fn reading_gives_a_range_and_says_how_long_the_file_is() {
    let lines = read(TEXT.as_bytes(), 2, 2).unwrap();
    assert_eq!((lines.count, lines.is_utf8), (5, true));
    let texts: Vec<_> = lines
        .lines
        .iter()
        .map(|line| (line.line, line.text.as_str()))
        .collect();
    assert_eq!(texts, [(2, "δύο"), (3, "τρία")]);
    assert_eq!(lines.sha256, digest(TEXT.as_bytes()));
    for (first, most, count) in [(0, 1, 1), (5, 9, 1), (6, 9, 0), (1, 0, 0)] {
        assert_eq!(
            read(TEXT.as_bytes(), first, most).unwrap().lines.len(),
            count,
            "{first} {most}"
        );
    }
}

#[test]
fn a_long_diff_and_a_long_line_are_cut() {
    let text: String = (0..500).map(|line| format!("{line}\n")).collect();
    let (first, last) = (anchor(text.as_bytes(), 1), anchor(text.as_bytes(), 500));
    let long = "ψ".repeat(5000);
    let done = made(
        text.as_bytes(),
        &json!([{"op": "replace", "from": first, "to": last, "text": long}]),
    )
    .unwrap();
    assert!(
        done.diff.ends_with("… 302 more lines\n"),
        "{}",
        &done.diff[done.diff.len() - 60..]
    );
    assert_eq!((done.added, done.removed), (1, 500));
    let done = made(
        text.as_bytes(),
        &json!([{"op": "insert_after", "at": "start", "text": long}]),
    )
    .unwrap();
    assert!(done.diff.len() < 1000);
}

#[test]
fn a_patch_that_is_wrong_about_the_end_of_the_file_is_refused() {
    let patch = |patch: &str| json!([{"op": "patch", "patch": patch}]);
    // The file ends with a newline, and nobody asked to take it away.
    let kept = "@@ -1,2 +1,2 @@\n-a\n+x\n b\n\\ No newline at end of file\n";
    let (code, message) = refused("a\nb\n", &patch(kept));
    assert_eq!(code, Code::NoMatch);
    assert!(message.contains("ends with a newline"), "{message}");
    assert_eq!(after("a\nb", &patch(kept)), "x\nb");
    let old = "@@ -1,2 +1 @@\n a\n-b\n\\ No newline at end of file\n";
    assert_eq!(refused("a\nb\n", &patch(old)).0, Code::NoMatch);
    assert_eq!(after("a\nb", &patch(old)), "a\n");
}

#[test]
fn a_patch_with_an_absurd_line_number_is_used_where_it_fits_or_refused() {
    let patch = |patch: &str| json!([{"op": "patch", "patch": patch}]);
    let far = "@@ -18446744073709551615,2 +1,2 @@\n a\n-b\n+c\n";
    assert_eq!(after("a\nb\n", &patch(far)), "a\nc\n");
    let far = "@@ -18446744073709551615,0 +1 @@\n+c\n";
    assert_eq!(refused("a\nb\n", &patch(far)).0, Code::NoMatch);
}

/// In a file with both endings a line that only stands at the edge of an edit keeps its own.
#[test]
fn a_line_that_an_edit_repeats_as_it_was_keeps_its_ending() {
    let text = "a\nx\ny\r\nz\n";
    let old = json!([{"op": "replace_text", "old": "x\ny", "new": "x\nq\ny"}]);
    assert_eq!(after(text, &old), "a\nx\nq\ny\r\nz\n");
    let (from, to) = (anchor(text.as_bytes(), 2), anchor(text.as_bytes(), 3));
    let lines = json!([{"op": "replace", "from": from, "to": to, "text": "q\nx\ny"}]);
    let done = made(text.as_bytes(), &lines).unwrap();
    assert_eq!(String::from_utf8(done.bytes).unwrap(), "a\nq\nx\ny\r\nz\n");
    assert_eq!((done.added, done.removed), (1, 0));
}
