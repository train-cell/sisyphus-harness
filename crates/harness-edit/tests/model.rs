//! Random edits against a model that is so simple that it can be believed: a list of lines, and the numbers of the lines.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_edit::{Edit, apply, digest, read};
use proptest::prelude::*;

/// Few different lines, so that many of them stand there several times.
fn line() -> impl Strategy<Value = String> {
    prop::sample::select(vec![
        "",
        "}",
        "    pass",
        "α",
        "β = γ(1)",
        "x\ty",
        " ",
        "+",
        "-",
        "end",
        "@@",
    ])
    .prop_map(str::to_owned)
}

#[derive(Debug, Clone)]
struct File {
    lines: Vec<(String, bool)>,
    has_mark: bool,
    has_last: bool,
}

impl File {
    fn bytes(&self) -> Vec<u8> {
        let mut text = String::from(if self.has_mark { "\u{feff}" } else { "" });
        for (nth, (line, is_windows)) in self.lines.iter().enumerate() {
            text.push_str(line);
            if nth + 1 < self.lines.len() || self.has_last {
                text.push_str(if *is_windows { "\r\n" } else { "\n" });
            }
        }
        text.into_bytes()
    }
}

fn file() -> impl Strategy<Value = File> {
    let lines = prop::collection::vec((line(), any::<bool>()), 1..30);
    (lines, any::<bool>(), any::<bool>()).prop_map(|(mut lines, has_mark, has_last)| {
        // A last line without letters and without an ending is no line.
        if !has_last {
            lines.last_mut().unwrap().0 = "τέλος".into();
        }
        File {
            lines,
            has_mark,
            has_last,
        }
    })
}

fn contents(bytes: &[u8]) -> Vec<String> {
    let text = String::from_utf8(bytes.to_vec()).unwrap();
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    text.lines().map(str::to_owned).collect()
}

/// The text with one newline between lines and without the mark.
fn one_newline(bytes: &[u8]) -> String {
    let text = String::from_utf8(bytes.to_vec()).unwrap();
    text.trim_start_matches('\u{feff}').replace("\r\n", "\n")
}

/// Lines that an edit does not name keep every byte, also their ending: `first` ones at the start, and `last` ones at the end.
fn is_untouched(
    before: &[u8],
    after: &[u8],
    first: usize,
    last: usize,
) -> Result<(), TestCaseError> {
    let raw = |bytes: &[u8]| -> Vec<Vec<u8>> {
        let bytes = bytes.strip_prefix("\u{feff}".as_bytes()).unwrap_or(bytes);
        let lines = bytes.split_inclusive(|byte| *byte == b'\n');
        lines.map(<[u8]>::to_vec).collect()
    };
    let (mut one, mut other) = (raw(before), raw(after));
    // What is the last line now can get an ending or lose it.
    let of_start = first.min(other.len().saturating_sub(1));
    prop_assert_eq!(&one[..of_start], &other[..of_start]);
    one.reverse();
    other.reverse();
    let (one, other) = (one.iter().take(last), other.iter().take(last));
    prop_assert_eq!(one.collect::<Vec<_>>(), other.collect::<Vec<_>>());
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(600))]

    #[test]
    fn an_edit_by_anchors_is_the_same_edit_by_numbers(
        file in file(), spots in prop::collection::vec((0_usize..30, 0_usize..4, 0_u8..4), 1..4),
        new in prop::collection::vec(line(), 1..4),
    ) {
        let bytes = file.bytes();
        let shown = read(&bytes, 1, usize::MAX).unwrap();
        prop_assert_eq!(shown.lines.iter().map(|l| l.text.clone()).collect::<Vec<_>>(), contents(&bytes));
        let count = shown.count;
        let name = |at: usize| shown.lines[at].anchor.clone();
        let text = format!("{}\n", new.join("\n"));
        // The model goes from the end to the start, so that no number moves. Places that touch each other are left out.
        let mut spots: Vec<_> = spots.into_iter().map(|(at, more, kind)| (at % count, more, kind)).collect();
        spots.sort_unstable();
        let mut model = contents(&bytes);
        let mut edits = Vec::new();
        let mut before = count + 1;
        // The first line that an edit names, and the one after the last.
        let mut touched = (count, 0);
        for (at, more, kind) in spots.into_iter().rev() {
            let last = (at + more).min(count - 1);
            if last + 1 >= before {
                continue;
            }
            before = at;
            touched = (at, touched.1.max(last + 1));
            match kind {
                0 => {
                    model.splice(at..=last, new.clone());
                    edits.push(Edit::Replace { from: name(at), to: Some(name(last)), text: text.clone() });
                }
                1 => {
                    model.drain(at..=last);
                    edits.push(Edit::Delete { from: name(at), to: Some(name(last)) });
                }
                2 => {
                    model.splice(at..at, new.clone());
                    edits.push(Edit::InsertBefore { at: name(at), text: text.clone() });
                }
                _ => {
                    model.splice(at + 1..=at, new.clone());
                    edits.push(Edit::InsertAfter { at: name(at), text: text.clone() });
                }
            }
        }
        match apply(&bytes, &shown.sha256, &edits) {
            Ok(done) => {
                let is_cut = !contents(&done.bytes).is_empty() && !done.bytes.ends_with(b"\n");
                // Without a last ending an empty last line cannot be seen.
                if file.has_last || model.last().is_some_and(|line| !line.is_empty()) {
                    prop_assert_eq!(contents(&done.bytes), model);
                    prop_assert_eq!(is_cut, !file.has_last && !contents(&done.bytes).is_empty());
                }
                prop_assert_eq!(done.bytes.starts_with("\u{feff}".as_bytes()), file.has_mark);
                prop_assert_eq!(&done.sha256, &digest(&done.bytes));
                is_untouched(&bytes, &done.bytes, touched.0, count - touched.1)?;
                let fresh = read(&done.bytes, 1, usize::MAX).unwrap();
                for line in &done.near {
                    prop_assert_eq!(line, &fresh.lines[line.line - 1]);
                }
                // The diff is a patch that makes the same file again, and the numbers in it are right.
                let again = apply(&bytes, &shown.sha256, &[Edit::Patch { patch: done.diff.clone() }]).unwrap();
                prop_assert_eq!(contents(&again.bytes), contents(&done.bytes), "{}", done.diff);
                prop_assert!(again.remarks.is_empty(), "{:?}", again.remarks);
            }
            Err(error) => prop_assert!(error.message.contains("changes nothing"), "{}", error),
        }
    }

    #[test]
    fn old_text_gives_way_to_new_text_as_in_a_plain_string(
        file in file(), from in 0_usize..200, length in 1_usize..12, new in "[}αβ \n]{0,6}",
    ) {
        let bytes = file.bytes();
        let plain = one_newline(&bytes);
        let letters: Vec<char> = plain.chars().collect();
        let old: String = letters.iter().skip(from % letters.len()).take(length).collect();
        let times = plain.matches(&old).count();
        let edit = Edit::ReplaceText { old: old.clone(), new: new.clone(), times: Some(times) };
        match apply(&bytes, &digest(&bytes), &[edit]) {
            Ok(done) => {
                let mut wanted = plain.replace(&old, &new);
                // A file that ends with a newline keeps it.
                if file.has_last && !wanted.is_empty() && !wanted.ends_with('\n') {
                    wanted.push('\n');
                }
                prop_assert_eq!(one_newline(&done.bytes), wanted, "{:?} to {:?}", old, new);
                prop_assert_eq!(done.bytes.starts_with("\u{feff}".as_bytes()), file.has_mark);
                let lines = |text: &str| text.matches('\n').count();
                let end = plain.rfind(&old).unwrap() + old.len();
                let rest = lines(&plain[end..]).saturating_sub(1);
                is_untouched(&bytes, &done.bytes, lines(&plain[..plain.find(&old).unwrap()]), rest)?;
            }
            Err(error) => {
                let count = letters.len();
                let overlaps = (0..count).filter(|at| plain.chars().skip(*at).collect::<String>().starts_with(&old)).count() > times;
                // Only the last newline would go, and a file keeps it.
                let is_kept = format!("{}\n", plain.replace(&old, &new)) == plain;
                prop_assert!(old == new || overlaps || is_kept, "{error}: {old:?} to {new:?}");
            }
        }
    }

    /// Whatever the texts are, an edit is made or refused, and never ends the program.
    #[test]
    fn nothing_that_is_sent_ends_the_program(
        bytes in prop::collection::vec(any::<u8>(), 0..200), text in ".{0,40}", patch in "(@@ -[0-9]{1,3},?[0-9]{0,2} @@\n)?([ +\\\\-]?[a-c]{0,3}\n){0,8}",
        anchor in "[a-z0-9.+@]{0,12}",
    ) {
        let base = digest(&bytes);
        let _ = read(&bytes, 1, 50);
        for edit in [
            Edit::Patch { patch }, Edit::Replace { from: anchor.clone(), to: None, text: text.clone() },
            Edit::InsertAfter { at: anchor, text: text.clone() },
            Edit::ReplaceText { old: text.chars().take(2).collect(), new: text, times: None },
        ] {
            let _ = apply(&bytes, &base, &[edit]);
        }
    }
}
