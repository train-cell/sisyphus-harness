//! The program `docker` of the owner. It starts outside of the sandbox, because a sandbox has no way to the socket of Docker, and whoever has
//! that socket has this computer. So the kernel writes each word of it, and it finds nothing of the person: no settings, no context, no
//! program that helps with passwords.

use super::container::LABEL;
use super::run::{Captured, Stop, watch};
use super::streams::only_streams_and;
use super::wall::unavailable;
use crate::error::{Code, Result, io_error};
use crate::place::Refusal;
use harness_protocol::contracts_generated::place_generated::PlaceContainer;
use nix::sys::signal::{Signal, killpg};
use nix::unistd::{Pid, getuid};
use serde::{Deserialize, Serialize};
use std::fs::{self, Metadata};
use std::os::fd::RawFd;
use std::os::unix::fs::{FileTypeExt, MetadataExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

/// Where the program may be. The `PATH` of the kernel is not asked: a project could have put a folder into it.
const PROGRAMS: [&str; 4] = [
    "/usr/local/bin/docker",
    "/opt/homebrew/bin/docker",
    "/usr/bin/docker",
    "/Applications/Docker.app/Contents/Resources/bin/docker",
];
/// Where it may listen. A place in a home is named by the owner, and not looked for.
const SOCKETS: [&str; 2] = ["/var/run/docker.sock", "/run/docker.sock"];
/// So long a daemon may take to say that it is there.
const HELLO: Duration = Duration::from_secs(5);
/// So long any other short question to it.
pub(super) const CALL: Duration = Duration::from_secs(20);
/// What a short answer can have.
const ANSWER: usize = 64 << 10;
/// No system follows more links than about so many.
const MOST_LINKS: usize = 40;
/// So much of a complaint is shown.
const SHOWN: usize = 300;

/// The program and the socket. Both stand in the record of a container, so a later kernel asks the same daemon.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Client {
    program: PathBuf,
    socket: PathBuf,
}

/// The answer to a short question.
struct Answer {
    is_good: bool,
    stdout: String,
    complaint: String,
}

/// Whoever can write the project could have made what lies there. They could also let a link there lead to something else tomorrow, so the
/// place of the name counts as much as what it leads to today.
fn is_outside(path: &Path, project: &Path) -> bool {
    let (Ok(real), Some(Ok(folder))) = (path.canonicalize(), path.parent().map(Path::canonicalize))
    else {
        return false;
    };
    !real.starts_with(project) && !folder.starts_with(project)
}

/// Root or this user. Whoever else has the program or the socket would have this computer with the rights of this user.
fn is_trusted(owner: u32, user: u32) -> bool {
    [0, user].contains(&owner)
}

/// Nobody else can take a name out of this folder or put another one in its place. With the sticky bit everybody can add a name, and take
/// only their own. A group may write to it: Homebrew and `/Applications` have that for the administrators, who can do everything here anyway.
fn keeps_its_names(folder: &Metadata, user: u32) -> bool {
    let mode = folder.mode();
    is_trusted(folder.uid(), user) && (mode & 0o002 == 0 || mode & 0o1000 != 0)
}

/// The program is asked for again by its name for as long as a container may be there. So nobody else may be able to change it or to put
/// another one in its place: not in its folder, not in one above it, and not in those of the links that lead to it.
fn is_safe_program(path: &Path, user: u32) -> bool {
    let is_kept = |way: &Path| {
        let mut above = way.ancestors().skip(1);
        above.all(|folder| fs::metadata(folder).is_ok_and(|meta| keeps_its_names(&meta, user)))
    };
    let mut way = path.to_path_buf();
    for _ in 0..MOST_LINKS {
        if !is_kept(&way) {
            return false;
        }
        let Ok(next) = fs::read_link(&way) else {
            // One of the folders can be a link too.
            let Ok(real) = way.canonicalize() else {
                return false;
            };
            let is_own = |meta: Metadata| is_trusted(meta.uid(), user) && meta.mode() & 0o022 == 0;
            return is_kept(&real) && fs::metadata(&real).is_ok_and(is_own);
        };
        way = way.parent().unwrap_or(Path::new("/")).join(next);
    }
    false
}

impl Client {
    /// Finds both, or says in plain words which one is missing. Neither may lie in the project, and nobody else may have them.
    pub(super) fn of(place: &PlaceContainer, project: &Path) -> Result<Self> {
        Self::of_user(place, project, getuid().as_raw())
    }

    fn of_user(place: &PlaceContainer, project: &Path, user: u32) -> Result<Self> {
        let is_file = |path: &Path| path.is_file();
        let program = match &place.program {
            Some(named) => Some(PathBuf::from(&named.0)).filter(|path| is_file(path)),
            None => PROGRAMS
                .map(PathBuf::from)
                .into_iter()
                .find(|path| is_file(path)),
        };
        let program = program.ok_or_else(|| {
            unavailable(
                "Docker is not installed: its program is at none of the usual places, and not where the entry of the place says",
            )
        })?;
        let is_socket =
            |path: &Path| fs::metadata(path).is_ok_and(|found| found.file_type().is_socket());
        let socket = match &place.socket {
            Some(named) => Some(PathBuf::from(&named.0)).filter(|path| is_socket(path)),
            None => SOCKETS
                .map(PathBuf::from)
                .into_iter()
                .find(|path| is_socket(path)),
        };
        let socket = socket.ok_or_else(|| {
            unavailable("Docker is not running: its socket is not there. Start Docker, or name the socket in the entry of the place")
        })?;
        let both = [
            (&program, "the program of Docker lies in the project"),
            (&socket, "the socket of Docker lies in the project"),
        ];
        for (path, why) in both {
            if !is_outside(path, project) {
                return Err(Refusal::new("ERR_PROGRAM", why).into());
            }
        }
        if !is_safe_program(&program, user) {
            let why = "others can change the program of Docker, or put another one in its place";
            return Err(Refusal::new("ERR_PROGRAM", why).into());
        }
        if !fs::metadata(&socket).is_ok_and(|meta| is_trusted(meta.uid(), user)) {
            let why = "the socket of Docker belongs to somebody else";
            return Err(Refusal::new("ERR_PROGRAM", why).into());
        }
        Ok(Self { program, socket })
    }

    /// The daemon answers, and it has the image. Nothing is ever downloaded.
    pub(super) fn check(&self, home: &Path, image: &str, stop: &Stop) -> Result<()> {
        let hello = ["version", "--format", "{{.Server.Version}}"];
        let hello = self.ask(home, &hello, HELLO, stop)?;
        if !hello.is_good {
            let text = format!("Docker does not answer: {}", hello.complaint);
            return Err(unavailable(&text));
        }
        let image_there = ["image", "inspect", "--format", "{{.Id}}", image];
        if !self.ask(home, &image_there, CALL, stop)?.is_good {
            // An answer of the kernel has 200 characters, and this one has to have the whole name.
            let text = format!(
                "the image is not on this computer. The owner fetches it: docker pull {image}"
            );
            return Err(unavailable(&text));
        }
        Ok(())
    }

    /// The ID of the container with this name, if it has the label of this home. Another one with that name is not ours.
    pub(super) fn find(&self, home: &Path, id_of_home: &str, name: &str) -> Result<Option<String>> {
        let label = format!("label={LABEL}={id_of_home}");
        let named = format!("name=^/?{name}$");
        let words = [
            "ps",
            "--all",
            "--no-trunc",
            "--filter",
            &label,
            "--filter",
            &named,
            "--format",
            "{{.ID}} {{.Names}}",
        ];
        let answer = self.ask(home, &words, CALL, &Stop::default())?;
        if !answer.is_good {
            let text = format!(
                "Docker does not say which containers are there: {}",
                answer.complaint
            );
            return Err(unavailable(&text));
        }
        let mut lines = answer
            .stdout
            .lines()
            .filter_map(|line| line.split_once(' '));
        Ok(lines
            .find(|(_, found)| *found == name)
            .map(|(id, _)| id.to_owned()))
    }

    /// Ends a container and removes it. Whether it is gone says `find`.
    pub(super) fn remove(&self, home: &Path, id: &str) -> Result<()> {
        self.ask(
            home,
            &["rm", "--force", "--volumes", id],
            CALL,
            &Stop::default(),
        )
        .map(|_| ())
    }

    /// The program with nothing of the person around it. `home` is an empty folder, and `keeps` the one open file that it gets besides.
    pub(super) fn command(&self, home: &Path, keeps: Option<RawFd>) -> Command {
        let mut command = Command::new(&self.program);
        only_streams_and(&mut command, keeps);
        let mut host = std::ffi::OsString::from("unix://");
        host.push(&self.socket);
        command
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", home)
            .env("DOCKER_CONFIG", home)
            .env("DOCKER_HOST", host)
            .current_dir("/")
            .stdin(Stdio::null());
        command
    }

    fn ask(&self, home: &Path, words: &[&str], limit: Duration, stop: &Stop) -> Result<Answer> {
        let refused = |error: std::io::Error| {
            io_error(
                Code::SandboxUnavailable,
                "the program of Docker does not start",
                &error,
            )
        };
        let mut child = self
            .command(home, None)
            .args(words)
            .process_group(0)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(refused)?;
        let captured = Arc::new(Captured::up_to(ANSWER));
        if let Some(stream) = child.stdout.take() {
            captured.read(0, stream);
        }
        if let Some(stream) = child.stderr.take() {
            captured.read(1, stream);
        }
        let (status, _) = watch(&mut child, &captured, limit, || stop.is_set());
        let Some(status) = status else {
            // intentionally ignored: a group that has just ended needs no signal, and the wait takes what is left.
            let _ = killpg(Pid::from_raw(child.id().cast_signed()), Signal::SIGKILL);
            // intentionally ignored: it is over, however it ended.
            let _ = child.wait();
            let text = if stop.is_set() {
                "the command was stopped before Docker had answered".to_owned()
            } else {
                format!("Docker does not answer within {} seconds", limit.as_secs())
            };
            return Err(unavailable(&text));
        };
        let [stdout, stderr] = captured.finish();
        Ok(Answer {
            is_good: status.success(),
            stdout: String::from_utf8_lossy(&stdout).into_owned(),
            complaint: one_line(&stderr),
        })
    }
}

/// The complaint of a program as one short line.
fn one_line(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let words: Vec<&str> = text.split_whitespace().collect();
    let plain = words.join(" ");
    plain
        .chars()
        .filter(|sign| !sign.is_control())
        .take(SHOWN)
        .collect()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use std::fs::Permissions;
    use std::os::unix::fs::{PermissionsExt, symlink};

    /// `docker` in `of/tools/bin`, and a link `usual/docker` that leads there by the link `middle/docker`.
    struct Tools(tempfile::TempDir);

    impl Tools {
        fn new() -> Self {
            let own = Self(tempfile::tempdir().unwrap());
            for folder in ["of/tools/bin", "usual", "middle"] {
                fs::create_dir_all(own.at(folder)).unwrap();
            }
            let program = own.at("of/tools/bin/docker");
            fs::write(&program, "").unwrap();
            fs::set_permissions(&program, Permissions::from_mode(0o755)).unwrap();
            symlink("../of/tools/bin/docker", own.at("middle/docker")).unwrap();
            symlink(own.at("middle/docker"), own.at("usual/docker")).unwrap();
            own
        }

        fn at(&self, name: &str) -> PathBuf {
            self.0.path().join(name)
        }

        fn is_safe(&self, name: &str) -> bool {
            is_safe_program(&self.at(name), getuid().as_raw())
        }
    }

    #[test]
    fn only_root_and_this_user_are_trusted() {
        let own = getuid().as_raw();
        assert!(is_trusted(0, own) && is_trusted(own, own));
        assert!(!is_trusted(own + 1, own) && !is_trusted(u32::MAX, own));
    }

    /// A test cannot make a socket of another user. So here this user is the other one, and Docker is asked for by the next number.
    #[test]
    fn a_socket_of_somebody_else_is_refused() {
        let top = tempfile::tempdir().unwrap();
        let socket = top.path().join("docker.sock");
        let _open = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let place = serde_json::from_value(serde_json::json!({
            "kind": "container", "name": "tests", "image": format!("tests@sha256:{}", "a".repeat(64)), "access": "read",
            "memory_mb": 256, "cpus": 1, "pids": 64, "minutes": 5, "program": "/bin/sh", "socket": socket,
        }))
        .unwrap();
        let project = tempfile::tempdir().unwrap();
        let of = |user| Client::of_user(&place, project.path(), user);
        let own = getuid().as_raw();
        assert!(of(own).is_ok());
        let error = of(own + 1).err().unwrap();
        assert!(
            error.message().contains("belongs to somebody else"),
            "{error}"
        );
    }

    /// Whoever can write a folder on the way can lead the whole rest of the way to another place.
    #[test]
    fn every_folder_on_the_way_to_the_program_counts() {
        let tools = Tools::new();
        let names = ["of/tools/bin/docker", "usual/docker"];
        assert!(names.iter().all(|name| tools.is_safe(name)));
        for (folder, by_name, by_link) in [
            ("of", false, false),
            ("of/tools", false, false),
            ("of/tools/bin", false, false),
            ("usual", true, false),
            ("middle", true, false),
        ] {
            let mode = |mode| fs::set_permissions(tools.at(folder), Permissions::from_mode(mode));
            mode(0o777).unwrap();
            let found = names.map(|name| tools.is_safe(name));
            assert_eq!(found, [by_name, by_link], "{folder}");
            // Everybody may add a name to it, and take only their own. Or a group may write to it, as to the folders of Homebrew.
            for good in [0o1777, 0o775] {
                mode(good).unwrap();
                assert!(names.iter().all(|name| tools.is_safe(name)), "{folder}");
            }
            mode(0o755).unwrap();
        }
    }
}
