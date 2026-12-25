//! Finds a command of Ring 3 inside a command that no rule knows (plan §6.2: the automatic review never approves Ring 3).
//!
//! Nobody can list every program that starts another one. So this looks at every word as if a command started there, and at
//! every text once more as a shell would read it. It is meant to find too much: a wrong hit costs one question to a person,
//! and a miss would let a review answer what only a person may.

use super::command::{Part, Word, program, read_shell};
use super::ring3::{DELETERS, TABLE, part_of, rest_fits_at, ring3_reason, special};

/// A text that is quoted more often than this has something to hide.
const MAX_LAYERS: usize = 8;
/// More programs of interest than this in one command are not looked at one by one.
const MAX_PLACES: usize = 64;
const TOO_MUCH: &str = "it hides too many commands in one";

/// Why one of these parts may start something of Ring 3, or nothing when no word of them says so.
#[must_use]
pub fn hidden_ring3(parts: &[Part]) -> Option<&'static str> {
    held(parts, 0)
}

fn held(parts: &[Part], layer: usize) -> Option<&'static str> {
    if layer > MAX_LAYERS {
        return Some(TOO_MUCH);
    }
    let mut again = Vec::new();
    for part in parts {
        let words = || {
            part.words
                .iter()
                .chain(&part.settings)
                .map(|word| word.text.as_str())
        };
        let whole = words().collect::<Vec<_>>().join(" ");
        let input = part.input.iter().map(|input| input.text.as_str());
        for text in std::iter::once(whole.as_str()).chain(input) {
            if let Some(reason) = scan(&tokens(text)) {
                return Some(reason);
            }
            if has_quotes(text) {
                again.extend(read_shell(text).parts);
            }
        }
        // One word with a lone quote would spoil the reading of the whole line.
        for text in words().filter(|text| has_quotes(text)) {
            again.extend(read_shell(text).parts);
        }
    }
    if again.is_empty() {
        None
    } else {
        held(&again, layer + 1)
    }
}

fn has_quotes(text: &str) -> bool {
    text.contains(['\'', '"', '\\'])
}

/// The words of a text in any language: whatever is between spaces, quotes, brackets and signs. A variable or a pattern
/// becomes a word that can be anything.
fn tokens(text: &str) -> Vec<Word> {
    let mut found = Vec::new();
    let mut word = String::new();
    let mut anything = false;
    for character in text.chars().chain([' ']) {
        match character {
            '$' | '*' | '?' | '[' | '{' => anything = true,
            '_' | '.' | '-' | '/' | '+' | '@' | ':' | '~' | '%' => word.push(character),
            letter if letter.is_alphanumeric() => {
                if anything && word.is_empty() {
                    found.push(Word {
                        fixed: false,
                        ..Word::fixed("")
                    });
                    anything = false;
                }
                word.push(letter);
            }
            _ => {
                if anything {
                    found.push(Word {
                        fixed: false,
                        ..Word::fixed("")
                    });
                } else if !word.is_empty() {
                    found.push(Word::fixed(&word));
                    // `run:git` can be two words. An address is one.
                    if word.contains(':') && !word.contains("://") {
                        found.extend(
                            word.split(':')
                                .filter(|piece| !piece.is_empty())
                                .map(Word::fixed),
                        );
                    }
                }
                word.clear();
                anything = false;
            }
        }
    }
    found
}

/// The name of a program that starts at this word. A path inside the project is a file like any other, so `docs/mail` is no
/// mail program, and an address is no program at all.
fn starts(word: &Word) -> Option<(String, bool)> {
    if !word.fixed || word.text.contains("://") || word.text.starts_with('-') {
        return None;
    }
    let is_file =
        word.text.contains('/') && !word.text.starts_with(['/', '~']) && !word.text.contains("..");
    Some((program(word), is_file))
}

fn scan(words: &[Word]) -> Option<&'static str> {
    let names: Vec<Option<(String, bool)>> = words.iter().map(starts).collect();
    for entry in TABLE {
        let is_program = |at: &usize| match &names[*at] {
            Some((name, is_file)) => {
                entry.programs.contains(&name.as_str()) && !(*is_file && entry.commands.is_empty())
            }
            // Any program at all, when a command of this entry follows.
            None => !words[*at].fixed && !entry.commands.is_empty(),
        };
        let Some(first) = (0..words.len()).find(is_program) else {
            continue;
        };
        if entry.commands.is_empty() {
            return Some(entry.reason);
        }
        let name = names[first].as_ref().map_or("", |(name, _)| name.as_str());
        let is_open = !name.is_empty()
            && words[first + 1..]
                .iter()
                .find(|word| !word.text.starts_with('-'))
                .is_some_and(|word| !word.fixed);
        let is_command = |at: usize| {
            entry
                .commands
                .iter()
                .any(|command| rest_fits_at(name, command, words, at))
        };
        if is_open || (first + 1..words.len()).any(is_command) {
            return Some(entry.reason);
        }
    }
    let places: Vec<usize> = (0..words.len())
        .filter(|at| {
            names[*at]
                .as_ref()
                .is_some_and(|(name, _)| special(name) || DELETERS.contains(&name.as_str()))
        })
        .collect();
    if places.len() > MAX_PLACES {
        return Some(TOO_MUCH);
    }
    places.into_iter().find_map(|at| {
        let rest = &words[at..];
        if names[at]
            .as_ref()
            .is_some_and(|(name, _)| DELETERS.contains(&name.as_str()))
        {
            let leaves = |word: &Word| {
                !word.fixed || word.text.starts_with(['/', '~']) || word.text.contains("..")
            };
            return rest[1..]
                .iter()
                .any(leaves)
                .then_some("it deletes something outside the project, or it is not clear what");
        }
        ring3_reason(&part_of(rest))
    })
}
