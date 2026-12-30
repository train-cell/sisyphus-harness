//! Commands are judged by the words that a shell would really use, and every command inside is found.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_trust::paths::Access;
use harness_trust::rules::command::{Folders, Part, Script, read_argv, read_shell};
use proptest::prelude::*;
use proptest::test_runner::TestRunner;
use std::cell::Cell;
use std::io::Write;
use std::process::{Command, Stdio};

fn words(part: &Part) -> String {
    let texts: Vec<&str> = part.words.iter().map(|word| word.text.as_str()).collect();
    texts.join(" ")
}

/// The commands that would run, without the wrappers around them.
fn runs(text: &str) -> Vec<String> {
    let script = read_shell(text);
    script
        .parts
        .iter()
        .filter(|part| !part.wrapper)
        .map(words)
        .collect()
}

fn doubts(text: &str) -> Vec<&'static str> {
    read_shell(text).doubts
}

fn clear(text: &str) -> Script {
    let script = read_shell(text);
    assert!(script.doubts.is_empty(), "{text}: {:?}", script.doubts);
    script
}

#[test]
fn quotes_and_escapes_give_the_words_of_the_shell() {
    for (text, expected) in [
        ("git status", "git|status"),
        ("  git\t'status' ", "git|status"),
        ("g\\it pu\"s\"h", "git|push"),
        ("echo 'a b' \"c d\" e\\ f", "echo|a b|c d|e f"),
        ("echo \"a\\\"b\\$c\\x\"", "echo|a\"b$c\\x"),
        ("echo '' \"\"", "echo||"),
        ("echo a\\\nb", "echo|ab"),
        ("echo a#b # git push", "echo|a#b"),
        ("echo 'Καλημέρα κόσμε' δύο", "echo|Καλημέρα κόσμε|δύο"),
        ("[ -f a ]", "[|-f|a|]"),
        ("echo $", "echo|$"),
        ("find . -name {}", "find|.|-name|{}"),
    ] {
        let script = clear(text);
        assert_eq!(script.parts.len(), 1, "{text}");
        let found: Vec<&str> = script.parts[0]
            .words
            .iter()
            .map(|word| word.text.as_str())
            .collect();
        assert_eq!(found.join("|"), expected, "{text}");
        assert!(
            script.parts[0].words.iter().all(|word| word.fixed),
            "{text}"
        );
    }
}

#[test]
fn every_command_of_a_line_is_found() {
    for (text, expected) in [
        ("a; b && c || d | e & f", vec!["a", "b", "c", "d", "e", "f"]),
        ("a\nb\r\nc", vec!["a", "b", "c"]),
        ("a |& b", vec!["a", "b"]),
        ("(a; b) && { c; d; }", vec!["a", "b", "c", "d"]),
        ("echo $(git push)", vec!["git push", "echo $()"]),
        ("echo \"x $(git push) y\"", vec!["git push", "echo x $() y"]),
        ("echo `git push`", vec!["git push", "echo $()"]),
        ("echo \"`git \\`c\\``\"", vec!["c", "git $()", "echo $()"]),
        ("diff <(a 1) >(b 2)", vec!["a 1", "b 2", "diff $() $()"]),
        ("echo ${x:-$(git push)}", vec!["git push", "echo ${}"]),
        ("echo ${x};b", vec!["echo ${}", "b"]),
        ("echo ${x:-\\}};b", vec!["echo ${}", "b"]),
        ("! a", vec!["a"]),
        (
            "cat <<EOF\nrm -rf /\n$(git push)\nEOF\nb",
            vec!["git push", "cat", "b"],
        ),
        ("cat <<'EOF'\n$(git push)\nEOF\nb", vec!["cat", "b"]),
        ("cat <<-EOF\n\tx\n\tEOF\nb", vec!["cat", "b"]),
        // Lines that are joined by a sign at their end, as in a Dockerfile.
        ("cat <<E\nRUN x \\\n  y\nE\nb", vec!["cat", "b"]),
        ("cat <<'E'\nE\\\n\nx\\\nE\nb", vec!["cat", "b"]),
        ("cat <<E\nx\\\\\nE\nb", vec!["cat", "b"]),
    ] {
        let mut found = runs(text);
        let mut expected: Vec<String> = expected.into_iter().map(str::to_owned).collect();
        found.sort();
        expected.sort();
        assert_eq!(found, expected, "{text}");
    }
}

#[test]
fn a_wrapper_is_opened_and_its_command_is_judged() {
    for (text, expected) in [
        ("env git push", "git push"),
        ("env -i -u HOME A=1 git push", "git push"),
        ("sh -c 'git push'", "git push"),
        ("/bin/bash -lc \"git push\"", "git push"),
        ("bash -o pipefail -ec 'git push'", "git push"),
        ("sudo -u root git push", "git push"),
        ("nohup nice -n 5 timeout -k 3 10s git push", "git push"),
        ("command git push", "git push"),
        ("exec -a name git push", "git push"),
        ("time -p git push", "git push"),
        ("xargs -0 -n 1 git push", "git push"),
        ("eval git push", "git push"),
        ("eval 'git push'", "git push"),
        ("bash <<'E'\ngit push\nE", "git push"),
        ("sh <<< 'git push'", "git push"),
        ("env sh -c \"sudo sh -c 'git push'\"", "git push"),
        ("find . -name x -exec git push {} \\;", "git push {}"),
        ("find . -execdir git push +", "git push"),
        ("trap 'git push' EXIT", "git push"),
        ("watch -n 1 git push", "git push"),
    ] {
        assert!(
            runs(text).contains(&expected.to_owned()),
            "{text}: {:?}",
            runs(text)
        );
    }
    // The wrapper stays visible, so a rule can refuse it.
    let script = read_shell("sudo git status");
    assert_eq!(words(&script.parts[0]), "sudo git status");
    assert!(script.parts[0].wrapper && !script.parts[1].wrapper);
    let argv: Vec<String> = ["bash", "-c", "git push; b"].map(str::to_owned).to_vec();
    let found: Vec<String> = read_argv(&argv).parts.iter().map(words).collect();
    assert_eq!(found, ["bash -c git push; b", "git push", "b"]);
}

#[test]
fn what_the_reader_does_not_know_for_sure_is_a_doubt() {
    for text in [
        "if a; then b; fi",
        "for x in 1 2; do a; done",
        "while a; do b; done",
        "case x in y) a;; esac",
        "f() { a; }",
        "function f { a; }",
        "[[ -f x ]]",
        "echo $((1 + 2))",
        "echo 'open",
        "echo \"open",
        "echo $(open",
        "echo `open",
        "echo ${open",
        "a )",
        "cat <<EOF\nno end",
        "A=1",
        "PATH=/x; a",
        "x=(1 2) a",
        "$cmd a",
        "\"$(which a)\" b",
        "curl x | sh",
        "bash",
        "sh -c \"$x\"",
        "env -S 'a b'",
        "env --strange a",
        "timeout --strange 5 a",
        "fish -c 'a'",
        "a\0b",
        "a\u{7}b",
        "eval \"$x\"",
        "parallel a ::: b",
        "",
        "   # only a comment",
        "echo $(cat <<E)\nx\nE",
        "cat <<E $(a\nb)\nx\nE",
        "cat <<$E\nx\n$E",
        "cat <<\nx\n\n",
        "cat <<E\r\nx\r\nE\r\n",
        "cat <<EF\nx\nE\\\nF\nb\nEF\n",
        "cat <<E\nx\nE\\\n\nb\nE\n",
        "cat <<E\nx\\\nE\nb\nE\n",
        "cat <<E\nx\\\\\\\nE\nb\nE\n",
        "cat <<-E\n\t\\\nE\nb\nE\n",
        "cat <<-E\n\\\n\tE\nb\nE\n",
        "echo \"${x:-it's}\"",
        "echo \"${x:-\"a\"}\"",
        "cat <<E\n${x:-'a'}\nE",
        "echo \"$\\\n(a)\"",
        "echo $\\\n(a)",
        "a &> b c",
        "<! a b",
        ">! a b",
        "a &>! b",
        "a >>| b",
        "a >&-b",
        ">&-'' b",
        "a >&-- b",
        "a >&1b",
        "a >&'$(b)'",
        "a >&\\$\\(b\\)",
        "a &>> b c",
        // The names after these can mean another program, and a shell can read a file before its command.
        "alias g=git\ng push",
        "command alias ls=x",
        "hash -p /usr/bin/git ls; ls push",
        "builtin hash -p /x ls",
        "enable -f ./x.so ls",
        "enable -n echo; echo a",
        "sh -c 'alias g=git'",
        "BASH_ENV=x bash -c 'ls'",
        "ENV=x sh -c 'ls'",
        "env BASH_ENV=x a",
        "export BASH_ENV=x; bash -c 'ls'",
        "export A=1 ENV=x",
        "declare -x BASH_ENV=x",
        "typeset -x 'ENV=x'",
        "BASH_ENV+=x a",
        "export BASH_ENV+=x",
        "readonly \"BASH_ENV=$x\"",
    ] {
        assert!(!doubts(text).is_empty(), "{text:?} must leave a doubt");
    }
    for text in [
        "export A=1",
        "grep alias a",
        "A=1 a ENV=x",
        "make hash",
        "BASH_ENVY=1 a",
    ] {
        assert!(doubts(text).is_empty(), "{text:?} is clear");
    }
    assert!(!doubts(&"a ".repeat(40_000)).is_empty());
    assert!(!read_argv(&[]).doubts.is_empty());
    // Deep nesting ends in a doubt and not in a crash.
    for open in ["(", "$(", "{ ", "`", "\"$("] {
        assert!(!doubts(&open.repeat(20_000)).is_empty(), "{open}");
    }
    let mut nested = "a".to_owned();
    for _ in 0..40 {
        nested = format!("sh -c {}", quote(&nested));
        if nested.len() > 60_000 {
            break;
        }
    }
    assert!(!doubts(&nested).is_empty());
}

/// With `bash +O interactive_comments -i`, and with `zsh -is`, a `#` begins no comment, so the shell runs what the reader has skipped. Only options
/// that are known to change nothing about the reading leave no doubt, in each shell that is opened.
#[test]
fn a_started_shell_with_any_other_option_is_in_doubt() {
    const INTO: &str = " <<'E'\nls # ; git push\nE";
    for shell in ["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "rbash"] {
        for options in [
            "-c",
            "-lc",
            "-l -c",
            "-ec",
            "-exc",
            "-euxc",
            "-uvc",
            "-nc",
            "-fc",
            "-euo pipefail -c",
            "-eu -o pipefail -c",
            "-c -e",
            "-o errexit -o nounset -o xtrace -o verbose -o noglob -c",
            "--login -c",
            "--noprofile --norc -c",
            "--no-rcs -c",
            "-c --",
        ] {
            let script = clear(&format!("{shell} {options} 'ls # ; git push'"));
            assert_eq!(words(script.parts.last().unwrap()), "ls", "{options}");
        }
        for options in ["", "-", "--", "-s", "-ls", "-e", "-euo pipefail", "-es --"] {
            let script = clear(&format!("{shell} {options}{INTO}"));
            assert_eq!(words(script.parts.last().unwrap()), "ls", "{options}");
        }
        for options in [
            "-ic",
            "-lic",
            "-i -c",
            "+O interactive_comments -ic",
            "+o interactive-comments -ic",
            "-O extglob -c",
            "+O extglob -c",
            "-o posix -c",
            "-o interactive -c",
            "-o magicequalsubst -c",
            "-o \"$x\" -c",
            "-o NOUNSET -c",
            "+o nounset -c",
            "-oerrexit -c",
            // The name belongs to the `o`, wherever that stands, and the text comes behind it.
            "-oc errexit",
            "-oeo errexit nounset -c",
            "-kc",
            "-rc",
            "-pc",
            "-4c",
            "+x -c",
            "+c",
            "--posix -c",
            "--emulate sh -c",
            "--extendedglob -c",
            "--rcfile x -c",
            "--init-file x -c",
            "--restricted -c",
        ] {
            let text = format!("{shell} {options} 'ls # ; git push'");
            assert!(!doubts(&text).is_empty(), "{text:?} must leave a doubt");
        }
        for options in [
            "-i",
            "-is",
            "-si",
            "-i -s",
            "-lis",
            "-o shinstdin",
            "+s",
            "-o",
        ] {
            let text = format!("{shell} {options}{INTO}");
            assert!(!doubts(&text).is_empty(), "{text:?} must leave a doubt");
        }
        // The same behind each program that starts another one.
        for before in [
            "env ",
            "env A=1 ",
            "nohup ",
            "timeout 5 ",
            "xargs ",
            "sh -c \"",
            "find . -exec ",
        ] {
            let after = match before {
                "sh -c \"" => "\"",
                "find . -exec " => " \\;",
                _ => "",
            };
            let whole = |options: &str| format!("{before}{shell} {options} 'ls # x'{after}");
            clear(&whole("-lc"));
            assert!(!doubts(&whole("-ic")).is_empty(), "{:?}", whole("-ic"));
        }
    }
}

/// Each command of a `find` has the variables before it, so many of both would fill the memory.
#[test]
fn a_find_with_many_commands_is_for_a_person_and_stays_small() {
    let text = |count: usize| {
        format!(
            "{}find . {}",
            "A=1 ".repeat(300),
            "-exec a + ".repeat(count)
        )
    };
    let few = read_shell(&text(60));
    assert_eq!(
        (few.parts.len(), few.doubts.len()),
        (61, 0),
        "{:?}",
        few.doubts
    );
    let many = read_shell(&text(600));
    assert!(!many.doubts.is_empty());
    assert!(many.parts.len() < 100, "{}", many.parts.len());
}

/// A substitution that ends on the line of the `<<` cannot be cut by its text, and is no doubt.
#[test]
fn a_substitution_beside_a_document_is_clear() {
    for text in [
        "cat <<E $(a)\nx\nE\nb",
        "cat <<E; echo `a`\nx\nE",
        "echo \"$(cat <<'E'\nit's\nE\n)\"",
        "cat << E\nx\nE",
        "cat <<E\n\\\n\tE\nE\nb",
        "cat <<''\nx\n\nb",
    ] {
        clear(text);
    }
    // One beside the other is no nesting.
    clear(&format!("echo{}", " ${x} \"${y}\"".repeat(30)));
}

fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

#[test]
fn a_word_that_the_shell_would_change_is_not_fixed() {
    // Behind quotes with nothing in them zsh begins the word anew, with the home folder or the path of a program.
    for word in [
        "$x",
        "\"$x\"",
        "*.rs",
        "a?",
        "[ab]",
        "{a,b}",
        "~user/x",
        "$'\\x41'",
        "$\"a\"",
        "$1",
        "$(a)",
        "=ls",
        "${x}",
        "\"\"~/x",
        "''~",
        "\"\"~+",
        "\"\"''~user/x",
        "\"\"=ls",
    ] {
        let script = read_shell(&format!("echo {word}"));
        let part = script
            .parts
            .iter()
            .find(|part| part.words[0].text == "echo")
            .unwrap();
        assert!(!part.words[1].fixed, "{word}");
    }
    let script = clear("ls ~/x '~/x'");
    assert!(script.parts[0].words[1].home && !script.parts[0].words[2].home);
}

/// Behind the `=` of an assignment, and behind a `:` in its value, zsh puts the path of a program in the place of `=ls`. For `/bin/sh` and bash these
/// are plain letters, and so they are for zsh too when it is no assignment.
#[test]
fn a_program_in_an_assignment_is_not_fixed() {
    let all_fixed = |text: &str| {
        let script = clear(text);
        let words = script
            .parts
            .iter()
            .flat_map(|part| part.words.iter().chain(&part.settings));
        words.into_iter().all(|word| word.fixed)
    };
    for changed in [
        "a==ls pwd",
        "a+==ls pwd",
        "a=b:=ls pwd",
        "a=:=ls pwd",
        "a=b:c:=ls:d pwd",
        "a=\"\"=ls pwd",
        "a=b\":\"=ls pwd",
        "a==\"ls\" pwd",
        "b=1 a==ls pwd",
        "export a==ls",
        "export b=1 a=b:=ls",
        "declare a==ls",
        "local a==ls",
        "typeset -r a==ls",
        "readonly a==ls",
        "integer a==1",
        "float a==1",
        "\"export\" a==ls",
        "builtin export a==ls",
        "noglob export a==ls",
        "zsh -c 'export a==ls'",
    ] {
        assert!(!all_fixed(changed), "{changed}");
    }
    for same in [
        "a=b=ls pwd",
        "a=b==ls pwd",
        "a=\\=ls pwd",
        "a='=ls' pwd",
        "a=\"b:=ls\" pwd",
        "a=b:c pwd",
        "export a=b=ls",
        "export 'a==ls'",
        "export \"a\"==ls",
        "echo a==ls b:=ls a=b:=ls",
        "env a==ls pwd",
        "pip install requests==2.31",
        "test a==b",
    ] {
        assert!(all_fixed(same), "{same}");
    }
}

#[test]
fn redirections_are_uses_of_files() {
    let uses = |text: &str| -> Vec<(Access, String)> {
        let script = read_shell(text);
        let all = script.parts.iter().flat_map(|part| &part.files);
        all.map(|(access, word)| (*access, word.text.clone()))
            .collect()
    };
    let write = |name: &str| (Access::Write, name.to_owned());
    let read = |name: &str| (Access::Read, name.to_owned());
    assert_eq!(uses("a > out"), [write("out")]);
    assert_eq!(
        uses("a >out 2>>err <in"),
        [write("out"), write("err"), read("in")]
    );
    assert_eq!(uses("a &> all"), [write("all")]);
    assert_eq!(uses("a >& all"), [write("all")]);
    assert_eq!(uses("a >| x; b <> y"), [write("x"), write("y")]);
    assert_eq!(uses("> έξοδος"), [write("έξοδος")]);
    assert_eq!(uses("(a; b) > x"), [write("x")]);
    assert_eq!(uses("sh -c 'a > x'"), [write("x")]);
    assert!(uses("a 2>&1 >&- <&3").is_empty());
    for text in [
        "a &> all",
        "a &>> all",
        "a > x &> y",
        "a b &> x > y",
        "a >& x",
        "a >&2 2>&-",
        "a 5<&3-",
    ] {
        clear(text);
    }
    // The words of the command do not hold the number of the stream.
    assert_eq!(runs("a 2>x b"), ["a b"]);
}

#[test]
fn variables_and_unknown_arguments_are_marked() {
    let part = |text: &str| {
        let script = read_shell(text);
        script
            .parts
            .into_iter()
            .rfind(|part| !part.wrapper)
            .unwrap()
    };
    assert_eq!(
        part("GIT_SSH_COMMAND=x git fetch").environment,
        ["GIT_SSH_COMMAND"]
    );
    assert_eq!(part("env A=1 B=2 git fetch").environment, ["A", "B"]);
    assert_eq!(part("A=1 sh -c 'git fetch'").environment, ["A"]);
    assert!(part("xargs rm").more_words);
    assert!(part("find . -exec rm {} +").more_words);
    assert!(!part("rm a").more_words);
}

#[test]
fn the_folder_of_each_command_is_followed() {
    let at = |text: &str, name: &str| {
        let script = read_shell(text);
        script
            .parts
            .into_iter()
            .find(|part| part.words[0].text == name)
            .unwrap()
            .folders
    };
    let known =
        |names: &[&str]| Folders::Known(names.iter().map(|name| (*name).to_owned()).collect());
    assert_eq!(at("a", "a"), known(&["."]));
    assert_eq!(at("cd src && a", "a"), known(&["src"]));
    assert_eq!(at("cd src && cd lib && a", "a"), known(&["src/lib"]));
    assert_eq!(at("cd /etc && a", "a"), known(&["/etc"]));
    // The change may have failed, so both folders are possible.
    assert_eq!(at("cd src; a", "a"), known(&[".", "src"]));
    assert_eq!(at("cd src && b; a", "a"), known(&[".", "src"]));
    assert_eq!(at("(cd src && b); a", "a"), known(&["."]));
    assert_eq!(at("env -C src a", "a"), known(&["src"]));
    // A shell takes the last name away, also when it is a link to another place. Other programs follow the link.
    assert_eq!(
        at("cd docs/link/.. && a", "a"),
        known(&["docs/link/..", "docs"])
    );
    assert_eq!(at("cd link && cd .. && a", "a"), known(&["link/..", "."]));
    assert_eq!(at("cd /a/b/../c && a", "a"), known(&["/a/b/../c", "/a/c"]));
    assert_eq!(at("cd ../x && a", "a"), known(&["../x"]));
    assert_eq!(at("env -C link/.. a", "a"), known(&["link/.."]));
    assert_eq!(
        at("cd src && sh -c 'cd lib && a'", "a"),
        known(&["src/lib"])
    );
    for text in [
        // Each change may have failed, so there are more folders than anybody wants to look at.
        "cd b; cd c; cd d; cd e; cd f; a",
        "cd $x && a",
        "cd - && a",
        "pushd x && a",
        "source x && a",
        "eval 'cd x' && a",
        "cd ~ && a",
        "cd && a",
    ] {
        assert_eq!(at(text, "a"), Folders::Unknown, "{text}");
    }
}

/// Letters that name no program, and every character that a shell treats in a special way. Without `/` and with an
/// empty PATH, no text of these can start a program.
fn tail() -> impl Strategy<Value = String> {
    let pieces = prop::sample::select(vec![
        "a", "b", "β", " ", "  ", "'", "\"", "\\", "\n", "\\\n", ";", "&", "|", "$", "(", ")", "<",
        ">", "#", "*", "~", "=", "{", "}", "`", "'a b'", "\"a\"", "\"b;\"", "'\"'", "\\ ", "\\'",
        "!", "-", ",", "?", "[", "]", "%", "^", "\t", "\"\\\\\"", "1", "2", ":", "a=~", "a=b:~",
        "a+=~", "a[1]=~", "--a=~", "~+", "~a", "a=(", "=a", "\"\"", "''",
    ]);
    prop::collection::vec(pieces, 0..12).prop_map(|all| all.concat())
}

/// What can stand behind the `=` of an assignment.
fn value() -> impl Strategy<Value = String> {
    let pieces = prop::sample::select(vec![
        "a", "b", "β", "1", "=", ":", "=a", ":=", "~", "~a", "a=", "\"\"", "''", "\"a\"", "'='",
        "\":\"", "\\=", "\\:", "\\~", "\\\n", "-", "+", ",", "/", ".", "%", "^", "@", "!", "#",
        "' '", "{", "}", "]", "*", "$",
    ]);
    prop::collection::vec(pieces, 0..7).prop_map(|all| all.concat())
}

/// The options that keep a shell away from the files of the person.
fn options(shell: &str) -> &'static [&'static str] {
    if shell.ends_with("zsh") {
        &["-f", "-c"]
    } else {
        &["-c"]
    }
}

fn many(cases: u32) -> ProptestConfig {
    ProptestConfig {
        cases,
        failure_persistence: None,
        ..ProptestConfig::default()
    }
}

/// When the reader says that a text is one plain command, the real shells pass exactly the same words.
#[test]
fn plain_commands_have_the_words_of_the_real_shells() {
    let compared = Cell::new(0);
    let empty = tempfile::tempdir().unwrap();
    let mut runner = TestRunner::new(many(1200));
    let outcome = runner.run(&tail(), |tail| {
        let text = format!("printf '%s\\0' x {tail}");
        let script = read_shell(&text);
        let plain = script.doubts.is_empty()
            && script.parts.len() == 1
            && script.parts[0].files.is_empty()
            && script.parts[0].input.is_none()
            && script.parts[0]
                .words
                .iter()
                .all(|word| word.fixed && !word.home);
        // A text that redirects its own output says nothing about words.
        if !plain || tail.contains(">&") || tail.contains("<&") {
            return Ok(());
        }
        compared.set(compared.get() + 1);
        let words = script.parts[0].words[2..].iter();
        let expected: String = words.map(|word| format!("{}\0", word.text)).collect();
        for shell in ["/bin/sh", "/bin/bash", "/bin/zsh"] {
            if !std::path::Path::new(shell).exists() {
                continue;
            }
            let done = Command::new(shell)
                .args(options(shell))
                .arg(&text)
                .env_clear()
                .env("PATH", "")
                .env("LC_ALL", "en_US.UTF-8")
                .current_dir(empty.path())
                .output()
                .unwrap();
            let found = String::from_utf8_lossy(&done.stdout);
            prop_assert_eq!(found, expected.as_str(), "{} read {:?}", shell, text);
        }
        Ok(())
    });
    outcome.unwrap();
    assert!(
        compared.get() > 150,
        "only {} texts were compared",
        compared.get()
    );
    assert_eq!(
        std::fs::read_dir(empty.path()).unwrap().count(),
        0,
        "a text wrote a file"
    );
}

/// When the reader says that an assignment is fixed, each real shell gives the variable exactly this value.
#[test]
fn a_fixed_assignment_has_the_value_of_the_real_shells() {
    let compared = Cell::new(0);
    let empty = tempfile::tempdir().unwrap();
    let show = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(show.path(), "printf '%s\\0' \"$a\"").unwrap();
    let show = format!(". {}", quote(show.path().to_str().unwrap()));
    // How the assignment is written, and how many words that makes together with it.
    let forms = prop::sample::select(vec![
        ("a={} {show}", 3),
        ("b=1 a={} {show}", 4),
        ("export a={}\n{show}", 4),
        ("readonly b=1 a={}\n{show}", 5),
        ("typeset a={}\n{show}", 4),
    ]);
    let mut runner = TestRunner::new(many(800));
    let outcome = runner.run(&(forms, value()), |((form, count), value)| {
        let text = form.replace("{}", &value).replace("{show}", &show);
        let script = read_shell(&text);
        let words = || {
            let parts = script.parts.iter();
            parts.flat_map(|part| part.settings.iter().chain(&part.words))
        };
        let plain = script.doubts.is_empty()
            && script.parts.iter().all(|part| part.files.is_empty())
            && words().count() == count
            && words().all(|word| word.fixed && !word.home);
        if !plain {
            return Ok(());
        }
        compared.set(compared.get() + 1);
        let expected = words().find_map(|word| word.text.strip_prefix("a="));
        let expected = format!("{}\0", expected.unwrap());
        for shell in ["/bin/sh", "/bin/bash", "/bin/zsh"] {
            if !std::path::Path::new(shell).exists() {
                continue;
            }
            let done = Command::new(shell)
                .args(options(shell))
                .arg(&text)
                .env_clear()
                .env("PATH", "")
                .env("LC_ALL", "en_US.UTF-8")
                .current_dir(empty.path())
                .output()
                .unwrap();
            let found = String::from_utf8_lossy(&done.stdout);
            prop_assert_eq!(found, expected.as_str(), "{} read {:?}", shell, text);
        }
        Ok(())
    });
    outcome.unwrap();
    assert!(
        compared.get() > 200,
        "only {} texts were compared",
        compared.get()
    );
}

/// Options of a shell: plain ones, some that change how it reads a text, and any other letter.
fn shell_options() -> impl Strategy<Value = Vec<String>> {
    let names = prop::sample::select(vec![
        "errexit",
        "nounset",
        "pipefail",
        "xtrace",
        "verbose",
        "noglob",
        "posix",
        "keyword",
        "interactive",
        "interactive_comments",
        "interactive-comments",
        "interactivecomments",
        "shinstdin",
        "extglob",
        "extendedglob",
        "magicequalsubst",
        "braceccl",
        "ignorebraces",
        "kshglob",
        "shwordsplit",
    ]);
    let plain = prop::sample::select(vec![
        "-e", "-u", "-x", "-l", "-f", "-v", "-s", "-n", "-eu", "-lx", "--login", "--norc", "--",
    ]);
    let other = prop::sample::select(vec![
        "-i", "-is", "-li", "-k", "+i", "+s", "--posix", "--no-rcs", "-",
    ]);
    let named = prop::sample::select(vec!["-o", "-euo", "-o", "+o", "-O", "+O", "-oe", "-io"]);
    let one = prop_oneof![
        4 => plain.prop_map(|option| vec![option.to_owned()]),
        2 => other.prop_map(|option| vec![option.to_owned()]),
        1 => "[-+][a-zA-Z0-9]{1,2}".prop_map(|option| vec![option]),
        3 => (named, names).prop_map(|(option, name)| vec![option.to_owned(), name.to_owned()]),
    ];
    prop::collection::vec(one, 0..4).prop_map(|all| all.concat())
}

/// When the reader is sure about a started shell, the real one says what the reader has read, and nothing that it took for a comment. The texts
/// only say a word, in a home with nothing in it.
#[test]
fn a_started_shell_runs_nothing_that_was_read_as_a_comment() {
    let compared = Cell::new(0);
    let empty = tempfile::tempdir().unwrap();
    let shells: Vec<&str> = ["/bin/sh", "/bin/bash", "/bin/zsh", "/bin/dash", "/bin/ksh"]
        .into_iter()
        .filter(|shell| std::path::Path::new(shell).exists())
        .collect();
    let texts = prop::sample::select(vec![
        "echo one # ; echo two",
        "echo one # x\n# echo two",
        "echo one#two",
        "echo a==ls --b==ls",
        "echo 'a''b' \"!c\"",
        "echo a^b c",
    ]);
    let all = (prop::sample::select(shells), shell_options(), 0..3, texts);
    let mut runner = TestRunner::new(many(1500));
    let outcome = runner.run(&all, |(shell, mut options, how, text)| {
        // The text is behind `-c`, behind letters that end with it, or in the input.
        match how {
            0 => options.push("-c".to_owned()),
            1 => options.push("-ec".to_owned()),
            _ => {}
        }
        let start = format!("{shell} {}", options.join(" "));
        let script = read_shell(&match how {
            2 => format!("{start} <<'E'\n{text}\nE"),
            _ => format!("{start} {}", quote(text)),
        });
        let said = script.parts.last().unwrap();
        // Behind a word that is no option there is a file, and no rule knows that one.
        if !script.doubts.is_empty() || said.wrapper || said.words[0].text != "echo" {
            return Ok(());
        }
        compared.set(compared.get() + 1);
        let mut command = Command::new(shell);
        command
            .args(&options)
            .env_clear()
            .env("PATH", "")
            .env("HOME", empty.path())
            .env("LC_ALL", "en_US.UTF-8")
            .current_dir(empty.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if how < 2 {
            command.arg(text);
        }
        let mut child = command.spawn().unwrap();
        // A shell with a text behind `-c`, or without this option, does not read it.
        let input = if how < 2 { "" } else { text };
        let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
        let done = child.wait_with_output().unwrap();
        let found = String::from_utf8_lossy(&done.stdout);
        let expected = format!("{}\n", words(said).strip_prefix("echo ").unwrap());
        // It says nothing when it does not know one of the options, and with `-n`.
        if !found.is_empty() {
            prop_assert_eq!(found, expected, "{} {:?} read {:?}", shell, options, text);
        }
        Ok(())
    });
    outcome.unwrap();
    assert!(
        compared.get() > 300,
        "only {} texts were compared",
        compared.get()
    );
}

proptest! {
    #![proptest_config(many(1500))]

    /// No text makes the reader fail, and a refused command stays visible behind any plain beginning.
    #[test]
    fn any_text_is_read_and_a_later_command_is_found(text in ".{0,60}", start in "[a-z ;&|]{0,20}") {
        prop_assert!(read_shell(&text).parts.len() <= 60);
        let found = runs(&format!("{start}\ngit push"));
        prop_assert!(found.iter().any(|words| words == "git push"), "{:?}: {:?}", start, found);
    }
}
