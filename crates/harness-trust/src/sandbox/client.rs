//! The program `docker` of the owner. It starts outside of the sandbox, because a sandbox has no way to the socket of Docker, and whoever has
//! that socket has this computer. So the kernel writes each word of it, and it finds nothing of the person: no settings, no context, no
//! program that helps with passwords.

use super::container::LABEL;
use super::run::{Captured, Stop, watch};
use super::streams::only_streams;
use super::wall::unavailable;
use crate::error::{Code, Result, io_error};
use crate::place::Refusal;
use harness_protocol::contracts_generated::place_generated::PlaceContainer;
use nix::sys::signal::{Signal, killpg};
use nix::unistd::{Pid, getuid};
use serde::{Deserialize, Serialize};
use std::fs::{self, Metadata};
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
fn has_a_good_owner(meta: &Metadata) -> bool {
    [0, getuid().as_raw()].contains(&meta.uid())
}

/// The program is asked for again by its name for as long as a container may be there. So nobody else may be able to change it or to put
/// another one in its place.
fn is_safe_program(path: &Path) -> bool {
    let is_kept = |folder: Option<&Path>| {
        // With the sticky bit everybody can add a name there, and nobody can take the one of somebody else.
        let is_kept = |meta: Metadata| meta.mode() & 0o002 == 0 || meta.mode() & 0o1000 != 0;
        folder.is_some_and(|folder| fs::metadata(folder).is_ok_and(is_kept))
    };
    let Ok(real) = path.canonicalize() else {
        return false;
    };
    let is_own = |meta: Metadata| has_a_good_owner(&meta) && meta.mode() & 0o022 == 0;
    fs::metadata(&real).is_ok_and(is_own) && is_kept(real.parent()) && is_kept(path.parent())
}

impl Client {
    /// Finds both, or says in plain words which one is missing. Neither may lie in the project, and nobody else may have them.
    pub(super) fn of(place: &PlaceContainer, project: &Path) -> Result<Self> {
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
        if !is_safe_program(&program) {
            let why = "others can change the program of Docker, or put another one in its place";
            return Err(Refusal::new("ERR_PROGRAM", why).into());
        }
        if !fs::metadata(&socket).is_ok_and(|meta| has_a_good_owner(&meta)) {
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

    /// The program with nothing of the person around it. `home` is an empty folder.
    pub(super) fn command(&self, home: &Path) -> Command {
        let mut command = Command::new(&self.program);
        only_streams(&mut command);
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
            .command(home)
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
