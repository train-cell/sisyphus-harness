//! A Go file that does not follow the grammar is named as a gap, so that nobody takes an answer for complete when a file of the project could
//! not be read as Go. The gap is what lets the answer say so; a reader that stays silent about it says "complete" over a file it has half read.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::{Asked, GapKind, Graph};

const MODULE: (&str, &str) = ("go.mod", "module example.com/bank\n\ngo 1.26\n");
const RUN: (&str, &str) = ("jobs/jobs.go", "package jobs\n\nfunc Run() {}\n");
/// The call of `Run` is not closed: the file does not follow the grammar of Go from there on.
const BROKEN_CALLER: (&str, &str) = (
    "main.go",
    "package main\n\nimport \"example.com/bank/jobs\"\n\nfunc main() {\n\tjobs.Run(\n}\n",
);

#[test]
fn a_go_file_that_does_not_follow_the_grammar_is_named_as_a_gap() {
    let project = Project::of(&[MODULE, RUN, BROKEN_CALLER]);
    let impact = project.impact("Run", 1);
    assert!(!impact.is_complete, "{impact:?}");
    let is_named = impact
        .gaps
        .iter()
        .any(|gap| gap.path == "main.go" && gap.kind == GapKind::Syntax);
    assert!(is_named, "{:?}", impact.gaps);
}

#[test]
fn the_same_file_is_named_as_a_gap_when_it_is_asked_about_by_its_path() {
    let project = Project::of(&[MODULE, RUN, BROKEN_CALLER]);
    let asked = [Asked::File("main.go".to_owned())];
    let impact = Graph::of(&project.index).impact(&asked, 1).unwrap();
    assert!(!impact.is_complete, "{impact:?}");
    assert!(
        impact
            .gaps
            .iter()
            .any(|gap| gap.path == "main.go" && gap.kind == GapKind::Syntax),
        "{:?}",
        impact.gaps
    );
}
