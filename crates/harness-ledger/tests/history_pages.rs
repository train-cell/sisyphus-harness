//! The lists behind the history and the evolution lab: the traces, the turns of a session, the runs of the arena, and the notes of a project
//! with what connects them (plan Appendix C).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::notes::{PROJECT, confirmed, note, put};
use common::{fresh, hash_of};
use harness_ledger::arena::{self, EndOfRun, NewArenaRun, NewResult, Usage};
use harness_ledger::memory::{self, NoteDraft};
use harness_ledger::sessions::{self, NewSession};
use harness_ledger::snapshots::{self, NewSnapshot};
use harness_ledger::spans::{self, NewSpan, StatusCode};
use harness_ledger::{Ledger, LedgerError};
use serde_json::{Value, json};

const MS: i64 = 1_000_000;

fn session(ledger: &Ledger, project: &str) -> String {
    let new: NewSession = serde_json::from_value(json!({
        "session_id": null, "project_id": project, "repo_root": null, "worktree_path": null, "git_branch": "main", "surface": "tui",
        "mode": "ask", "model_profile": "p",
    }))
    .unwrap();
    sessions::create(ledger, &new).unwrap().session_id
}

fn span(trace: &str, session: Option<&str>, name: &str, from_ms: i64, to_ms: i64) -> NewSpan {
    NewSpan {
        span_id: None,
        trace_id: trace.into(),
        parent_span_id: None,
        session_id: session.map(str::to_owned),
        turn_index: Some(2),
        name: name.into(),
        start_ns: from_ms * MS,
        end_ns: to_ms * MS,
        status: StatusCode::Ok,
        attributes: json!({}),
        events: json!([]),
    }
}

fn names(page: &spans::TracePage) -> Vec<&str> {
    page.items
        .iter()
        .map(|item| item.trace_id.as_str())
        .collect()
}

#[test]
fn the_newest_traces_come_first_and_each_one_once() {
    let (_home, ledger) = fresh();
    let (alpha, beta) = (session(&ledger, "alpha"), session(&ledger, "beta"));
    let add = |span: NewSpan| spans::write(&ledger, &span).unwrap().unwrap();
    let root = add(span("one", Some(&alpha), "turn", 0, 900));
    add(span("two", Some(&beta), "turn", 0, 50));
    add(NewSpan {
        parent_span_id: Some(root),
        status: StatusCode::Error,
        ..span("one", Some(&alpha), "tool.exec", 100, 1_500)
    });
    add(span("three", None, "hook.exec", 5, 7));

    let all = spans::traces(&ledger, None, 10, None).unwrap();
    assert_eq!(names(&all), ["three", "one", "two"], "by their last span");
    assert_eq!(all.next_cursor, None);
    let one = serde_json::to_value(&all.items[1]).unwrap();
    assert_eq!(
        one,
        json!({
            "trace_id": "one", "session_id": alpha, "project_id": "alpha", "turn_index": 2, "name": "harness.turn", "spans": 2, "errors": 1,
            "wall_ms": 1500, "ended_utc": "2026-12-23T18:00:00.000Z",
        })
    );
    let third = &all.items[0];
    assert_eq!((&third.session_id, &third.project_id), (&None, &None));

    // Page by page. "one" has spans on both sides of a page, and still comes once.
    let first = spans::traces(&ledger, None, 1, None).unwrap();
    let second = spans::traces(&ledger, None, 1, first.next_cursor.as_deref()).unwrap();
    let last = spans::traces(&ledger, None, 1, second.next_cursor.as_deref()).unwrap();
    assert_eq!(
        [names(&first), names(&second), names(&last)],
        [["three"], ["one"], ["two"]]
    );
    assert_eq!(last.next_cursor, None);

    let of_alpha = spans::traces(&ledger, Some("alpha"), 10, None).unwrap();
    assert_eq!(names(&of_alpha), ["one"]);
    assert!(names(&spans::traces(&ledger, Some("other"), 10, None).unwrap()).is_empty());
}

#[test]
fn a_page_of_traces_looks_at_so_many_spans_and_no_more() {
    let (_home, ledger) = fresh();
    let alpha = session(&ledger, "alpha");
    spans::write(&ledger, &span("old", Some(&alpha), "turn", 0, 1)).unwrap();
    ledger
        .write(|tx| {
            for number in 0..spans::MOST_LOOKED_AT {
                let other = span(&format!("other-{}", number / 100), None, "hook.exec", 0, 1);
                spans::write_in(&ledger, tx, &other)?;
            }
            Ok(())
        })
        .unwrap();
    // A page may be short, and its cursor says that there is more to look at.
    let first = spans::traces(&ledger, Some("alpha"), 10, None).unwrap();
    assert!(first.items.is_empty() && first.next_cursor.is_some());
    let second = spans::traces(&ledger, Some("alpha"), 10, first.next_cursor.as_deref()).unwrap();
    assert_eq!(
        (names(&second), second.next_cursor.as_deref()),
        (vec!["old"], None)
    );
    for wrong in ["", "x", "-1", "1.5", "99999999999999999999"] {
        let error = spans::traces(&ledger, None, 10, Some(wrong)).unwrap_err();
        assert_eq!(error.code(), "ERR_CONTRACT_RULE", "{wrong}");
    }
}

#[test]
fn the_turns_of_a_session_come_in_order_with_what_the_context_held() {
    let (_home, ledger) = fresh();
    let (mine, other) = (session(&ledger, "alpha"), session(&ledger, "alpha"));
    let save = |session: &str, turn: i64, diff: Option<Value>| {
        let snapshot = NewSnapshot {
            session_id: session.into(),
            turn_index: turn,
            parent_snapshot_id: None,
            project_id: Some("alpha".into()),
            git_branch: Some("main".into()),
            git_head_sha: Some("abc123".into()),
            model_id: "model-one".into(),
            tokenizer_profile_id: "tok-one".into(),
            context_budget: json!({"system": 120, "history": 10 * turn}),
            messages_manifest: json!([]),
            hooks_executed: json!([{"hook": "one"}, {"hook": "two"}]),
            compaction_diff: diff,
            pinned_state: json!({"goal": "Διόρθωσε"}),
        };
        snapshots::save(&ledger, &snapshot).unwrap().0.snapshot_id
    };
    save(&other, 1, None);
    for turn in [3, 1] {
        save(&mine, turn, None);
    }
    let second = save(&mine, 2, Some(json!({"dropped": 3})));

    let page = snapshots::turns(&ledger, &mine, 2, None).unwrap();
    let turns: Vec<i64> = page.items.iter().map(|turn| turn.turn_index).collect();
    assert_eq!(turns, [1, 2]);
    assert_eq!(
        serde_json::to_value(&page.items[1]).unwrap(),
        json!({
            "snapshot_id": second, "turn_index": 2, "parent_snapshot_id": null, "created_utc": "2026-12-23T18:00:00.000Z", "model_id":
            "model-one", "git_branch": "main", "git_head_sha": "abc123", "context_budget": {"system": 120, "history": 20}, "hooks": 2,
            "is_compacted": true,
        })
    );
    let rest = snapshots::turns(&ledger, &mine, 2, page.next_cursor.as_deref()).unwrap();
    assert_eq!((rest.items.len(), rest.next_cursor.as_deref()), (1, None));
    assert_eq!(
        (rest.items[0].turn_index, rest.items[0].is_compacted),
        (3, false)
    );
    // A session that is not there is no session without turns.
    let missing = snapshots::turns(&ledger, "nobody", 2, None).unwrap_err();
    assert_eq!(missing.code(), "ERR_NOT_FOUND");
    let empty = session(&ledger, "alpha");
    assert!(
        snapshots::turns(&ledger, &empty, 2, None)
            .unwrap()
            .items
            .is_empty()
    );
}

fn arena_run(ledger: &Ledger, id: &str, started: &str) {
    let run = NewArenaRun {
        arena_run_id: id.into(),
        experiment_id: None,
        purpose: "baseline".into(),
        arm: "harness-v2".into(),
        model_id: "model-one".into(),
        suite_id: "suite-one".into(),
        suite_sha256: hash_of("suite"),
        started_utc: started.into(),
        settings: json!({"temperature": 0}),
        cache_state: "unknown".into(),
        finished_utc: None,
        attempts: vec![],
        report: None,
    };
    arena::record_run(ledger, &run).unwrap();
}

#[test]
fn the_runs_of_the_arena_are_listed_newest_first_and_one_is_read_with_its_report() {
    let (_home, ledger) = fresh();
    for (id, hour) in [("run-b", 10), ("run-a", 10), ("run-c", 9)] {
        arena_run(&ledger, id, &format!("2026-12-23T{hour:02}:00:00.000Z"));
    }
    for (attempt, outcome) in [(1, "solved"), (2, "failed"), (3, "solved")] {
        let result = NewResult {
            task_id: format!("task-{attempt}"),
            repetition: 0,
            attempt,
            outcome: outcome.into(),
            isolation: None,
            turns: None,
            tool_errors: None,
            wall_ms: Some(10),
            evidence_sha256: hash_of("evidence"),
            usage: Usage {
                input_uncached_tokens: Some(1),
                input_cached_tokens: None,
                cache_write_tokens: None,
                output_tokens: None,
                reasoning_tokens: None,
                cost_usd: None,
                cost_source: None,
            },
        };
        arena::record_result(&ledger, "run-b", &result).unwrap();
    }
    let report = json!({"tokens": {"median": 1200, "interval": [1100, 1300]}});
    let end = EndOfRun {
        arena_run_id: "run-b".into(),
        finished_utc: "2026-12-23T11:00:00.000Z".into(),
        journal_sha256: hash_of("journal"),
        report: Some(report.clone()),
    };
    arena::finish_run(&ledger, &end).unwrap();

    let first = arena::runs(&ledger, 2, None).unwrap();
    let ids = |page: &harness_ledger::lists::Page<arena::RunRow>| -> Vec<String> {
        page.items
            .iter()
            .map(|run| run.arena_run_id.clone())
            .collect()
    };
    assert_eq!(ids(&first), ["run-b", "run-a"], "the same moment: by name");
    let second = arena::runs(&ledger, 2, first.next_cursor.as_deref()).unwrap();
    assert_eq!(
        (ids(&second), second.next_cursor),
        (vec!["run-c".to_owned()], None)
    );
    let done = json!({
        "arena_run_id": "run-b", "experiment_id": null, "candidate_id": null, "verdict": null, "purpose": "baseline", "arm": "harness-v2",
        "model_id": "model-one", "suite_id": "suite-one", "started_utc": "2026-12-23T10:00:00.000Z",
        "finished_utc": "2026-12-23T11:00:00.000Z", "attempts": 3, "solved": 2,
    });
    assert_eq!(serde_json::to_value(&first.items[0]).unwrap(), done);

    let read = arena::run(&ledger, "run-b").unwrap();
    assert_eq!(serde_json::to_value(&read.run).unwrap(), done);
    assert_eq!(read.report, Some(report));
    assert_eq!(arena::run(&ledger, "run-a").unwrap().report, None);
    assert_eq!(
        arena::run(&ledger, "nobody").unwrap_err().code(),
        "ERR_NOT_FOUND"
    );
    let wrong = arena::runs(&ledger, 2, Some("nobody")).unwrap_err();
    assert_eq!(wrong.code(), "ERR_NOT_FOUND", "a cursor names a run");
}

fn galaxy(ledger: &Ledger, limit: u32) -> Result<(Vec<String>, Vec<Value>, i64), LedgerError> {
    let graph = memory::graph(ledger, PROJECT, limit)?;
    let nodes = graph
        .nodes
        .iter()
        .map(|note| note.note_id.clone())
        .collect();
    let edges = graph
        .edges
        .iter()
        .map(|edge| serde_json::to_value(edge).unwrap());
    Ok((nodes, edges.collect(), graph.left_out))
}

#[test]
fn the_notes_of_a_project_are_nodes_and_what_connects_them_is_said() {
    let (_home, ledger) = fresh();
    let named = |name: &str, title: &str| note(&format!("20_semantic/{name}.md"), title, "κείμενο");
    let made = NoteDraft {
        derived_from: vec!["note-old".into(), "note-gone".into()],
        ..named("made", "Από άλλη")
    };
    let better = NoteDraft {
        replaces: vec!["note-old".into()],
        about: Some("Port of the API".into()),
        ..named("better", "Καλύτερη")
    };
    let beside = NoteDraft {
        about: Some("port of the api".into()),
        ..named("beside", "Άλλη")
    };
    let elsewhere = NoteDraft {
        project_id: "elsewhere".into(),
        derived_from: vec!["note-old".into()],
        ..named("elsewhere", "Αλλού")
    };
    for draft in [named("old", "Παλιά"), made, better, beside, elsewhere] {
        put(&ledger, &draft);
    }

    let (mut nodes, edges, left_out) = galaxy(&ledger, 100).unwrap();
    nodes.sort();
    assert_eq!(
        nodes,
        ["note-beside", "note-better", "note-made", "note-old"]
    );
    assert_eq!(left_out, 0);
    // The one that is gone and the one of another project are at the end of no line.
    assert_eq!(
        edges,
        [
            json!({"from": "note-beside", "to": "note-better", "kind": "same_question"}),
            json!({"from": "note-better", "to": "note-old", "kind": "corrects"}),
            json!({"from": "note-made", "to": "note-old", "kind": "made_from"}),
        ]
    );

    // A pinned note comes first, and what has no room is counted.
    let pinned = NoteDraft {
        pinned: true,
        ..named("pinned", "Καρφιτσωμένη")
    };
    confirmed(&ledger, &pinned);
    let (nodes, edges, left_out) = galaxy(&ledger, 1).unwrap();
    assert_eq!(
        (nodes, edges.len(), left_out),
        (vec!["note-pinned".to_owned()], 0, 4)
    );
    for limit in [0, memory::MOST_NODES + 1] {
        let error = galaxy(&ledger, limit).unwrap_err();
        assert_eq!(error.code(), "ERR_CONTRACT_RULE");
    }
}
