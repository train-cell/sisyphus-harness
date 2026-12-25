//! The harness is built with the harness, so its own checkout is the project of a run, and there lies the kit that the kernel starts with all
//! rights of the person (plan §6.1, §12, decisions D50 and D55).
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::installed::installation;
use common::machine::{ask, decision, ok, shell, submitted_in};
use common::parts::{PART, RUNS, files, lab, staged};
use serde_json::{Value, json};
use std::fs;
use std::os::unix::fs::symlink;

const KIT: &str = "packages/organ-sdk/src/judge.ts";
const PACKAGE: &str = "node_modules/.pnpm/zod/index.js";
const LINK: &str = "packages/protocol/node_modules/zod";
const OTHER_LINK: &str = "packages/hooks/node_modules/zod";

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
        // The person says yes to a script, and does not see what it does. So only the sandbox is left.
        fs::write(root.join(format!("mine/{at}.sh")), what).unwrap();
        let text = &format!("sh mine/{at}.sh");
        let id = format!("ask-{at}");
        let asked = ask(&mut lab.system, &id, "run-own", lease, text);
        let approval = asked["approval"]["approval_id"].clone();
        ok(
            &mut lab.owner,
            "trust.approval_resolve",
            decision(&approval, true, 0),
        );
        let wish = json!({"command_id": format!("c-{at}"), "run_id": "run-own", "lease_epoch": lease, "request": shell(text), "approval_id": approval});
        let ended = ok(&mut lab.system, "trust.run_sandboxed", wish);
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
