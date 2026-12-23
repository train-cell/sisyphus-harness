//! The uses of all files, each led to what it means, and the questions about them.
//!
//! Where a name leads by its imports, the edge is sure. For `value.method()` nobody knows here what `value` is. Then every method of
//! this name counts, and is marked as a guess: one caller too many costs a look, and one that is missing costs a defect.

use crate::facts::{Facts, Gap, GapKind, Kind, Language, Symbol, Use};
use crate::index::Index;
use crate::resolve::{Resolver, Target};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// So many files a name is followed through when each only passes it on.
const PASSED_ON: usize = 6;
/// A method name that so many types have (`new`, `get`) says nothing without the type.
const MOST_GUESSES: usize = 30;
const MOST_HITS: usize = 500;
const MOST_GAPS: usize = 20;

/// A symbol, or a file outside of its symbols.
type Place = (usize, Option<u32>);

#[derive(Debug, Clone, Copy)]
struct Edge {
    from: Place,
    line: u32,
    is_sure: bool,
}

struct File<'a> {
    path: &'a str,
    language: Language,
    facts: &'a Facts,
    is_test: bool,
}

/// What a change is asked about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Asked {
    /// Everything that a file defines.
    File(String),
    /// A symbol by its name, with or without what it stands in: `remember`, `Vault.remember`.
    Symbol(String),
}

/// Somebody who uses what was asked about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hit {
    pub path: String,
    /// Empty for code at the top of the file.
    pub symbol: String,
    pub kind: Option<Kind>,
    /// Where the use stands.
    pub line: u32,
    /// 1 for a direct use, 2 for a use of such a user.
    pub hop: u8,
    /// False for a guess by the name of a method.
    pub is_sure: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Impact {
    /// The symbols that the question means, with their files.
    pub asked: Vec<(String, String)>,
    pub callers: Vec<Hit>,
    pub tests: Vec<Hit>,
    /// Test files that import a file of the question without a use that was found.
    pub more_test_files: Vec<String>,
    /// False when something is not known that could belong here. `gaps` has the reasons, the first ones of `gap_count`.
    pub is_complete: bool,
    pub gaps: Vec<Gap>,
    pub gap_count: usize,
    /// More were found than an answer holds.
    pub is_cut: bool,
}

pub struct Graph<'a> {
    files: Vec<File<'a>>,
    resolver: Resolver<'a>,
    by_name: HashMap<&'a str, Vec<(usize, u32)>>,
    users: HashMap<(usize, u32), Vec<Edge>>,
    importers: HashMap<usize, BTreeSet<usize>>,
    gaps: Vec<Gap>,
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

impl<'a> Graph<'a> {
    #[must_use]
    pub fn of(index: &'a Index) -> Self {
        let files: Vec<File<'a>> = index
            .code()
            .map(|(path, language, facts)| File {
                path,
                language,
                facts,
                is_test: is_test_path(path),
            })
            .collect();
        let mut by_name: HashMap<&str, Vec<(usize, u32)>> = HashMap::new();
        for (at, file) in files.iter().enumerate() {
            for (nth, symbol) in (0_u32..).zip(&file.facts.symbols) {
                by_name.entry(&symbol.name).or_default().push((at, nth));
            }
        }
        let mut graph = Self {
            files,
            resolver: Resolver::of(index),
            by_name,
            users: HashMap::new(),
            importers: HashMap::new(),
            gaps: index.gaps(),
        };
        graph.link();
        graph
    }

    fn link(&mut self) {
        let mut users: HashMap<(usize, u32), Vec<Edge>> = HashMap::new();
        for (at, file) in self.files.iter().enumerate() {
            for import in &file.facts.imports {
                let mut target = self.resolver.module(at, file.language, &import.module);
                if file.language == Language::Python && !import.name.is_empty() {
                    // `from package import module`.
                    target.files.extend(
                        self.module_below(at, file.language, &import.module, &import.name)
                            .files,
                    );
                }
                for to in target.files.into_iter().filter(|to| *to != at) {
                    self.importers.entry(to).or_default().insert(at);
                }
            }
            for one in &file.facts.uses {
                let (found, is_sure) = self.meant(at, one);
                for to in found {
                    // A function that calls itself is no caller that a change could surprise.
                    if one.from != Some(to.1) || to.0 != at {
                        users.entry(to).or_default().push(Edge {
                            from: (at, one.from),
                            line: one.line,
                            is_sure,
                        });
                    }
                }
            }
        }
        self.users = users;
    }

    fn symbol(&self, at: (usize, u32)) -> &'a Symbol {
        &self.files[at.0].facts.symbols[at.1 as usize]
    }

    fn module_below(&self, at: usize, language: Language, module: &str, name: &str) -> Target {
        let joint = match language {
            Language::Rust => "::",
            _ if module.ends_with('.') || module.is_empty() => "",
            _ => ".",
        };
        self.resolver
            .module(at, language, &format!("{module}{joint}{name}"))
    }

    /// The symbols that a use can mean, and whether that is sure.
    fn meant(&self, at: usize, one: &Use) -> (Vec<(usize, u32)>, bool) {
        if one.before.is_empty() {
            return (self.alone(at, one), true);
        }
        let sure = self.behind(at, one);
        if !sure.is_empty() {
            return (sure, true);
        }
        let language = self.files[at].language;
        let named = self.by_name.get(one.name.as_str());
        let guesses: Vec<(usize, u32)> = named
            .into_iter()
            .flatten()
            .copied()
            .filter(|to| {
                self.files[to.0].language == language && self.symbol(*to).kind == Kind::Method
            })
            .collect();
        let is_too_common = guesses.len() > MOST_GUESSES;
        (if is_too_common { Vec::new() } else { guesses }, false)
    }

    /// `name` alone: defined in the same file, or imported into it.
    fn alone(&self, at: usize, one: &Use) -> Vec<(usize, u32)> {
        let named = self.by_name.get(one.name.as_str());
        let own: Vec<(usize, u32)> = named
            .into_iter()
            .flatten()
            .copied()
            .filter(|to| to.0 == at && self.symbol(*to).kind != Kind::Method)
            .collect();
        if own.is_empty() {
            self.passed_on(at, &one.name, 0)
        } else {
            own
        }
    }

    /// Follows the imports of a file to where a name is defined.
    fn passed_on(&self, at: usize, name: &str, depth: usize) -> Vec<(usize, u32)> {
        let file = &self.files[at];
        let mut found = Vec::new();
        for import in &file.facts.imports {
            let there = match import.local.as_str() {
                "*" => name,
                local if local == name && !import.name.is_empty() => &import.name,
                _ => continue,
            };
            let target = self.resolver.module(at, file.language, &import.module);
            for to in &target.files {
                found.extend(self.defined(*to, &target.inside, there, at, depth));
            }
        }
        found.sort_unstable();
        found.dedup();
        found
    }

    /// What a file gives to others under a name.
    fn defined(
        &self,
        file: usize,
        inside: &[String],
        name: &str,
        asker: usize,
        depth: usize,
    ) -> Vec<(usize, u32)> {
        let named = self.by_name.get(name).into_iter().flatten().copied();
        let container = inside.join(".");
        let own: Vec<(usize, u32)> = named
            .filter(|to| {
                let symbol = self.symbol(*to);
                to.0 == file
                    && (symbol.container == container
                        || (inside.is_empty() && symbol.kind == Kind::Macro))
            })
            .collect();
        if !own.is_empty() {
            return own;
        }
        // `export default function run()` has its own name in its file.
        if name == "default" || depth >= PASSED_ON || file == asker {
            return Vec::new();
        }
        self.passed_on(file, name, depth + 1)
    }

    /// `before.name`, when it can be said what `before` is.
    fn behind(&self, at: usize, one: &Use) -> Vec<(usize, u32)> {
        let file = &self.files[at];
        let before = one.before.as_str();
        if matches!(before, "self" | "cls" | "this" | "Self") {
            return self
                .own_type(at, one.from)
                .map_or_else(Vec::new, |own| self.members(&own, &one.name, file.language));
        }
        // A module that was imported as such, or in Rust a path that leads to one.
        let mut targets = self.module_named(at, before, 0);
        if file.language == Language::Rust {
            targets.push(self.resolver.module(at, file.language, before));
            // `use a::b;` and then `b::c::name`.
            let (first, rest) = before.split_once("::").unwrap_or((before, ""));
            for import in file
                .facts
                .imports
                .iter()
                .filter(|import| import.local == first)
            {
                let whole = format!("{}::{}::{rest}", import.module, import.name);
                targets.push(self.resolver.module(at, file.language, &whole));
            }
        }
        for target in targets {
            let there = target.files.iter();
            let found: Vec<(usize, u32)> = there
                .flat_map(|to| self.defined(*to, &target.inside, &one.name, at, 0))
                .collect();
            if !found.is_empty() {
                return found;
            }
        }
        // A type that is known in this file.
        let name = before.rsplit("::").next().unwrap_or(before);
        let types = Use {
            from: one.from,
            name: name.to_owned(),
            before: String::new(),
            line: one.line,
            is_call: false,
        };
        // The type may have another name in its own file.
        let types = self.alone(at, &types).into_iter().map(|to| self.symbol(to));
        let types = types.filter(|symbol| matches!(symbol.kind, Kind::Class | Kind::Type));
        let names: BTreeSet<&str> = types.map(|symbol| symbol.name.as_str()).collect();
        let members = names.into_iter();
        members
            .flat_map(|name| self.members(name, &one.name, file.language))
            .collect()
    }

    /// The modules that a name means in a file, also when another file passes it on (`export * as name from`).
    fn module_named(&self, at: usize, name: &str, depth: usize) -> Vec<Target> {
        let file = &self.files[at];
        let mut found = Vec::new();
        for import in file
            .facts
            .imports
            .iter()
            .filter(|import| import.local == name && !name.is_empty())
        {
            let target = self.resolver.module(at, file.language, &import.module);
            if import.name.is_empty() {
                found.push(target);
                continue;
            }
            found.push(self.module_below(at, file.language, &import.module, &import.name));
            for next in target
                .files
                .iter()
                .filter(|next| **next != at && depth < PASSED_ON)
            {
                found.extend(self.module_named(*next, &import.name, depth + 1));
            }
        }
        found
    }

    /// The type in whose body a symbol stands.
    fn own_type(&self, at: usize, from: Option<u32>) -> Option<String> {
        let symbol = self.symbol((at, from?));
        if matches!(symbol.kind, Kind::Class | Kind::Type) {
            return Some(symbol.name.clone());
        }
        let last = symbol.container.rsplit('.').next()?;
        (!last.is_empty()).then(|| last.to_owned())
    }

    fn members(&self, of: &str, name: &str, language: Language) -> Vec<(usize, u32)> {
        let named = self.by_name.get(name).into_iter().flatten().copied();
        named
            .filter(|to| {
                let symbol = self.symbol(*to);
                let last = symbol.container.rsplit('.').next();
                self.files[to.0].language == language && last == Some(of)
            })
            .collect()
    }

    /// Symbols by a part of their name, the closest first. Capitals make no difference.
    #[must_use]
    pub fn search(&self, asked: &str, most: usize) -> Vec<(String, Symbol)> {
        let asked = asked.trim().to_lowercase();
        if asked.is_empty() {
            return Vec::new();
        }
        let mut found: Vec<(usize, &str, &Symbol)> = Vec::new();
        for file in &self.files {
            for symbol in &file.facts.symbols {
                let name = symbol.name.to_lowercase();
                let rank = if name == asked || symbol.whole_name().to_lowercase() == asked {
                    0
                } else if name.starts_with(&asked) {
                    1
                } else if name.contains(&asked) {
                    2
                } else {
                    continue;
                };
                found.push((rank, file.path, symbol));
            }
        }
        found.sort_by_key(|(rank, path, symbol)| {
            (*rank, symbol.name.len(), *path, symbol.first_line)
        });
        let first = found.into_iter().take(most);
        first
            .map(|(_, path, symbol)| (path.to_owned(), symbol.clone()))
            .collect()
    }

    /// Who uses what was asked about, directly or through one other, and which tests do. Nothing when the question names something
    /// that the index does not have.
    #[must_use]
    pub fn impact(&self, asked: &[Asked], hops: u8) -> Option<Impact> {
        let mut start: BTreeSet<(usize, u32)> = BTreeSet::new();
        let mut files: BTreeSet<usize> = BTreeSet::new();
        for one in asked {
            match one {
                Asked::File(path) => {
                    let at = self.files.iter().position(|file| file.path == path)?;
                    files.insert(at);
                    let count =
                        u32::try_from(self.files[at].facts.symbols.len()).unwrap_or(u32::MAX);
                    start.extend((0..count).map(|nth| (at, nth)));
                }
                Asked::Symbol(name) => {
                    let found = self.named(name);
                    if found.is_empty() {
                        return None;
                    }
                    files.extend(found.iter().map(|to| to.0));
                    start.extend(found);
                }
            }
        }
        let languages: HashSet<Language> =
            files.iter().map(|at| self.files[*at].language).collect();
        let mut done = Impact {
            asked: start
                .iter()
                .map(|to| {
                    (
                        self.files[to.0].path.to_owned(),
                        self.symbol(*to).whole_name(),
                    )
                })
                .collect(),
            ..Impact::default()
        };
        let mut hits: BTreeMap<Place, Hit> = BTreeMap::new();
        let mut layer: Vec<((usize, u32), bool)> = start.iter().map(|to| (*to, true)).collect();
        for hop in 1..=hops.clamp(1, 2) {
            let mut next = Vec::new();
            for (to, was_sure) in layer {
                for edge in self.users.get(&to).into_iter().flatten() {
                    let is_inside = edge
                        .from
                        .1
                        .is_some_and(|nth| start.contains(&(edge.from.0, nth)));
                    if is_inside {
                        continue;
                    }
                    let is_sure = was_sure && edge.is_sure;
                    let is_new = !hits.contains_key(&edge.from);
                    let hit = hits
                        .entry(edge.from)
                        .or_insert_with(|| self.hit(edge, hop, is_sure));
                    hit.is_sure |= is_sure && hit.hop == hop;
                    if let (true, Some(nth)) = (is_new, edge.from.1) {
                        next.push(((edge.from.0, nth), is_sure));
                    }
                }
            }
            layer = next;
        }
        let mut found: Vec<(bool, Hit)> = hits
            .into_iter()
            .map(|(place, hit)| (self.is_test(place), hit))
            .collect();
        found.sort_by(|(_, a), (_, b)| {
            (a.hop, !a.is_sure, &a.path, a.line).cmp(&(b.hop, !b.is_sure, &b.path, b.line))
        });
        done.is_cut = found.len() > MOST_HITS;
        found.truncate(MOST_HITS);
        let seen: HashSet<String> = found.iter().map(|(_, hit)| hit.path.clone()).collect();
        for (is_test, hit) in found {
            if is_test {
                &mut done.tests
            } else {
                &mut done.callers
            }
            .push(hit);
        }
        let importers = files
            .iter()
            .filter_map(|at| self.importers.get(at))
            .flatten();
        let tests = importers
            .map(|at| &self.files[*at])
            .filter(|file| file.is_test && !seen.contains(file.path));
        done.more_test_files = tests
            .map(|file| file.path.to_owned())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        self.say_what_is_missing(&mut done, &languages);
        Some(done)
    }

    fn say_what_is_missing(&self, done: &mut Impact, languages: &HashSet<Language>) {
        let of_language = |gap: &&Gap| {
            // A closed folder can hold code of any language.
            Language::of(&gap.path).is_none_or(|language| languages.contains(&language))
        };
        let gaps: Vec<&Gap> = self.gaps.iter().filter(of_language).collect();
        done.gap_count = gaps.len();
        done.is_complete = gaps.is_empty();
        // A file that nobody could read says less than a call that nobody could follow, so those come first.
        let mut gaps: Vec<Gap> = gaps.into_iter().cloned().collect();
        gaps.sort_by_key(|gap| (gap.kind == GapKind::DynamicCall, gap.path.clone(), gap.line));
        gaps.truncate(MOST_GAPS);
        done.gaps = gaps;
    }

    fn hit(&self, edge: &Edge, hop: u8, is_sure: bool) -> Hit {
        let symbol = edge.from.1.map(|nth| self.symbol((edge.from.0, nth)));
        Hit {
            path: self.files[edge.from.0].path.to_owned(),
            symbol: symbol.map_or_else(String::new, Symbol::whole_name),
            kind: symbol.map(|symbol| symbol.kind),
            line: edge.line,
            hop,
            is_sure,
        }
    }

    fn is_test(&self, place: Place) -> bool {
        self.files[place.0].is_test
            || place
                .1
                .is_some_and(|nth| self.symbol((place.0, nth)).kind == Kind::Test)
    }

    /// Everything with this name, and for a type or a module also what stands in it.
    fn named(&self, asked: &str) -> Vec<(usize, u32)> {
        let asked = asked.trim().replace("::", ".");
        let last = asked.rsplit('.').next().unwrap_or(&asked);
        let named = self.by_name.get(last).into_iter().flatten().copied();
        let mut found: Vec<(usize, u32)> = named
            .filter(|to| {
                let whole = self.symbol(*to).whole_name().replace("::", ".");
                whole == asked || whole.ends_with(&format!(".{asked}"))
            })
            .collect();
        let holders: Vec<(usize, u32)> = found
            .iter()
            .copied()
            .filter(|to| self.symbol(*to).kind != Kind::Function)
            .collect();
        for holder in holders {
            let (file, own) = (holder.0, self.symbol(holder));
            let inside = (0_u32..)
                .zip(&self.files[file].facts.symbols)
                .filter(|(_, symbol)| {
                    symbol.first_line >= own.first_line
                        && symbol.last_line <= own.last_line
                        && symbol.container.contains(&own.name)
                });
            found.extend(inside.map(|(nth, _)| (file, nth)));
        }
        found.sort_unstable();
        found.dedup();
        found
    }
}
