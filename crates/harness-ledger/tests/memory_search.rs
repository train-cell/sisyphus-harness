//! Plan H7: Greek search. Every required case, the order of the hits, how far a search goes, and what each hit says about itself.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::fresh;
use common::notes::{PROJECT, confirmed, find, ids, note, put};
use harness_ledger::Ledger;
use harness_ledger::memory::{self, MemoryHit, NoteDraft, Search, Word};
use unicode_normalization::UnicodeNormalization;

fn day(name: &str, body: &str) -> NoteDraft {
    note(&format!("10_episodic/{name}.md"), "Σημείωση", body)
}

fn with(bodies: &[(&str, &str)]) -> (common::Home, Ledger) {
    let (home, ledger) = fresh();
    for (name, body) in bodies {
        put(&ledger, &day(name, body));
    }
    (home, ledger)
}

fn found(ledger: &Ledger, query: &str) -> Vec<String> {
    ids(&find(ledger, query, true))
        .iter()
        .map(|id| id.trim_start_matches("note-").to_owned())
        .collect()
}

/// A search whose words have other forms, as the kernel gives them.
fn wide(
    ledger: &Ledger,
    query: &str,
    others: &[(&str, &[&str])],
    fillers: &[&str],
) -> Vec<MemoryHit> {
    let words: Vec<Word> = memory::words(query)
        .into_iter()
        .map(|word| Word {
            others: others
                .iter()
                .find(|(text, _)| *text == word.text)
                .map(|(_, others)| others.iter().map(ToString::to_string).collect())
                .unwrap_or_default(),
            is_filler: fillers.contains(&word.text.as_str()),
            text: word.text,
        })
        .collect();
    let asked = Search {
        project_id: PROJECT,
        query,
        words: &words,
        for_ai: true,
        limit: 10,
        among: None,
    };
    memory::search(ledger, &asked).unwrap()
}

#[test]
fn every_required_case_of_the_plan_is_found_composed_and_decomposed() {
    let text = "Η μνήμη του Σίσυφου. Ο Σίσυφος έφτιαξε ένα προϊόν σε ένα café στην Αθήνα, μια αϋπνία και ΐ.";
    for form in [text.nfc().collect::<String>(), text.nfd().collect()] {
        let (_home, ledger) = with(&[("a", &form), ("b", "κάτι άλλο")]);
        for query in [
            "μνημη",
            "μνήμη",
            "ΜΝΗΜΗ",
            "ΣΙΣΥΦΟΣ",
            "Σισυφοσ",
            "σίσυφος",
            "προιον",
            "ΠΡΟΪΟΝ",
            "προϊόν",
            "cafe",
            "CAFÉ",
            "αυπνια",
            "ΑΫΠΝΙΑ",
            "ΐ",
            "ι",
            "αθηνα σισυφος",
        ] {
            for typed in [query.nfc().collect::<String>(), query.nfd().collect()] {
                assert_eq!(found(&ledger, &typed), ["a"], "{typed:?}");
            }
        }
        for query in ["μνημείο", "σισυφ", "προϊόντα", "caf"] {
            assert!(
                found(&ledger, query).is_empty(),
                "{query:?} is another word"
            );
        }
    }
}

/// The index of SQLite makes one letter of `ς` and `σ` by itself. What a hit shows is found by our own search text, so without that step the
/// note is found and its passage is another one.
#[test]
fn a_final_sigma_typed_in_any_way_shows_the_place_where_the_word_stands() {
    let before = "Πρώτα είπαμε πολλά άλλα πράγματα που δεν έχουν σχέση με αυτό. ".repeat(6);
    let body = format!("{before}Ο Σίσυφος σπρώχνει τον βράχο. {before}");
    for form in [body.nfc().collect::<String>(), body.nfd().collect()] {
        let (_home, ledger) = with(&[("a", &form)]);
        for query in ["ΣΙΣΥΦΟΣ", "Σισυφοσ", "ΒΡΑΧΟΣ ΣΙΣΥΦΟΣ"] {
            let hit = find(&ledger, query, true).remove(0);
            let shown: String = hit.passage.nfc().collect();
            assert!(shown.contains("Ο Σίσυφος σπρώχνει"), "{query:?}: {shown}");
        }
    }
}

#[test]
fn of_two_words_that_only_the_accent_tells_apart_the_typed_one_is_first() {
    let bodies = [
        ("when", "Πότε γίνεται η αλλαγή;"),
        ("never", "Ποτέ δεν γίνεται η αλλαγή."),
    ];
    let (_home, ledger) = with(&bodies);
    assert_eq!(found(&ledger, "πότε"), ["when", "never"]);
    assert_eq!(found(&ledger, "ποτέ"), ["never", "when"]);
    assert_eq!(found(&ledger, "ΠΟΤΈ"), ["never", "when"]);
    let hits = find(&ledger, "ποτέ αλλαγή", true);
    assert_eq!(ids(&hits), ["note-never", "note-when"]);
    assert!((hits[0].score.exact_terms - 1.0).abs() < 1e-9);
    assert!((hits[1].score.exact_terms - 0.5).abs() < 1e-9);
    assert_eq!(hits[0].score.reason, "the words as they were typed");
    assert_eq!(
        hits[1].score.reason,
        "the words, with other accents or signs between them"
    );
}

#[test]
fn a_typed_accent_is_first_even_among_more_notes_than_are_looked_at() {
    let (_home, ledger) = fresh();
    for number in 0..260 {
        // Shorter texts rank higher, so by the ranking alone the right note would not be a candidate.
        put(&ledger, &day(&format!("n{number}"), "Πότε;"));
    }
    put(
        &ledger,
        &day(
            "right",
            &format!("Ποτέ {}", "και πάλι κάτι άλλο εδώ ".repeat(40)),
        ),
    );
    assert_eq!(found(&ledger, "ποτέ")[0], "right");
}

#[test]
fn a_path_an_identifier_and_a_mixed_sentence_are_found_whole_and_in_parts() {
    let (_home, ledger) = with(&[
        (
            "a",
            "Διόρθωσε το crates/harness-ledger/src/search_text.rs για τη μνήμη",
        ),
        ("b", "Το parseRequest γυρίζει ERR_STALE_LEASE στο std::time"),
        ("c", "Η αναζήτηση στο text του harness"),
    ]);
    assert_eq!(
        found(&ledger, "crates/harness-ledger/src/search_text.rs"),
        ["a"]
    );
    assert_eq!(found(&ledger, "διορθωσε search_text.rs"), ["a"]);
    assert_eq!(found(&ledger, "parserequest"), ["b"], "as one word too");
    assert_eq!(found(&ledger, "parseRequest"), ["b"]);
    assert_eq!(found(&ledger, "request"), ["b"]);
    assert_eq!(found(&ledger, "err_stale_lease"), ["b"]);
    assert_eq!(found(&ledger, "std::time"), ["b"]);
    let hit = find(&ledger, "ERR_STALE_LEASE", true).remove(0);
    assert!((hit.score.exact_terms - 1.0).abs() < 1e-9);
}

#[test]
fn nothing_in_a_question_is_an_operator() {
    let (_home, ledger) = with(&[("a", "μνήμη OR λήθη"), ("b", "NEAR the note")]);
    for query in [
        "\"μνήμη",
        "μνήμη*",
        "μνήμη)",
        "^μνήμη",
        "title:μνήμη",
        "μνήμη AND",
        "-μνήμη",
        "' OR 1=1 --",
        "μνήμη NOT λήθη",
    ] {
        find(&ledger, query, true);
    }
    assert_eq!(found(&ledger, "\"μνήμη\" + λήθη"), ["a"]);
    assert_eq!(found(&ledger, "near"), ["b"]);
}

#[test]
fn other_forms_come_after_the_word_itself_and_are_named() {
    let (_home, ledger) = with(&[
        ("other", "Οι Μνήμες αυτές, οι μνήμες"),
        (
            "same",
            "μια μεγάλη σημείωση με πολλές λέξεις και στο τέλος η μνήμη",
        ),
        ("alias", "The Memory of the machine"),
    ]);
    let others: &[(&str, &[&str])] = &[("μνημη", &["μνημεσ", "memory", "main memory"])];
    let hits = wide(&ledger, "μνήμη", others, &[]);
    assert_eq!(ids(&hits)[0], "note-same");
    assert_eq!(hits.len(), 3);
    let by_id = |id: &str| hits.iter().find(|hit| hit.note_id == id).unwrap();
    assert_eq!(
        by_id("note-other").score.reason,
        "other forms of the words: Μνήμες, μνήμες"
    );
    assert_eq!(
        by_id("note-alias").score.reason,
        "other forms of the words: Memory"
    );
    assert!(by_id("note-alias").passage.contains("The Memory"));
    assert!(hits[1].score.fused < hits[0].score.fused);
}

#[test]
fn an_alias_of_several_words_stands_for_these_words_in_a_row() {
    let (_home, ledger) = with(&[
        ("row", "We did a code review today"),
        ("apart", "The review of the code"),
    ]);
    let hits = wide(&ledger, "κριτική", &[("κριτικη", &["code review"])], &[]);
    assert_eq!(ids(&hits), ["note-row"]);
}

#[test]
fn a_whole_question_is_answered_by_the_words_that_count() {
    let (_home, ledger) = with(&[
        ("port", "Η θύρα του API είναι 4470."),
        (
            "api",
            "Το API είναι κλειστό τη νύχτα, είναι το ένα και το άλλο.",
        ),
        ("none", "Είναι η μέρα του ήλιου."),
    ]);
    let fillers = &["ποια", "ειναι", "η", "του"];
    let hits = wide(&ledger, "Ποια είναι η θύρα του API;", &[], fillers);
    assert_eq!(ids(&hits), ["note-port"], "one good answer is enough");
    let some = wide(&ledger, "θύρα του API στον server", &[], &["του", "στον"]);
    assert_eq!(
        ids(&some),
        ["note-port"],
        "two of three words; one of three is too little"
    );
    assert_eq!(some[0].score.reason, "2 of the 3 words");
    let only_fillers = wide(&ledger, "είναι η", &[], fillers);
    assert_eq!(
        ids(&only_fillers),
        ["note-none", "note-port"],
        "a question of fillers alone still means its words"
    );
}

#[test]
fn the_steps_never_overlap_in_the_score() {
    let (_home, ledger) = with(&[
        ("all", "θύρα API server"),
        ("forms", "θύρες API server"),
        ("some", "θύρα API"),
    ]);
    let others: &[(&str, &[&str])] = &[("θυρα", &["θυρεσ"])];
    let two = wide(&ledger, "θύρα API server", others, &[]);
    assert_eq!(ids(&two), ["note-all", "note-forms"]);
    assert!(two[0].score.fused >= 0.7 && two[1].score.fused < 0.7 && two[1].score.fused >= 0.4);
    let some = wide(&ledger, "θύρα API λείπει", others, &[]);
    assert!(!some.is_empty() && some.iter().all(|hit| hit.score.fused < 0.4));
    for hit in two.iter().chain(&some) {
        let score = &hit.score;
        for part in [score.lexical, score.exact_terms, score.fused] {
            assert!((0.0..=1.0).contains(&part), "{score:?}");
        }
    }
}

#[test]
fn a_word_in_the_title_counts_more_and_of_two_equal_notes_the_newer_is_first() {
    let (_home, ledger) = fresh();
    put(
        &ledger,
        &NoteDraft {
            title: "Άλλα".into(),
            ..day("body", "Η θύρα είναι εδώ τώρα")
        },
    );
    put(
        &ledger,
        &NoteDraft {
            title: "Θύρα".into(),
            ..day("title", "Η πόρτα είναι εδώ τώρα")
        },
    );
    put(&ledger, &day("filler", "τίποτα"));
    assert_eq!(found(&ledger, "θύρα"), ["title", "body"]);

    let (_home, ledger) = fresh();
    put(&ledger, &day("old", "θύρα"));
    put(
        &ledger,
        &NoteDraft {
            valid_from: "2026-12-23T15:00:00.000Z".into(),
            ..day("young", "θύρα")
        },
    );
    assert_eq!(found(&ledger, "θύρα"), ["young", "old"]);
}

#[test]
fn a_note_is_found_by_its_id_and_its_path_under_the_same_rules() {
    let (_home, ledger) = with(&[("a", "κάτι")]);
    let waiting = put(
        &ledger,
        &note("20_semantic/fact.md", "Γεγονός", "κάτι άλλο"),
    );
    let hit = find(&ledger, "note-a", true).remove(0);
    assert_eq!(
        (hit.note_id.as_str(), hit.score.reason.as_str()),
        ("note-a", "it was named")
    );
    assert_eq!(found(&ledger, " 10_episodic/a.md "), ["a"]);
    for name in ["note-fact", "20_semantic/fact.md"] {
        assert!(
            find(&ledger, name, true)
                .iter()
                .all(|hit| hit.note_id != waiting.note_id),
            "{name}"
        );
        assert_eq!(
            find(&ledger, name, false)[0].note_id,
            waiting.note_id,
            "{name}"
        );
    }
}

#[test]
fn a_search_by_meaning_gets_only_what_may_be_seen() {
    let (_home, ledger) = with(&[("a", "η πρώτη μέρα"), ("b", "η δεύτερη")]);
    put(
        &ledger,
        &NoteDraft {
            ai_visible: false,
            ..day("hidden", "κρυφό")
        },
    );
    put(
        &ledger,
        &NoteDraft {
            project_id: "project-two".into(),
            ..day("foreign", "ξένο")
        },
    );
    put(
        &ledger,
        &note("20_semantic/waits.md", "Γεγονός", "περιμένει"),
    );
    let among: Vec<String> = [
        "note-a",
        "note-hidden",
        "note-foreign",
        "note-waits",
        "note-unknown",
        "note-b",
    ]
    .iter()
    .map(ToString::to_string)
    .collect();
    let ask = |for_ai| {
        let words = memory::words("μέρα");
        let asked = Search {
            project_id: PROJECT,
            query: "μέρα",
            words: &words,
            for_ai,
            limit: 10,
            among: Some(&among),
        };
        memory::search(&ledger, &asked).unwrap()
    };
    let mut seen = ids(&ask(true))
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    seen.sort();
    assert_eq!(seen, ["note-a", "note-b"]);
    assert_eq!(
        ask(false).len(),
        4,
        "a person sees what is their own in this project"
    );
}

#[test]
fn every_exclusion_holds_alone_and_together() {
    let rule: [fn(&mut NoteDraft); 5] = [
        |note| note.ai_visible = false,
        |note| note.valid_to = Some("2026-12-23T12:00:00.000Z".into()),
        |note| note.valid_from = "2027-01-01T00:00:00.000Z".into(),
        |note| note.probation = true,
        |note| note.project_id = "project-two".into(),
    ];
    for mask in 0_u32..32 {
        let (_home, ledger) = fresh();
        let mut draft = day("a", "το μυστικό");
        for (index, hide) in rule.iter().enumerate() {
            if mask & (1 << index) != 0 {
                hide(&mut draft);
            }
        }
        put(&ledger, &draft);
        assert_eq!(
            find(&ledger, "μυστικο", true).len(),
            usize::from(mask == 0),
            "{mask:05b}"
        );
        assert_eq!(
            find(&ledger, "note-a", true).len(),
            usize::from(mask == 0),
            "{mask:05b}"
        );
        let own_project = mask & 16 == 0;
        assert_eq!(
            find(&ledger, "μυστικο", false).len(),
            usize::from(own_project),
            "{mask:05b}"
        );
    }
}

#[test]
fn two_answers_to_one_subject_name_each_other_and_none_is_chosen() {
    let (_home, ledger) = fresh();
    let answer = |name: &str, about: &str, body: &str| NoteDraft {
        about: Some(about.into()),
        ..note(&format!("20_semantic/{name}.md"), "Θύρα", body)
    };
    confirmed(
        &ledger,
        &answer("one", "Θύρα του API", "Η θύρα είναι 4470."),
    );
    confirmed(
        &ledger,
        &answer("two", "θυρα του api", "Η θύρα είναι 4400."),
    );
    confirmed(
        &ledger,
        &answer("apart", "Θύρα της βάσης", "Η θύρα είναι 5432."),
    );
    put(
        &ledger,
        &answer("waits", "Θύρα του API", "Η θύρα είναι 22."),
    );
    let hits = find(&ledger, "θύρα", true);
    let of = |id: &str| {
        hits.iter()
            .find(|hit| hit.note_id == id)
            .unwrap()
            .conflicts_with
            .clone()
    };
    assert_eq!(hits.len(), 3, "both answers are shown");
    assert_eq!(of("note-one"), ["note-two"]);
    assert_eq!(of("note-two"), ["note-one"]);
    assert_eq!(of("note-apart"), Vec::<String>::new());
    // The person also learns about the proposal. The AI does not, not even by its ID.
    let person = find(&ledger, "4470", false);
    assert_eq!(person[0].conflicts_with, ["note-two", "note-waits"]);
}

#[test]
fn only_other_answers_of_the_same_project_that_still_hold_are_a_contradiction() {
    let (_home, ledger) = fresh();
    let answer = |name: &str, body: &str| NoteDraft {
        about: Some("Θύρα του API".into()),
        ..note(&format!("20_semantic/{name}.md"), "Θύρα", body)
    };
    confirmed(&ledger, &answer("one", "Η θύρα είναι 4470."));
    // The same claim in a second file.
    confirmed(&ledger, &answer("same", "Η θύρα είναι 4470."));
    let foreign = NoteDraft {
        project_id: "project-two".into(),
        ..answer("foreign", "Η θύρα είναι 22.")
    };
    confirmed(&ledger, &foreign);
    let over = NoteDraft {
        valid_to: Some("2026-12-23T11:00:00.000Z".into()),
        ..answer("over", "Η θύρα είναι 4400.")
    };
    confirmed(&ledger, &over);
    for for_ai in [true, false] {
        let hits = find(&ledger, "θύρα", for_ai);
        assert_eq!(hits.len(), if for_ai { 2 } else { 3 });
        for hit in hits {
            assert_eq!(hit.conflicts_with, Vec::<String>::new(), "{}", hit.note_id);
        }
    }
}

#[test]
fn a_passage_shows_the_place_where_the_words_come_together() {
    let far = "λόγια και άλλα λόγια ".repeat(20);
    let body = format!("Η θύρα είναι εδώ. {far} Η θύρα του API είναι 4470. {far}");
    let (_home, ledger) = with(&[("a", &body)]);
    let passage = find(&ledger, "θυρα api", true).remove(0).passage;
    assert!(passage.contains("Η θύρα του API είναι 4470."), "{passage}");
}

#[test]
fn a_long_question_is_cut_and_not_refused() {
    let (_home, ledger) = with(&[("a", "λέξη0 λέξη1 λέξη2")]);
    let long: String = (0..500).map(|number| format!("λέξη{number} ")).collect();
    assert!(
        find(&ledger, &long, true).is_empty(),
        "three of 32 words are too few"
    );
    assert_eq!(found(&ledger, &"λέξη1 ".repeat(500)), ["a"]);
}
