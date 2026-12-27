//! The programs of `sed`, which can start other programs and write other files.

use super::super::command::Word;
use super::{INSIDE, LOST, Look, read};

/// What `sed` does with these words.
pub(super) fn sed(options: &str, words: &[Word]) -> Result<Vec<Look>, Option<&'static str>> {
    // `-i`, `-i ''` and `-i.bak` change the file itself.
    let is_ending = |rest: &str| {
        rest.is_empty() || rest.starts_with('.') && rest[1..].chars().all(char::is_alphanumeric)
    };
    let in_place = |word: &Word| word.fixed && word.text.strip_prefix("-i").is_some_and(is_ending);
    let changes = words.iter().any(in_place);
    // On macOS `-i` takes the next word as an ending, whatever it is, and then another word is the script.
    let mut pairs = words.windows(2);
    if cfg!(target_os = "macos")
        && pairs.any(|pair| pair[0].text == "-i" && !(pair[1].fixed && pair[1].text.is_empty()))
    {
        return Err(Some(
            "sed of this system takes the word behind -i as an ending; write -i ''",
        ));
    }
    let rest: Vec<Word> = words
        .iter()
        .enumerate()
        .filter(|(at, word)| {
            let is_empty_ending = *at > 0 && word.text.is_empty() && in_place(&words[at - 1]);
            !in_place(word) && !is_empty_ending
        })
        .map(|(_, word)| word.clone())
        .collect();
    let read = read(options, &rest, false)?;
    let mut files: Vec<Word> = read.words.into_iter().cloned().collect();
    let written = read
        .values
        .into_iter()
        .map(|(_, value)| value)
        .collect::<Vec<_>>();
    let scripts = if written.is_empty() {
        files.drain(..files.len().min(1)).collect()
    } else {
        written
    };
    if scripts.is_empty()
        || scripts
            .iter()
            .any(|script| !script.fixed || sed_reaches(&script.text))
    {
        return Err(Some(INSIDE));
    }
    let empties = |script: &Word| {
        script
            .text
            .split([';', '\n'])
            .any(|command| command.trim() == "d")
    };
    if changes && scripts.iter().any(empties) {
        return Err(Some(LOST));
    }
    let mut looks = vec![Look::Names(files.clone())];
    if changes {
        looks.extend([Look::Changes, Look::Rewrites(files)]);
    }
    Ok(looks)
}

/// The script with a letter for each set like `[a-z]`. A set can hold the sign that ends a pattern elsewhere, so nothing for one that holds more
/// than letters, numbers and a few plain signs.
fn without_sets(script: &str) -> Option<String> {
    const CLASSES: [&str; 6] = ["space", "alpha", "digit", "alnum", "upper", "lower"];
    let mut text = script.to_owned();
    for class in CLASSES {
        text = text.replace(&format!("[:{class}:]"), "x");
    }
    let mut parts = text.split('[');
    let mut out = parts.next()?.to_owned();
    for part in parts {
        let (set, rest) = part.split_once(']')?;
        let is_plain = |sign: char| sign.is_alphanumeric() || " -^_.,:+*".contains(sign);
        if set.is_empty() || !set.chars().all(is_plain) {
            return None;
        }
        out.push('x');
        out.push_str(rest);
    }
    Some(out)
}

/// The commands of `sed` that start a program, or read and write a file. A script that is not one of the plain ones counts as such.
fn sed_reaches(script: &str) -> bool {
    let Some(script) = without_sets(script) else {
        return true;
    };
    script.split(['\n', ';']).any(|command| {
        let command = command.trim_start_matches(|sign: char| {
            sign.is_ascii_digit() || matches!(sign, ' ' | ',' | '$' | '!' | '{' | '}' | '+' | '~')
        });
        let command = command
            .strip_prefix('/')
            .and_then(|rest| rest.split_once('/'))
            // An address that goes on behind `\/` ends somewhere else.
            .filter(|(address, _)| !address.contains('\\'))
            .map_or(command, |(_, rest)| {
                rest.trim_start_matches([' ', '!', 'I', '{'])
            });
        let mut signs = command.chars();
        match signs.next() {
            None => false,
            Some('s' | 'y') => {
                let Some(border) = signs.next() else {
                    return true;
                };
                let mut seen = 0;
                let mut is_escaped = false;
                let flags: String = signs
                    .filter(|sign| {
                        let is_border = *sign == border && !is_escaped;
                        is_escaped = *sign == '\\' && !is_escaped;
                        let is_flag = seen == 2;
                        seen += usize::from(is_border && seen < 2);
                        is_flag
                    })
                    .collect();
                seen < 2
                    || !flags
                        .trim_end_matches([' ', '}'])
                        .chars()
                        .all(|flag| flag.is_ascii_digit() || "gpIiMm".contains(flag))
            }
            Some(
                'd' | 'D' | 'p' | 'P' | 'q' | 'Q' | 'n' | 'N' | 'h' | 'H' | 'g' | 'G' | 'x' | '=',
            ) => !signs.as_str().trim_end_matches([' ', '}', 'x']).is_empty(),
            Some('a' | 'i' | 'c') => false,
            Some(_) => true,
        }
    })
}
