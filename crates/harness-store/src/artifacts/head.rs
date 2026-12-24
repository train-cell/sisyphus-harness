//! The head of a skill or a rule: the lines between two `---` at the top of its file. It is read here as `harness_memory.vault.header` reads it,
//! and only when it is written plainly: `name: value`, a list of words, and one block of `name: value` lines below a name. YAML knows many
//! ways to write a member so that a simple reader does not see it. Such a head is not guessed about.

use crate::names::is_invisible;
use serde_json::{Map, Value};

/// The longest head that our own reader takes, in letters.
const LONGEST: usize = 16 * 1024;

/// The head of a text.
#[derive(Debug, PartialEq)]
pub(super) struct Head<'a> {
    /// As it stands there.
    pub raw: &'a str,
    /// Its members, with their names in small letters. `None`: it is not written plainly, or it has no end.
    pub members: Option<Map<String, Value>>,
}

/// The head of a text, when it has one.
pub(super) fn of(text: &str) -> Option<Head<'_>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let strange = Head {
        raw: text,
        members: None,
    };
    let Some(inside) = after_fence(text) else {
        // Another program may be more patient about what stands in front of it.
        let shown =
            text.trim_start_matches(|sign: char| sign.is_whitespace() || is_invisible(sign));
        return after_fence(shown).map(|_| strange);
    };
    let mut end = 0;
    for line in inside.split_inclusive('\n') {
        let bare = line.trim_end_matches(['\n', '\r']);
        let bare = bare.trim_end_matches([' ', '\t']);
        if bare == "---" || bare == "..." {
            let raw = &inside[..end];
            let is_short = raw.chars().count() <= LONGEST;
            let members = is_short.then(|| members_of(raw)).flatten();
            return Some(Head { raw, members });
        }
        end += line.len();
    }
    Some(strange)
}

/// The text after a first line that is `---`.
fn after_fence(text: &str) -> Option<&str> {
    let (first, rest) = text.split_once('\n')?;
    let first = first.strip_suffix('\r').unwrap_or(first);
    let is_fence = first
        .strip_prefix("---")
        .is_some_and(|rest| rest.trim_matches([' ', '\t']).is_empty());
    is_fence.then_some(rest)
}

fn members_of(raw: &str) -> Option<Map<String, Value>> {
    let mut found = Map::new();
    // The member whose lines come next, and how far they are moved in.
    let mut above: Option<(String, Option<usize>)> = None;
    for line in raw.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        // A reader of YAML ends a line at signs that nobody sees here.
        if line.chars().any(|sign| {
            sign.is_control() || is_invisible(sign) || matches!(sign, '\u{2028}' | '\u{2029}')
        }) {
            return None;
        }
        let bare = line.trim_matches(' ');
        if bare.is_empty() || bare.starts_with('#') {
            continue;
        }
        let moved = line.len() - line.trim_start_matches(' ').len();
        let item = bare.strip_prefix("- ");
        if moved == 0 && item.is_none() {
            let (name, value) = member(bare)?;
            above = value.is_empty().then(|| (name.clone(), None));
            let value = value_of(&name, value)?;
            if found.insert(name, value).is_some() {
                return None;
            }
            continue;
        }
        let (name, column) = above.as_mut()?;
        if *column.get_or_insert(moved) != moved {
            return None;
        }
        add_below(found.get_mut(name)?, bare, item)?;
    }
    Some(found)
}

/// One more line of the member above: a word of its list or a member of its block.
fn add_below(above: &mut Value, bare: &str, item: Option<&str>) -> Option<()> {
    let is_first = *above == Value::String(String::new());
    if let Some(item) = item {
        if is_first {
            *above = Value::Array(Vec::new());
        }
        above.as_array_mut()?.push(word(item.trim_matches(' '))?);
        return Some(());
    }
    if is_first {
        *above = Value::Object(Map::new());
    }
    let (name, value) = member(bare)?;
    let value = if value.is_empty() {
        Value::String(String::new())
    } else {
        word(value)?
    };
    let is_new = above.as_object_mut()?.insert(name, value).is_none();
    is_new.then_some(())
}

/// The name of a member in small letters, and the text behind it.
fn member(line: &str) -> Option<(String, &str)> {
    let (name, value) = line.split_once(':')?;
    let is_plain = name.starts_with(|sign: char| sign.is_ascii_alphanumeric())
        && name
            .chars()
            .all(|sign| sign.is_ascii_alphanumeric() || matches!(sign, '-' | '_'));
    let is_apart = value.is_empty() || value.starts_with(' ');
    (is_plain && is_apart).then(|| (name.to_ascii_lowercase(), value.trim_matches(' ')))
}

fn value_of(name: &str, value: &str) -> Option<Value> {
    if value.is_empty() {
        return Some(Value::String(String::new()));
    }
    if let Some(inside) = value.strip_prefix('[') {
        let words = inside.strip_suffix(']')?.split(',');
        let words = words.map(|one| {
            let one = one.trim_matches(' ');
            word(one).filter(|_| !one.is_empty() && !one.contains(['[', ']', '{', '}']))
        });
        return words.collect::<Option<Vec<_>>>().map(Value::Array);
    }
    // Many descriptions have a colon and no quotes. Our reader takes them as they are.
    let is_free = name == "description" && !value.starts_with(NOT_FIRST);
    if is_free {
        return Some(Value::String(value.to_owned()));
    }
    word(value)
}

/// Signs with which YAML begins something else than a plain text.
const NOT_FIRST: &[char] = &[
    '&', '*', '!', '|', '>', '%', '@', '`', '{', '}', '[', ']', ',', '?', ':', '#', '"', '\'',
];

/// One text, with or without quotes.
fn word(text: &str) -> Option<Value> {
    if text.starts_with('"') {
        // Half a letter is read in another way by each reader.
        let has_half = text.to_ascii_lowercase().contains("\\ud");
        let found = serde_json::from_str::<String>(text).ok()?;
        return (!has_half).then_some(Value::String(found));
    }
    if let Some(inside) = text.strip_prefix('\'') {
        let inside = inside.strip_suffix('\'')?;
        let plain = inside.replace("''", "");
        return (!plain.contains('\'')).then(|| Value::String(inside.replace("''", "'")));
    }
    let is_plain = !text.starts_with(NOT_FIRST)
        && !text.starts_with("- ")
        && text != "-"
        && !text.contains(": ")
        && !text.ends_with(':')
        && !text.contains(" #");
    is_plain.then(|| Value::String(text.to_owned()))
}

/// The words of a member such as `allowed-tools`: a list, or a text with commas or spaces between them. `Bash(git add:*)` is one word.
pub(super) fn words(value: &Value) -> Option<Vec<String>> {
    match value {
        Value::Array(items) => items
            .iter()
            .map(|item| item.as_str().map(str::to_owned))
            .collect(),
        Value::String(text) => Some(words_in(text)),
        _ => None,
    }
}

fn words_in(text: &str) -> Vec<String> {
    let is_between = |sign: char| sign.is_whitespace() || sign == ',' || sign == '(';
    let mut found = Vec::new();
    let mut rest = text.trim_start_matches(is_between);
    while !rest.is_empty() {
        let mut end = rest.find(is_between).unwrap_or(rest.len());
        if rest[end..].starts_with('(') {
            end += rest[end..].find(')').map_or(0, |closed| closed + 1);
        }
        found.push(rest[..end].to_owned());
        rest = rest[end..].trim_start_matches(is_between);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    const CASES: &str = include_str!("../../tests/data/heads.json");

    /// The same cases go through our own reader in `python/tests/harness_memory/test_heads.py`.
    #[test]
    fn a_head_reads_as_our_own_reader_takes_it_or_not_at_all() {
        let cases: Value = serde_json::from_str(CASES).unwrap();
        let cases = cases["cases"].as_array().unwrap();
        assert!(cases.len() > 25);
        for case in cases {
            let (name, text) = (&case["name"], case["text"].as_str().unwrap());
            let head = of(text).unwrap_or_else(|| panic!("{name} has a head"));
            let read = head.members.map(Value::Object);
            assert_eq!(
                read.clone().unwrap_or(Value::Null),
                case["members"],
                "{name}"
            );
            let Some(members) = read else { continue };
            let tools = words(&members["allowed-tools"]).unwrap_or_default();
            assert_eq!(serde_json::json!(tools), case["tools"], "{name}");
        }
    }

    #[test]
    fn a_text_without_a_head_has_none_and_a_long_one_is_not_read() {
        for text in [
            "",
            "# Τίτλος\n",
            "Κείμενο\n---\nname: s\n---\n",
            "----\nname: s\n---\n",
        ] {
            assert_eq!(of(text), None, "{text:?}");
        }
        let long = |letters: usize| format!("---\n# {}\n---\n", "λ".repeat(letters));
        assert!(of(&long(LONGEST - 3)).unwrap().members.is_some());
        assert!(of(&long(LONGEST - 2)).unwrap().members.is_none());
    }
}
