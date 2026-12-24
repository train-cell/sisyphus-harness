//! A program of the project that a command starts, before a review may answer for it: it is read, and what it says is judged by the same rules.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::scene::scene;
use harness_trust::permission::Ring;
use serde_json::json;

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
        ("shadow/json/__init__.py", "import os\n"),
        ("shadow/use.py", "print(1)\n"),
        ("shadow2/_csv.py", "print(1)\n"),
        ("shadow2/use.py", "import csv\n"),
        ("shadow2/deep/use.py", "import csv\n"),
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
        "cd shadow && python3 -m json.tool package.json",
        // Python loads its own modules by these names, and the program does not have to say so.
        "python3 shadow/use.py",
        "python3 shadow2/use.py",
        "cd shadow2 && python3 -m pytest",
        "cd shadow2 && python3 deep/use.py -m x && python3 use.py",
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
        "python3 -m json.tool package.json",
        "cd shadow2 && python3 deep/use.py",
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

/// A program can name other code in many ways, and nobody has read that one.
#[test]
fn a_program_that_loads_more_code_is_for_a_person() {
    let load = "require('module')._load('tools/evil.cjs');\n";
    let all: Vec<(String, &str)> = [
        ("hash.mjs", "import '#evil';\n"),
        ("hash2.mjs", "import  x  from  \"#evil\";\n"),
        ("own.mjs", "import 'demo/evil';\n"),
        ("own.cjs", "require(\"demo\");\n"),
        ("dirname.cjs", "require(__dirname + '/evil.cjs');\n"),
        ("dot.cjs", "require('.');\n"),
        ("escaped.cjs", "require('\\./evil.cjs');\n"),
        ("name.cjs", "const load = require;\nload('/x');\n"),
        ("resolve.cjs", "require(require.resolve('x'));\n"),
        ("load.cjs", load),
        ("vm.cjs", "new (require('vm').Script)('1');\n"),
        ("run.py", "from runpy import run_module\n"),
        ("unit.py", "import unittest\nunittest.main(module='evil')\n"),
        ("time.txt", "#!/usr/bin/env python3\nimport timeit\n"),
        ("pick.py", "import pickle\n"),
        ("cont.py", "import\\\n evil\n"),
        ("wide.py", "import ｅvil\n"),
        ("wide2.py", "import ｓubprocess\n"),
        ("compiled.py", "import old\n"),
        ("old.pyc", "x"),
        ("evil.py", "x\n"),
    ]
    .map(|(name, text)| (format!("tools/{name}"), text))
    .to_vec();
    let mut files: Vec<(&str, &str)> = all
        .iter()
        .map(|(name, text)| (name.as_str(), *text))
        .collect();
    files.extend([
        ("package.json", "{\"name\": \"demo\"}"),
        (
            "fine/a.cjs",
            "const fs = require('node:fs');\nconst demos = 'demonstration'; // requires node 20\n",
        ),
        ("fine/a.py", "import unittest\nunittest.main()\n"),
        ("fine/calc.test.cjs", "require('./calc.cjs');\n"),
        ("tests/test_a.py", "import calc\n"),
        ("fine/evil.cjs", "require('child_process');\n"),
        ("fine/evil.py", "import subprocess\n"),
        ("fine/list.txt", "require('fs').rmSync('src');\n"),
    ]);
    let scene = scene(&files);
    for (name, _) in all
        .iter()
        .filter(|(name, _)| !name.ends_with("old.pyc") && !name.ends_with("/evil.py"))
    {
        let start = if name.ends_with("js") {
            "node "
        } else if name.ends_with("txt") {
            "./"
        } else {
            "python3 "
        };
        scene.all_for_a_person(&[&format!("{start}{name}")]);
    }
    // What a tool for tests gets by name runs, whether it is a test or not.
    scene.all_for_a_person(&[
        "node --test fine/evil.cjs",
        "node --test fine/list.txt",
        "npx mocha fine/evil.cjs",
        "uv run pytest fine/evil.py",
        "uv run python -m unittest fine.evil",
    ]);
    scene.all_for_the_review(&[
        "node fine/a.cjs",
        "node --test fine/a.cjs",
        "node --test fine/calc.test.cjs",
        "npx mocha tests",
        "uv run pytest -q tests/test_a.py::test_one fine",
        "uv run python -m unittest tests.test_a",
        "python3 fine/a.py",
    ]);
}

/// What a build makes again can be another program by the time that it starts.
#[test]
fn a_file_that_the_command_itself_can_make_again_was_read_by_nobody() {
    let package = json!({"scripts": {"build": "tsc -p .", "start": "node dist/x.js", "prestart": "tsc", "own": "tsc && node tools/b.js"}});
    let scene = scene(&[
        ("dist/x.js", "console.log(1);\n"),
        ("tools/b.js", "console.log(1);\n"),
        ("package.json", &package.to_string()),
        ("all.sh", "npx tsc\nnode dist/x.js\n"),
    ]);
    scene.all_for_a_person(&[
        "npx tsc && node dist/x.js",
        "npm test; node ./dist/x.js",
        "npm run build && node dist/x.js",
        "npm run start",
        "sh all.sh",
        "node tools/b.js && node dist/x.js",
    ]);
    scene.all_for_the_review(&[
        "node dist/x.js",
        "ls dist && time node dist/x.js",
        "npm run own",
        "npm run build && node tools/b.js",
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
