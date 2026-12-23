//! What a score says: how much a text is about the words, from that text alone. And what a search tells about a text that it does not
//! show (plan §9.1, H7): nothing, neither in a score nor in an order. For that the same questions are asked in a ledger with and
//! without the texts of another project and with and without notes hidden from the AI.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use common::notes::{note, put};
use common::talks::{begin, no_text, question, say};
use harness_ledger::Ledger;
use harness_ledger::entry_search::{Scope, search};
use harness_ledger::memory::{self, NoteDraft, Search};
use harness_ledger::question::{Word, words};

/// One word, two words of which one is said much more often elsewhere, and a question of which no text has everything.
const QUESTIONS: [&str; 5] = [
    "kronos",
    "kronos hermes",
    "hermes report",
    "kronos hermes nowhere",
    "report",
];

/// Texts in which the two names stand differently often, and more of them than one search weighs.
fn texts() -> Vec<String> {
    (0..260)
        .map(|index| {
            let kronos = "kronos ".repeat(1 + index % 5);
            let hermes = "hermes ".repeat(index % 4);
            let filler = "report of the day ".repeat(1 + index * 7 % 11);
            format!("{kronos}{hermes}{filler}")
        })
        .collect()
}

type Told = Vec<(String, String)>;
type Hide = fn(&mut NoteDraft);

fn conversations(foreign: &[&str]) -> Vec<Told> {
    let (_home, ledger) = fresh();
    begin(&ledger, "own", "project-one");
    begin(&ledger, "other", "project-two");
    for (turn, text) in texts().iter().enumerate() {
        say(&ledger, "own", i64::try_from(turn).unwrap(), "user", text);
    }
    for (turn, text) in foreign.iter().enumerate() {
        say(&ledger, "other", i64::try_from(turn).unwrap(), "user", text);
    }
    let answer = |query: &&str| {
        let words = words(query);
        let asked = question(Scope::Project("project-one"), query, &words);
        let page = search(&ledger, &asked, no_text).unwrap();
        let told = |hit: &harness_ledger::entry_search::EntryHit| {
            (hit.turn_index.to_string(), format!("{:?}", hit.score))
        };
        page.items.iter().map(told).collect()
    };
    QUESTIONS.iter().map(answer).collect()
}

fn notes(hidden: impl Fn(&Ledger)) -> Vec<Told> {
    let (_home, ledger) = fresh();
    for (index, text) in texts().iter().enumerate() {
        put(
            &ledger,
            &note(&format!("10_episodic/n{index}.md"), "Day", text),
        );
    }
    hidden(&ledger);
    let answer = |query: &&str| {
        let words = words(query);
        let asked = Search {
            project_id: common::notes::PROJECT,
            query,
            words: &words,
            for_ai: true,
            limit: 50,
            among: None,
        };
        let hits = memory::search(&ledger, &asked).unwrap();
        let told = |hit: &memory::MemoryHit| (hit.note_id.clone(), format!("{:?}", hit.score));
        hits.iter().map(told).collect()
    };
    QUESTIONS.iter().map(answer).collect()
}

/// What somebody else has: one name often, in short texts and in a long one.
fn elsewhere() -> Vec<String> {
    let long = "nothing to see here ".repeat(2_000);
    let mut texts: Vec<String> = (0..40).map(|index| format!("hermes {index}")).collect();
    texts.push(long);
    texts
}

#[test]
fn a_conversation_of_another_project_changes_no_score_and_no_order() {
    let alone = conversations(&[]);
    assert!(alone.iter().all(|told| !told.is_empty()), "{alone:?}");
    let elsewhere = elsewhere();
    let foreign: Vec<&str> = elsewhere.iter().map(String::as_str).collect();
    let beside = conversations(&foreign);
    for (query, (alone, beside)) in QUESTIONS.iter().zip(alone.iter().zip(&beside)) {
        assert_eq!(alone, beside, "{query}");
    }
}

#[test]
fn a_note_that_the_ai_may_not_see_changes_no_score_and_no_order() {
    let alone = notes(|_| {});
    assert!(alone.iter().all(|told| !told.is_empty()), "{alone:?}");
    let ways: [(&str, Hide); 3] = [
        ("another project", |note| {
            note.project_id = "project-two".into()
        }),
        ("hidden from the AI", |note| note.ai_visible = false),
        ("waits", |note| note.probation = true),
    ];
    for (way, hide) in ways {
        let beside = notes(|ledger| {
            for (index, text) in elsewhere().iter().enumerate() {
                let mut draft = note(&format!("10_episodic/x{index}.md"), "Hermes", text);
                hide(&mut draft);
                put(ledger, &draft);
            }
        });
        for (query, (alone, beside)) in QUESTIONS.iter().zip(alone.iter().zip(&beside)) {
            assert_eq!(alone, beside, "{way}: {query}");
        }
    }
}

fn lexical(ledger: &Ledger, query: &str, words: &[Word]) -> Vec<(String, f64)> {
    let asked = Search {
        project_id: common::notes::PROJECT,
        query,
        words,
        for_ai: true,
        limit: 50,
        among: None,
    };
    let hits = memory::search(ledger, &asked).unwrap();
    let said = |hit: &memory::MemoryHit| {
        let name = hit.note_id.trim_start_matches("note-").to_owned();
        (name, hit.score.lexical)
    };
    hits.iter().map(said).collect()
}

#[test]
fn a_word_counts_more_in_the_title_more_often_and_in_a_shorter_text() {
    let (_home, ledger) = fresh();
    let filler = "something else about the day ".repeat(30);
    for (name, title, body) in [
        ("title", "Kronos", "report of the day".to_owned()),
        ("often", "Day", "kronos kronos kronos of the day".to_owned()),
        ("once", "Day", "kronos of the day and more".to_owned()),
        ("long", "Day", format!("kronos {filler}")),
    ] {
        put(
            &ledger,
            &note(&format!("10_episodic/{name}.md"), title, &body),
        );
    }
    let told = lexical(&ledger, "kronos", &words("kronos"));
    let names: Vec<&str> = told.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, ["title", "often", "once", "long"]);
    assert!(
        told.windows(2).all(|pair| pair[0].1 > pair[1].1 + 0.01),
        "{told:?}"
    );
    assert!(told.iter().all(|(_, score)| (0.0..1.0).contains(score)));
}

#[test]
fn another_form_counts_less_than_the_word_and_a_row_of_words_only_in_its_order() {
    let (_home, ledger) = fresh();
    for (name, body) in [
        ("form", "the engines ran"),
        ("row", "the steam machine ran"),
        ("apart", "a machine without steam ran"),
    ] {
        put(
            &ledger,
            &note(&format!("10_episodic/{name}.md"), "Day", body),
        );
    }
    let asked = [Word {
        text: "engine".into(),
        others: vec!["engines".into(), "steam machine".into()],
        is_filler: false,
    }];
    let forms = lexical(&ledger, "engine", &asked);
    let mut names: Vec<&str> = forms.iter().map(|(name, _)| name.as_str()).collect();
    names.sort_unstable();
    assert_eq!(names, ["form", "row"]);
    put(
        &ledger,
        &note("10_episodic/word.md", "Day", "the engine ran"),
    );
    let all = lexical(&ledger, "engine", &asked);
    assert_eq!(all[0].0, "word");
    assert!(
        all[1..].iter().all(|(_, score)| score + 0.1 < all[0].1),
        "{all:?}"
    );
}

#[test]
fn of_too_many_notes_the_most_promising_ones_are_weighed() {
    let (_home, ledger) = fresh();
    let filler = "kronos and something else about the day of the report";
    for index in 0..240 {
        let path = format!("10_episodic/a{index:03}.md");
        put(&ledger, &note(&path, "Day", filler));
    }
    // The IDs come last, so nothing but the text brings them in.
    put(&ledger, &note("10_episodic/zshort.md", "Day", "kronos"));
    let long = format!("kronos {}", "report ".repeat(60));
    put(&ledger, &note("10_episodic/ztitle.md", "Kronos", &long));
    let told = lexical(&ledger, "kronos", &words("kronos"));
    let names: Vec<&str> = told.iter().map(|(name, _)| name.as_str()).collect();
    assert!(
        names.contains(&"zshort") && names.contains(&"ztitle"),
        "{names:?}"
    );

    // Only a part of the question is anywhere: more of the words come before a shorter text.
    let both = format!("kronos hermes {}", "report ".repeat(60));
    put(&ledger, &note("10_episodic/zboth.md", "Day", &both));
    let query = "ΚΡΟΝΟΣ kronos hermes nowhere";
    let told = lexical(&ledger, query, &words(query));
    assert_eq!(told[0].0, "zboth", "{told:?}");
}
