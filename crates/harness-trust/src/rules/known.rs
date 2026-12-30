//! The commands that an automatic review may answer for (plan §6.2). An unknown program, subcommand or option is for a person, so what nobody has
//! thought of here costs a question and nothing more.
//!
//! What stands here runs in the sandbox, which has no network, no secrets and no place to write outside of the project. The list says two
//! things: the words of the command mean what they seem to mean, and every program that it starts is one of these or a file that it names.
//! What a tool loads by itself, like its settings and the tests of the project, is not in the command, and nobody here looks at it.

use super::command::{PLAIN_NAMES, Part, Word, program};
use options::{Read, first_of, is_clear, read, without_end};
use sed::sed;
use table::How::{
    Awk, Branch, Changes, Copies, Deletes, Folders, Formats, Jq, Makes, Mode, Module, Modules,
    Moves, One, Packs, Plain, Runs, Script, Sed, Starts, Switches, Tests,
};
use table::{Form, JS, PY, SYSTEM};

mod options;
mod sed;
mod stdlib;
mod table;

pub use stdlib::is_of_python;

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
    /// No file in the folder where it runs has the name of a module of Python itself. It would run instead of that one.
    NoShadow,
    /// A file, or a folder with all that is in it, goes away for good.
    Deletes(String),
    /// These words name files, and one with the signs of a pattern can mean several.
    Names(Vec<Word>),
    /// These files, or all that is in these folders, can get another content or another name. What git does not have would be lost.
    Rewrites(Vec<Word>),
    /// A folder is made here, unless it is there.
    Folder(Word),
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
/// The words of these are names of git and no files.
const OF_GIT: [&str; 9] = [
    "git switch",
    "git checkout -b",
    "git merge",
    "git revert",
    "git cherry-pick",
    "git branch",
    "git tag",
    "git stash show",
    "git config --get",
];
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
    let (entry, words) = entry(tables, name, words).ok_or(None)?;
    let mut looks = looks_of(entry, words)?;
    looks.push(Look::Names(files(entry, words)?));
    Ok(looks)
}

/// The words of a command that name files. What another entry, `runs` or `sed` looks at is not here.
fn files(form: &Form, words: &[Word]) -> Result<Vec<Word>, Option<&'static str>> {
    let (key, how, options) = form;
    // The first word can be a mode or a program in the language of the tool.
    let before = match how {
        Branch | Switches | Runs(_) | Modules | Script | Starts(_) | Module | Sed => {
            return Ok(Vec::new());
        }
        _ if OF_GIT.contains(key) => return Ok(Vec::new()),
        Mode => return Ok(words[1..].to_vec()),
        Awk | Jq => 1,
        _ => 0,
    };
    let read = read(options, words, false)?;
    Ok(read.words.into_iter().skip(before).cloned().collect())
}

fn looks_of(form: &Form, words: &[Word]) -> Result<Vec<Look>, Option<&'static str>> {
    let (key, how, options) = form;
    let read = || read(options, words, false);
    let nothing = |is_right: bool| if is_right { Ok(Vec::new()) } else { Err(None) };
    match *how {
        Plain => read().map(|read| rewritten(read, false)),
        Formats => read().map(|read| rewritten(read, true)),
        Folders => read().map(|read| read.words.into_iter().cloned().map(Look::Folder).collect()),
        Changes => read().map(|_| vec![Look::Changes]),
        One => nothing(read()?.words.len() <= 1),
        // What is no option here is the name behind an `-o`. With another name than these a later line can have another meaning.
        Switches => {
            let is_plain = |word: &Word| match word.text.strip_prefix('-') {
                Some(letters) => !letters.trim_end_matches('o').contains('o'),
                None => PLAIN_NAMES.contains(&word.text.as_str()),
            };
            let is_right = !words.is_empty() && read()?.words.is_empty();
            nothing(is_right && words.iter().all(is_plain))
        }
        Runs(language) => {
            // `-c`, `-e` and their relatives have the program itself as their value.
            let file = first_of(options, words);
            let (file, rest) = file.map_err(|why| why.or(Some(WRITTEN)))?;
            if language == Language::Shell && file.text.starts_with('+') {
                return Err(Some(SWITCHED));
            }
            // `node inspect x.js`
            if language == Language::JavaScript && !file.text.contains(['.', '/']) {
                return Err(None);
            }
            runs(file, Some(language), rest)
        }
        Tests(language) => {
            let files = read()?.words.into_iter();
            let files = files.filter_map(|word| test_file(word, language));
            let looks = files.map(|file| runs(&file, Some(language), &[]));
            Ok(looks.collect::<Result<Vec<_>, _>>()?.concat())
        }
        Modules => {
            let names = read()?.words.into_iter();
            let names = names.filter(|word| word.text != "discover");
            let files = names.map(|word| Word {
                text: format!("{}.py", word.text.trim_end_matches(".py").replace('.', "/")),
                ..word.clone()
            });
            let files = files.filter_map(|word| test_file(&word, Language::Python));
            let looks = files.map(|file| runs(&file, Some(Language::Python), &[]));
            Ok(looks.collect::<Result<Vec<_>, _>>()?.concat())
        }
        Script => script(options, words),
        Starts(table) => {
            let (tool, rest) = first_of(options, words)?;
            // npm takes an option for itself as long as no `--` stands before it.
            let is_npm = *key == "npm exec" && rest.iter().any(|word| word.text.starts_with('-'));
            nothing(!is_npm || words.iter().any(|word| word.text == "--"))?;
            self::form(&[table], &tool.text, &without_end(rest))
        }
        Module => {
            let (module, rest) = first_of(options, words)?;
            let name = module.text.split('.').next().unwrap_or_default();
            let mut looks = self::form(&[PY], &module.text, &without_end(rest))?;
            looks.extend(
                ["{}.py", "{}/__init__.py"].map(|file| Look::NoFile(file.replace("{}", name))),
            );
            looks.push(Look::NoShadow);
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
                Ok(vec![Look::Rewrites(rest.to_vec())])
            } else {
                Err(Some(RIGHTS))
            }
        }
        Sed => sed(options, words),
        Awk => {
            let read = read()?;
            let program = read.words.first().ok_or(None)?;
            if awk_writes(&program.text) {
                return Err(Some(INSIDE));
            }
            program_inside(read, &["system", "getline", "|", "@", "environ"])
        }
        Jq => program_inside(read()?, &["env", "import", "include"]),
    }
}

/// What a tool writes in place: with an option that has a `+` in the table, or `always`, unless an option with a `-` in front says that it only
/// looks. Without a word it is the whole folder.
fn rewritten(read: Read<'_>, always: bool) -> Vec<Look> {
    if !(read.writes || always && !read.only_looks) {
        return Vec::new();
    }
    let mut words: Vec<Word> = read.words.into_iter().cloned().collect();
    if words.is_empty() {
        words.push(Word::fixed("."));
    }
    vec![Look::Rewrites(words)]
}

/// A file that a tool runs because the command names it, and not because it is a test: it is read like any other program. Nothing for what looks
/// like a test.
fn test_file(word: &Word, language: Language) -> Option<Word> {
    let name = word.text.split("::").next().unwrap_or_default();
    let is_test = name
        .to_lowercase()
        .split(|sign: char| !sign.is_alphanumeric())
        .any(|part| ["test", "tests", "spec", "specs", "e2e"].contains(&part));
    let is_searched = language == Language::Python && !name.ends_with(".py");
    (!is_test && !is_searched).then(|| Word {
        text: name.to_owned(),
        ..word.clone()
    })
}

fn made(target: &Word) -> Look {
    Look::Makes {
        target: target.clone(),
        sources: Vec::new(),
        moves: false,
    }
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
    let file = Look::Runs(file.text.clone(), language);
    Ok(vec![file, Look::Names(words.to_vec())])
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

/// A `>` of `awk` writes a file behind `print`, and compares everywhere else. A text or a pattern in the program could hide which of the two it is.
fn awk_writes(program: &str) -> bool {
    let mut parts: Vec<&str> = program.split('>').collect();
    parts.pop();
    let is_unclear = program.contains(['"', '/', '\\', '#']);
    parts.iter().any(|before| {
        let statement = before.rsplit([';', '{', '}', '\n']).next();
        is_unclear || statement.is_none_or(|statement| statement.contains("print"))
    })
}
