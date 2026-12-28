//! The window itself, from its start to a page that is signed in, with the real `web` and a real kernel. Nobody sees it, and it takes no
//! focus (`--check`, docs/guides/DESKTOP.md).
#[path = "../../core/tests/support/mod.rs"]
mod support;

use desktop_core::lock;
use desktop_core::pages::PAGE;
use desktop_core::program::ENV_NAME;
use serde_json::Value;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Instant;
use support::{Desk, KEEPS_NO_CODE, desk, node, repo_root};

/// The command as a person has it: a program that needs no words before its own. `change` is a word for `sed` that changes its answers.
fn program(desk: &Desk, change: Option<&str>) -> PathBuf {
    let file = desk.person().join("program");
    let (node, bin) = (node(), repo_root().join("packages/cli/src/bin.ts"));
    let command = format!("'{}' '{}' \"$@\"", node.display(), bin.display());
    let text = match change {
        None => format!("#!/bin/sh\nexec {command}\n"),
        Some(change) => format!("#!/bin/sh\n{command} | /usr/bin/sed -l '{change}'\n"),
    };
    fs::write(&file, text).expect("the program");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).expect("its mode");
    file
}

fn shell(home: &Path, person: &Path, program: Option<&Path>, args: &[&str]) -> Output {
    let mut shell = Command::new(env!("CARGO_BIN_EXE_desktop-shell"));
    shell
        .args(args)
        .env("APP_HOME", home)
        .env("HOME", person)
        .env("CFFIXED_USER_HOME", person)
        .env(KEEPS_NO_CODE, "1")
        .env_remove(ENV_NAME)
        .stdin(Stdio::null());
    if let Some(program) = program {
        shell.env(ENV_NAME, program);
    }
    shell.output().expect("the shell runs")
}

fn read(file: &Path) -> Value {
    let text = fs::read_to_string(file).expect("what was found");
    serde_json::from_str(&text).expect("one object")
}

#[test]
fn the_window_signs_in_by_itself_refuses_every_call_and_leaves_nothing_behind() {
    let desk = desk();
    let (file, program) = (desk.person().join("found.json"), program(&desk, None));
    let begun = Instant::now();
    let out = shell(
        &desk.home,
        desk.person(),
        Some(&program),
        &["--check", file.to_str().expect("a path")],
    );
    let found = read(&file);
    println!("{found:#}");
    assert!(begun.elapsed().as_secs() < 70, "it ends by itself");
    assert_eq!(
        found["is_good"],
        true,
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(found["was_seen"], false);
    // A link to a conversation, which any page can call, does not load the page again: what somebody has typed in it stays.
    assert_eq!(found["link_keeps_the_page"], true);
    assert_eq!(found["calls_refused"], found["calls_tried"]);
    // A link to outside asks, one address at a time; every other place is refused without a question.
    assert_eq!(
        found["asked_about"],
        serde_json::json!(["https://example.org/a?b", "https://example.com/new"])
    );
    // Neither a request, a frame, a form, a file nor a window of the page reaches another program of this computer.
    assert_eq!(found["neighbours_heard"], serde_json::json!({}));
    // The studio draws the content of others in a frame of its own origin. Its address works once, and the frame has used it up.
    assert_eq!(found["preview"], serde_json::json!([404, 200]));
    let after = &found["after_the_end"];
    assert_eq!(after["web_ended_with"], 0);
    assert_eq!(after["place"], PAGE);
    assert_eq!(
        after["port_heard"],
        serde_json::json!([]),
        "the port belongs to somebody else now"
    );
    assert!(desk.has_kernel(), "the kernel goes on without the window");
}

/// The page has a title before anybody is signed in, and that title is no sign-in.
#[test]
fn a_page_whose_code_is_wrong_is_not_good() {
    let desk = desk();
    let file = desk.person().join("found.json");
    let program = program(&desk, Some(r#"2s/"code":"[^"]*"/"code":"ZZZZ-ZZZZ"/"#));
    let args = ["--check", file.to_str().expect("a path")];
    let out = shell(&desk.home, desk.person(), Some(&program), &args);
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(read(&file)["why"], "the page was not signed in");
}

#[test]
fn without_a_program_it_says_so_and_starts_nothing() {
    let desk = desk();
    let file = desk.person().join("found.json");
    let args = ["--check", file.to_str().expect("a path")];
    let out = shell(&desk.home, desk.person(), None, &args);
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(read(&file)["why"], "NoProgram");
}

#[test]
fn a_second_start_asks_the_first_one_to_show_itself_and_ends() {
    let desk = desk();
    let _first = lock::take(&desk.home).expect("the first window");
    let out = shell(&desk.home, desk.person(), None, &[]);
    assert_eq!(out.status.code(), Some(0));
    assert!(lock::was_asked_to_show(&desk.home));
}

/// Whoever checks wants to see nothing, and the window of the person stays where it is.
#[test]
fn a_check_beside_an_open_window_leaves_it_alone() {
    let desk = desk();
    let _first = lock::take(&desk.home).expect("the first window");
    let file = desk.person().join("found.json");
    let args = ["--check", file.to_str().expect("a path")];
    let out = shell(&desk.home, desk.person(), None, &args);
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(read(&file)["why"], "another window has this home");
    assert!(!lock::was_asked_to_show(&desk.home));
}

/// `--check` waits for a title that is not one of the sign-in page. They are the words of the page, so they are held together here.
#[test]
fn the_titles_of_the_sign_in_page_are_those_that_the_check_knows() {
    let source = include_str!("../src/check.rs");
    for (file, title) in [("en.ts", "Sign in"), ("el.ts", "Σύνδεση")] {
        let words = fs::read_to_string(repo_root().join("apps/web/src/words").join(file))
            .expect("the words");
        let at = words
            .find("signIn: {")
            .expect("the words of the sign-in page");
        assert!(
            words[at..]
                .trim_start_matches("signIn: {")
                .trim_start()
                .starts_with(&format!("title: \"{title}\""))
        );
        assert!(source.contains(&format!("\"{title} ·\"")));
    }
}
