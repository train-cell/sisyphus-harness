//! What a name in a file means.
//!
//! Where a name leads by its imports, that is sure. For `value.method()` nobody knows here what `value` is. Then everything of this name
//! counts, and is marked as a guess: one caller too many costs a look, and one that is missing costs a defect. Only what surely comes
//! from outside of the project leads to nothing.

use crate::everywhere::{RUST_TYPES, VALUES};
use crate::facts::{Facts, Import, Kind, Language, Symbol, Use, Via};
use crate::index::Index;
use crate::kin::Kin;
use crate::names::{MOST_MEANT, Names, Reach, few, is_self};
use crate::resolve::{Resolver, Target};
use std::collections::{BTreeSet, HashMap, HashSet};

/// A symbol: the number of its file, and its place there.
pub(crate) type Id = (usize, u32);

pub(crate) struct File<'a> {
    pub(crate) path: &'a str,
    pub(crate) language: Language,
    pub(crate) facts: &'a Facts,
    pub(crate) is_test: bool,
}

/// The symbols that a use can mean.
#[derive(Debug, Clone, Default)]
pub(crate) struct Meant {
    pub(crate) sure: Vec<Id>,
    pub(crate) guesses: Vec<Id>,
    /// It can mean something that is not named here, because too many have this name.
    pub(crate) is_open: bool,
    /// Those that were too many.
    pub(crate) left_out: Vec<Id>,
}

/// How far the imports of a file have led.
#[derive(Debug, Default)]
struct Lead {
    sure: Vec<Id>,
    guesses: Vec<Id>,
    /// Names that must come from the project and were not found where the import points.
    open: Vec<String>,
    /// The name is a whole module.
    is_module: bool,
    is_foreign: bool,
    /// Every name can come from a module that was not found.
    is_star_open: bool,
}

impl Lead {
    const fn is_nothing(&self) -> bool {
        self.sure.is_empty() && self.guesses.is_empty() && self.open.is_empty()
    }
}

pub(crate) struct Meaning<'a> {
    pub(crate) files: Vec<File<'a>>,
    pub(crate) resolver: Resolver<'a>,
    pub(crate) names: Names<'a>,
    /// The types from which a type is made, and those that are made from it, by name.
    pub(crate) above: Kin<'a>,
    pub(crate) below: Kin<'a>,
}

fn is_test_path(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    let in_folder = path
        .split('/')
        .any(|part| matches!(part, "tests" | "test" | "__tests__"));
    in_folder
        || name.starts_with("test_")
        || name.contains("_test.")
        || name.contains(".test.")
        || name.contains(".spec.")
}

impl<'a> Meaning<'a> {
    pub(crate) fn of(index: &'a Index) -> Self {
        let file = |(path, language, facts): (&'a String, Language, &'a Facts)| File {
            path,
            language,
            facts,
            is_test: is_test_path(path),
        };
        let files: Vec<File<'a>> = index.code().map(file).collect();
        let names = Names::of(&files);
        let (mut above, mut below) = (HashMap::new(), HashMap::new());
        for file in &files {
            for (own, base) in &file.facts.bases {
                let (own, base) = (
                    file.facts.symbols[*own as usize].name.as_str(),
                    base.as_str(),
                );
                let key = |name| (file.language, name);
                above
                    .entry(key(own))
                    .or_insert_with(BTreeSet::new)
                    .insert(base);
                below
                    .entry(key(base))
                    .or_insert_with(BTreeSet::new)
                    .insert(own);
            }
        }
        Self {
            files,
            resolver: Resolver::of(index),
            names,
            above,
            below,
        }
    }

    pub(crate) fn symbol(&self, at: Id) -> &'a Symbol {
        &self.files[at.0].facts.symbols[at.1 as usize]
    }

    /// The files that an import means, also when its last name is a module.
    pub(crate) fn imported(&self, at: usize, import: &Import) -> Vec<usize> {
        let language = self.files[at].language;
        let mut files = self.resolver.module(at, language, &import.module).files;
        if language == Language::Python && !import.name.is_empty() {
            files.extend(self.module_below(at, &import.module, &import.name).files);
        }
        files
    }

    fn module_below(&self, at: usize, module: &str, name: &str) -> Target {
        let language = self.files[at].language;
        let joint = match language {
            Language::Rust => "::",
            _ if module.ends_with('.') || module.is_empty() => "",
            _ => ".",
        };
        let whole = format!("{module}{joint}{name}");
        self.resolver.module(at, language, &whole)
    }

    pub(crate) fn meant(&self, at: usize, one: &Use) -> Meant {
        let mut done = match one.via {
            Via::Text => Meant {
                guesses: self.by_whole_path(at, one),
                ..Meant::default()
            },
            Via::Fixture => {
                let own = self.named_in(at, &one.name);
                let mut near: Vec<Id> =
                    few(own.filter(|(_, symbol)| symbol.kind == Kind::Function)).collect();
                near.extend(self.reached(self.files[at].language, &one.name, Reach::Tests));
                Meant {
                    guesses: near,
                    ..Meant::default()
                }
            }
            _ if one.before.is_empty() => self.alone(at, &one.name),
            _ => self.behind(at, one),
        };
        for all in [&mut done.sure, &mut done.guesses] {
            all.sort_unstable();
            all.dedup();
        }
        done.guesses.retain(|id| !done.sure.contains(id));
        if done.sure.len() > MOST_MEANT {
            // A few guesses alone would look like all that there is.
            done.guesses.append(&mut done.sure);
        }
        if done.guesses.len() > MOST_MEANT {
            done.left_out.append(&mut done.guesses);
            done.is_open = true;
        }
        // As a rule all of them have the same name.
        done.left_out
            .dedup_by_key(|id| self.symbol(*id).name.as_str());
        done
    }

    /// `package.module.Type.name` in a text.
    fn by_whole_path(&self, at: usize, one: &Use) -> Vec<Id> {
        let language = self.files[at].language;
        let mut found = Vec::new();
        let (mut module, mut inside) = (one.before.as_str(), String::new());
        loop {
            for file in self.resolver.module(at, language, module).files {
                let named = self.named_in(file, &one.name);
                found.extend(few(named.filter(|(_, own)| own.container == inside)));
            }
            let Some((rest, last)) = module.rsplit_once('.') else {
                return found;
            };
            module = rest;
            inside = [last, &inside].join(".").trim_end_matches('.').to_owned();
        }
    }

    /// `name` alone: defined in the same file, or imported into it.
    pub(crate) fn alone(&self, at: usize, name: &str) -> Meant {
        let language = self.files[at].language;
        let mut lead = Lead::default();
        self.follow(at, name, (false, true), &mut HashSet::new(), &mut lead);
        let own = self.named_in(at, name);
        let own = own.filter(|(_, symbol)| symbol.kind != Kind::Method);
        lead.sure.extend(few(own));
        let mut done = Meant::default();
        // In Rust `use super::name` in a module inside of this file leads to this file, and that was found.
        if lead.sure.is_empty() || language != Language::Rust {
            for open in &lead.open {
                let free = self.reached(language, open, Reach::Free);
                done.guesses.extend(free);
            }
        }
        if lead.is_nothing() && !lead.is_foreign && !lead.is_module {
            let by = match language {
                _ if lead.is_star_open => Some(Reach::Free),
                // Macros go from file to file without an import.
                Language::Rust => Some(Reach::Macros),
                // So does everything in a script that is no module.
                Language::TypeScript => Some(Reach::Scripts),
                Language::Python => None,
            };
            let reached = by.map(|by| self.reached(language, name, by));
            done.guesses.extend(reached.into_iter().flatten());
        }
        done.sure = lead.sure;
        done.guesses.extend(lead.guesses);
        done
    }

    /// Follows the imports of a file to where a name is defined. `from_outside`: another file asks for something that this one gives.
    fn follow(
        &self,
        at: usize,
        name: &str,
        (from_outside, with_stars): (bool, bool),
        seen: &mut HashSet<(usize, String)>,
        lead: &mut Lead,
    ) {
        if !seen.insert((at, name.to_owned())) {
            return;
        }
        let language = self.files[at].language;
        let is_script = language == Language::TypeScript;
        for import in &self.files[at].facts.imports {
            let is_own = is_script && import.module.is_empty();
            let is_star = import.local == "*";
            if (is_own && !from_outside) || (is_star && !with_stars) {
                continue;
            }
            let there = match import.local.as_str() {
                "*" => name,
                local if local != name => continue,
                _ if import.name.is_empty() => {
                    // A module that is called gives what it has under `default`.
                    lead.is_module = true;
                    if is_script { "default" } else { "" }
                }
                _ => import.name.as_str(),
            };
            let target = if is_own {
                Target::file(at)
            } else {
                self.resolver.module(at, language, &import.module)
            };
            let mut found = Lead::default();
            for to in &target.files {
                self.given(*to, &target.inside, there, seen, &mut found);
            }
            if target.is_guess {
                found.guesses.append(&mut found.sure);
            }
            if found.is_nothing() && !import.name.is_empty() {
                let is_module = language != Language::TypeScript
                    && !self.module_below(at, &import.module, there).is_no_file();
                if self.resolver.is_foreign(language, &import.module, there) {
                    lead.is_foreign |= !is_star;
                } else if is_module {
                    lead.is_module = true;
                } else if is_star {
                    lead.is_star_open |= target.is_no_file();
                } else {
                    found.open.push(there.to_owned());
                }
            }
            lead.sure.append(&mut found.sure);
            lead.guesses.append(&mut found.guesses);
            lead.open.append(&mut found.open);
            lead.is_star_open |= found.is_star_open;
        }
    }

    /// What a file gives to others under a name.
    fn given(
        &self,
        file: usize,
        inside: &[String],
        name: &str,
        seen: &mut HashSet<(usize, String)>,
        lead: &mut Lead,
    ) {
        let container = inside.join(".");
        let own = self.named_in(file, name).filter(|(_, symbol)| {
            let is_macro = inside.is_empty() && symbol.kind == Kind::Macro;
            symbol.container == container || is_macro
        });
        let before = lead.sure.len();
        lead.sure.extend(few(own));
        if inside.is_empty() {
            let with_stars = lead.sure.len() == before;
            self.follow(file, name, (true, with_stars), seen, lead);
        }
    }

    /// `before.name`: what `before` is decides.
    pub(crate) fn behind(&self, at: usize, one: &Use) -> Meant {
        let language = self.files[at].language;
        let before = one.before.as_str();
        let (name, mut done) = (one.name.as_str(), Meant::default());
        let is_own = is_self(before);
        if is_own {
            if let Some(own) = self.own_type(at, one.from) {
                done.sure = self.members([own].into_iter(), language, name);
                self.with_family(&mut done, language, own, name);
            }
        } else if one.via == Via::Name {
            for target in self.modules(at, before) {
                let mut lead = Lead::default();
                let seen = &mut HashSet::new();
                for to in &target.files {
                    self.given(*to, &target.inside, name, seen, &mut lead);
                }
                if target.is_guess {
                    done.guesses.append(&mut lead.sure);
                }
                done.sure.append(&mut lead.sure);
                done.guesses.append(&mut lead.guesses);
            }
        }
        // The type may have another name in its own file. `Ledger.add()` is a call on a value that has no name but its type.
        let (path, last) = before.rsplit_once("::").unwrap_or(("", before));
        if !is_own && done.sure.is_empty() && is_name(last) {
            let types = self.type_behind(at, one, path, last);
            done.sure = self.members(types.iter().copied(), language, name);
            for own in types {
                self.with_family(&mut done, language, own, name);
            }
        }
        if !done.sure.is_empty() || !done.guesses.is_empty() {
            return done;
        }
        let is_module = language == Language::Rust
            && one.via == Via::Name
            && !self.module_below(at, before, name).is_no_file();
        if is_module || (one.via == Via::Name && self.is_from_outside(at, before)) {
            return done;
        }
        self.of_value(language, one)
    }

    /// True when this surely has nothing to do with the project: a text, a module of somebody else, or a value that every file has.
    fn is_from_outside(&self, at: usize, before: &str) -> bool {
        let language = self.files[at].language;
        let quotes = ['"', '\'', '`'];
        if before.starts_with(quotes) {
            return before.ends_with(quotes);
        }
        let mut path = before
            .split(['.', ':', '?'])
            .filter(|part| !part.is_empty());
        // What a function gives back can be of the project, whoever made the function.
        if !path.clone().all(is_name) {
            return false;
        }
        let Some(root) = path.next() else {
            return false;
        };
        let own = self.alone(at, root);
        let facts = self.files[at].facts;
        if !own.sure.is_empty() || !own.guesses.is_empty() || facts.locals.contains(root) {
            return false;
        }
        let imports = &facts.imports;
        // `import a.b` in Python, and then `a.b.name`.
        let binds = |import: &&Import| {
            import.local.split('.').next() == Some(root) && !import.local.is_empty()
        };
        let mut known = imports.iter().filter(binds).peekable();
        if known.peek().is_some() {
            return known.all(|import| {
                self.resolver
                    .is_foreign(language, &import.module, &import.name)
            });
        }
        match language {
            Language::Rust => {
                RUST_TYPES.contains(&root) || self.resolver.is_foreign(language, root, "")
            }
            _ => VALUES.contains(&root),
        }
    }

    /// The modules that a path means in a file.
    fn modules(&self, at: usize, before: &str) -> Vec<Target> {
        let file = &self.files[at];
        let mut targets = self.module_named(at, before, &mut HashSet::new());
        if file.language == Language::Rust {
            targets.push(self.resolver.module(at, file.language, before));
            // `use a::b;` and then `b::c::name`.
            let (first, rest) = before.split_once("::").unwrap_or((before, ""));
            let imports = file.facts.imports.iter();
            for import in imports.filter(|import| import.local == first) {
                let whole = format!("{}::{}::{rest}", import.module, import.name);
                targets.push(self.resolver.module(at, file.language, &whole));
            }
        }
        targets
    }

    /// The modules that a name means in a file, also when another file passes it on (`export * as name from`).
    fn module_named(
        &self,
        at: usize,
        name: &str,
        seen: &mut HashSet<(usize, String)>,
    ) -> Vec<Target> {
        let file = &self.files[at];
        let mut found = Vec::new();
        if name.is_empty() || !seen.insert((at, name.to_owned())) {
            return found;
        }
        let imports = file.facts.imports.iter();
        for import in imports.filter(|import| import.local == name || import.local == "*") {
            let target = self.resolver.module(at, file.language, &import.module);
            if import.name.is_empty() {
                found.push(target);
                continue;
            }
            let is_star = import.local == "*";
            let there = if is_star { name } else { &import.name };
            if !is_star {
                found.push(self.module_below(at, &import.module, there));
            }
            for next in target.files.iter().filter(|next| **next != at) {
                found.extend(self.module_named(*next, there, seen));
            }
        }
        found
    }
}

fn is_name(text: &str) -> bool {
    let text = text.trim_start_matches('#');
    !text.is_empty()
        && text
            .chars()
            .all(|one| one.is_alphanumeric() || matches!(one, '_' | '$'))
}
