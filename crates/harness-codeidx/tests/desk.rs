//! The program `harness-code` as the kernel talks with it.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::Desk;
use serde_json::{Value, json};
use std::io::Write as _;
use std::process::{Command, Stdio};

const CODE: &str = "def αριθμός():\n    return 1\n\n\ndef twice():\n    return αριθμός() * 2\n";

fn project() -> Project {
    Project::of(&[
        ("src/a.py", CODE),
        (
            "tests/test_a.py",
            "from src.a import twice\n\n\ndef test_twice():\n    assert twice() == 2\n",
        ),
    ])
}

fn ask(desk: &mut Desk, question: &Value) -> Value {
    let answer = desk.answer(question.to_string().as_bytes());
    answer
        .get("ok")
        .unwrap_or_else(|| panic!("{answer}"))
        .clone()
}

fn refused(desk: &mut Desk, question: &Value) -> String {
    let answer = desk.answer(question.to_string().as_bytes());
    answer["error"]["code"]
        .as_str()
        .unwrap_or_else(|| panic!("{answer}"))
        .to_owned()
}

/// What whoever writes the file does with the answer.
fn put_together(before: &str, made: &Value) -> String {
    let number = |name: &str| usize::try_from(made[name].as_u64().unwrap()).unwrap();
    let hex = made["insert_hex"].as_str().unwrap();
    let new: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    let mut bytes = before.as_bytes().to_vec();
    bytes.splice(number("at")..number("at") + number("remove"), new);
    String::from_utf8(bytes).unwrap()
}

#[test]
fn an_edit_by_anchors_comes_back_as_the_piece_that_changes() {
    let project = project();
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    let read = ask(
        &mut desk,
        &json!({"op": "lines", "path": "src/a.py", "from": 1, "count": 100}),
    );
    assert_eq!(
        (&read["count"], &read["lines"][0]["text"]),
        (&json!(6), &json!("def αριθμός():"))
    );
    let anchor = |line: usize| read["lines"][line - 1]["anchor"].clone();
    let edit = |edits: Value| json!({"op": "edit", "path": "src/a.py", "base_sha256": read["sha256"], "edits": edits});
    let made = ask(
        &mut desk,
        &edit(json!([
            {"op": "replace", "from": anchor(2), "text": "    return 21"},
            {"op": "insert_after", "at": anchor(6), "text": "\n\nΤΕΛΟΣ = True"},
        ])),
    );
    let after = put_together(CODE, &made);
    assert_eq!(
        after,
        CODE.replace("return 1", "return 21") + "\n\nΤΕΛΟΣ = True\n"
    );
    assert_eq!(
        made["after_sha256"],
        json!(harness_edit::digest(after.as_bytes()))
    );
    assert_eq!((&made["added"], &made["removed"]), (&json!(4), &json!(1)));
    // Nothing was written, and a wrong anchor or another version is refused.
    assert_eq!(
        std::fs::read_to_string(project.root().join("src/a.py")).unwrap(),
        CODE
    );
    assert_eq!(
        refused(&mut desk, &edit(json!([{"op": "delete", "from": "zzzz"}]))),
        "ERR_STALE_ANCHOR"
    );
    let edits = json!([{"op": "delete", "from": anchor(1)}]);
    project.write("src/a.py", "other = 1\n");
    assert_eq!(refused(&mut desk, &edit(edits)), "ERR_STALE_BASE");
}

#[test]
fn a_piece_is_right_wherever_the_file_changes() {
    let project = project();
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    for (before, old, new) in [
        ("aaaa\n", "aaaa", "aaaaaa"),
        ("aaaaaa\n", "aaaaaa", "aa"),
        ("α\nβ\n", "β", ""),
        ("x", "x", "y"),
        ("ab ab\n", " ab", ""),
        ("ένα\r\nδύο\r\n", "δύο", "δυο"),
        ("k = 1\nk = 12\n", "k = 1\n", ""),
        ("k = 12\n", "k = 12", "k = 1\nk = 12"),
        ("k = 12\nend", "end", "end\nk = 12"),
    ] {
        project.write("src/b.txt", before);
        let base = harness_edit::digest(before.as_bytes());
        let edits = json!([{"op": "replace_text", "old": old, "new": new}]);
        let made = ask(
            &mut desk,
            &json!({"op": "edit", "path": "src/b.txt", "base_sha256": base, "edits": edits}),
        );
        assert_eq!(
            put_together(before, &made),
            before.replacen(old, new, 1),
            "{before:?}"
        );
        // It has whole lines. In the middle of one it would say how many letters a guess has right, or begin inside a secret.
        let number = |name: &str| usize::try_from(made[name].as_u64().unwrap()).unwrap();
        let (at, end) = (number("at"), number("at") + number("remove"));
        for edge in [at, end] {
            let is_edge = edge == before.len() || before[..edge].ends_with('\n') || edge == 0;
            assert!(is_edge, "{before:?}: {made}");
        }
    }
}

#[test]
fn each_question_sees_the_project_as_it_is_now() {
    let project = project();
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    let impact = json!({"op": "impact", "symbols": ["αριθμός"], "hops": 2});
    let found = ask(&mut desk, &impact);
    assert_eq!(found["callers"][0]["symbol"], json!("twice"));
    assert_eq!(
        (&found["tests"][0]["path"], &found["tests"][0]["hop"]),
        (&json!("tests/test_a.py"), &json!(2))
    );
    assert_eq!(found["is_complete"], json!(true));
    project.write(
        "src/c.py",
        "from src.a import αριθμός\n\n\ndef third():\n    return αριθμός()\n",
    );
    assert_eq!(
        ask(&mut desk, &impact)["callers"].as_array().unwrap().len(),
        2
    );
    let state = ask(&mut desk, &json!({"op": "graph"}));
    assert_eq!(
        (&state["files"], &state["read"].as_u64().unwrap().min(1)),
        (&json!(3), &1)
    );
    project.write("src/d.py", "def broken(:\n");
    let found = ask(&mut desk, &impact);
    assert_eq!(
        (&found["is_complete"], &found["gaps"][0]["path"]),
        (&json!(false), &json!("src/d.py"))
    );
    let found = ask(
        &mut desk,
        &json!({"op": "search", "text": "TWI", "limit": 5}),
    );
    assert_eq!(
        found["found"][0],
        json!({"path": "src/a.py", "symbol": "twice", "kind": "function", "line": 5})
    );
    // Whoever finds nothing has to know which files were looked at.
    let endings = found["reads"].as_array().unwrap();
    assert!(endings.contains(&json!("py")) && endings.contains(&json!("tsx")));
}

#[test]
fn who_used_what_an_edit_took_away_is_still_known() {
    let project = project();
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    // The function has another name now, and nobody has told those who use it.
    project.write("src/a.py", &CODE.replace("twice", "double"));
    let impact = |more: Value| {
        let mut question = json!({"op": "impact", "paths": ["src/a.py"], "hops": 1});
        question
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        question
    };
    let now = impact(json!({}));
    let tests = |found: &Value| found["tests"].as_array().unwrap().len();
    assert_eq!(tests(&ask(&mut desk, &now)), 0);
    let before = impact(json!({"before": [{"path": "src/a.py", "text": CODE}]}));
    let found = ask(&mut desk, &before);
    assert_eq!(found["tests"][0]["path"], json!("tests/test_a.py"));
    assert_eq!(found["asked"][1]["symbol"], json!("twice"));
    // The next question is about the project as it is.
    assert_eq!(tests(&ask(&mut desk, &now)), 0);
    // So is one about a file that is gone.
    std::fs::remove_file(project.root().join("src/a.py")).unwrap();
    assert_eq!(tests(&ask(&mut desk, &before)), 1);
    assert_eq!(refused(&mut desk, &now), "ERR_CODE_UNKNOWN");
}

/// The text of an earlier time comes with the question and not from the disk, so nothing else has looked at its size.
#[test]
fn an_earlier_text_that_is_too_large_is_not_read_and_the_answer_says_so() {
    let project = project();
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    let mut ask_with = |filler: usize| {
        let text = format!("{CODE}# {}\n", "ά".repeat(filler / 2));
        let before = json!([{"path": "src/a.py", "text": text}]);
        let question = json!({"op": "impact", "paths": ["src/a.py"], "hops": 1, "before": before});
        let found = ask(&mut desk, &question);
        let is_too_large = found["gaps"].to_string().contains("too_large");
        (
            found["tests"].as_array().unwrap().len(),
            is_too_large,
            found["is_complete"].clone(),
        )
    };
    assert_eq!(ask_with(1 << 19), (1, false, json!(true)));
    assert_eq!(ask_with(1 << 20), (0, true, json!(false)));
    // The next question is about the file as it is.
    assert_eq!(ask_with(0), (1, false, json!(true)));
}

#[test]
fn wrong_questions_are_refused_and_the_next_one_is_answered() {
    let project = project();
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    std::os::unix::fs::symlink("/etc/hosts", project.root().join("link.py")).unwrap();
    for path in [
        "../x",
        "/etc/hosts",
        "",
        "src",
        "src/none.py",
        "link.py",
        "./src/a.py/..",
    ] {
        let question = json!({"op": "lines", "path": path, "from": 1, "count": 1});
        assert_eq!(refused(&mut desk, &question), "ERR_EDIT_IO", "{path}");
    }
    let big = "x\n".repeat((4 << 20) + 1);
    project.write("big.txt", &big);
    project.write("binary.bin", "a\0b");
    for (path, code) in [
        ("big.txt", "ERR_EDIT_TOO_LARGE"),
        ("binary.bin", "ERR_EDIT_ENCODING"),
    ] {
        let question = json!({"op": "lines", "path": path, "from": 1, "count": 1});
        assert_eq!(refused(&mut desk, &question), code);
    }
    for question in [
        json!({"op": "impact", "symbols": ["twice"], "hops": 3}),
        json!({"op": "write"}),
        json!({"op": "graph", "x": 1}),
        json!([]),
    ] {
        assert_eq!(
            refused(&mut desk, &question),
            "ERR_CODE_QUESTION",
            "{question}"
        );
    }
    assert_eq!(
        refused(
            &mut desk,
            &json!({"op": "impact", "symbols": ["nobody"], "hops": 1})
        ),
        "ERR_CODE_UNKNOWN"
    );
    assert_eq!(ask(&mut desk, &json!({"op": "graph"}))["files"], json!(2));
}

#[test]
fn a_file_in_a_language_that_nobody_reads_is_named_as_such() {
    let project = project();
    project.write("main.zig", "pub fn main() void {}\n");
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    let mut said = |path: &str| {
        let question = json!({"op": "impact", "paths": [path], "hops": 1});
        let answer = desk.answer(question.to_string().as_bytes());
        let is_unread = path == "main.zig";
        let code = ["ERR_CODE_UNKNOWN", "ERR_CODE_LANGUAGE"][usize::from(is_unread)];
        assert_eq!(answer["error"]["code"], code);
        answer["error"]["message"].as_str().unwrap().to_owned()
    };
    let text = said("main.zig");
    assert!(
        text.starts_with("main.zig is in no language that the index reads. It reads py, pyi, ts,"),
        "{text}"
    );
    assert!(text.contains(", rs"), "{text}");
    // One that is not there, or stands outside of the project, is only unknown.
    for path in ["gone.zig", "../main.zig", "gone.py"] {
        assert!(said(path).starts_with("the index has nothing of this name"));
    }
}

#[test]
fn the_program_answers_line_by_line_until_its_input_ends() {
    let project = project();
    let mut program = Command::new(env!("CARGO_BIN_EXE_harness-code"))
        .arg(project.root())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    program
        .stdin
        .take()
        .unwrap()
        .write_all(b"{\"op\":\"graph\"}\nnonsense\n")
        .unwrap();
    let done = program.wait_with_output().unwrap();
    assert!(done.status.success());
    let lines: Vec<Value> = String::from_utf8(done.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!((lines.len(), &lines[0]["ok"]["files"]), (2, &json!(2)));
    assert_eq!(lines[1]["error"]["code"], json!("ERR_CODE_QUESTION"));
    let done = Command::new(env!("CARGO_BIN_EXE_harness-code"))
        .output()
        .unwrap();
    assert_eq!(done.status.code(), Some(2));
}

#[test]
fn it_says_which_files_have_changed_since_the_last_question() {
    let project = project();
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    let first = ask(&mut desk, &json!({"op": "changes"}));
    assert_eq!(first["is_known"], json!(false));
    let since = |mark: &Value| json!({"op": "changes", "since": mark});
    let second = ask(&mut desk, &since(&first["mark"]));
    assert_eq!(
        (&second["is_known"], &second["files"]),
        (&json!(true), &json!([]))
    );

    std::fs::write(project.root().join("src/a.py"), "def one():\n    pass\n").unwrap();
    std::fs::write(project.root().join("src/νέο.go"), "package x\n").unwrap();
    std::fs::remove_file(project.root().join("tests/test_a.py")).unwrap();
    let expected = json!([
        {"path": "src/a.py", "fate": "changed"},
        {"path": "src/νέο.go", "fate": "new"},
        {"path": "tests/test_a.py", "fate": "gone"},
    ]);
    let third = ask(&mut desk, &since(&second["mark"]));
    assert_eq!(third["files"], expected);
    // Two that ask do not take anything away from each other.
    assert_eq!(ask(&mut desk, &since(&first["mark"]))["files"], expected);
    assert_eq!(ask(&mut desk, &since(&third["mark"]))["files"], json!([]));

    // A file that comes back is new.
    std::fs::write(project.root().join("tests/test_a.py"), "x = 1\n").unwrap();
    let back = ask(&mut desk, &since(&third["mark"]));
    assert_eq!(
        back["files"],
        json!([{"path": "tests/test_a.py", "fate": "new"}])
    );

    // The mark of another program, of the future, or no mark at all: nothing is known.
    let mut other = Desk::new(project.root().canonicalize().unwrap());
    for mark in [back["mark"].clone(), json!("x"), json!("")] {
        assert_eq!(
            ask(&mut other, &since(&mark))["is_known"],
            json!(false),
            "{mark}"
        );
    }
    for number in 0..501 {
        std::fs::write(project.root().join(format!("src/f{number}.txt")), "x").unwrap();
    }
    let many = ask(&mut desk, &since(&back["mark"]));
    assert_eq!(
        (&many["is_known"], &many["files"]),
        (&json!(false), &json!([]))
    );
    let calm = ask(&mut desk, &since(&many["mark"]));
    assert_eq!(
        (&calm["is_known"], &calm["files"]),
        (&json!(true), &json!([]))
    );
}

/// Tools that unpack or copy files give them their old times back. Such a file can also have the same size.
#[test]
fn a_change_that_hides_behind_the_old_size_and_time_is_seen() {
    let project = project();
    let path = project.root().join("src/a.py");
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
    let put = |text: &str| {
        std::fs::write(&path, text).unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(old).unwrap();
    };
    put("def one(): ...\n");
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    let first = ask(&mut desk, &json!({"op": "changes"}));
    let search = json!({"op": "search", "text": "two", "limit": 5});
    assert_eq!(ask(&mut desk, &search)["found"], json!([]));
    put("def two(): ...\n");
    let changed = ask(&mut desk, &json!({"op": "changes", "since": first["mark"]}));
    assert_eq!(
        changed["files"],
        json!([{"path": "src/a.py", "fate": "changed"}])
    );
    assert_eq!(ask(&mut desk, &search)["found"][0]["symbol"], "two");
}

/// The kernel gives an answer on one line of 4 MiB at most, and ends a program that says far more.
#[test]
fn an_answer_is_never_longer_than_a_line_may_be() {
    let project = project();
    // Six letters stand in JSON for each of these signs.
    let wide = "\u{1}".repeat(200_000);
    project.write(
        "wide.txt",
        &format!("{}end\n", format!("{wide}\n").repeat(5)),
    );
    project.write("one.txt", &"\u{1}".repeat(3 << 20));
    project.write("far.txt", &format!("a\n{}\nb\n", "x".repeat(3 << 20)));
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    let lines =
        |path: &str, from: usize| json!({"op": "lines", "path": path, "from": from, "count": 100});
    // As many lines as fit. Whoever wants the others asks for them from there on.
    let (mut from, mut shown) = (1, Vec::new());
    while shown.len() < 6 {
        let answer = desk.answer(lines("wide.txt", from).to_string().as_bytes());
        assert!(answer.to_string().len() < 4 << 20);
        let part = answer["ok"]["lines"].as_array().unwrap().clone();
        assert!(!part.is_empty());
        from += part.len();
        shown.extend(part);
    }
    assert_eq!((shown.len(), &shown[5]["text"]), (6, &json!("end")));
    assert_eq!(
        refused(&mut desk, &lines("one.txt", 1)),
        "ERR_EDIT_TOO_LARGE"
    );
    let read = ask(
        &mut desk,
        &json!({"op": "lines", "path": "far.txt", "from": 1, "count": 1}),
    );
    let last = ask(
        &mut desk,
        &json!({"op": "lines", "path": "far.txt", "from": 3, "count": 1}),
    );
    let anchor = |read: &Value| read["lines"][0]["anchor"].clone();
    let edits = json!([
        {"op": "replace", "from": anchor(&read), "text": "A"},
        {"op": "replace", "from": anchor(&last), "text": "B"},
    ]);
    let both =
        json!({"op": "edit", "path": "far.txt", "base_sha256": read["sha256"], "edits": edits});
    assert_eq!(refused(&mut desk, &both), "ERR_EDIT_TOO_LARGE");
}
