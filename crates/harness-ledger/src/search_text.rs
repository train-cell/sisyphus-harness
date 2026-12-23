//! Search text for Greek and Latin (plan Appendix H7). The original text is kept for display and exact
//! identifiers. The search representation is derived on ingestion and on query by the same steps: case
//! folding, final sigma folded to sigma, and accents and combining marks removed. Code words stay whole in
//! `exact_terms`, so a path or identifier matches exactly.
//!
//! Limit: only the precomposed Greek monotonic and diaeresis letters and the common Latin accents are
//! folded. Polytonic Greek (U+1F00..U+1FFF) is not folded; it is kept as written.

use crate::error::{LedgerError, Result};

/// The version of the folding rules. A change to a rule needs a rebuild of the search rows.
pub const ANALYZER_VERSION: &str = "h7-1";

/// The folded search text of some text. Every step is also applied to the query.
#[must_use]
pub fn fold(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .filter(|c| !is_combining(*c))
        .map(base)
        .map(|c| if c == 'ς' { 'σ' } else { c })
        .collect()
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
        previous_lower = c.is_lowercase();
        if matches!(c, '_' | '-' | '/' | ':' | '.' | '\\') {
            spaced.push(' ');
        } else {
            spaced.push(c);
        }
    }
    fold(&spaced)
}

/// The exact terms: the whole words with their case folded and their accents kept. An accent decides
/// between `πότε` and `ποτέ`, so exact matches rank first.
#[must_use]
pub fn exact_terms(text: &str) -> String {
    text.to_lowercase()
}

/// A safe FTS5 expression for a query: each word of the folded query is quoted, so that punctuation and
/// operators in the query cannot change its meaning. The words are joined as an AND.
pub fn query_expression(query: &str) -> Result<String> {
    // Only the letters and digits of each word are kept, so no query character can act as an operator.
    let words: Vec<String> = body_text(query)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(|word| format!("\"{word}\""))
        .collect();
    if words.is_empty() {
        return Err(LedgerError::ContractRule {
            path: "/query".into(),
            message: "the search needs at least one word".into(),
        });
    }
    Ok(words.join(" "))
}

/// The lowercase form of the query, used to rank exact matches first.
#[must_use]
pub fn exact_query(query: &str) -> String {
    exact_terms(query.trim())
}

fn is_combining(c: char) -> bool {
    ('\u{0300}'..='\u{036F}').contains(&c)
}

fn base(c: char) -> char {
    match c {
        'ά' => 'α',
        'έ' => 'ε',
        'ή' => 'η',
        'ί' | 'ΐ' | 'ϊ' => 'ι',
        'ό' => 'ο',
        'ύ' | 'ΰ' | 'ϋ' => 'υ',
        'ώ' => 'ω',
        'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        'ý' | 'ÿ' => 'y',
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
    fn the_query_is_quoted_so_operators_cannot_change_it() {
        assert_eq!(
            query_expression("NOT \"x\" μνημη").unwrap(),
            "\"not\" \"x\" \"μνημη\""
        );
        assert_eq!(query_expression("a").unwrap(), "\"a\"");
        assert!(query_expression("  ... ").is_err());
    }
}
