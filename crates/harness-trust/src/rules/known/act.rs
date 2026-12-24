//! What a command does, and to what, as far as two commands are compared with each other. The same thing can be written in many ways, and a no
//! of a person is about the thing. So this leans to one side: two commands that only look alike count as the same, and then a person is asked.

use super::super::command::{Part, Word, program};
use super::table::How::{
    Copies, Deletes, Makes, Module, Moves, Packs, Runs, Script, Starts as StartsTool,
};
use super::table::{Form, JS, PY, SYSTEM};
use super::{entry, first_of, of_the_system, read};

/// Whatever starts a file of the project, with a shell, a runtime or by its name.
const STARTS: &str = "starts";
/// Whatever puts a file at a place, also a redirection.
const MAKES: &str = "makes";

/// One step: its program, what kind of thing that does, and the words that it is about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Act {
    pub program: String,
    pub kind: String,
    pub names: Vec<String>,
}

fn new(program: &str, kind: &str, names: Vec<String>) -> Act {
    Act {
        program: program.to_owned(),
        kind: kind.to_owned(),
        names,
    }
}

pub fn act(part: &Part) -> Option<Act> {
    let (first, words) = part.words.split_first()?;
    let name = program(first);
    let found = of(&[SYSTEM, JS, PY], &name, words);
    let is_tool = first.text.contains("node_modules/.bin/");
    let is_file = of_the_system(&first.text).contains('/') && !is_tool;
    Some(if is_file && found.kind == name {
        new(&name, STARTS, vec![first.text.clone()])
    } else {
        found
    })
}

/// A redirection of a step puts these files at their places.
pub fn makes(names: Vec<String>) -> Act {
    new("", MAKES, names)
}

fn texts<'a>(words: impl IntoIterator<Item = &'a Word>) -> Vec<String> {
    words.into_iter().map(|word| word.text.clone()).collect()
}

fn of(tables: &[&'static [Form]], name: &str, words: &[Word]) -> Act {
    let no_options =
        |words: &[Word]| texts(words.iter().filter(|word| !word.text.starts_with('-')));
    let Some(((key, how, options), words)) = entry(tables, name, words) else {
        return new(name, name, no_options(words));
    };
    // With an option that nobody knows every word counts.
    let read = read(options, words, false).ok();
    let all = read.as_ref().map_or_else(
        || no_options(words),
        |read| texts(read.words.iter().copied()),
    );
    let kind = |kind: &str, names: Vec<String>| new(name, kind, names);
    match *how {
        Runs(_) | Script => {
            let first = first_of(options, words).map(|(first, _)| vec![first.text.clone()]);
            let is_script = matches!(how, Script);
            kind(
                if is_script { "script" } else { STARTS },
                first.unwrap_or(all),
            )
        }
        StartsTool(_) | Module => match first_of(options, words) {
            Ok((tool, rest)) => {
                let table = if let StartsTool(table) = *how {
                    table
                } else {
                    PY
                };
                of(&[table], &tool.text, rest)
            }
            Err(_) => kind(key, all),
        },
        // A file that goes into a folder keeps its name there.
        Copies | Moves => {
            let (target, sources) = match all.split_last() {
                Some((target, sources)) => (target.clone(), sources),
                None => return kind(MAKES, all),
            };
            let inside = sources.iter().filter_map(|source| {
                let name = source.trim_end_matches('/').rsplit('/').next()?;
                Some(format!("{target}/{name}"))
            });
            let inside: Vec<String> = inside.collect();
            kind(MAKES, inside.into_iter().chain([target]).collect())
        }
        Makes => kind(MAKES, all),
        Packs => {
            let values = read.into_iter().flat_map(|read| read.values);
            let archive = values.filter(|(name, _)| name == "-f");
            let archive: Vec<String> = archive.map(|(_, value)| value.text).collect();
            kind(MAKES, if archive.is_empty() { all } else { archive })
        }
        Deletes => kind("deletes", all),
        _ => kind(key, all),
    }
}
