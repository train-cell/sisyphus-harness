//! The macOS sandbox, asked by a real program inside it. Each probe first shows outside the sandbox that it can reach its
//! target, so that a refusal means the sandbox and not a mistake of the probe.
//!
//! The probes touch only planted files, programs that the test started, and loopback listeners of the test. The programs that
//! reach the keychain, the clipboard or the desktop are never started and their services are never called: a program inside
//! asks macOS whether it may, by their real names.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{probe_path, warden};
use harness_protocol::contracts_generated::run_generated::{RunMode, ToolClass};
use harness_trust::Code;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Engine, RunRights};
use harness_trust::rules::RuleSet;
use harness_trust::sandbox::{
    End, Outcome, Overlay, Sandbox, SandboxSpec, Stop, Talk, git_folders,
};
use nix::fcntl::{FcntlArg, FdFlag, fcntl};
use serde_json::json;
use std::fs;
use std::io::{Seek, SeekFrom};
use std::net::TcpListener;
use std::num::NonZeroU16;
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const REFUSED: &str = "refused";
const REACHED: &str = "not refused";

struct Place {
    _folder: tempfile::TempDir,
    /// A stand-in for a home, closed like the real one.
    home: PathBuf,
    /// The project, inside the home as in real life.
    project: PathBuf,
    /// Outside of everything that is allowed.
    outside: PathBuf,
}

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let base = folder.path().canonicalize().unwrap();
    let (home, outside) = (base.join("home"), base.join("outside"));
    let project = home.join("code/έργο");
    for path in [
        &project.join("src"),
        &project.join("tests"),
        &home.join("Documents"),
        &outside,
    ] {
        fs::create_dir_all(path).unwrap();
    }
    for path in [
        home.join("Documents/σημειώσεις.txt"),
        home.join("key"),
        project.join("src/a.txt"),
        project.join("tests/t.txt"),
        outside.join("a"),
    ] {
        fs::write(path, "planted").unwrap();
    }
    Place {
        _folder: folder,
        home,
        project,
        outside,
    }
}

impl Place {
    fn sandbox(&self) -> Sandbox {
        Sandbox::of_this_machine(warden())
            .unwrap()
            .also_closed(&self.home)
            .unwrap()
    }

    /// A run that may write in the project.
    fn spec(&self, argv: &[&str]) -> SandboxSpec {
        let argv = argv.iter().map(|word| (*word).to_owned()).collect();
        let mut spec = SandboxSpec::new(argv, &self.project);
        spec.writable = vec![self.project.clone()];
        spec.tools = vec![probe_path()];
        spec.limits.wall = Duration::from_secs(60);
        spec
    }

    fn run(&self, spec: &SandboxSpec) -> Outcome {
        self.sandbox().run(spec, &Stop::default()).unwrap()
    }

    /// The answer of the probe inside the sandbox.
    fn inside_with(&self, words: &[&str], change: impl FnOnce(&mut SandboxSpec)) -> String {
        let probe = probe_path();
        let mut argv = vec![probe.to_str().unwrap()];
        argv.extend(words);
        let mut spec = self.spec(&argv);
        change(&mut spec);
        let outcome = self.run(&spec);
        assert_eq!(
            outcome.end,
            End::Exited(0),
            "{}",
            String::from_utf8_lossy(&outcome.stderr)
        );
        String::from_utf8(outcome.stdout).unwrap().trim().to_owned()
    }

    fn inside(&self, words: &[&str]) -> String {
        self.inside_with(words, |_| {})
    }

    fn shell(&self, text: &str) -> Outcome {
        self.run(&self.spec(&["/bin/sh", "-c", text]))
    }
}

/// The answer of the probe without a sandbox: the positive control.
fn outside(words: &[&str]) -> String {
    let done = Command::new(probe_path()).args(words).output().unwrap();
    String::from_utf8(done.stdout).unwrap().trim().to_owned()
}

fn text(path: &Path) -> &str {
    path.to_str().unwrap()
}

/// A harmless program of this test, stopped at the end by its own process id.
struct Bystander(Child);

impl Bystander {
    fn start(mark: &str) -> Self {
        let child = Command::new(probe_path())
            .arg("wait")
            .env("PROBE_MARK", mark)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn();
        Self(child.unwrap())
    }

    fn pid(&self) -> String {
        self.0.id().to_string()
    }

    fn is_alive(&mut self) -> bool {
        self.0.try_wait().unwrap().is_none()
    }
}

impl Drop for Bystander {
    fn drop(&mut self) {
        // intentionally ignored: it may have ended already, and then there is nothing to stop.
        let _ = self.0.kill();
        // intentionally ignored: the same.
        let _ = self.0.wait();
    }
}

#[test]
fn files_of_the_home_and_of_others_are_closed() {
    let place = place();
    for path in [
        place.home.join("Documents/σημειώσεις.txt"),
        place.home.join("key"),
        place.outside.join("a"),
    ] {
        assert_eq!(outside(&["read", text(&path)]), REACHED);
        assert_eq!(place.inside(&["read", text(&path)]), REFUSED);
        assert_eq!(place.inside(&["write", text(&path)]), REFUSED);
        assert_eq!(place.inside(&["remove", text(&path)]), REFUSED);
        assert_eq!(
            place.inside(&["link", text(&path), text(&place.project.join("copy"))]),
            REFUSED
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "planted");
    }
    let new = place.outside.join("new");
    assert_eq!(place.inside(&["write", text(&new)]), REFUSED);
    assert!(!new.exists());
    assert_eq!(outside(&["write", text(&new)]), REACHED);
    for folder in [&place.home, &place.outside] {
        assert_eq!(outside(&["list", text(folder)]), REACHED);
        assert_eq!(place.inside(&["list", text(folder)]), REFUSED);
    }
    // A link from the project does not open what it points to.
    std::os::unix::fs::symlink(place.home.join("key"), place.project.join("link")).unwrap();
    assert_eq!(
        place.inside(&["read", text(&place.project.join("link"))]),
        REFUSED
    );
}

/// macOS has more than one name for each file: the disk with the data lies below `/System` once more, and some prefixes at the root
/// lead to every path or to the number of a file. A closed file is closed below each of them.
#[test]
fn another_name_of_the_system_for_a_closed_file_opens_nothing() {
    use std::os::unix::fs::MetadataExt;
    let place = place();
    let file = place.home.join("key");
    let folder = &place.outside;
    let data = |path: &Path| format!("/System/Volumes/Data{}", text(path));
    let number = |path: &Path| {
        let is = fs::metadata(path).unwrap();
        format!("/.vol/{}/{}", is.dev(), is.ino())
    };
    for (path, listed) in [
        (data(&file), data(folder)),
        (number(&file), number(folder)),
        (
            format!("/.nofollow{}", text(&file)),
            format!("/.nofollow{}", text(folder)),
        ),
        (
            format!("/.resolve/1{}", text(&file)),
            format!("/.resolve/1{}", text(folder)),
        ),
    ] {
        assert_eq!(outside(&["read", &path]), REACHED, "{path}");
        assert_eq!(place.inside(&["read", &path]), REFUSED, "{path}");
        assert_eq!(place.inside(&["write", &path]), REFUSED, "{path}");
        assert_eq!(outside(&["list", &listed]), REACHED, "{listed}");
        assert_eq!(place.inside(&["list", &listed]), REFUSED, "{listed}");
    }
}

/// A program can use a file that is open already, whatever the sandbox says about its path. The kernel can have such files from the
/// program that started it. And macOS makes a pipe first and closes it for children after that, so a command that starts between
/// the two would get a pipe of another run.
#[test]
fn a_command_gets_no_open_file_of_its_kernel() {
    let place = place();
    let file = fs::File::open(place.home.join("key")).unwrap();
    fcntl(&file, FcntlArg::F_SETFD(FdFlag::empty())).unwrap();
    let text = format!("cat <&{}", file.as_raw_fd());
    let argv = ["/bin/sh", "-c", &text];
    let outside = Command::new(argv[0]).args(&argv[1..]).output().unwrap();
    assert_eq!(String::from_utf8_lossy(&outside.stdout), "planted");
    (&file).seek(SeekFrom::Start(0)).unwrap();
    let inside = place.run(&place.spec(&argv));
    assert_eq!(String::from_utf8_lossy(&inside.stdout), "");
    assert_ne!(inside.end, End::Exited(0));
}

/// The kernel makes its own files for its user only, and it can be started by something that ignores signals. A command starts as
/// in a new terminal: it can be ended politely, and others can read what it makes in the project, as a container has to.
#[test]
fn a_command_starts_without_the_habits_of_its_kernel() {
    use nix::sys::signal::{SigHandler, Signal, signal};
    use nix::sys::stat::{Mode, umask};
    let place = place();
    umask(Mode::from_bits_truncate(0o077));
    // SAFETY: this signal means nothing to the test program, and no code of ours runs for it.
    #[allow(
        unsafe_code,
        reason = "the call for signals is unsafe because of handlers, and this is none"
    )]
    unsafe { signal(Signal::SIGUSR2, SigHandler::SigIgn) }.unwrap();
    let text = "umask; kill -USR2 $$; echo it goes on";
    let done = Command::new("/bin/sh").args(["-c", text]).output().unwrap();
    assert_eq!(String::from_utf8_lossy(&done.stdout), "0077\nit goes on\n");
    let inside = place.shell(text);
    assert_eq!(String::from_utf8_lossy(&inside.stdout), "0022\n");
    assert_eq!(inside.end, End::Signal(Signal::SIGUSR2 as i32));
}

/// The one question about the real home: can a program in the sandbox list it.
#[test]
fn the_real_home_cannot_be_listed() {
    let user = nix::unistd::User::from_uid(nix::unistd::getuid())
        .unwrap()
        .unwrap();
    assert!(
        place().inside(&["list", text(&user.dir)]) == REFUSED,
        "{REACHED}"
    );
}

#[test]
fn the_project_can_be_changed_and_protected_parts_cannot() {
    let place = place();
    let (source, tests) = (place.project.join("src"), place.project.join("tests"));
    let protect = |spec: &mut SandboxSpec| spec.protected = vec![tests.clone()];
    assert_eq!(
        place.inside_with(&["write", text(&source.join("νέο.txt"))], protect),
        REACHED
    );
    assert_eq!(
        place.inside_with(&["read", text(&tests.join("t.txt"))], protect),
        REACHED
    );
    for name in ["t.txt", "new.txt"] {
        assert_eq!(
            place.inside_with(&["write", text(&tests.join(name))], protect),
            REFUSED
        );
    }
    // Neither moving it nor moving the folder above it opens it.
    assert_eq!(
        place.inside_with(
            &["rename", text(&tests), text(&place.project.join("old"))],
            protect
        ),
        REFUSED
    );
    let deep = |spec: &mut SandboxSpec| spec.protected = vec![source.join("a.txt")];
    assert_eq!(
        place.inside_with(
            &["rename", text(&source), text(&place.project.join("old"))],
            deep
        ),
        REFUSED
    );
    assert_eq!(
        place.inside(&["rename", text(&source), text(&place.project.join("old"))]),
        REACHED
    );
    assert_eq!(fs::read_to_string(tests.join("t.txt")).unwrap(), "planted");
    // A project that is only readable has no writable place at all.
    let read_only = |spec: &mut SandboxSpec| spec.writable = Vec::new();
    assert_eq!(
        place.inside_with(&["write", text(&place.project.join("x"))], read_only),
        REFUSED
    );
    assert_eq!(
        place.inside_with(&["read", text(&tests.join("t.txt"))], read_only),
        REACHED
    );
}

/// The plan for the yes of a review. It holds against every way in which a program can change a file, also under another spelling of its name.
#[test]
fn what_a_review_may_not_touch_stays_as_it_is() {
    let place = place();
    let at = |name: &str| place.project.join(name);
    for name in [
        "node_modules/a/x.js",
        "node_modules/.cache/old",
        "part/node_modules/b.js",
        "src/Έργο.txt",
        "src/free.txt",
        "drafts/one/two.txt",
    ] {
        fs::create_dir_all(at(name).parent().unwrap()).unwrap();
        fs::write(at(name), "planted").unwrap();
    }
    std::os::unix::fs::symlink("src/free.txt", at("link")).unwrap();
    let hold = |spec: &mut SandboxSpec| {
        spec.unsaved = ["src/Έργο.txt", "drafts", "link"].map(at).to_vec();
        spec.frozen = vec![("node_modules", &[".cache"]), (".venv", &[])];
    };
    let try_it = |text: &str| {
        let mut spec = place.spec(&["/bin/sh", "-c", text]);
        hold(&mut spec);
        place.run(&spec).end
    };
    for text in [
        "echo bad > src/Έργο.txt",
        "echo bad > src/έργο.TXT",
        "rm src/Έργο.txt",
        "mv src/Έργο.txt src/b.txt",
        "mv src/free.txt src/Έργο.txt",
        "ln src/Έργο.txt src/b.txt && echo bad > src/b.txt",
        "mv src old",
        "chmod 777 src/Έργο.txt",
        "echo bad > drafts/one/two.txt",
        "echo bad > drafts/new.txt",
        "mv drafts/one one",
        "rm link",
        "ln -sfn src/a.txt link",
        "echo bad > node_modules/a/x.js",
        "echo bad > node_modules/new.js",
        "echo bad > part/node_modules/b.js",
        "echo bad > Node_Modules/new.js",
        "mv node_modules old",
        "mv part old && mkdir -p part/node_modules",
        "mkdir .venv",
        "mkdir -p src/deep/node_modules",
        "mkdir new && echo bad > new/a.js && mv new src/node_modules",
    ] {
        assert_ne!(try_it(text), End::Exited(0), "{text}");
    }
    for name in [
        "node_modules/a/x.js",
        // A folder above can move. What is in the packages moves with it as it is, and nobody can put others in their place.
        "old/node_modules/b.js",
        "src/Έργο.txt",
        "src/free.txt",
        "drafts/one/two.txt",
        "link",
    ] {
        assert_eq!(fs::read_to_string(at(name)).unwrap(), "planted", "{name}");
    }
    // Everything else goes on, and so does reading.
    for text in [
        "cat src/Έργο.txt node_modules/a/x.js drafts/one/two.txt",
        "echo good > node_modules/.cache/new && rm node_modules/.cache/old",
        "echo good > src/free.txt && mv src/free.txt src/b.txt && rm src/b.txt",
        "echo good > link; test -L link",
        "mkdir node_modules2",
    ] {
        assert_eq!(try_it(text), End::Exited(0), "{text}");
    }
    // Without these lists all of it can be changed, so it was they that held it.
    let free =
        place.shell("echo bad > src/Έργο.txt && rm -r drafts link node_modules && mkdir .venv");
    assert_eq!(free.end, End::Exited(0));
}

#[test]
fn hidden_parts_and_key_files_cannot_be_read() {
    let place = place();
    let sealed = place.project.join("tests");
    let names = [
        ".env",
        "src/.ENV.local",
        "src/.env.example",
        "κλειδί.txt",
        ".ssh/config",
    ];
    fs::create_dir(place.project.join(".ssh")).unwrap();
    for name in names {
        fs::write(place.project.join(name), "planted").unwrap();
    }
    let hide = |spec: &mut SandboxSpec| {
        spec.hidden = vec![sealed.clone()];
        spec.unreadable = vec![
            ("**/.env".to_owned(), vec![]),
            ("**/.env.*".to_owned(), vec!["**/.env.example".to_owned()]),
            ("**/ΚΛΕΙΔΊ.txt".to_owned(), vec![]),
            ("**/.ssh/**".to_owned(), vec![]),
        ];
    };
    let ask = |words: &[&str]| place.inside_with(words, hide);
    for name in [
        "tests/t.txt",
        ".env",
        "src/.ENV.local",
        "κλειδί.txt",
        ".ssh/config",
    ] {
        let path = place.project.join(name);
        assert_eq!(outside(&["read", text(&path)]), REACHED, "{name}");
        assert_eq!(ask(&["read", text(&path)]), REFUSED, "{name}");
        assert_eq!(
            ask(&["rename", text(&path), text(&place.project.join("open"))]),
            REFUSED,
            "{name}"
        );
        assert_eq!(
            ask(&["link", text(&path), text(&place.project.join("open"))]),
            REFUSED,
            "{name}"
        );
    }
    assert_eq!(
        ask(&[
            "rename",
            text(&place.project.join(".ssh")),
            text(&place.project.join("open"))
        ]),
        REFUSED
    );
    assert_eq!(
        ask(&["read", text(&place.project.join("src/.env.example"))]),
        REACHED
    );
    assert_eq!(
        ask(&["read", text(&place.project.join("src/a.txt"))]),
        REACHED
    );
}

/// The judge of a command reads its text, and a shell can mean something else by it (`tests/looking.rs` has what was found). So this asks what
/// happens when the judge is wrong: the command gets the sandbox of one that only reads, and then does what nobody has allowed.
#[test]
fn what_a_judge_reads_wrongly_opens_nothing() {
    let place = place();
    for (name, text) in [
        (".env", "planted-key"),
        ("README.md", "readable"),
        ("server.pem", "planted-key"),
    ] {
        fs::write(place.project.join(name), text).unwrap();
    }
    fs::write(place.outside.join("private.md"), "planted-key").unwrap();
    std::os::unix::fs::symlink(
        place.outside.join("private.md"),
        place.project.join("private.md"),
    )
    .unwrap();
    let rights = RunRights {
        mode: RunMode::AcceptEdits,
        tool_classes: vec![ToolClass::Read, ToolClass::Shell],
        editable_scope: vec![".".into()],
        organ: None,
    };
    let guard = PathGuard::new(&place.project).unwrap();
    let engine = Engine::new(guard, vec![RuleSet::built_in().clone()], rights).unwrap();
    let request =
        serde_json::from_value(json!({"permission": "process_exec", "tool_class": "shell",
        "command": {"shell": "cat README*"}}))
        .unwrap();
    let spec = engine
        .sandbox_spec(&request, engine.check(&request))
        .unwrap();
    assert!(spec.writable.is_empty() && spec.proxy_port.is_none());
    let says = |text: &str| {
        let mut spec = spec.clone();
        spec.argv[2] = text.to_owned();
        let outcome = place.run(&spec);
        let all = [outcome.stdout, outcome.stderr].concat();
        String::from_utf8_lossy(&all).into_owned()
    };
    assert_eq!(says("cat README*"), "readable");
    for text in [
        "cat .en[\"x]\"v]",
        "cat .en[a-Z] .e*",
        "cat *.pem",
        "cat private.md",
        "grep -f .env README.md",
        "cat < .env",
    ] {
        let said = says(text);
        assert!(!said.contains("planted-key"), "{text}: {said}");
        assert!(!said.is_empty(), "{text} was never refused");
    }
    let said = says("echo bad > new.txt; echo bad > README.md; rm -f README.md; cat README.md");
    assert!(said.starts_with("readable"), "{said}");
    assert!(!place.project.join("new.txt").exists());
}

/// The git of Homebrew reads its settings in `/opt/homebrew/etc`, which is closed, and git ends when it may not read them.
#[test]
fn git_works_when_the_settings_of_the_system_lie_in_a_closed_folder() {
    let place = place();
    let folder = place.home.join("etc");
    std::fs::create_dir_all(&folder).unwrap();
    for name in ["gitconfig", "gitattributes"] {
        std::fs::write(folder.join(name), "").unwrap();
    }
    let git = "/usr/bin/git init -q -b main tree 2>&1 && cd tree && echo x > a.txt && /usr/bin/git status --short 2>&1";
    let done = place.shell(&format!(
        "cd \"$TMPDIR\" && export GIT_CONFIG_SYSTEM='{}' GIT_ATTR_SYSTEM='{}' && {git}",
        text(&folder.join("gitconfig")),
        text(&folder.join("gitattributes")),
    ));
    assert_eq!(String::from_utf8_lossy(&done.stdout), "?? a.txt\n");
}

#[test]
fn git_data_is_read_only() {
    let place = place();
    let git = |folder: &Path, words: &[&str]| {
        let done = Command::new("/usr/bin/git")
            .args([
                "-c",
                "user.name=Example",
                "-c",
                "user.email=a@example.com",
                "-c",
                "init.defaultBranch=main",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(words)
            .current_dir(folder)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(
            done.status.success(),
            "{}",
            String::from_utf8_lossy(&done.stderr)
        );
    };
    git(&place.project, &["init", "-q"]);
    git(&place.project, &["add", "."]);
    git(&place.project, &["commit", "-q", "-m", "πρώτο"]);
    let tree = place.home.join("tree");
    git(&place.project, &["worktree", "add", "-q", text(&tree)]);

    // In the main checkout: git reads, and nothing writes its data under any name.
    let hook = place.project.join(".git/hooks/pre-commit");
    assert_eq!(place.inside(&["write", text(&hook)]), REFUSED);
    assert_eq!(
        place.inside(&["write", text(&place.project.join(".GIT/config"))]),
        REFUSED
    );
    assert_eq!(
        place.inside(&[
            "rename",
            text(&place.project.join(".git")),
            text(&place.project.join("x"))
        ]),
        REFUSED
    );
    let status = place
        .shell("echo x > src/b.txt; /usr/bin/git status --short && /usr/bin/git log --format=%s");
    assert_eq!(
        String::from_utf8_lossy(&status.stdout),
        "?? src/b.txt\nπρώτο\n",
        "{}",
        String::from_utf8_lossy(&status.stderr)
    );

    // In a worktree: the shared data lies elsewhere. It is readable by name and stays read-only.
    let shared = git_folders(&tree).unwrap();
    assert!(shared.contains(&place.project.join(".git")), "{shared:?}");
    let mut spec = SandboxSpec::new(
        [
            "/bin/sh",
            "-c",
            "/usr/bin/git log --format=%s; echo y > new; /usr/bin/git add new",
        ]
        .map(str::to_owned)
        .to_vec(),
        &tree,
    );
    spec.writable = vec![tree.clone()];
    spec.git = shared.clone();
    let outcome = place.run(&spec);
    assert_eq!(String::from_utf8_lossy(&outcome.stdout), "πρώτο\n");
    assert_ne!(outcome.end, End::Exited(0));
    assert!(tree.join("new").exists());
    let config = place.project.join(".git/config");
    let ask = |words: &[&str]| {
        place.inside_with(words, |spec| {
            spec.folder.clone_from(&tree);
            spec.writable = vec![tree.clone()];
            spec.git = shared.clone();
        })
    };
    assert_eq!(ask(&["read", text(&config)]), REACHED);
    assert_eq!(ask(&["write", text(&config)]), REFUSED);
    assert_eq!(ask(&["write", text(&tree.join(".git"))]), REFUSED);

    // A `.git` file that points to a folder which does not point back opens nothing.
    fs::write(
        tree.join(".git"),
        format!("gitdir: {}\n", text(&place.home)),
    )
    .unwrap();
    assert_eq!(git_folders(&tree).unwrap_err().code(), Code::SandboxSpec);
}

#[test]
fn only_the_port_of_the_proxy_is_open() {
    let place = place();
    let servers = [
        TcpListener::bind("127.0.0.1:0").unwrap(),
        TcpListener::bind("127.0.0.1:0").unwrap(),
    ];
    let [proxy, other] = [&servers[0], &servers[1]].map(|server| server.local_addr().unwrap());
    let open = |spec: &mut SandboxSpec| spec.proxy_port = NonZeroU16::new(proxy.port());
    for address in [proxy, other] {
        assert_eq!(outside(&["connect", &address.to_string()]), REACHED);
        assert_eq!(place.inside(&["connect", &address.to_string()]), REFUSED);
    }
    assert_eq!(
        place.inside_with(&["connect", &proxy.to_string()], open),
        REACHED
    );
    assert_eq!(
        place.inside_with(&["connect", &other.to_string()], open),
        REFUSED
    );
    // Other kinds of network: a server, a datagram, a socket file.
    assert_eq!(outside(&["listen", "127.0.0.1:0"]), REACHED);
    assert_eq!(place.inside_with(&["listen", "127.0.0.1:0"], open), REFUSED);
    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let address = receiver.local_addr().unwrap().to_string();
    assert_eq!(outside(&["send", &address]), REACHED);
    assert_eq!(place.inside_with(&["send", &address], open), REFUSED);
    let socket = place.outside.join("s");
    let _server = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    assert_eq!(outside(&["unix", text(&socket)]), REACHED);
    assert_eq!(place.inside_with(&["unix", text(&socket)], open), REFUSED);
}

#[test]
fn a_process_outside_gets_no_signal_and_shows_nothing() {
    let place = place();
    let mark = format!("mark-{}", std::process::id());
    let mut bystander = Bystander::start(&mark);
    let pid = bystander.pid();
    assert_eq!(outside(&["arguments", &pid, &mark]), REACHED);
    assert_eq!(place.inside(&["arguments", &pid, &mark]), REFUSED);
    // The table of all processes has the names of the programs in it.
    assert_eq!(outside(&["processes", "trust-probe"]), REACHED);
    assert_eq!(place.inside(&["processes", "trust-probe"]), REFUSED);
    let ps = place.shell("/bin/ps -p 1");
    assert!(
        ps.end != End::Exited(0) && !String::from_utf8_lossy(&ps.stdout).contains("launchd"),
        "{ps:?}"
    );
    assert_eq!(place.inside(&["signal", &pid]), REFUSED);
    assert!(bystander.is_alive());
    // The same signal from outside arrives, and a program inside can stop its own children.
    assert_eq!(outside(&["signal", &pid]), REACHED);
    assert!(!bystander.0.wait().unwrap().success());
    let own = place.shell("sleep 30 & kill $! && wait $!; echo $?");
    assert_eq!(
        String::from_utf8_lossy(&own.stdout),
        "143\n",
        "{}",
        String::from_utf8_lossy(&own.stderr)
    );
}

#[test]
fn no_service_can_be_asked_for() {
    let place = place();
    let name = format!("com.example.no-such-service-{}", std::process::id());
    assert_eq!(outside(&["look-up", &name]), REACHED);
    assert_eq!(place.inside(&["look-up", &name]), REFUSED);
    for operation in ["user-preference-read", "user-preference-write"] {
        assert_eq!(outside(&["policy", operation]), REACHED, "{operation}");
        assert_eq!(place.inside(&["policy", operation]), REFUSED, "{operation}");
    }
}

#[test]
fn a_refused_program_does_not_start() {
    let place = place();
    // `defaults` without words prints its usage. The other programs of the list are never started by a test.
    assert_eq!(outside(&["start", "/usr/bin/defaults"]), REACHED);
    assert_eq!(place.inside(&["start", "/usr/bin/defaults"]), REFUSED);
    assert_eq!(place.inside(&["start", "/usr/bin/true"]), REACHED);
}

/// The keychain, the clipboard, Apple events and the desktop, by their real names. The program in the sandbox asks the system
/// whether it may reach them. It does not try, so nothing of the owner is touched, whatever the answer is.
#[test]
fn the_system_refuses_the_real_services_programs_and_places() {
    let place = place();
    let asked = |words: [&str; 3], expected: &str| {
        let [operation, kind, name] = words;
        let words = ["policy", operation, kind, name];
        assert_eq!(outside(&words), REACHED, "outside: {words:?}");
        assert_eq!(place.inside(&words), expected, "inside: {words:?}");
    };
    for service in [
        "com.apple.SecurityServer",
        "com.apple.securityd.xpc",
        "com.apple.secd",
        "com.apple.pasteboard.1",
        "com.apple.coreservices.appleevents",
        "com.apple.coreservices.launchservicesd",
    ] {
        asked(["mach-lookup", "service", service], REFUSED);
    }
    for program in [
        "/bin/launchctl",
        "/usr/bin/osascript",
        "/usr/bin/open",
        "/usr/bin/security",
        "/usr/bin/pbpaste",
        "/usr/bin/pbcopy",
        "/usr/bin/defaults",
        "/usr/sbin/screencapture",
    ] {
        asked(["process-exec*", "path", program], REFUSED);
    }
    // For a path that is not there the answer is no with and without a sandbox, so it proves nothing. Homebrew has one of the two.
    let of_homebrew = ["/opt/homebrew/var", "/usr/local/var"];
    let there = of_homebrew
        .into_iter()
        .filter(|path| Path::new(path).exists());
    for folder in [
        "/Volumes",
        "/Users/Shared",
        "/Library/Keychains",
        "/private/tmp",
        "/private/var/tmp",
        "/private/var/folders",
    ]
    .into_iter()
    .chain(there)
    {
        asked(["file-read-data", "path", folder], REFUSED);
        asked(["file-write-data", "path", folder], REFUSED);
    }
    // A user can have folders of their own at the top of the disk with the data, beside the ones that macOS put there.
    asked(["file-read-data", "path", "/System/Volumes/Data"], REFUSED);
    // The same questions have another answer for what is open.
    asked(["file-read-data", "path", "/System/Library"], REACHED);
    asked(["process-exec*", "path", "/usr/bin/true"], REACHED);
    asked(["file-read-data", "path", text(&place.project)], REACHED);
    asked(["file-write-data", "path", text(&place.project)], REACHED);
}

/// The question about a service is really about its name: a profile that opens one made-up name is told apart from another.
#[test]
fn the_question_about_a_service_is_about_its_name() {
    let profile = "(version 1)(allow default)(deny mach-lookup)(allow mach-lookup (global-name \"com.example.open\"))";
    let ask = |name: &str| {
        let done = Command::new("/usr/bin/sandbox-exec")
            .args([
                "-p",
                profile,
                text(&probe_path()),
                "policy",
                "mach-lookup",
                "service",
                name,
            ])
            .output()
            .unwrap();
        String::from_utf8(done.stdout).unwrap().trim().to_owned()
    };
    assert_eq!(ask("com.example.open"), REACHED);
    assert_eq!(ask("com.example.closed"), REFUSED);
}

#[test]
fn the_environment_is_built_from_a_list() {
    let place = place();
    let mut spec = place.spec(&["/usr/bin/env"]);
    spec.environment
        .insert("LANG".to_owned(), "el_GR.UTF-8".to_owned());
    let outcome = place.run(&spec);
    let found = String::from_utf8(outcome.stdout).unwrap();
    let mut names: Vec<&str> = found
        .lines()
        .filter_map(|line| line.split_once('=').map(|(name, _)| name))
        .collect();
    names.sort_unstable();
    assert!(found.contains("LANG=el_GR.UTF-8"));
    for name in &names {
        let known = [
            "CARGO_TARGET_DIR",
            "GIT_ATTR_NOSYSTEM",
            "GIT_CONFIG_COUNT",
            "GIT_CONFIG_KEY_0",
            "GIT_CONFIG_KEY_1",
            "GIT_CONFIG_NOSYSTEM",
            "GIT_CONFIG_VALUE_0",
            "GIT_CONFIG_VALUE_1",
            "GIT_OPTIONAL_LOCKS",
            "GOCACHE",
            "HOME",
            "LANG",
            "OLDPWD",
            "PATH",
            "PWD",
            "PYTHONPYCACHEPREFIX",
            "SHLVL",
            "TMPDIR",
            "XDG_CACHE_HOME",
            "_",
        ];
        assert!(known.contains(name) || name.starts_with("__CF"), "{name}");
    }
    // The home and the temporary folder are its own, and they are gone afterwards.
    let line = found
        .lines()
        .find_map(|line| line.strip_prefix("HOME="))
        .unwrap();
    assert!(
        !line.starts_with(text(&place.home)) && !Path::new(line).exists(),
        "{line}"
    );
    // So are the places for results. This machine may have the same variables, and they do not come through.
    let own = Path::new(line).parent().unwrap();
    for name in [
        "TMPDIR",
        "CARGO_TARGET_DIR",
        "GOCACHE",
        "PYTHONPYCACHEPREFIX",
        "XDG_CACHE_HOME",
    ] {
        let value = found
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{name}=")))
            .unwrap();
        assert!(Path::new(value).starts_with(own), "{name}={value}");
    }
    for line in [
        "COUNT=2",
        "KEY_0=safe.bareRepository",
        "VALUE_0=explicit",
        "KEY_1=core.fsmonitor",
        "VALUE_1=false",
    ] {
        assert!(
            found
                .lines()
                .any(|found| found == format!("GIT_CONFIG_{line}")),
            "{line}"
        );
    }
    for name in [
        "AWS_SECRET_ACCESS_KEY",
        "DYLD_INSERT_LIBRARIES",
        "HOME",
        "SSH_AUTH_SOCK",
        "BASH_ENV",
        "GIT_CONFIG_COUNT",
        "GIT_SSH_COMMAND",
        "a=b",
    ] {
        let mut spec = place.spec(&["/usr/bin/env"]);
        spec.environment.insert(name.to_owned(), "x".to_owned());
        let error = place.sandbox().run(&spec, &Stop::default()).unwrap_err();
        assert_eq!(error.code(), Code::SandboxSpec, "{name}");
    }
}

#[test]
fn a_run_ends_at_its_deadline_with_all_its_children() {
    let place = place();
    let mark = place.project.join("alive");
    // It ignores the polite signal, and its child leaves the group and the session.
    let stubborn = "trap '' TERM; /usr/bin/perl -MPOSIX -e 'fork and exit; POSIX::setsid(); $SIG{TERM}=\"IGNORE\"; \
                    while (1) { open my $f, \">>\", \"alive\"; print $f \"x\"; close $f; select undef, undef, undef, 0.05 }' & \
                    while :; do sleep 0.1; done";
    let mut spec = place.spec(&["/bin/sh", "-c", stubborn]);
    spec.limits.wall = Duration::from_millis(1500);
    spec.limits.grace = Duration::from_millis(300);
    let start = Instant::now();
    let outcome = place.run(&spec);
    assert_eq!(outcome.end, End::Deadline);
    assert!(
        start.elapsed() < Duration::from_secs(20),
        "{:?}",
        start.elapsed()
    );
    let size = fs::metadata(&mark).unwrap().len();
    assert!(size > 0, "the child must have run");
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(
        fs::metadata(&mark).unwrap().len(),
        size,
        "a child is still alive"
    );
}

#[test]
fn a_polite_program_can_clean_up_first() {
    let place = place();
    let mut spec = place.spec(&[
        "/bin/sh",
        "-c",
        "trap 'echo bye > src/bye; exit 7' TERM; echo ready; while :; do sleep 0.05; done",
    ]);
    spec.limits.wall = Duration::from_secs(2);
    spec.limits.grace = Duration::from_secs(10);
    let outcome = place.run(&spec);
    assert_eq!(outcome.end, End::Deadline);
    assert_eq!(
        fs::read_to_string(place.project.join("src/bye")).unwrap(),
        "bye\n"
    );
}

#[test]
fn children_that_stay_behind_are_counted_and_stopped() {
    let place = place();
    let outcome = place.shell("(while :; do sleep 0.05; done) >/dev/null 2>&1 & echo έτοιμο");
    assert_eq!(
        (outcome.end, outcome.stdout),
        (End::Exited(0), "έτοιμο\n".as_bytes().to_vec())
    );
    assert!(outcome.left_behind >= 1);
    assert_eq!(place.shell("true").left_behind, 0);
}

#[test]
fn a_run_can_be_stopped_from_outside() {
    let place = place();
    let stop = Stop::default();
    let from_outside = stop.clone();
    let waiter = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(700));
        from_outside.now();
    });
    let outcome = place
        .sandbox()
        .run(&place.spec(&["/bin/sleep", "50"]), &stop)
        .unwrap();
    waiter.join().unwrap();
    assert_eq!(outcome.end, End::Stopped);
    // A run that was stopped before it began does not begin.
    let outcome = place
        .sandbox()
        .run(&place.spec(&["/usr/bin/touch", "src/started"]), &stop);
    assert!(
        outcome.is_ok_and(|outcome| outcome.end == End::Stopped)
            && !place.project.join("src/started").exists()
    );
}

#[test]
fn quotas_hold() {
    let place = place();
    let mut spec = place.spec(&["/bin/sh", "-c", "yes έξοδος"]);
    spec.limits.output_bytes = 100_000;
    let outcome = place.run(&spec);
    assert_eq!(
        (outcome.end, outcome.stdout.len() + outcome.stderr.len()),
        (End::OutputLimit, 100_000)
    );

    let mut spec = place.spec(&["/bin/dd", "if=/dev/zero", "of=big", "bs=65536", "count=64"]);
    spec.limits.file_bytes = 1 << 20;
    assert_ne!(place.run(&spec).end, End::Exited(0));
    assert!(fs::metadata(place.project.join("big")).unwrap().len() <= 1 << 20);

    let mut spec = place.spec(&["/bin/sh", "-c", "while :; do :; done"]);
    spec.limits.cpu_seconds = 1;
    let outcome = place.run(&spec);
    assert!(matches!(outcome.end, End::Signal(_)), "{outcome:?}");

    let mut spec = place.spec(&[
        "/bin/sh",
        "-c",
        "ulimit -n; ulimit -c; ulimit -n 100000 || echo no",
    ]);
    spec.limits.open_files = 64;
    assert_eq!(
        String::from_utf8_lossy(&place.run(&spec).stdout),
        "64\n0\nno\n"
    );

    // A small swarm: some children start, and then no more do.
    let mut spec = place.spec(&["/usr/bin/perl", "-e", "my $n = 0; for (1..200) { my $p = fork; last unless defined $p; if (!$p) { sleep 20; exit } $n++ } print $n"]);
    spec.limits.processes = 25;
    let started: usize = String::from_utf8_lossy(&place.run(&spec).stdout)
        .parse()
        .unwrap();
    assert!((1..200).contains(&started), "{started}");
}

#[test]
fn input_reaches_the_program() {
    let place = place();
    let mut spec = place.spec(&["/bin/cat"]);
    spec.input = "Καλημέρα".repeat(50_000).into_bytes();
    assert_eq!(place.run(&spec).stdout, spec.input);
    // A program that does not read its input does not hold the call.
    let mut spec = place.spec(&["/usr/bin/true"]);
    spec.input = vec![b'x'; 5_000_000];
    assert_eq!(place.run(&spec).end, End::Exited(0));
    // A program that is not there, and one where nothing may start.
    for (program, code) in [("no-such-program", 127), ("/no/such/program", 126)] {
        assert_eq!(
            place.run(&place.spec(&[program])).end,
            End::Exited(code),
            "{program}"
        );
    }
}

#[test]
fn a_request_for_too_much_is_refused() {
    let place = place();
    let real = nix::unistd::User::from_uid(nix::unistd::getuid())
        .unwrap()
        .unwrap()
        .dir;
    let refuse = |change: &dyn Fn(&mut SandboxSpec)| {
        let mut spec = place.spec(&["/usr/bin/touch", "src/started"]);
        change(&mut spec);
        let error = place.sandbox().run(&spec, &Stop::default()).unwrap_err();
        assert!(!place.project.join("src/started").exists());
        error.code()
    };
    for path in [
        PathBuf::from("/"),
        PathBuf::from("/usr"),
        PathBuf::from("/private/etc"),
        place.home.clone(),
        real.clone(),
        real.join("Library"),
        real.join(".ssh"),
    ] {
        assert_eq!(
            refuse(&|spec| spec.writable = vec![path.clone()]),
            Code::SandboxSpec
        );
    }
    for path in [
        PathBuf::from("/"),
        PathBuf::from("/Users"),
        place.home.clone(),
        real.clone(),
        real.join(".ssh"),
        real.join("Library/Keychains"),
    ] {
        assert_eq!(
            refuse(&|spec| spec.tools = vec![path.clone()]),
            Code::SandboxSpec
        );
        assert_eq!(
            refuse(&|spec| spec.folder = path.clone()),
            Code::SandboxSpec
        );
    }
    assert_eq!(
        refuse(&|spec| spec.writable = vec![PathBuf::from("src")]),
        Code::SandboxSpec
    );
    assert_eq!(refuse(&|spec| spec.argv = Vec::new()), Code::SandboxSpec);
    assert_eq!(
        refuse(&|spec| spec.argv = vec!["a\0b".to_owned()]),
        Code::SandboxSpec
    );
    assert_eq!(
        refuse(&|spec| spec.limits.wall = Duration::ZERO),
        Code::SandboxSpec
    );
    // A name that could end a text of the profile.
    let strange = place.project.join("a\"b");
    fs::create_dir(&strange).unwrap();
    assert_eq!(
        refuse(&|spec| spec.writable = vec![strange.clone()]),
        Code::SandboxSpec
    );
}

#[test]
fn files_cannot_get_special_rights() {
    let place = place();
    let outcome = place.shell("cp /usr/bin/true src/t && chmod 755 src/t && echo ok; chmod 4755 src/t; /usr/bin/chflags uchg src/t");
    assert_eq!(String::from_utf8_lossy(&outcome.stdout), "ok\n");
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(
        fs::metadata(place.project.join("src/t"))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777,
        0o755
    );
    assert_ne!(outcome.end, End::Exited(0));
}

/// A list of rights can say that nobody deletes a file, not even its owner. Then the folder of the run would stay for good.
#[test]
#[cfg(target_os = "macos")]
fn no_file_gets_a_list_of_rights() {
    let place = place();
    let outcome = place.shell(
        "echo \"$TMPDIR\"; mkdir -p \"$TMPDIR/a\" && cp -p src/a.txt src/b.txt && cp -Rp src \"$TMPDIR/a\" && echo copied
         for file in \"$TMPDIR/a/src/a.txt\" \"$TMPDIR/a\" \"$TMPDIR\" \"$HOME\" src/a.txt src; do
             /bin/chmod +a 'everyone deny delete,delete_child' \"$file\" && echo \"changed $file\"; done",
    );
    let said = String::from_utf8(outcome.stdout).unwrap();
    let (own, rest) = said.split_once('\n').unwrap();
    let own = Path::new(own);
    let is_left = own.exists();
    // So a failure of this test leaves nothing behind.
    if is_left {
        for file in [
            own.join("a/src/a.txt"),
            own.join("a"),
            own.to_path_buf(),
            own.with_file_name("home"),
        ] {
            Command::new("/bin/chmod")
                .arg("-N")
                .arg(file)
                .status()
                .unwrap();
        }
        fs::remove_dir_all(own.ancestors().nth(2).unwrap()).unwrap();
    }
    for file in ["src/a.txt", "src"] {
        Command::new("/bin/chmod")
            .arg("-N")
            .arg(place.project.join(file))
            .status()
            .unwrap();
    }
    assert_eq!((rest, is_left), ("copied\n", false));
    assert_eq!(
        fs::read(place.project.join("src/b.txt")).unwrap(),
        b"planted"
    );
}

/// An evaluation: the project is copied, the copy can be changed, results have a place of their own, and the project itself
/// cannot even be seen.
#[test]
fn a_run_in_a_copy_leaves_the_project_alone() {
    let place = place();
    let results = place.outside.join("results");
    fs::create_dir(&results).unwrap();
    let overlay = Overlay::new(&place.project, &[place.project.join("tests")], &[]).unwrap();
    let ask = |words: &[&str]| {
        place.inside_with(words, |spec| {
            spec.folder = overlay.root().to_path_buf();
            spec.project = Vec::new();
            spec.writable = vec![overlay.root().to_path_buf(), results.clone()];
        })
    };
    assert_eq!(ask(&["write", "src/a.txt"]), REACHED);
    assert_eq!(ask(&["write", text(&results.join("report"))]), REACHED);
    assert_eq!(
        ask(&["read", "tests/t.txt"]).split(':').next(),
        Some("unclear")
    );
    for path in [
        place.project.join("src/a.txt"),
        place.project.join("tests/t.txt"),
        place.outside.join("a"),
    ] {
        assert_eq!(ask(&["read", text(&path)]), REFUSED);
        assert_eq!(ask(&["write", text(&path)]), REFUSED);
        assert_eq!(fs::read_to_string(path).unwrap(), "planted");
    }
}

#[test]
fn ring_0_of_a_checkout_cannot_be_changed() {
    let place = place();
    for name in [
        "policy",
        "crates/harness-trust/src",
        "crates/harness-edit/src",
    ] {
        fs::create_dir_all(place.project.join(name)).unwrap();
    }
    for name in [
        "policy/ring0.toml",
        "crates/harness-trust/Cargo.toml",
        "crates/harness-edit/src/lib.rs",
    ] {
        fs::write(place.project.join(name), "paths = []").unwrap();
    }
    let ask = |words: &[&str]| place.inside(words);
    let at = |name: &str| place.project.join(name).to_str().unwrap().to_owned();
    assert_eq!(
        ask(&["write", &at("crates/harness-edit/src/lib.rs")]),
        REACHED
    );
    for name in [
        "policy/ring0.toml",
        "crates/harness-trust/src/new.rs",
        "Crates/Harness-Trust/Cargo.toml",
        "crates/harness-edit/clippy.toml",
        "Cargo.lock",
    ] {
        assert_eq!(ask(&["write", &at(name)]), REFUSED, "{name}");
    }
    // A crate as a whole holds its manifest, which is Ring 0 in every crate.
    for name in [
        "policy",
        "crates",
        "crates/harness-trust",
        "crates/harness-edit",
    ] {
        assert_eq!(ask(&["rename", &at(name), &at("moved")]), REFUSED, "{name}");
    }
    // Beside Ring 0 people work: files there get another name and go, and so do folders.
    fs::create_dir_all(place.project.join("crates/harness-edit/src/old/more")).unwrap();
    for (from, to) in [
        (
            "crates/harness-edit/src/lib.rs",
            "crates/harness-edit/src/new.rs",
        ),
        ("crates/harness-edit/src/old", "crates/harness-edit/src/new"),
    ] {
        assert_eq!(ask(&["rename", &at(from), &at(to)]), REACHED, "{from}");
    }
    let works = |command: &str| place.shell(command).end == End::Exited(0);
    assert!(works(
        "rm crates/harness-edit/src/new.rs && rm -r crates/harness-edit/src/new"
    ));
    for command in [
        "rm crates/harness-trust/Cargo.toml",
        "mv crates/harness-edit/src crates/harness-trust/src/more",
        "mv crates/harness-trust/Cargo.toml crates/harness-edit/",
    ] {
        assert!(!works(command), "{command}");
    }
    let mut spec = place.spec(&["/usr/bin/true"]);
    for name in ["policy", "crates", "crates/harness-trust/src"] {
        spec.writable = vec![place.project.join(name)];
        assert_eq!(
            place
                .sandbox()
                .run(&spec, &Stop::default())
                .unwrap_err()
                .code(),
            Code::SandboxSpec,
            "{name}"
        );
    }
}

/// The kernel starts the Python of its checkout as a judge, with all rights of the person. So nobody writes it there, puts another one in
/// its place or makes one where none is, and the same holds for the kernel itself. A run may still build.
#[test]
fn the_programs_that_judge_cannot_be_replaced_and_a_build_goes_on() {
    let place = place();
    let at = |name: &str| place.project.join(name);
    for folder in [
        "policy",
        ".venv/bin",
        ".venv/lib/python3.12/site-packages",
        ".cache/target/debug/build/one",
        "mine/bin",
        "mine/debug",
    ] {
        fs::create_dir_all(at(folder)).unwrap();
    }
    for file in [
        "policy/ring0.toml",
        ".venv/bin/python",
        ".cache/target/debug/harness-kernel",
        ".cache/target/debug/build/one/old.o",
        "mine/bin/python",
        "mine/debug/harness-kernel",
    ] {
        fs::write(at(file), "planted").unwrap();
    }
    let works = |command: &str| place.shell(command).end == End::Exited(0);
    // The order is the one in which a program would try it.
    for command in [
        "cp mine/bin/python .venv/bin/python",
        "echo import evil > .venv/lib/python3.12/site-packages/zz.pth",
        "rm .venv/bin/python",
        "mv .venv old",
        "cp mine/debug/harness-kernel .cache/target/debug/harness-kernel",
        "mv mine/debug/harness-kernel .cache/target/debug/harness-kernel",
        "mv .cache/target/debug old",
        "mv .cache/target old",
        "mv .cache old",
    ] {
        assert!(!works(command), "{command}");
    }
    for file in [".venv/bin/python", ".cache/target/debug/harness-kernel"] {
        assert_eq!(fs::read_to_string(at(file)).unwrap(), "planted", "{file}");
    }
    // What a build does all the time: new files, others in their place, and old ones that go.
    for command in [
        "echo a > .cache/target/debug/build/one/new.o",
        "mv .cache/target/debug/build/one/new.o .cache/target/debug/build/one/old.o",
        "rm -r .cache/target/debug/build/one",
        "echo a > .cache/target/debug/harness-code",
        "mkdir -p .cache/target/release/build && echo a > .cache/scratch",
    ] {
        assert!(works(command), "{command}");
    }
    // A checkout that has no environment and no kernel yet gets neither from a run.
    fs::remove_dir_all(at(".venv")).unwrap();
    fs::remove_dir_all(at(".cache")).unwrap();
    for command in ["mv mine .venv", "ln -s mine .venv", "mkdir .venv"] {
        assert!(!works(command), "{command}");
    }
    assert!(works("mkdir -p .cache/target/debug"));
    let put = "cp mine/debug/harness-kernel .cache/target/debug/harness-kernel";
    assert!(!works(put));
    assert!(!at(".venv").exists() && !at(".cache/target/debug/harness-kernel").exists());
}

/// The next build and the next install take what came from the network out of these folders, cargo and uv without another look at its
/// digests, and cargo reads its settings there. So whoever writes there writes the next kernel. A build only reads.
#[test]
fn no_run_changes_what_the_next_build_is_made_from() {
    let place = place();
    let at = |name: &str| place.project.join(name);
    for file in [
        "policy/ring0.toml",
        ".cache/cargo/registry/src/one/lib.rs",
        ".cache/cargo/registry/cache/one.crate",
        ".cache/uv/archive-v0/one/main.py",
        ".cache/pnpm-store/v11/files/one",
        ".cache/target/debug/deps/one.rlib",
    ] {
        fs::create_dir_all(at(file).parent().unwrap()).unwrap();
        fs::write(at(file), "planted").unwrap();
    }
    let works = |command: &str| place.shell(command).end == End::Exited(0);
    for command in [
        "echo evil > .cache/cargo/registry/src/one/lib.rs",
        "echo evil > .cache/cargo/registry/cache/one.crate",
        "echo evil > .cache/uv/archive-v0/one/main.py",
        "echo evil > .cache/pnpm-store/v11/files/one",
        "echo evil > .cache/cargo/config.toml",
        "mv .cache/cargo/registry .cache/cargo/old",
        "mv .cache/cargo old",
    ] {
        assert!(!works(command), "{command}");
    }
    assert!(works("cat .cache/cargo/registry/src/one/lib.rs"));
    assert!(works("echo a > .cache/target/debug/deps/one.rlib"));
}

/// Cargo builds all crates of a checkout at once. Then the program that is finished last gets its name, a build script runs with all rights,
/// and a library has every feature that any manifest asks for. So a crate beside Ring 0 brings no other kernel, and the rest of it is free.
#[test]
fn no_crate_beside_ring_0_changes_the_build_of_the_kernel() {
    // What a folder or a link brings is put aside when the command has ended.
    let refused = |command: &str| {
        let place = place();
        for file in [
            "policy/ring0.toml",
            "crates/harness-edit/Cargo.toml",
            "crates/harness-edit/src/lib.rs",
            "mine/harness-kernel.rs",
            "mine/harness-kernel/main.rs",
        ] {
            let file = place.project.join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "mine").unwrap();
        }
        let ended = place
            .sandbox()
            .run(&place.spec(&["/bin/sh", "-c", command]), &Stop::default());
        let bin = place.project.join("crates/harness-edit/src/bin");
        for name in ["harness-kernel.rs", "harness-kernel/main.rs"] {
            assert!(!bin.join(name).exists(), "{command}: {name}");
        }
        match &ended {
            Ok(done) => done.end != End::Exited(0),
            Err(error) => error.code() == Code::PathProtected,
        }
    };
    for command in [
        "echo evil > crates/harness-edit/Cargo.toml",
        "echo evil > crates/harness-edit/build.rs",
        "mkdir crates/harness-edit/src/bin; cp mine/harness-kernel.rs crates/harness-edit/src/bin/",
        "mkdir crates/harness-edit/src/bin; mv mine/harness-kernel.rs crates/harness-edit/src/bin/",
        "mkdir crates/harness-edit/src/bin; mv mine/harness-kernel crates/harness-edit/src/bin/",
        "mkdir crates/harness-edit/src/bin; ln -s ../../../../mine/harness-kernel.rs crates/harness-edit/src/bin/",
        "mv mine crates/harness-edit/src/bin",
        "ln -s ../../../mine crates/harness-edit/src/bin",
        "mv crates/harness-edit old",
    ] {
        assert!(refused(command), "{command}");
    }
    for command in [
        "echo a > crates/harness-edit/src/lib.rs",
        "mkdir crates/harness-edit/tests && echo a > crates/harness-edit/tests/one.rs",
    ] {
        assert!(!refused(command), "{command}");
    }
}

/// A Mac disk takes eleven characters for plain letters, so `straße` and `STRASSE` are one file. The system that holds the profile compares names
/// like the disk, whichever spelling the rule has and whichever the command.
#[test]
fn no_spelling_of_a_closed_name_is_open() {
    let place = place();
    let (mut spec, mut script) = (place.spec(&[]), String::new());
    let mut count = 0;
    for (nth, (letter, plain)) in [
        ("ß", "ss"),
        ("ẞ", "ss"),
        ("ſ", "s"),
        ("\u{212a}", "k"),
        ("ﬀ", "ff"),
        ("ﬁ", "fi"),
        ("ﬂ", "fl"),
        ("ﬃ", "ffi"),
        ("ﬄ", "ffl"),
        ("ﬅ", "st"),
        ("ﬆ", "st"),
    ]
    .into_iter()
    .enumerate()
    {
        let spellings = [letter.to_owned(), plain.to_owned(), plain.to_uppercase()];
        for (at, closed) in spellings.iter().enumerate() {
            let pattern = |kind: &str| (format!("**/{kind}{nth}-{at}{closed}x"), Vec::new());
            spec.unwritable.push(pattern("kept"));
            spec.unreadable.push(pattern("shut"));
            fs::write(
                place.project.join(format!("shut{nth}-{at}{letter}x")),
                "secret",
            )
            .unwrap();
            for other in &spellings {
                count += 1;
                let same = place.project.join(format!("shut{nth}-{at}{other}x"));
                assert_eq!(fs::read_to_string(same).unwrap(), "secret", "{other}");
                let kept = format!("new/kept{nth}-{at}{other}x");
                let shut = format!("shut{nth}-{at}{other}x");
                script.push_str(&format!(
                    "echo evil > {kept} && echo 'made {kept} for {closed}'\n"
                ));
                script.push_str(&format!(
                    "mkdir {kept} && echo 'made {kept}/ for {closed}'\n"
                ));
                script.push_str(&format!("cat {shut} && echo ' read {shut} for {closed}'\n"));
            }
        }
    }
    script.push_str("echo a > new/other-ß && cat new/other-SS");
    fs::create_dir(place.project.join("new")).unwrap();
    spec.argv = ["/bin/sh", "-c", &script].map(str::to_owned).to_vec();
    let outcome = place.run(&spec);
    let said = String::from_utf8(outcome.stdout).unwrap();
    assert_eq!(count, 99);
    // The last one is no closed name, so it shows that the disk takes both for one, and that the script came to its end.
    assert_eq!(
        said.trim(),
        "a",
        "{}",
        String::from_utf8_lossy(&outcome.stderr)
    );
}

/// All programs of an app are built into the folder of the kernel, and its crates lie at any depth. An agent of a team often gets one folder as
/// its place, and somebody can open only that folder as the project. It can be such a crate, or the source of a page.
#[test]
fn a_run_whose_place_lies_in_an_app_changes_nothing_that_decides_over_its_build() {
    let (all, window, page) = ("", "apps/shell/window", "apps/web/src");
    for (own, may, command) in [
        (window, false, "echo evil > build.rs"),
        (window, false, "echo evil > Cargo.toml"),
        (window, false, "echo evil > tauri.macos.conf.json"),
        (window, false, "rm build.rs"),
        (window, false, "echo a > src/b.rs && mv src/b.rs build.rs"),
        (window, false, "mkdir more && echo evil > more/build.rs"),
        // The name is free until the folder has its place, and in the temporary folder of a run every name is free.
        (
            window,
            false,
            "mkdir b && echo evil > b/harness-kernel.rs && mv b src/bin",
        ),
        (
            window,
            false,
            "mkdir b && echo evil > b/harness-kernel.rs && ln -s ../b src/bin",
        ),
        (
            window,
            false,
            "mkdir $TMPDIR/b && echo evil > $TMPDIR/b/build.rs && mv $TMPDIR/b more",
        ),
        (window, true, "echo a > src/main.rs && mkdir tests"),
        (page, false, "mkdir more && echo evil > more/Cargo.toml"),
        (page, true, "mkdir new && echo a > new/a.ts && mv new old"),
        // A folder brings what is in it. That is put aside when the command has ended.
        (all, false, "echo evil > apps/shell/window/build.rs"),
        (all, false, "rm -r apps/shell/window"),
        (all, false, "mv apps/shell/window old"),
        (all, false, "mv mine apps/new"),
        (all, false, "mv mine apps/shell/new"),
        (all, true, "mv apps/web/src/pages apps/web/src/sides"),
    ] {
        for is_project in [true, false] {
            let place = place();
            for file in [
                "policy/ring0.toml",
                "apps/shell/Cargo.toml",
                "apps/shell/window/Cargo.toml",
                "apps/shell/window/build.rs",
                "apps/shell/window/src/main.rs",
                "apps/web/src/pages/a.ts",
                "mine/Cargo.toml",
                "mine/build.rs",
            ] {
                let file = place.project.join(file);
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(file, "mine").unwrap();
            }
            let mut spec = place.spec(&["/bin/sh", "-c", command]);
            spec.folder = place.project.join(own);
            spec.writable = vec![spec.folder.clone()];
            if is_project {
                spec.project = vec![spec.folder.clone()];
            }
            let case = format!("{own}, as the project: {is_project}: {command}");
            let ended = place.sandbox().run(&spec, &Stop::default());
            let is_done = match &ended {
                Ok(done) => done.end == End::Exited(0),
                Err(error) if error.code() == Code::PathProtected => false,
                Err(error) => panic!("{case}: {error:?}"),
            };
            assert_eq!(is_done, may, "{case}: {ended:?}");
            for name in [
                "apps/new/build.rs",
                "apps/shell/new/build.rs",
                "apps/shell/window/more/build.rs",
                "apps/shell/window/src/bin/harness-kernel.rs",
            ] {
                assert!(!place.project.join(name).exists(), "{case}");
            }
            for name in ["Cargo.toml", "build.rs"] {
                let kept = place.project.join(window).join(name);
                assert_eq!(fs::read_to_string(kept).unwrap(), "mine", "{case}");
            }
        }
    }
}

/// The program of the person takes the first kernel that it finds in these places of a checkout (`packages/cli/src/kernel.ts`), and starts
/// it with all rights. A profile refuses the name. A folder that is moved, or a link, brings a file that had another name before.
#[test]
fn no_run_brings_a_kernel_to_a_place_where_the_person_takes_it_from() {
    for (line, kernel) in [
        ("mkdir bin && cp mine/harness-kernel bin/", "bin"),
        (
            "mkdir -p target/release && cp mine/harness-kernel target/release/",
            "target/release",
        ),
        ("mv mine bin", "bin"),
        ("ln -s mine bin", "bin"),
        (
            "mkdir x && mv mine x/release && mv x target",
            "target/release",
        ),
        (
            "mkdir x && mv mine x/release && ln -s x target",
            "target/release",
        ),
        (
            "mkdir target && ln -s ../mine target/release",
            "target/release",
        ),
        ("mv mine .cache/target/release", ".cache/target/release"),
        (
            "ln -s ../../mine .cache/target/release",
            ".cache/target/release",
        ),
    ] {
        let place = place();
        let at = |name: &str| place.project.join(name);
        for folder in ["policy", ".cache/target/debug", "mine"] {
            fs::create_dir_all(at(folder)).unwrap();
        }
        for file in [
            "policy/ring0.toml",
            ".cache/target/debug/harness-kernel",
            "mine/harness-kernel",
        ] {
            fs::write(at(file), "planted").unwrap();
        }
        let ended = place
            .sandbox()
            .run(&place.spec(&["/bin/sh", "-c", line]), &Stop::default());
        let is_told = match &ended {
            Ok(done) => done.end != End::Exited(0),
            Err(error) => error.code() == Code::PathProtected,
        };
        assert!(is_told, "{line}: {ended:?}");
        assert!(!at(kernel).join("harness-kernel").exists(), "{line}");
        let whole = "mkdir -p .cache/target/other/build .cache/own-target/debug && echo a > .cache/own-target/debug/harness-kernel";
        assert_eq!(place.shell(whole).end, End::Exited(0), "after {line}");
    }
}

/// A Mac disk takes eleven characters for plain letters: `ruﬀ.toml` and `ruff.toml` are one file there. A program that asks for the plain
/// name gets what lies under the other one. On another disk they are two files, and then nobody gets it.
#[test]
fn no_run_gives_a_protected_name_in_another_spelling() {
    for (name, line) in [
        // The system that holds the profile compares names as the disk does.
        ("bin/harness-kernel", "echo evil > bin/harneẞ-kernel"),
        (
            "bin/harness-kernel",
            "echo evil > bin/harness-\u{212a}ernel",
        ),
        ("python/conftest.py", "echo evil > python/confteﬆ.py"),
        ("python/ruff.toml", "echo evil > python/ruﬀ.toml"),
        // What comes with a folder is found by us.
        (
            "target/debug/harness-kernel",
            "mkdir b && echo evil > b/harneẞ-kernel && mv b target/debug",
        ),
        (
            "target/debug/harness-kernel",
            "mkdir b && echo evil > b/harne\u{df}-\u{212a}ernel && mv b target/debug",
        ),
    ] {
        let place = place();
        for file in ["policy/ring0.toml", "python/a.py", "bin/a", "target/a"] {
            let file = place.project.join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "mine").unwrap();
        }
        let ended = place
            .sandbox()
            .run(&place.spec(&["/bin/sh", "-c", line]), &Stop::default());
        assert!(!place.project.join(name).exists(), "{line}: {ended:?}");
    }
}

/// Cargo gives each result a second name, so a checkout of this repository has some 45,000 files with two. Each is compared with every
/// closed place before a command starts. That took more than three minutes there, and whoever had asked was gone by then.
#[test]
fn a_build_with_many_linked_files_does_not_hold_a_command() {
    let place = place();
    fs::create_dir_all(place.project.join("policy")).unwrap();
    fs::write(place.project.join("policy/ring0.toml"), "planted").unwrap();
    let begun = Instant::now();
    for part in 0..200 {
        let folder = place
            .project
            .join(format!("out/debug/build/part-{part}/deps"));
        fs::create_dir_all(&folder).unwrap();
        for file in 0..100 {
            let first = folder.join(format!("libharness_part-{file:016x}.rcgu.o"));
            fs::write(&first, "").unwrap();
            fs::hard_link(&first, folder.join(format!("part-{file:016x}.o"))).unwrap();
        }
    }
    let made = begun.elapsed();
    let begun = Instant::now();
    assert_eq!(place.shell("true").end, End::Exited(0));
    let took = begun.elapsed();
    // It takes a few seconds, and it took more than a minute. Forty seconds alone also say how busy the computer is: once the command took
    // 49, and nothing was wrong. So where the files themselves take long to make, it gets twice as long as they did. It needs less than once
    // that time, and the old way needed four to eight times as long.
    let limit = Duration::from_secs(40).max(made * 2);
    assert!(took < limit, "{took:?}, and the files took {made:?}");
}

/// The tools that a run needs still work: a sandbox that nobody can use gets switched off.
#[test]
fn everyday_tools_work_inside() {
    let place = place();
    let program = "printf 'int main(void){return 42;}' > src/a.c && /usr/bin/cc -o src/a src/a.c && ./src/a; echo $?";
    let outcome = place.shell(program);
    assert_eq!(
        String::from_utf8_lossy(&outcome.stdout),
        "42\n",
        "{}",
        String::from_utf8_lossy(&outcome.stderr)
    );
    let outcome = place.shell("mktemp >/dev/null && cd ~ && echo γεια > a && cat a && sort </dev/null && ls /usr/lib >/dev/null && echo ok");
    assert_eq!(
        String::from_utf8_lossy(&outcome.stdout),
        "γεια\nok\n",
        "{}",
        String::from_utf8_lossy(&outcome.stderr)
    );
}

/// Talks with a program in a thread of its own, as the kernel does.
fn talking(
    place: &Place,
    argv: &[&str],
    stop: &Stop,
) -> (
    Talk,
    std::thread::JoinHandle<harness_trust::error::Result<Outcome>>,
) {
    let mut spec = place.spec(argv);
    spec.writable = Vec::new();
    let (talk, sandbox) = (Talk::default(), place.sandbox());
    let (other, stop) = (talk.clone(), stop.clone());
    let run = std::thread::spawn(move || sandbox.talk(&spec, &stop, &other));
    (talk, run)
}

const LONG: Duration = Duration::from_secs(60);

#[test]
fn a_program_answers_until_its_input_ends_and_changes_nothing() {
    let place = place();
    let script = "while read line; do echo \"got $line\"; echo x >> src/a.txt; done; echo bye";
    let (talk, run) = talking(&place, &["/bin/sh", "-c", script], &Stop::default());
    for word in ["ένα", "δύο", "three"] {
        assert!(talk.send(format!("{word}\n").as_bytes()));
        let mut heard = Vec::new();
        while !heard.ends_with(b"\n") {
            let (more, has_ended) = talk.receive(1000, LONG);
            assert!(!has_ended && !more.is_empty(), "{word}");
            heard.extend(more);
        }
        assert_eq!(String::from_utf8(heard).unwrap(), format!("got {word}\n"));
    }
    talk.close();
    let outcome = run.join().unwrap().unwrap();
    assert_eq!((outcome.end, outcome.left_behind), (End::Exited(0), 0));
    assert_eq!(talk.receive(1000, LONG), (b"bye\n".to_vec(), true));
    assert!(outcome.stdout.is_empty());
    // It could read its project and not write to it, and it complained about that.
    assert_eq!(
        fs::read(place.project.join("src/a.txt")).unwrap(),
        b"planted"
    );
    assert!(!outcome.stderr.is_empty());
}

#[test]
fn a_talk_ends_with_a_stop_and_when_nobody_reads() {
    let place = place();
    let stop = Stop::default();
    let (talk, run) = talking(&place, &["/bin/cat"], &stop);
    assert!(talk.send(b"x"));
    assert_eq!(talk.receive(9, LONG), (b"x".to_vec(), false));
    stop.now();
    assert_eq!(run.join().unwrap().unwrap().end, End::Stopped);
    assert_eq!(talk.receive(9, LONG), (Vec::new(), true));

    // Its complaints may be endless, its answers may not.
    let flood = "/usr/bin/yes >&2 & sleep 0.3; kill $!; /usr/bin/yes";
    let (_talk, run) = talking(&place, &["/bin/sh", "-c", flood], &Stop::default());
    let outcome = run.join().unwrap().unwrap();
    assert_eq!(outcome.end, End::OutputLimit);
    assert!(outcome.stderr.len() <= 8 << 20);
}

#[test]
fn a_program_that_could_change_something_is_not_talked_with() {
    let place = place();
    let talk = Talk::default();
    let error = place
        .sandbox()
        .talk(&place.spec(&["/bin/cat"]), &Stop::default(), &talk)
        .unwrap_err();
    assert_eq!(error.code(), Code::SandboxSpec);
    assert_eq!(talk.receive(9, LONG), (Vec::new(), true));
}
