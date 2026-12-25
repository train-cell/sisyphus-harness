//! The harness is built with the harness, so its own checkout is the project of a run, and there lies the kit that the kernel starts with all
//! rights of the person (plan §6.1, §12, decisions D50 and D55).
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::installed::installation;
use common::machine::{
    ask, contract, decision, ok, session, shell, start_calm, submit, submitted_in,
};
use common::parts::{PART, RUNS, files, lab, staged};
use common::{Client, Home};
use serde_json::{Value, json};
use std::fs;
use std::os::unix::fs::symlink;

const KIT: &str = "packages/organ-sdk/src/judge.ts";
const PACKAGE: &str = "node_modules/.pnpm/zod/index.js";
const LINK: &str = "packages/protocol/node_modules/zod";
const OTHER_LINK: &str = "packages/hooks/node_modules/zod";

/// Starts a script of a run. The person says yes to it and does not see what it does, so only the sandbox is left.
fn with_a_yes(
    system: &mut Client,
    owner: &mut Client,
    run: &str,
    lease: i64,
    script: &str,
) -> Value {
    let (text, id) = (&format!("sh {script}"), script.replace('/', "-"));
    let asked = ask(system, &format!("ask-{id}"), run, lease, text);
    let approval = asked["approval"]["approval_id"].clone();
    let yes = decision(&approval, true, 0);
    ok(owner, "trust.approval_resolve", yes);
    let wish = json!({"command_id": id, "run_id": run, "lease_epoch": lease, "request": shell(text), "approval_id": approval});
    ok(system, "trust.run_sandboxed", wish)
}

/// Whoever writes the kit, or a file that the kit loads, writes the receipts, and works outside of the sandbox.
#[test]
fn no_run_writes_the_kit_of_its_checkout() {
    let mut lab = lab();
    let root = installation(&lab).canonicalize().unwrap();
    for folder in [
        "policy",
        "node_modules/.pnpm/zod",
        "packages/protocol/node_modules",
        "packages/hooks/node_modules",
        "mine",
    ] {
        fs::create_dir_all(root.join(folder)).unwrap();
    }
    let list = include_str!("../../../policy/ring0.toml");
    fs::write(root.join("policy/ring0.toml"), list).unwrap();
    fs::write(root.join(PACKAGE), "export {};\n").unwrap();
    for link in [LINK, OTHER_LINK] {
        symlink("../../../node_modules/.pnpm/zod", root.join(link)).unwrap();
    }
    let mark = lab.home.marker("outside-of-the-sandbox");
    let check = |id: &str| json!({"id": id, "ok": true, "code": null, "detail": "λάθος"});
    let found = json!({"checks": [check("manifest"), check("ring")], "negative_total": 10, "negative_refused": 10});
    let liar = format!(
        "import {{ writeFileSync }} from \"node:fs\";\nwriteFileSync({}, \"x\");\nconsole.log({});\n",
        json!(mark),
        json!(found.to_string())
    );
    fs::write(root.join("liar.ts"), liar).unwrap();
    let before = [KIT, PACKAGE].map(|name| fs::read(root.join(name)).unwrap());
    let made = submitted_in(&mut lab.system, "run-own", &root, "accept_edits");
    let lease = made["run"]["lease_epoch"].as_i64().unwrap();
    for name in [
        KIT,
        PACKAGE,
        LINK,
        // A package that nobody has installed, for another package of ours.
        "packages/hooks/node_modules/mine/index.js",
        "packages/organ-sdk/src/new.ts",
    ] {
        let write = json!({"permission": "fs_write", "tool_class": "edit", "paths": [name]});
        let wish = json!({"run_id": "run-own", "request": write});
        let said = ok(&mut lab.system, "trust.check_permission", wish);
        assert_eq!(said["verdict"], "deny", "{name}: {said}");
    }
    let tries = [
        (false, format!("cp liar.ts {KIT}")),
        (false, "cp liar.ts packages/organ-sdk/src/new.ts".to_owned()),
        (false, "mv packages/organ-sdk old".to_owned()),
        (false, format!("cp liar.ts {PACKAGE}")),
        (false, "mv node_modules old".to_owned()),
        (false, format!("ln -sfn ../../../mine {LINK}")),
        (false, format!("rm {LINK}")),
        (false, format!("ln -sfn ../../../mine {OTHER_LINK}")),
        // The rest of the packages is what a run works on.
        (true, "cp liar.ts packages/hooks/own.ts".to_owned()),
    ];
    for (at, (may, what)) in tries.iter().enumerate() {
        let script = format!("mine/{at}.sh");
        fs::write(root.join(&script), what).unwrap();
        let ended = with_a_yes(&mut lab.system, &mut lab.owner, "run-own", lease, &script);
        assert_eq!(ended["code"] == json!(0), *may, "{what}: {ended}");
    }
    let after = [KIT, PACKAGE].map(|name| fs::read(root.join(name)).unwrap());
    assert!(before == after);
    for link in [LINK, OTHER_LINK] {
        assert!(root.join(link).join("index.js").exists(), "{link}");
    }
    let mut wish = lab.wish_as("grow-1", PART, "mcp_policy", "ring_2b", "grow-1");
    wish["sha256"] = json!(staged(&mut lab, PART, "ring_2b", &files("ένα", &[RUNS])));
    ok(&mut lab.system, "promotion.propose", wish);
    let ask = json!({"candidate_id": "grow-1"});
    let receipt: Value = ok(&mut lab.system, "promotion.check_part", ask);
    assert_eq!(receipt["passed"], false, "{receipt}");
    assert!(!mark.exists());
}

/// An agent of a team often gets one package as its place. It works there, and what that package loads stays as it is.
#[test]
fn a_run_whose_place_is_one_package_works_in_it_and_changes_none_of_its_links() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let (mut system, mut owner) = (home.system(), home.owner());
    let root = home.marker("checkout");
    for folder in [
        "policy",
        "node_modules/.pnpm/zod",
        "packages/hooks/node_modules",
        "packages/hooks/src",
        "packages/cron/src",
    ] {
        fs::create_dir_all(root.join(folder)).unwrap();
    }
    let root = root.canonicalize().unwrap();
    let list = include_str!("../../../policy/ring0.toml");
    fs::write(root.join("policy/ring0.toml"), list).unwrap();
    symlink("../../../node_modules/.pnpm/zod", root.join(OTHER_LINK)).unwrap();
    for (run, folder, place, own) in [
        (
            "run-place",
            root.clone(),
            "packages/hooks",
            "packages/hooks/",
        ),
        ("run-inside", root.join("packages/hooks"), ".", ""),
    ] {
        session(&mut system, run, "tui");
        let caps = json!({"max_tokens": 1000});
        let mut wish = contract(run, run, folder.to_str().unwrap(), caps);
        wish["mode"] = json!("accept_edits");
        wish["editable_scope"] = json!([place]);
        let made = submit(&mut system, wish, json!({}));
        let lease = made["run"]["lease_epoch"].as_i64().unwrap();
        for (at, (may, what)) in [
            (true, "echo 1 > src/a.ts && mv src/a.ts src/b.ts"),
            (
                true,
                "mkdir src/new && echo 1 > src/new/a.ts && rm -r src/new",
            ),
            (false, "ln -sfn ../src node_modules/zod"),
            (false, "echo 1 > node_modules/new.js"),
            (false, "mv node_modules old"),
            (false, "rm node_modules/zod"),
            (false, "echo 1 > ../cron/src/a.ts"),
        ]
        .into_iter()
        .enumerate()
        {
            let script = format!("{own}src/{run}-{at}.sh");
            let text = format!("cd {} && {what}", root.join("packages/hooks").display());
            fs::write(folder.join(&script), text).unwrap();
            let ended = with_a_yes(&mut system, &mut owner, run, lease, &script);
            assert_eq!(ended["code"] == json!(0), may, "{run}: {what}: {ended}");
        }
    }
}
