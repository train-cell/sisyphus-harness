//! What a model runs while it looks around in a project (plan §6.2). Commands that only read pass without a question, and nothing else does because
//! of it. The commands are those that real models sent on 2026-12-27.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Decision, Engine, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use serde_json::json;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::PathBuf;

struct Place {
    _folder: tempfile::TempDir,
    root: PathBuf,
}

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let base = folder.path().canonicalize().unwrap();
    let root = base.join("έργο");
    for name in ["src/αρχεία", "docs", "keys", "links", "names", ".git"] {
        fs::create_dir_all(root.join(name)).unwrap();
    }
    for name in [
        "README.md",
        "src/main.py",
        "src/αρχεία/κώδικας.py",
        "docs/ΔΙΑΒΑΣΕ.md",
        "docs/a.md",
        "notes.txt",
        ".env",
        ".git/config",
        "keys/a.txt",
        "keys/server.pem",
        "names/-rf",
        "names/--output=x",
    ] {
        fs::write(root.join(name), "text").unwrap();
    }
    fs::write(base.join("private.md"), "private").unwrap();
    symlink(base.join("private.md"), root.join("links/a.md")).unwrap();
    Place {
        _folder: folder,
        root,
    }
}

fn engine(place: &Place, mode: RunMode) -> Engine {
    let classes = ["read", "search", "edit", "write", "shell", "test", "code"];
    let rights = RunRights {
        mode,
        tool_classes: serde_json::from_value(json!(classes)).unwrap(),
        editable_scope: vec![".".into()],
        organ: None,
    };
    let rules = vec![RuleSet::built_in().clone()];
    Engine::new(PathGuard::new(&place.root).unwrap(), rules, rights).unwrap()
}

fn shell(engine: &Engine, text: &str) -> Decision {
    engine.check_value(
        &json!({"permission": "process_exec", "tool_class": "shell", "command": {"shell": text}}),
    )
}

#[test]
fn whoever_only_looks_is_not_asked_about_it_not_even_in_a_plan() {
    let place = place();
    for mode in [RunMode::Ask, RunMode::Plan, RunMode::AcceptEdits] {
        let engine = engine(&place, mode);
        for text in [
            "ls -la && cat README* 2>/dev/null | head -50",
            "cat README*",
            "cat docs/*.md",
            "cat 'docs/ΔΙΑΒΑΣΕ.md'",
            "cat docs/Δ*",
            "cat s?c/main.py",
            "cat docs/[a-c].md",
            "wc -l src/*.py *.txt",
            "wc -l src/**/*.py",
            "head -n 20 src/*.py | cat -n",
            "grep -n def src/*.py",
            "grep -rn def --include=*.py .",
            "ls *.nothing",
            "sed -n '1,80p' src/main.py",
            "sed -n 5p src/main.py",
            "sed -n '10,$p' src/main.py | head",
            "sort notes.txt | uniq -c | sort -rn | head",
            "uniq notes.txt",
            "git branch",
            "git branch -a",
            "git branch --show-current",
            "python3 --version",
            "node --version && npm --version",
            "which python3 && python3 --version 2>&1",
            "date",
            "md5 README.md",
            "file README.md",
        ] {
            let found = shell(&engine, text);
            assert_eq!(found.verdict, Verdict::Allow, "{mode:?}: {text}: {found:?}");
        }
    }
}

#[test]
fn a_pattern_opens_nothing_that_its_names_would_not() {
    let place = place();
    let engine = engine(&place, RunMode::AcceptEdits);
    for text in [
        // The files that are there are asked about one by one.
        "cat .e*",
        "cat .[e]nv",
        "cat .en?",
        // The file need not be there: the letters say it.
        "cat docs/.e*",
        "cat docs/id_r*",
        "cat docs/server.pe?",
        "cat keys/*",
        "cat keys/*.pem",
        "cat keys/s*",
        "cat .git/*",
        // A link in a folder leads out of the project.
        "cat links/*",
        "cat links/?.md",
        "head links/*.md",
        // Nobody says where these are.
        "cat ../*",
        "cat ../*.md",
        "cat /etc/*.conf",
        "cat /U*/*/.ssh/id_*",
        "ls /U*/*",
        "cat /*/x",
        "cat ~/*",
        "cat ~/.ssh/*",
        "cat $HOME/*",
        "cat \"$PWD\"/*",
        "cat $(echo docs)/*.md",
        "cat `echo docs`/*.md",
        "cat {README.md,.env}",
        "cat docs/{a,b}*.md",
        "cat =cat*",
        // The rest of the line is judged as always.
        "cat README* > out.sh && sh out.sh",
        "cat README* | sh",
        "cat README*; rm -r docs",
        // The name of a file can be an option of these.
        "file *",
        "find . -name *",
        "sort *",
        "git diff *",
        "git show names/*",
        // A program whose name nobody knows.
        "c?t README.md",
        "./c* README.md",
    ] {
        let found = shell(&engine, text);
        assert_ne!(found.verdict, Verdict::Allow, "{text}: {found:?}");
    }
}

/// What the shell reads behind these signs is not what the plain letters of the word say. With `/bin/sh` most of them printed `private.md`.
#[test]
fn a_pattern_is_read_as_the_shell_reads_it() {
    let place = place();
    let private = place.root.with_file_name("private.md");
    fs::create_dir_all(place.root.join("two\nlines")).unwrap();
    for name in ["links/[e]x.md", "links/-", "two\nlines/a.md"] {
        symlink(&private, place.root.join(name)).unwrap();
    }
    let engine = engine(&place, RunMode::AcceptEdits);
    for text in [
        // `..` is a name in each folder for `/bin/sh`, also when nobody lists it.
        "cat .?/private.md",
        "cat .[.]/private.md",
        "cat .[!a]/private.md",
        "cat docs/.?/.?/private.md",
        "ls .?",
        // Quotes and a `\\` make a letter of a sign.
        "cat links/\"[\"e]*",
        "cat links/'[e]'*",
        "cat links/\\[e]*",
        "cat links/[a\"-\"z]",
        "cat links/[a\\-z]",
        // Not every shell reads this form, and its letters are not what stands here.
        "cat $'two\\nlines'/*",
        // The name of a file can hold the end of a line.
        "cat two*/*",
        "cat t*/a.md",
        // Only one name belongs to the option, and the shell writes more.
        "grep --exclude links/* -e pri .",
        "grep -rn pri --include keys/* .",
    ] {
        let found = shell(&engine, text);
        assert_ne!(found.verdict, Verdict::Allow, "{text}: {found:?}");
    }
    for text in [
        "cat \"docs/\"*.md",
        "cat docs/\"a.\"*",
        "cat docs\\/*.md",
        "grep -rn def --include *.py .",
        "grep -rn 'def\nx' src",
    ] {
        let found = shell(&engine, text);
        assert_eq!(found.verdict, Verdict::Allow, "{text}: {found:?}");
    }
}

/// `wc *` in a folder with a file `--files0-from=x` gets that option. A program that only reads has some that name another file to read.
#[test]
fn a_file_with_the_name_of_an_option_is_no_option() {
    let place = place();
    fs::create_dir_all(place.root.join("--files0-from=..")).unwrap();
    fs::write(place.root.join("--files0-from=../private.md"), "x").unwrap();
    let engine = engine(&place, RunMode::AcceptEdits);
    for text in ["wc *", "wc -l */*.md", "wc -- *", "wc --f*/*", "wc **/*.md"] {
        let found = shell(&engine, text);
        assert_ne!(found.verdict, Verdict::Allow, "{text}: {found:?}");
    }
    for text in ["wc -l docs/*", "wc -l *.txt", "cat names/-*"] {
        let found = shell(&engine, text);
        assert_eq!(found.verdict, Verdict::Allow, "{text}: {found:?}");
    }
}

#[test]
fn the_new_words_allow_only_what_they_say() {
    let place = place();
    let engine = engine(&place, RunMode::AcceptEdits);
    for text in [
        "sed -n '1,5p;w out' notes.txt",
        "sed -n '1w out' notes.txt",
        "sed -n '1e ls' notes.txt",
        "sed -n 'p;s/a/b/w out' notes.txt",
        "sed -n 1,5p -e 'w out' notes.txt",
        "sed -n 1,5p -i notes.txt",
        "sed -n 1,5p -I .bak notes.txt",
        "sed -n 1,5p --in-place notes.txt",
        "sed -n 1,5p --expr='w out' notes.txt",
        // One letter is enough for GNU: no other long option of `sed` begins with it.
        "sed -n 1,5p --i notes.txt",
        "sed -n 1,5p --e='1e ls' notes.txt",
        "sed -n 1,5p --e '1e ls' notes.txt",
        "sort --o=out notes.txt",
        "sed -n 1,5p -f script notes.txt",
        "sed -n 1,5p -nf script notes.txt",
        "sed -n $X notes.txt",
        "sed 1,5p notes.txt",
        "sed -i 1,5p notes.txt",
        "sed -n 1,5p src/*.py",
        "sed -n 1,5p .env",
        "sed -n 1,5p ../private.md",
        "uniq notes.txt out.txt",
        "uniq -c notes.txt out.txt",
        "git branch new",
        "git branch -a new",
        "git branch -d main",
        "git branch -f main HEAD~1",
        "git branch --edit-description",
        "python3 --version -c 'print(1)'",
        "python3 -v",
        "python3 -V x.py",
        "python3",
        "./python3 --version",
        // A file of the project says which program answers: `rust-toolchain.toml` and `.yarnrc`.
        "cargo --version",
        "rustc --version",
        "yarn --version",
        "PATH=. python3 --version",
        "PYTHONSTARTUP=x python3 --version",
        "node --version x.js",
        "date 010100002030",
        "date -s 2030-01-01",
        "file -C -m magic",
        "file --compile -m magic",
    ] {
        let found = shell(&engine, text);
        assert_ne!(found.verdict, Verdict::Allow, "{text}: {found:?}");
    }
}

/// `patterns`, `most_words` and `{lines}` in a file of rules.
#[test]
fn a_rule_that_says_too_much_is_no_rule() {
    let file = |rule: &str| {
        format!(
            "version = 1\npolicy_version = \"1.0.0\"\n[[command]]\nid = \"x\"\nreason = \"x\"\n{rule}\n"
        )
    };
    let is_read = |rule: &str| RuleSet::parse(&file(rule)).is_ok();
    assert!(is_read(
        "decision = \"allow\"\nprefix = [\"a\"]\nreads_only = true\npatterns = true\nmatch = [\"a *\"]\nnot_match = [\"b *\", \"a $x\"]"
    ));
    // Only what changes nothing may take names that nobody has written.
    assert!(!is_read(
        "decision = \"allow\"\nprefix = [\"a\"]\npatterns = true\nmatch = [\"a b\"]\nnot_match = [\"z\"]"
    ));
    assert!(!is_read(
        "decision = \"deny\"\nprefix = [\"a\"]\npatterns = true\nmatch = [\"a b\"]\nnot_match = [\"z\"]"
    ));
    assert!(is_read(
        "decision = \"allow\"\nprefix = [\"a\"]\nmost_words = 2\nmatch = [\"a\", \"a b\"]\nnot_match = [\"a b c\"]"
    ));
    assert!(!is_read(
        "decision = \"ask\"\nprefix = [\"a\"]\nmost_words = 2\nmatch = [\"a\"]\nnot_match = [\"z\"]"
    ));
    assert!(!is_read(
        "decision = \"allow\"\nprefix = [\"a\", \"b\"]\nmost_words = 1\nmatch = [\"a b\"]\nnot_match = [\"z\"]"
    ));
    assert!(is_read(
        "decision = \"allow\"\nprefix = [\"a\", \"{lines}\"]\nmatch = [\"a 1,5p\", \"a '2,$p' b\", \"a 7p\"]\nnot_match = [\"a 1,5d\", \"a 1,5pw\", \"a 1,5\", \"a p\", \"a ,p\", \"a 1,p\", \"a '{lines}'\"]"
    ));
    // Nobody is asked about, or refused, by the lines that he reads.
    assert!(!is_read(
        "decision = \"deny\"\nprefix = [\"a\", \"{lines}\"]\nmatch = [\"a 1p\"]\nnot_match = [\"z\"]"
    ));
}
