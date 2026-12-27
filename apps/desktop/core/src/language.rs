//! The language of the person, found the way every program of the harness finds it: the first of the three words that says something.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    En,
    El,
}

/// `word` looks into the environment. A window that the Finder starts has none of these words, so what the system prefers comes last.
pub fn language_of(word: impl Fn(&str) -> Option<String>, preferred: Option<&str>) -> Language {
    let said = ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .filter_map(|name| word(name))
        .find(|value| !value.is_empty() && value != "C" && value != "C.UTF-8")
        .or_else(|| preferred.map(str::to_string))
        .unwrap_or_default()
        .to_lowercase();
    let is_greek = said
        .strip_prefix("el")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(['_', '.', '@', '-']));
    if is_greek { Language::El } else { Language::En }
}
