//! The finished profile: the lines of the plan, and what the whole list decides.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use super::*;
use crate::sandbox::{SandboxSpec, plan::closed_places};
use std::num::NonZeroU16;

struct Case {
    _folder: tempfile::TempDir,
    home: PathBuf,
    project: PathBuf,
    profile: Profile,
}

fn case(change: impl FnOnce(&mut SandboxSpec)) -> Case {
    let folder = tempfile::tempdir().unwrap();
    let home = folder.path().canonicalize().unwrap().join("home");
    let project = home.join("project");
    std::fs::create_dir_all(project.join("tests")).unwrap();
    let mut spec = SandboxSpec::new(vec!["true".to_owned()], &project);
    spec.writable = vec![project.clone()];
    change(&mut spec);
    let mut closed = closed_places();
    closed.push(home.clone());
    let plan = Plan::new(&spec, &closed).unwrap();
    let profile = Profile::new(&plan, &PrivateFolder::new().unwrap());
    Case {
        _folder: folder,
        home,
        project,
        profile,
    }
}

fn with_everything(spec: &mut SandboxSpec) {
    spec.proxy_port = NonZeroU16::new(4312);
    spec.unreadable = vec![("**/.env".to_owned(), vec!["**/x".to_owned()])];
    spec.protected = vec![spec.folder.join("tests")];
}

/// What a finished profile decides: the last line that fits, and a refusal when none does.
fn allows(profile: &Profile, operation: &str, about: &str) -> bool {
    let fits = |line: &&Line| {
        let is_operation = line.operations.iter().any(|name| {
            name.strip_suffix('*')
                .map_or(*name == operation, |start| operation.starts_with(start))
        });
        let fits = |expression: &str| {
            let expression = regex::bytes::RegexBuilder::new(expression)
                .unicode(false)
                .build();
            expression.unwrap().is_match(about.as_bytes())
        };
        let is_about = line.filters.is_empty()
            || line.filters.iter().any(|filter| match filter {
                Filter::Literal(path) => path == Path::new(about),
                Filter::Subpath(path) => Path::new(about).starts_with(path),
                Filter::Regex(expression) => fits(expression),
                Filter::Except(expression, unless) => {
                    fits(expression) && !unless.iter().any(|other| fits(other))
                }
                Filter::Service(name) => *name == about,
                Filter::KernelValues(prefix) => about.starts_with(prefix),
                Filter::Own => about == "own",
                Filter::SameSandbox => about == "same sandbox",
                Filter::LoopbackPort(port) => about == format!("localhost:{port}"),
            });
        is_operation && is_about
    };
    profile
        .lines()
        .iter()
        .rev()
        .find(fits)
        .is_some_and(|line| line.allow)
}

/// Appendix B, line by line, as the text that the system gets.
#[test]
fn the_lines_of_the_plan_are_in_the_profile() {
    let case = case(with_everything);
    let text = case.profile.text();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines[..2], ["(version 1)", "(deny default)"]);
    for line in [
        "(deny user-preference-read user-preference-write)",
        "(deny signal)",
        "(allow signal (target same-sandbox))",
        "(deny appleevent-send lsopen)",
        "(deny mach-lookup)",
        "(deny process-info*)",
        "(allow process-info* (target self))",
        "(deny sysctl-read (sysctl-name-prefix \"kern.proc\"))",
        "(deny mach-priv*)",
        "(deny network*)",
        "(allow network-outbound (remote tcp \"localhost:4312\"))",
    ] {
        assert_eq!(
            lines.iter().filter(|found| **found == line).count(),
            1,
            "{line}"
        );
    }
    let line_with = |start: &str, part: &str| {
        lines
            .iter()
            .any(|line| line.starts_with(start) && line.contains(part))
    };
    for place in [
        case.home.to_str().unwrap(),
        "/Volumes",
        "/Users/Shared",
        "/Library/Keychains",
        "/private/tmp",
        "/private/var/tmp",
        "/private/var/folders",
        "/opt/homebrew/var",
        "/usr/local/var",
        "/opt/local/var",
    ] {
        assert!(
            line_with(
                "(deny file-read* file-write* ",
                &format!("(subpath \"{place}\")")
            ),
            "{place}"
        );
    }
    for name in [
        "com.apple.SecurityServer",
        "com.apple.securityd.xpc",
        "com.apple.secd",
        "com.apple.pasteboard.1",
        "com.apple.coreservices.appleevents",
    ] {
        assert!(
            line_with("(deny mach-lookup ", &format!("(global-name \"{name}\")")),
            "{name}"
        );
    }
    for name in [
        "/bin/launchctl",
        "/usr/bin/osascript",
        "/usr/bin/open",
        "/usr/bin/security",
        "/usr/bin/pbpaste",
        "/usr/bin/pbcopy",
        "/usr/bin/defaults",
        "/usr/sbin/screencapture",
    ] {
        assert!(
            line_with("(deny process-exec* ", &format!("(literal \"{name}\")")),
            "{name}"
        );
    }
}

/// A line can be right and still be undone by a later one. So this asks for the answer of the whole list.
#[test]
fn no_later_line_opens_what_the_plan_closes() {
    for case in [case(with_everything), case(|_| {})] {
        let closed = |operation: &str, about: &str| {
            assert!(
                !allows(&case.profile, operation, about),
                "{operation} {about}"
            )
        };
        for name in SERVICES.iter().chain(&["com.example.any", ""]) {
            closed("mach-lookup", name);
        }
        for name in PROGRAMS {
            closed("process-exec", name);
            closed("process-exec-interpreter", name);
        }
        for operation in [
            "appleevent-send",
            "lsopen",
            "user-preference-read",
            "user-preference-write",
            "mach-priv-task-port",
            "process-info-pidinfo",
            "signal",
            "network-bind",
        ] {
            closed(operation, "another");
        }
        for place in closed_places() {
            for operation in ["file-read-data", "file-write-create"] {
                closed(operation, place.join("x").to_str().unwrap());
            }
        }
        closed("sysctl-read", "kern.procargs2");
        for about in ["localhost:80", "*:443", "/private/var/run/mDNSResponder"] {
            closed("network-outbound", about);
        }
        for operation in ["file-write-data", "file-write-create", "file-write-unlink"] {
            for path in ["/usr/bin/x", "/private/etc/hosts", "/Library/x", "/x"] {
                closed(operation, path);
            }
            closed(
                operation,
                case.project.join(".GIT/hooks/x").to_str().unwrap(),
            );
        }
        closed(
            "file-write-setugid",
            case.project.join("a").to_str().unwrap(),
        );
        // The other side: a profile that refuses everything would pass all of the above.
        assert!(allows(&case.profile, "process-exec", "/usr/bin/true"));
        assert!(allows(
            &case.profile,
            "file-write-create",
            case.project.join("a").to_str().unwrap()
        ));
        assert!(allows(&case.profile, "signal", "same sandbox"));
    }
    let case = case(with_everything);
    assert!(allows(&case.profile, "network-outbound", "localhost:4312"));
    assert!(!allows(
        &case.profile,
        "file-write-data",
        case.project.join("tests/a").to_str().unwrap()
    ));
    assert!(!allows(
        &case.profile,
        "file-read-data",
        case.project.join("a/.Env").to_str().unwrap()
    ));
}

#[test]
fn places_with_keys_stay_closed_below_an_open_folder() {
    let folder = tempfile::tempdir().unwrap();
    let home = folder.path().canonicalize().unwrap();
    std::fs::create_dir_all(home.join(".config/gh")).unwrap();
    std::fs::create_dir_all(home.join("project")).unwrap();
    let mut spec = SandboxSpec::new(vec!["true".to_owned()], &home.join("project"));
    spec.tools = vec![home.join(".config")];
    let plan = Plan::new(&spec, std::slice::from_ref(&home)).unwrap();
    let profile = Profile::new(&plan, &PrivateFolder::new().unwrap());
    assert!(allows(
        &profile,
        "file-read-data",
        home.join(".config/other").to_str().unwrap()
    ));
    assert!(!allows(
        &profile,
        "file-read-data",
        home.join(".config/gh/hosts.yml").to_str().unwrap()
    ));
}

/// What the rules keep for a person: writing and moving is refused, reading is not, and a refusal of an owner is among it.
#[test]
fn what_no_command_may_change_is_only_read() {
    let case = case(|spec| {
        let packages = vec!["**/node_modules/**".to_owned()];
        let unless = [vec!["**/draft.lock".to_owned()], packages.clone()].concat();
        spec.unwritable = [
            ("**/CLAUDE.md", packages.clone()),
            ("**/.husky/**", packages.clone()),
            ("**/.github/workflows/**", packages.clone()),
            ("**/*.lock", unless),
        ]
        .map(|(pattern, unless)| (pattern.to_owned(), unless))
        .to_vec();
        std::fs::create_dir_all(spec.folder.join("a/.husky")).unwrap();
        std::fs::write(spec.folder.join("a/.husky/pre-commit"), "x").unwrap();
    });
    let may = |operation: &str, name: &str| {
        let path = case.project.join(name);
        allows(&case.profile, operation, path.to_str().unwrap())
    };
    let changes = [
        "file-write-data",
        "file-write-create",
        "file-write-unlink",
        "file-write-mode",
    ];
    for name in [
        "CLAUDE.md",
        "b/claude.MD",
        "a/.husky/pre-commit",
        "a/.husky",
        "b/.Husky",
        "a/.github/workflows/c/d.yml",
        "Cargo.lock",
    ] {
        assert!(may("file-read-data", name), "{name}");
        for operation in changes {
            assert!(!may(operation, name), "{operation} {name}");
        }
    }
    for name in [
        "a/b.rs",
        "draft.lock",
        "node_modules/a/CLAUDE.md",
        "node_modules/a/.husky",
        ".github/README.md",
        "CLAUDE.md.x",
    ] {
        for operation in changes {
            assert!(may(operation, name), "{operation} {name}");
        }
    }
    // The folder above one that is there stays where it is, and one on the way to such files is neither moved nor made.
    assert!(!may("file-write-unlink", "a") && may("file-write-create", "a/new"));
    for operation in ["file-write-unlink", "file-write-create"] {
        assert!(!may(operation, "b/.github"), "{operation}");
        assert!(may(operation, "node_modules/a/.github"), "{operation}");
    }
    assert!(may("file-write-unlink", "b"));
    for operation in ["file-write-acl", "file-write-flags", "file-write-setugid"] {
        assert!(!may(operation, "a/b.rs"), "{operation}");
    }
}

/// Under another name it could be read. Its exceptions hold for both.
#[test]
fn a_file_that_nobody_reads_is_not_written_or_moved_either() {
    let case =
        case(|spec| spec.unreadable = vec![("**/.env".to_owned(), vec!["**/x/.env".to_owned()])]);
    let may = |operation: &str, name: &str| {
        let path = case.project.join(name);
        allows(&case.profile, operation, path.to_str().unwrap())
    };
    for operation in ["file-read-data", "file-write-data", "file-write-unlink"] {
        assert!(!may(operation, "a/.env"), "{operation}");
        assert!(may(operation, "x/.env"), "{operation}");
    }
}
