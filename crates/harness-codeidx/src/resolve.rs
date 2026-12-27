//! Which file an import means.

use crate::facts::Language;
use crate::index::Index;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// Where a name is to be looked for.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Target {
    /// Numbers of files, each with what of the path is inside of it: modules and types of Rust. More than one when the project has several
    /// that fit.
    pub(crate) places: Vec<(usize, Vec<String>)>,
    /// The path does not say it, and only the last parts of it fit, or several fit and only one of them is meant.
    pub(crate) is_guess: bool,
}

impl Target {
    pub(crate) fn of(files: impl IntoIterator<Item = usize>, is_guess: bool) -> Self {
        Self {
            places: files.into_iter().map(|file| (file, Vec::new())).collect(),
            is_guess,
        }
    }

    pub(crate) fn files(&self) -> impl Iterator<Item = usize> {
        self.places.iter().map(|(file, _)| *file)
    }

    /// True when the path does not lead to a file as a whole.
    pub(crate) fn is_no_file(&self) -> bool {
        self.places.iter().all(|(_, inside)| !inside.is_empty())
    }
}

/// The folder of a package, and its entries.
type Place<'a> = (&'a str, &'a BTreeMap<String, String>);

#[derive(Debug)]
pub(crate) struct Resolver<'a> {
    paths: Vec<&'a str>,
    by_path: HashMap<&'a str, usize>,
    /// Python files by the last part of their module name.
    python: HashMap<&'a str, Vec<usize>>,
    /// The packages of the project by their names. Two folders can have the same one: a copy, or an example.
    packages: HashMap<(Language, &'a str), Vec<Place<'a>>>,
    /// The folders that have a manifest.
    homes: HashSet<(Language, &'a str)>,
    /// The files of each folder, in a language in which a folder is one module.
    folders: HashMap<&'a str, Vec<usize>>,
    /// Scripts by the last part of their path without its ending.
    scripts: HashMap<&'a str, Vec<usize>>,
    /// What the packages of the project need: the whole names by the one in the code.
    needs: HashMap<(Language, &'a str), BTreeSet<&'a str>>,
    /// Rust: the file of a module that `#[path = "…"]` names.
    placed: HashMap<(usize, &'a str), usize>,
}

/// Modules that come with the language, as far as a project could have a file of this name too.
const OF_NODE: [&str; 30] = [
    "assert",
    "buffer",
    "child_process",
    "cluster",
    "console",
    "constants",
    "crypto",
    "dgram",
    "dns",
    "events",
    "fs",
    "http",
    "http2",
    "https",
    "module",
    "net",
    "os",
    "path",
    "perf_hooks",
    "process",
    "querystring",
    "readline",
    "stream",
    "timers",
    "tls",
    "tty",
    "url",
    "util",
    "worker_threads",
    "zlib",
];
const OF_RUST: [&str; 5] = ["std", "core", "alloc", "proc_macro", "test"];

/// What is left of a path below this one.
fn below<'p>(path: &'p str, name: &str) -> Option<&'p str> {
    let rest = path.strip_prefix(name)?;
    (rest.is_empty() || rest.starts_with('/')).then(|| rest.trim_start_matches('/'))
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

fn last_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// A path without the ending of its file.
fn stem(path: &str) -> &str {
    let (_, name) = path.rsplit_once('/').unwrap_or(("", path));
    name.rsplit_once('.')
        .map_or(path, |(_, ending)| &path[..path.len() - ending.len() - 1])
}

fn join(folder: &str, rest: &str) -> String {
    if folder.is_empty() {
        rest.to_owned()
    } else {
        format!("{folder}/{rest}")
    }
}

/// Follows `.` and `..`. Nothing for a path that leaves the project.
fn tidy(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// `a/b/__init__.py` and `a/b.py` are both the module `a.b`.
fn python_module(path: &str) -> Option<&str> {
    let bare = path
        .strip_suffix(".py")
        .or_else(|| path.strip_suffix(".pyi"))?;
    Some(bare.strip_suffix("/__init__").unwrap_or(bare))
}

impl<'a> Resolver<'a> {
    pub(crate) fn of(index: &'a Index) -> Self {
        let paths: Vec<&str> = index.code().map(|(path, _, _)| path.as_str()).collect();
        let by_path = paths
            .iter()
            .enumerate()
            .map(|(at, path)| (*path, at))
            .collect();
        let mut python: HashMap<&str, Vec<usize>> = HashMap::new();
        for (at, path) in paths.iter().enumerate() {
            if let Some(module) = python_module(path) {
                let last = module.rsplit('/').next().unwrap_or(module);
                python.entry(last).or_default().push(at);
            }
        }
        let mut scripts: HashMap<&str, Vec<usize>> = HashMap::new();
        let mut placed = HashMap::new();
        let mut folders: HashMap<&str, Vec<usize>> = HashMap::new();
        for (at, (path, language, facts)) in index.code().enumerate() {
            if language.rules().is_folder_whole {
                folders.entry(folder_of(path)).or_default().push(at);
            }
            if language == Language::TypeScript {
                scripts.entry(last_name(stem(path))).or_default().push(at);
            }
            for (module, place) in &facts.placed {
                let whole = tidy(&join(folder_of(path), place));
                let to = whole.and_then(|whole| paths.binary_search(&whole.as_str()).ok());
                placed.extend(to.map(|to| ((at, module.as_str()), to)));
            }
        }
        let mut packages: HashMap<_, Vec<Place>> = HashMap::new();
        let mut needs: HashMap<_, BTreeSet<&str>> = HashMap::new();
        let mut homes = HashSet::new();
        for (path, package) in index.packages() {
            let Some((language, _)) = Language::of_manifest(last_name(path)) else {
                continue;
            };
            for (name, whole) in &package.needs {
                let known = needs.entry((language, name.as_str())).or_default();
                known.insert(whole);
            }
            homes.insert((language, folder_of(path)));
            let all = packages.entry((language, package.name.as_str()));
            let all = all.or_default();
            all.push((folder_of(path), &package.entries));
        }
        Self {
            paths,
            by_path,
            python,
            packages,
            homes,
            folders,
            scripts,
            needs,
            placed,
        }
    }

    /// The files that `module` means when it stands in the file `at`.
    pub(crate) fn module(&self, at: usize, language: Language, module: &str) -> Target {
        (language.rules().module)(self, at, module)
    }

    /// True for a module that surely comes from outside of the project. `name` is what is taken from it.
    pub(crate) fn is_foreign(
        &self,
        at: usize,
        language: Language,
        module: &str,
        name: &str,
    ) -> bool {
        (language.rules().is_foreign)(self, at, module, name)
    }

    fn has_package(&self, language: Language, name: &str) -> bool {
        !name.is_empty() && self.packages.contains_key(&(language, name))
    }

    /// The packages that a name means in the file `at`. One that stands in a package of this name means that one. When there are more, nobody
    /// here knows which.
    fn packages_of(&self, at: usize, language: Language, name: &str) -> Vec<Place<'a>> {
        let all = self
            .packages
            .get(&(language, name))
            .filter(|_| !name.is_empty());
        let all = all.map_or(&[][..], Vec::as_slice);
        let mut home = folder_of(self.paths[at]);
        while all.len() > 1 && !home.is_empty() && !self.homes.contains(&(language, home)) {
            home = folder_of(home);
        }
        let own = all.iter().find(|(folder, _)| *folder == home);
        own.map_or_else(|| all.to_vec(), |own| vec![*own])
    }

    /// `@/a/b` and `components/b`: the settings of a tool say which folder this means, and nobody reads them here.
    fn by_last_parts(&self, module: &str) -> Vec<usize> {
        let whole = stem(module).trim_end_matches("/index");
        let ends = [whole, whole.split_once('/').map_or(whole, |(_, rest)| rest)];
        let fits = |at: &usize| {
            let path = stem(self.paths[*at]).trim_end_matches("/index");
            let has_end = |end: &&str| {
                path.strip_suffix(*end)
                    .is_some_and(|before| before.is_empty() || before.ends_with('/'))
            };
            ends.iter().any(has_end)
        };
        let named = [last_name(whole), "index"];
        let named = named.iter().filter_map(|name| self.scripts.get(name));
        named.flatten().copied().filter(fits).collect()
    }

    pub(crate) fn is_foreign_typescript(&self, module: &str) -> bool {
        let mut parts = module.split('/');
        let first = parts.next().unwrap_or_default();
        let scoped = parts.next().map(|second| format!("{first}/{second}"));
        let language = Language::TypeScript;
        let is_ours = |name: &str| self.has_package(language, name);
        let is_needed = |name: &str| self.needs.contains_key(&(language, name)) && !is_ours(name);
        module.starts_with("node:")
            || (OF_NODE.contains(&first) && !is_ours(first))
            || is_needed(first)
            || scoped.is_some_and(|name| first.starts_with('@') && is_needed(&name))
    }

    pub(crate) fn is_foreign_python(&self, module: &str, name: &str) -> bool {
        let last = module.rsplit('.').next().unwrap_or(module);
        let has = |name: &str| self.python.contains_key(name);
        !module.starts_with('.') && !has(last) && !has(name)
    }

    pub(crate) fn is_foreign_rust(&self, module: &str, name: &str) -> bool {
        let path = if module.is_empty() { name } else { module };
        let root = path.split("::").next().unwrap_or(path);
        let is_ours = |whole: &&str| self.has_package(Language::Rust, whole);
        let needed = self.needs.get(&(Language::Rust, root));
        OF_RUST.contains(&root) || needed.is_some_and(|all| !all.iter().any(is_ours))
    }

    pub(crate) fn python(&self, at: usize, module: &str) -> Vec<usize> {
        let dots = module.len() - module.trim_start_matches('.').len();
        let rest = module[dots..].replace('.', "/");
        if dots > 0 {
            let mut folder = folder_of(self.paths[at]);
            for _ in 1..dots {
                folder = folder_of(folder);
            }
            let whole = if rest.is_empty() {
                folder.to_owned()
            } else {
                join(folder, &rest)
            };
            let names = [
                format!("{whole}.py"),
                join(&whole, "__init__.py"),
                format!("{whole}.pyi"),
            ];
            return names
                .iter()
                .filter_map(|name| self.by_path.get(name.as_str()).copied())
                .collect();
        }
        let last = rest.rsplit('/').next().unwrap_or(&rest);
        let all = self.python.get(last).into_iter().flatten().copied();
        // The folder from which the names begin is not known here, so a file fits when its path ends like that.
        all.filter(|file| {
            python_module(self.paths[*file]).is_some_and(|name| {
                name.strip_suffix(rest.as_str())
                    .is_some_and(|before| before.is_empty() || before.ends_with('/'))
            })
        })
        .collect()
    }

    pub(crate) fn typescript(&self, at: usize, module: &str) -> Target {
        let found = self.of_npm(at, module);
        let is_open = found.places.is_empty() && !module.starts_with('.');
        if is_open && !self.is_foreign_typescript(module) {
            return Target::of(self.by_last_parts(module), true);
        }
        found
    }

    /// The name and the place of each module of Go.
    fn go_modules(&self) -> impl Iterator<Item = (&str, &Place<'a>)> {
        let all = self
            .packages
            .iter()
            .filter(|((of, _), _)| *of == Language::Go);
        all.flat_map(|((_, name), all)| all.iter().map(|place| (*name, place)))
    }

    /// The folders in which this package has to be: below its module, or where `replace` says.
    fn go_folders(&self, at: usize, path: &str) -> BTreeSet<String> {
        let mut found = BTreeSet::new();
        for (name, (folder, replaced)) in self.go_modules() {
            let meant = self.packages_of(at, Language::Go, name);
            let own = meant
                .iter()
                .any(|(own, _)| own == folder)
                .then_some((name, "."));
            let all = replaced
                .iter()
                .map(|(old, new)| (old.as_str(), new.as_str()));
            let place = |(name, to)| tidy(&format!("{folder}/{to}/{}", below(path, name)?));
            found.extend(all.chain(own).filter_map(place));
        }
        found
    }

    /// All files of the package. A project can have copies of the modules that it needs, in `vendor`.
    pub(crate) fn go(&self, at: usize, path: &str) -> Target {
        let mut places = self.go_folders(at, path);
        let copy = |(_, (folder, _)): (_, &Place)| join(folder, &format!("vendor/{path}"));
        places.extend(self.go_modules().map(copy));
        let is_named = self.go_modules().any(|(name, _)| !name.is_empty());
        if !is_named {
            // Nothing says from which folder the names begin.
            let ends = |folder: &&&str| format!("/{folder}").ends_with(&format!("/{path}"));
            places.extend(self.folders.keys().filter(ends).map(ToString::to_string));
        }
        let found = places
            .iter()
            .filter_map(|place| self.folders.get(place.as_str()));
        let found: Vec<usize> = found.flatten().copied().collect();
        let folders: BTreeSet<&str> = found.iter().map(|at| folder_of(self.paths[*at])).collect();
        Target::of(found, !is_named || folders.len() > 1)
    }

    pub(crate) fn is_foreign_go(&self, at: usize, path: &str) -> bool {
        let mut names = self.go_modules().map(|(name, _)| name);
        // The path of a module of the language itself begins without a dot.
        let first = path.split('/').next().unwrap_or_default();
        let is_away = names.any(|name| !name.is_empty()) || !first.contains('.');
        is_away && self.go_folders(at, path).is_empty() && self.go(at, path).places.is_empty()
    }

    fn of_npm(&self, at: usize, module: &str) -> Target {
        if module.starts_with('.') {
            let whole = tidy(&join(folder_of(self.paths[at]), module));
            return Target::of(whole.and_then(|whole| self.script(&whole)), false);
        }
        // `@scope/name/sub/path`: the longest name of a package that fits.
        let mut name = module;
        loop {
            let packages = self.packages_of(at, Language::TypeScript, name);
            if !packages.is_empty() {
                let below = module[name.len()..].trim_start_matches('/');
                let files = packages.iter().filter_map(|(folder, entries)| {
                    let entry = entries.get(below).map(|entry| join(folder, entry));
                    let guess = || join(folder, if below.is_empty() { "src/index" } else { below });
                    self.script(&entry.unwrap_or_else(guess))
                        .or_else(|| self.script(&join(folder, "index")))
                });
                return Target::of(files, packages.len() > 1);
            }
            let Some((rest, _)) = name.rsplit_once('/') else {
                return Target::default();
            };
            name = rest;
        }
    }

    /// A file with or without its ending. Code that is written for `x.js` has its source in `x.ts`.
    fn script(&self, whole: &str) -> Option<usize> {
        const ENDINGS: [&str; 8] = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
        if let Some(at) = self.by_path.get(whole) {
            return Some(*at);
        }
        let bare = whole
            .rsplit_once('.')
            .filter(|(_, ending)| ENDINGS.contains(ending))
            .map(|(bare, _)| bare);
        let stems = [
            Some(whole.to_owned()),
            bare.map(str::to_owned),
            Some(join(whole, "index")),
        ];
        stems.into_iter().flatten().find_map(|stem| {
            let mut names = ENDINGS.iter().map(|ending| format!("{stem}.{ending}"));
            names.find_map(|name| self.by_path.get(name.as_str()).copied())
        })
    }

    /// The folder and the root file of the crate to which a file belongs.
    fn crate_of(&self, at: usize) -> (String, Option<usize>) {
        let path = self.paths[at];
        let mut folder = folder_of(path);
        loop {
            for name in ["lib.rs", "main.rs"] {
                if let Some(root) = self.by_path.get(join(folder, name).as_str()) {
                    return (folder.to_owned(), Some(*root));
                }
            }
            if folder.is_empty() {
                // A test or an example is a crate of its own.
                return (folder_of(path).to_owned(), Some(at));
            }
            // `tests/x.rs`, `tests/common/mod.rs`.
            if ["tests", "benches", "examples"]
                .iter()
                .any(|own| folder == *own || folder.ends_with(&format!("/{own}")))
            {
                return (folder.to_owned(), Some(at));
            }
            folder = folder_of(folder);
        }
    }

    /// The folder in which the modules below a file lie.
    fn below(path: &str) -> String {
        let folder = folder_of(path);
        let name = path.rsplit('/').next().unwrap_or(path);
        let is_root = ["lib.rs", "main.rs", "mod.rs"].contains(&name) || folder.ends_with("tests");
        if is_root {
            folder.to_owned()
        } else {
            path.trim_end_matches(".rs").to_owned()
        }
    }

    pub(crate) fn rust(&self, at: usize, module: &str) -> Target {
        let mut parts: Vec<&str> = module
            .split("::")
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .collect();
        let path = self.paths[at];
        let crates = parts
            .first()
            .map_or_else(Vec::new, |name| self.crates_named(at, name));
        let start = match parts.first().copied() {
            Some("crate") => {
                parts.remove(0);
                self.crate_of(at)
            }
            Some("super") => {
                let mut folder = Self::below(path);
                while parts.first() == Some(&"super") {
                    parts.remove(0);
                    folder = folder_of(&folder).to_owned();
                }
                let file = self.module_file(&folder);
                (folder, file)
            }
            _ if !crates.is_empty() => {
                let roots = crates.iter().map(|folder| {
                    let folder = join(folder, "src");
                    let file = self.by_path.get(join(&folder, "lib.rs").as_str());
                    (folder, file.copied())
                });
                return Target {
                    places: roots
                        .filter_map(|root| self.through_files(root, &parts[1..]))
                        .collect(),
                    is_guess: crates.len() > 1,
                };
            }
            first => {
                if first == Some("self") {
                    parts.remove(0);
                }
                (Self::below(path), Some(at))
            }
        };
        Target {
            places: self.through_files(start, &parts).into_iter().collect(),
            is_guess: false,
        }
    }

    /// As far as the path leads through files. What is left stands inside of the last one.
    fn through_files(
        &self,
        (mut folder, mut file): (String, Option<usize>),
        mut parts: &[&str],
    ) -> Option<(usize, Vec<String>)> {
        while let [part, rest @ ..] = parts {
            if let Some(place) = file.and_then(|file| self.placed.get(&(file, *part))) {
                (folder, file) = (folder_of(self.paths[*place]).to_owned(), Some(*place));
            } else {
                let next = join(&folder, part);
                let Some(found) = self.module_file(&next) else {
                    break;
                };
                (folder, file) = (next, Some(found));
            }
            parts = rest;
        }
        file.map(|file| (file, parts.iter().map(ToString::to_string).collect()))
    }

    /// The folders of the crates of the project with a name, which is their own or the one that another crate gives them.
    fn crates_named(&self, at: usize, name: &str) -> Vec<&'a str> {
        let mut wholes = BTreeSet::from([name]);
        wholes.extend(
            self.needs
                .get(&(Language::Rust, name))
                .into_iter()
                .flatten(),
        );
        let all = wholes
            .iter()
            .flat_map(|whole| self.packages_of(at, Language::Rust, whole));
        all.map(|(folder, _)| folder).collect()
    }

    fn module_file(&self, place: &str) -> Option<usize> {
        let names = [
            format!("{place}.rs"),
            join(place, "mod.rs"),
            join(place, "lib.rs"),
            join(place, "main.rs"),
        ];
        names
            .iter()
            .find_map(|name| self.by_path.get(name.as_str()).copied())
    }
}
