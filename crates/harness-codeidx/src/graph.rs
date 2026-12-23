//! The uses of all files, each led to what it means (`meaning.rs`), and the questions about them.

use crate::facts::{Gap, GapKind, Kind, Language, Symbol};
use crate::index::Index;
use crate::meaning::{File, Id, Meaning};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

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
    meaning: Meaning<'a>,
    users: HashMap<Id, Vec<Edge>>,
    importers: HashMap<usize, BTreeSet<usize>>,
    gaps: Vec<Gap>,
    /// Names that so many symbols or fields have that not every use of them was followed, with the first such use.
    common: HashMap<(Language, &'a str), Gap>,
}

impl<'a> Graph<'a> {
    #[must_use]
    pub fn of(index: &'a Index) -> Self {
        let mut graph = Self {
            meaning: Meaning::of(index),
            users: HashMap::new(),
            importers: HashMap::new(),
            gaps: index.gaps(),
            common: HashMap::new(),
        };
        graph.link();
        graph
    }

    fn link(&mut self) {
        for (at, file) in self.meaning.files.iter().enumerate() {
            for import in &file.facts.imports {
                for to in self.meaning.imported(at, import) {
                    if to != at {
                        self.importers.entry(to).or_default().insert(at);
                    }
                }
            }
            for one in &file.facts.uses {
                let meant = self.meaning.meant(at, one);
                if meant.is_open {
                    let name = (file.language, one.name.as_str());
                    self.common.entry(name).or_insert_with(|| Gap {
                        path: file.path.to_owned(),
                        kind: GapKind::CommonName,
                        line: one.line,
                    });
                }
                let sure = meant.sure.into_iter().map(|to| (to, true));
                for (to, is_sure) in sure.chain(meant.guesses.into_iter().map(|to| (to, false))) {
                    // A function that calls itself is no caller that a change could surprise.
                    if one.from != Some(to.1) || to.0 != at {
                        self.users.entry(to).or_default().push(Edge {
                            from: (at, one.from),
                            line: one.line,
                            is_sure,
                        });
                    }
                }
            }
        }
    }

    /// Who uses a symbol. Whoever names a class uses its constructor.
    fn users_of(&self, to: Id) -> Vec<Edge> {
        let users = |to: &Id| self.users.get(to).into_iter().flatten().copied();
        let (own, below) = self.meaning.makers(to);
        let guesses = below.iter().flat_map(users).map(|edge| Edge {
            is_sure: false,
            ..edge
        });
        let sure = users(&to).chain(own.iter().flat_map(users));
        sure.chain(guesses).collect()
    }

    fn files(&self) -> &[File<'a>] {
        &self.meaning.files
    }

    fn symbol(&self, at: Id) -> &'a Symbol {
        self.meaning.symbol(at)
    }

    /// Symbols by a part of their name, the closest first. Capitals make no difference.
    #[must_use]
    pub fn search(&self, asked: &str, most: usize) -> Vec<(String, Symbol)> {
        let asked = asked.trim().to_lowercase();
        if asked.is_empty() {
            return Vec::new();
        }
        let mut found: Vec<(usize, &str, &Symbol)> = Vec::new();
        for file in self.files() {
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
        let mut start: BTreeSet<Id> = BTreeSet::new();
        let mut files: BTreeSet<usize> = BTreeSet::new();
        for one in asked {
            match one {
                Asked::File(path) => {
                    let at = self.files().iter().position(|file| file.path == path)?;
                    files.insert(at);
                    let count =
                        u32::try_from(self.files()[at].facts.symbols.len()).unwrap_or(u32::MAX);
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
            files.iter().map(|at| self.files()[*at].language).collect();
        let mut done = Impact {
            asked: start
                .iter()
                .map(|to| {
                    (
                        self.files()[to.0].path.to_owned(),
                        self.symbol(*to).whole_name(),
                    )
                })
                .collect(),
            ..Impact::default()
        };
        let mut hits: BTreeMap<Place, Hit> = BTreeMap::new();
        let mut layer: Vec<(Id, bool)> = start.iter().map(|to| (*to, true)).collect();
        let mut more: BTreeSet<Gap> = BTreeSet::new();
        for hop in 1..=hops.clamp(1, 2) {
            let mut next = Vec::new();
            for (to, was_sure) in layer {
                more.extend(self.unseen(to));
                for edge in &self.users_of(to) {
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
            .map(|at| &self.files()[*at])
            .filter(|file| file.is_test && !seen.contains(file.path));
        done.more_test_files = tests
            .map(|file| file.path.to_owned())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        self.say_what_is_missing(&mut done, more, &languages);
        Some(done)
    }

    /// What is known to be unknown about the users of one symbol.
    fn unseen(&self, of: Id) -> Vec<Gap> {
        let (file, symbol) = (&self.files()[of.0], self.symbol(of));
        let common = self.common.get(&(file.language, symbol.name.as_str()));
        let implicit = self.meaning.is_implicit(of).then(|| Gap {
            path: file.path.to_owned(),
            kind: GapKind::ImplicitUse,
            line: symbol.first_line,
        });
        common.cloned().into_iter().chain(implicit).collect()
    }

    fn say_what_is_missing(
        &self,
        done: &mut Impact,
        more: BTreeSet<Gap>,
        languages: &HashSet<Language>,
    ) {
        let of_language = |gap: &&Gap| {
            // A closed folder can hold code of any language.
            let language = Language::of(&gap.path).or_else(|| Language::inside(&gap.path));
            language.is_none_or(|language| languages.contains(&language))
        };
        let gaps = self.gaps.iter().filter(of_language);
        let gaps: Vec<&Gap> = more.iter().chain(gaps).collect();
        done.gap_count = gaps.len();
        done.is_complete = gaps.is_empty() && !done.is_cut;
        // What is about the question itself comes first. A file that nobody could read says less than a call that nobody could follow.
        let rank = |kind| match kind {
            GapKind::ImplicitUse | GapKind::CommonName => 0,
            GapKind::DynamicCall => 2,
            _ => 1,
        };
        let mut gaps: Vec<Gap> = gaps.into_iter().cloned().collect();
        gaps.sort_by_key(|gap| (rank(gap.kind), gap.path.clone(), gap.line));
        gaps.truncate(MOST_GAPS);
        done.gaps = gaps;
    }

    fn hit(&self, edge: &Edge, hop: u8, is_sure: bool) -> Hit {
        let symbol = edge.from.1.map(|nth| self.symbol((edge.from.0, nth)));
        Hit {
            path: self.files()[edge.from.0].path.to_owned(),
            symbol: symbol.map_or_else(String::new, Symbol::whole_name),
            kind: symbol.map(|symbol| symbol.kind),
            line: edge.line,
            hop,
            is_sure,
        }
    }

    fn is_test(&self, place: Place) -> bool {
        self.files()[place.0].is_test
            || place
                .1
                .is_some_and(|nth| self.symbol((place.0, nth)).kind == Kind::Test)
    }

    /// Everything with this name, and for a type or a module also what stands in it.
    fn named(&self, asked: &str) -> Vec<Id> {
        let asked = asked.trim().replace("::", ".");
        let last = asked.rsplit('.').next().unwrap_or(&asked);
        let named = self.meaning.all_named(last);
        let mut found: Vec<Id> = named
            .filter(|to| {
                let whole = self.symbol(*to).whole_name().replace("::", ".");
                whole == asked || whole.ends_with(&format!(".{asked}"))
            })
            .collect();
        // Code comes before the title of a test that has the same words.
        if found.iter().any(|to| !self.symbol(*to).is_title) {
            found.retain(|to| !self.symbol(*to).is_title);
        }
        let holders: Vec<Id> = found
            .iter()
            .copied()
            .filter(|to| self.symbol(*to).kind != Kind::Function)
            .collect();
        for holder in holders {
            let (file, own) = (holder.0, self.symbol(holder));
            let inside = (0_u32..)
                .zip(&self.files()[file].facts.symbols)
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
