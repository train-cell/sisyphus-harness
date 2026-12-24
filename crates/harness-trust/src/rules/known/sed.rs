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
    let first = read.words.first().map(|word| (*word).clone());
    let written = read
        .values
        .into_iter()
        .map(|(_, value)| value)
        .collect::<Vec<_>>();
    let scripts = if written.is_empty() {
        first.into_iter().collect()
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
    Ok(changes.then_some(Look::Changes).into_iter().collect())
}

/// The commands of `sed` that start a program, or read and write a file. A script that is not one of the plain ones counts as such.
fn sed_reaches(script: &str) -> bool {
    script.split(['\n', ';']).any(|command| {
        let command = command.trim_start_matches(|sign: char| {
            sign.is_ascii_digit() || matches!(sign, ' ' | ',' | '$' | '!' | '{' | '}' | '+' | '~')
        });
        let command = command
            .strip_prefix('/')
            .and_then(|rest| rest.split_once('/'))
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
            Some('a' | 'i' | 'c' | '#') => false,
            Some(_) => true,
        }
    })
}
