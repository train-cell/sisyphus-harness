//! Many small losses, and the way back to the last good state (plan §10.4 "Drift check", Appendix J4), on the real kernel.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::evolving::{DAY_MS, Lab, Task};
use common::machine::{ok, refused};
use harness_ledger::evolution::goods::{self, Compared, Verdict};
use serde_json::{Value, json};

const PROMOTE: &str = "promotion.promote";

fn last_good(lab: &mut Lab) -> Value {
    ok(&mut lab.owner, "store.last_good", json!({}))
}

fn keep(lab: &mut Lab) -> Value {
    let seen = last_good(lab)["live_sha256"].clone();
    ok(
        &mut lab.owner,
        "store.keep_good",
        json!({"live_sha256": seen}),
    )
}

fn restore(lab: &mut Lab, state: &Value) -> Value {
    let ask = json!({"state_id": state["state_id"]});
    ok(&mut lab.owner, "store.restore_good", ask)
}

fn names(steps: &Value) -> Vec<&str> {
    let steps = steps.as_array().unwrap().iter();
    steps
        .map(|one| one["artifact_id"].as_str().unwrap())
        .collect()
}

#[test]
fn many_small_losses_are_found_and_taken_back_together() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    lab.in_use("cand-2", "rule.two", "Μίλα ελληνικά.");
    let state = keep(&mut lab);
    assert_eq!(state["why"], "owner");
    let good = lab.live_files();
    // Each of them is a loss that the gate cannot tell from noise.
    lab.in_use_with("cand-3", "rule.one", "Κράτα και τον κλάδο.", -0.02);
    lab.in_use_with("cand-4", "rule.three", "Γράφε σύντομα.", -0.02);
    assert_eq!(last_good(&mut lab)["due"], Value::Null);
    lab.in_use_with("cand-5", "rule.one", "Κράτα και το αρχείο.", -0.02);
    let now = last_good(&mut lab);
    assert_eq!(now["due"], "losses", "{now}");
    assert_eq!(
        now["since"]["changes"],
        json!(["cand-5", "cand-4", "cand-3"])
    );
    assert_eq!(names(&now["back"]["parts"]), ["rule.one", "rule.three"]);
    // Nothing goes on by itself until somebody has looked at all of them together.
    lab.accepted("cand-6", "rule.four", "Κάτι ακόμη.");
    let shadow = "promotion.start_shadow";
    assert_eq!(lab.step_refused(shadow, "cand-6"), "ERR_DRIFT_CHECK_DUE");
    let check = ok(&mut lab.system, "promotion.drift_check", json!({}));
    assert_eq!(
        (&check["due"], &check["state"]),
        (&now["due"], &now["state"])
    );
    assert_eq!(check["live_sha256"], now["live_sha256"]);
    // Nobody but the owner goes back or says that it is good.
    for (method, ask) in [
        ("store.restore_good", json!({"state_id": state["state_id"]})),
        (
            "store.keep_good",
            json!({"live_sha256": now["live_sha256"]}),
        ),
    ] {
        assert_eq!(refused(&mut lab.system, method, ask), "ERR_DENIED");
    }
    // Everything is off, no model answers and Ring 0 is open. The way back needs none of it.
    lab.home.switches(false, false);
    lab.autopromote(false);
    lab.checkout.write("Cargo.lock", "version = 5\n");
    let done = restore(&mut lab, &state);
    assert_eq!(
        (names(&done["parts"]), &done["left"]),
        (vec!["rule.one", "rule.three"], &json!([]))
    );
    assert_eq!(lab.live_files(), good, "byte for byte");
    for id in ["cand-3", "cand-4", "cand-5"] {
        let story = lab.story(id);
        assert_eq!(story["status"], "rolled_back", "{story}");
        assert!(
            story["reason"]
                .as_str()
                .unwrap()
                .contains("last good state")
        );
    }
    let now = last_good(&mut lab);
    assert_eq!(
        (&now["due"], names(&now["back"]["parts"])),
        (&Value::Null, vec![])
    );
}

#[test]
fn a_file_that_a_person_has_edited_stays_and_is_named() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    let state = keep(&mut lab);
    lab.in_use("cand-2", "rule.two", "Μίλα ελληνικά.");
    lab.in_use_with("cand-3", "rule.one", "Κράτα και τον κλάδο.", -0.06);
    std::fs::write(lab.live_file("rule.one"), "Δικά μου λόγια.\n").unwrap();
    let shown = last_good(&mut lab)["back"].clone();
    assert_eq!(
        (names(&shown["parts"]), names(&shown["left"])),
        (vec!["rule.two"], vec!["rule.one"])
    );
    let done = restore(&mut lab, &state);
    assert_eq!(done["parts"], shown["parts"]);
    assert_eq!(done["left"][0]["code"], "ERR_HUMAN_DRIFT_DETECTED");
    assert_eq!(
        lab.live_files().into_values().collect::<Vec<_>>(),
        ["Δικά μου λόγια.\n"]
    );
    // It is still there, so nothing goes on by itself, until the owner says that it is good.
    assert_eq!(last_good(&mut lab)["due"], "losses");
    let state = keep(&mut lab);
    assert_eq!(state["items"].as_object().unwrap().len(), 1);
    assert_eq!(last_good(&mut lab)["due"], Value::Null);
}

/// The way back is there for the day on which something is wrong. So whatever is wrong with one part, the others go back.
#[test]
fn one_part_that_cannot_go_back_is_named_and_all_others_go() {
    for harm in ["cut off", "pointer"] {
        let mut lab = Lab::new();
        for (id, part) in [
            ("cand-1", "rule.alpha"),
            ("cand-2", "rule.stuck"),
            ("cand-3", "rule.zeta"),
        ] {
            lab.in_use(id, part, &format!("Κράτα το έργο {part}."));
        }
        let state = keep(&mut lab);
        let good = lab.live_files();
        lab.in_use("cand-4", "rule.alpha", "Κακό άλφα.");
        lab.in_use("cand-5", "rule.zeta", "Κακό ζήτα.");
        let code = if harm == "cut off" {
            lab.in_canary("cand-6", "rule.stuck", "Κακό στη μέση.");
            lab.sessions("cand-6", 20, |_| Task::Good);
            let ask = json!({"command_id": "cut", "candidate_id": "cand-6"});
            lab.dead_at("store.switch.after_replace", PROMOTE, &ask);
            std::fs::write(lab.live_file("rule.stuck"), "Δικά μου λόγια.\n").unwrap();
            lab.next_kernel();
            "ERR_RECONCILE_REQUIRED"
        } else {
            let live = lab.live_file("rule.stuck");
            let part = live.ancestors().nth(2).unwrap();
            std::fs::write(part.join("current"), "κάτι άλλο\n").unwrap();
            "ERR_ARTIFACT_CORRUPT"
        };
        let shown = last_good(&mut lab)["back"].clone();
        assert_eq!(
            names(&shown["parts"]),
            ["rule.alpha", "rule.zeta"],
            "{harm}"
        );
        assert_eq!(names(&shown["left"]), ["rule.stuck"], "{harm}");
        let done = restore(&mut lab, &state);
        assert_eq!(done["parts"], shown["parts"], "{harm}");
        assert_eq!(names(&done["left"]), ["rule.stuck"], "{harm}");
        assert_eq!(done["left"][0]["code"], code, "{harm}: {done}");
        let is_another = |name: &String| !name.contains("rule.stuck");
        let others = |files: std::collections::BTreeMap<String, String>| -> Vec<(String, String)> {
            files
                .into_iter()
                .filter(|(name, _)| is_another(name))
                .collect()
        };
        assert_eq!(others(lab.live_files()), others(good), "{harm}");
        // It is at its end, so nothing waits for the one part.
        assert_eq!(
            lab.count("SELECT count(*) FROM restores WHERE ended_at IS NULL"),
            0
        );
        assert_eq!(
            names(&restore(&mut lab, &state)["parts"]),
            Vec::<&str>::new()
        );
    }
}

/// Nobody waits for the answer of a way back that the start ends. What stays is told to whoever looks at the health of the kernel.
#[test]
fn what_stays_when_a_start_ends_the_way_back_is_told() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    lab.in_use("cand-2", "rule.two", "Μίλα ελληνικά.");
    let state = keep(&mut lab);
    lab.in_use("cand-3", "rule.one", "Κακό ένα.");
    lab.in_use("cand-4", "rule.two", "Κακό δύο.");
    let ask = json!({"command_id": "back", "state_id": state["state_id"]});
    lab.dead_at("kernel.restore.after_plan", "store.restore_good", &ask);
    std::fs::write(lab.live_file("rule.two"), "Δικά μου λόγια.\n").unwrap();
    lab.next_kernel();
    let both = ["cand-3", "cand-4"].map(|id| lab.status(id));
    assert_eq!(both, ["rolled_back", "promoted"]);
    let troubles = lab.troubles();
    assert_eq!(troubles.len(), 1, "{troubles:?}");
    assert_eq!(troubles[0]["artifact_id"], "rule.two", "{troubles:?}");
}

/// The part was changed and put away since then. It has to come out again with the version of the good state, and not with the bad one.
#[test]
fn a_part_that_was_put_away_comes_back_as_it_was_in_the_good_state() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    lab.in_use("cand-2", "rule.two", "Μίλα ελληνικά.");
    let good = lab.live_files();
    let state = keep(&mut lab);
    lab.in_use("cand-3", "rule.one", "Ξέχνα το έργο.");
    for part in ["rule.one", "rule.two"] {
        let ask = json!({"artifact_id": part});
        ok(&mut lab.owner, "store.archive_organ", ask);
    }
    assert!(lab.live_files().is_empty());
    let shown = last_good(&mut lab)["back"].clone();
    // It says from which version each of them goes back.
    let from = |part: &str, id: &str| json!({"artifact_id": part, "from_sha256": lab.wished(id), "to_sha256": state["items"][part]});
    assert_eq!(
        shown["parts"],
        json!([from("rule.one", "cand-3"), from("rule.two", "cand-2")])
    );
    let done = restore(&mut lab, &state);
    assert_eq!(
        (&done["parts"], &done["left"]),
        (&shown["parts"], &json!([]))
    );
    assert_eq!(lab.live_files(), good);
    assert_eq!(lab.status("cand-3"), "rolled_back");
    assert_eq!(lab.open_rows(), 0);
}

/// The last word of the owner about this part is that it is off. The way back moves the others and names it.
#[test]
fn a_part_that_the_owner_turned_off_stays_off_on_the_way_back() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    lab.in_use("cand-2", "rule.two", "Μίλα ελληνικά.");
    let state = keep(&mut lab);
    lab.in_use("cand-3", "rule.one", "Ξέχνα το έργο.");
    let off = json!({"artifact_id": "rule.two"});
    ok(&mut lab.owner, "store.disable_organ", off);
    let shown = last_good(&mut lab)["back"].clone();
    let done = restore(&mut lab, &state);
    assert_eq!(
        (&done["parts"], &done["left"]),
        (&shown["parts"], &shown["left"])
    );
    assert_eq!(names(&done["parts"]), ["rule.one"]);
    assert_eq!(names(&done["left"]), ["rule.two"]);
    assert_eq!(done["left"][0]["code"], "ERR_INVALID_TRANSITION");
    assert_eq!(lab.live_files().len(), 1);
    let organs = ok(&mut lab.owner, "store.list_organs", json!({}));
    assert_eq!(organs["disabled"], json!(["rule.two"]));
    assert_eq!(lab.open_rows(), 0);
}

/// The gate can need minutes to read the runs. Nobody waits for it who wants to take something back.
#[test]
fn an_undo_does_not_wait_for_a_comparison() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    lab.in_use("cand-2", "rule.one", "Κράτα και τον κλάδο.");
    let now = last_good(&mut lab);
    let ask = json!({
        "command_id": "compare", "experiment_id": "drift-nobody", "state_id": now["state"]["state_id"],
        "live_sha256": now["live_sha256"],
    });
    let point = "kernel.settle_drift.before_compare";
    let mut held = lab.held_at(point, "promotion.settle_drift", &ask);
    let done = lab.undo("cand-2", json!({}));
    assert_eq!(done["result"]["status"], "rolled_back", "{done}");
    assert!(held.waits(), "the undo has waited for it");
    // Nobody has made these runs, so the comparison itself has no answer.
    let answer = held.go_on();
    assert!(answer.get("error").is_some(), "{answer}");
    // A kernel that is killed there has written nothing down.
    let now = last_good(&mut lab);
    let ask = json!({
        "command_id": "again", "experiment_id": "drift-nobody", "state_id": now["state"]["state_id"],
        "live_sha256": now["live_sha256"],
    });
    lab.killed_at(point, "promotion.settle_drift", &ask);
    assert_eq!(lab.count("SELECT count(*) FROM drift_checks"), 0);
}

/// The runs were bad, and before the kernel acts on that, another change comes into use. Nobody has compared it with anything.
#[test]
fn a_comparison_says_nothing_about_versions_that_are_live_since() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    keep(&mut lab);
    lab.in_use("cand-2", "rule.one", "Κράτα και τον κλάδο.");
    // The word of the gate is in the ledger already, so it reads no runs.
    let worse = |lab: &Lab, now: &Value| {
        let (state, live) = (
            now["state"]["state_id"].as_str(),
            now["live_sha256"].as_str(),
        );
        let found = Compared {
            experiment_id: "drift-one".into(),
            verdict: Verdict::Worse,
            code: "REJECT_REGRESSION".into(),
            reason: "μαζί είναι χειρότερες".into(),
            difference: Some(-0.4),
        };
        let ledger = lab.ledger();
        let note = |tx: &harness_ledger::Transaction<'_>| {
            goods::note_compared_in(&ledger, tx, state.unwrap(), live.unwrap(), &found)
        };
        ledger.write(note).unwrap();
        json!({
            "command_id": live, "experiment_id": "drift-one", "state_id": state, "live_sha256": live,
        })
    };
    let now = last_good(&mut lab);
    let ask = worse(&lab, &now);
    let point = "kernel.settle_drift.before_act";
    let held = lab.held_at(point, "promotion.settle_drift", &ask);
    lab.in_use("cand-3", "rule.two", "Μίλα ελληνικά.");
    let files = lab.live_files();
    let answer = held.go_on();
    assert_eq!(
        answer["error"]["data"]["code"], "ERR_STALE_BASE",
        "{answer}"
    );
    assert_eq!(lab.live_files(), files);
    // About these versions there is a word too. A kernel that is killed there has moved nothing, and the same call does it then.
    let now = last_good(&mut lab);
    let ask = worse(&lab, &now);
    lab.killed_at(point, "promotion.settle_drift", &ask);
    assert_eq!(lab.live_files(), files);
    let done = ok(&mut lab.system, "promotion.settle_drift", ask);
    assert_eq!(
        names(&done["restore"]["parts"]),
        ["rule.one", "rule.two"],
        "{done}"
    );
    let both = ["cand-2", "cand-3"].map(|id| lab.status(id));
    assert_eq!(both, ["rolled_back", "rolled_back"]);
}

#[test]
fn the_owner_says_yes_only_to_what_they_have_seen() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    let seen = last_good(&mut lab);
    lab.in_use("cand-2", "rule.two", "Μίλα ελληνικά.");
    let ask = json!({"live_sha256": seen["live_sha256"]});
    assert_eq!(lab.owner_refused("store.keep_good", ask), "ERR_STALE_BASE");
    keep(&mut lab);
    let ask = json!({"state_id": seen["state"]["state_id"]});
    assert_eq!(
        lab.owner_refused("store.restore_good", ask),
        "ERR_STALE_BASE"
    );
    let ask = json!({"state_id": "good-nobody"});
    assert_eq!(
        lab.owner_refused("store.restore_good", ask),
        "ERR_STALE_BASE"
    );
}

#[test]
fn after_so_many_changes_or_days_the_whole_is_looked_at() {
    let mut lab = Lab::new();
    lab.in_use("cand-0", "rule.zero", "Κράτα το έργο.");
    keep(&mut lab);
    // Without a change there is nothing to compare, however old it is.
    lab.pass(40 * DAY_MS);
    assert_eq!(last_good(&mut lab)["due"], Value::Null);
    keep(&mut lab);
    for number in 1..=9 {
        lab.in_use(
            &format!("cand-{number}"),
            &format!("rule.part-{number}"),
            "Λόγια.",
        );
        assert_eq!(last_good(&mut lab)["due"], Value::Null, "{number}");
    }
    // Two open changes at once: the same words under two names would be one change.
    lab.in_canary("cand-10", "rule.part-10", "Λόγια για το δέκα.");
    lab.in_canary("cand-11", "rule.part-11", "Λόγια για το έντεκα.");
    lab.sessions("cand-10", 20, |_| Task::Good);
    lab.sessions("cand-11", 20, |_| Task::Good);
    assert_eq!(lab.step(PROMOTE, "cand-10")["status"], "promoted");
    assert_eq!(last_good(&mut lab)["due"], "promotions");
    assert_eq!(lab.step_refused(PROMOTE, "cand-11"), "ERR_DRIFT_CHECK_DUE");
    // What a person has wanted goes on.
    lab.taught("lesson-1", "rule.mine", "Μίλα μου ελληνικά.");
    keep(&mut lab);
    assert_eq!(lab.step(PROMOTE, "cand-11")["status"], "promoted");
    lab.pass(29 * DAY_MS);
    assert_eq!(last_good(&mut lab)["due"], Value::Null);
    lab.pass(2 * DAY_MS);
    assert_eq!(last_good(&mut lab)["due"], "days");
}

/// As long as nobody knows what a way back has moved, nothing comes into use. The owner is not nobody: whoever goes back again ends it.
#[test]
fn a_way_back_that_nobody_can_read_stops_everything_that_goes_by_itself() {
    let mut lab = Lab::new();
    lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
    let state = keep(&mut lab);
    lab.in_use("cand-2", "rule.one", "Κακό ένα.");
    lab.in_canary("cand-3", "rule.two", "Μίλα ελληνικά.");
    lab.sessions("cand-3", 20, |_| Task::Good);
    let id = state["state_id"].as_str().unwrap();
    lab.any_sql(&format!(
        "INSERT INTO restores (restore_id, state_id, why, plan_json, begun_at) VALUES ('back-1', '{id}', 'owner', '[7]', '2026-12-24T00:00:00.000Z')"
    ));
    assert_eq!(lab.step_refused(PROMOTE, "cand-3"), "ERR_LEDGER_CORRUPT");
    assert_eq!(names(&last_good(&mut lab)["back"]["parts"]), ["rule.one"]);
    let done = restore(&mut lab, &state);
    assert_eq!(names(&done["parts"]), ["rule.one"], "{done}");
    assert_eq!(lab.status("cand-2"), "rolled_back");
    // It is named, and it says of itself that nobody went on with it.
    assert_eq!(unread(&mut lab), 1);
    let said = lab.word(
        "SELECT result_json FROM restores WHERE restore_id = 'back-1' AND ended_at IS NOT NULL",
    );
    assert!(said.contains("ERR_LEDGER_CORRUPT"), "{said}");
    assert_eq!(lab.step(PROMOTE, "cand-3")["status"], "promoted");
}

/// So many ways back were told as unreadable.
fn unread(lab: &mut Lab) -> usize {
    let is_it = |one: &&Value| one["code"] == "ERR_LEDGER_CORRUPT" && one["artifact_id"].is_null();
    lab.troubles().iter().filter(is_it).count()
}

/// It was cut off in the middle, so one part is back and the other one is not. What it wanted is known without its plan.
#[test]
fn a_way_back_that_does_not_read_is_planned_anew_at_the_start() {
    for what in [
        "plan_json = '[7]'",
        "plan_json = 'nothing'",
        "plan_json = x'00ff'",
        "state_id = x'00ff'",
        "restore_id = x'00ff'",
    ] {
        let mut lab = Lab::new();
        lab.in_use("cand-1", "rule.one", "Κράτα το έργο.");
        lab.in_use("cand-2", "rule.two", "Μίλα ελληνικά.");
        let good = lab.live_files();
        let state = keep(&mut lab);
        lab.in_use("cand-3", "rule.one", "Κακό ένα.");
        lab.in_use("cand-4", "rule.two", "Κακό δύο.");
        let ask = json!({"command_id": "back", "state_id": state["state_id"]});
        lab.dead_at("kernel.restore.after_part", "store.restore_good", &ask);
        // From outside, as no program of ours would do it.
        let ledger = lab.home.path().join("state/ledger.sqlite");
        let sql =
            format!("PRAGMA foreign_keys = OFF; UPDATE restores SET {what} WHERE ended_at IS NULL");
        harness_ledger::Connection::open(ledger)
            .unwrap()
            .execute_batch(&sql)
            .unwrap();
        lab.next_kernel();
        assert_eq!(lab.live_files(), good, "{what}");
        let both = ["cand-3", "cand-4"].map(|id| lab.status(id));
        assert_eq!(both, ["rolled_back", "rolled_back"], "{what}");
        assert_eq!(
            lab.count("SELECT count(*) FROM restores WHERE ended_at IS NULL"),
            0,
            "{what}"
        );
        assert_eq!(unread(&mut lab), 1, "{what}");
        // The next start has nothing to say about it.
        lab.again(&[]);
        assert_eq!(unread(&mut lab), 0, "{what}");
        lab.in_use("cand-5", "rule.one", "Κράτα και τον κλάδο.");
    }
}
