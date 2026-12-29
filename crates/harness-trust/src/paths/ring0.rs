//! The paths of Ring 0 in a checkout of this product (plan §6.1). The list lives in `policy/ring0.toml` and is
//! compiled in, so a changed copy of the list cannot free a file.

use super::resolve::resolve;
use crate::error::{Code, Result, TrustError};
use crate::rules::Pattern;
use crate::sandbox::pattern::closed_in;
use crate::text::{Star, fold, glob_matches};
use serde::Deserialize;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

const BUILT_IN: &str = include_str!("../../../../policy/ring0.toml");
/// Any one of these marks a checkout of this product.
const MARKS: [&str; 4] = [
    "policy/ring0.toml",
    "policy/RING0.sha256",
    "crates/harness-trust/Cargo.toml",
    "crates/harness-kernel/Cargo.toml",
];
const LIST: &str = "policy/ring0.toml";

#[derive(Deserialize)]
struct ListFile {
    paths: Vec<String>,
}

/// Patterns of protected paths, relative to the top of a checkout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ring0List {
    patterns: Vec<String>,
}

static COMPILED: LazyLock<Ring0List> = LazyLock::new(|| {
    // A list that does not parse would protect nothing, so then everything is protected.
    Ring0List::parse(BUILT_IN).unwrap_or(Ring0List {
        patterns: vec!["*".to_owned()],
    })
});

impl Ring0List {
    /// The list that this program was built with.
    #[must_use]
    pub fn built_in() -> &'static Self {
        &COMPILED
    }

    /// Reads a list in the form of `policy/ring0.toml`.
    pub fn parse(text: &str) -> Result<Self> {
        let file: ListFile = toml::from_str(text).map_err(|error| {
            TrustError::new(
                Code::RulesInvalid,
                format!("the Ring 0 list cannot be read: {}", error.message()),
            )
        })?;
        Ok(Self {
            patterns: file.paths.iter().map(|pattern| fold(pattern)).collect(),
        })
    }

    /// True for a path of Ring 0, and for every path that leaves the checkout. The same answer as
    /// `is_ring0` in `scripts/harness_dev/ring0.py`.
    #[must_use]
    pub fn contains(&self, relative: &str) -> bool {
        match clean(relative) {
            Some(name) => self.patterns.iter().any(|rule| matches(&name, rule)),
            None => true,
        }
    }

    /// The rules about something below this folder, each cut into its names.
    fn on_the_way(&self, folder: &str) -> Vec<Vec<&str>> {
        let names: Vec<&str> = folder.split('/').collect();
        let rules = self.patterns.iter().map(|rule| rule.split('/').collect());
        let is_above = |rule: &Vec<&str>| {
            let fits =
                |(name, rule): (&&str, &&str)| glob_matches(rule, &fold(name), Star::OneName);
            rule[0] != "**" && names.len() < rule.len() && names.iter().zip(rule).all(fits)
        };
        rules.filter(is_above).collect()
    }

    /// True when a folder holds paths of Ring 0 by its name. To move or delete it would change them.
    fn holds(&self, folder: &str) -> bool {
        !self.on_the_way(folder).is_empty()
    }

    /// The same for a real folder that a `**` in the middle of a rule fits. Its name says only what can lie in it, so somebody has to look.
    fn is_found_in(&self, real: &Path, folder: &str) -> bool {
        let Some(below) = self.below(folder) else {
            return true;
        };
        let patterns: Vec<Pattern> = below.into_iter().map(|one| (one, Vec::new())).collect();
        // A folder that is too large, or that nobody can look into, can hold one.
        !patterns.is_empty() && closed_in(real, &patterns).is_none_or(|found| !found.is_empty())
    }

    /// What the list names below a folder, as patterns from there on. The answer is nothing when the list names the folder itself on the
    /// way. One that only a `*` of the list fits is one of many, and people work in it: `packages/hooks` with its `node_modules`.
    fn below(&self, folder: &str) -> Option<Vec<String>> {
        let names: Vec<&str> = folder.split('/').collect();
        let mut found = Vec::new();
        for pattern in &self.patterns {
            let rule: Vec<&str> = pattern.split('/').collect();
            // A rule for every depth of the checkout is in the list for this folder as it stands.
            if rule[0] == "**" {
                continue;
            }
            let is_any_depth = rule.iter().take(names.len()).any(|part| *part == "**");
            for rest in rests(&rule, &names) {
                if !is_any_depth && !rule[names.len() - 1].contains('*') {
                    return None;
                }
                found.push(rest.join("/"));
            }
        }
        Some(found)
    }
}

/// What is left of a rule below a folder, once for each place in the rule at which the names of the folder can end. `**` between two names
/// stands for any number of folders, so it can end here or go on. The places are counted and not the ways to them: of those there are more
/// than anybody can wait for when a rule has many `**`.
fn rests<'a>(rule: &'a [&'a str], names: &[&str]) -> Vec<&'a [&'a str]> {
    let mut reached = BTreeSet::from([0]);
    for name in names {
        let (name, mut next) = (fold(name), BTreeSet::new());
        for start in reached {
            for (place, part) in rule.iter().enumerate().skip(start) {
                if *part != "**" {
                    if glob_matches(part, &name, Star::OneName) {
                        next.insert(place + 1);
                    }
                    break;
                }
                next.insert(place);
            }
        }
        reached = next;
    }
    let places = reached.into_iter().filter(|place| *place < rule.len());
    places.map(|place| &rule[place..]).collect()
}

/// The path without `.` and `..`, or nothing when it is no path below the checkout.
fn clean(relative: &str) -> Option<String> {
    let text = fold(relative).replace('\\', "/");
    if text.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in text.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            name => parts.push(name),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn matches(name: &str, rule: &str) -> bool {
    let short = rule.strip_prefix("**/").unwrap_or(rule);
    [rule, short].iter().any(|form| {
        // The folder itself belongs to Ring 0 too: it could be replaced by a link.
        let folder = form.strip_suffix("/**").unwrap_or(form);
        glob_matches(form, name, Star::Everything) || glob_matches(folder, name, Star::Everything)
    })
}

/// The patterns that keep Ring 0 safe while a program may write in a real folder.
#[derive(Debug, Default)]
pub(crate) struct Ring0Patterns {
    /// The list as it stands. The folder can be the top of a checkout, or hold one.
    pub list: Vec<String>,
    /// For a folder in a checkout: what the list names below it, from there on.
    pub below: Vec<String>,
}

/// A folder outside every checkout has no patterns. The answer is nothing for a folder that is part of Ring 0 or that the list names on the way
/// to a part, without being the top of the checkout.
pub(crate) fn ring0_patterns(folder: &Path) -> Option<Ring0Patterns> {
    let Some(top) = folder.ancestors().find(|place| is_checkout(place)) else {
        return Some(Ring0Patterns::default());
    };
    let mut found = Ring0Patterns {
        list: Ring0List::built_in().patterns.clone(),
        below: Vec::new(),
    };
    if top == folder {
        return Some(found);
    }
    if verdict(folder, false).ring0 {
        return None;
    }
    for checkout in folder.ancestors().filter(|place| is_checkout(place)) {
        let relative = folder.strip_prefix(checkout).ok()?.to_str()?;
        for list in lists_of(checkout) {
            found.below.extend(list.below(relative)?);
        }
    }
    Some(found)
}

/// The list of this program and the one on the disk. That one can only add protection.
fn lists_of(checkout: &Path) -> Vec<Ring0List> {
    let on_disk = std::fs::read_to_string(checkout.join(LIST));
    let on_disk = on_disk.ok().and_then(|text| Ring0List::parse(&text).ok());
    let lists = [Some(Ring0List::built_in().clone()), on_disk];
    lists.into_iter().flatten().collect()
}

/// Each checkout that holds this folder, with the patterns of its Ring 0.
pub(crate) fn ring0_names(folder: &Path) -> Vec<(PathBuf, Vec<String>)> {
    let tops = folder.ancestors().filter(|place| is_checkout(place));
    let names = |top: &Path| lists_of(top).into_iter().flat_map(|list| list.patterns);
    tops.map(|top| (top.to_path_buf(), names(top).collect()))
        .collect()
}

/// The answer to `trust.check_ring0_path`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ring0Verdict {
    /// Only a person may change this path.
    pub ring0: bool,
    /// The checkout that the path belongs to, when it belongs to one.
    pub checkout: Option<PathBuf>,
}

/// Whether a path is protected as Ring 0 of any checkout of this product that contains it. Links are resolved first.
///
/// An error means that nobody can say where the path leads: a loop of links, a folder that cannot be opened, a name that is
/// no text. The caller must treat an error like `ring0: true` and refuse the change. It must never go on, ask the automatic
/// review, or try again with another spelling.
pub fn check_ring0_path(path: &Path) -> Result<Ring0Verdict> {
    let resolved = resolve(path)?;
    Ok(verdict(&resolved.path(), false))
}

/// The verdict for a real path. `whole` asks for a change of a folder as a whole, so what it holds counts too.
pub(super) fn verdict(real: &Path, whole: bool) -> Ring0Verdict {
    let mut checkout = None;
    for folder in real.ancestors() {
        if !is_checkout(folder) {
            continue;
        }
        let Some(relative) = real.strip_prefix(folder).ok().and_then(Path::to_str) else {
            return Ring0Verdict {
                ring0: true,
                checkout: Some(folder.to_path_buf()),
            };
        };
        checkout.get_or_insert_with(|| folder.to_path_buf());
        if relative.is_empty() {
            // The top of a checkout is a folder that holds Ring 0, not a path of Ring 0.
            if whole {
                return Ring0Verdict {
                    ring0: true,
                    checkout: Some(folder.to_path_buf()),
                };
            }
            continue;
        }
        let is_changed =
            |list: &Ring0List| list.holds(relative) || list.is_found_in(real, relative);
        let hit = lists_of(folder)
            .iter()
            .any(|list| list.contains(relative) || (whole && is_changed(list)));
        if hit {
            return Ring0Verdict {
                ring0: true,
                checkout: Some(folder.to_path_buf()),
            };
        }
    }
    Ring0Verdict {
        ring0: false,
        checkout,
    }
}

fn is_checkout(folder: &Path) -> bool {
    MARKS.iter().any(|mark| folder.join(mark).is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The cases of `scripts/tests/test_ring0.py`, so both checks give the same answer.
    #[test]
    fn the_same_paths_as_the_python_check_are_protected() {
        let list = Ring0List::built_in();
        for name in [
            "policy/promotion.json",
            "Policy/Promotion.json",
            "crates/harness-kernel/src/main.rs",
            "crates/harness-trust/src/lib.rs",
            "crates/harness-tokenizer/src/lib.rs",
            // Of the other crates what changes the build of the kernel, and a program that would take its place.
            "crates/harness-edit/Cargo.toml",
            "crates/Cargo.toml",
            "crates/harness-codeidx/build.rs",
            "crates/harness-edit/src/bin/harness-kernel.rs",
            "crates/harness-edit/src/bin/Harness-Kernel/main.rs",
            // The same of an app, and the settings by which its build script copies files into the folder of the kernel.
            "apps/desktop/Cargo.toml",
            "apps/desktop/src-tauri/build.rs",
            "apps/desktop/src-tauri/tauri.conf.json",
            "apps/desktop/src-tauri/Tauri.macOS.conf.json5",
            "apps/desktop/src-tauri/Tauri.toml",
            "pyproject.toml",
            "python/tests/pyproject.toml",
            "python/statistics.pyc",
            "tomllib.pyc",
            "defaults/permissions/default.toml",
            "evals/frozen/tasks/a/x.py",
            "evals/dev/tasks/a/x.py",
            "evals/generator/kit.py",
            "evals/contracts/rings.json",
            "evals/contracts/review/actions.json",
            ".github/workflows/ci.yml",
            "Cargo.lock",
            "schemas",
            "./policy/licenses.toml",
            "packages/../policy/licenses.toml",
            "policy\\licenses.toml",
            "../elsewhere",
            "/etc/hosts",
            ".",
            ".cargo/config.toml",
            "crates/harness-edit/.cargo/config.toml",
            "crates/harness-edit/clippy.toml",
            // The Python that judges, and the kernel that starts it.
            ".venv",
            ".venv/bin/python",
            ".venv/lib/python3.12/site-packages/zz.pth",
            ".cache/target/debug/harness-kernel",
            ".cache/target/release/Harness-Kernel",
            ".cache/cargo/config.toml",
            ".cache/uv/archive-v0/one/main.py",
            ".cache/pnpm-store/v11/files/one",
            "bin/harness-kernel",
            "target/release/harness-kernel",
            // The kit that the kernel starts, with what it loads.
            "packages/organ-sdk/src/judge.ts",
            "node_modules/.pnpm/zod@4.6.7/node_modules/zod/index.js",
            "packages/protocol/node_modules/zod",
            "packages/organ-sdk/node_modules/@harness/protocol",
            "packages/testkit/src/egress/guard.ts",
            // What builds the wall around a document of a stranger.
            "python/harness_documents/wall.py",
            "python/harness_documents/__main__.py",
            "Packages/hooks/Node_module\u{17f}/a.js",
        ] {
            assert!(list.contains(name), "{name} must be protected");
        }
        for name in [
            "crates/harness-edit/src/lib.rs",
            "apps/desktop/src-tauri/src/main.rs",
            "apps/web/src/main.tsx",
            "packages/runtime/src/a.ts",
            "defaults/skills/a/SKILL.md",
            "evals/dev/arms/scripted.py",
            "evals/contracts/literals.json",
            "docs/σημειώσεις.md",
            "policyx/a",
            ".cache/target/debug/harness-code",
            ".cache/own-target/debug/harness-kernel",
            ".cache/target/debug/deps/a.o",
            ".cache/scratch/a.txt",
            "python/harness_documents/pdf.py",
            "packages/hooks/src/runner.ts",
            "examples/one/node_modules/a.js",
        ] {
            assert!(!list.contains(name), "{name} is free");
        }
    }

    /// To move one of them would take a part of Ring 0 along, or bring another one.
    #[test]
    fn a_folder_that_holds_a_protected_file_is_known_by_a_name_with_a_star_too() {
        let list = Ring0List::built_in();
        for name in [
            "crates",
            "Python",
            "python/tests",
            ".cache",
            ".cache/target",
            ".cache/target/debug",
            ".cache/target/ό,τι",
        ] {
            assert!(list.holds(name), "{name}");
        }
        for name in [
            "docs",
            "crate",
            ".cache/scratch",
            ".cache/target/debug/build",
            ".cache/target/debug/harness-kernel",
        ] {
            assert!(!list.holds(name), "{name}");
        }
    }

    /// Work goes on in one package or in one folder of a build, and what the list names there has a pattern from there on.
    #[test]
    fn a_folder_that_only_a_star_fits_says_what_is_protected_below_it() {
        let list = Ring0List::built_in();
        let below = |name: &str| list.below(name).map(|rest| rest.join(" "));
        for (name, rest) in [
            ("packages/hooks", Some("node_modules/** **/.gitignore")),
            ("Packages/ό,τι", Some("node_modules/** **/.gitignore")),
            (".cache/target/debug", Some("harness-kernel")),
            ("packages/hooks/src", Some("**/.gitignore")),
            (
                "crates/harness-edit",
                Some(
                    "cargo.toml build.rs src/bin/harness-kernel.rs src/bin/harness-kernel/** **/.gitignore",
                ),
            ),
            ("crates/harness-edit/tests", Some("**/.gitignore")),
            ("docs", Some("")),
            ("apps", None),
            ("packages", None),
            ("crates", None),
            (".cache/target", None),
        ] {
            assert_eq!(below(name).as_deref(), rest, "{name}");
        }
    }

    /// An app has its crates at any depth, so `**` stands in the middle of a rule. It fits a folder of every depth, and what comes after it
    /// is still protected there.
    #[test]
    fn a_folder_at_any_depth_of_an_app_says_what_is_protected_below_it() {
        let text = r#"paths = ["apps/**/build.rs", "apps/**/src/bin/kernel.rs", "apps/**/bin/**"]"#;
        let list = Ring0List::parse(text).unwrap();
        for (name, rest) in [
            (
                "apps/desktop/src-tauri",
                "**/build.rs **/src/bin/kernel.rs **/bin/**",
            ),
            ("apps/web", "**/build.rs **/src/bin/kernel.rs **/bin/**"),
            (
                "apps/desktop/crates/deep/er",
                "**/build.rs **/src/bin/kernel.rs **/bin/**",
            ),
            (
                "Apps/web/src",
                "**/build.rs **/src/bin/kernel.rs bin/kernel.rs **/bin/**",
            ),
            ("docs/web/src", ""),
        ] {
            let below = list.below(name).map(|rest| rest.join(" "));
            assert_eq!(below.as_deref(), Some(rest), "{name}");
        }
        assert_eq!(list.below("apps"), None);
        for name in ["apps/desktop/src-tauri", "apps/web/src/pages"] {
            let below = Ring0List::built_in().below(name).unwrap();
            for part in ["cargo.toml", "build.rs", "tauri*.conf.json*"] {
                assert!(below.contains(&format!("**/{part}")), "{name}: {part}");
            }
        }
    }

    /// The list on the disk counts too, and in a foreign project anybody has written it.
    #[test]
    fn a_rule_with_many_stars_says_each_thing_once_for_a_deep_folder() {
        let below = |stars: usize, depth: usize| {
            let text = format!(r#"paths = ["a/{}x"]"#, "**/".repeat(stars));
            let list = Ring0List::parse(&text).unwrap();
            list.below(&format!("a{}", "/b".repeat(depth)))
        };
        assert_eq!(
            below(2, 5),
            Some(vec!["**/**/x".to_owned(), "**/x".to_owned()])
        );
        assert_eq!(below(6, 20).unwrap().len(), 6);
    }

    /// Each checkout above a folder counts, with the list of this program and with its own.
    #[test]
    fn every_list_above_a_folder_says_what_is_protected_below_it() {
        let folder = tempfile::tempdir().unwrap();
        let inner = folder.path().join("apps/shell/copy");
        let place = inner.join("docs/a");
        std::fs::create_dir_all(&place).unwrap();
        for (checkout, list) in [
            (folder.path(), "paths = []"),
            (&inner, "paths = [\"docs/**/kept.md\"]"),
        ] {
            std::fs::create_dir_all(checkout.join("policy")).unwrap();
            std::fs::write(checkout.join(LIST), list).unwrap();
        }
        let below = ring0_patterns(&place).unwrap().below;
        for pattern in ["**/build.rs", "**/kept.md"] {
            assert!(
                below.iter().any(|one| one == pattern),
                "{pattern}: {below:?}"
            );
        }
    }

    #[test]
    fn a_list_that_cannot_be_read_is_refused() {
        let error = Ring0List::parse("paths = 3").unwrap_err();
        assert_eq!(error.code(), Code::RulesInvalid);
        assert!(Ring0List::parse("version = 1").is_err());
    }
}
