//! The arguments of `bwrap` on Linux. Nothing is there but what they name.

use super::folder::PrivateFolder;
use super::pattern::closed_in;
use super::plan::{Plan, refuse};
use crate::error::Result;
use std::path::{Path, PathBuf};

/// Programs and libraries of the system, bound when they exist. Of `/etc` only what a program needs to start and to check a
/// certificate.
const SYSTEM: [&str; 14] = [
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib32",
    "/lib64",
    "/etc/alternatives",
    "/etc/ld.so.cache",
    "/etc/ld.so.conf",
    "/etc/ld.so.conf.d",
    "/etc/localtime",
    "/etc/ssl/certs",
    "/etc/ssl/openssl.cnf",
    "/etc/nsswitch.conf",
];

fn text(path: &Path) -> Result<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| refuse("a path of the sandbox cannot be read"))
}

/// Everything between `bwrap` and `--seccomp`. A later bind lies over an earlier one, so the order is: the system, what may
/// be read, what may be changed, what is protected in it, and last what is hidden.
pub fn arguments(plan: &Plan, folder: &PrivateFolder) -> Result<Vec<String>> {
    // Every namespace is new: processes, network, users, messages between processes, host name, control groups.
    let mut found: Vec<String> = [
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--hostname",
        "sandbox",
    ]
    .map(str::to_owned)
    .to_vec();
    let mut bind = |how: &str, path: &Path| -> Result<()> {
        found.extend([how.to_owned(), text(path)?, text(path)?]);
        Ok(())
    };
    for path in SYSTEM {
        bind("--ro-bind-try", Path::new(path))?;
    }
    drop(bind);
    found.extend(["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"].map(str::to_owned));
    let mut bind = |how: &str, path: &Path| -> Result<()> {
        found.extend([how.to_owned(), text(path)?, text(path)?]);
        Ok(())
    };
    for path in plan.tools.iter().chain(&plan.project) {
        bind("--ro-bind", path)?;
    }
    // What git makes later, like `packed-refs`, a command that runs already does not see here.
    for path in &plan.git {
        bind("--ro-bind-try", path)?;
    }
    // Nothing can be bound over a name that is not there yet, so a new file of the scope stays closed for commands here.
    for path in plan.writable.iter().filter(|path| path.exists()) {
        bind("--bind", path)?;
    }
    bind("--bind", folder.inside())?;
    let folders = |places: &[PathBuf]| {
        places
            .iter()
            .filter(|path| path.is_dir())
            .cloned()
            .collect::<Vec<_>>()
    };
    let writable = folders(&plan.writable);
    for root in &writable {
        bind("--ro-bind-try", &root.join(".git"))?;
    }
    for path in &plan.protected {
        bind("--ro-bind-try", path)?;
    }
    if !plan.frozen.is_empty() {
        for root in &writable {
            for path in closed_in(root, &plan.frozen)
                .ok_or_else(|| refuse("the project is too large to be searched"))?
            {
                // A bind holds what a link leads to, and the link itself could be led to something else.
                if path.is_symlink() {
                    return Err(refuse(
                        "a folder of packages is a link, and nothing holds it here",
                    ));
                }
                bind("--ro-bind-try", &path)?;
                // Through a link such a bind would open a folder outside of the project.
                let is_folder = |open: &PathBuf| open.is_dir() && !open.is_symlink();
                for open in plan.open_in(&path).into_iter().filter(is_folder) {
                    bind("--bind", &open)?;
                }
            }
        }
    }
    if !plan.ring0.is_empty() {
        let patterns: Vec<(String, Vec<String>)> = plan
            .ring0
            .iter()
            .map(|pattern| (ring0_form(pattern), Vec::new()))
            .collect();
        for root in &writable {
            for path in closed_in(root, &patterns)
                .ok_or_else(|| refuse("the project is too large to be searched"))?
            {
                bind("--ro-bind", &path)?;
            }
        }
    }
    // What is there. A new one comes only with a folder that is moved or under a new name, and `Kept::put_aside` finds it afterwards.
    for path in plan.kept.places() {
        bind("--ro-bind-try", path)?;
    }
    let mut hidden = plan.hidden.clone();
    hidden.extend(plan.keys.iter().cloned());
    if !plan.unreadable.is_empty() {
        for root in folders(&plan.project).iter().chain(&writable) {
            let names = closed_in(root, &plan.unreadable)
                .ok_or_else(|| refuse("the project is too large to be searched"))?;
            hidden.extend(names);
        }
    }
    hidden.sort();
    hidden.dedup();
    for path in hidden
        .iter()
        .filter(|path| plan.opened().any(|root| path.starts_with(root)))
    {
        if path.is_dir() {
            found.extend([
                "--perms".to_owned(),
                "0000".to_owned(),
                "--tmpfs".to_owned(),
                text(path)?,
            ]);
            found.extend(["--remount-ro".to_owned(), text(path)?]);
        } else if path.exists() {
            found.extend(["--ro-bind".to_owned(), "/dev/null".to_owned(), text(path)?]);
        }
    }
    found.extend(["--chdir".to_owned(), text(&plan.folder)?]);
    Ok(found)
}

/// A pattern of the Ring 0 list for a walk: the folder itself is found, so its content needs no line of its own.
fn ring0_form(pattern: &str) -> String {
    format!(
        "**/{}",
        pattern.trim_start_matches("**/").trim_end_matches("/**")
    )
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use crate::sandbox::SandboxSpec;
    use std::fs;

    fn case(change: impl FnOnce(&mut SandboxSpec)) -> (Vec<String>, PathBuf, PathBuf) {
        let temporary = tempfile::tempdir().unwrap();
        let base = temporary.path().canonicalize().unwrap();
        let project = base.join("έργο");
        for name in [
            ".git/hooks",
            "tests",
            "sealed",
            ".ssh",
            "crates/harness-trust/src",
            "crates/other",
        ] {
            fs::create_dir_all(project.join(name)).unwrap();
        }
        for name in [".env", ".ssh/config", "answers.txt"] {
            fs::write(project.join(name), "x").unwrap();
        }
        let mut spec = SandboxSpec::new(vec!["true".to_owned()], &project);
        spec.writable = vec![project.clone()];
        change(&mut spec);
        let folder = PrivateFolder::new().unwrap();
        let plan = Plan::new(&spec, &[]).unwrap();
        let found = arguments(&plan, &folder).unwrap();
        (found, project, folder.inside().to_path_buf())
    }

    /// The place of a run of words in the list. A later bind wins, so the order matters.
    fn at(list: &[String], words: &[&str]) -> usize {
        let found = list
            .windows(words.len())
            .position(|part| part.iter().map(String::as_str).eq(words.iter().copied()));
        found.unwrap_or_else(|| panic!("{words:?} is not in {list:?}"))
    }

    /// Appendix B, "Linux". The list is compared as a whole, so nothing can be in it that nobody expects.
    #[test]
    fn the_arguments_are_exactly_those_of_the_plan() {
        let (found, project, inside) = case(|_| {});
        let (project, inside) = (project.to_str().unwrap(), inside.to_str().unwrap());
        let mut expected = vec![
            "--unshare-all",
            "--die-with-parent",
            "--new-session",
            "--cap-drop",
            "ALL",
            "--hostname",
            "sandbox",
        ];
        for path in SYSTEM {
            expected.extend(["--ro-bind-try", path, path]);
        }
        let git = format!("{project}/.git");
        expected.extend(["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"]);
        expected.extend([
            "--ro-bind",
            project,
            project,
            "--bind",
            project,
            project,
            "--bind",
            inside,
            inside,
        ]);
        expected.extend(["--ro-bind-try", &git, &git, "--chdir", project]);
        assert_eq!(found, expected);
        // `--unshare-all` takes the network away, and no argument gives it back.
        assert!(!found.iter().any(|word| word.starts_with("--share")));
        assert!(
            !SYSTEM
                .iter()
                .any(|path| ["/", "/etc", "/home", "/root", "/run", "/var", "/tmp"].contains(path))
        );
    }

    #[test]
    fn what_is_protected_or_hidden_lies_over_what_is_open() {
        let (found, project, _) = case(|spec| {
            spec.protected = vec![spec.folder.join("tests")];
            spec.hidden = vec![spec.folder.join("sealed"), spec.folder.join("answers.txt")];
            spec.unreadable = vec![
                ("**/.env".to_owned(), vec![]),
                ("**/.ssh/**".to_owned(), vec![]),
            ];
        });
        let name = |name: &str| project.join(name).to_str().unwrap().to_owned();
        let whole = project.to_str().unwrap();
        let open = at(&found, &["--bind", whole, whole]);
        let protected = at(&found, &["--ro-bind-try", &name("tests"), &name("tests")]);
        assert!(open < protected);
        for file in ["answers.txt", ".env", ".ssh/config"] {
            assert!(
                protected < at(&found, &["--ro-bind", "/dev/null", &name(file)]),
                "{file}"
            );
        }
        let sealed = at(&found, &["--perms", "0000", "--tmpfs", &name("sealed")]);
        assert!(protected < sealed && sealed < at(&found, &["--remount-ro", &name("sealed")]));
    }

    /// A folder that is kept as a whole is one bind, so no new file comes into it.
    #[test]
    fn what_no_command_may_change_lies_under_a_read_only_bind() {
        let (found, project, _) = case(|spec| {
            for name in [
                ".husky/_/a",
                "CLAUDE.md",
                "node_modules/a/CLAUDE.md",
                ".github/workflows/a.yml",
                ".github/README.md",
            ] {
                let path = spec.folder.join(name);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "x").unwrap();
            }
            std::os::unix::fs::symlink("crates/a.md", spec.folder.join("AGENTS.md")).unwrap();
            fs::write(spec.folder.join("crates/a.md"), "x").unwrap();
            let packages = vec!["**/node_modules/**".to_owned()];
            spec.unwritable = [
                "**/CLAUDE.md",
                "**/AGENTS.md",
                "**/.husky/**",
                "**/.github/workflows/**",
            ]
            .map(|pattern| (pattern.to_owned(), packages.clone()))
            .to_vec();
        });
        let whole = project.to_str().unwrap();
        let open = at(&found, &["--bind", whole, whole]);
        let below = |part: &[String]| part[0] == "--ro-bind-try" && part[1].starts_with(whole);
        let mut kept: Vec<&str> = found
            .windows(3)
            .filter(|part| below(part))
            .map(|part| part[1].strip_prefix(whole).unwrap())
            .collect();
        kept.sort_unstable();
        // The link is not bound: what it leads to is.
        assert_eq!(
            kept,
            [
                "/.git",
                "/.github/workflows",
                "/.husky",
                "/CLAUDE.md",
                "/crates/a.md"
            ]
        );
        for name in kept {
            let place = format!("{whole}{name}");
            assert!(open < at(&found, &["--ro-bind-try", &place, &place]));
        }
    }

    /// The plan for the yes of a review: what git does not have, and the folders of packages without those for results.
    #[test]
    fn what_a_review_may_not_touch_lies_over_what_is_open() {
        let (found, project, _) = case(|spec| {
            for name in ["node_modules/.cache/a", "a/node_modules/b/c.js", "νέο.md"] {
                let path = spec.folder.join(name);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "x").unwrap();
            }
            // Through this one a command would write in the home of the person.
            std::os::unix::fs::symlink("/usr", spec.folder.join("node_modules/.vite")).unwrap();
            spec.unsaved = vec![
                spec.folder.join("νέο.md"),
                spec.folder.with_file_name("other"),
            ];
            spec.frozen = vec![("node_modules", &[".cache", ".vite"]), (".venv", &[])];
        });
        let name = |name: &str| project.join(name).to_str().unwrap().to_owned();
        let whole = project.to_str().unwrap();
        let open = at(&found, &["--bind", whole, whole]);
        for kept in ["νέο.md", "node_modules", "a/node_modules"] {
            let place = at(&found, &["--ro-bind-try", &name(kept), &name(kept)]);
            assert!(open < place, "{kept}");
        }
        let packages = at(&found, &["--ro-bind-try", &name("node_modules")]);
        let results = name("node_modules/.cache");
        assert!(packages < at(&found, &["--bind", &results, &results]));
        let is_wrong = |word: &String| {
            [".vite", "other", ".venv"]
                .iter()
                .any(|one| word.contains(one))
        };
        assert!(!found.iter().any(is_wrong), "{found:?}");
    }

    #[test]
    fn a_checkout_of_this_product_keeps_its_ring_0() {
        let (found, project, _) = case(|spec| {
            fs::write(spec.folder.join("crates/harness-trust/Cargo.toml"), "x").unwrap();
        });
        let (whole, trust) = (
            project.to_str().unwrap(),
            project.join("crates/harness-trust"),
        );
        let trust = trust.to_str().unwrap();
        assert!(at(&found, &["--bind", whole, whole]) < at(&found, &["--ro-bind", trust, trust]));
        assert!(!found.contains(&project.join("crates/other").to_str().unwrap().to_owned()));
    }

    /// A scope can name one file, or a file that is not there yet.
    #[test]
    fn a_scope_of_single_files_is_bound_file_by_file() {
        let (found, project, inside) = case(|spec| {
            fs::write(spec.folder.join("README.md"), "x").unwrap();
            fs::hard_link(
                spec.folder.join("README.md"),
                spec.folder.join("crates/two.md"),
            )
            .unwrap();
            fs::write(spec.folder.join("crates/b.md"), "x").unwrap();
            spec.writable = ["README.md", "crates/b.md", "new.md"]
                .map(|name| spec.folder.join(name))
                .to_vec();
            spec.unreadable = vec![("**/.env".to_owned(), vec![])];
        });
        let name = |name: &str| project.join(name).to_str().unwrap().to_owned();
        let after = |how: &str| {
            let pairs = found
                .windows(3)
                .filter(|part| part[0] == how && part[1] == part[2]);
            pairs
                .map(|part| part[1].clone())
                .filter(|path| path.starts_with(project.to_str().unwrap()))
                .collect::<Vec<_>>()
        };
        let whole = project.to_str().unwrap().to_owned();
        assert_eq!(after("--bind"), [name("README.md"), name("crates/b.md")]);
        assert_eq!(after("--ro-bind"), [whole]);
        // This file has another name that is not in the scope, so it is closed again.
        assert_eq!(after("--ro-bind-try"), [name("README.md")]);
        at(&found, &["--ro-bind", "/dev/null", &name(".env")]);
        at(&found, &["--bind", inside.to_str().unwrap()]);
    }
}
