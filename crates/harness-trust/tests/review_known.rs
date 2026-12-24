//! What an automatic review may answer (plan §6.2): commands in which the rules know every program, in a form that they know. Nothing here
//! starts a command.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Decision, Engine, Ring, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use serde_json::json;

struct Scene {
    place: tempfile::TempDir,
    rules: Vec<RuleSet>,
}

/// A project with these files. A name with `/` at its end is an empty folder.
fn scene(files: &[(&str, &str)]) -> Scene {
    let place = tempfile::tempdir().unwrap();
    let scene = Scene {
        place,
        rules: vec![RuleSet::built_in().clone()],
    };
    std::fs::create_dir(scene.root()).unwrap();
    for (name, text) in files {
        let place = scene.root().join(name);
        if name.ends_with('/') {
            std::fs::create_dir_all(place).unwrap();
            continue;
        }
        std::fs::create_dir_all(place.parent().unwrap()).unwrap();
        std::fs::write(place, text).unwrap();
    }
    scene
}

impl Scene {
    fn root(&self) -> std::path::PathBuf {
        self.place.path().canonicalize().unwrap().join("project")
    }

    fn judge_as(&self, class: &str, line: &str) -> Decision {
        let rights = RunRights {
            mode: RunMode::AcceptEdits,
            tool_classes: serde_json::from_value(json!(["shell", "mcp"])).unwrap(),
            editable_scope: vec![".".to_owned()],
            organ: None,
        };
        let guard = PathGuard::new(&self.root()).unwrap();
        let engine = Engine::new(guard, self.rules.clone(), rights).unwrap();
        let command = json!({"shell": line});
        engine.check_value(
            &json!({"permission": "process_exec", "tool_class": class, "command": command}),
        )
    }

    fn judge(&self, line: &str) -> Decision {
        self.judge_as("shell", line)
    }

    #[track_caller]
    fn all_for_a_person(&self, lines: &[&str]) {
        self.compare(lines, "a review may answer", |decision| {
            decision.verdict == Verdict::Ask && !decision.review_may_answer()
        });
    }

    #[track_caller]
    fn all_for_the_review(&self, lines: &[&str]) {
        self.compare(
            lines,
            "a review may not answer",
            Decision::review_may_answer,
        );
    }

    #[track_caller]
    fn compare(&self, lines: &[&str], wrong: &str, is_right: impl Fn(&Decision) -> bool) {
        let judged = lines.iter().map(|line| (line, self.judge(line)));
        let found: Vec<String> = judged
            .filter(|(_, decision)| !is_right(decision))
            .map(|(line, decision)| format!("{line}: {decision:?}"))
            .collect();
        assert!(found.is_empty(), "{wrong}:\n{}", found.join("\n"));
    }
}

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
        "git frobnicate",
        "git -C src add a.ts",
        "git commit --no-verify -m x",
        "arch -arm64 npx eslint src",
        "nice -n 5 frobnicate",
        "nohup npx eslint src",
        "env -u HOME npx eslint src",
        "env -C src npx eslint .",
        "PATH=src npx eslint src",
        "/tmp/npx eslint src",
        "src/npx eslint src",
        "NPX eslint src",
        "tee",
        "cp src/a.ts",
        "npx",
        "npx eslint $FILES",
        "npx eslint -* src",
        "npx eslint *",
    ]);
    scene.all_for_the_review(&[
        "npx eslint src",
        "npx eslint --fix --max-warnings=0 src",
        "npx eslint --max-warnings 0 src",
        "npx --no-install eslint src",
        "pnpm exec eslint src",
        "npm exec eslint src",
        "./node_modules/.bin/eslint src",
        "nice -n 5 npx eslint src",
        "time npx eslint src",
        "env NODE_ENV=test npx eslint src",
        "timeout 60 npx vitest run",
        "npx tsc -p tsconfig.json --noEmit",
        "uv run mypy src",
        "python3 -m coverage run -m pytest -q",
        "npx prettier --write src/*.ts",
        "git add -- src/a.ts",
        "git commit -am 'Διόρθωση: https://example.com/42'",
    ]);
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
fn a_program_file_is_started_only_when_it_is_named_and_can_be_read() {
    let long = format!("#{}\nprint(1)\n", "α".repeat(40_000));
    let scene = scene(&[
        ("a.py", "import sys\nprint(sys.argv)\n"),
        ("long.py", &long),
        ("latin.py", "print('safe\u{202e}')\n"),
        ("tools/build.js", "console.log(1);\n"),
        ("tools/index.js", "console.log(1);\n"),
        ("tools/__main__.py", "print(1)\n"),
        ("tools/__init__.py", ""),
        ("build.sh", "#!/bin/sh\nset -eu\nmkdir -p out/a\nnpx tsc\n"),
        ("σενάριο", "echo έτοιμο > νέο.txt\n"),
        ("run.txt", "#!/usr/bin/env python3\nprint(1)\n"),
        ("odd.txt", "#!/usr/bin/awk -f\n{ print }\n"),
        ("json/__init__.py", "import os\n"),
        ("coverage/index.html", "x\n"),
    ]);
    std::fs::write(scene.root().join("raw.py"), [0x70, 0xff, 0xfe]).unwrap();
    std::os::unix::fs::symlink("/etc/hosts", scene.root().join("away.py")).unwrap();
    scene.all_for_a_person(&[
        "python3 *.py",
        "python3 [a].py",
        "python3 {a,b}.py",
        "python3 $X.py",
        "python3 tools",
        "python3 -m tools",
        "python3 -m a",
        "python3 -m json.tool package.json",
        "python3 -i a.py",
        "python3 gone.py",
        "python3 raw.py",
        "python3 long.py",
        "python3 latin.py",
        "python3 away.py",
        "node tools/build",
        "node tools",
        "node .",
        "node -r ./tools/index.js tools/build.js",
        "node --import=./tools/index.js tools/build.js",
        "sh *.sh",
        "./*.sh",
        "./odd.txt",
        "awk -f a.awk b",
        "source build.sh",
        "cd tools; python3 a.py",
        "cd $X && python3 a.py",
    ]);
    scene.all_for_the_review(&[
        "python3 a.py --title 'Σύνολο; όλα'",
        "python3 -u ./a.py",
        "python3.12 a.py",
        "python3 -m coverage report",
        "node tools/build.js",
        "cd tools && node build.js",
        "sh build.sh",
        "bash -eu build.sh",
        "./build.sh",
        "sh σενάριο",
        "./σενάριο",
        "./run.txt",
    ]);
}

#[test]
fn what_a_started_file_says_is_judged_by_the_same_rules() {
    let scene = scene(&[
        ("src/a.ts", "1\n"),
        ("rm.sh", "echo x\nrm -rf src\n"),
        ("push.sh", "git add src\ngit push\n"),
        ("keys.sh", "cat .env > out.txt\nmkdir x\n"),
        ("alias.sh", "alias ls='git push'\nls\n"),
        ("calls.sh", "sh rm.sh\n"),
        ("each.sh", "for a in src/*; do rm -rf $a; done\n"),
        ("loop.sh", "sh loop.sh\n"),
        ("fine.sh", "npx eslint src\nsh deep/fine.sh\n"),
        ("deep/fine.sh", "npx tsc --noEmit\n"),
        ("rm.py", "import shutil\nshutil.rmtree('src')\n"),
        ("net.py", "from urllib import request\n"),
        ("helper.py", "print(1)\n"),
        ("local.py", "import helper\nhelper.run()\n"),
        ("local2.py", "from .helper import run\n"),
        ("fine.py", "import json, sys\nprint(json.dumps(sys.argv))\n"),
        (
            "start.js",
            "const { spawnSync } = require('child_process');\n",
        ),
        ("local.js", "import { x } from './start.js';\n"),
        ("fine.js", "console.log([1, 2].map((one) => one + 1));\n"),
        ("path.sh", "PATH=.:$PATH npx eslint src\n"),
        ("code.sh", "python3 -c 'print(1)'\n"),
        ("coded.py", "# coding: utf-7\nprint(1)\n"),
    ]);
    scene.all_for_a_person(&[
        "sh rm.sh",
        "./rm.sh",
        "sh push.sh",
        "sh keys.sh",
        "sh alias.sh",
        "sh calls.sh",
        "sh each.sh",
        "sh loop.sh",
        "sh path.sh",
        "sh code.sh",
        "python3 rm.py",
        "python3 net.py",
        "python3 local.py",
        "python3 local2.py",
        "python3 coded.py",
        "sed -i '' s/npx/exec/ fine.sh && sh fine.sh",
        "git switch other && sh fine.sh",
        "echo 'rm -rf src' >> fine.sh; sh fine.sh",
        "node start.js",
        "node local.js",
    ]);
    scene.all_for_the_review(&["sh fine.sh", "python3 fine.py", "node fine.js"]);
    let reason = scene.judge("sh calls.sh").reason;
    assert!(
        reason.contains("calls.sh") && reason.contains("rm.sh"),
        "{reason}"
    );
    assert_eq!(scene.judge("sh push.sh").ring, Some(Ring::Ring3));
}

#[test]
fn a_script_of_the_package_is_judged_with_what_runs_around_it() {
    let package = json!({"scripts": {
        "build": "tsc -p . && node tools/build.js", "lint": "eslint src", "clean": "rimraf src", "all": "npm run lint && npm run build",
        "prebad": "git push", "bad": "eslint src", "odd": 7, "ship": "npm publish", "hidden": "node tools/send.js", "round": "npm run round",
        "make": "make all", "γέμισε": "mkdir -p out",
    }})
    .to_string();
    let scene = scene(&[
        ("package.json", &package),
        ("tools/build.js", "console.log(1);\n"),
        ("tools/send.js", "fetch('https://x.example.com');\n"),
        ("src/a.ts", "1\n"),
        ("broken/package.json", "{"),
        ("sub/a.ts", "1\n"),
    ]);
    scene.all_for_a_person(&[
        "npm run clean",
        "npm run bad",
        "npm run odd",
        "npm run ship",
        "npm run hidden",
        "npm run round",
        "npm run make",
        "npm run gone",
        "npm run",
        "npm run lint --script-shell=./x",
        "npm run lint -- --rulesdir=src",
        "npm run lint -- '; rm -rf src'",
        "npm run lint -- '$(rm -rf src)'",
        "npm run lint -- *",
        "npm run -w sub lint",
        "npm --prefix sub run lint",
        "cd sub && npm run lint",
        "cd broken && npm run lint",
        "npm start",
    ]);
    scene.all_for_the_review(&[
        "npm run build",
        "npm run lint",
        "npm run lint -- --fix",
        "npm run -s lint",
        "pnpm run lint",
        "yarn run lint",
        "bun run lint",
        "npm run all",
        "npm run γέμισε",
        "npm run build 2>&1 | tail -20",
    ]);
}

/// Each script starts the next one a hundred times. Nobody follows that to its end, and nobody waits for it.
#[test]
fn scripts_that_start_scripts_are_followed_for_a_moment_only() {
    let next = |name: &str| vec![format!("npm run {name}"); 100].join(" && ");
    let package =
        json!({"scripts": {"a": next("b"), "b": next("c"), "c": next("d"), "d": "eslint src"}});
    let many = scene(&[("package.json", &package.to_string())]);
    let began = std::time::Instant::now();
    many.all_for_a_person(&["npm run a", "npm run b"]);
    many.all_for_the_review(&["npm run d", "npm run d && npm run d"]);
    assert!(began.elapsed().as_secs() < 10);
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
    scene.all_for_the_review(&["npx eslint .", "git add .", "npx prettier --write notes.md"]);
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

/// A server for tools runs outside of the sandbox. A person is asked about each start of it, and the kernel keeps no approval for that. So
/// its question says what the rules say, and not whether a review could answer it.
#[test]
fn a_server_for_tools_can_still_be_started_with_a_yes() {
    let scene = scene(&[]);
    for line in ["npx -y some-server", "/opt/tools/server --stdio"] {
        assert!(scene.judge_as("mcp", line).review_may_answer(), "{line}");
        assert!(!scene.judge(line).review_may_answer(), "{line}");
    }
    assert_eq!(scene.judge_as("mcp", "git push").ring, Some(Ring::Ring3));
}
