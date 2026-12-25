//! How the words of a command are read by the options that the table has for it.

use super::super::command::Word;
use super::WRITTEN;

/// The words of a command without its options, and the values of its options.
pub(super) struct Read<'a> {
    pub words: Vec<&'a Word>,
    pub values: Vec<(String, Word)>,
    /// An option says that files are changed (`+` in the table), or that nothing is (`?`).
    pub writes: bool,
    pub only_looks: bool,
}

/// Reads options of this list and the words around them. `stops`: only up to the first word, because the rest is for what that one starts.
pub(super) fn read<'a>(
    options: &str,
    words: &'a [Word],
    stops: bool,
) -> Result<Read<'a>, Option<&'static str>> {
    let mut found = Read {
        words: Vec::new(),
        values: Vec::new(),
        writes: false,
        only_looks: false,
    };
    let mut is_over = false;
    let mut rest = words.iter();
    while let Some(word) = rest.next() {
        if !word.text.starts_with('-') {
            is_clear(word)?;
            if word.text.starts_with('@') {
                return Err(Some("a word with @ names a file with more options in it"));
            }
            found.words.push(word);
            if stops {
                found.words.extend(rest);
                break;
            }
        } else if word.text == "--" && word.fixed && !is_over {
            is_over = true;
        } else if is_over || !word.fixed {
            return Err(None);
        } else {
            let read = option(options, &word.text)?;
            found.writes |= is_marked(options, '+', &word.text);
            found.only_looks |= is_marked(options, '?', &word.text);
            let Some((name, value)) = read else {
                continue;
            };
            let value = match value {
                Some(value) => Word::fixed(value),
                None => rest.next().ok_or(None)?.clone(),
            };
            if !value.fixed
                || value.home
                || value.text.starts_with('-')
                || !takes(options, &name, &value.text)
            {
                return Err(None);
            }
            found.values.push((name, value));
        }
    }
    if options.starts_with('!') && !found.words.is_empty() {
        return Err(None);
    }
    Ok(found)
}

/// The name of the option that takes a value here, and the value when it is joined to it. Nothing when all options of this word stand alone.
fn option<'a>(
    options: &str,
    text: &'a str,
) -> Result<Option<(String, Option<&'a str>)>, Option<&'static str>> {
    let has = |name: &str| options.split(' ').any(|one| plain(one) == name);
    let has_value = |name: &str| value_of(options, name).is_some();
    if text == "-" || text.ends_with(['=', ':']) {
        return Err(None);
    }
    if has(text) {
        return Ok(None);
    }
    if text.starts_with("--") {
        let (name, value) = text
            .split_once('=')
            .map_or((text, None), |(name, value)| (name, Some(value)));
        return if has_value(name) {
            Ok(Some((name.to_owned(), value)))
        } else {
            Err(None)
        };
    }
    // `-am` is `-a -m`, and what stands behind an option with a value is this value.
    for (at, letter) in text.char_indices().skip(1) {
        let name = format!("-{letter}");
        if has(&name) {
            continue;
        }
        let value = Some(&text[at + letter.len_utf8()..]).filter(|value| !value.is_empty());
        return if has_value(&name) {
            Ok(Some((name, value)))
        } else {
            Err(None)
        };
    }
    Ok(None)
}

/// An option of the table without its mark.
fn plain(option: &str) -> &str {
    option.trim_start_matches(['+', '?'])
}

/// What stands behind the name of an option that takes a value.
fn value_of<'a>(options: &'a str, name: &str) -> Option<&'a str> {
    let mut all = options.split(' ');
    all.find_map(|one| {
        plain(one)
            .strip_prefix(name)
            .filter(|rest| rest.starts_with(['=', ':']))
    })
}

/// Whether one of the options in this word has the mark. Of `-qw` it is each letter for the mark of a change, so rather one too many.
fn is_marked(options: &str, mark: char, text: &str) -> bool {
    let mut all = options.split(' ').filter_map(|one| one.strip_prefix(mark));
    all.any(|name| {
        let is_letter = mark == '+' && name.len() == 2 && !text.starts_with("--");
        text == name || is_letter && text.contains(&name[1..])
    })
}

fn takes(options: &str, name: &str, value: &str) -> bool {
    let is_number = |sign: char| sign.is_ascii_digit() || sign == '.';
    let is_name = |sign: char| sign.is_alphanumeric() || matches!(sign, '_' | '-' | ',');
    let is_plain =
        !value.is_empty() && (value.chars().all(is_name) || value.chars().all(is_number));
    match value_of(options, name).and_then(|rest| rest.split_at_checked(1)) {
        Some((":", _)) => true,
        Some((_, "")) => is_plain,
        Some((_, known)) => known.split('|').any(|one| one == value),
        None => false,
    }
}

/// A pattern that begins with its sign can become an option, when a file has such a name. One that asks for names with a dot in front means files
/// that are hidden, like `.env`, or it leads up and out of the project.
pub(super) fn is_clear(word: &Word) -> Result<(), Option<&'static str>> {
    let text = word.text.as_str();
    let open = text.find(['*', '?', '[', '{']).unwrap_or_default();
    let start = text[..open].rfind('/').map_or(0, |at| at + 1);
    let mut names = text[start..].split(['/', '{', ',']);
    let is_pattern = !text.starts_with(['*', '?', '[', '{', '~'])
        && !text.contains(['$', '`'])
        && !names.any(|name| name.starts_with('.'));
    if !word.home && (word.fixed || is_pattern) {
        Ok(())
    } else {
        Err(Some("a part of it is known only while it runs"))
    }
}

/// The first word that is no option, and everything behind it.
pub(super) fn first_of<'a>(
    options: &str,
    words: &'a [Word],
) -> Result<(&'a Word, &'a [Word]), Option<&'static str>> {
    let read = read(options, words, true)?.words;
    let first = read.first().ok_or(Some(WRITTEN))?;
    Ok((first, &words[words.len() + 1 - read.len()..]))
}

/// Whoever starts a tool takes a `--` away. An option behind it is still judged as one, and that is stricter.
pub(super) fn without_end(words: &[Word]) -> Vec<Word> {
    words
        .iter()
        .filter(|word| word.text != "--")
        .cloned()
        .collect()
}
