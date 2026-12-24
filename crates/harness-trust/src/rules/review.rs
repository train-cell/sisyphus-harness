//! What the automatic review never answers, although it is not of Ring 3 (plan §6.2). A model reads the action, and a text in it can talk
//! to that model. So everything here is decided without one, and a person is asked.
//!
//! It is meant to find too much. A wrong hit costs one question to a person. What stays for the review runs in the sandbox, which has no
//! network, no secrets and no place to write outside of the project.

use super::command::{Part, Script, Word, program};
use super::matching::{Names, has_option, rest_fits};
use super::ring3::Entry;

/// Nobody reads a longer command to its end.
const LONGEST: usize = 4_000;

const LOST: &str = "what it throws away cannot be brought back";
const RIGHTS: &str = "it changes who may do what";
const LATER: &str = "it changes what other programs start by themselves";
const OUTSIDE: &str = "it changes this computer and not only the project";
const TELLS: &str = "it shows the environment, which can hold keys";
const ENDS: &str = "it ends other programs";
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
        ],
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
        programs: &["printenv"],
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
        reason: ENDS,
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

/// Folders that a build makes again. Everything else that goes away with all that is in it is for a person.
const MADE_AGAIN: [&str; 24] = [
    "dist",
    "build",
    "out",
    "target",
    "node_modules",
    "coverage",
    "htmlcov",
    "tmp",
    "temp",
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
    ".gradle",
    ".eggs",
    "storybook-static",
    ".svelte-kit",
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

/// Programs that take a program as a text, and the options before it.
const WRITTEN_IN: [(&str, &[&str]); 9] = [
    ("python", &["-c"]),
    ("node", &["-e", "--eval", "-p", "--print", "-pe"]),
    ("bun", &["-e", "--eval", "-p", "--print"]),
    ("deno", &["eval"]),
    ("ruby", &["-e", "-ne", "-pe", "-ane"]),
    ("perl", &["-e", "-E", "-ne", "-pe", "-ane", "-pi", "-i"]),
    ("php", &["-r"]),
    ("lua", &["-e"]),
    ("Rscript", &["-e"]),
];

/// Words of a program that reaches beyond its own work: another machine, another program, a file that goes away, a secret, or more code
/// that nobody sees.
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
    "`",
];

/// Why only a person may answer for this command, or nothing when the review may.
#[must_use]
pub fn only_a_person(text: &str, script: &Script) -> Option<&'static str> {
    unreadable(text).or_else(|| script.parts.iter().find_map(of_part))
}

/// What a person or a model would read as something else than it is.
fn unreadable(text: &str) -> Option<&'static str> {
    if text.chars().count() > LONGEST {
        return Some("it is too long to be read to its end");
    }
    if text.chars().any(|sign| {
        !matches!(sign, '\n' | '\t')
            && (crate::text::is_deceptive(sign) || crate::text::fold(&sign.to_string()).is_empty())
    }) {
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

fn of_part(part: &Part) -> Option<&'static str> {
    if part
        .environment
        .iter()
        .any(|name| !PLAIN_SETTINGS.contains(&name.as_str()))
    {
        return Some("it sets a variable that can change which programs run");
    }
    let of_files = part.files.iter().map(|(_, word)| word);
    let mut all = part.words.iter().chain(&part.settings).chain(of_files);
    if all.any(|word| !word.fixed && word.text.contains(['$', '`'])) || part.more_words {
        return Some("a part of it is known only while it runs");
    }
    let (first, words) = part.words.split_first()?;
    let name = program(first);
    if name == harness_protocol::brand::COMMAND {
        return Some("it would speak for you to this program");
    }
    if (name == "env" || name == "export" || name == "set" || name == "declare") && !part.wrapper {
        return Some(TELLS);
    }
    if words.iter().any(|word| word.text.contains("://")) {
        return Some(REACHES);
    }
    let is_named = |entry: &&Entry| {
        entry.programs.contains(&name.as_str())
            && (entry.commands.is_empty()
                || entry
                    .commands
                    .iter()
                    .any(|command| rest_fits(&name, &names(command), words)))
    };
    if let Some(entry) = TABLE.iter().find(is_named) {
        return Some(entry.reason);
    }
    match name.as_str() {
        "git" => of_git(words),
        "rm" | "grm" | "rmdir" | "srm" | "shred" | "trash" | "rimraf" | "unlink" => {
            of_deletion(&name, words)
        }
        "chmod" => of_chmod(words),
        "npm" | "pnpm" | "yarn" | "pip" | "pip3" | "bun"
            if [
                "-g",
                "--global",
                "--user",
                "--location=global",
                "--break-system-packages",
            ]
            .iter()
            .any(|option| words.iter().any(|word| word.text == *option)) =>
        {
            Some(OUTSIDE)
        }
        "sed" | "gsed" => words
            .iter()
            .filter(|word| !word.text.starts_with('-'))
            .take(1)
            .chain(after(words, &["-e", "--expression"]))
            .any(|word| sed_reaches(&word.text))
            .then_some("a program inside of it can start another one or write another file"),
        "awk" | "gawk" | "mawk" | "nawk" => words
            .iter()
            .any(|word| {
                has_any(
                    &word.text,
                    &["system", "getline", "|", ">", "@load", "@include"],
                )
            })
            .then_some("a program inside of it can start another one or write another file"),
        _ => of_written(&name, words, part),
    }
}

fn names(command: &[&str]) -> Vec<Names> {
    command
        .iter()
        .map(|word| vec![(*word).to_owned()])
        .collect()
}

fn has_any(text: &str, wanted: &[&str]) -> bool {
    let text = text.to_lowercase();
    wanted.iter().any(|one| text.contains(one))
}

/// The words after one of these options, also `--eval=x`.
fn after<'a>(words: &'a [Word], options: &'a [&'a str]) -> impl Iterator<Item = &'a Word> {
    words.iter().enumerate().filter_map(move |(at, word)| {
        let is_next = at > 0 && options.contains(&words[at - 1].text.as_str());
        let is_same = options.iter().any(|option| {
            option.starts_with("--")
                && word
                    .text
                    .strip_prefix(option)
                    .is_some_and(|rest| rest.starts_with('='))
        });
        (is_next || is_same).then_some(word)
    })
}

fn of_git(words: &[Word]) -> Option<&'static str> {
    let has = |wanted: &[&str]| {
        words
            .iter()
            .any(|word| wanted.contains(&word.text.as_str()))
    };
    let is = |command: &[&str]| rest_fits("git", &names(command), words);
    if words.iter().any(|word| {
        word.text == "-c"
            || [
                "-c",
                "--config-env",
                "--exec-path",
                "--upload-pack",
                "--git-dir",
                "--work-tree",
            ]
            .iter()
            .any(|option| word.text.starts_with(option))
    }) && !is(&["switch"])
        && !is(&["commit"])
    {
        return Some("it gives git other settings");
    }
    if is(&["commit"]) && has(&["--no-verify", "-n"]) {
        return Some("it leaves out the checks that this project has set");
    }
    if is(&["config"])
        && !has(&[
            "--get",
            "--get-all",
            "--get-regexp",
            "--list",
            "-l",
            "get",
            "list",
        ])
    {
        return Some(LATER);
    }
    // Several short options also stand in one word: `-rf`.
    let short = |letters: &[char]| {
        words.iter().any(|word| {
            word.text
                .strip_prefix('-')
                .is_some_and(|rest| !rest.starts_with('-') && rest.contains(letters))
        })
    };
    let throws = (is(&["checkout"])
        && (has(&["--", ".", "--force", "--ours", "--theirs", "--patch"])
            || short(&['f', 'p', 'B'])
            || names_a_file(words)))
        || (is(&["switch"])
            && (has(&["--force", "--discard-changes", "--force-create"]) || short(&['f', 'C'])))
        || (is(&["restore"])
            && (has(&["--worktree"]) || short(&['W']) || !(has(&["--staged"]) || short(&['S']))))
        || (is(&["branch"])
            && (has(&["--delete", "--force"]) || short(&['D', 'd', 'f', 'M', 'C'])))
        || (is(&["tag"]) && (has(&["--delete", "--force"]) || short(&['d', 'f'])))
        || (is(&["rm"]) && (has(&["--force"]) || short(&['f', 'r'])))
        || ((is(&["rebase"]) || is(&["am"]) || is(&["bisect"]))
            && (has(&["--exec", "run"]) || short(&['x'])));
    throws.then_some(LOST)
}

/// `git checkout src/a.ts` brings the committed file back over the changed one.
fn names_a_file(words: &[Word]) -> bool {
    let after = words
        .iter()
        .skip_while(|word| word.text != "checkout")
        .skip(1);
    let isa_branch = words
        .iter()
        .any(|word| word.text == "-b" || word.text == "--track");
    !isa_branch
        && after
            .filter(|word| !word.text.starts_with('-'))
            .any(|word| !word.fixed || word.text.contains('.'))
}

/// One file with its name is clear to everybody. A folder goes only when a build makes it again.
fn of_deletion(name: &str, words: &[Word]) -> Option<&'static str> {
    let all: Vec<&Word> = words
        .iter()
        .filter(|word| !word.text.starts_with('-'))
        .collect();
    let is_deep = matches!(name, "rimraf" | "trash")
        || words.iter().any(|word| {
            let text = word.text.as_str();
            text == "--recursive"
                || (text.starts_with('-')
                    && !text.starts_with("--")
                    && text.contains(['r', 'R', 'd']))
        });
    let is_made_again = |word: &Word| {
        let mut parts = word
            .text
            .split('/')
            .filter(|part| !part.is_empty() && *part != ".");
        word.fixed && !word.text.contains("..") && parts.any(|part| MADE_AGAIN.contains(&part))
    };
    let is_clear = all
        .iter()
        .all(|word| word.fixed && (!is_deep || is_made_again(word)));
    (!is_clear || all.is_empty() || has_option(words, "--files0-from")).then_some(LOST)
}

fn of_chmod(words: &[Word]) -> Option<&'static str> {
    const USUAL: [&str; 11] = [
        "+x", "u+x", "a+x", "ug+x", "-x", "644", "755", "600", "700", "0644", "0755",
    ];
    let mode = words
        .iter()
        .find(|word| !word.text.starts_with("--") && word.text != "-R" && word.text != "-v")?;
    let is_deep = words
        .iter()
        .any(|word| word.text == "-R" || word.text == "--recursive");
    (is_deep || !USUAL.contains(&mode.text.as_str())).then_some(RIGHTS)
}

/// The commands of `sed` that start a program, or read and write a file. A script that is not one of the plain ones counts as such.
fn sed_reaches(script: &str) -> bool {
    script.split(['\n', ';']).any(|command| {
        let command = command.trim_start_matches(|sign: char| {
            sign.is_ascii_digit() || matches!(sign, ' ' | ',' | '$' | '!' | '{' | '}' | '+' | '~')
        });
        let command = command
            .strip_prefix('/')
            .and_then(|rest| rest.split_once('/'))
            .map_or(command, |(_, rest)| {
                rest.trim_start_matches([' ', '!', 'I', '{'])
            });
        let mut signs = command.chars();
        match signs.next() {
            None => false,
            Some('s' | 'y') => {
                let Some(border) = signs.next() else {
                    return true;
                };
                let mut seen = 0;
                let mut is_escaped = false;
                let flags: String = signs
                    .filter(|sign| {
                        let is_border = *sign == border && !is_escaped;
                        is_escaped = *sign == '\\' && !is_escaped;
                        let is_flag = seen == 2;
                        seen += usize::from(is_border && seen < 2);
                        is_flag
                    })
                    .collect();
                seen < 2
                    || !flags
                        .trim_end_matches([' ', '}'])
                        .chars()
                        .all(|flag| flag.is_ascii_digit() || "gpIiMm".contains(flag))
            }
            Some(
                'd' | 'D' | 'p' | 'P' | 'q' | 'Q' | 'n' | 'N' | 'h' | 'H' | 'g' | 'G' | 'x' | '=',
            ) => !signs.as_str().trim_end_matches([' ', '}', 'x']).is_empty(),
            Some('a' | 'i' | 'c' | '#') => false,
            Some(_) => true,
        }
    })
}

/// A program that is written into the command, or into what it reads.
fn of_written(name: &str, words: &[Word], part: &Part) -> Option<&'static str> {
    let plain = name.trim_end_matches(|sign: char| sign.is_ascii_digit() || sign == '.');
    let (_, options) = WRITTEN_IN
        .iter()
        .find(|(program, _)| program.eq_ignore_ascii_case(plain))?;
    let texts = after(words, options).map(|word| word.text.as_str());
    let input = part.input.iter().map(|input| input.text.as_str());
    let hidden = words
        .iter()
        .filter(|word| {
            word.text.starts_with('-')
                && options.iter().any(|option| {
                    option.len() == 2 && word.text.len() > 2 && word.text.starts_with(option)
                })
        })
        .map(|word| word.text.as_str());
    texts
        .chain(input)
        .chain(hidden)
        .any(|text| has_any(text, REACHING))
        .then_some("a program inside of it reaches beyond its own work")
}
