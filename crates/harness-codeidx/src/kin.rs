//! Types and what they share: a method can stand in a type above, and a call can reach the one of a type below.

use crate::facts::{Kind, Language, Symbol, Use};
use crate::meaning::{Id, Meaning, Meant};
use std::collections::{BTreeSet, HashMap};

/// Types by the name of another type.
pub(crate) type Kin<'a> = HashMap<(Language, &'a str), BTreeSet<&'a str>>;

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
        around.find(|name| {
            let mut named = self.named(self.files[at].language, name);
            named.any(|(id, own)| id.0 == at && is_type(own))
        })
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
            let above = Self::family(&self.above, language, own);
            done.sure = self.members(&above, language, name);
        }
        let below = Self::family(&self.below, language, own);
        done.guesses.extend(self.members(&below, language, name));
    }

    /// Everything above or below a type.
    fn family(of: &Kin<'a>, language: Language, name: &'a str) -> Vec<&'a str> {
        let (mut found, mut open) = (BTreeSet::new(), vec![name]);
        while let Some(next) = open.pop() {
            for one in of.get(&(language, next)).into_iter().flatten() {
                if *one != name && found.insert(*one) {
                    open.push(one);
                }
            }
        }
        found.into_iter().collect()
    }

    pub(crate) fn members(&self, of: &[&str], language: Language, name: &str) -> Vec<Id> {
        let named = self.named(language, name);
        let inside = named.filter(|(_, symbol)| {
            let last = symbol.container.rsplit('.').next();
            last.is_some_and(|last| !last.is_empty() && of.contains(&last))
        });
        inside.map(|(id, _)| id).collect()
    }

    /// The types that a call of the constructor `of` can name: its own one, and those made from it.
    pub(crate) fn makers(&self, of: Id) -> (Vec<Id>, Vec<Id>) {
        let (symbol, language) = (self.symbol(of), self.files[of.0].language);
        let is_constructor = match language {
            Language::Python => {
                ["__init__", "__new__", "__post_init__"].contains(&symbol.name.as_str())
            }
            Language::TypeScript => symbol.name == "constructor",
            Language::Rust => false,
        };
        let Some(own) = symbol
            .container
            .rsplit('.')
            .next()
            .filter(|_| is_constructor)
        else {
            return (Vec::new(), Vec::new());
        };
        let types = |name: &str| {
            let named = self.named(language, name).filter(|(_, one)| is_type(one));
            named.map(|(id, _)| id).collect::<Vec<Id>>()
        };
        let own_types: Vec<Id> = types(own).into_iter().filter(|id| id.0 == of.0).collect();
        let key = own_types
            .first()
            .map_or("", |id| self.symbol(*id).name.as_str());
        let below = Self::family(&self.below, language, key);
        (own_types, below.into_iter().flat_map(types).collect())
    }

    /// Whether the language or code of others can use a method without its name: an operator, a conversion, the end of a value.
    pub(crate) fn is_implicit(&self, of: Id) -> bool {
        let (symbol, language) = (self.symbol(of), self.files[of.0].language);
        if symbol.kind != Kind::Method {
            return false;
        }
        let name = symbol.name.as_str();
        let is_ours = |base: &str| {
            let mut named = self.named(language, base);
            named.any(|(_, symbol)| is_type(symbol))
        };
        if language == Language::Rust {
            let mut given = self.files[of.0].facts.given.iter();
            return given.any(|(own, asked_by)| *own == of.1 && !is_ours(asked_by));
        }
        let is_special = match language {
            Language::Python => name.starts_with("__") && name.ends_with("__"),
            _ => ["toString", "valueOf", "toJSON", "then"].contains(&name) || name.starts_with('['),
        };
        let own = symbol.container.rsplit('.').next().unwrap_or_default();
        let is_foreign_base = |base: &&str| !is_ours(base) && !is_quiet(base);
        let mut above = self.above.get(&(language, own)).into_iter().flatten();
        let is_maker = !self.makers(of).0.is_empty();
        (is_special && !is_maker) || above.any(is_foreign_base)
    }
}
