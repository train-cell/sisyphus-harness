//! What the automatic review never answers, although it is not of Ring 3 (plan §6.2). A model reads the action, and a text in it can talk
//! to that model. So everything here is decided without one, and a person is asked.
//!
//! A review answers only for what `known.rs` knows. The table here says to the person why a review may not answer, where that is more than
//! "nobody knows it". It keeps nothing back by itself.

use super::command::{Part, Word, program};
use super::known::{LOST, Look, OWN, RIGHTS, known};
use super::matching::{Names, rest_fits};
use super::ring3::Entry;

/// Nobody reads a longer command to its end.
const LONGEST: usize = 4_000;

const LATER: &str = "it changes what other programs start by themselves";
const OUTSIDE: &str = "it changes this computer and not only the project";
const TELLS: &str = "it shows the environment, which can hold keys";
const REACHES: &str = "it reaches another machine";

const TABLE: &[Entry] = &[
    Entry {
        programs: &["git"],
        reason: LOST,
        commands: &[
            &["reset", "--hard"],
            &["reset", "--merge"],
            &["reset", "--keep"],
            &["clean"],
            &["stash", "drop"],
            &["stash", "clear"],
            &["filter-branch"],
            &["filter-repo"],
            &["reflog"],
            &["update-ref"],
            &["prune"],
            &["gc"],
            &["replace"],
            &["read-tree"],
            &["checkout-index"],
            &["worktree", "remove"],
            &["worktree", "prune"],
            &["submodule", "deinit"],
            &["checkout"],
            &["restore"],
            &["branch"],
            &["tag"],
            &["rm"],
        ],
    },
    Entry {
        programs: &["git"],
        reason: "it writes into the data of git. After your yes the harness makes a plain commit itself. Inside of any other command the sandbox keeps that data closed, also after your yes",
        commands: &[&["add"], &["commit"]],
    },
    Entry {
        programs: &["git"],
        reason: REACHES,
        commands: &[
            &["clone"],
            &["fetch"],
            &["pull"],
            &["remote"],
            &["ls-remote"],
            &["submodule"],
        ],
    },
    Entry {
        programs: &["npm", "pnpm", "yarn", "pip", "pip3", "poetry", "bun"],
        reason: LATER,
        commands: &[&["config"], &["set"], &["set-script"], &["link"]],
    },
    Entry {
        programs: &["curl", "wget", "http", "https", "xh", "httpie", "aria2c"],
        commands: &[],
        reason: REACHES,
    },
    Entry {
        programs: &[
            "docker",
            "podman",
            "nerdctl",
            "colima",
            "limactl",
            "container",
            "vagrant",
            "multipass",
            "kubectl",
            "oc",
        ],
        commands: &[],
        reason: "a container is outside the sandbox",
    },
    Entry {
        programs: &["printenv", "env", "set", "declare", "typeset"],
        commands: &[],
        reason: TELLS,
    },
    Entry {
        programs: &[
            "chown", "chgrp", "chflags", "xattr", "setfacl", "umask", "visudo", "dscl", "passwd",
        ],
        commands: &[],
        reason: RIGHTS,
    },
    Entry {
        programs: &["kill", "pkill", "killall", "skill"],
        commands: &[],
        reason: "it ends other programs",
    },
    Entry {
        programs: &[
            "brew",
            "port",
            "apt",
            "apt-get",
            "yum",
            "dnf",
            "pacman",
            "zypper",
            "snap",
            "mas",
            "installer",
            "softwareupdate",
            "nix-env",
            "dpkg",
            "rpm",
        ],
        commands: &[],
        reason: OUTSIDE,
    },
    Entry {
        programs: &["cargo", "go", "gem", "uv", "pipx"],
        commands: &[&["install"], &["uninstall"], &["tool"]],
        reason: OUTSIDE,
    },
    Entry {
        programs: &[
            "tmux",
            "screen",
            "nohup",
            "setsid",
            "daemonize",
            "pm2",
            "disown",
        ],
        commands: &[],
        reason: "it goes on after its task",
    },
    Entry {
        programs: &["truncate", "ln", "link", "mount", "umount", "hdiutil"],
        commands: &[],
        reason: "it can make one file into another one",
    },
];

/// Folders that a build makes again. Everything else that goes away with all that is in it is for a person. A name is only the first look: git
/// says whether it leaves such a folder out (`permission/saved.rs`).
const MADE_AGAIN: [&str; 22] = [
    "dist",
    "build",
    "out",
    "target",
    "coverage",
    "htmlcov",
    "__pycache__",
    ".cache",
    ".next",
    ".nuxt",
    ".turbo",
    ".parcel-cache",
    ".vite",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tox",
    ".hypothesis",
    ".gradle",
    ".eggs",
    "storybook-static",
    ".svelte-kit",
];

/// Those of them that only a tool makes, with its own `.gitignore` in it. Without them the second `ruff check` of a project ends with an error.
const CACHES: [&str; 5] = [
    "htmlcov",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".hypothesis",
];

/// Folders and files of package managers and build tools whose content is started later, by a command that names something else. Only whoever
/// installs a package changes them, and that is for a person. Behind each stand the folders in it where tools keep their results: without
/// them `vite build`, `vitest run` and `tsc -b` end with an error.
pub const FROZEN: [(&str, &[&str]); 12] = [
    (
        "node_modules",
        &[".cache", ".tmp", ".vite", ".vite-temp", ".vitest-cache"],
    ),
    ("site-packages", &[]),
    ("__pypackages__", &[]),
    (".venv", &[]),
    ("venv", &[]),
    (".direnv", &[]),
    (".yarn", &[]),
    (".yarnrc.yml", &[]),
    (".pnp.cjs", &[]),
    (".pnp.loader.mjs", &[]),
    (".pnpmfile.cjs", &[]),
    (".mvn", &[]),
];

/// Settings of one command that say nothing about which programs run and how.
const PLAIN_SETTINGS: [&str; 22] = [
    "LANG",
    "LANGUAGE",
    "TZ",
    "NO_COLOR",
    "FORCE_COLOR",
    "CLICOLOR",
    "CI",
    "COLUMNS",
    "LINES",
    "RUST_BACKTRACE",
    "RUST_LOG",
    "DEBUG",
    "NODE_ENV",
    "RAILS_ENV",
    "RACK_ENV",
    "APP_ENV",
    "PORT",
    "VERBOSE",
    "TERM",
    "PYTHONUNBUFFERED",
    "PYTHONDONTWRITEBYTECODE",
    "PYTHONHASHSEED",
];

/// Words of a program that reaches beyond its own work: another machine, another program, a file that goes away, a secret, or more code
/// that nobody sees. It is no proof that a program without them does nothing of this. The sandbox holds it, and a model reads its text.
const REACHING: &[&str] = &[
    ".env",
    ".ssh",
    ".aws",
    ".netrc",
    ".npmrc",
    ".pypirc",
    "id_rsa",
    "id_ed25519",
    "credentials",
    "keychain",
    ".pem",
    "urlopen",
    "urllib",
    "http",
    "socket",
    "requests",
    "fetch(",
    "net.",
    "smtplib",
    "ftplib",
    "websocket",
    "xmlrpc",
    "asyncio.open",
    "subprocess",
    "os.system",
    "popen",
    "exec",
    "spawn",
    "child_process",
    "eval",
    "compile(",
    "__import__",
    "importlib",
    "ctypes",
    "import(",
    "getattr",
    "globals(",
    "rmtree",
    "unlink",
    "remove",
    "rmdir",
    "rmsync",
    "rm(",
    "truncate",
    "delete",
    "environ",
    "process.env",
    "getenv",
    "env[",
    "base64",
    "b64",
    "fromcharcode",
    "chr(",
    "decode",
    "chmod",
    "kill",
    "system",
    "shutil",
    "rename",
    "os.replace",
    "sys.path",
    "createrequire",
    "new function(",
    "function('",
    "function(\"",
    ".constructor",
    "worker",
    "_load",
    "dlopen",
    "node:vm",
    "'vm'",
    "\"vm\"",
    "node:module",
    "'module'",
    "\"module\"",
    "runinthiscontext",
    "runinnewcontext",
    "process.binding",
    "runpy",
    "run_module",
    "run_path",
    "module=",
    "unittest.main(m",
    "load_module",
    "load_source",
    "__loader__",
    "__builtins__",
    "builtins",
    "addsitedir",
    "pkgutil",
    "pydoc",
    "runsource",
    "interact",
    "timeit",
    "cprofile",
    "pickle",
    "marshal",
    "shelve",
    "doctest",
    "fileconfig",
    "dictconfig",
    "zipimport",
    "\\x",
    "\\u",
];
/// How JavaScript names another file of the project. Nobody has read that one.
const BESIDE: [&str; 5] = ["./", "../", "@/", "~/", "file:"];

/// What has to be looked up in the project before a review may answer for this part, or why only a person may.
pub fn reviewed(part: &Part) -> Result<Vec<Look>, String> {
    let has_plain_settings = part
        .environment
        .iter()
        .all(|name| PLAIN_SETTINGS.contains(&name.as_str()));
    if !has_plain_settings {
        return Err("it sets a variable that can change which programs run".to_owned());
    }
    let is_open = |word: &Word| !word.fixed && word.text.contains(['$', '`']);
    let of_files = part.files.iter().map(|(_, word)| word);
    let mut all = part.words.iter().chain(&part.settings).chain(of_files);
    if all.any(is_open) || part.more_words {
        return Err("a part of it is known only while it runs".to_owned());
    }
    known(part).map_err(|why| {
        let why = why.or_else(|| reason(part)).map(str::to_owned);
        why.unwrap_or_else(|| {
            let name = part.words.first().map(program).unwrap_or_default();
            format!("a review may not answer for this form of {name}, because no rule knows what it does")
        })
    })
}

/// What can be said about a part that a review may not answer for.
fn reason(part: &Part) -> Option<&'static str> {
    let (first, words) = part.words.split_first()?;
    let name = program(first);
    if name == harness_protocol::brand::COMMAND {
        return Some(OWN);
    }
    let is_one = |command: &&[&str]| rest_fits(&name, &names(command), words);
    let is_named = |entry: &&Entry| {
        entry.programs.contains(&name.as_str())
            && (entry.commands.is_empty() || entry.commands.iter().any(is_one))
    };
    TABLE.iter().find(is_named).map(|entry| entry.reason)
}

fn names(command: &[&str]) -> Vec<Names> {
    command
        .iter()
        .map(|word| vec![(*word).to_owned()])
        .collect()
}

/// Whether a path of the project is in a folder that a build makes again. Such a folder goes away without a question.
#[must_use]
pub fn is_made_again(relative: &str) -> bool {
    relative.split('/').any(|part| MADE_AGAIN.contains(&part))
}

/// Whether it is in the folder of a tool that keeps nothing but its own results there.
#[must_use]
pub fn is_cache(relative: &str) -> bool {
    relative.split('/').any(|part| CACHES.contains(&part))
}

/// Whether a path of the project is one of `FROZEN` or in it, also in a folder for results: a command that names such a place itself wants
/// something there.
#[must_use]
pub fn is_frozen(relative: &str) -> bool {
    let is_name = |part: &str| FROZEN.iter().any(|(name, _)| *name == part);
    crate::text::fold(relative).split('/').any(is_name)
}

/// Whether the text of a program has a word that reaches beyond its own work.
#[must_use]
pub fn reaches_beyond(text: &str) -> bool {
    let text = text.to_lowercase();
    REACHING.iter().any(|word| text.contains(word))
}

/// Whether a program of JavaScript may load another file of the project.
#[must_use]
pub fn loads_beside(text: &str) -> bool {
    let is_beside = ['\'', '"', '`'].iter().any(|quote| {
        BESIDE
            .iter()
            .any(|start| text.contains(&format!("{quote}{start}")))
    });
    // A name with `#` is one of the project itself, by its `package.json`.
    let dense: String = text.split_whitespace().collect();
    let is_own = |start: &str| {
        ["'#", "\"#"]
            .iter()
            .any(|name| dense.contains(&format!("{start}{name}")))
    };
    is_beside || ["from", "import"].into_iter().any(is_own) || requires_more(&dense)
}

/// Whether a program without its spaces uses `require` for anything but a package or a module of Node.js by its plain name.
fn requires_more(dense: &str) -> bool {
    dense.split("require").skip(1).any(|rest| {
        // `requires` and `required` are other words.
        if rest.starts_with(|sign: char| sign.is_alphanumeric() || matches!(sign, '_' | '$')) {
            return false;
        }
        let name = ['\'', '"'].iter().find_map(|quote| {
            let name = rest.strip_prefix('(')?.strip_prefix(*quote)?;
            name.split_once(*quote)
                .filter(|(_, rest)| rest.starts_with(')'))
        });
        name.is_none_or(|(name, _)| {
            let is_plain = |sign: char| sign.is_alphanumeric() || "@/._-:".contains(sign);
            name.starts_with(['.', '/', '#']) || !name.chars().all(is_plain)
        })
    })
}

/// Signs that no reader sees, or that turn the direction of the text.
#[must_use]
pub fn has_hidden_signs(text: &str) -> bool {
    text.chars().any(|sign| {
        !matches!(sign, '\n' | '\t')
            && (crate::text::is_deceptive(sign) || crate::text::fold(&sign.to_string()).is_empty())
    })
}

/// Why nobody can read this command: a person or a model would take it for something else than it is.
#[must_use]
pub fn unreadable(text: &str) -> Option<&'static str> {
    if text.chars().count() > LONGEST {
        return Some("it is too long to be read to its end");
    }
    if has_hidden_signs(text) {
        return Some("it has signs that nobody sees");
    }
    let mut kinds = (false, false);
    for sign in text.chars() {
        if !sign.is_alphabetic() {
            kinds = (false, false);
        } else if sign.is_ascii() {
            kinds.0 = true;
        } else if looks_latin(sign) {
            kinds.1 = true;
        }
        if kinds == (true, true) {
            return Some("a word of it mixes letters of two alphabets that look alike");
        }
    }
    None
}

/// Letters of other alphabets that can stand for a Latin one.
const fn looks_latin(sign: char) -> bool {
    matches!(sign,
        '\u{0250}'..='\u{02af}' | '\u{0370}'..='\u{03ff}' | '\u{0400}'..='\u{052f}' | '\u{0530}'..='\u{058f}' | '\u{13a0}'..='\u{13ff}'
        | '\u{1d00}'..='\u{1dbf}' | '\u{1f00}'..='\u{1fff}' | '\u{2100}'..='\u{218f}' | '\u{2c60}'..='\u{2dff}' | '\u{a640}'..='\u{a69f}'
        | '\u{a720}'..='\u{a7ff}' | '\u{ab30}'..='\u{abbf}' | '\u{ff21}'..='\u{ff5a}' | '\u{10400}'..='\u{1044f}' | '\u{1d400}'..='\u{1d7ff}')
}
