//! Counts with a tokenizer of known content: when a count may say `exact`, and that the bound holds when it may not.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{TEMPLATE, model, tokenizer};
use harness_protocol::contracts_generated::tokenizer_generated::{
    CountMethod, TextClass, TokenCount,
};
use harness_tokenizer::count::{
    Book, CLASSES, CountError, CountRequest, Encoder, NO_TOKENIZER, Sample, Verdict,
};
use serde_json::json;
use std::fs;
use tempfile::TempDir;

const WORDS: [&str; 4] = ["test", "τεστ", "return", "μνήμη"];
const INPUTS: [(TextClass, &str); 5] = [
    (
        TextClass::Greek,
        "<|start|>user\nΔες γιατί σπάει το τεστ<|end|>\n",
    ),
    (
        TextClass::English,
        "<|start|>user\nLook why the test breaks<|end|>\n",
    ),
    (
        TextClass::Code,
        "<|start|>user\nfn total() { return 1; }<|end|>\n",
    ),
    (
        TextClass::Mixed,
        "<|start|>user\nΤρέξε το test της μνήμης<|end|>\n",
    ),
    (
        TextClass::ToolSchema,
        "<|start|>system\n{\"name\": \"read\", \"parameters\": {}}<|end|>\n",
    ),
];

/// What the server says.
fn by_hand(text: &str) -> u64 {
    common::by_hand(&WORDS, text)
}

fn samples(count: impl Fn(&str) -> u64) -> Vec<Sample> {
    INPUTS
        .iter()
        .map(|(class, input)| Sample {
            text_class: *class,
            input: (*input).to_owned(),
            tokens: count(input),
        })
        .collect()
}

struct World {
    folder: TempDir,
    book: Book,
}

impl World {
    fn new() -> Self {
        let folder = TempDir::new().expect("a folder");
        model(
            folder.path(),
            "maker/small",
            &tokenizer(&WORDS),
            Some(TEMPLATE),
        );
        Self {
            folder,
            book: Book::default(),
        }
    }

    fn find(&self, samples: &[Sample]) -> (String, Verdict) {
        let found = self
            .book
            .discover(self.folder.path(), Some("maker/small"), samples)
            .expect("a search");
        assert_eq!(found.profiles.len(), 1, "{found:?}");
        (
            found.profiles[0].profile.profile_id.0.clone(),
            found.profiles[0].parity,
        )
    }

    fn count(&self, id: &str, text: &str, serialized: bool) -> TokenCount {
        self.book
            .count(&CountRequest {
                profile_id: Some(id.into()),
                text: text.into(),
                serialized,
                text_class: None,
            })
            .expect("a count")
    }
}

#[test]
fn a_count_is_exact_only_after_the_server_agreed_and_only_for_the_whole_prompt() {
    let world = World::new();
    let prompt = "<|start|>user\nΗ μνήμη και το test<|end|>\n";
    let (id, verdict) = world.find(&[]);
    assert_eq!(verdict, Verdict::NotTested);
    let before = world.count(&id, prompt, true);
    assert_eq!(before.method, CountMethod::Estimated);
    assert_eq!(
        (before.tokens as u64, before.error_margin_pct),
        (by_hand(prompt), Some(10.0))
    );

    let (same, verdict) = world.find(&samples(by_hand));
    assert_eq!((same.as_str(), verdict), (id.as_str(), Verdict::Passed));
    let exact = world.count(&id, prompt, true);
    assert_eq!(exact.method, CountMethod::Exact);
    assert_eq!(
        (exact.tokens as u64, exact.upper_bound as u64),
        (by_hand(prompt), by_hand(prompt))
    );
    assert_eq!(exact.error_margin_pct, None);
    // Somebody who only looks again does not take the comparison away.
    assert_eq!(world.find(&[]).1, Verdict::Passed);
    assert_eq!(
        world.count(&id, prompt, true).method,
        CountMethod::Exact,
        "after another search"
    );
    // A part of a prompt is no prompt: the server puts marks around it.
    let part = world.count(&id, "Η μνήμη και το test", false);
    assert_eq!(part.method, CountMethod::Estimated);
    assert!(part.upper_bound > part.tokens);
}

#[test]
fn a_profile_with_a_kind_of_text_that_nobody_tested_stays_estimated() {
    let world = World::new();
    let (id, verdict) = world.find(&samples(by_hand)[..4]);
    assert_eq!(verdict, Verdict::Incomplete);
    assert_eq!(
        world.count(&id, INPUTS[0].1, true).method,
        CountMethod::Estimated
    );
}

#[test]
fn a_profile_without_a_chat_template_is_never_exact() {
    let world = World::new();
    model(world.folder.path(), "maker/small", &tokenizer(&WORDS), None);
    assert_eq!(world.find(&samples(by_hand)).1, Verdict::Incomplete);
}

#[test]
fn the_bound_holds_for_a_server_that_counts_more_in_each_kind_of_text() {
    let world = World::new();
    let more = |text: &str| by_hand(text) * 13 / 10 + 1;
    let (id, verdict) = world.find(&samples(more));
    assert_eq!(verdict, Verdict::Corrected);
    // Texts that the comparison has not seen, short and long.
    for (class, input) in INPUTS {
        for times in [1, 7, 400] {
            let text = input.repeat(times);
            let request = CountRequest {
                profile_id: Some(id.clone()),
                text: text.clone(),
                serialized: true,
                text_class: Some(class),
            };
            let count = world.book.count(&request).expect("a count");
            assert!(
                count.upper_bound as u64 >= more(&text),
                "{class:?} x{times}: {count:?} < {}",
                more(&text)
            );
            let error = (count.tokens as f64 - more(&text) as f64).abs() / more(&text) as f64;
            assert!(error < 0.1, "{class:?} x{times}: off by {error}");
        }
    }
}

#[test]
fn a_server_with_another_template_is_named_and_its_extra_tokens_are_counted() {
    let world = World::new();
    let mut given = samples(|text| by_hand(text) + 9);
    given.push(Sample {
        text_class: TextClass::English,
        input: INPUTS[1].1.repeat(9),
        tokens: by_hand(&INPUTS[1].1.repeat(9)) + 9,
    });
    let (id, verdict) = world.find(&given);
    assert_eq!(verdict, Verdict::TemplateMismatch);
    let count = world.count(&id, INPUTS[0].1, true);
    assert_eq!(
        (count.method, count.tokens as u64),
        (CountMethod::Estimated, by_hand(INPUTS[0].1) + 9)
    );
}

#[test]
fn a_tokenizer_of_another_model_is_not_used_for_the_count() {
    let world = World::new();
    let (id, verdict) = world.find(&samples(|text| by_hand(text) * 4));
    assert_eq!(verdict, Verdict::WrongTokenizer);
    let count = world.count(&id, "hello world", true);
    let guess = world.count(NO_TOKENIZER, "hello world", true);
    assert_eq!(
        (count.tokens, count.upper_bound),
        (guess.tokens, guess.upper_bound)
    );
}

#[test]
fn without_a_tokenizer_the_count_says_that_it_is_an_estimate_with_its_error() {
    let book = Book::default();
    for text in ["Δες γιατί σπάει το τεστ", "Look why", "a = b(c);", ""] {
        let count = book
            .count(&CountRequest {
                profile_id: None,
                text: text.into(),
                serialized: false,
                text_class: None,
            })
            .expect("a count");
        assert_eq!(count.method, CountMethod::Estimated);
        assert_eq!(count.profile_id.0, NO_TOKENIZER);
        assert!(count.error_margin_pct.is_some() && count.upper_bound >= count.tokens);
        assert_eq!(count.tokens == 0, text.is_empty());
    }
}

#[test]
fn a_tokenizer_that_cannot_count_is_an_error_with_its_reason() {
    let world = World::new();
    let request = |id: &str| CountRequest {
        profile_id: Some(id.into()),
        text: "τεστ".into(),
        serialized: true,
        text_class: None,
    };
    assert_eq!(
        world.book.count(&request("tok-unknown")),
        Err(CountError::UnknownProfile)
    );
    let (id, _) = world.find(&[]);
    let file = world.folder.path().join("maker/small/tokenizer.json");
    fs::write(&file, tokenizer(&["other"]).to_string()).expect("another tokenizer");
    let Err(CountError::Unavailable(reason)) = world.book.count(&request(&id)) else {
        panic!("a changed file must not count");
    };
    assert!(reason.contains("has changed"), "{reason}");
    fs::remove_file(&file).expect("no file");
    assert!(matches!(
        world.book.count(&request(&id)),
        Err(CountError::Unavailable(_))
    ));
}

#[test]
fn an_exact_count_ends_when_the_file_changes_also_when_the_tokenizer_is_loaded() {
    let world = World::new();
    let prompt = INPUTS[0].1;
    let (id, verdict) = world.find(&samples(by_hand));
    assert_eq!(verdict, Verdict::Passed);
    assert_eq!(world.count(&id, prompt, true).method, CountMethod::Exact);
    let file = world.folder.path().join("maker/small/tokenizer.json");
    let first = fs::read(&file).expect("the file");
    // The same content again, as after a second download, is still the same tokenizer.
    fs::write(&file, &first).expect("the same file");
    assert_eq!(world.count(&id, prompt, true).method, CountMethod::Exact);

    let request = CountRequest {
        profile_id: Some(id.clone()),
        text: prompt.into(),
        serialized: true,
        text_class: None,
    };
    fs::write(&file, tokenizer(&["other"]).to_string()).expect("another tokenizer");
    let Err(CountError::Unavailable(reason)) = world.book.count(&request) else {
        panic!("a changed file must not count");
    };
    assert!(reason.contains("has changed"), "{reason}");
    // The next search finds the new file, and nobody can choose the profile of the old one any more.
    let (new, verdict) = world.find(&[]);
    assert_ne!(new, id);
    assert_eq!(verdict, Verdict::NotTested);
    let listed = world.book.list(Some("maker/small")).expect("a list");
    let ids: Vec<&str> = listed
        .iter()
        .map(|report| report.profile.profile_id.0.as_str())
        .collect();
    assert_eq!(ids, [new.as_str(), NO_TOKENIZER]);
    assert_eq!(world.book.count(&request), Err(CountError::UnknownProfile));
}

#[test]
fn a_file_that_cuts_or_fills_up_texts_does_not_change_the_count() {
    let mut file = tokenizer(&WORDS);
    file["truncation"] =
        json!({"direction": "Right", "max_length": 4, "strategy": "LongestFirst", "stride": 0});
    file["padding"] = json!({"strategy": {"Fixed": 64}, "direction": "Right", "pad_to_multiple_of": null,
        "pad_id": 0, "pad_type_id": 0, "pad_token": "!"});
    let encoder = Encoder::read(file.to_string().as_bytes()).expect("a tokenizer");
    let text = "Ένα κείμενο που δεν χωράει σε τέσσερα";
    assert_eq!(encoder.count(text).expect("a count").tokens, by_hand(text));
}

#[test]
fn a_unicode_form_of_the_file_is_applied_and_such_a_count_is_not_called_exact() {
    let decomposed = "μνη\u{301}μη";
    assert_ne!(by_hand(decomposed), by_hand("μνήμη"));
    for normalizer in [
        json!({"type": "NFC"}),
        json!({"type": "Sequence", "normalizers": [{"type": "NFC"}]}),
        json!({"type": "Sequence", "normalizers": [{"type": "NFKC"}, {"type": "Replace", "pattern": {"String": "!"}, "content": "?"}]}),
    ] {
        let mut file = tokenizer(&WORDS);
        file["normalizer"] = normalizer.clone();
        let encoder = Encoder::read(file.to_string().as_bytes())
            .unwrap_or_else(|error| panic!("{normalizer}: {error}"));
        let whole = encoder.count("μνήμη").expect("a count");
        assert_eq!(
            (whole.tokens, whole.reformed),
            (by_hand("μνήμη"), false),
            "{normalizer}"
        );
        let counted = encoder.count(decomposed).expect("a count");
        assert_eq!(
            (counted.tokens, counted.reformed),
            (by_hand("μνήμη"), true),
            "{normalizer}"
        );
    }
    let world = World::new();
    let mut file = tokenizer(&WORDS);
    file["normalizer"] = json!({"type": "NFC"});
    model(world.folder.path(), "maker/small", &file, Some(TEMPLATE));
    let (id, verdict) = world.find(&samples(by_hand));
    assert_eq!(verdict, Verdict::Passed);
    assert_eq!(
        world.count(&id, decomposed, true).method,
        CountMethod::Estimated
    );
    assert_eq!(world.count(&id, "μνήμη", true).method, CountMethod::Exact);
}

#[test]
fn damaged_files_are_refused_and_never_end_the_process() {
    let whole = tokenizer(&WORDS).to_string();
    let mut unknown = tokenizer(&WORDS);
    unknown["normalizer"] = json!({"type": "Precompiled", "precompiled_charsmap": ""});
    let mut wrong_merge = tokenizer(&WORDS);
    wrong_merge["model"]["merges"] = json!([["no", "such"]]);
    let files = [
        String::new(),
        "{}".to_owned(),
        "[1]".to_owned(),
        whole.chars().take(1000).collect(),
        unknown.to_string(),
        wrong_merge.to_string(),
        json!({"model": {"type": "BPE"}}).to_string(),
    ];
    for file in files {
        assert!(
            Encoder::read(file.as_bytes()).is_err(),
            "{}",
            file.chars().take(80).collect::<String>()
        );
    }
}

#[test]
fn many_callers_and_more_models_than_stay_loaded_get_their_own_counts() {
    let folder = TempDir::new().expect("a folder");
    let words = [["alpha"], ["βήτα!"], ["gamma"], ["δέλτα"]];
    for (at, word) in words.iter().enumerate() {
        model(
            folder.path(),
            &format!("m{at}"),
            &tokenizer(word),
            Some(TEMPLATE),
        );
    }
    let book = Book::default();
    let found = book.discover(folder.path(), None, &[]).expect("a search");
    assert_eq!(found.profiles.len(), 4);
    std::thread::scope(|scope| {
        for caller in 0..4 {
            let (book, found) = (&book, &found);
            scope.spawn(move || {
                for round in 0..12 {
                    let at = (caller + round) % 4;
                    let count = book
                        .count(&CountRequest {
                            profile_id: Some(found.profiles[at].profile.profile_id.0.clone()),
                            text: words[at][0].repeat(3),
                            serialized: true,
                            text_class: None,
                        })
                        .expect("a count");
                    assert_eq!(count.tokens, 3, "model {at}");
                }
            });
        }
    });
}

#[test]
fn samples_need_a_model_and_have_a_limit() {
    let world = World::new();
    let one = samples(by_hand);
    let refused = world.book.discover(world.folder.path(), None, &one);
    assert!(matches!(refused, Err(CountError::Samples(_))));
    let many: Vec<Sample> = one.iter().cycle().take(65).cloned().collect();
    assert!(matches!(
        world
            .book
            .discover(world.folder.path(), Some("maker/small"), &many),
        Err(CountError::Samples(_))
    ));
    assert_eq!(CLASSES.len(), INPUTS.len());
}
