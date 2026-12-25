//! Who puts a part away (plan §10.7, H3: "Archiving declarative plugins follows the Ring 2A gate, executable ones need approval"). The owner
//! may always. The harness itself may only what is text, only while the owner lets such changes go through, and never what somebody has edited.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{Lab, Task};
use common::kills::promote;
use common::machine::{ok, refused};
use serde_json::{Value, json};
use std::time::Duration;

const RULE: &str = "rule.follow-up";
const AWAY: &str = "store.archive_organ";

#[test]
fn the_harness_puts_only_text_away_and_only_while_the_owner_lets_it() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", RULE, "Κράτα το έργο.");
    let rule = json!({"artifact_id": RULE});
    lab.autopromote(false);
    assert_eq!(
        refused(&mut lab.system, AWAY, rule.clone()),
        "ERR_AUTOPROMOTE_OFF"
    );
    lab.autopromote(true);
    lab.home.switches(false, true);
    assert_eq!(
        refused(&mut lab.system, AWAY, rule.clone()),
        "ERR_EVOLUTION_OFF"
    );
    lab.home.switches(true, true);
    let sealed = "crates/harness-kernel/src/main.rs";
    lab.checkout.write(sealed, "fn main() { loop {} }\n");
    assert_eq!(
        refused(&mut lab.system, AWAY, rule.clone()),
        "ERR_RING0_UNSEALED"
    );
    lab.checkout.write(sealed, "fn main() {}\n");
    assert!(lab.live(RULE).is_some());
    ok(&mut lab.system, AWAY, rule.clone());
    assert_eq!(lab.live(RULE), None);
    // It comes back with the same bytes, whatever the switches say.
    lab.autopromote(false);
    lab.home.switches(false, false);
    ok(&mut lab.system, "store.restore_organ", rule);
    assert!(lab.live(RULE).is_some());
}

#[test]
fn what_runs_and_what_somebody_has_edited_needs_the_owner() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", RULE, "Κράτα το έργο.");
    std::fs::write(lab.live_file(RULE), "Δικό μου κείμενο.").unwrap();
    let rule = json!({"artifact_id": RULE});
    assert_eq!(
        refused(&mut lab.system, AWAY, rule.clone()),
        "ERR_HUMAN_DRIFT_DETECTED"
    );
    // A command that is sent again meets the same wall.
    let named = json!({"artifact_id": RULE, "command_id": "cmd-away"});
    assert_eq!(
        refused(&mut lab.system, AWAY, named),
        "ERR_HUMAN_DRIFT_DETECTED"
    );
    ok(&mut lab.owner, AWAY, rule);
    assert_eq!(lab.live(RULE), None);

    let script = "tool.counts";
    let version = lab.stage_as(script, "hook", "ring_2b", "Μετράει λέξεις.");
    lab.kernel.stop();
    promote(&lab.home, script, &version);
    lab.again(&[]);
    let script = json!({"artifact_id": script});
    assert_eq!(
        refused(&mut lab.system, AWAY, script.clone()),
        "ERR_APPROVAL_REQUIRED"
    );
    ok(&mut lab.owner, AWAY, script);
}

/// Nobody but the owner changes `SOUL.md` (plan H3, `proposed.rs`), so nobody else puts it away. What has no version in use waits for its
/// owner, or a person has laid it there: the gate has not seen it, whatever its ring is.
#[test]
fn the_soul_and_what_is_not_in_use_need_the_owner() {
    let mut lab = Lab::new();
    let version = lab.stage_as("soul", "soul_module", "ring_2a", "Μίλα απλά.");
    lab.kernel.stop();
    promote(&lab.home, "soul", &version);
    lab.again(&[]);
    lab.stage_as("tool.waits", "hook", "ring_2b", "Μετράει λέξεις.");
    lab.stage_as("rule.mine", "prompt_module", "ring_2a", "Κράτα το έργο.");
    let mine = lab.home.path().join("store/artifacts/rule.mine/live");
    std::fs::create_dir_all(&mine).unwrap();
    std::fs::write(mine.join("RULE.md"), "Δικό μου κείμενο.").unwrap();
    for id in ["soul", "tool.waits", "rule.mine"] {
        let one = json!({"artifact_id": id});
        assert_eq!(
            refused(&mut lab.system, AWAY, one.clone()),
            "ERR_APPROVAL_REQUIRED",
            "{id}"
        );
        ok(&mut lab.owner, AWAY, one);
    }
    let nobody = json!({"artifact_id": "rule.nobody"});
    assert_eq!(refused(&mut lab.system, AWAY, nobody), "ERR_NOT_FOUND");
}

/// A part that goes away takes the ground from the change that is on trial: after 20 good sessions it would end as `undecided`.
#[test]
fn nothing_goes_away_while_a_change_of_it_is_open() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", RULE, "Κράτα το έργο.");
    lab.in_use("cand-other", "rule.other", "Γράψε καθαρά.");
    lab.autopromote(true);
    let rule = json!({"artifact_id": RULE});
    let held = |lab: &mut Lab, state: &str| {
        assert_eq!(lab.status("cand-2"), state);
        // The same part in other letters is the same part.
        for id in [RULE, "Rule.Follow-Up"] {
            let answer = lab.system.call(AWAY, json!({"artifact_id": id}));
            let error = &answer["error"];
            assert_eq!(
                error["data"]["code"], "ERR_CANDIDATE_OPEN",
                "{state} {id}: {answer}"
            );
            let said = error["message"].as_str().unwrap();
            assert!(said.contains("cand-2") && said.contains(state), "{said}");
            assert!(said.contains("reject the change"), "{said}");
        }
        assert!(lab.live(RULE).is_some());
    };
    lab.propose("cand-2", RULE, "Κράτα το έργο μικρό.", |_| {});
    held(&mut lab, "staged");
    lab.decide("cand-2", "accept", "owner", 0.0);
    lab.step("promotion.start_shadow", "cand-2");
    held(&mut lab, "awaiting_approval");
    lab.approve("cand-2");
    held(&mut lab, "approved");
    lab.step("promotion.start_shadow", "cand-2");
    held(&mut lab, "shadow");
    lab.step("promotion.start_canary", "cand-2");
    lab.sessions("cand-2", 20, |_| Task::Good);
    held(&mut lab, "canary");
    // A change says nothing about another part.
    ok(&mut lab.system, AWAY, json!({"artifact_id": "rule.other"}));
    // So it ends as its trial says, and then nothing holds the part any more.
    let story = lab.step("promotion.promote", "cand-2");
    assert_eq!(story["status"], "promoted", "{story}");
    ok(&mut lab.system, AWAY, rule);
    assert_eq!(lab.live(RULE), None);
}

#[test]
fn the_owner_puts_a_part_away_or_ends_its_open_change_first() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", RULE, "Κράτα το έργο.");
    lab.in_use("cand-2", "rule.other", "Γράψε καθαρά.");
    lab.autopromote(true);
    lab.propose("cand-3", RULE, "Κράτα το έργο μικρό.", |_| {});
    lab.propose("cand-4", "rule.other", "Γράψε σύντομα.", |_| {});
    ok(&mut lab.owner, AWAY, json!({"artifact_id": RULE}));
    let other = json!({"artifact_id": "rule.other"});
    let code = refused(&mut lab.system, AWAY, other.clone());
    assert_eq!(code, "ERR_CANDIDATE_OPEN");
    let no = json!({"candidate_id": "cand-4", "reason": "Δεν το θέλω."});
    ok(&mut lab.owner, "promotion.reject", no);
    ok(&mut lab.system, AWAY, other);
}

/// Between the look at the open changes and the last file of the part lies a moment. A change that comes then waits, and its version is not
/// live any more. Otherwise it would be open for a part that is gone.
#[test]
fn a_change_that_comes_while_a_part_goes_away_waits_and_finds_no_ground() {
    let point = "kernel.put_away.after_question";
    // A call without a command waits its turn too.
    for named in [json!({"command_id": "away-1"}), json!({})] {
        let mut lab = Lab::new();
        lab.in_use("cand-1", RULE, "Κράτα το έργο.");
        lab.autopromote(true);
        let wish = lab.wish("cand-2", RULE, "Κράτα το έργο μικρό.", |_| {});
        let mut ask = named.clone();
        ask["artifact_id"] = json!(RULE);
        let mut held = lab.held_at(point, AWAY, &ask);
        let mut other = lab.home.system();
        other.send_raw(
            &json!({"jsonrpc": "2.0", "id": "change", "method": "promotion.propose", "params": wish}).to_string(),
        );
        std::thread::sleep(Duration::from_secs(1));
        assert!(!other.has_message(), "{named}: the change did not wait");
        assert!(held.waits());
        let away = held.go_on();
        assert!(away["result"]["archived_sha256"].is_string(), "{away}");
        let told: Value = serde_json::from_str(&other.read_raw().unwrap()).unwrap();
        assert_eq!(told["error"]["data"]["code"], "ERR_STALE_BASE", "{told}");
        assert_eq!(lab.live(RULE), None);
        let open = "SELECT count(*) FROM evolution_candidates WHERE status = 'staged'";
        assert_eq!(lab.count(open), 0);
    }
    // A kernel that is killed there has moved nothing, and the same call does it then.
    let mut lab = Lab::new();
    lab.in_use("cand-1", RULE, "Κράτα το έργο.");
    lab.autopromote(true);
    let ask = json!({"command_id": "away-1", "artifact_id": RULE});
    lab.killed_at(point, AWAY, &ask);
    assert!(lab.live(RULE).is_some());
    ok(&mut lab.system, AWAY, ask);
    assert_eq!(lab.live(RULE), None);
}
