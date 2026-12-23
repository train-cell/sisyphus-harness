//! What the index knows about one file.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Symbol {
    pub name: String,
    pub kind: Kind,
    /// What it stands in: a class, a type, a module, or the groups of a test. Empty at the top of a file.
    pub container: String,
    /// From 1, both included.
    pub first_line: u32,
    pub last_line: u32,
}

impl Symbol {
    pub(crate) fn whole_name(&self) -> String {
        if self.container.is_empty() {
            self.name.clone()
        } else {
            format!("{}.{}", self.container, self.name)
        }
    }
}

/// A name that a file uses.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub(crate) struct Use {
    /// The symbol in which it stands, by its place in the list. None at the top of the file.
    pub(crate) from: Option<u32>,
    pub(crate) name: String,
    /// What stands before the name: `module`, `self`, `value.field`. Empty for a name alone.
    pub(crate) before: String,
    pub(crate) line: u32,
    pub(crate) is_call: bool,
}

/// A name that comes from another file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Import {
    /// The name in this file.
    pub(crate) local: String,
    /// The name there. `*` for all names, and empty when `local` is the module itself.
    pub(crate) name: String,
    /// As it is written: `.a.b`, `../x.ts`, `crate::a::b`.
    pub(crate) module: String,
}

/// Why the index does not know everything about a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GapKind {
    /// A part of the file does not follow the grammar.
    Syntax,
    TooLarge,
    /// The name of what is called, or of the module that is loaded, is made at run time.
    DynamicCall,
    /// The file could not be read, or it is not UTF-8.
    Unreadable,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Gap {
    pub path: String,
    pub kind: GapKind,
    /// From 1. 0 for the whole file.
    pub line: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Facts {
    pub(crate) symbols: Vec<Symbol>,
    pub(crate) uses: Vec<Use>,
    pub(crate) imports: Vec<Import>,
    pub(crate) gaps: Vec<(GapKind, u32)>,
}
