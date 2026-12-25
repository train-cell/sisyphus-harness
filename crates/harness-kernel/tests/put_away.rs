//! Who puts a part away (plan §10.7, H3: "Archiving declarative plugins follows the Ring 2A gate, executable ones need approval"). The owner
//! may always. The harness itself may only what is text, only while the owner lets such changes go through, and never what somebody has edited.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::Lab;
use common::kills::promote;
use common::machine::{ok, refused};
use serde_json::json;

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
