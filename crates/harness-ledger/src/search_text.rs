//! Search text for Greek and Latin (plan Appendix H7). The original text is kept for display and exact
//! identifiers. The search representation is derived on ingestion and on query by the same steps: case
//! folding, final sigma folded to sigma, and accents and combining marks removed. Code words stay whole in
//! `exact_terms`, so a path or identifier matches exactly.
//!
//! The steps are Unicode canonical decomposition (NFD), case folding, removal of every combining mark (general
//! category Mark) and composition (NFC), for all scripts. Polytonic Greek therefore folds to the letters it is built from:
//! `ᾅδης` and `άδης` are one word, and so are `Ἀθῆναι` and `αθηναι`. Hangul syllables decompose into jamo by the
//! same rule and are composed again at the end.

use std::collections::HashMap;
use std::ops::Range;
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

/// The version of the folding rules. A change to a rule needs a rebuild of the search rows. It stays at `h7-1`:
/// nothing has been released, so no stored row was folded by an earlier rule.
pub const ANALYZER_VERSION: &str = "h7-1";

/// The folded search text of some text. Every step is also applied to the query.
#[must_use]
pub fn fold(text: &str) -> String {
    let mut folded = String::with_capacity(text.len());
    for c in text
        .nfd()
        .flat_map(char::to_lowercase)
        .filter(|c| !is_combining_mark(*c))
    {
        match c {
            'ß' => folded.push_str("ss"),
            _ => folded.push(folded_letter(c)),
        }
    }
    folded.nfc().collect()
}

/// Letters that lowercase leaves alone, but that Unicode case folding joins with their plain letter: final
/// sigma, the micro sign that a Mac keyboard types, the Greek letters used as symbols, and long s.
const fn folded_letter(c: char) -> char {
    match c {
        'ς' => 'σ',
        '\u{b5}' => 'μ',
        'ϐ' => 'β',
        'ϑ' => 'θ',
        'ϕ' => 'φ',
        'ϖ' => 'π',
        'ϰ' => 'κ',
        'ϱ' => 'ρ',
        'ϵ' => 'ε',
        'ſ' => 's',
        _ => c,
    }
}

/// The text to index in the body column: code words are split at case changes, `_`, `-`, `/`, `:` and
/// then folded. Splitting makes `parseRequest` findable as `parse` and `request`.
#[must_use]
pub fn body_text(text: &str) -> String {
    let mut spaced = String::with_capacity(text.len() + 8);
    let mut previous_lower = false;
    for c in text.chars() {
        if c.is_uppercase() && previous_lower {
            spaced.push(' ');
        }
        // An accent that is stored as its own character belongs to the letter before it.
        if !is_combining_mark(c) {
            previous_lower = c.is_lowercase();
        }
        if matches!(c, '_' | '-' | '/' | ':' | '.' | '\\') {
            spaced.push(' ');
        } else {
            spaced.push(c);
        }
    }
    fold(&spaced)
}

/// The exact terms: the whole words with their case folded and their accents kept, in one normal form (NFC), so
/// that composed and decomposed text give the same row. An accent decides between `πότε` and `ποτέ`, so exact
/// matches rank first.
#[must_use]
pub fn exact_terms(text: &str) -> String {
    text.to_lowercase().nfc().collect()
}

/// The words of a text as the index has them: folded, and split where the index splits them.
#[must_use]
pub fn words(text: &str) -> Vec<String> {
    body_text(text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// A subject in the one form that is compared: `Θύρα του API` and `θυρα  του api` are one subject.
#[must_use]
pub fn subject(text: &str) -> String {
    words(text).join(" ")
}

/// The number of words in a passage, at most, and how many of them come before the first matching word.
const PASSAGE_WORDS: usize = 24;
/// The characters of a passage, at most (contract `MemoryHit`), and how many of them come before the match when a word
/// is so long that 24 words are more than that.
const PASSAGE_CHARS: usize = 1000;
const CHARS_BEFORE: usize = 300;
const PASSAGE_BEFORE: usize = 8;

/// The passage of a hit for the words of a query. See [`passage_with`].
#[must_use]
pub fn passage(body: &str, query: &str) -> String {
    let wanted = words(query)
        .into_iter()
        .map(|word| vec![word])
        .collect::<Vec<_>>();
    passage_with(body, &wanted)
}

/// The passage of a hit, as text alone. See [`passage_at`].
#[must_use]
pub fn passage_with(body: &str, wanted: &[Vec<String>]) -> String {
    passage_at(body, wanted).text
}

/// A passage and where it stands in the whole text. Places count characters (Unicode code points).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Passage {
    pub text: String,
    pub start: usize,
    pub end: usize,
}

/// The passage of a hit: at most 24 words of the original text, where the most different words of the question come together.
/// Each entry of `wanted` holds the folded words that count as one. Matching is done on the folded text, as in the index. The passage is cut from the body itself, so its
/// capitals, accents and final sigma are the ones the note was written with. A cut end is marked with an ellipsis.
/// A body with no matching word (its title matched) shows its start.
#[must_use]
pub fn passage_at(body: &str, wanted: &[Vec<String>]) -> Passage {
    passage_shown(body, body.as_bytes(), wanted)
}

/// The same passage with the words of `shown`: the body byte for byte, but with a `*` for each byte that must not be seen. Who hides
/// something has to see the whole body, because a passage can begin in the middle of it. The place is the one in the body.
#[must_use]
pub fn passage_shown(body: &str, shown: &[u8], wanted: &[Vec<String>]) -> Passage {
    let spans = word_spans(body);
    if spans.is_empty() {
        return Passage::default();
    }
    let matches: Vec<(usize, usize)> = spans
        .iter()
        .enumerate()
        .filter_map(|(index, &(start, end))| {
            let word = fold(&body[start..end]);
            let which = wanted.iter().position(|same| same.contains(&word))?;
            Some((index, which))
        })
        .collect();
    let first = densest(&matches);
    // A note of 24 words or fewer is shown whole; a longer one gets a full window, which is moved back at the end.
    let begin = if spans.len() <= PASSAGE_WORDS {
        0
    } else {
        first
            .saturating_sub(PASSAGE_BEFORE)
            .min(spans.len() - PASSAGE_WORDS)
    };
    let stop = (begin + PASSAGE_WORDS).min(spans.len());
    // The punctuation after the last word belongs to it, so the cut runs to the next word, not to the word's end.
    let start = if begin == 0 { 0 } else { spans[begin].0 };
    let end = if stop == spans.len() {
        body.len()
    } else {
        spans[stop].0
    };
    let (start, end) = fitting(body, start, end, spans[first].0);
    let written = body[start..end].trim();
    let start = start + body[start..end].len() - body[start..end].trim_start().len();
    let first = body[..start].chars().count();
    let mut text = String::new();
    if !body[..start].trim().is_empty() {
        text.push('…');
    }
    text.push_str(&seen(body, shown, start..start + written.len()));
    if !body[end..].trim().is_empty() {
        text.push('…');
    }
    Passage {
        text,
        start: first,
        end: first + written.chars().count(),
    }
}

/// A part of the body as it may be seen. What was hidden becomes one short mark, which does not say how long it was. Stars of the body
/// itself stay as they are.
fn seen(body: &str, shown: &[u8], part: Range<usize>) -> String {
    // Without a byte for each byte nobody knows what may be seen.
    let Some(shown) = shown
        .get(part.clone())
        .filter(|_| shown.len() == body.len())
    else {
        return String::new();
    };
    let written = &body.as_bytes()[part];
    if shown == written {
        return String::from_utf8_lossy(written).into_owned();
    }
    let mut found = Vec::with_capacity(written.len());
    let mut at = 0;
    while at < shown.len() {
        let stars = shown[at..].iter().take_while(|byte| **byte == b'*').count();
        if stars == 0 {
            found.push(shown[at]);
        } else if shown[at..at + stars] == written[at..at + stars] {
            found.extend(&shown[at..at + stars]);
        } else {
            found.extend(b"***");
        }
        at += stars.max(1);
    }
    String::from_utf8_lossy(&found).into_owned()
}

/// The place of the match from which on the most different words follow in what a passage shows after it. The first such place wins.
fn densest(matches: &[(usize, usize)]) -> usize {
    let room = PASSAGE_WORDS - PASSAGE_BEFORE;
    let mut best = (0, 0);
    let mut inside: HashMap<usize, usize> = HashMap::new();
    let mut end = 0;
    for &(from, which) in matches {
        while let Some(&(index, word)) = matches.get(end)
            && index < from + room
        {
            *inside.entry(word).or_default() += 1;
            end += 1;
        }
        if inside.len() > best.0 {
            best = (inside.len(), from);
        }
        if let Some(count) = inside.get_mut(&which) {
            *count -= 1;
            if *count == 0 {
                inside.remove(&which);
            }
        }
    }
    best.1
}

/// The part of `start..end` that leaves room for the two ellipses in `PASSAGE_CHARS`, with the match in it.
fn fitting(body: &str, start: usize, end: usize, matched: usize) -> (usize, usize) {
    let room = PASSAGE_CHARS - 2;
    if body[start..end].chars().count() <= room {
        return (start, end);
    }
    let begin = body[start..matched]
        .char_indices()
        .rev()
        .nth(CHARS_BEFORE - 1)
        .map_or(start, |(index, _)| start + index);
    let stop = body[begin..end]
        .char_indices()
        .nth(room)
        .map_or(end, |(index, _)| begin + index);
    (begin, stop)
}

/// The words of a text, split as the index splits them: a run of letters, digits and marks, cut again where a
/// capital follows a lower-case letter (`parseRequest`), as `body_text` does. Each word is a byte range of the text.
pub(crate) fn word_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut open: Option<usize> = None;
    let mut previous_lower = false;
    for (index, c) in text.char_indices() {
        if !(c.is_alphanumeric() || is_combining_mark(c)) {
            spans.extend(open.take().map(|start| (start, index)));
            previous_lower = false;
            continue;
        }
        if c.is_uppercase() && previous_lower {
            spans.extend(open.take().map(|start| (start, index)));
        }
        if open.is_none() {
            open = Some(index);
        }
        if !is_combining_mark(c) {
            previous_lower = c.is_lowercase();
        }
    }
    if let Some(start) = open {
        spans.push((start, text.len()));
    }
    spans
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_with_two_forms_are_one_letter() {
        assert_eq!(fold("10 \u{b5}m"), fold("10 μm"));
        assert_eq!(fold("Straße"), "strasse");
        assert_eq!(fold("ϑεός ΟΔΟΣ"), "θεοσ οδοσ");
        assert_eq!(fold("한국어"), "한국어");
    }

    #[test]
    fn a_case_change_splits_the_same_way_in_every_normal_form() {
        let composed: String = "καλήΜέρα naïveÉtat".nfc().collect();
        let decomposed: String = composed.nfd().collect();
        assert_ne!(composed, decomposed);
        assert_eq!(body_text(&composed), "καλη μερα naive etat");
        assert_eq!(body_text(&decomposed), body_text(&composed));
    }

    use unicode_normalization::UnicodeNormalization;

    #[test]
    fn polytonic_greek_folds_to_the_letters_it_is_built_from() {
        assert_eq!(fold("ᾅδης"), fold("άδης"));
        assert_eq!(fold("Ἀθῆναι"), "αθηναι");
    }

    #[test]
    fn exact_terms_are_one_normal_form_for_composed_and_decomposed_text() {
        let composed = "Ποτέ Ἀθῆναι";
        let decomposed: String = composed.nfd().collect();
        assert_eq!(exact_terms(&decomposed), exact_terms(composed));
    }

    #[test]
    fn the_required_greek_cases_fold_to_the_same_text() {
        assert_eq!(fold("μνήμη"), fold("μνημη"));
        assert_eq!(fold("ΣΙΣΥΦΟΣ"), fold("Σίσυφος"));
        assert_eq!(fold("Σίσυφος"), fold("Σισυφοσ"));
        assert_eq!(fold("προϊόν"), fold("προιον"));
        assert_eq!(fold("café"), fold("cafe"));
    }

    #[test]
    fn decomposed_accents_and_final_sigma_fold_like_precomposed_ones() {
        assert_eq!(fold("μνη\u{0301}μη"), fold("μνήμη"));
        assert_eq!(fold("λόγος"), "λογοσ");
        assert_eq!(fold("ΚΑΦΕ\u{0301}"), "καφε");
    }

    #[test]
    fn an_ambiguous_pair_folds_together_but_keeps_its_exact_accent() {
        assert_eq!(fold("πότε"), fold("ποτέ"));
        assert_ne!(exact_terms("πότε"), exact_terms("ποτέ"));
    }

    #[test]
    fn code_words_are_split_for_the_body_and_kept_whole_for_exact_matches() {
        assert_eq!(body_text("parseRequest"), "parse request");
        assert_eq!(body_text("src/lib.rs"), "src lib rs");
        assert_eq!(exact_terms("src/Lib.rs"), "src/lib.rs");
    }

    #[test]
    fn a_mixed_greek_sentence_with_a_path_keeps_both_forms() {
        let text = "Διόρθωσε το src/main_loop.rs στο Σίσυφος";
        assert!(body_text(text).contains("σισυφοσ"));
        assert!(exact_terms(text).contains("src/main_loop.rs"));
    }

    #[test]
    fn a_passage_names_its_characters_in_the_whole_text() {
        let before = "Πρώτα είπαμε πολλά άλλα πράγματα που δεν έχουν σχέση με το θέμα μας. ";
        let body = format!("{before}{before}Η θύρα 😀 είναι 8642, νομίζω. {before}{before}");
        let wanted = vec![vec!["8642".to_owned()]];
        let found = passage_at(&body, &wanted);
        let cut: String = body
            .chars()
            .skip(found.start)
            .take(found.end - found.start)
            .collect();
        assert_eq!(found.text, format!("…{cut}…"));
        assert!(cut.contains("8642") && !cut.starts_with(' ') && !cut.ends_with(' '));

        let whole = passage_at("  Θύρα 8642  ", &wanted);
        assert_eq!(
            (whole.text.as_str(), whole.start, whole.end),
            ("Θύρα 8642", 2, 11)
        );
        assert_eq!(passage_at(" ... ", &wanted), Passage::default());
    }
}
