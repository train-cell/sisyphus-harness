//! What differs from one language to the next: one row for each. A new language is its reader in `read/`, which has the row with a small
//! project of it, and a line in `ALL`. `tests/languages.rs` asks all of them the same questions.

use crate::facts::Symbol;
use crate::index::Package;
use crate::meaning::File;
use crate::read::{Reader, go, python, rust, typescript};
use crate::resolve::{Resolver, Target};
use serde::Serialize;
use tree_sitter::Node;
use tree_sitter_language::LanguageFn;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Language {
    Python,
    TypeScript,
    Rust,
    Go,
}

/// The name of a file, and what reads it.
pub(crate) type Manifest = (&'static str, fn(&str) -> Package);

/// Paths and texts.
pub type Sample = &'static [(&'static str, &'static str)];

const ALL: [&Rules; 4] = [&python::RULES, &typescript::RULES, &rust::RULES, &go::RULES];

pub(crate) struct Rules {
    pub(crate) language: Language,
    /// A small project of it: `Alpha`, which `Beta` in the second of the files calls, and the test `gamma` in the third one, which calls `Beta`.
    /// `tests/languages.rs` asks about it what it asks about all of them, so whoever writes a new reader cannot leave a question out.
    pub(crate) sample: Sample,
    /// The endings of its files.
    pub(crate) endings: &'static [&'static str],
    /// The endings of other files that hold code of it. Nobody reads them here, so they leave a gap.
    pub(crate) inside: &'static [&'static str],
    /// The grammar for the file of this path.
    pub(crate) grammar: fn(&str) -> LanguageFn,
    /// Looks at a node. The answer says whether its children are looked at too.
    pub(crate) enter: for<'a> fn(&mut Reader<'a>, Node<'a>) -> bool,
    /// The file that gives a folder its name for others, and what stands in it.
    pub(crate) manifest: Option<Manifest>,
    /// The files that a module means when its name stands in the file with this number.
    pub(crate) module: fn(&Resolver<'_>, usize, &str) -> Target,
    /// True for a module that surely comes from outside of the project. The last word is what is taken from it.
    pub(crate) is_foreign: fn(&Resolver<'_>, &str, &str) -> bool,
    /// True when all files of a folder know the names of each other without an import.
    pub(crate) is_folder_whole: bool,
    /// What a file may use of this other one without an import, although nothing says so.
    pub(crate) reaches: fn(&File<'_>, &Symbol) -> bool,
    /// Methods that are called by the name of their type.
    pub(crate) constructors: &'static [&'static str],
    /// Methods that the language or code of others calls, and no code of the project names.
    pub(crate) is_special: fn(&Resolver<'_>, &str) -> bool,
    /// True when a type from outside, from which one of the project is made, can call every method of that one.
    pub(crate) calls_from_above: bool,
}

impl Language {
    pub(crate) fn rules(self) -> &'static Rules {
        let mut rows = ALL.into_iter();
        // `every_language_has_a_row` goes over all of them.
        rows.find(|row| row.language == self).unwrap_or(ALL[0])
    }

    pub(crate) fn of(path: &str) -> Option<Self> {
        let (_, name) = path.rsplit_once('/').unwrap_or(("", path));
        Self::by_ending(name, |row| row.endings)
    }

    /// The language of code that stands inside of another kind of file.
    pub(crate) fn inside(path: &str) -> Option<Self> {
        Self::by_ending(path, |row| row.inside)
    }

    fn by_ending(name: &str, endings: fn(&Rules) -> &'static [&'static str]) -> Option<Self> {
        let (_, ending) = name.rsplit_once('.')?;
        let mut rows = ALL.into_iter();
        rows.find(|row| endings(row).contains(&ending))
            .map(|row| row.language)
    }

    /// The language to which a manifest of this name belongs, and how it is read.
    pub(crate) fn of_manifest(name: &str) -> Option<Manifest> {
        let mut manifests = ALL.into_iter().filter_map(|row| row.manifest);
        manifests.find(|(own, _)| *own == name)
    }
}

/// The languages that the index reads, each with the endings of its files and with its sample.
pub fn languages() -> impl Iterator<Item = (Language, &'static [&'static str], Sample)> {
    ALL.into_iter()
        .map(|row| (row.language, row.endings, row.sample))
}
