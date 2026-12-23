//! Which file an import means.

use crate::facts::Language;
use crate::index::Index;
use std::collections::HashMap;

/// Where a name is to be looked for.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Target {
    /// Numbers of files. More than one when the project has several that fit.
    pub(crate) files: Vec<usize>,
    /// What of the path is inside of the file: modules and types of Rust.
    pub(crate) inside: Vec<String>,
}

#[derive(Debug)]
pub(crate) struct Resolver<'a> {
    paths: Vec<&'a str>,
    by_path: HashMap<&'a str, usize>,
    /// Python files by the last part of their module name.
    python: HashMap<&'a str, Vec<usize>>,
    /// Folder and entries of each package of npm, and the folder of each crate.
    npm: HashMap<&'a str, (&'a str, &'a std::collections::BTreeMap<String, String>)>,
    crates: HashMap<&'a str, &'a str>,
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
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
        let (mut npm, mut crates) = (HashMap::new(), HashMap::new());
        for (path, package) in index
            .packages()
            .filter(|(_, package)| !package.name.is_empty())
        {
            if path.ends_with("package.json") {
                npm.insert(package.name.as_str(), (folder_of(path), &package.entries));
            } else {
                crates.insert(package.name.as_str(), folder_of(path));
            }
        }
        Self {
            paths,
            by_path,
            python,
            npm,
            crates,
        }
    }

    /// The files that `module` means when it stands in the file `at`.
    pub(crate) fn module(&self, at: usize, language: Language, module: &str) -> Target {
        let files = match language {
            Language::Python => self.python(at, module),
            Language::TypeScript => self.typescript(at, module).into_iter().collect(),
            Language::Rust => return self.rust(at, module),
        };
        Target {
            files,
            inside: Vec::new(),
        }
    }

    fn python(&self, at: usize, module: &str) -> Vec<usize> {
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

    fn typescript(&self, at: usize, module: &str) -> Option<usize> {
        if module.starts_with('.') {
            let whole = tidy(&join(folder_of(self.paths[at]), module))?;
            return self.script(&whole);
        }
        // `@scope/name/sub/path`: the longest name of a package that fits.
        let mut name = module;
        loop {
            if let Some((folder, entries)) = self.npm.get(name) {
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

    fn rust(&self, at: usize, module: &str) -> Target {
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
            Some(name) if self.crates.contains_key(name) => {
                parts.remove(0);
                let folder = join(self.crates[name], "src");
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
        }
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
