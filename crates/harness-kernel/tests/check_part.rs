//! The kernel lets the kit for plugins judge a proposed part and keeps the receipt itself (plan §12, §10.3, H3, decision D50). The kernel,
//! the kit and the program of the plugin are the real ones, and so is the sandbox around it.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::candidates::{wish, written};
use common::evolving::{DAY_MS, Lab, code_of, sha256};
use common::installed::{installation, lab_with_kit};
use common::machine::{ok, refused};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

const METHOD: &str = "promotion.check_part";
/// A check starts a kernel and some thirty programs, and other tests run beside it.
const LONG: Duration = Duration::from_secs(600);
const TEMPLATE: [(&str, &str); 7] = [
    (
        "README.md",
        include_str!("../../../templates/organs/skill_hook_template/README.md"),
    ),
    (
        "SKILL.md",
        include_str!("../../../templates/organs/skill_hook_template/SKILL.md"),
    ),
    (
        "cases.json",
        include_str!("../../../templates/organs/skill_hook_template/cases.json"),
    ),
    (
        "entry.mjs",
        include_str!("../../../templates/organs/skill_hook_template/entry.mjs"),
    ),
    (
        "hook.json",
        include_str!("../../../templates/organs/skill_hook_template/hook.json"),
    ),
    (
        "organ.json",
        include_str!("../../../templates/organs/skill_hook_template/organ.json"),
    ),
    (
        "text-test.json",
        include_str!("../../../templates/organs/skill_hook_template/text-test.json"),
    ),
];

/// Proposes a new part of these files, and gives the digest of its version.
fn proposed(lab: &mut Lab, id: &str, ring: &str, files: &[(&str, &str)]) -> String {
    lab.pass(DAY_MS + 1_000);
    let manifest = written(&lab.home, id, "hook", ring, files);
    let digest = manifest["sha256"].as_str().unwrap().to_owned();
    let staged = json!({"candidate": id, "manifest": manifest});
    ok(&mut lab.system, "store.stage_candidate", staged);
    let lock = json!({"kind": "artifact", "name": id});
    let trial = json!({"cluster_id": format!("case-{id}"), "artifact_id": id, "part": "growth", "run_id": "run-night"});
    let ask = json!({"command_id": format!("trial-{id}"), "locks": [lock], "owner": id, "wait_ms": 0, "trial": trial});
    let begun = ok(&mut lab.system, "guards.acquire_lock", ask);
    let ask = json!({"locks": [lock], "owner": id});
    ok(&mut lab.system, "guards.release_lock", ask);
    let trial_id = begun["trial"]["trial_id"].as_str().unwrap();
    let mut wish = wish(id, id, None, &digest, trial_id);
    wish["cluster_id"] = json!(format!("case-{id}"));
    ok(&mut lab.system, "promotion.propose", wish);
    digest
}

/// The template with other words in one of its files.
fn changed<'a>(name: &str, text: &'a str) -> Vec<(&'a str, &'a str)> {
    TEMPLATE
        .into_iter()
        .map(|(path, old)| (path, if path == name { text } else { old }))
        .collect()
}

fn of(id: &str) -> Value {
    json!({ "candidate_id": id })
}

/// The folders of the checks of this home. They lie among the temporary files, with a name that says whose they are.
fn places(lab: &Lab) -> Vec<PathBuf> {
    let home = lab.home.path().canonicalize().unwrap();
    let prefix = format!("hk-{}-", &sha256(home.to_str().unwrap().as_bytes())[..6]);
    let all = fs::read_dir(std::env::temp_dir()).unwrap();
    all.map(|entry| entry.unwrap())
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(&prefix))
        .map(|entry| entry.path().canonicalize().unwrap())
        .collect()
}

/// Every program that works with this folder.
fn working_in(folder: &Path) -> Vec<String> {
    let listed = Command::new("/bin/ps")
        .args(["-Ao", "pid=,args="])
        .output()
        .unwrap();
    let name = folder.to_str().unwrap();
    String::from_utf8_lossy(&listed.stdout)
        .lines()
        .filter(|line| line.contains(name))
        .map(str::to_owned)
        .collect()
}

fn until(what: &str, mut is_so: impl FnMut() -> bool) {
    let end = Instant::now() + LONG;
    while !is_so() {
        assert!(Instant::now() < end, "never: {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The folder of the check that works now, once its own kernel answers.
fn place_at_work(lab: &Lab) -> PathBuf {
    let mut found = PathBuf::new();
    until("the kernel of a check", || {
        found = places(lab).pop().unwrap_or_default();
        let inner = fs::read_dir(&found).into_iter().flatten().flatten();
        inner
            .map(|entry| entry.path().join("h/run/kernel.sock"))
            .any(|socket| socket.exists())
    });
    found
}

#[test]
fn the_kernel_checks_a_part_itself_and_keeps_the_receipt() {
    let mut lab = lab_with_kit();
    let digest = proposed(&mut lab, "good", "ring_2b", &TEMPLATE);
    let mut ask = of("good");
    ask["command_id"] = json!("check-good");
    let receipt = ok(&mut lab.system, METHOD, ask.clone());
    assert_eq!(receipt["failed"], json!([]));
    assert_eq!(receipt["passed"], true);
    assert_eq!(receipt["candidate_sha256"], json!(digest));
    assert_eq!(receipt["organ_id"], "skill-hook-template");
    assert_eq!(receipt["checks_total"], receipt["checks_passed"]);
    assert!(receipt["checks_total"].as_i64().unwrap() >= 17, "{receipt}");
    assert_eq!(receipt["negative_total"], 11);
    assert_eq!(receipt["negative_refused"], 11);
    let rows = "SELECT count(*) FROM conformance_receipts";
    assert_eq!(lab.count(rows), 1);
    // The same command says the same and starts nothing.
    let begun = Instant::now();
    assert_eq!(ok(&mut lab.system, METHOD, ask), receipt);
    assert!(begun.elapsed() < Duration::from_secs(2));
    assert_eq!(lab.count(rows), 1);
    assert_eq!(places(&lab), Vec::<PathBuf>::new());

    // Another kit is another digest, and the owner may ask too.
    let more = installation(&lab).join("packages/organ-sdk/src/errors.ts");
    let text = fs::read_to_string(&more).unwrap();
    fs::write(&more, format!("{text}// άλλη έκδοση\n")).unwrap();
    let again = ok(&mut lab.owner, METHOD, of("good"));
    assert_eq!(again["passed"], true);
    assert_ne!(again["kit_sha256"], receipt["kit_sha256"]);
    assert_eq!(lab.count(rows), 2);
}

#[test]
fn a_part_that_does_not_pass_has_a_receipt_that_says_why() {
    let mut lab = lab_with_kit();
    // It takes a text with hidden letters, which its own cases say that it refuses.
    let (_, entry) = TEMPLATE
        .into_iter()
        .find(|(path, _)| *path == "entry.mjs")
        .unwrap();
    let blind = entry.replace("if (unseen !== null) throw refuse(unseen);", "");
    assert_ne!(blind, entry);
    proposed(&mut lab, "blind", "ring_2b", &changed("entry.mjs", &blind));
    let receipt = ok(&mut lab.system, METHOD, of("blind"));
    assert_eq!(receipt["passed"], false, "{receipt}");
    assert!(receipt["negative_refused"].as_i64() < receipt["negative_total"].as_i64());
    let failed = receipt["failed"].as_array().unwrap();
    assert!(!failed.is_empty() && failed.iter().all(|one| one["detail"] != ""));

    // A folder that is no plugin at all has one check, and that one is not passed.
    let script = [
        ("SKILL.md", "# Οδηγία\n"),
        ("run.sh", "#!/bin/sh\nexit 0\n"),
    ];
    proposed(&mut lab, "no-plugin", "ring_2b", &script);
    let receipt = ok(&mut lab.system, METHOD, of("no-plugin"));
    assert_eq!(
        (
            receipt["checks_total"].clone(),
            receipt["checks_passed"].clone()
        ),
        (json!(1), json!(0))
    );
    assert_eq!(receipt["failed"][0]["check_id"], "manifest");
    assert!(receipt.get("organ_id").is_none(), "{receipt}");
}

#[test]
fn nobody_brings_a_result_along_and_without_the_kit_there_is_none() {
    let mut lab = Lab::in_its_first_state();
    proposed(&mut lab, "good", "ring_2b", &TEMPLATE);
    for (name, value) in [
        ("passed", json!(true)),
        ("receipt", json!({"passed": true})),
        ("folder", json!("/tmp")),
        ("kit_sha256", json!("a".repeat(64))),
    ] {
        let mut ask = of("good");
        ask[name] = value;
        assert_eq!(
            refused(&mut lab.system, METHOD, ask),
            "ERR_SCHEMA_UNKNOWN_FIELD",
            "{name}"
        );
    }
    assert_eq!(
        refused(&mut lab.system, METHOD, of("nobody")),
        "ERR_NOT_FOUND"
    );
    // This installation has no kit and no Node.
    let answer = lab.system.call(METHOD, of("good"));
    assert_eq!(code_of(&answer), "ERR_KIT_SILENT");
    assert!(
        answer["error"]["message"]
            .as_str()
            .unwrap()
            .contains("scripts/setup.sh")
    );
    let ask = json!({"evolution_enabled": true, "growth_enabled": false});
    ok(&mut lab.owner, "guards.set_killswitch", ask);
    assert_eq!(
        refused(&mut lab.system, METHOD, of("good")),
        "ERR_GROWTH_OFF"
    );
    assert_eq!(lab.count("SELECT count(*) FROM conformance_receipts"), 0);
}

/// The address of a kernel may have about a hundred bytes. Below a folder with a long name the kernel of the kit has none.
#[test]
fn a_kit_that_breaks_off_says_why_and_leaves_no_receipt() {
    let mut lab = lab_with_kit();
    proposed(&mut lab, "good", "ring_2b", &TEMPLATE);
    let deep = tempfile::tempdir().unwrap();
    let deep = deep.path().join("d".repeat(90));
    fs::create_dir(&deep).unwrap();
    lab.again(&[("TMPDIR", deep.to_str().unwrap())]);
    lab.system.wait_up_to(LONG);
    let answer = lab.system.call(METHOD, of("good"));
    assert_eq!(code_of(&answer), "ERR_KIT_SILENT");
    let why = answer["error"]["message"].as_str().unwrap();
    assert!(why.starts_with("the plugin kit: "), "{why}");
    assert!(why.contains("the socket path is "), "{why}");
    assert!(why.contains("ERR_SOCKET_PATH"), "{why}");
    assert_eq!(fs::read_dir(&deep).unwrap().count(), 0);
    assert_eq!(lab.count("SELECT count(*) FROM conformance_receipts"), 0);
    // That was no word about the part.
    lab.again(&[]);
    lab.system.wait_up_to(LONG);
    assert_eq!(ok(&mut lab.system, METHOD, of("good"))["passed"], true);
}

/// What the kit says last, in a copy that says more than the kit does: every check has passed, and beside that stands an error.
#[test]
fn a_report_with_an_error_or_with_a_second_word_behind_it_counts_for_nothing() {
    const REPORT: &str = "${JSON.stringify(report)}";
    let mut lab = lab_with_kit();
    proposed(&mut lab, "good", "ring_2b", &TEMPLATE);
    let judge = installation(&lab).join("packages/organ-sdk/src/judge.ts");
    let kit = fs::read_to_string(&judge).unwrap();
    assert_eq!(kit.matches(REPORT).count(), 1);
    for (said, why) in [
        (
            "${JSON.stringify({ ...report, error: 'ERR_KIT_SILENT', detail: report })}",
            "the plugin kit: it did not say why",
        ),
        (
            "${JSON.stringify({ ...report, error: 'ERR_KIT_SILENT', detail: JSON.stringify(report) })}",
            "the plugin kit: {",
        ),
        // Its time can be over when the report is written already.
        (
            "${JSON.stringify(report)}\\n${JSON.stringify({ error: 'ERR_KIT_SILENT', detail: 'its time is over' })}",
            "the plugin kit gave no answer",
        ),
    ] {
        fs::write(&judge, kit.replace(REPORT, said)).unwrap();
        let answer = lab.system.call(METHOD, of("good"));
        assert_eq!(code_of(&answer), "ERR_KIT_SILENT", "{said}");
        let told = answer["error"]["message"].as_str().unwrap();
        assert!(told.starts_with(why), "{told}");
        assert!(told.chars().count() < 1_100, "{told}");
    }
    assert_eq!(lab.count("SELECT count(*) FROM conformance_receipts"), 0);
}

/// The words of an error can have a place in the home folder in them, which names the person, and a stored secret.
#[test]
fn the_reason_of_a_kit_names_neither_the_home_folder_nor_a_secret() {
    let mut lab = lab_with_kit();
    proposed(&mut lab, "good", "ring_2b", &TEMPLATE);
    let secret = ["the", "probes", "of", "somebody"].join("-");
    let set = json!({"name": "cloud-key", "value": secret});
    ok(&mut lab.owner, "trust.secret_set", set);
    // This copy looks for one of its files in a folder with that name, and it is not there.
    let person = installation(&lab).canonicalize().unwrap();
    let check = person.join("packages/organ-sdk/src/check.ts");
    let text = fs::read_to_string(&check).unwrap();
    let elsewhere = text.replace("./probes/probe.mjs", &format!("./{secret}/probe.mjs"));
    assert_ne!(elsewhere, text);
    fs::write(&check, elsewhere).unwrap();
    lab.again(&[("HOME", person.to_str().unwrap())]);
    lab.system.wait_up_to(LONG);
    let answer = lab.system.call(METHOD, of("good"));
    assert_eq!(code_of(&answer), "ERR_KIT_SILENT");
    let why = answer["error"]["message"].as_str().unwrap();
    assert!(why.contains("(ENOENT)"), "{why}");
    assert!(why.contains("'~/packages/organ-sdk/src/"), "{why}");
    assert!(!why.contains(&secret), "{why}");
    assert!(!why.contains(person.to_str().unwrap()), "{why}");
}

#[test]
fn a_check_that_nobody_waits_for_ends_and_two_do_not_run_at_once() {
    let mut lab = lab_with_kit();
    proposed(&mut lab, "good", "ring_2b", &TEMPLATE);
    let mut gone = lab.home.system();
    let envelope = json!({"jsonrpc": "2.0", "id": "gone", "method": METHOD, "params": of("good")});
    gone.send_raw(&envelope.to_string());
    let place = place_at_work(&lab);
    assert_eq!(refused(&mut lab.system, METHOD, of("good")), "ERR_KIT_BUSY");
    drop(gone);
    until("its folder is gone", || !place.exists());
    assert_eq!(working_in(&place), Vec::<String>::new());
    assert_eq!(lab.count("SELECT count(*) FROM conformance_receipts"), 0);
    // It has left nothing that is in the way of the next one.
    assert_eq!(ok(&mut lab.system, METHOD, of("good"))["passed"], true);
}

#[test]
fn a_kernel_that_is_killed_leaves_no_kit_and_the_next_one_no_folder() {
    let mut lab = lab_with_kit();
    proposed(&mut lab, "good", "ring_2b", &TEMPLATE);
    let mut gone = lab.home.system();
    let envelope = json!({"jsonrpc": "2.0", "id": "gone", "method": METHOD, "params": of("good")});
    gone.send_raw(&envelope.to_string());
    let place = place_at_work(&lab);
    let pid = i32::try_from(lab.kernel.child.id()).unwrap();
    kill(Pid::from_raw(pid), Signal::SIGKILL).unwrap();
    lab.kernel.child.wait().unwrap();
    until("the kit and its kernel are gone", || {
        working_in(&place).is_empty()
    });
    assert!(place.exists());
    lab.again(&[]);
    assert!(!place.exists());
    lab.system.wait_up_to(LONG);
    assert_eq!(ok(&mut lab.system, METHOD, of("good"))["passed"], true);
}
