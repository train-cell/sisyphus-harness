//! Plan H7 and H6 (search): the forms of Greek and English words, the aliases between the two languages, and rules that
//! are data. The words are folded, as the ledger gives them.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use harness_tokenizer::search::{MAX_OTHERS, Rules, RulesError};
use serde_json::{Value, json};

/// The folding of the ledger is tested there. The rules hold only letters with one accent, so this is enough here.
fn fold(text: &str) -> String {
    let plain = |c: char| match c {
        'ά' => 'α',
        'έ' => 'ε',
        'ή' => 'η',
        'ί' | 'ϊ' => 'ι',
        'ό' => 'ο',
        'ύ' => 'υ',
        'ώ' => 'ω',
        'ς' => 'σ',
        _ => c,
    };
    text.to_lowercase().chars().map(plain).collect()
}

fn rules() -> Rules {
    Rules::built_in(fold).expect("the rules of the harness are right")
}

fn has(word: &str, other: &str) -> bool {
    rules().others(word).iter().any(|found| found == other)
}

#[test]
fn greek_forms_of_one_word_find_each_other_in_both_directions() {
    for (one, other) in [
        ("μνημη", "μνημεσ"),
        ("μνημη", "μνημων"),
        ("θυρα", "θυρεσ"),
        ("φακελοσ", "φακελουσ"),
        ("φακελοσ", "φακελων"),
        ("πινακασ", "πινακεσ"),
        ("ρυθμιση", "ρυθμισεισ"),
        ("ρυθμιση", "ρυθμισεων"),
        ("αρχειο", "αρχεια"),
        ("κλειδι", "κλειδια"),
        ("προβλημα", "προβληματα"),
        ("προβλημα", "προβληματων"),
        ("λαθοσ", "λαθη"),
        ("χρηστησ", "χρηστων"),
        ("κλειστοσ", "κλειστη"),
        ("τρεχω", "τρεχουν"),
        ("ρυθμιζω", "ρυθμισεισ"),
        ("διορθωνω", "διορθωσε"),
        ("διορθωνω", "διορθωθηκε"),
        ("στελνουμε", "στελνονται"),
        ("ρυθμιζω", "ρυθμισμενο"),
        ("αποθηκευω", "αποθηκευση"),
        ("αποθηκευση", "αποθηκευτηκε"),
        ("αναζητω", "αναζητηση"),
        ("ρωτησε", "ρωταει"),
        ("γραφω", "γραψε"),
        ("ανοιγει", "ανοιξε"),
        ("τρεχουν", "τρεξε"),
        ("φτιαχνω", "φτιαξει"),
        ("προιον", "προιοντοσ"),
        ("γεγονοσ", "γεγονοτα"),
    ] {
        assert!(has(one, other), "{one} finds {other}");
        assert!(has(other, one), "{other} finds {one}");
    }
}

#[test]
fn english_forms_of_one_word_find_each_other() {
    for (one, other) in [
        ("test", "tests"),
        ("test", "testing"),
        ("file", "files"),
        ("cache", "caching"),
        ("retry", "retries"),
        ("retry", "retried"),
        ("process", "processes"),
        ("branch", "branches"),
        ("stop", "stopped"),
        ("setting", "settings"),
    ] {
        assert!(has(one, other), "{one} finds {other}");
        assert!(has(other, one), "{other} finds {one}");
    }
}

#[test]
fn words_that_only_look_alike_stay_apart() {
    for (one, other) in [
        ("ποτε", "ποτα"),
        ("μνημη", "μνημειο"),
        ("μνημη", "μνημονιο"),
        ("πολη", "πολεμοσ"),
        ("ωρα", "ωραιοσ"),
        ("ορος", "οροφοσ"),
        ("αγορα", "αγορι"),
        ("εκδοση", "εκδοτησ"),
        ("test", "attest"),
        ("form", "format"),
        ("port", "portal"),
        ("cat", "category"),
    ] {
        assert!(!has(one, other), "{one} must not find {other}");
        assert!(!has(other, one), "{other} must not find {one}");
    }
}

#[test]
fn an_alias_works_in_both_directions_and_with_the_forms_of_both_words() {
    assert!(has("θυρα", "port"));
    assert!(has("port", "θυρα"));
    assert!(has("θυρεσ", "port"), "a form of the Greek word");
    assert!(has("ports", "θυρα"), "a form of the English word");
    assert!(has("θυρεσ", "ports"));
    assert!(!has("θυρα", "αρχειο"));
}

#[test]
fn a_code_word_a_number_and_a_mixed_word_have_no_forms() {
    for word in ["h2", "2026", "m3max", "αβγ1", "src2", "", "é", "βgate"] {
        assert_eq!(rules().others(word), Vec::<String>::new(), "{word:?}");
    }
}

#[test]
fn a_short_word_keeps_to_itself() {
    // Below the shortest stem an ending is most of the word, and everything would match everything.
    for word in ["ναι", "εδω", "το", "a", "is", "up"] {
        let others = rules().others(word);
        assert!(others.is_empty(), "{word}: {others:?}");
    }
}

#[test]
fn no_word_is_widened_without_a_limit_and_never_to_itself() {
    let long = "α".repeat(5_000);
    for word in [
        "ρωτησεσ",
        "ρυθμισεισ",
        "ρυθμιση",
        "δοκιμεσ",
        "settings",
        long.as_str(),
    ] {
        let others = rules().others(word);
        assert!(others.len() <= MAX_OTHERS, "{}", others.len());
        assert!(!others.iter().any(|other| other == word));
        let mut unique = others.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), others.len(), "{word}: each word once");
    }
}

#[test]
fn articles_and_question_words_are_fillers_and_words_of_the_subject_are_not() {
    for word in ["η", "τησ", "και", "ποια", "the", "what", "is"] {
        assert!(rules().is_filler(word), "{word}");
    }
    for word in ["μνημη", "ποτε", "port", "memory", ""] {
        assert!(!rules().is_filler(word), "{word}");
    }
}

fn small() -> Value {
    json!({
        "algorithm_version": "1.1.0",
        "normalization": "nfd_casefold_sigma_nfc",
        "split_points": ["_", "::"],
        "aliases": [{"term": "Κριτής", "expansions": ["code review"]}],
        "keep_exact_terms": true
    })
}

#[test]
fn rules_are_data_and_an_alias_of_several_words_stays_one_text() {
    let rules = Rules::read(&small(), fold).unwrap();
    assert_eq!(rules.others("κριτησ"), ["code review"]);
    assert_eq!(rules.others("μνημη"), Vec::<String>::new(), "no family");
    assert!(!rules.is_filler("η"));
}

#[test]
fn rules_of_another_shape_or_for_another_index_are_refused() {
    let mut other_index = small();
    other_index["split_points"] = json!(["+"]);
    assert_eq!(
        Rules::read(&other_index, fold).unwrap_err(),
        RulesError::SplitPoints
    );
    let mut short_stem = small();
    short_stem["word_forms"] =
        json!([{"script": "greek", "shortest_stem": 0, "endings": ["α", "ο"]}]);
    let mut unknown = small();
    unknown["stemmer"] = json!("snowball");
    let mut without_exact = small();
    without_exact["keep_exact_terms"] = json!(false);
    for wrong in [short_stem, unknown, without_exact, json!(null), json!([])] {
        assert!(
            matches!(Rules::read(&wrong, fold), Err(RulesError::Shape(_))),
            "{wrong}"
        );
    }
}
