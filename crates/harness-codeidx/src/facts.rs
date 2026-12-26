//! What the index knows about one file.

use serde::Serialize;
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Language {
    Python,
    TypeScript,
    Rust,
}

impl Language {
    pub(crate) fn of(path: &str) -> Option<Self> {
        let (_, name) = path.rsplit_once('/').unwrap_or(("", path));
        match name.rsplit_once('.')?.1 {
            "py" | "pyi" => Some(Self::Python),
            "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" => Some(Self::TypeScript),
            "rs" => Some(Self::Rust),
            _ => None,
        }
    }

    /// The language of code that stands inside of another kind of file. Nobody reads it here, so it leaves a gap.
    pub(crate) fn inside(path: &str) -> Option<Self> {
        match path.rsplit_once('.')?.1 {
            "vue" | "svelte" | "astro" => Some(Self::TypeScript),
            "ipynb" | "pyx" => Some(Self::Python),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Function,
    Method,
    Class,
    Type,
    Variable,
    Module,
    Macro,
    Test,
}

/// Something that a file defines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Symbol {
    pub name: String,
    pub kind: Kind,
    /// What it stands in: a class, a type, a module, or the groups of a test. Empty at the top of a file.
    pub container: String,
    /// From 1, both included.
    pub first_line: u32,
    pub last_line: u32,
    /// The title of a test or of a group of tests. These are words for people, and no code means them by this name.
    #[serde(skip)]
    pub is_title: bool,
}

impl Symbol {
    /// The last name of what it stands in. Nothing at the top of a file.
    pub(crate) fn own_type(&self) -> Option<&str> {
        let last = self.container.rsplit('.').next();
        last.filter(|name| !name.is_empty())
    }

    pub(crate) fn whole_name(&self) -> String {
        if self.container.is_empty() {
            self.name.clone()
        } else {
            format!("{}.{}", self.container, self.name)
        }
    }
}

/// How a file names what it uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum Via {
    /// `name`, `module.name`, `Type::name`, and in Python and TypeScript also `value.name`.
    Name,
    /// Rust: `value.name`, which is always a method.
    Value,
    /// A text with the whole path, as in `patch("package.module.name")`.
    Text,
    /// Python: the parameter of a test. A function with this name makes its value.
    Fixture,
}

/// A name that a file uses.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Use {
    /// The symbol in which it stands, by its place in the list. None at the top of the file.
    pub(crate) from: Option<u32>,
    pub(crate) name: String,
    /// What stands before the name: `module`, `self`, `value.field`. Empty for a name alone.
    pub(crate) before: String,
    pub(crate) via: Via,
    pub(crate) line: u32,
    pub(crate) is_call: bool,
}

/// A name that comes from another file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Import {
    /// The name in this file.
    pub(crate) local: String,
    /// The name there. `*` for all names, and empty when `local` is the module itself.
    pub(crate) name: String,
    /// As it is written: `.a.b`, `../x.ts`, `crate::a::b`. Empty in TypeScript for this file itself, which gives something of its own to
    /// others under another name.
    pub(crate) module: String,
}

/// Why the index does not know everything about a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GapKind {
    /// A part of the file does not follow the grammar.
    Syntax,
    TooLarge,
    /// The name of what is called, or of the module that is loaded, is made at run time.
    DynamicCall,
    /// The file could not be read, or it is not UTF-8 or a kind of file that is not read here.
    Unreadable,
    /// What was asked about is used by the language itself: an operator, a conversion, the end of a value.
    ImplicitUse,
    /// So many symbols or fields have this name that `value.name` says nothing.
    CommonName,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Gap {
    pub path: String,
    pub kind: GapKind,
    /// From 1. 0 for the whole file.
    pub line: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Facts {
    pub(crate) symbols: Vec<Symbol>,
    pub(crate) uses: Vec<Use>,
    pub(crate) imports: Vec<Import>,
    pub(crate) gaps: Vec<(GapKind, u32)>,
    /// What a type extends or implements, by the place of the type in the list of symbols.
    pub(crate) bases: Vec<(u32, String)>,
    /// Rust: the methods that a trait asks for, with the name of the trait.
    pub(crate) given: Vec<(u32, String)>,
    /// Names of parameters and variables, also of those in functions. One can hide a name that an import gives.
    pub(crate) locals: HashSet<String>,
    /// TypeScript: without an import and an export. What stands at its top is known in every other file that a page loads.
    pub(crate) is_script: bool,
    /// Rust: modules whose file is named by `#[path = "…"]`.
    pub(crate) placed: Vec<(String, String)>,
}
