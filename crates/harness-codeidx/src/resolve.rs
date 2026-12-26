//! Which file an import means.

use crate::facts::Language;
use crate::index::Index;
use std::collections::{BTreeMap, HashMap};

/// Where a name is to be looked for.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Target {
    /// Numbers of files. More than one when the project has several that fit.
    pub(crate) files: Vec<usize>,
    /// What of the path is inside of the file: modules and types of Rust.
    pub(crate) inside: Vec<String>,
    /// The path does not say it, and only the last parts of it fit.
    pub(crate) is_guess: bool,
}

impl Target {
    pub(crate) fn file(at: usize) -> Self {
        Self::sure(vec![at])
    }

    pub(crate) fn sure(files: Vec<usize>) -> Self {
        Self {
            files,
            ..Self::default()
        }
    }

    /// True when the path does not lead to a file as a whole.
    pub(crate) const fn is_no_file(&self) -> bool {
        self.files.is_empty() || !self.inside.is_empty()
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
    /// The folder and the entries of each package of the project, by the name of its manifest and its own name.
    packages: HashMap<(&'static str, &'a str), Place<'a>>,
    /// The files of each folder, in a language in which a folder is one module.
    folders: HashMap<&'a str, Vec<usize>>,
    /// Scripts by the last part of their path without its ending.
    scripts: HashMap<&'a str, Vec<usize>>,
    /// What the packages of the project need: the whole name by the one in the code.
    needs: HashMap<(&'static str, &'a str), &'a str>,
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
const NPM: &str = "package.json";
const CARGO: &str = "Cargo.toml";
const GO: &str = "go.mod";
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
        let (mut packages, mut needs) = (HashMap::new(), HashMap::new());
        for (path, package) in index.packages() {
            let Some((kind, _)) = Language::of_manifest(last_name(path)) else {
                continue;
            };
            let all = package.needs.iter();
            needs.extend(all.map(|(name, whole)| ((kind, name.as_str()), whole.as_str())));
            if !package.name.is_empty() {
                let place = (folder_of(path), &package.entries);
                packages.insert((kind, package.name.as_str()), place);
            }
        }
        Self {
            paths,
            by_path,
            python,
            packages,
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
    pub(crate) fn is_foreign(&self, language: Language, module: &str, name: &str) -> bool {
        (language.rules().is_foreign)(self, module, name)
    }

    /// The folder and the entries of a package of the project.
    pub(crate) fn package(&self, manifest: &'static str, name: &'_ str) -> Option<Place<'a>> {
        self.packages.get(&(manifest, name)).copied()
    }

    /// True when a package of the project needs one that is not in it.
    pub(crate) fn needs_others(&self, manifest: &str) -> bool {
        let mut needs = self.needs.iter().filter(|((kind, _), _)| *kind == manifest);
        needs.any(|((kind, _), whole)| self.package(kind, whole).is_none())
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

    pub(crate) fn is_foreign_typescript(&self, module: &str, _: &str) -> bool {
        let mut parts = module.split('/');
        let first = parts.next().unwrap_or_default();
        let scoped = parts.next().map(|second| format!("{first}/{second}"));
        let is_ours = |name: &str| self.package(NPM, name).is_some();
        let is_needed = |name: &str| self.needs.contains_key(&(NPM, name)) && !is_ours(name);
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
        let needed = self.needs.get(&(CARGO, root));
        OF_RUST.contains(&root) || needed.is_some_and(|whole| self.package(CARGO, whole).is_none())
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
        if found.is_none() && !module.starts_with('.') && !self.is_foreign_typescript(module, "") {
            return Target {
                files: self.by_last_parts(module),
                is_guess: true,
                ..Target::default()
            };
        }
        Target::sure(found.into_iter().collect())
    }

    /// The name and the folder of each module of Go.
    fn go_modules(&self) -> impl Iterator<Item = (&str, &str)> {
        let all = self.packages.iter().filter(|((kind, _), _)| *kind == GO);
        all.map(|((_, name), (folder, _))| (*name, *folder))
    }

    /// All files of the package. A project can have copies of the modules that it needs, in `vendor`.
    pub(crate) fn go(&self, path: &str) -> Target {
        let is_guess = self.go_modules().next().is_none();
        let own = |(name, folder)| below(path, name).map(|rest| join(folder, rest));
        let copy = |(_, folder)| join(folder, &format!("vendor/{path}"));
        let mut places: Vec<String> = self.go_modules().filter_map(own).collect();
        places.extend(self.go_modules().map(copy));
        if is_guess {
            // Nothing says from which folder the names begin.
            let ends = |folder: &&&str| format!("/{folder}").ends_with(&format!("/{path}"));
            let folders = self.folders.keys().filter(ends);
            places.extend(folders.map(ToString::to_string));
        }
        let files = |place: &String| self.folders.get(place.trim_end_matches('/'));
        let mut files: Vec<usize> = places.iter().filter_map(files).flatten().copied().collect();
        files.sort_unstable();
        Target {
            files,
            is_guess,
            ..Target::default()
        }
    }

    pub(crate) fn is_foreign_go(&self, path: &str) -> bool {
        let mut names = self.go_modules().map(|(name, _)| name).peekable();
        let is_named = names.peek().is_some();
        let is_ours = names.any(|name| below(path, name).is_some());
        // The path of a module of the language itself begins without a dot.
        let is_its_own = !path
            .split('/')
            .next()
            .is_some_and(|first| first.contains('.'));
        !is_ours && (is_named || is_its_own) && self.go(path).files.is_empty()
    }

    fn of_npm(&self, at: usize, module: &str) -> Option<usize> {
        if module.starts_with('.') {
            let whole = tidy(&join(folder_of(self.paths[at]), module))?;
            return self.script(&whole);
        }
        // `@scope/name/sub/path`: the longest name of a package that fits.
        let mut name = module;
        loop {
            if let Some((folder, entries)) = self.package(NPM, name) {
                let below = module[name.len()..].trim_start_matches('/');
                let entry = entries.get(below).map(|entry| join(folder, entry));
                let guess = || join(folder, if below.is_empty() { "src/index" } else { below });
                return self
                    .script(&entry.unwrap_or_else(guess))
                    .or_else(|| self.script(&join(folder, "index")));
            }
            name = name.rsplit_once('/')?.0;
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
        let (mut folder, mut file) = match parts.first().copied() {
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
            Some(name) if self.crate_named(name).is_some() => {
                parts.remove(0);
                let folder = join(self.crate_named(name).unwrap_or_default(), "src");
                let file = self.by_path.get(join(&folder, "lib.rs").as_str()).copied();
                (folder, file)
            }
            first => {
                if first == Some("self") {
                    parts.remove(0);
                }
                (Self::below(path), Some(at))
            }
        };
        // As far as the path leads through files. What is left stands inside of the last one.
        while let Some(part) = parts.first() {
            let placed = file.and_then(|file| self.placed.get(&(file, *part)));
            if let Some(place) = placed {
                (folder, file) = (folder_of(self.paths[*place]).to_owned(), Some(*place));
                parts.remove(0);
                continue;
            }
            let next = join(&folder, part);
            let Some(found) = self.module_file(&next) else {
                break;
            };
            (folder, file) = (next, Some(found));
            parts.remove(0);
        }
        Target {
            files: file.into_iter().collect(),
            inside: parts.into_iter().map(str::to_owned).collect(),
            is_guess: false,
        }
    }

    /// The folder of a crate of the project, by its own name or by the one that another crate gives it.
    fn crate_named(&self, name: &str) -> Option<&'a str> {
        let whole = self.needs.get(&(CARGO, name)).copied().unwrap_or(name);
        self.package(CARGO, whole).map(|(folder, _)| folder)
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
