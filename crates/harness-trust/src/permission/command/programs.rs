//! The programs of a project that a command starts: each is read, and what it says is judged like the command itself. What was read is what the
//! approval binds (`Decision::started`).

use super::Judge;
use super::looks::{Answer, for_a_person};
use crate::permission::{Decision, Started};
use crate::rules::command::{Part, read_shell};
use crate::rules::{
    Language, Verdict, has_hidden_signs, is_of_python, loads_beside, reaches_beyond,
};
use crate::text::plain;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::io::Read;
use std::path::{Path, PathBuf};

/// A model reads all of these files with care, and a small one can read so much. More is for a person.
const MOST_FILES: usize = 16;
const MOST_BYTES: usize = 32 << 10;
const MOST_IN_ALL: usize = 64 << 10;
/// So deep scripts may start scripts, and so many of them in all.
const MOST_STEPS: usize = 4;
const MOST_SCRIPTS: usize = 64;

impl Judge<'_> {
    /// The modules of Python in this folder, and which of them are more than a folder with other files.
    fn modules(&self, folder: &Path) -> Result<Vec<(String, bool)>, Decision> {
        let folder = self.found(folder)?.path;
        let entries = std::fs::read_dir(folder).into_iter().flatten().flatten();
        let module = |entry: std::fs::DirEntry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let (module, ending) = name.split_once('.').unwrap_or((&name, ""));
            let is_file = ["py", "pyc", "so"].iter().any(|one| ending.ends_with(one));
            let is_whole = is_file || entry.path().join("__init__.py").exists();
            (is_whole || entry.path().is_dir()).then(|| (module.to_owned(), is_whole))
        };
        Ok(entries.filter_map(module).collect())
    }

    /// Python looks for its own modules in this folder first, and they load each other without a word about it in the program.
    pub(super) fn shadows(&self, folder: &Path) -> Answer {
        let modules = self.modules(folder)?;
        let mut shadows = modules
            .iter()
            .filter(|(name, is_whole)| *is_whole && is_of_python(name));
        shadows.next().map_or(Ok(()), |(name, _)| {
            Err(self.person(&format!(
                "the {name} of the project would run instead of the one of Python"
            )))
        })
    }

    /// The name of the package that a program of JavaScript belongs to. With it the program can load any other file of it.
    fn package_of(&self, place: &Path) -> Option<String> {
        let root = self.engine.guard.root();
        let mut folders = place
            .ancestors()
            .skip(1)
            .take_while(|folder| folder.starts_with(root));
        let opened = folders.find_map(|folder| {
            let file = folder.join("package.json");
            self.engine.guard.open_read(&file).ok()
        })?;
        let package: Value = serde_json::from_reader(opened.file.take(MOST_IN_ALL as u64)).ok()?;
        package["name"].as_str().map(str::to_owned)
    }

    /// Reads a file that runs, once for the whole command.
    fn text_of(&self, place: &Path) -> Result<(String, String), Decision> {
        let unread =
            |name: &str| self.person(&format!("nobody can read {name} to its end, and it runs"));
        let opened = self.engine.guard.open_read(place);
        let opened =
            opened.map_err(|_| unread(&place.file_name().unwrap_or_default().to_string_lossy()))?;
        let name = opened.path.relative;
        let mut read = self.effects.read.borrow_mut();
        if let Some((text, _)) = read.get(&name) {
            return Ok((name, text.clone()));
        }
        let mut bytes = Vec::new();
        let length = opened
            .file
            .take(MOST_BYTES as u64 + 1)
            .read_to_end(&mut bytes);
        let in_all = read.values().map(|(text, _)| text.len()).sum::<usize>() + bytes.len();
        let is_short = length.is_ok()
            && bytes.len() <= MOST_BYTES
            && in_all <= MOST_IN_ALL
            && read.len() < MOST_FILES;
        let sha256 = Sha256::digest(&bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let text = String::from_utf8(bytes)
            .ok()
            .map(|text| text.replace("\r\n", "\n"));
        let text = text
            .filter(|text| is_short && !has_hidden_signs(text))
            .ok_or_else(|| unread(&name))?;
        let started = Started {
            name: name.clone(),
            sha256,
        };
        read.insert(name.clone(), (text.clone(), started));
        Ok((name, text))
    }

    /// A file of the project that runs. What it says is judged like the command itself.
    pub(super) fn runs(&self, part: &Part, file: &str, language: Option<Language>) -> Answer {
        let place = self.one_place(part, file)?;
        let (name, text) = self.text_of(&place)?;
        let language = language.or_else(|| by_shebang(&text));
        let language =
            language.ok_or_else(|| self.person(&format!("nobody knows what reads {name}")))?;
        if language == Language::Shell {
            return self.text(&name, &text, self.one_place(part, ".")?);
        }
        // Another encoding makes another program of the same signs.
        let mut head = text.lines().take(2).map(str::to_lowercase);
        let is_encoded = head.any(|line| line.contains("coding") && !line.contains("utf-8"));
        let is_python = language == Language::Python;
        let text = if is_python { plain(&text) } else { text };
        let is_beside = if is_python {
            let found = self.found(&place)?.path;
            let folder = found.parent().unwrap_or(&found);
            self.shadows(folder)?;
            let modules = self.modules(folder)?;
            let is_there = |name: &&str| modules.iter().any(|(module, _)| module == name);
            is_encoded
                || imports(&text)
                    .iter()
                    .any(|name| name.is_empty() || is_there(&name.as_str()))
        } else {
            let own = self.package_of(&self.found(&place)?.path);
            loads_beside(&text)
                || own.is_some_and(|name| {
                    let starts = ["'", "\""].map(|quote| format!("{quote}{name}"));
                    starts.iter().any(|start| {
                        let mut rest = text.split(start.as_str()).skip(1);
                        rest.any(|rest| rest.starts_with(['\'', '"', '/']))
                    })
                })
        };
        self.unless(
            is_beside,
            &format!("{name} loads another file of the project, and nobody has read that one"),
        )?;
        self.unless(
            reaches_beyond(&text),
            &format!("{name} reaches beyond its own work"),
        )
    }

    /// `npm run X`: the text of X, and of what npm starts before and after it.
    pub(super) fn script_of_package(&self, part: &Part, name: &str, more: &[String]) -> Answer {
        let folder = self.one_place(part, ".")?;
        let (file, text) = self.text_of(&folder.join("package.json"))?;
        let package: Value = serde_json::from_str(&text).unwrap_or_default();
        let script = |name: &str| package["scripts"][name].as_str();
        let own =
            script(name).ok_or_else(|| self.person(&format!("{file} has no script {name}")))?;
        let own = more
            .iter()
            .fold(own.to_owned(), |text, word| format!("{text} {word}"));
        for (name, text) in [
            (format!("pre{name}"), None),
            (name.to_owned(), Some(own.as_str())),
            (format!("post{name}"), None),
        ] {
            if let Some(text) = text.or_else(|| script(&name)) {
                self.text(&format!("{file}, {name}"), text, folder.clone())?;
            }
        }
        Ok(())
    }

    /// The text of a script that starts in this folder.
    fn text(&self, name: &str, text: &str, start: PathBuf) -> Answer {
        let scripts = &self.effects.scripts;
        scripts.set(scripts.get() + 1);
        self.unless(
            self.depth == MOST_STEPS || scripts.get() > MOST_SCRIPTS,
            "scripts start scripts, and nobody follows them to the end",
        )?;
        let below = Judge {
            engine: self.engine,
            granted: self.granted,
            reviewed: self.reviewed,
            effects: self.effects,
            depth: self.depth + 1,
            began: self.began,
            looked: self.looked.clone(),
            steps: self.steps.clone(),
            known: RefCell::default(),
            start,
        };
        let decision = below.whole(text, &read_shell(text));
        self.looked.set(below.looked.get());
        self.steps.set(below.steps.get());
        if decision.verdict == Verdict::Allow || decision.review_may_answer() {
            return Ok(());
        }
        let reason = format!("{name}: {}", decision.reason);
        Err(for_a_person(Decision { reason, ..decision }))
    }
}

/// The language that the first line of a file names. A file without such a line is read by a shell.
fn by_shebang(text: &str) -> Option<Language> {
    let Some(rest) = text.strip_prefix("#!") else {
        return Some(Language::Shell);
    };
    let mut words = rest.lines().next()?.split_whitespace();
    let mut program = words.next()?;
    if program == "/usr/bin/env" {
        program = words.next()?;
    } else {
        let folders = [
            "/bin/",
            "/usr/bin/",
            "/usr/local/bin/",
            "/opt/homebrew/bin/",
        ];
        program = folders
            .iter()
            .find_map(|folder| program.strip_prefix(folder))?;
    }
    let language = match program {
        "sh" | "bash" | "zsh" | "dash" => Language::Shell,
        "node" => Language::JavaScript,
        "python3" => Language::Python,
        _ => return None,
    };
    let is_known =
        |option: &str| language == Language::Shell && matches!(option, "-e" | "-u" | "-eu");
    words.all(is_known).then_some(language)
}

/// The names that a program of Python imports, up to the first dot. An empty one is a module beside it.
fn imports(text: &str) -> Vec<String> {
    let text = text.replace("\\\n", " ");
    let mut found = Vec::new();
    for line in text.split(['\n', ';', ':']).map(str::trim_start) {
        let behind = |word: &str| {
            line.strip_prefix(word)
                .filter(|rest| rest.starts_with([' ', '\t', '.']))
        };
        let names: Vec<&str> = match (behind("import"), behind("from")) {
            (Some(names), _) => names.split(',').collect(),
            (_, Some(name)) => vec![name],
            _ => Vec::new(),
        };
        let is_end = |sign: char| !(sign.is_alphanumeric() || sign == '_');
        found.extend(
            names
                .iter()
                .filter_map(|name| name.trim_start().split(is_end).next())
                .map(str::to_owned),
        );
    }
    found
}
