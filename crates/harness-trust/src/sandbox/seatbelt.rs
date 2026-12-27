//! The profile of the macOS sandbox. It is a list of typed lines, so a test can ask what the finished list decides, and not
//! only whether a line is in it. Everything is denied that no line allows, and the last line that fits wins.

use super::folder::PrivateFolder;
use super::pattern::{Reach, folders_of, regex, ways, with_folder};
use super::plan::{Plan, anywhere};
use crate::rules::Pattern;
use crate::text::Star;
use std::collections::BTreeSet;
use std::fmt::Write;
use std::path::{Path, PathBuf};

/// Programs that reach the keychain, the clipboard, the desktop, services or settings (Appendix B), and those that act as
/// another user or later.
const PROGRAMS: [&str; 16] = [
    "/bin/launchctl",
    "/usr/bin/osascript",
    "/usr/bin/open",
    "/usr/bin/security",
    "/usr/bin/pbpaste",
    "/usr/bin/pbcopy",
    "/usr/bin/defaults",
    "/usr/sbin/screencapture",
    "/usr/bin/sudo",
    "/usr/bin/su",
    "/usr/bin/login",
    "/usr/bin/crontab",
    "/usr/bin/at",
    "/usr/bin/batch",
    "/usr/bin/shortcuts",
    "/usr/bin/automator",
];
/// Services that no program in the sandbox can ask for. No service is allowed at all; these are named so that a later line
/// cannot open them by mistake without a test noticing.
const SERVICES: [&str; 6] = [
    "com.apple.SecurityServer",
    "com.apple.securityd.xpc",
    "com.apple.secd",
    "com.apple.pasteboard.1",
    "com.apple.coreservices.appleevents",
    "com.apple.coreservices.launchservicesd",
];
/// The list of the users of this computer.
const USERS: &str = "com.apple.system.opendirectoryd.libinfo";
/// Where the programs and libraries of the system are.
const READABLE: [&str; 13] = [
    "/usr",
    "/bin",
    "/sbin",
    "/System",
    "/Library/Developer",
    "/Library/Apple",
    "/Applications/Xcode.app",
    "/private/var/select",
    "/private/var/db/timezone",
    "/private/var/db/dyld",
    "/private/etc",
    "/opt/homebrew",
    "/opt/local",
];
/// Among them are settings of services, and once more the whole disk with the data of the user. Folders that macOS did not put
/// at its top have no other name than that one.
const NOT_READABLE: [&str; 4] = [
    "/opt/homebrew/etc",
    "/usr/local/etc",
    "/opt/local/etc",
    "/System/Volumes/Data",
];
/// Folders on the way to other places. A program asks what they are, and gets no list of what is in them.
const ON_THE_WAY: [&str; 9] = [
    "/private",
    "/private/var",
    "/private/var/db",
    "/tmp",
    "/var",
    "/etc",
    "/opt",
    "/Library",
    "/Applications",
];
const KERNEL_VALUES: [&str; 7] = [
    "hw.",
    "kern.",
    "machdep.",
    "vm.",
    "sysctl.",
    "security.mac.",
    "user.",
];

/// What a line is about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Filter {
    /// Exactly this file or folder.
    Literal(PathBuf),
    /// The folder and everything below it.
    Subpath(PathBuf),
    Regex(String),
    /// A pattern without its exceptions. As one filter it opens nothing that another line has closed.
    Except(String, Vec<String>),
    Service(&'static str),
    KernelValues(&'static str),
    Own,
    SameSandbox,
    /// TCP to this port of the loopback address.
    LoopbackPort(u16),
}

/// One line of a profile. Without a filter it is about everything.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub allow: bool,
    pub operations: Vec<&'static str>,
    pub filters: Vec<Filter>,
}

/// A finished profile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    lines: Vec<Line>,
}

fn allow(operations: &[&'static str], filters: Vec<Filter>) -> Line {
    Line {
        allow: true,
        operations: operations.to_vec(),
        filters,
    }
}

fn deny(operations: &[&'static str], filters: Vec<Filter>) -> Line {
    Line {
        allow: false,
        ..allow(operations, filters)
    }
}

fn below<'a, P: AsRef<Path> + 'a + ?Sized>(paths: impl IntoIterator<Item = &'a P>) -> Vec<Filter> {
    paths
        .into_iter()
        .map(|path| Filter::Subpath(path.as_ref().to_path_buf()))
        .collect()
}

fn exactly<'a, P: AsRef<Path> + 'a + ?Sized>(
    paths: impl IntoIterator<Item = &'a P>,
) -> Vec<Filter> {
    paths
        .into_iter()
        .map(|path| Filter::Literal(path.as_ref().to_path_buf()))
        .collect()
}

const READ: &str = "file-read*";
const WRITE: &str = "file-write*";
/// Moving or deleting, also of a folder with all that is in it.
const MOVE: &str = "file-write-unlink";
const CREATE: &str = "file-write-create";
/// Refused for every file.
const EVERYWHERE: [&str; 3] = ["file-write-flags", "file-write-setugid", "file-write-acl"];

impl Profile {
    /// The profile of one run. `folder` is the private folder of the run.
    #[must_use]
    pub(super) fn new(plan: &Plan, folder: &PrivateFolder) -> Self {
        let mut lines = processes();
        lines.extend(services(plan));
        lines.extend(files(plan, folder));
        Self { lines }
    }

    #[must_use]
    pub fn lines(&self) -> &[Line] {
        &self.lines
    }

    /// The text for `sandbox-exec -p`.
    #[must_use]
    pub fn text(&self) -> String {
        let mut text = "(version 1)\n(deny default)\n".to_owned();
        for line in &self.lines {
            text.push_str(&line.text());
            text.push('\n');
        }
        text
    }
}

impl Line {
    #[must_use]
    pub fn text(&self) -> String {
        let mut text = format!(
            "({} {}",
            if self.allow { "allow" } else { "deny" },
            self.operations.join(" ")
        );
        for filter in &self.filters {
            // Writing into a text cannot fail.
            let _ = match filter {
                Filter::Literal(path) => write!(text, " (literal \"{}\")", path.display()),
                Filter::Subpath(path) => write!(text, " (subpath \"{}\")", path.display()),
                Filter::Regex(expression) => write!(text, " (regex #\"{expression}\")"),
                Filter::Except(expression, unless) => {
                    let unless: String = unless
                        .iter()
                        .map(|other| format!(" (require-not (regex #\"{other}\"))"))
                        .collect();
                    write!(text, " (require-all (regex #\"{expression}\"){unless})")
                }
                Filter::Service(name) => write!(text, " (global-name \"{name}\")"),
                Filter::KernelValues(prefix) => write!(text, " (sysctl-name-prefix \"{prefix}\")"),
                Filter::Own => write!(text, " (target self)"),
                Filter::SameSandbox => write!(text, " (target same-sandbox)"),
                Filter::LoopbackPort(port) => write!(text, " (remote tcp \"localhost:{port}\")"),
            };
        }
        text.push(')');
        text
    }
}

fn processes() -> Vec<Line> {
    vec![
        allow(&["process-fork"], vec![]),
        deny(&["process-info*"], vec![]),
        allow(&["process-info*"], vec![Filter::Own]),
        deny(&["signal"], vec![]),
        allow(&["signal"], vec![Filter::SameSandbox]),
        allow(
            &["sysctl-read"],
            KERNEL_VALUES
                .iter()
                .map(|prefix| Filter::KernelValues(prefix))
                .collect(),
        ),
        // The table of processes has their arguments and variables.
        deny(&["sysctl-read"], vec![Filter::KernelValues("kern.proc")]),
        deny(&["mach-priv*"], vec![]),
    ]
}

fn services(plan: &Plan) -> Vec<Line> {
    let mut lines = vec![
        deny(&["user-preference-read", "user-preference-write"], vec![]),
        deny(&["appleevent-send", "lsopen"], vec![]),
        deny(&["mach-lookup"], vec![]),
        deny(
            &["mach-lookup"],
            SERVICES.iter().map(|name| Filter::Service(name)).collect(),
        ),
        deny(&["network*"], vec![]),
    ];
    if plan.courier.is_some() {
        // `ssh` asks who this user is, and does not start without an answer.
        lines.push(allow(&["mach-lookup"], vec![Filter::Service(USERS)]));
    }
    if let Some(port) = plan.proxy_port {
        lines.push(allow(
            &["network-outbound"],
            vec![Filter::LoopbackPort(port)],
        ));
    }
    lines
}

fn files(plan: &Plan, folder: &PrivateFolder) -> Vec<Line> {
    let own = vec![folder.inside().to_path_buf()];
    let writable: Vec<&PathBuf> = plan.writable.iter().chain(&own).collect();
    let opened: Vec<&PathBuf> = plan.opened().chain(&own).collect();
    let mut above: BTreeSet<&Path> = ON_THE_WAY.iter().map(Path::new).collect();
    above.extend(opened.iter().flat_map(|path| path.ancestors().skip(1)));
    let patterns =
        |list: &mut dyn Iterator<Item = &String>, roots: &[&PathBuf], star, reach| -> Vec<Filter> {
            let list: Vec<&String> = list.collect();
            let pairs = roots
                .iter()
                .flat_map(|root| list.iter().map(move |pattern| (root, pattern)));
            pairs
                .filter_map(|(root, pattern)| regex(root, pattern, star, reach))
                .map(Filter::Regex)
                .collect()
        };
    let in_project: Vec<&PathBuf> = plan.project.iter().chain(&plan.writable).collect();
    let without = |list: &[Pattern], roots: &[&PathBuf], reach| -> Vec<Filter> {
        let pairs = roots
            .iter()
            .flat_map(|root| list.iter().map(move |one| (root, one)));
        pairs
            .filter_map(|(root, (pattern, unless))| {
                let expression = regex(root, pattern, Star::OneName, reach)?;
                let unless = unless.iter();
                let unless = unless
                    .filter_map(|other| regex(root, other, Star::OneName, Reach::Narrow))
                    .collect();
                Some(Filter::Except(expression, unless))
            })
            .collect()
    };
    let tops = plan.tops();
    let tops: Vec<&PathBuf> = tops.iter().collect();
    let kept: Vec<Pattern> = plan.unwritable.iter().map(with_folder).collect();
    let above_kept: Vec<Pattern> = plan
        .unwritable
        .iter()
        .flat_map(|(pattern, unless)| {
            let folders = folders_of(pattern).into_iter();
            folders.map(move |folder| (folder, unless.clone()))
        })
        .collect();
    // The top of a checkout can lie deeper than the folder that is writable. A folder of Ring 0 belongs to it too: whoever moves
    // another one to its name brings what is in it.
    let ring0: Vec<String> = plan
        .ring0
        .iter()
        .map(|pattern| with_folder(&(anywhere(pattern), Vec::new())).0)
        .collect();
    // Beside a file that a name with `*` finds, others come and go all the time, as in a folder of builds. Only the way to it stays.
    let (among_others, alone): (Vec<&String>, Vec<&String>) = ring0
        .iter()
        .partition(|pattern| pattern.trim_start_matches("**/").contains("*/"));
    let folders = |patterns: &[&String]| -> Vec<String> {
        let all = patterns.iter().flat_map(|pattern| folders_of(pattern));
        all.collect()
    };
    let (ring0_folders, ring0_ways) = (folders(&alone), folders(&among_others));
    let programs = |lines: &mut Vec<Line>| {
        let mut places = below(&READABLE);
        places.extend(below(opened.iter().copied()));
        lines.push(allow(&["process-exec*"], places));
        lines.push(deny(&["process-exec*"], exactly(&PROGRAMS)));
    };

    let mut lines = vec![
        allow(
            &[READ],
            exactly([
                "/",
                "/private/var/db/xcode_select_link",
                "/dev/random",
                "/dev/urandom",
            ]),
        ),
        allow(&[READ], below(READABLE.iter().chain(&["/dev/fd"]).copied())),
        deny(&[READ], below(&NOT_READABLE)),
        // Settings of a library that every program of Homebrew reads, and its list of certificates.
        allow(
            &[READ],
            vec![Filter::Regex(
                "^/(opt/homebrew|usr/local|opt/local)/etc/(openssl(@[0-9.]+)?|ca-certificates)(/|$)"
                    .to_owned(),
            )],
        ),
        allow(
            &[READ, "file-write-data"],
            exactly(["/dev/null", "/dev/zero"]),
        ),
        deny(&[READ, WRITE], below(&plan.closed)),
        // From here on the lines open what this run was given.
        allow(&["file-read-metadata"], exactly(above.iter().copied())),
        allow(&[READ], below(opened.iter().copied())),
        allow(&[WRITE], below(writable.iter().copied())),
        // Only a flag, a special bit or a list of rights, never the content. No tool needs it, and the owner could not remove the file.
        deny(&EVERYWHERE, vec![]),
        // The folder itself stays where it is, and so does every folder above a protected part.
        // A file of the scope may be replaced.
        deny(
            &[MOVE],
            exactly(writable.iter().copied().filter(|path| path.is_dir())),
        ),
        deny(&[MOVE], exactly(pinned(plan))),
        deny(&[MOVE], exactly(&plan.pins)),
    ];
    lines.push(deny(
        &[READ],
        without(&plan.unreadable, &in_project, Reach::Wide),
    ));
    // Whoever may unpack a closed file somewhere has to see that it is there, and still not what is in it.
    lines.push(allow(
        &["file-read-metadata"],
        patterns(
            &mut only_written(plan).into_iter(),
            &in_project,
            Star::OneName,
            Reach::Narrow,
        ),
    ));
    lines.push(deny(&[WRITE], without(&kept, &tops, Reach::Wide)));
    lines.push(deny(&[MOVE], without(&above_kept, &tops, Reach::Folder)));
    // Whoever makes such a folder makes it by moving one, with what is in it, or as a link. One that is there can get new files.
    lines.push(deny(
        &[CREATE],
        without(&ways(&plan.unwritable), &tops, Reach::Folder),
    ));
    lines.push(deny(&[WRITE], without(&plan.frozen, &tops, Reach::Wide)));
    lines.push(deny(
        &[WRITE],
        patterns(
            &mut ring0.iter(),
            &in_project,
            Star::Everything,
            Reach::Wide,
        ),
    ));
    lines.push(deny(
        &[MOVE],
        patterns(
            &mut ring0_folders.iter(),
            &in_project,
            Star::Everything,
            // Each folder on the way has a line of its own, and what else lies in it is no part of Ring 0.
            Reach::Folder,
        ),
    ));
    lines.push(deny(
        &[MOVE],
        patterns(
            &mut ring0_ways.iter(),
            &in_project,
            Star::OneName,
            Reach::Folder,
        ),
    ));
    lines.push(deny(
        &[WRITE],
        patterns(
            &mut std::iter::once(&"**/.git".to_owned()),
            &in_project,
            Star::OneName,
            Reach::Wide,
        ),
    ));
    lines.push(deny(&[WRITE], below(&plan.protected)));
    lines.push(deny(&[READ, WRITE], below(&plan.hidden)));
    lines.push(deny(&[READ, WRITE], below(&plan.keys)));
    // Only its content, and after all others: by this line a process is known as one of the run (`members`).
    let member = folder.member();
    lines.push(allow(&["file-write-data"], exactly([&member])));
    programs(&mut lines);
    // Without a filter a line would be about every file, and that is never meant here.
    lines.retain(|line| !line.filters.is_empty() || line.operations == EVERYWHERE);
    lines
}

/// The places where a file that nobody reads may be written all the same.
fn only_written(plan: &Plan) -> Vec<&String> {
    let mut found = Vec::new();
    for (pattern, closed) in &plan.unreadable {
        let same = plan.unwritable.iter().filter(|(other, _)| other == pattern);
        found.extend(
            same.flat_map(|(_, unless)| unless)
                .filter(|place| !closed.contains(place)),
        );
    }
    found.sort();
    found.dedup();
    found
}

/// Every folder between a writable folder and a part of it that is protected or hidden. When such a folder moved, its
/// parts would have other paths, and no line would fit them any more.
fn pinned(plan: &Plan) -> Vec<&Path> {
    let parts = plan.protected.iter().chain(&plan.hidden).chain(&plan.keys);
    let mut found = BTreeSet::new();
    for part in parts {
        for root in &plan.writable {
            if part.starts_with(root) {
                found.extend(
                    part.ancestors()
                        .skip(1)
                        .take_while(|folder| *folder != root),
                );
            }
        }
    }
    found.into_iter().collect()
}

#[cfg(test)]
mod tests;
