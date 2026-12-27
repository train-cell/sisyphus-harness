//! Types and what they share: a method can stand in a type above, and a call can reach the one of a type below.

use crate::facts::{Kind, Language, Symbol, Use};
use crate::meaning::{Id, Meaning, Meant};
use crate::names::few;
use std::collections::{BTreeSet, HashMap, HashSet};

/// Types by the name of another type.
pub(crate) type Kin<'a> = HashMap<(Language, &'a str), BTreeSet<&'a str>>;

/// The types that one question has gone through already.
#[derive(Debug, Default)]
pub(crate) struct Seen<'a> {
    /// Those of a file, and whether the way to them was sure.
    own: HashSet<(usize, &'a str, bool)>,
    below: HashSet<(Language, &'a str)>,
}

/// The types whose users are users of a constructor.
#[derive(Debug, Default)]
pub(crate) struct Makers<'a> {
    pub(crate) own: Vec<Id>,
    /// Those that are made from it, by their names, so nobody knows this for sure.
    pub(crate) below: Vec<Id>,
    pub(crate) names: Vec<&'a str>,
}

pub(crate) const fn is_type(symbol: &Symbol) -> bool {
    matches!(symbol.kind, Kind::Class | Kind::Type)
}

/// Types of the languages themselves that call nothing of those that are made from them.
fn is_quiet(base: &str) -> bool {
    let quiet = [
        "object",
        "ABC",
        "Protocol",
        "Generic",
        "NamedTuple",
        "TypedDict",
    ];
    quiet.contains(&base)
        || base.ends_with("Error")
        || base.ends_with("Exception")
        || base.ends_with("Enum")
}

impl<'a> Meaning<'a> {
    /// The names of the types that `before::last` means.
    pub(crate) fn type_behind(
        &self,
        at: usize,
        one: &Use,
        before: &str,
        last: &str,
    ) -> Vec<&'a str> {
        let types = if before.is_empty() {
            self.alone(at, last)
        } else {
            let whole = Use {
                name: last.to_owned(),
                before: before.to_owned(),
                is_call: false,
                ..one.clone()
            };
            self.behind(at, &whole)
        };
        let types = types.sure.into_iter().map(|id| self.symbol(id));
        let names = types.filter(|symbol| is_type(symbol));
        let names: BTreeSet<&str> = names.map(|symbol| symbol.name.as_str()).collect();
        names.into_iter().collect()
    }

    /// The type in whose body a symbol stands.
    pub(crate) fn own_type(&self, at: usize, from: Option<u32>) -> Option<&'a str> {
        let symbol = self.symbol((at, from?));
        if is_type(symbol) {
            return Some(symbol.name.as_str());
        }
        let mut around = symbol.container.rsplit('.');
        around.find(|name| self.has_type(at, name))
    }

    /// Adds what stands in the types above, when the type itself has nothing, and what stands in those below.
    pub(crate) fn with_family(
        &self,
        done: &mut Meant,
        language: Language,
        own: &'a str,
        name: &str,
    ) {
        if done.sure.is_empty() {
            let above = self.family(&self.above, language, own);
            done.sure = self.members(above, language, name);
        }
        let below = self.family(&self.below, language, own);
        done.guesses.extend(self.members(below, language, name));
    }

    /// Everything above or below a type. It is looked for step by step, because the first ones can be enough.
    fn family(
        &self,
        of: &Kin<'a>,
        language: Language,
        name: &'a str,
    ) -> impl Iterator<Item = &'a str> {
        let mut seen = HashSet::from([name]);
        let mut open: Vec<&'a str> = Vec::new();
        let mut last = Some(name);
        std::iter::from_fn(move || {
            self.step();
            let next = of.get(&(language, last?)).into_iter().flatten();
            open.extend(next.filter(|one| seen.insert(**one)));
            last = open.pop();
            last
        })
    }

    pub(crate) fn members<'n>(
        &self,
        of: impl Iterator<Item = &'n str>,
        language: Language,
        name: &str,
    ) -> Vec<Id> {
        few(of.flat_map(|own| self.named_inside(language, own, name))).collect()
    }

    /// The type that a constructor makes.
    pub(crate) fn made_by(&self, of: Id) -> Option<&'a str> {
        let symbol = self.symbol(of);
        let is_constructor = match self.files[of.0].language {
            Language::Python => {
                ["__init__", "__new__", "__post_init__"].contains(&symbol.name.as_str())
            }
            Language::TypeScript => symbol.name == "constructor",
            Language::Rust => false,
        };
        symbol.own_type().filter(|_| is_constructor)
    }

    /// The types that a call of the constructor `of` can name: its own one, and those made from it. What `seen` has gone through is left out,
    /// because the same question has its users already: in a long chain of types every constructor has all the types below it.
    pub(crate) fn makers(&self, of: Id, is_sure: bool, seen: &mut Seen<'a>) -> Makers<'a> {
        let language = self.files[of.0].language;
        let Some(own) = self.made_by(of).filter(|own| self.has_type(of.0, own)) else {
            return Makers::default();
        };
        let types = |all: &mut dyn Iterator<Item = (Id, &'a Symbol)>| -> Vec<Id> {
            let types = all.filter(|(_, one)| is_type(one));
            types.map(|(id, _)| id).collect()
        };
        let mut made = Makers::default();
        if seen.own.insert((of.0, own, is_sure)) {
            made.own = types(&mut self.named_in(of.0, own));
        }
        made.names = self.below_of(language, own, &mut seen.below);
        let mut named = made
            .names
            .iter()
            .flat_map(|name| self.named(language, name));
        made.below = types(&mut named);
        made.names.push(own);
        made
    }

    /// The types below one that are not in `seen` yet. They are in it afterwards.
    fn below_of(
        &self,
        language: Language,
        own: &'a str,
        seen: &mut HashSet<(Language, &'a str)>,
    ) -> Vec<&'a str> {
        let (mut found, mut here, mut open) = (Vec::new(), HashSet::from([own]), vec![own]);
        let mut is_round = false;
        while let Some(next) = open.pop() {
            for one in self.below.get(&(language, next)).into_iter().flatten() {
                self.step();
                is_round |= *one == own && next != own;
                if !seen.contains(&(language, *one)) && here.insert(*one) {
                    found.push(*one);
                    open.push(*one);
                }
            }
        }
        // Where types stand below each other in a round, this one was left out below another. Then the next look has to go there again.
        if !is_round {
            seen.extend(found.iter().map(|one| (language, *one)));
        }
        found
    }

    /// Whether the language or code of others can use a method without its name: an operator, a conversion, the end of a value.
    pub(crate) fn is_implicit(&self, of: Id) -> bool {
        let (symbol, language) = (self.symbol(of), self.files[of.0].language);
        if symbol.kind != Kind::Method {
            return false;
        }
        let name = symbol.name.as_str();
        let is_ours = |base: &str| self.is_type_of_ours(language, base);
        if language == Language::Rust {
            // They stand in the order of the symbols.
            let given = &self.files[of.0].facts.given;
            let first = given.partition_point(|(own, _)| *own < of.1);
            let mut given = given[first..].iter().take_while(|(own, _)| *own == of.1);
            return given.any(|(_, asked_by)| !is_ours(asked_by));
        }
        let is_special = match language {
            Language::Python => name.starts_with("__") && name.ends_with("__"),
            _ => ["toString", "valueOf", "toJSON", "then"].contains(&name) || name.starts_with('['),
        };
        let own = symbol.container.rsplit('.').next().unwrap_or_default();
        let is_foreign_base = |base: &&str| !is_ours(base) && !is_quiet(base);
        let mut above = self.above.get(&(language, own)).into_iter().flatten();
        let made = self.made_by(of);
        let is_maker = made.is_some_and(|own| self.has_type(of.0, own));
        (is_special && !is_maker) || above.any(is_foreign_base)
    }
}
