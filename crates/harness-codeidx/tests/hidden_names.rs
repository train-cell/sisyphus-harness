//! A name that a file defines is not a name that does not exist, when nobody can read that file. Asked about such a name, the answer says
//! that it is not complete and names the file with its gap, in every language that the index reads. It is not `ERR_CODE_UNKNOWN`, which
//! would tell a person that the name is nowhere in the project.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::{Desk, languages};
use serde_json::{Value, json};
use std::fs;

/// The name that the first file of every sample defines.
const NAME: &str = "Alpha";

/// A question about `Alpha`, and the answer that the program gives to it.
fn ask_alpha(project: &Project) -> Value {
    let mut desk = Desk::new(project.root().canonicalize().unwrap());
    let question = json!({"op": "impact", "symbols": [NAME], "hops": 1});
    desk.answer(question.to_string().as_bytes())
}

/// Each way in which a file can be nobody's to read, with the gap that the index gives it: the text is too large, or it is not UTF-8.
fn ways(text: &str) -> [(&'static str, Vec<u8>); 2] {
    [
        (
            "too_large",
            [text.as_bytes(), "\n".repeat(1 << 20).as_bytes()].concat(),
        ),
        ("unreadable", [text.as_bytes(), b"\n\xE9\n"].concat()),
    ]
}

#[test]
fn the_name_is_found_in_every_language_while_all_its_files_can_be_read() {
    let mut wrong = Vec::new();
    for (language, _) in languages() {
        let (sample, _) = language.sample();
        let answer = ask_alpha(&Project::of(sample));
        let is_found = answer["ok"]["asked"]
            .as_array()
            .is_some_and(|asked| asked.iter().any(|one| one["symbol"] == json!(NAME)));
        if !is_found {
            wrong.push(format!("{language:?}: {answer}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_name_that_only_an_unreadable_file_defines_is_named_with_its_gap_in_every_language() {
    let mut wrong = Vec::new();
    for (language, _) in languages() {
        let (sample, _) = language.sample();
        let (definer, text) = sample[0];
        for (kind, bytes) in ways(text) {
            let mut project = Project::of(sample);
            fs::write(project.root().join(definer), bytes).unwrap();
            project.update();
            let answer = ask_alpha(&project);
            let names_the_gap = answer["ok"].as_object().is_some_and(|ok| {
                ok["is_complete"] == json!(false)
                    && ok["gaps"].as_array().is_some_and(|gaps| {
                        gaps.iter()
                            .any(|gap| gap["path"] == json!(definer) && gap["kind"] == json!(kind))
                    })
            });
            if !names_the_gap {
                wrong.push(format!("{language:?}, {definer} {kind}: {answer}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
