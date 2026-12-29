//! Which symbols have a name, and how many of them a use can mean.

use crate::facts::{Kind, Language, Symbol, Use, Via};
use crate::kin::is_type;
use crate::meaning::{File, Id, Meaning, Meant};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};

/// A name that more symbols have than this (`new`, `get`) says nothing about which of them is meant. Then the use leads to none of them, and
/// the answer says that something is missing. Without this bound, functions of one name that call each other cost the square of their number.
pub(crate) const MOST_MEANT: usize = 30;

/// A longer list says no more. It stays too long when all that is surely meant is taken out of it.
const ENOUGH: usize = 2 * MOST_MEANT + 1;

/// Where a symbol has to stand, or what it has to be, for a use that nothing leads to a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Reach {
    /// Everything that needs no value before it.
    Free,
    Macros,
    /// The top of a script that is no module.
    Scripts,
    /// A function in a file of tests.
    Tests,
}

/// Name, what stands before it, how, whether it is called, and the type that `self` means.
pub(crate) type Words<'a> = (&'a str, &'a str, Via, bool, Option<String>);
type Reached<'a> = HashMap<(Language, &'a str, Reach), Vec<Id>>;
/// The language, the name, whether it is surely a method, and whether it is called.
type OfValue<'a> = (Language, &'a str, bool, bool);

/// Tables of all symbols. Without them each use would look at every symbol with its name.
#[derive(Default)]
pub(crate) struct Names<'a> {
    /// In the order of the files.
    pub(crate) all: HashMap<&'a str, Vec<Id>>,
    /// What stands in a type, by the name of the type and its own.
    inside: HashMap<&'a str, HashMap<&'a str, Vec<Id>>>,
    /// What stands at the top of the files of one folder, in the languages in which these files know it from each other without an import.
    beside: HashMap<(Language, &'a str), HashMap<&'a str, Vec<Id>>>,
    /// The types of each file, and of each language.
    types: HashSet<(usize, &'a str)>,
    all_types: HashSet<(Language, &'a str)>,
    /// What was found in all files, so that the next file does not look again.
    reached: RefCell<Reached<'a>>,
    of_value: RefCell<HashMap<OfValue<'a>, Meant>>,
    /// How many symbols and types were looked at.
    looked: Cell<usize>,
}

impl<'a> Names<'a> {
    pub(crate) fn of(files: &[File<'a>]) -> Self {
        let mut names = Self::default();
        for (at, file) in files.iter().enumerate() {
            let whole = whole_folder(file);
            for (nth, symbol) in (0_u32..).zip(&file.facts.symbols) {
                let name = symbol.name.as_str();
                names.all.entry(name).or_default().push((at, nth));
                if let Some(own) = symbol.own_type() {
                    let of_type = names.inside.entry(own).or_default();
                    of_type.entry(name).or_default().push((at, nth));
                }
                if let Some(folder) = whole.filter(|_| symbol.container.is_empty()) {
                    let of_folder = names.beside.entry((file.language, folder)).or_default();
                    of_folder.entry(name).or_default().push((at, nth));
                }
                if is_type(symbol) {
                    names.types.insert((at, name));
                    names.all_types.insert((file.language, name));
                }
            }
        }
        names
    }
}

/// The folder of a file, when all files in it are one module.
fn whole_folder<'a>(file: &File<'a>) -> Option<&'a str> {
    let folder = file.path.rsplit_once('/').map_or("", |(folder, _)| folder);
    file.language.rules().is_folder_whole.then_some(folder)
}

/// As many as say something, and more when there are too many.
pub(crate) fn few<'a>(all: impl Iterator<Item = (Id, &'a Symbol)>) -> impl Iterator<Item = Id> {
    all.map(|(id, _)| id).take(ENOUGH)
}

pub(crate) fn is_self(text: &str) -> bool {
    matches!(text, "self" | "cls" | "this" | "Self")
}

impl<'a> Meaning<'a> {
    pub(crate) fn all_named(&self, name: &str) -> impl Iterator<Item = Id> {
        self.names.all.get(name).into_iter().flatten().copied()
    }

    /// Those of them that code in a language can mean.
    fn meanable(
        &self,
        language: Language,
        all: impl Iterator<Item = Id>,
    ) -> impl Iterator<Item = (Id, &'a Symbol)> {
        let all = all.map(|id| {
            self.step();
            (id, self.symbol(id))
        });
        all.filter(move |(id, symbol)| self.files[id.0].language == language && !symbol.is_title)
    }

    /// Everything of this name in a language that code can mean.
    pub(crate) fn named(
        &self,
        language: Language,
        name: &str,
    ) -> impl Iterator<Item = (Id, &'a Symbol)> {
        self.meanable(language, self.all_named(name))
    }

    /// The same in one file.
    pub(crate) fn named_in(&self, at: usize, name: &str) -> impl Iterator<Item = (Id, &'a Symbol)> {
        let all = self.names.all.get(name).map_or(&[][..], Vec::as_slice);
        let first = all.partition_point(|id| id.0 < at);
        let own = all[first..].iter().copied();
        self.meanable(
            self.files[at].language,
            own.take_while(move |id| id.0 == at),
        )
    }

    /// Whether two files are one, or stand in a folder that is one module.
    pub(crate) fn is_beside(&self, one: usize, other: usize) -> bool {
        let folder = whole_folder(&self.files[one]);
        one == other || (folder.is_some() && folder == whole_folder(&self.files[other]))
    }

    /// The same in the other files of its folder, where these are one module: what stands at the top of them, and no method.
    pub(crate) fn beside(&self, at: usize, name: &str) -> impl Iterator<Item = (Id, &'a Symbol)> {
        let file = &self.files[at];
        let folder = whole_folder(file).map(|folder| (file.language, folder));
        let folder = folder.and_then(|folder| self.names.beside.get(&folder));
        let all = folder.and_then(|all| all.get(name));
        let others = all.into_iter().flatten().copied();
        let others = others.filter(move |id| id.0 != at);
        let known = self.meanable(file.language, others);
        known.filter(|(_, symbol)| symbol.kind != Kind::Method)
    }

    /// What has this name and stands in a type of that name.
    pub(crate) fn named_inside(
        &self,
        language: Language,
        own: &str,
        name: &str,
    ) -> impl Iterator<Item = (Id, &'a Symbol)> {
        let all = self.names.inside.get(own).and_then(|all| all.get(name));
        self.meanable(language, all.into_iter().flatten().copied())
    }

    /// Whether a file knows a type of this name without an import.
    pub(crate) fn has_type(&self, at: usize, name: &str) -> bool {
        self.names.types.contains(&(at, name))
            || self.beside(at, name).any(|(_, symbol)| is_type(symbol))
    }

    pub(crate) fn is_type_of_ours(&self, language: Language, name: &str) -> bool {
        self.names.all_types.contains(&(language, name))
    }

    /// Those that a use can reach in all files.
    pub(crate) fn reached(&self, language: Language, name: &str, by: Reach) -> Vec<Id> {
        let Some((name, _)) = self.names.all.get_key_value(name) else {
            return Vec::new();
        };
        let mut known = self.names.reached.borrow_mut();
        let found = known.entry((language, *name, by)).or_insert_with(|| {
            let fits = |(id, symbol): &(Id, &Symbol)| match by {
                Reach::Free => symbol.kind != Kind::Method,
                Reach::Macros => symbol.kind == Kind::Macro,
                Reach::Scripts => self.files[id.0].facts.is_script && symbol.container.is_empty(),
                Reach::Tests => symbol.kind == Kind::Function && self.files[id.0].is_test,
            };
            few(self.named(language, name).filter(fits)).collect()
        });
        found.clone()
    }

    /// Everything that `value.name` can mean when nobody knows what `value` is.
    pub(crate) fn of_value(&self, language: Language, one: &Use) -> Meant {
        let Some((name, _)) = self.names.all.get_key_value(one.name.as_str()) else {
            return Meant::default();
        };
        let is_value = one.via == Via::Value;
        let key = (language, *name, is_value, one.is_call);
        if let Some(known) = self.names.of_value.borrow().get(&key) {
            return known.clone();
        }
        let mut done = Meant::default();
        // `value.name` is a field as a rule, and only a constant is written like one.
        let is_constant = !name.chars().any(char::is_lowercase);
        for (id, symbol) in self.named(language, name) {
            match symbol.kind {
                Kind::Method => done.guesses.push(id),
                // In Rust the field of a value is no function that others know by this name.
                _ if is_value => {}
                Kind::Macro | Kind::Test => {}
                Kind::Variable if !one.is_call && !is_constant => {
                    done.is_open |= symbol.container.is_empty();
                }
                _ => done.guesses.push(id),
            }
            if done.guesses.len() == ENOUGH {
                break;
            }
        }
        self.names.of_value.borrow_mut().insert(key, done.clone());
        done
    }

    /// What decides about a use in one file. Two uses with the same words mean the same, and `self` is the type around them.
    pub(crate) fn words(&self, at: usize, one: &'a Use) -> Words<'a> {
        let mut parts = one.before.split(['.', ':']);
        let own = parts.any(is_self).then(|| self.own_type(at, one.from));
        (&one.name, &one.before, one.via, one.is_call, own.flatten())
    }

    /// Counts one symbol or type that is looked at.
    pub(crate) fn step(&self) {
        self.names.looked.set(self.names.looked.get() + 1);
    }

    /// The work so far. It has to grow with the project and not with the square of it.
    #[cfg(test)]
    pub(crate) fn looked(&self) -> usize {
        self.names.looked.get()
    }
}
