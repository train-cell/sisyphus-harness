//! What differs from one language to the next: one row for each. A new language is its reader in `read/`, which has the row with a small
//! project of it, and a line in `ALL`. `tests/languages.rs` asks all of them the same questions.

use crate::index::Package;
use crate::names::Reach;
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

pub(crate) type Reads = fn(&str) -> Package;
/// The name of a file, and what reads it.
pub(crate) type Manifest = (&'static str, Reads);

/// Paths and texts.
pub type Sample = &'static [(&'static str, &'static str)];

const ALL: [&Rules; 4] = [&python::RULES, &typescript::RULES, &rust::RULES, &go::RULES];

pub(crate) struct Rules {
    pub(crate) language: Language,
    /// A small project of it. In the first file stand the functions `Alpha`, `Eta` and `Theta`, and the type `Omega` with a method `Theta`. In
    /// the second one `Beta` calls `Alpha`, `Iota` hands `Eta` on without a call, and `Kappa` calls `Theta` on a value that has the name of
    /// the first module. In the third one the test `gamma` calls `Beta`. `tests/languages.rs` asks about it what it asks about all of them,
    /// so whoever writes a new reader cannot leave a question out.
    pub(crate) sample: Sample,
    /// More for the second file: a call whose name is made at run time. Empty when the language has none.
    pub(crate) at_run_time: &'static str,
    /// The endings of its files.
    pub(crate) endings: &'static [&'static str],
    /// The endings of other files that hold code of it. Nobody reads them here, so they leave a gap.
    pub(crate) inside: &'static [&'static str],
    /// The grammar for the file of this path.
    pub(crate) grammar: fn(&str) -> LanguageFn,
    /// Looks at a node. The answer says whether its children are looked at too.
    pub(crate) enter: for<'a> fn(&mut Reader<'a>, Node<'a>) -> bool,
    /// The files that give a folder its name for others, or say which one is meant by a name.
    pub(crate) manifests: &'static [Manifest],
    /// The files that a module means when its name stands in the file with this number.
    pub(crate) module: fn(&Resolver<'_>, usize, &str) -> Target,
    /// True for a module that surely comes from outside of the project, when its name stands in the file with this number. The last word is
    /// what is taken from it.
    pub(crate) is_foreign: fn(&Resolver<'_>, usize, &str, &str) -> bool,
    /// Names that a file can use without an import, and what is called on them comes from outside of the project.
    pub(crate) values: &'static [&'static str],
    /// True when all files of a folder know the names of each other without an import.
    pub(crate) is_folder_whole: bool,
    /// What a file may use of this other one without an import, although nothing says so.
    pub(crate) reaches: Option<Reach>,
    /// Methods that are called by the name of their type.
    pub(crate) constructors: &'static [&'static str],
    /// Methods that the language or code of others calls, and no code of the project names.
    pub(crate) is_special: fn(&str) -> bool,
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

    /// The language to which a manifest of this name belongs, and what reads it.
    pub(crate) fn of_manifest(name: &str) -> Option<(Self, Reads)> {
        let of_row = |row: &'static Rules| row.manifests.iter().map(|one| (row.language, one));
        let mut manifests = ALL.into_iter().flat_map(of_row);
        manifests.find_map(|(language, (own, read))| (*own == name).then_some((language, *read)))
    }
}

/// The languages that the index reads, each with the endings of its files.
pub fn languages() -> impl Iterator<Item = (Language, &'static [&'static str])> {
    ALL.into_iter().map(|row| (row.language, row.endings))
}

impl Language {
    /// A small project in it, and what makes a call in its second file whose name nobody can read.
    #[must_use]
    pub fn sample(self) -> (Sample, &'static str) {
        (self.rules().sample, self.rules().at_run_time)
    }
}
