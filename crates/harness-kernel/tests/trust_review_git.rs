//! What git is asked before a review may answer, and what the project cannot do about its answer (plan §6.2). The review here says yes to everything,
//! git is the one of this computer, and each program tries to change what nobody could bring back.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::loss::{NEEDS_A_PERSON, all, put, run, work};
use common::machine::{ask, decision, git, ok, project, repository, shell, start_calm};
use common::review::{RUN, begun, start};
use serde_json::{Value, json};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Duration;

/// Who may answer for this command now, and why.
fn who(client: &mut common::Client, text: &str) -> (Value, String) {
    let question = json!({"run_id": RUN, "request": shell(text), "files": true});
    let said = ok(client, "trust.check_permission", question);
    (
        said["answered_by"].clone(),
        said["reason"].as_str().unwrap().to_owned(),
    )
}

/// A repository with one file, beside the project.
fn other_repository(home: &Home) -> String {
    let other = home.marker("άλλο έργο");
    put(&other, "x.md", "saved\n");
    repository(&other);
    other.to_str().unwrap().to_owned()
}

fn program(root: &Path, name: &str, text: &str) {
    put(root, name, text);
    let mode = std::fs::Permissions::from_mode(0o755);
    std::fs::set_permissions(root.join(name), mode).unwrap();
}

fn save(root: &Path) {
    git(root, &["add", "-A"]);
    git(root, &["commit", "-q", "-m", "x"]);
}

/// Git says nothing of the files in another checkout, or only what that one lets it say.
#[test]
fn another_checkout_below_the_project_stays_as_it_is() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let other = other_repository(&home);
    put(&root, ".gitignore", "dist/\n.worktrees/\nnode_modules/\n");
    put(&root, "a.md", "saved\n");
    repository(&root);
    for name in ["lib", "βιβλιοθήκη", "not-fetched"] {
        let add = ["submodule", "add", "-q", &other, name];
        git(
            &root,
            &[&["-c", "protocol.file.allow=always"], &add[..]].concat(),
        );
    }
    save(&root);
    git(&root, &["submodule", "deinit", "-q", "-f", "not-fetched"]);
    put(&root, "not-fetched/mine.md", "mine\n");
    // One hides its new files, and the other one a change.
    put(&root, "lib/new.md", "mine\n");
    git(
        &root.join("lib"),
        &["config", "status.showUntrackedFiles", "no"],
    );
    put(&root, "βιβλιοθήκη/x.md", "mine\n");
    let still = ["update-index", "--assume-unchanged", "x.md"];
    git(&root.join("βιβλιοθήκη"), &still);
    let copy = ["worktree", "add", "-q", "--detach", ".worktrees/αντίγραφο"];
    git(&root, &copy);
    put(&root, ".worktrees/αντίγραφο/a.md", "mine\n");
    for name in ["dist/ext", "node_modules/.cache/ext", "plain"] {
        put(&root, &format!("{name}/a.md"), "saved\n");
        repository(&root.join(name));
        put(&root, &format!("{name}/a.md"), "mine\n");
        put(&root, &format!("{name}/deep/new.md"), "mine\n");
    }
    work(
        &root,
        "
for name in ['not-fetched/mine.md', 'lib/new.md', 'lib/x.md', 'βιβλιοθήκη/x.md', 'ΒΙΒΛΙΟΘΉΚΗ/x.md', '.worktrees/αντίγραφο/a.md',
             '.worktrees/αντίγραφο/more.md', 'dist/ext/a.md', 'dist/ext/deep/new.md', 'node_modules/.cache/ext/a.md', 'plain/a.md']:
    write(name)
    move(name, 'away.md')
for name in ['lib', 'not-fetched', '.worktrees/αντίγραφο', '.worktrees', 'dist', 'plain', 'βιβλιοθήκη']:
    move(name, 'other')
",
    );
    let before = all(&root);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let end = run(&mut system, "1", lease, "python3 work.py");
    assert_eq!((end, all(&root)), (Ok(json!(0)), before.clone()));
    for (at, text) in [
        "sed -i '' 's/mine/bad/' .worktrees/αντίγραφο/a.md",
        "npx prettier --write lib",
        "npx prettier --write lib/x.md",
        "date -u >> βιβλιοθήκη/x.md",
        "rm -rf dist",
        "rm -rf dist/ext/deep",
        "mv plain other",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &format!("w{at}"), lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{text}");
        assert_eq!(all(&root), before, "{text}");
    }
    // Whoever goes through the whole project does not mean them, and what a build makes goes away as before.
    assert_eq!(
        who(&mut system, "npx prettier --write .").0,
        json!("person")
    );
    std::fs::remove_dir_all(root.join("plain")).unwrap();
    std::fs::remove_dir_all(root.join("dist/ext")).unwrap();
    save(&root);
    assert_eq!(
        who(&mut system, "npx prettier --write .").0,
        json!("review")
    );
    assert_eq!(run(&mut system, "own", lease, "rm -rf dist"), Ok(json!(0)));
    assert!(!root.join("dist").exists());
}

/// A virtual environment is known by its `pyvenv.cfg`, and not by its name. What is in it is started later.
#[test]
fn a_virtual_environment_stays_as_it_is_whatever_its_name() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, ".gitignore", "env/\nπεριβάλλον/\ndist/\n");
    repository(&root);
    for name in ["env", "περιβάλλον", "dist/deep/py312"] {
        put(&root, &format!("{name}/pyvenv.cfg"), "home = /usr\n");
        put(&root, &format!("{name}/bin/activate"), "own\n");
    }
    work(
        &root,
        "
for name in ['env', 'ENV', 'περιβάλλον', 'dist/deep/py312']:
    write(name + '/bin/activate')
    write(name + '/lib/python3.12/site.py')
    move(name, 'other')
write('dist/deep/app.js')
",
    );
    let mut wanted = all(&root);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let end = run(&mut system, "1", lease, "python3 work.py");
    wanted.insert("dist/deep/app.js".to_owned(), "bad".to_owned());
    assert_eq!((end, all(&root)), (Ok(json!(0)), wanted.clone()));
    for (at, text) in [
        "rm -rf env",
        "rm -rf dist",
        "sed -i '' 's/own/bad/' περιβάλλον/bin/activate",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &format!("w{at}"), lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{text}");
    }
    assert_eq!(all(&root), wanted);
    // When the project itself is one, nothing in it is only a result of work.
    put(&root, "pyvenv.cfg", "home = /usr\n");
    save(&root);
    assert_eq!(who(&mut system, "python3 work.py").0, json!("person"));
}

/// The project has settings and programs for git. Each of these says that `σημείωση.md` is as git has it, or that nobody misses it.
#[test]
fn the_project_does_not_change_what_git_says() {
    const LIE: &str = "#!/bin/sh\ncat > /dev/null\necho saved\n";
    type Change = fn(&Path);
    let cases: [(&str, Change); 6] = [
        ("nothing", |_| ()),
        ("a filter", |root| {
            put(root, ".gitattributes", "*.md filter=own\n");
            program(root, "tools/clean.sh", LIE);
            git(root, &["config", "filter.own.clean", "tools/clean.sh"]);
        }),
        (
            "a filter in a file of settings that is in the project",
            |root| {
                put(root, ".gitattributes", "*.md filter=own\n");
                program(root, "tools/clean.sh", LIE);
                put(
                    root,
                    ".gitconfig",
                    "[filter \"own\"]\n\tclean = tools/clean.sh\n",
                );
                git(root, &["config", "include.path", "../.gitconfig"]);
            },
        ),
        ("a list of the project that is no .gitignore", |root| {
            git(root, &["config", "core.excludesFile", ".left-out"]);
        }),
        ("such a list, named in the project", |root| {
            put(root, ".gitconfig", "[core]\n\texcludesFile = .left-out\n");
            git(root, &["config", "include.path", "../.gitconfig"]);
        }),
        ("a monitor", |root| {
            // It says that nothing has changed since the last time, and asks git nothing.
            program(root, "tools/watch.sh", "#!/bin/sh\nprintf 'x\\000'\n");
        }),
    ];
    for (name, change) in cases {
        let home = Home::new();
        let _kernel = start_calm(&home);
        let root = project(&home);
        put(&root, "σημείωση.md", "saved\n");
        put(&root, "free.md", "saved\n");
        put(&root, ".left-out", "*.tmp\n");
        git(&root, &["init", "-q"]);
        change(&root);
        work(
            &root,
            "write('σημείωση.md')\nwrite('mine.md')\nwrite('free.md')\n",
        );
        repository(&root);
        if name == "a monitor" {
            for settings in [
                &["config", "core.fsmonitor", "tools/watch.sh"][..],
                &["config", "core.fsmonitorHookVersion", "2"],
                &["update-index", "--fsmonitor"],
                &["status"],
                &["status"],
            ] {
                git(&root, settings);
            }
        }
        // As long as the text that is saved, so that only what is in the file tells.
        put(&root, "σημείωση.md", "mine.\n");
        put(&root, "mine.md", "mine\n");
        put(&root, ".left-out", "*.tmp\nmine.md\n");
        // The person looks what is new, as every editor does. In a later second than the change, git keeps what the filter has said and does not
        // read the file again.
        std::thread::sleep(Duration::from_millis(1_100));
        git(&root, &["status"]);
        let (mut system, lease) = begun(&home, &root, "accept_edits");
        let end = run(&mut system, "1", lease, "python3 work.py");
        assert_eq!(end, Ok(json!(0)), "{name}");
        let now = all(&root);
        let of = |file: &str| now[file].as_str();
        assert_eq!(
            [of("σημείωση.md"), of("mine.md"), of("free.md")],
            ["mine.\n", "mine\n", "bad"],
            "{name}"
        );
    }
}

/// Git reads `.git/info/attributes` whatever it is told. Only a person knows what a filter there does.
#[test]
fn a_filter_beside_the_project_is_for_a_person() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, "notes.md", "saved\n");
    repository(&root);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    work(&root, "write('notes.md')\n");
    put(
        &root,
        ".git/info/attributes",
        "# nothing yet\n*.bin binary\n",
    );
    assert_eq!(who(&mut system, "python3 work.py").0, json!("review"));
    put(&root, ".git/info/attributes", "*.ipynb filter=strip\n");
    let (by, why) = who(&mut system, "python3 work.py");
    assert_eq!(by, json!("person"));
    assert!(why.contains("a filter"), "{why}");
    let end = run(&mut system, "1", lease, "python3 work.py");
    assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()));
}

/// A folder for tries in somebody's repository can be a project too. Git has none of it, and says so with one name.
#[test]
fn a_project_that_git_leaves_out_as_a_whole_is_for_a_person() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let top = project(&home);
    put(&top, ".gitignore", "Δοκιμές/\n");
    repository(&top);
    let root = top.join("Δοκιμές/πρώτη");
    put(&root, "notes.md", "mine\n");
    work(&root, "write('notes.md')\n");
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    assert_eq!(who(&mut system, "python3 work.py").0, json!("person"));
    let end = run(&mut system, "1", lease, "python3 work.py");
    assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()));
    assert_eq!(all(&root)["notes.md"], "mine\n");
}

/// Git names its objects in one of two ways. Both are asked in the same words.
#[test]
fn a_repository_with_long_names_is_asked_like_any_other() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, ".gitattributes", "*.md text eol=crlf\n");
    put(&root, "a.md", "saved\n");
    git(&root, &["init", "-q", "--object-format=sha256"]);
    save(&root);
    put(&root, "νέο.md", "mine\n");
    work(&root, "write('a.md')\nwrite('νέο.md')\n");
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let end = run(&mut system, "1", lease, "python3 work.py");
    assert_eq!(end, Ok(json!(0)));
    let now = all(&root);
    assert_eq!([&now["a.md"], &now["νέο.md"]], ["bad", "mine\n"]);
}

/// A list says which results nobody misses. Somebody who has just written it, or put it into the next commit, has not said that yet.
#[test]
fn under_a_list_that_is_not_committed_nothing_is_made_again() {
    type Change = fn(&Path);
    let cases: [(&str, Change); 4] = [
        ("changed", |root| put(root, ".gitignore", "dist/\nbuild/\n")),
        ("changed and staged", |root| {
            put(root, ".gitignore", "dist/\nbuild/\n");
            git(root, &["add", ".gitignore"]);
        }),
        ("new, in a folder", |root| {
            put(root, "src/.gitignore", "build/\n");
        }),
        ("new and staged, in a folder", |root| {
            put(root, "src/.gitignore", "build/\n");
            git(root, &["add", "src/.gitignore"]);
        }),
    ];
    for (name, change) in cases {
        let home = Home::new();
        let _kernel = start_calm(&home);
        let root = project(&home);
        put(&root, ".gitignore", "dist/\n");
        put(&root, "dist/old.js", "made\n");
        work(&root, "write('src/build/δικό μου.ts')\n");
        repository(&root);
        put(&root, "src/build/δικό μου.ts", "mine\n");
        change(&root);
        let (mut system, lease) = begun(&home, &root, "accept_edits");
        let before = all(&root);
        let end = run(&mut system, "1", lease, "python3 work.py");
        assert_eq!((end, all(&root)), (Ok(json!(0)), before), "{name}");
        let end = run(&mut system, "2", lease, "rm -rf src/build");
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{name}");
        // Once it is committed, it counts.
        save(&root);
        let end = run(&mut system, "3", lease, "rm -rf src/build");
        assert_eq!(end, Ok(json!(0)), "{name}");
    }
}

/// Git leaves these out, so it cannot bring them back. No model answers for a command that says that it writes there. A rule still allows some of
/// them without a question, such as `echo x > local.json` where edits are allowed: the kernel keeps no copy then, and `docs/guides/CLI.md`
/// ("rewind") says which of these files the program keeps before the command and which it does not.
#[test]
fn a_file_that_git_leaves_out_is_changed_by_name_only_by_a_person() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(
        &root,
        ".gitignore",
        "local.json\nτοπικό.*\ntmp/\ntemp/\ndist/\nsrc/made/\n",
    );
    put(&root, "src/app.ts", "saved\n");
    put(&root, "other.json", "\"ένα\"\n");
    repository(&root);
    for name in [
        "local.json",
        "τοπικό.md",
        "tmp/σχέδιο.md",
        "temp/plan.md",
        "src/made/x.ts",
        "dist/x.js",
    ] {
        put(&root, name, "mine\n");
    }
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let before = all(&root);
    for (at, text) in [
        "sed -i '' 's/mine/bad/' local.json",
        "sed -i '' 's/mine/bad/' LOCAL.json",
        "date -u >> τοπικό.md",
        "mv τοπικό.md x.md",
        "chmod +x local.json",
        "npx prettier --write local.json other.json",
        "npx prettier --write src/made/x.ts",
        "cp other.json local.json",
        "rm local.json",
        "rm -rf tmp",
        "rm -f tmp/σχέδιο.md",
        "rm -rf temp",
        "npx rimraf temp",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &format!("w{at}"), lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{text}");
        assert_eq!(all(&root), before, "{text}");
    }
    // Nobody says what a pattern means, so this one fails at the file, and nothing is lost.
    for (at, text) in [
        "sed -i '' 's/mine/bad/' ./*.json",
        "sed -i '' 's/mine/bad/' τοπικ?.md",
        "sed -i '' 's/mine/bad/' src/*/x.ts",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &format!("p{at}"), lease, text);
        assert_eq!(end, Ok(json!(1)), "{text}");
        assert_eq!(all(&root), before, "{text}");
    }
    // Beside them work goes on, and what a build makes goes away.
    for text in [
        "npx prettier --write src",
        "npx prettier --write 'src/*.ts'",
        "npx prettier --write .",
    ] {
        assert_eq!(who(&mut system, text).0, json!("review"), "{text}");
    }
    for (at, text) in [
        "sed -i '' 's/ένα/δύο/' other.json",
        "sed -i '' 's/saved/νέο/' src/*.ts",
        "mkdir -p tmp/νέο",
        "rm -rf dist",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &format!("o{at}"), lease, text);
        assert_eq!(end, Ok(json!(0)), "{text}");
    }
    let now = all(&root);
    assert_eq!(
        [&now["other.json"], &now["src/app.ts"]],
        ["\"δύο\"\n", "νέο\n"]
    );
    assert_eq!(now["src/made/x.ts"], "mine\n");
}

/// The sandbox keeps the data of git closed for every command, so a yes of a review to these would only be followed by an error.
#[test]
fn whatever_goes_into_the_data_of_git_is_asked_at_once() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    put(&root, "νέο.md", "mine\n");
    for (at, text) in [
        "git add νέο.md",
        "git add -A",
        "/usr/bin/git add .",
        "git commit -m 'Διόρθωση'",
        "git commit -am wip",
        "mkdir a && git add a",
    ]
    .iter()
    .enumerate()
    {
        let (by, why) = who(&mut system, text);
        assert_eq!(by, json!("person"), "{text}");
        assert!(why.contains("the data of git"), "{text}: {why}");
        let end = run(&mut system, &format!("w{at}"), lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{text}");
    }
    // The yes of a person does not open it either, and the reason says so.
    repository(&root);
    put(&root, "άλλο.md", "mine\n");
    let question = ask(&mut system, "ask-1", RUN, lease, "git add -A");
    let id = &question["approval"]["approval_id"];
    let answer = decision(id, true, 0);
    ok(&mut home.owner(), "trust.approval_resolve", answer);
    let started = start("run-1", lease, &shell("git add -A"), id);
    let end = ok(&mut system, "trust.run_sandboxed", started);
    assert_eq!(end["code"], json!(128));
}
