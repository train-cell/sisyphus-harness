//! The window itself, from its start to a page that is signed in, with the real `web` and a real kernel. Nobody sees it, and it takes no
//! focus (`--check`, docs/guides/DESKTOP.md).
#[path = "../../core/tests/support/mod.rs"]
mod support;

use desktop_core::lock;
use desktop_core::program::ENV_NAME;
use serde_json::Value;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Instant;
use support::{Desk, desk, node, repo_root};

/// The command as a person has it: a program that needs no words before its own.
fn program(desk: &Desk) -> PathBuf {
    let file = desk.person().join("program");
    let (node, bin) = (node(), repo_root().join("packages/cli/src/bin.ts"));
    let text = format!(
        "#!/bin/sh\nexec '{}' '{}' \"$@\"\n",
        node.display(),
        bin.display()
    );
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
    let (file, program) = (desk.person().join("found.json"), program(&desk));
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
    assert_eq!(found["calls_refused"], found["calls_tried"]);
    // A link to outside asks, one address at a time; every other place is refused without a question.
    assert_eq!(
        found["asked_about"],
        serde_json::json!(["https://example.org/a?b", "https://example.com/new"])
    );
    assert_eq!(found["web_ended_with"], 0);
    assert!(desk.has_kernel(), "the kernel goes on without the window");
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
