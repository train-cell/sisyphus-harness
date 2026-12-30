//! What an automatic review may answer (plan §6.2): commands in which the rules know every program, in a form that they know. Nothing here
//! starts a command.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::scene::scene;
use harness_trust::permission::Ring;
use harness_trust::rules::{RuleSet, Verdict};

#[test]
fn a_program_an_option_or_a_wrapper_that_no_rule_knows_is_for_a_person() {
    let scene = scene(&[("src/a.ts", "1\n"), ("tsconfig.json", "{}")]);
    scene.all_for_a_person(&[
        "frobnicate src",
        "φτιάξε src",
        "npx frobnicate src",
        "npx eslint --plugin-dir=src src",
        "npx eslint --rulesdir src src",
        "npx eslint -f ./src/a.ts src",
        "npx vitest run --reporter=./src/a.ts",
        "npx prettier --write --plugin=./src/a.ts src",
        "git add --frobnicate src",
        "git add -- src/a.ts",
        "git commit -am 'Διόρθωση: https://example.com/42'",
        "git frobnicate",
        "git -C src add a.ts",
        "git commit --no-verify -m x",
        "arch -arm64 npx eslint src",
        "nice -n 5 frobnicate",
        "nohup npx eslint src",
        "env -u HOME npx eslint src",
        "env -C src npx eslint .",
        "PATH=src npx eslint src",
        // The same: with this option a word like `PATH=src` is a setting wherever it stands. And others change how a later line is read.
        "set -o keyword; npx eslint src PATH=src",
        "set -eo keyword; npx eslint src PATH=src",
        "set -e -o keyword; npx eslint src PATH=src",
        "set -o magicequalsubst; npx eslint src",
        "set -oextendedglob; npx eslint src",
        "set -k; npx eslint src PATH=src",
        "/tmp/npx eslint src",
        "src/npx eslint src",
        "NPX eslint src",
        "tee",
        "cp src/a.ts",
        "npx",
        "npx eslint $FILES",
        "npx eslint -* src",
        "npx eslint *",
        // The name of a reporter that a tool does not bring itself is the name of a module, and `@` names a file with more options.
        "npx playwright test --reporter=noext",
        "npx vitest run --reporter=evil",
        "npx mocha -R evil tests",
        "npx eslint --format=evil src",
        "mypy @args.txt",
        "npx tsc @args.txt",
        "ruff check @args.txt",
        // Without `--` npm takes the option for itself.
        "npm exec prettier -c 'sh a.sh'",
        "node inspect src/a.js",
        "npx tsx watch src/a.ts",
        "git rm src/a.ts",
        "uniq src/a.ts src/b.ts",
    ]);
    scene.all_for_the_review(&[
        "npx eslint src",
        "set -euo pipefail; npx eslint src",
        "set -e -o nounset -o xtrace; npx eslint src",
        "npx eslint --fix --max-warnings=0 src",
        "npx eslint --max-warnings 0 src",
        "npx --no-install eslint src",
        "pnpm exec eslint src",
        "npm exec eslint src",
        "npm exec -- eslint --fix src",
        "npx playwright test --reporter=line",
        "npx vitest run --reporter verbose",
        "npx eslint -f json src",
        "git rm --cached src/a.ts",
        "npx tsc --showConfig | uniq -c",
        "seq 1 10",
        "./node_modules/.bin/eslint src",
        "nice -n 5 npx eslint src",
        "time npx eslint src",
        "env NODE_ENV=test npx eslint src",
        "timeout 60 npx vitest run",
        "npx tsc -p tsconfig.json --noEmit",
        "uv run mypy src",
        "python3 -m coverage run -m pytest -q",
        "npx prettier --write src/*.ts",
    ]);
}

/// `sed` and `awk` have a language of their own, and in both a file can be written in the middle of a harmless line.
#[test]
fn a_script_of_sed_or_awk_that_is_not_plain_is_for_a_person() {
    let scene = scene(&[("in.txt", "1\n"), ("a.ts", "1\n")]);
    scene.all_for_a_person(&[
        "sed 's/[/]/g;#/w a.ts' in.txt",
        "sed -n '/a\\/p;#/w a.ts' in.txt",
        "sed '/a\\/d;a/w a.ts' in.txt",
        "sed 's/[]/]/g;#/w a.ts' in.txt",
        "sed 's/[^/;]/x/;w a.ts' in.txt",
        "sed 's/a/b/;w a.ts' in.txt",
        "awk '{print $1 > 5}' in.txt",
        "awk '{print $1 >> \"a.ts\"}' in.txt",
        "awk '{ if ($1 > 2) print $1 > name }' in.txt",
        "awk '/;/ {printf /;/ > f}' in.txt",
        "awk 'BEGIN {print \"{\" > f}' in.txt",
        "awk '{print \\\n > f}' in.txt",
    ]);
    scene.all_for_the_review(&[
        "sed 's/[0-9][0-9]*/n/g' in.txt",
        "sed 's/[[:space:]]*$//' in.txt",
        "sed -n '/^[α-ω]/p' in.txt",
        "sed 's/a\\/b/c/' in.txt",
        "sed 's,/,-,g' in.txt",
        "awk '$3 > 5' in.txt",
        "awk -F, '$2 >= 10 {print $1}' in.txt",
        "awk '{ if ($1 > 2) print $1 }' in.txt",
    ]);
    // Only the sed of macOS takes the next word for an ending, whatever it is.
    if cfg!(target_os = "macos") {
        scene.all_for_a_person(&["sed -i p 'w a.ts' in.txt", "sed -i 's/1/2/' in.txt"]);
    }
    scene.all_for_the_review(&["sed -i '' 's/1/2/' in.txt", "sed -i.bak 's/1/2/' in.txt"]);
}

#[test]
fn a_program_that_is_written_into_a_command_is_for_a_person() {
    scene(&[("a.py", "print(1)\n")]).all_for_a_person(&[
        "python3 -c 'print(1)'",
        "python3 -uc 'print(1)'",
        "python3 -c'print(1)'",
        "python3 -",
        "python3",
        "echo 'print(1)' | python3",
        "python3 - <<'X'\nprint(1)\nX",
        "python3 <<< 'print(1)'",
        "python3 < a.py",
        "node -e 'console.log(1)'",
        "node -pe 1",
        "node --eval='1'",
        "node",
        "perl -le 'print 1'",
        "ruby -e 'puts 1'",
        "sh -c 'npx eslint .'",
        "sh <<'X'\nnpx eslint .\nX",
        "bash -ec 'npx eslint .'",
        "npx tsx -e 1",
        "echo a.py | xargs python3",
        "make",
        "just build",
        "rake test",
    ]);
}

#[test]
fn what_is_there_is_not_written_over() {
    let scene = scene(&[
        ("a.ts", "1\n"),
        ("b.ts", "2\n"),
        ("src/a.ts", "3\n"),
        ("έγγραφα/α.md", "4\n"),
        ("dist/a.ts", "5\n"),
        ("out/", ""),
        ("new/", ""),
    ]);
    std::os::unix::fs::symlink("src", scene.root().join("target")).unwrap();
    scene.all_for_a_person(&[
        "cp a.ts b.ts",
        "cp a.ts src",
        "cp a.ts src/a.ts",
        "cp -R src/. .",
        "cp *.ts new",
        "mv a.ts b.ts",
        "mv a.ts src/",
        "mv a.ts dist/c.ts",
        "mv src dist/old && rm -rf dist",
        "mv έγγραφα out && rm -rf out",
        "git mv src dist/old",
        "cp a.ts c.ts; mv b.ts c.ts",
        "npx tsc --showConfig > a.ts",
        "npx tsc --showConfig | tee a.ts",
        "npx tsc > c.ts; npx tsc > c.ts",
        "npx tsc >> c.ts > a.ts",
        "npx tsc > a.ts 2>> c.ts",
        "tar -czf a.ts src",
        "tar -xzf x.tgz",
        "rm -rf target/",
        "rm -rf dist/../src",
        // Who installs a package is a person, and what is there is started by another name.
        "rm -rf node_modules",
        "cp a.ts node_modules/.bin/tsc",
        "mkdir -p Node_Modules/x",
        "npx tsc > .venv/bin/python",
        "tar czf site-packages/x.tgz src",
        // A later part can meet what an earlier one has made, and the disk knows one name for both.
        "mv a.ts n2; mv b.ts N2",
        "mkdir d && mv a.ts d && mv b.ts d/a.ts",
        "mkdir d; mv a.ts d; date > D/a.ts",
        "cp -R src new && cp a.ts new/src/a.ts",
        "mv src s2 && cp b.ts s2/a.ts",
        // What is in this folder runs by itself.
        "mkdir -p .husky && cp a.ts .husky",
        "mkdir .github && cp -R src .github/workflows",
        "cp -R src .Husky",
        "sed -i '' d a.ts",
    ]);
    scene.all_for_the_review(&[
        "cp a.ts c.ts",
        "cp a.ts new",
        "cp -R src src2",
        "cp a.ts dist/a.ts",
        "mv a.ts c.ts",
        "mv a.ts new/",
        "mv έγγραφα κείμενα",
        "mkdir -p lib && mv a.ts b.ts lib",
        "mkdir -p lib/τμήμα; cp a.ts lib/τμήμα; cp b.ts lib/τμήμα",
        "npx tsc --showConfig > c.txt",
        "npx tsc --showConfig > out/c.txt",
        "npx tsc --showConfig > /dev/null",
        "npx tsc --showConfig > dist/a.ts",
        "npx tsc --showConfig | tee c.txt",
        "tar -czf out/x.tgz src",
        "tar czf x.tgz src",
        "rm -rf dist",
        "rm -rf ./dist out",
        "sed -i '' 's/1/2/' a.ts",
        "npx tsc >> a.ts",
    ]);
}

#[test]
fn a_file_that_git_would_take_back_is_no_branch() {
    let scene = scene(&[("Makefile", "x\n"), ("src/a.ts", "1\n")]);
    scene.all_for_a_person(&[
        "git checkout Makefile",
        "git checkout src",
        "git checkout main src",
        "git checkout '*.ts'",
        "git checkout ':/src'",
        "git checkout -- main",
        "cd src && git checkout a.ts",
    ]);
    scene.all_for_the_review(&[
        "git checkout main",
        "git checkout διόρθωση/σύνολο",
        "git checkout -b fix main",
        "git switch main",
    ]);
}

#[test]
fn only_a_person_touches_files_of_ring_0_and_of_ring_2b_or_starts_them() {
    let scene = scene(&[
        (
            "policy/ring0.toml",
            include_str!("../../../policy/ring0.toml"),
        ),
        (
            "crates/harness-trust/Cargo.toml",
            "[package]\nname = \"harness-trust\"\n",
        ),
        ("crates/harness-trust/src/lib.rs", "x\n"),
        ("scripts/seal_ring0.sh", "#!/bin/sh\nmkdir -p out\n"),
        ("notes.md", "x\n"),
        (".husky/pre-commit", "x\n"),
        ("tools/.vscode/tasks.json", "x\n"),
        (
            "package.json",
            "{\"scripts\": {\"seal\": \"sh scripts/seal_ring0.sh\"}}",
        ),
    ]);
    let ring = |lines: &[&str], ring: Ring| {
        for line in lines {
            let decision = scene.judge(line);
            assert_eq!(
                (decision.verdict, decision.ring),
                (Verdict::Ask, Some(ring)),
                "{line}: {decision:?}"
            );
            assert!(!decision.review_may_answer(), "{line}");
        }
    };
    ring(
        &[
            "sed -i '' s/a/b/ policy/ring0.toml",
            "mv policy/ring0.toml notes2.md",
            "mv policy out",
            "mkdir policy/x",
            "touch policy/new.json",
            "chmod -x scripts/seal_ring0.sh",
            "tee crates/harness-trust/src/new.rs < notes.md",
            "npx prettier --write crates/harness-trust/src/lib.rs",
            "git mv policy/ring0.toml x",
            "git add policy/ring0.toml",
            "scripts/seal_ring0.sh",
            "./scripts/seal_ring0.sh",
            "sh scripts/seal_ring0.sh",
            "npm run seal",
        ],
        Ring::Ring0,
    );
    ring(
        &[
            "cp notes.md AGENTS.md",
            "cp notes.md .vscode/tasks.json",
            "mv notes.md CLAUDE.md",
            "sed -i '' s/a/b/ .husky/pre-commit",
            "npx prettier --write AGENTS.md",
            "mv .husky x",
            "mv tools other",
            "cp -R tools other",
        ],
        Ring::Ring2b,
    );
    // Reading such a file changes nothing, and the project itself holds it always.
    for line in [
        "cat policy/ring0.toml",
        "grep -r x policy",
        "git diff",
        "cargo test crates/harness-trust",
    ] {
        assert_eq!(scene.judge(line).verdict, Verdict::Allow, "{line}");
    }
    scene.all_for_the_review(&["npx eslint .", "npx prettier --write notes.md"]);
}

#[test]
fn a_question_that_the_owner_has_written_is_for_a_person() {
    let mut scene = scene(&[("infra/a.tf", "x\n"), ("src/a.ts", "1\n")]);
    scene.all_for_the_review(&["mkdir a", "sed -i '' s/a/b/ infra/a.tf"]);
    let rules = scene.place.path().join("rules.toml");
    let text = r#"
version = 1
policy_version = "1.0.0"
[[command]]
id = "folders"
decision = "ask"
prefix = ["mkdir"]
reason = "Ρώτα με πρώτα."
match = ["mkdir a"]
not_match = ["ls"]
[[path]]
id = "infra"
decision = "ask"
globs = ["infra/**"]
reason = "Ask me first."
match = ["infra/a.tf"]
not_match = ["src/a.ts"]
"#;
    std::fs::write(&rules, text).unwrap();
    scene.rules.push(RuleSet::load(&rules).unwrap());
    scene.all_for_a_person(&[
        "mkdir a",
        "npx eslint src && mkdir a",
        "sed -i '' s/a/b/ infra/a.tf",
    ]);
    let decision = scene.judge("npx eslint src && mkdir a");
    assert_eq!(
        (decision.rule_id.as_str(), decision.reason.as_str()),
        ("folders", "Ρώτα με πρώτα.")
    );
    scene.all_for_the_review(&["npx eslint src"]);
}

/// A server for tools runs outside of the sandbox. A person is asked about each start of it, and the program that asks brings no approval of
/// the kernel. So the question says what the rules say, and `trust.review_allow` refuses such a server by itself.
#[test]
fn a_server_for_tools_can_still_be_started_with_a_yes() {
    let scene = scene(&[]);
    for line in ["npx -y some-server", "/opt/tools/server --stdio"] {
        assert!(scene.judge_as("mcp", line).review_may_answer(), "{line}");
        assert!(!scene.judge(line).review_may_answer(), "{line}");
    }
    assert_eq!(scene.judge_as("mcp", "git push").ring, Some(Ring::Ring3));
}
