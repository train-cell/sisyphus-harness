//! Commands of Ring 3 (plan §6.1): credentials, messages, `git push`, publishing, `sudo`, model weights, whole disks. Only a
//! person starts them, so no rule can allow them. Deleting files is judged by the place, in the permission check.

use super::command::{Part, Word, program};
use super::matching::{Names, has_option, rest_fits};

pub(super) struct Entry {
    pub programs: &'static [&'static str],
    /// Subcommands that make it Ring 3. None means always.
    pub commands: &'static [&'static [&'static str]],
    pub reason: &'static str,
}

const ADMIN: &str = "it acts with the rights of an administrator";
const PUSH: &str = "it sends work to another place";
const PUBLISH: &str = "it publishes or manages a published package";
const DEPLOY: &str = "it changes something that runs elsewhere";
const MESSAGE: &str = "it sends a message";
const REMOTE: &str = "it reaches another machine";
const SECRET: &str = "it uses stored credentials";
const MODEL: &str = "it changes or sends model files";
const DISK: &str = "it can erase a whole disk";
const SERVICE: &str = "it changes what the system runs by itself";

/// Programs that delete the files in their arguments.
pub const DELETERS: [&str; 8] = [
    "rm", "grm", "rmdir", "unlink", "shred", "srm", "trash", "rimraf",
];
pub(super) const TABLE: &[Entry] = &[
    Entry {
        programs: &["sudo", "doas", "su", "pkexec", "runas"],
        commands: &[],
        reason: ADMIN,
    },
    Entry {
        programs: &["git"],
        reason: PUSH,
        commands: &[
            &["push"],
            &["send-email"],
            &["send-pack"],
            &["http-push"],
            &["svn", "dcommit"],
            &["p4", "submit"],
            &["lfs", "push"],
            &["subtree", "push"],
            &["annex", "sync"],
        ],
    },
    Entry {
        programs: &["git"],
        reason: SECRET,
        commands: &[
            &["credential"],
            &["credential-osxkeychain"],
            &["credential-store"],
            &["credential-cache"],
            &["credential-manager"],
        ],
    },
    Entry {
        programs: &["hg", "jj", "svn"],
        reason: PUSH,
        commands: &[&["push"], &["git", "push"], &["commit"]],
    },
    Entry {
        programs: &["npm", "pnpm", "yarn", "bun"],
        reason: PUBLISH,
        commands: &[
            &["publish"],
            &["unpublish"],
            &["deprecate"],
            &["dist-tag"],
            &["owner"],
            &["access"],
            &["token"],
            &["login"],
            &["adduser"],
            &["logout"],
            &["npm", "publish"],
            &["npm", "login"],
            &["changeset", "publish"],
        ],
    },
    Entry {
        programs: &["cargo"],
        reason: PUBLISH,
        commands: &[&["publish"], &["yank"], &["owner"], &["login"], &["logout"]],
    },
    Entry {
        programs: &[
            "uv", "poetry", "flit", "hatch", "pdm", "vsce", "ovsx", "gradle", "gradlew",
        ],
        reason: PUBLISH,
        commands: &[&["publish"]],
    },
    Entry {
        programs: &["twine"],
        commands: &[],
        reason: PUBLISH,
    },
    Entry {
        programs: &["gem"],
        reason: PUBLISH,
        commands: &[&["push"], &["yank"], &["signin"], &["owner"]],
    },
    Entry {
        programs: &["pod"],
        reason: PUBLISH,
        commands: &[&["trunk"]],
    },
    Entry {
        programs: &["mvn"],
        reason: PUBLISH,
        commands: &[&["deploy"]],
    },
    Entry {
        programs: &["docker", "podman", "nerdctl"],
        reason: PUBLISH,
        commands: &[
            &["push"],
            &["login"],
            &["logout"],
            &["image", "push"],
            &["compose", "push"],
            &["manifest", "push"],
        ],
    },
    Entry {
        programs: &["fly", "flyctl", "netlify", "firebase", "wrangler"],
        reason: DEPLOY,
        commands: &[
            &["deploy"],
            &["publish"],
            &["secrets"],
            &["secret"],
            &["auth"],
            &["login"],
        ],
    },
    Entry {
        programs: &["vercel", "heroku", "aws", "gcloud", "az", "doctl", "gsutil"],
        commands: &[],
        reason: DEPLOY,
    },
    Entry {
        programs: &["terraform", "tofu"],
        reason: DEPLOY,
        commands: &[&["apply"], &["destroy"], &["import"], &["login"]],
    },
    Entry {
        programs: &["pulumi"],
        reason: DEPLOY,
        commands: &[&["up"], &["destroy"], &["login"]],
    },
    Entry {
        programs: &["kubectl", "oc"],
        reason: DEPLOY,
        commands: &[
            &["apply"],
            &["create"],
            &["delete"],
            &["replace"],
            &["patch"],
            &["edit"],
            &["scale"],
            &["rollout"],
            &["exec"],
            &["drain"],
            &["cp"],
            &["run"],
            &["set"],
        ],
    },
    Entry {
        programs: &["kubectl", "oc"],
        reason: SECRET,
        commands: &[&["get", "secret"], &["get", "secrets"], &["config", "view"]],
    },
    Entry {
        programs: &["helm"],
        reason: DEPLOY,
        commands: &[
            &["install"],
            &["upgrade"],
            &["uninstall"],
            &["push"],
            &["rollback"],
            &["registry"],
        ],
    },
    Entry {
        programs: &[
            "mail",
            "mailx",
            "mutt",
            "neomutt",
            "sendmail",
            "msmtp",
            "ssmtp",
            "swaks",
            "signal-cli",
            "telegram-send",
            "osascript",
        ],
        commands: &[],
        reason: MESSAGE,
    },
    Entry {
        programs: &[
            "ssh", "scp", "sftp", "ftp", "lftp", "telnet", "nc", "ncat", "netcat", "socat", "mosh",
            "rclone", "croc",
        ],
        commands: &[],
        reason: REMOTE,
    },
    Entry {
        programs: &[
            "security",
            "secret-tool",
            "pass",
            "gopass",
            "op",
            "bw",
            "lpass",
            "vault",
            "ssh-add",
            "keychain",
        ],
        commands: &[],
        reason: SECRET,
    },
    Entry {
        programs: &["gpg", "gpg2"],
        reason: SECRET,
        commands: &[
            &["--export-secret-keys"],
            &["--export-secret-subkeys"],
            &["--delete-secret-keys"],
        ],
    },
    Entry {
        programs: &["ollama"],
        reason: MODEL,
        commands: &[&["push"], &["rm"], &["create"], &["cp"]],
    },
    Entry {
        programs: &["hf", "huggingface-cli"],
        reason: MODEL,
        commands: &[
            &["upload"],
            &["upload-large-folder"],
            &["delete-cache"],
            &["cache"],
            &["repo"],
            &["repo-files"],
            &["login"],
            &["auth"],
        ],
    },
    Entry {
        programs: &[
            "mkfs", "fdisk", "gdisk", "sgdisk", "parted", "wipefs", "gpt", "asr",
        ],
        commands: &[],
        reason: DISK,
    },
    Entry {
        programs: &["launchctl", "systemctl", "crontab", "at", "batch"],
        commands: &[],
        reason: SERVICE,
    },
];
/// What `gh` and its relatives may do without a person: look.
const FORGE_READS: &[&[&str]] = &[
    &["pr", "view"],
    &["pr", "list"],
    &["pr", "diff"],
    &["pr", "status"],
    &["pr", "checks"],
    &["mr", "view"],
    &["mr", "list"],
    &["mr", "diff"],
    &["issue", "view"],
    &["issue", "list"],
    &["issue", "status"],
    &["repo", "view"],
    &["repo", "list"],
    &["release", "view"],
    &["release", "list"],
    &["run", "view"],
    &["run", "list"],
    &["run", "watch"],
    &["workflow", "view"],
    &["workflow", "list"],
    &["search"],
    &["status"],
    &["help"],
    &["version"],
];

/// Programs that `ring3_reason` judges by more than a subcommand.
pub(super) fn special(name: &str) -> bool {
    matches!(
        name,
        "gh" | "glab"
            | "hub"
            | "curl"
            | "wget"
            | "http"
            | "https"
            | "xh"
            | "httpie"
            | "rsync"
            | "diskutil"
            | "dd"
    ) || name.starts_with("mkfs.")
        || name.starts_with("newfs_")
}

/// Words as a command of their own.
pub(super) fn part_of(words: &[Word]) -> Part {
    Part {
        words: words.to_vec(),
        ..Part::default()
    }
}

/// True when a subcommand of a program stands at this place, with or without dashes before it. `git stash push` keeps
/// changes on this machine.
pub(super) fn rest_fits_at(name: &str, command: &[&str], words: &[Word], at: usize) -> bool {
    let Some((first, rest)) = command.split_first() else {
        return false;
    };
    let text = words[at].text.as_str();
    let is_stash = *first == "push" && at > 0 && words[at - 1].text == "stash";
    (text == *first || text.trim_start_matches('-') == *first)
        && !is_stash
        && rest_fits(name, &names(rest), &words[at + 1..])
}

fn names(command: &[&str]) -> Vec<Names> {
    command
        .iter()
        .map(|word| vec![(*word).to_owned()])
        .collect()
}

/// Why only a person may start this command, or nothing when that is not so.
#[must_use]
pub fn ring3_reason(part: &Part) -> Option<&'static str> {
    let (first, words) = part.words.split_first()?;
    let name = program(first);
    if let Some(entry) = TABLE.iter().find(|entry| {
        entry.programs.contains(&name.as_str())
            && (entry.commands.is_empty()
                || entry
                    .commands
                    .iter()
                    .any(|command| rest_fits(&name, &names(command), words))
                || hides_its_command(part, words))
    }) {
        return Some(entry.reason);
    }
    match name.as_str() {
        "gh" | "glab" | "hub"
            if !FORGE_READS
                .iter()
                .any(|read| rest_fits(&name, &names(read), words)) =>
        {
            Some(PUSH)
        }
        "curl" | "wget" if uploads(words) => Some(PUSH),
        "http" | "https" | "xh" | "httpie" if sends(words) => Some(PUSH),
        "git"
            if words
                .iter()
                .any(|word| word.text.to_lowercase().starts_with("alias.")) =>
        {
            Some("it gives a command of git another name")
        }
        "rsync" if words.iter().any(is_remote) => Some(REMOTE),
        "diskutil"
            if !["list", "info", "activity"]
                .iter()
                .any(|read| rest_fits(&name, &names(&[read]), words)) =>
        {
            Some(DISK)
        }
        "dd" if words.iter().any(|word| {
            word.text.starts_with("of=/dev/") && !word.text.starts_with("of=/dev/null")
        }) =>
        {
            Some(DISK)
        }
        other if other.starts_with("mkfs.") || other.starts_with("newfs_") => Some(DISK),
        _ => None,
    }
}

/// The subcommand comes from a variable or from the input, so it can be any of them.
fn hides_its_command(part: &Part, words: &[Word]) -> bool {
    match words.iter().find(|word| !word.text.starts_with('-')) {
        Some(word) => !word.fixed,
        None => part.more_words,
    }
}

/// `http` and its relatives send a body when a method says so or when an item like `a=b`, `a:=1` or `@file` follows.
fn sends(words: &[Word]) -> bool {
    words.iter().any(|word| {
        let text = word.text.as_str();
        !word.fixed
            || matches!(
                text.to_ascii_uppercase().as_str(),
                "POST" | "PUT" | "PATCH" | "DELETE"
            )
            || (!text.starts_with('-')
                && !text.contains("://")
                && !text.contains("==")
                && text.contains(['=', '@']))
    })
}

/// A download has no body and uses the method GET or HEAD.
fn uploads(words: &[Word]) -> bool {
    const BODIES: [&str; 20] = [
        // These read the other options from a file.
        "-K",
        "--config",
        "-d",
        "--data",
        "--data-raw",
        "--data-binary",
        "--data-ascii",
        "--data-urlencode",
        "--url-query",
        "--json",
        "-F",
        "--form",
        "--form-string",
        "-T",
        "--upload-file",
        "--mail-rcpt",
        "--post-data",
        "--post-file",
        "--body-data",
        "--body-file",
    ];
    if BODIES.iter().any(|option| has_option(words, option)) {
        return true;
    }
    let is_read = |method: &str| {
        matches!(
            method.trim_start_matches('='),
            "GET" | "HEAD" | "get" | "head"
        )
    };
    words.iter().enumerate().any(|(at, word)| {
        let text = word.text.as_str();
        let value = if let Some(value) = text
            .strip_prefix("--request=")
            .or(text.strip_prefix("--method="))
        {
            value
        } else if text.starts_with("--req") || text.starts_with("--meth") {
            ""
        } else if !text.starts_with("--") && text.starts_with('-') && text.contains('X') {
            text.split_once('X').map_or("", |(_, rest)| rest)
        } else {
            return false;
        };
        if value.is_empty() {
            return !words
                .get(at + 1)
                .is_some_and(|next| next.fixed && is_read(&next.text));
        }
        !(word.fixed && is_read(value))
    })
}

/// `host:path`, `user@host:path` or a URL. A path with a colon after a `/` is a local one.
fn is_remote(word: &Word) -> bool {
    let text = word.text.as_str();
    !word.fixed
        || text.contains("://")
        || (!text.starts_with('-')
            && text
                .split('/')
                .next()
                .is_some_and(|start| start.contains(':')))
}
