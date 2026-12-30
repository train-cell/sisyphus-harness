//! Reads a command like a shell does, without running anything.
//!
//! The answer is a list of parts, one for each program that would start, and a list of doubts. A doubt is anything that
//! this reader does not know for sure. Whoever judges the parts never allows a script with a doubt, so the reader may
//! be simple where a shell is complicated, but it must not be wrong without a doubt.

mod folders;
mod reader;
mod unwrap;
mod words;

use crate::paths::Access;
pub(crate) use unwrap::{PLAIN_NAMES, program};

/// Longer commands are not read.
pub(super) const MAX_TEXT: usize = 64 * 1024;
/// How deep brackets, substitutions and `sh -c` may nest.
pub(super) const MAX_DEPTH: usize = 24;
pub(super) const MAX_PARTS: usize = 2000;

/// One word of a command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Word {
    /// The word without its quotes. A substitution shows as `$()`, a variable by its name.
    pub text: String,
    /// The program gets exactly this text: no variable, pattern or substitution is in it.
    pub fixed: bool,
    /// The word begins with an unquoted `~`, so it is a place in the home folder.
    pub home: bool,
    /// Quotes or a `\` have made a letter of a sign that `text` still shows (`"["a]*`), or `$'…'` stands in it. When the shell looks for files
    /// with such a word, `text` does not say for which.
    pub masked: bool,
}

impl Word {
    pub(super) fn fixed(text: &str) -> Self {
        Self {
            text: text.to_owned(),
            fixed: true,
            home: false,
            masked: false,
        }
    }
}

/// The folders that a command may run in, relative to where the script starts. There are several after a `cd` that may
/// have failed.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Folders {
    Known(Vec<String>),
    Unknown,
}

/// What a command reads as its input, when the script itself holds that text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Input {
    pub text: String,
    pub fixed: bool,
}

/// One program that would start.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Part {
    /// The program and its arguments. Empty for a redirection without a program.
    pub words: Vec<Word>,
    /// The files of its redirections.
    pub files: Vec<(Access, Word)>,
    /// All that these files get is put at their end (`>>`), so nothing in them is lost.
    pub adds: bool,
    /// The names of variables that are set only for it.
    pub environment: Vec<String>,
    /// The same with their values, as `NAME=value`.
    pub settings: Vec<Word>,
    /// More arguments come from somewhere else, as with `xargs`.
    pub more_words: bool,
    /// It only starts another part of this list.
    pub wrapper: bool,
    pub input: Option<Input>,
    pub folders: Folders,
}

/// A command as it was understood.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Script {
    pub parts: Vec<Part>,
    /// Why this reading may be incomplete, in words for a person.
    pub doubts: Vec<&'static str>,
}

impl Default for Folders {
    fn default() -> Self {
        Self::Known(vec![".".to_owned()])
    }
}

impl Script {
    pub(super) fn doubt(&mut self, why: &'static str) {
        if !self.doubts.contains(&why) {
            self.doubts.push(why);
        }
    }
}

/// Reads a text that a shell would run.
#[must_use]
pub fn read_shell(text: &str) -> Script {
    let mut script = Script::default();
    reader::read(text, Folders::default(), 0, &mut script);
    if script.parts.is_empty() {
        script.doubt("there is no command in it");
    }
    script
}

/// Reads a program with its arguments. Nothing in them has a special meaning, but `sh -c` and other wrappers are opened.
#[must_use]
pub fn read_argv(argv: &[String]) -> Script {
    let mut script = Script::default();
    if argv.is_empty() || argv[0].is_empty() {
        script.doubt("there is no command in it");
        return script;
    }
    if argv.iter().map(String::len).sum::<usize>() > MAX_TEXT {
        script.doubt("the command is too long to be read");
        return script;
    }
    if argv.iter().any(|word| word.contains('\0')) {
        script.doubt("it has control characters");
    }
    let part = Part {
        words: argv.iter().map(|word| Word::fixed(word)).collect(),
        ..Part::default()
    };
    unwrap::unwrap(part, 0, &mut script);
    script
}
