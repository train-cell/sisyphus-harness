//! The commands that an automatic review may answer for (plan §6.2). An unknown program, subcommand or option is for a person, so what nobody has
//! thought of here costs a question and nothing more.
//!
//! What stands here runs in the sandbox, which has no network, no secrets and no place to write outside of the project. The list says two
//! things: the words of the command mean what they seem to mean, and every program that it starts is one of these or a file that it names.
//! What a tool loads by itself, like its settings and the tests of the project, is not in the command, and nobody here looks at it.

use super::command::{Part, Word, program};
use sed::sed;
use table::How::{
    Awk, Branch, Changes, Copies, Deletes, Jq, Makes, Mode, Module, Moves, One, Packs, Plain, Runs,
    Script, Sed, Starts, Switches,
};
use table::{Form, JS, PY, SYSTEM};

mod act;
mod sed;
mod table;

pub use act::{Act, act, makes};

/// How a file that runs is read before it does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    Shell,
    JavaScript,
    Python,
}

/// What only the project itself can say. `permission/command/looks.rs` looks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Look {
    /// This file runs. Without a language its first line says how.
    Runs(String, Option<Language>),
    /// The script of `package.json` with this name runs, with these words behind it.
    Script(String, Vec<String>),
    /// A file or folder is made out of the others. `moves`: they are gone from where they were.
    Makes {
        target: Word,
        sources: Vec<Word>,
        moves: bool,
    },
    /// The word means a branch or a module. If a file has this name, it means that file.
    NoFile(String),
    /// A file, or a folder with all that is in it, goes away for good.
    Deletes(String),
    /// Files of the project get another content, so a program that was read before is another one after it.
    Changes,
}

/// Wrappers that change nothing about the command behind them. What `env` sets for it is in `Part::environment`.
const WRAPPERS: [&str; 9] = [
    "time", "gtime", "nice", "gnice", "timeout", "gtimeout", "env", "genv", "command",
];

pub(super) const WRITTEN: &str = "a program is written into the command itself, or it reads one";
pub(super) const OWN: &str = "it would speak for you to this program";
pub const LOST: &str = "what it throws away cannot be brought back";
pub(super) const RIGHTS: &str = "it changes who may do what";
const SWITCHED: &str = "a shell takes a word with + for an option and starts the file behind it";
const INSIDE: &str =
    "a program inside of it can start another one, show the environment or write another file";

/// What has to be looked up in the project before a review may answer for this part. An error has a reason, or nothing when the form is only not
/// known.
pub(super) fn known(part: &Part) -> Result<Vec<Look>, Option<&'static str>> {
    let Some((first, words)) = part.words.split_first() else {
        return Ok(Vec::new());
    };
    // A program has the name that is written there. In another case, or with another letter, it is another one.
    let name = first.text.as_str();
    let bare = of_the_system(name);
    if part.wrapper {
        let is_shell = matches!(program(first).as_str(), "sh" | "bash" | "zsh" | "dash");
        return if WRAPPERS.contains(&bare) {
            Ok(Vec::new())
        } else {
            Err(is_shell.then_some(WRITTEN))
        };
    }
    let own = name.strip_prefix("./").unwrap_or(name);
    if let Some(tool) = own.strip_prefix("node_modules/.bin/") {
        return form(&[JS], tool, words);
    }
    if bare.contains('/') {
        return runs(first, None, words);
    }
    form(&[SYSTEM, JS, PY], bare, words)
}

/// A program of the system, also when its folder stands before its name.
fn of_the_system(name: &str) -> &str {
    let folders = ["/usr/bin/", "/bin/"];
    let mut bare = folders
        .iter()
        .filter_map(|folder| name.strip_prefix(folder));
    bare.next().unwrap_or(name)
}

/// The entry of the list for a command, and the words behind its name.
fn entry<'a>(
    tables: &[&'static [Form]],
    name: &str,
    words: &'a [Word],
) -> Option<(&'static Form, &'a [Word])> {
    let is_python = name.strip_prefix("python").is_some_and(|rest| {
        rest.chars()
            .all(|sign| sign.is_ascii_digit() || sign == '.')
    });
    let name = if is_python { "python" } else { name };
    // The words of the program that this entry has, when it is about this command.
    let fits = |(key, ..): &&Form| {
        let mut key = key.split(' ');
        key.next() == Some(name)
            && key.clone().count() <= words.len()
            && key
                .zip(words)
                .all(|(one, word)| word.fixed && word.text == one)
    };
    let length = |(key, ..): &&Form| key.split(' ').count();
    let all = tables.iter().flat_map(|table| table.iter());
    let found = all.filter(fits).max_by_key(length)?;
    Some((found, &words[length(&found) - 1..]))
}

fn form(
    tables: &[&'static [Form]],
    name: &str,
    words: &[Word],
) -> Result<Vec<Look>, Option<&'static str>> {
    let ((_, how, options), words) = entry(tables, name, words).ok_or(None)?;
    let read = || read(options, words, false);
    let nothing = |is_right: bool| if is_right { Ok(Vec::new()) } else { Err(None) };
    match *how {
        Plain => read().map(|_| Vec::new()),
        Changes => read().map(|_| vec![Look::Changes]),
        One => nothing(read()?.words.len() <= 1),
        Switches => nothing(!words.is_empty() && read()?.words.is_empty()),
        Runs(language) => {
            // `-c`, `-e` and their relatives have the program itself as their value.
            let file = first_of(options, words);
            let (file, rest) = file.map_err(|why| why.or(Some(WRITTEN)))?;
            if language == Language::Shell && file.text.starts_with('+') {
                return Err(Some(SWITCHED));
            }
            runs(file, Some(language), rest)
        }
        Script => script(options, words),
        Starts(table) => {
            let (tool, rest) = first_of(options, words)?;
            form(&[table], &tool.text, &without_end(rest))
        }
        Module => {
            let (module, rest) = first_of(options, words)?;
            let name = module.text.split('.').next().unwrap_or_default();
            let mut looks = form(&[PY], &module.text, &without_end(rest))?;
            looks.extend(
                ["{}.py", "{}/__init__.py"].map(|file| Look::NoFile(file.replace("{}", name))),
            );
            Ok(looks)
        }
        Copies | Moves => {
            let mut sources = read()?.words;
            let target = sources.pop().filter(|_| !sources.is_empty()).ok_or(None)?;
            Ok(vec![Look::Makes {
                target: target.clone(),
                sources: sources.into_iter().cloned().collect(),
                moves: matches!(how, Moves),
            }])
        }
        Makes => {
            let files = read()?.words;
            nothing(!files.is_empty())?;
            Ok(files.into_iter().map(made).collect())
        }
        Packs => {
            // `tar czf x` is `tar -czf x`.
            let mut words = words.to_vec();
            let first = words.first_mut().ok_or(None)?;
            if !first.text.starts_with('-') {
                first.text.insert(0, '-');
            }
            nothing(first.text.contains('c'))?;
            let read = self::read(options, &words, false)?;
            let archive = read.values.iter().find(|(name, _)| name == "-f");
            let (_, archive) = archive.ok_or(None)?;
            Ok(vec![made(archive)])
        }
        Deletes => {
            let targets = read()?.words;
            if targets.is_empty() || !targets.iter().all(|word| word.fixed) {
                return Err(Some(LOST));
            }
            let all = targets.into_iter();
            Ok(all.map(|word| Look::Deletes(word.text.clone())).collect())
        }
        Branch => match read()?.words.as_slice() {
            // Behind `--` it is a file for sure.
            [name]
                if words.iter().all(|word| word.text != "--")
                    && name.fixed
                    && !name.text.contains(['*', '?', '[', ':', '\\']) =>
            {
                Ok(vec![Look::NoFile(name.text.clone()), Look::Changes])
            }
            _ => Err(Some(LOST)),
        },
        Mode => {
            const USUAL: [&str; 11] = [
                "+x", "u+x", "a+x", "ug+x", "-x", "644", "755", "600", "700", "0644", "0755",
            ];
            let (mode, rest) = words.split_first().ok_or(None)?;
            let is_usual = mode.fixed && USUAL.contains(&mode.text.as_str());
            let is_clear =
                self::read(options, rest, false).is_ok_and(|read| !read.words.is_empty());
            if is_usual && is_clear {
                Ok(Vec::new())
            } else {
                Err(Some(RIGHTS))
            }
        }
        Sed => sed(options, words),
        Awk => program_inside(read()?, &["system", "getline", "|", ">", "@", "environ"]),
        Jq => program_inside(read()?, &["env", "import", "include"]),
    }
}

fn made(target: &Word) -> Look {
    Look::Makes {
        target: target.clone(),
        sources: Vec::new(),
        moves: false,
    }
}

/// The words of a command without its options, and the values of its options.
struct Read<'a> {
    words: Vec<&'a Word>,
    values: Vec<(String, Word)>,
}

/// Reads options of this list and the words around them. `stops`: only up to the first word, because the rest is for what that one starts.
fn read<'a>(
    options: &str,
    words: &'a [Word],
    stops: bool,
) -> Result<Read<'a>, Option<&'static str>> {
    let mut found = Read {
        words: Vec::new(),
        values: Vec::new(),
    };
    let mut is_over = false;
    let mut rest = words.iter();
    while let Some(word) = rest.next() {
        if !word.text.starts_with('-') {
            is_clear(word)?;
            found.words.push(word);
            if stops {
                found.words.extend(rest);
                break;
            }
        } else if word.text == "--" && word.fixed && !is_over {
            is_over = true;
        } else if is_over || !word.fixed {
            return Err(None);
        } else if let Some((name, value)) = option(options, &word.text)? {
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
    let has = |name: &str| options.split(' ').any(|one| one == name);
    let has_value = |name: &str| has(&format!("{name}=")) || has(&format!("{name}:"));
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

fn takes(options: &str, name: &str, value: &str) -> bool {
    let is_number = |sign: char| sign.is_ascii_digit() || sign == '.';
    let is_name = |sign: char| sign.is_alphanumeric() || matches!(sign, '_' | '-' | ',');
    let is_plain =
        !value.is_empty() && (value.chars().all(is_name) || value.chars().all(is_number));
    options.split(' ').any(|one| {
        one.strip_suffix(':') == Some(name) || is_plain && one.strip_suffix('=') == Some(name)
    })
}

/// A pattern that begins with its sign can become an option, when a file has such a name.
fn is_clear(word: &Word) -> Result<(), Option<&'static str>> {
    let is_pattern =
        !word.text.starts_with(['*', '?', '[', '{', '~']) && !word.text.contains(['$', '`']);
    if !word.home && (word.fixed || is_pattern) {
        Ok(())
    } else {
        Err(Some("a part of it is known only while it runs"))
    }
}

/// The first word that is no option, and everything behind it.
fn first_of<'a>(
    options: &str,
    words: &'a [Word],
) -> Result<(&'a Word, &'a [Word]), Option<&'static str>> {
    let read = read(options, words, true)?.words;
    let first = read.first().ok_or(Some(WRITTEN))?;
    Ok((first, &words[words.len() + 1 - read.len()..]))
}

/// Whoever starts a tool takes a `--` away. An option behind it is still judged as one, and that is stricter.
fn without_end(words: &[Word]) -> Vec<Word> {
    words
        .iter()
        .filter(|word| word.text != "--")
        .cloned()
        .collect()
}

/// A file that runs. The words behind it are data for it, so they only have to be known.
fn runs(
    file: &Word,
    language: Option<Language>,
    words: &[Word],
) -> Result<Vec<Look>, Option<&'static str>> {
    if program(file) == harness_protocol::brand::COMMAND {
        return Err(Some(OWN));
    }
    if !file.fixed {
        return Err(Some("it does not say which file it starts"));
    }
    if words.iter().any(|word| word.text.contains("://")) {
        return Err(Some("it gets an address of another machine"));
    }
    words.iter().try_for_each(is_clear)?;
    Ok(vec![Look::Runs(file.text.clone(), language)])
}

/// `npm run X -- --fix`. Without the `--` npm would take the option for itself, and one of its options names the shell that runs X. The words are
/// put behind the text of X, and not every version puts them in quotes. So they have no sign that a shell reads.
fn script(options: &str, words: &[Word]) -> Result<Vec<Look>, Option<&'static str>> {
    let (name, rest) = first_of(options, words)?;
    let more = match rest.split_first() {
        Some((first, more)) if first.text == "--" => more,
        _ if rest.iter().any(|word| word.text.starts_with('-')) => return Err(None),
        _ => rest,
    };
    let is_plain = |word: &Word| {
        let mut signs = word.text.chars();
        word.fixed && signs.all(|sign| sign.is_alphanumeric() || "_-./=,:@+".contains(sign))
    };
    if !name.fixed || !more.iter().all(is_plain) {
        return Err(Some("a part of it is known only while it runs"));
    }
    let more = more.iter().map(|word| word.text.clone()).collect();
    Ok(vec![Look::Script(name.text.clone(), more)])
}

/// The first word is a program in a language of its own.
fn program_inside(read: Read<'_>, reaching: &[&str]) -> Result<Vec<Look>, Option<&'static str>> {
    let program = read.words.first().ok_or(None)?;
    let text = program.text.to_lowercase();
    if !program.fixed || reaching.iter().any(|word| text.contains(word)) {
        return Err(Some(INSIDE));
    }
    Ok(Vec::new())
}
