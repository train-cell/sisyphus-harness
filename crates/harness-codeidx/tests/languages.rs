//! What is asked of every language that the index reads, and so of the next one before anybody has written a test for it. The project of each
//! question is the sample of the language. `Rules::sample` in `src/rules.rs` says what stands in it.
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

/// What the second file uses: the name, the words of the use, and who uses it.
const USES: [(&str, &str, &str); 3] = [
    ("Alpha", "Alpha(1)", "Beta"),
    ("Eta", "Eta\n", "Iota"),
    ("Omega.Theta", "Theta()\n", "Kappa"),
];

/// Where a use stands in a text. The end of a line has a sign in some languages.
fn place_of(text: &str, words: &str) -> usize {
    let signed = words.replace('\n', ";\n");
    let first = text.find(words).or_else(|| text.find(&signed));
    first.unwrap_or_else(|| panic!("the sample has no {words:?}"))
}

/// The second file stands in the answer, or the answer says that something is missing. Each name has one user there.
fn is_honest(sample: Sample, impact: &Impact) -> bool {
    !impact.is_complete || impact.callers.iter().any(|hit| hit.path == sample[1].0)
}

/// Says that `wanted` is not among those that were found, surely or as a guess.
fn missing(found: &[String], wanted: &str) -> Option<String> {
    let is_there = found.iter().any(|one| one.trim_end_matches('?') == wanted);
    (!is_there).then(|| format!("{found:?} without {wanted}"))
}

fn kinds(impact: &Impact) -> Vec<GapKind> {
    impact.gaps.iter().map(|gap| gap.kind).collect()
}

/// Every wrong answer of every language, so one red run says all of it.
fn of_all(ask: impl Fn(Language, Sample) -> Vec<String>) {
    let wrong = languages().flat_map(|(language, _)| {
        let (sample, _) = language.sample();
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
fn never_blind_for_a_method_a_function_that_is_handed_on_and_a_name_that_hides_a_module() {
    of_all(|_, sample| {
        let bank = project(sample, str::to_owned);
        let wrong = USES.iter().filter_map(|(asked, _, user)| {
            let found = bank.callers(asked);
            missing(&found, &format!("{} {user}", sample[1].0))
        });
        wrong.collect()
    });
}

#[test]
fn never_complete_when_a_name_is_made_at_run_time() {
    of_all(|language, sample| {
        let (_, more) = language.sample();
        let impact = project(sample, |text| format!("{text}{more}")).impact("Omega.Theta", 1);
        let is_open = !impact.is_complete && kinds(&impact).contains(&GapKind::DynamicCall);
        // Only Rust has no way to ask for a name while it runs.
        let is_wrong = !is_open && !(more.is_empty() && language == Language::Rust);
        let wrong = is_wrong.then(|| format!("silent about {more:?}: {:?}", impact.gaps));
        wrong.into_iter().collect()
    });
}

/// As it is after somebody has copied the folder of a project.
#[test]
fn never_blind_for_a_project_that_is_there_twice() {
    of_all(|_, sample| {
        let mut texts: Vec<(String, &str)> = Vec::new();
        for folder in ["now", "old"] {
            texts.extend(
                sample
                    .iter()
                    .map(|(path, text)| (format!("{folder}/{path}"), *text)),
            );
        }
        let files = texts.iter().map(|(path, text)| (path.as_str(), *text));
        let both = Project::of(&files.collect::<Vec<_>>());
        let mut wrong = Vec::new();
        for folder in ["now", "old"] {
            let impact = both.impact(&format!("{folder}/{}", sample[0].0), 1);
            let found = common::short(&impact.callers);
            let wanted = USES.map(|(_, _, user)| format!("{folder}/{} {user}", sample[1].0));
            wrong.extend(wanted.iter().filter_map(|wanted| missing(&found, wanted)));
            // The test names the project as others do, by its name where it has one.
            let tests = both.tests(&format!("{folder}/{}", sample[1].0), 1);
            let own = format!("{folder}/{} ", sample[2].0);
            let is_there = tests.iter().any(|one| one.starts_with(&own));
            wrong.extend((!is_there).then(|| format!("{tests:?} without {own}")));
        }
        wrong
    });
}

#[test]
fn never_complete_when_the_file_of_the_caller_ends_too_early() {
    of_all(|_, sample| {
        let whole = sample[1].1;
        let mut wrong = Vec::new();
        for (asked, words, user) in USES {
            // As long as the use is not cut off, it is a use.
            let last = place_of(whole, words) + words.trim_end_matches([')', '\n']).len();
            for at in (last..whole.len()).filter(|at| whole.is_char_boundary(*at)) {
                let impact = project(sample, |text| text[..at].to_owned()).impact(asked, 1);
                if !is_honest(sample, &impact) {
                    wrong.push(format!("{user} is missing in {:?}", &whole[..at]));
                }
            }
        }
        wrong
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
        let text = sample[1].1;
        let mut wrong = Vec::new();
        for (asked, words, user) in USES {
            let ends = text[..place_of(text, words)].match_indices('\n');
            for at in std::iter::once(0).chain(ends.map(|(at, _)| at + 1)) {
                for more in broken {
                    let with = format!("{}{more}{}", &text[..at], &text[at..]);
                    let impact = project(sample, |_| with.clone()).impact(asked, 1);
                    if !is_honest(sample, &impact) {
                        wrong.push(format!("{user} is missing in {with:?}"));
                    }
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
    for (nth, (language, endings)) in all.iter().enumerate() {
        assert!(!endings.is_empty(), "{language:?}");
        for (other, others) in &all[..nth] {
            assert_ne!(language, other);
            let both = endings.iter().find(|ending| others.contains(ending));
            assert_eq!(both, None, "{language:?} and {other:?}");
        }
        // A row that names another language would answer with the reader of that one.
        let index = project(language.sample().0, str::to_owned);
        assert!(
            index.index.len() >= 3,
            "{language:?} does not read its own sample"
        );
    }
}
