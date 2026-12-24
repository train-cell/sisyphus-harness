//! Which words a search takes for one word: the forms of a word (`θύρες`, `θυρών`) and its aliases (`port`).
//!
//! The ledger folds accents, capitals and final sigma, and this module never does it again: every word that comes in is
//! folded already, and the words of the rules are folded once by the function of the ledger. A question is widened here; the
//! index is not. So new rules (contract `SearchRules`) take effect at once and no note has to be read in again.

use harness_protocol::contracts_generated::tokenizer_generated::{EndingFamilyScript, SearchRules};
use harness_protocol::decode;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};

/// The rules that come with the harness.
const BUILT_IN: &str = include_str!("rules.json");
/// The points at which the ledger splits code words. Rules that ask for others would describe another index.
const SPLIT_POINTS: [&str; 6] = ["_", "-", "/", ":", ".", "\\"];
/// Words that one word is widened to, at most. A question has at most 32 words, so its length stays bounded.
pub const MAX_OTHERS: usize = 96;

/// Why rules cannot be used. The rules that were in use stay in use.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum RulesError {
    #[error("the search rules do not have the shape of SearchRules: {0}")]
    Shape(String),
    #[error("the search rules ask for split points that the index does not have")]
    SplitPoints,
}

/// How the ledger folds a text.
pub type Fold = fn(&str) -> String;

#[derive(Debug, Clone)]
struct Family {
    script: EndingFamilyScript,
    shortest_stem: usize,
    endings: Vec<String>,
}

/// Rules that are ready for use.
#[derive(Debug, Clone)]
pub struct Rules {
    families: Vec<Family>,
    aliases: HashMap<String, Vec<String>>,
    fillers: HashSet<String>,
}

impl Rules {
    /// The rules that come with the harness.
    pub fn built_in(fold: Fold) -> Result<Self, RulesError> {
        let value =
            serde_json::from_str(BUILT_IN).map_err(|error| RulesError::Shape(error.to_string()))?;
        Self::read(&value, fold)
    }

    /// Rules from a value of the contract `SearchRules`.
    pub fn read(value: &Value, fold: Fold) -> Result<Self, RulesError> {
        let rules: SearchRules =
            decode(value).map_err(|error| RulesError::Shape(error.to_string()))?;
        let asked: BTreeSet<&str> = rules.split_points.iter().map(String::as_str).collect();
        // `::` is two of the colons at which the index splits.
        let known = SPLIT_POINTS.into_iter().chain(["::"]);
        if !asked.is_subset(&known.collect()) {
            return Err(RulesError::SplitPoints);
        }
        let mut aliases: HashMap<String, Vec<String>> = HashMap::new();
        for alias in &rules.aliases {
            let term = fold(&alias.term);
            for other in alias.expansions.iter().map(|other| fold(other)) {
                // Whoever asks for `port` also means `θύρα`, so an alias is read in both directions.
                aliases.entry(term.clone()).or_default().push(other.clone());
                aliases.entry(other).or_default().push(term.clone());
            }
        }
        let families = rules.word_forms.unwrap_or_default().into_iter();
        Ok(Self {
            families: families
                .map(|family| Family {
                    script: family.script,
                    shortest_stem: usize::try_from(family.shortest_stem).unwrap_or(usize::MAX),
                    endings: family.endings.iter().map(|ending| fold(ending)).collect(),
                })
                .collect(),
            aliases,
            fillers: rules
                .filler_words
                .unwrap_or_default()
                .iter()
                .map(|word| fold(word))
                .collect(),
        })
    }

    /// True for a word that says little about a note, such as an article.
    #[must_use]
    pub fn is_filler(&self, word: &str) -> bool {
        self.fillers.contains(word)
    }

    /// The other words that a folded word stands for: its forms, its aliases and their forms. The word itself is not among
    /// them. An alias of several words is one text with spaces.
    #[must_use]
    pub fn others(&self, word: &str) -> Vec<String> {
        let mut found = Vec::new();
        let mut seen: HashSet<String> = HashSet::from([word.to_owned()]);
        let mut add = |other: String| {
            if found.len() < MAX_OTHERS && seen.insert(other.clone()) {
                found.push(other);
            }
        };
        let forms = self.forms(word);
        // The aliases come before the forms of the aliases, so that a word with many forms does not push them out.
        let named = std::iter::once(word)
            .chain(forms.iter().map(String::as_str))
            .filter_map(|form| self.aliases.get(form))
            .flatten();
        let named: Vec<String> = named.cloned().collect();
        forms.into_iter().for_each(&mut add);
        named.iter().cloned().for_each(&mut add);
        named
            .iter()
            .flat_map(|alias| self.forms(alias))
            .for_each(&mut add);
        found
    }

    /// Every word that shares a stem and a family of endings with this one.
    fn forms(&self, word: &str) -> Vec<String> {
        let is_greek = |c: char| ('α'..='ω').contains(&c);
        let script = if word.chars().all(is_greek) {
            EndingFamilyScript::Greek
        } else if word.chars().all(|c| c.is_ascii_lowercase()) {
            EndingFamilyScript::Latin
        } else {
            return Vec::new();
        };
        let mut found = BTreeSet::new();
        for family in self
            .families
            .iter()
            .filter(|family| family.script == script)
        {
            for ending in &family.endings {
                let Some(stem) = word.strip_suffix(ending.as_str()) else {
                    continue;
                };
                if stem.chars().count() >= family.shortest_stem {
                    found.extend(family.endings.iter().map(|other| format!("{stem}{other}")));
                }
            }
        }
        found.remove(word);
        found.into_iter().collect()
    }
}
