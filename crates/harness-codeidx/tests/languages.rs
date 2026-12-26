//! What is asked of every language that the index reads, and so of the next one before anybody has written a test for it. The project of each
//! question is the sample of the language (`src/rules.rs`): `Beta` calls `Alpha`, and the test `gamma` calls `Beta`.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::{GapKind, Impact, Language, Sample, languages};
use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;

/// The project of a sample. In the file of the caller stands what `change` makes of it.
fn project(sample: Sample, change: impl Fn(&str) -> String) -> Project {
    let caller = change(sample[1].1);
    let texts = sample.iter().enumerate();
    let files: Vec<(&str, &str)> = texts
        .map(|(nth, (path, text))| (*path, if nth == 1 { caller.as_str() } else { *text }))
        .collect();
    Project::of(&files)
}

/// The caller stands in the answer, or the answer says that something is missing.
fn is_honest(sample: Sample, impact: &Impact) -> bool {
    !impact.is_complete || impact.callers.iter().any(|hit| hit.path == sample[1].0)
}

fn kinds(impact: &Impact) -> Vec<GapKind> {
    impact.gaps.iter().map(|gap| gap.kind).collect()
}

/// Every wrong answer of every language, so one red run says all of it.
fn of_all(ask: impl Fn(Language, Sample) -> Vec<String>) {
    let wrong = languages().flat_map(|(language, _, sample)| {
        assert!(sample.len() >= 3, "{language:?} has no sample");
        let wrong = ask(language, sample);
        wrong
            .into_iter()
            .map(move |wrong| format!("{language:?}: {wrong}"))
    });
    let wrong: Vec<String> = wrong.collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

fn differs(what: &str, found: &[String], wanted: &[String]) -> Option<String> {
    (found != wanted).then(|| format!("{what}: {found:?} and not {wanted:?}"))
}

#[test]
fn a_caller_in_another_file_and_its_test_are_found() {
    of_all(|_, sample| {
        let bank = project(sample, str::to_owned);
        let [_, (caller, _), (test, _), ..] = sample else {
            unreachable!()
        };
        let far = bank.impact("Alpha", 2);
        let is_open = (!far.is_complete).then(|| format!("not complete: {:?}", far.gaps));
        let tests = bank.tests("Alpha", 2);
        let is_test = |found: &[String]| matches!(found, [one] if one.starts_with(test) && one.ends_with("gamma"));
        let near = bank.tests("Beta", 1);
        [
            differs(
                "callers",
                &bank.callers("Alpha"),
                &[format!("{caller} Beta")],
            ),
            differs("callers of the caller", &bank.callers("Beta"), &[]),
            differs("tests in one step", &bank.tests("Alpha", 1), &[]),
            (!is_test(&tests)).then(|| format!("tests in two steps: {tests:?}")),
            (!is_test(&near)).then(|| format!("tests of the caller: {near:?}")),
            is_open,
        ]
        .into_iter()
        .flatten()
        .collect()
    });
}

#[test]
fn names_can_be_greek() {
    of_all(|_, sample| {
        let greek = |text: &str| text.replace("Alpha", "Άλφα").replace("Beta", "Βήτα");
        let texts: Vec<(&str, String)> = sample
            .iter()
            .map(|(path, text)| (*path, greek(text)))
            .collect();
        let files: Vec<(&str, &str)> = texts
            .iter()
            .map(|(path, text)| (*path, text.as_str()))
            .collect();
        let found = Project::of(&files).callers("Άλφα");
        let wanted = [format!("{} Βήτα", sample[1].0)];
        differs("callers", &found, &wanted).into_iter().collect()
    });
}

#[test]
fn a_caller_that_is_gone_is_no_caller() {
    of_all(|_, sample| {
        let mut bank = project(sample, str::to_owned);
        fs::remove_file(bank.root().join(sample[1].0)).unwrap();
        bank.update();
        differs("callers", &bank.callers("Alpha"), &[])
            .into_iter()
            .collect()
    });
}

#[test]
fn never_complete_when_the_file_of_the_caller_ends_too_early() {
    of_all(|_, sample| {
        let whole = sample[1].1;
        // As long as the call is not cut off, it is a call.
        let last = whole.find("Alpha(1)").unwrap() + "Alpha(".len();
        let cuts = (last..whole.len()).filter(|at| whole.is_char_boundary(*at));
        let wrong = cuts.filter(|at| {
            let impact = project(sample, |text| text[..*at].to_owned()).impact("Alpha", 1);
            !is_honest(sample, &impact)
        });
        wrong
            .map(|at| format!("the caller is missing in {:?}", &whole[..at]))
            .collect()
    });
}

#[test]
fn never_complete_when_a_line_before_the_call_is_broken() {
    of_all(|_, sample| {
        let broken = [
            "((((\n",
            "}\n",
            "\"\n",
            "'\n",
            "`\n",
            "@#$%\n",
            "/*\n",
            "/* /* */\n",
            "\"\"\"\n",
            "'''\n",
            "r#\"\n",
        ];
        let places = |text: &str| -> Vec<usize> {
            let call = text.find("Alpha(1)").unwrap();
            let ends = text[..call].match_indices('\n').map(|(at, _)| at + 1);
            std::iter::once(0).chain(ends).collect()
        };
        let mut wrong = Vec::new();
        for at in places(sample[1].1) {
            for more in broken {
                let with = |text: &str| format!("{}{more}{}", &text[..at], &text[at..]);
                let impact = project(sample, with).impact("Alpha", 1);
                if !is_honest(sample, &impact) {
                    wrong.push(format!("the caller is missing in {:?}", with(sample[1].1)));
                }
            }
        }
        wrong
    });
}

#[test]
fn never_complete_with_a_file_that_nobody_can_read() {
    of_all(|_, sample| {
        let place = |bank: &Project| bank.root().join(sample[1].0);
        let mut wrong = Vec::new();
        let mut expect = |what: &str, bank: &Project, kind: GapKind| {
            let impact = bank.impact("Alpha", 1);
            if impact.is_complete || !kinds(&impact).contains(&kind) {
                wrong.push(format!("{what}: {:?}", impact.gaps));
            }
        };

        let mut bank = project(sample, str::to_owned);
        let latin = [sample[1].1.as_bytes(), &[b'\n', 0xE9, b'\n']].concat();
        fs::write(place(&bank), latin).unwrap();
        bank.update();
        expect("no UTF-8", &bank, GapKind::Unreadable);

        let large = project(sample, |text| format!("{text}{}", "\n".repeat(1 << 20)));
        expect("too large", &large, GapKind::TooLarge);

        let mut closed = project(sample, str::to_owned);
        fs::write(place(&closed), "\n").unwrap();
        fs::set_permissions(place(&closed), Permissions::from_mode(0o000)).unwrap();
        closed.update();
        expect("closed", &closed, GapKind::Unreadable);

        let deep = |text: &str| {
            let all = format!("{}Alpha(1){}", "(".repeat(5_000), ")".repeat(5_000));
            text.replacen("Alpha(1)", &all, 1)
        };
        let impact = project(sample, deep).impact("Alpha", 1);
        if !is_honest(sample, &impact) {
            wrong.push("the caller is missing in a file that is nested deep".to_owned());
        }
        wrong
    });
}

#[test]
fn every_language_has_a_row_of_its_own() {
    let all: Vec<_> = languages().collect();
    for (nth, (language, endings, sample)) in all.iter().enumerate() {
        assert!(!endings.is_empty(), "{language:?}");
        for (other, others, _) in &all[..nth] {
            assert_ne!(language, other);
            let both = endings.iter().find(|ending| others.contains(ending));
            assert_eq!(both, None, "{language:?} and {other:?}");
        }
        // A row that names another language would answer with the reader of that one.
        let index = project(sample, str::to_owned);
        assert!(
            index.index.len() >= 3,
            "{language:?} does not read its own sample"
        );
    }
}
