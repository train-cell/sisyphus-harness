//! What a command in a worktree reads of the git data beside it (plan, Appendix B): all that git needs for an answer, and nothing else that
//! lies in that folder. Each test makes its own repositories, and only the programs of the test look into them.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::jobs::{begun, output_of, wait_for_state};
use common::machine::{git, ok, run_in, start_calm, start_on_machine};
use common::sandbox::{RUN, approved, text_of, wish};
use common::{Client, Home};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

fn folder(home: &Home, name: &str) -> PathBuf {
    let folder = home.marker(name);
    std::fs::create_dir_all(&folder).unwrap();
    folder.canonicalize().unwrap()
}

/// A repository with one commit. Its files are what a command of a worktree finds there too.
fn repository(home: &Home, name: &str, files: &[(&str, &str)]) -> PathBuf {
    let main = folder(home, name);
    for (name, text) in files {
        std::fs::write(main.join(name), text).unwrap();
    }
    git(&main, &["init", "-q", "-b", "main"]);
    git(&main, &["add", "."]);
    git(&main, &["commit", "-q", "-m", "πρώτο"]);
    main
}

fn tree_of(main: &Path, tree: &Path, branch: &str) -> PathBuf {
    let words = [
        "worktree",
        "add",
        "-q",
        "-b",
        branch,
        tree.to_str().unwrap(),
    ];
    git(main, &words);
    tree.canonicalize().unwrap()
}

/// What a command of the run says, on both streams. The rules read its text, so what they would refuse stands in a file of the project.
fn says(home: &Home, system: &mut Client, id: &str, lease: i64, text: &str) -> String {
    let mut request = wish(id, lease, text);
    request["approval_id"] = approved(home, &format!("{id}-q"), lease, text);
    let answer = ok(system, "trust.run_sandboxed", request);
    text_of(system, &answer["stdout"]) + &text_of(system, &answer["stderr"])
}

const QUESTIONS: &str = "for words in 'log --format=%s' 'log --all --format=%s' 'status --short' 'branch -a' 'worktree list' 'stash list' \
'reflog' 'diff HEAD' 'show --stat HEAD' 'for-each-ref' 'rev-parse HEAD main side' 'blame a.txt' 'describe --all' 'cat-file -p HEAD^{tree}'; do\n\
git $words >answer 2>&1 && ! grep 'not permitted' answer || echo \"no answer: $words: $(cat answer)\"\ndone\necho asked\n";

#[test]
fn git_answers_all_that_only_reads_in_a_worktree_also_after_its_refs_were_packed() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let main = repository(&home, "κύριο", &[("a.txt", "ένα\n"), ("ask.sh", QUESTIONS)]);
    std::fs::write(main.join("a.txt"), "δύο\n").unwrap();
    git(&main, &["stash", "-q"]);
    let tree = tree_of(&main, &home.marker("δέντρο"), "side");
    let lease = run_in(&mut system, RUN, &tree, "accept_edits");
    assert_eq!(
        says(&home, &mut system, "loose", lease, "sh ask.sh"),
        "asked\n"
    );
    git(&main, &["pack-refs", "--all"]);
    git(&main, &["gc", "-q"]);
    // As a sparse checkout sets it: the main checkout has settings of its own beside the shared ones.
    git(&main, &["config", "extensions.worktreeConfig", "true"]);
    git(&main, &["config", "--worktree", "core.bare", "false"]);
    assert!(main.join(".git/config.worktree").exists());
    assert_eq!(
        says(&home, &mut system, "packed", lease, "sh ask.sh"),
        "asked\n"
    );
}

/// Refs are packed while a job works, for example by the person in the main checkout. `packed-refs` is a new file then.
#[test]
fn a_job_in_a_worktree_still_finds_the_refs_that_were_packed_after_its_start() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let work =
        "touch began; while [ ! -e go ]; do sleep 0.05; done; git log --format=%s main 2>&1\n";
    let main = repository(&home, "κύριο", &[("work.sh", work)]);
    let tree = tree_of(&main, &home.marker("δέντρο"), "side");
    assert!(!main.join(".git/packed-refs").exists());
    let lease = run_in(&mut system, RUN, &tree, "accept_edits");
    let job_id = begun(&home, &mut system, "job-1", lease, "sh work.sh");
    common::sandbox::wait_for(&tree.join("began"));
    git(&main, &["pack-refs", "--all"]);
    assert!(main.join(".git/packed-refs").exists());
    std::fs::write(tree.join("go"), "").unwrap();
    wait_for_state(&mut home.owner(), &job_id, "ended");
    let said = String::from_utf8(output_of(&mut home.owner(), &job_id)).unwrap();
    assert_eq!(said, "πρώτο\n");
}

/// People and tools put more into this folder than git asks for: keys, hooks with a token, the data of submodules, notes.
#[test]
fn what_git_does_not_need_stays_closed_in_the_shared_git_folder() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let main = folder(&home, "κύριο");
    let data = main.join(".git");
    let closed = [
        ".env",
        "credentials",
        "id_rsa",
        "hooks/post-commit",
        "modules/part/config",
        "notes/.env",
        "lfs/objects/word",
    ];
    let mut look = format!("cat '{}/HEAD'; ls '{}'\n", data.display(), data.display());
    for name in closed {
        look.push_str(&format!("cat '{}/{name}'\n", data.display()));
    }
    std::fs::write(main.join("a.txt"), "").unwrap();
    let main = repository(&home, "κύριο", &[("look.sh", &look)]);
    let tree = tree_of(&main, &home.marker("δέντρο"), "side");
    for name in closed {
        let file = data.join(name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, format!("WORD-OF {name}\n")).unwrap();
    }
    let lease = run_in(&mut system, RUN, &tree, "accept_edits");
    let said = says(&home, &mut system, "cmd-1", lease, "sh look.sh");
    assert!(said.contains("ref: refs/heads/main"), "{said}");
    assert!(!said.contains("WORD-OF"), "{said}");
}

/// Many people keep all worktrees below a bare repository, so the shared folder holds the other projects too.
#[test]
fn a_worktree_in_a_bare_repository_opens_no_other_worktree_beside_it() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let bare = home.marker("αποθήκη.git").to_str().unwrap().to_owned();
    let look = format!(
        "git log --format=%s; cat '{bare}/other/.env' '{bare}/other/plan.txt'; ls '{bare}/other'; cat '{bare}/other/look.sh'\n"
    );
    let main = repository(&home, "κύριο", &[("look.sh", &look)]);
    git(
        &main,
        &["clone", "-q", "--bare", main.to_str().unwrap(), &bare],
    );
    let bare = Path::new(&bare).canonicalize().unwrap();
    let tree = tree_of(&bare, &bare.join("feature"), "feature");
    let other = tree_of(&bare, &bare.join("other"), "other");
    std::fs::write(other.join(".env"), "WORD-OF env\n").unwrap();
    std::fs::write(other.join("plan.txt"), "WORD-OF plan\n").unwrap();
    let lease = run_in(&mut system, RUN, &tree, "accept_edits");
    let said = says(&home, &mut system, "cmd-1", lease, "sh look.sh");
    assert!(said.starts_with("πρώτο\n"), "{said}");
    assert!(
        !said.contains("WORD-OF") && !said.contains("plan.txt\n"),
        "{said}"
    );
    assert!(!said.contains("git log --format"), "{said}");
}

/// A part of the shared folder can be a link, and git can name another repository for its objects. Neither opens another place.
#[test]
fn a_link_and_an_alternate_in_the_shared_git_folder_open_nothing_outside() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let private = repository(&home, "ιδιωτικό", &[("s.txt", "WORD-OF other\n")]);
    std::fs::write(private.join("logs.txt"), "WORD-OF logs\n").unwrap();
    let look = format!(
        "cat '{0}/logs.txt'; cat ../κύριο/.git/logs/logs.txt; cat '{0}/.git/HEAD'; git log --format=%s\n",
        private.display()
    );
    let main = repository(&home, "κύριο", &[("look.sh", &look)]);
    let tree = tree_of(&main, &home.marker("δέντρο"), "side");
    std::fs::write(
        main.join(".git/objects/info/alternates"),
        format!("{}\n", private.join(".git/objects").display()),
    )
    .unwrap();
    std::fs::rename(main.join(".git/logs"), main.join(".git/old-logs")).unwrap();
    std::os::unix::fs::symlink(&private, main.join(".git/logs")).unwrap();
    let lease = run_in(&mut system, RUN, &tree, "accept_edits");
    let said = says(&home, &mut system, "cmd-1", lease, "sh look.sh");
    assert!(
        !said.contains("WORD-OF") && !said.contains("ref: refs"),
        "{said}"
    );
}

/// Git cannot work without its settings, and people keep tokens there. They are taken out like a stored secret.
#[test]
fn a_token_in_the_settings_of_git_never_leaves_a_command_or_a_job() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let main = repository(
        &home,
        "κύριο",
        &[
            ("a.txt", "ένα\n"),
            (
                "look.sh",
                "git config --list; git remote -v; cat \"$(git rev-parse --git-common-dir)\"/worktrees/*/config.worktree\n",
            ),
        ],
    );
    let set = |name: &str, value: &str| git(&main, &["config", name, value]);
    let address = |who: &str| format!("https://{who}@example.com/");
    set("remote.origin.url", &address("someone:tok-remote-4821"));
    set("remote.short.url", &address("tok-short-77310-and-more"));
    let instead = format!("url.{}.insteadOf", address("x:tok-instead-5190"));
    set(&instead, "https://example.com/");
    set(
        "http.https://example.com/.extraheader",
        "AUTHORIZATION: basic dG9rLWhlYWRlci0zMzkw",
    );
    // Each worktree may have settings of its own, and a command can read those of all of them.
    set("extensions.worktreeConfig", "true");
    let tree = tree_of(&main, &home.marker("δέντρο"), "side");
    let beside = tree_of(&main, &home.marker("δίπλα"), "beside");
    for (tree, word) in [(&tree, "tok-of-this-tree"), (&beside, "tok-of-the-next")] {
        git(tree, &["config", "--worktree", "tool.token", word]);
    }
    let lease = run_in(&mut system, RUN, &tree, "accept_edits");
    let said = says(&home, &mut system, "cmd-1", lease, "sh look.sh");
    let job_id = begun(&home, &mut system, "job-1", lease, "sh look.sh");
    wait_for_state(&mut home.owner(), &job_id, "ended");
    let told = String::from_utf8(output_of(&mut home.owner(), &job_id)).unwrap();
    for text in [said, told] {
        assert!(text.contains("remote.origin.url="), "{text}");
        assert_eq!(text.matches("token = ").count(), 2, "{text}");
        for part in ["tok-", "4821", "dG9rLWhl"] {
            assert!(!text.contains(part), "{part}: {text}");
        }
    }
}

/// The other places where people and tools write a token down: before the `:` of an address, on the line of a section, in a command of the
/// settings, behind quotes and a comment, and in the settings of a submodule, whose name may have a slash.
#[test]
fn a_token_in_a_less_usual_place_of_the_settings_never_leaves_a_command() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let main = repository(
        &home,
        "κύριο",
        &[(
            "look.sh",
            "git config --list; find .git -name config | xargs cat\n",
        )],
    );
    let address = |who: &str| format!("https://{who}@example.com/a.git");
    let own = [
        format!("[remote \"a\"]\n\turl = {}", address("one-tok-of-many-letters:x-oauth-basic")),
        format!("[remote \"b\"]\n\turl = {}", address("two-tok-of-many-letters:")),
        "[http] extraHeader = Authorization: Bearer three-tok-in-one-line".to_owned(),
        "[credential]\n\thelper = \"!f() { echo username=me; echo password=four-tok-of-a-helper; }; f\"".to_owned(),
        "[alias]\n\tup = !git -c http.extraheader='Authorization: Bearer five-tok-of-an-alias' push".to_owned(),
        "[tool]\n\tapiKey = \"six-\\\"tok\\\"-in-quotes\" # of the tool".to_owned(),
    ];
    let settings = main.join(".git/config");
    let before = std::fs::read_to_string(&settings).unwrap();
    std::fs::write(&settings, before + &own.join("\n") + "\n").unwrap();
    for (name, word) in [
        ("libs/part", "me:seven-tok-of-a-part"),
        ("libs/part/modules/deep", "me:eight-tok-of-its-part"),
    ] {
        let data = main.join(".git/modules").join(name);
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(
            data.join("config"),
            format!("[remote \"a\"]\n\turl = {}\n", address(word)),
        )
        .unwrap();
    }
    let lease = run_in(&mut system, RUN, &main, "accept_edits");
    let said = says(&home, &mut system, "cmd-1", lease, "sh look.sh");
    assert_eq!(said.matches("example.com/a.git").count(), 6, "{said}");
    assert!(
        said.contains("alias.up=") && said.contains("tool.apikey="),
        "{said}"
    );
    assert!(!said.contains("tok"), "{said}");
}

/// The library of a person holds keys, so the sandbox opens nothing there. A worktree elsewhere works all the same, only without git.
#[test]
fn a_worktree_whose_shared_data_cannot_be_opened_still_runs_commands() {
    let home = Home::new();
    home.calm();
    let own = folder(&home, "σπίτι");
    let main = repository(&home, "σπίτι/Library/έργο", &[("a.txt", "ένα\n")]);
    let tree = tree_of(&main, &home.marker("δέντρο"), "side");
    let _kernel = start_on_machine(&home, &[("HOME", own.to_str().unwrap())]);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &tree, "ask");
    let answer = system.call("trust.run_sandboxed", wish("cmd-1", lease, "cat a.txt"));
    assert_eq!(answer["result"]["end"], json!("exited"), "{answer}");
    assert_eq!(answer["error"], Value::Null);
}
