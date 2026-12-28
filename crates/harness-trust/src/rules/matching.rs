//! How a rule's prefix fits a command.
//!
//! A refusal fits every spelling that starts the same program. An allowance fits only the plain spelling, because a
//! mistake there would let something through.

use super::command::{Part, Word, program};
use crate::text::fold;

/// One place of a prefix: any of these words.
pub(super) type Names = Vec<String>;

/// Options before the first real argument that take a value, for programs whose rules name a subcommand.
const VALUE_OPTIONS: &[(&str, &[&str])] = &[
    (
        "git",
        &[
            "-C",
            "-c",
            "--git-dir",
            "--work-tree",
            "--namespace",
            "--config-env",
            "--super-prefix",
            "--attr-source",
        ],
    ),
    (
        "docker",
        &[
            "--context",
            "-c",
            "-H",
            "--host",
            "--config",
            "-l",
            "--log-level",
        ],
    ),
    ("podman", &["--connection", "-c", "--url", "--log-level"]),
    (
        "kubectl",
        &[
            "-n",
            "--namespace",
            "--context",
            "--kubeconfig",
            "-s",
            "--server",
            "--cluster",
            "--user",
        ],
    ),
    (
        "npm",
        &[
            "--prefix",
            "-w",
            "--workspace",
            "--registry",
            "--userconfig",
        ],
    ),
    ("pnpm", &["-C", "--dir", "-F", "--filter", "--registry"]),
    ("yarn", &["--cwd", "--registry"]),
    ("cargo", &["--config", "--color", "-Z", "-C"]),
];
/// Variables that change how output looks and nothing else.
const HARMLESS: [&str; 10] = [
    "LANG",
    "LANGUAGE",
    "TZ",
    "NO_COLOR",
    "FORCE_COLOR",
    "CLICOLOR",
    "CI",
    "COLUMNS",
    "LINES",
    "RUST_BACKTRACE",
];

/// For a refusal or a question: the same program under any name, with other options in between.
pub(super) fn fits_loosely(prefix: &[Names], part: &Part) -> bool {
    let Some((first, rest)) = prefix.split_first() else {
        return false;
    };
    let Some(word) = part.words.first() else {
        return false;
    };
    let name = program(word);
    let same = first.iter().any(|wanted| {
        let wanted = wanted.rsplit('/').next().unwrap_or(wanted);
        fold(wanted) == name
    });
    same && rest_fits(&name, rest, &part.words[1..])
}

/// The words after the program begin with the wanted ones, when options and their values are left out.
pub(super) fn rest_fits(name: &str, wanted: &[Names], words: &[Word]) -> bool {
    let Some((first, rest)) = wanted.split_first() else {
        return true;
    };
    if first.iter().all(|option| option.starts_with('-')) {
        return first.iter().any(|option| has_option(words, option))
            && rest_fits(name, rest, words);
    }
    let values = VALUE_OPTIONS
        .iter()
        .find(|(program, _)| *program == name)
        .map_or(&[][..], |(_, options)| options);
    let mut at = 0;
    let mut may_be_value = false;
    while let Some(word) = words.get(at) {
        let text = word.text.as_str();
        if text == "--" {
            at += 1;
            may_be_value = false;
        } else if text.starts_with('-') || (name == "cargo" && text.starts_with('+')) {
            let takes_value = values.contains(&text);
            at += if takes_value { 2 } else { 1 };
            may_be_value = !takes_value && !text.contains('=') && text.starts_with('-');
        } else if first.iter().any(|wanted| wanted == text) {
            return rest_fits(name, rest, &words[at + 1..]);
        } else if may_be_value {
            // The value of an option that is not known, or already another command.
            at += 1;
            may_be_value = false;
        } else {
            return false;
        }
    }
    false
}

/// In a prefix: which lines `sed -n` prints (`5p`, `1,80p`, `10,$p`), and nothing else that a program of `sed` can do.
pub(super) const LINES: &str = "{lines}";

fn is_lines(text: &str) -> bool {
    let is_number = |text: &str| !text.is_empty() && text.bytes().all(|sign| sign.is_ascii_digit());
    text.strip_suffix('p').is_some_and(|lines| {
        let (from, to) = lines.split_once(',').unwrap_or((lines, "1"));
        is_number(from) && (is_number(to) || to == "$")
    })
}

/// The shell puts names of files in the place of this word, and does nothing else with it. In one of the shells `=a` is a program and `a=~` a
/// home folder, so a `=` stands only behind the name of an option.
fn is_pattern(word: &Word) -> bool {
    let text = word.text.as_str();
    !word.home
        && !word.masked
        && text.contains(['*', '?', '['])
        && !text.contains(['$', '`', '{', '}', '(', ')', '~', '\\'])
        && (text.starts_with("--") || !text.contains('='))
}

/// For an allowance: exactly these words, nothing unknown around them. `patterns`: the words behind the prefix may stand for files.
pub(super) fn fits_exactly(
    prefix: &[Names],
    unless: &[String],
    patterns: bool,
    part: &Part,
) -> bool {
    !part.wrapper
        && !part.more_words
        && !prefix.is_empty()
        && part.words.len() >= prefix.len()
        && part.environment.iter().all(|name| is_harmless(name))
        && part.settings.iter().all(|word| word.fixed)
        && part.words[..prefix.len()].iter().all(|word| word.fixed)
        && part.words[prefix.len()..]
            .iter()
            .all(|word| word.fixed || patterns && is_pattern(word))
        && prefix
            .iter()
            .zip(&part.words)
            .all(|(names, word)| !word.home && names.iter().any(|name| is_name(name, &word.text)))
        && !unless
            .iter()
            .any(|option| has_option(&part.words[1..], option))
}

fn is_name(name: &str, text: &str) -> bool {
    if name == LINES {
        is_lines(text)
    } else {
        name == text
    }
}

fn is_harmless(name: &str) -> bool {
    HARMLESS.contains(&name) || name.starts_with("LC_")
}

/// Whether an option is there in any form that programs accept: `--output=x`, `--outp x`, `-no x`, `-rf` for `-f -r`.
pub(super) fn has_option(words: &[Word], option: &str) -> bool {
    let long = option.starts_with("--");
    let letters = option.trim_start_matches('-');
    let short = |word: &&Word| word.text.starts_with('-') && !word.text.starts_with("--");
    if words.iter().any(|word| word.text == option) {
        return true;
    }
    if long {
        return words.iter().any(|word| {
            let name = word.text.split('=').next().unwrap_or(&word.text);
            // `--` alone ends the options and names none. One letter behind it is enough for GNU: `sed --e 'w x'`.
            name.len() > 2 && name.starts_with("--") && option.starts_with(name)
        });
    }
    if letters.chars().count() > 3 {
        // A longer name with one dash, like `-delete` or `-exec=x`, is written in full, and some programs take two dashes.
        return words.iter().any(|word| {
            let name = word.text.split('=').next().unwrap_or(&word.text);
            name.starts_with('-') && name.trim_start_matches('-') == letters
        });
    }
    letters.chars().all(|letter| {
        words
            .iter()
            .filter(short)
            .any(|word| word.text.contains(letter))
    })
}
