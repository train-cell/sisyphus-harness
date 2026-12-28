//! Ends a run on macOS when the kernel that started it is gone, however it went.
//!
//! A killed kernel runs no code of its own, and macOS ends no children of a process. So a second process, the warden, stands
//! beside each run, outside the sandbox. The kernel holds the only write end of a pipe with a name, and the warden waits at its
//! other end. The end of the pipe says that the kernel is gone. That needs no clock and no process id that may belong to
//! somebody else by then.
//!
//! The warden gets nothing of the command: not its words, not its environment, not its streams. Whom it has to end it asks the
//! system, like the kernel does at the end of each run (`members`).
//!
//! Kernel and warden can be killed together. Then the next kernel does the work of the warden when it starts (`end_left_runs`).
//!
//! On Linux `bwrap --die-with-parent` does this.

use super::folder::{self, PrivateFolder};
use super::members::{self, Look, Looks};
use super::run::Stop;
use super::streams::only_streams;
use super::wall::unavailable;
use crate::error::{Code, Result, io_error};
use nix::fcntl::{FcntlArg, OFlag, fcntl};
use nix::sys::signal::Signal;
use nix::sys::stat::Mode;
use nix::unistd::mkfifo;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

/// The word that makes a program the warden of the folder after it.
pub const WORD: &str = "sandbox-warden";
/// The kernel says with this byte that nothing of the run is left.
const DONE: &[u8] = b"d";
/// A start may take this long on a busy machine.
const START: Duration = Duration::from_secs(30);
/// So long the kernel waits for the end of a warden. Only a process that does not end, or a very large folder, takes longer.
const PATIENCE: Duration = Duration::from_secs(5);

/// So long the warden looks without a pause.
const HURRY: Duration = Duration::from_secs(10);
/// From then on the pauses grow up to this. Where the processes cannot be seen at all, for example inside of another sandbox, the end is never
/// proven, and hundreds of wardens that look without a rest take the whole computer.
const LONGEST_PAUSE: Duration = Duration::from_secs(1);
const FIRST_PAUSE: Duration = Duration::from_millis(50);
/// So long it asks again when the system does not show it the processes at all. Behind the wall of another sandbox that never changes, and no
/// command of ours can begin there. The sleep of the computer does not count.
const BLIND: Duration = Duration::from_secs(5 * 60);

/// The program that is started as the warden: it calls `warden::watch` with the folder after the word.
#[derive(Debug, Clone)]
pub struct Warden {
    program: PathBuf,
}

impl Warden {
    /// The program that is running now. So kernel and warden are always the same version, and nothing else has to be installed.
    pub fn of_this_program() -> Result<Self> {
        let program = std::env::current_exe().map_err(|error| {
            io_error(
                Code::SandboxUnavailable,
                "the program of the kernel has no place",
                &error,
            )
        })?;
        Ok(Self { program })
    }

    #[must_use]
    pub fn at(program: &Path) -> Self {
        Self {
            program: program.to_path_buf(),
        }
    }

    pub(super) fn program(&self) -> &Path {
        &self.program
    }

    /// Starts the warden of one run. It also removes the folder.
    pub(super) fn start(&self, folder: &Arc<PrivateFolder>) -> Result<Watched> {
        let failed = |error: std::io::Error| {
            io_error(
                Code::SandboxUnavailable,
                "the warden of the sandbox does not start",
                &error,
            )
        };
        mkfifo(&folder.life(), Mode::S_IRUSR | Mode::S_IWUSR)
            .map_err(|error| failed(error.into()))?;
        // Opened for both, it waits for nobody. The system marks it as closed for new programs in the same step, so no other
        // child of the kernel can hold it open, also one that another thread starts at this moment.
        let life = OpenOptions::new()
            .read(true)
            .write(true)
            .open(folder.life())
            .map_err(failed)?;
        let mut command = Command::new(&self.program);
        // With a pipe of another run it would keep that run waiting.
        only_streams(&mut command);
        let child = command
            .arg(WORD)
            .arg(folder.top())
            .env_clear()
            .current_dir("/")
            // A signal to the group of the kernel is not for the warden.
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(failed)?;
        Ok(Watched {
            child,
            life: Some(life),
            folder: Arc::clone(folder),
        })
    }
}

/// A run that has a warden. When this is dropped without `dismiss`, the warden ends the run.
#[derive(Debug)]
pub(super) struct Watched {
    child: Child,
    life: Option<File>,
    folder: Arc<PrivateFolder>,
}

impl Watched {
    /// Waits until the warden stands at its end of the pipe. No command starts before that. False when a stop came first.
    pub(super) fn wait_until_ready(&mut self, stop: &Stop) -> Result<bool> {
        let deadline = Instant::now() + START;
        while !self.folder.ready().exists() {
            if stop.is_set() {
                return Ok(false);
            }
            if !self.is_there() || Instant::now() >= deadline {
                return Err(unavailable("the warden of the sandbox does not start"));
            }
            thread::sleep(Duration::from_millis(1));
        }
        Ok(true)
    }

    pub(super) fn is_there(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Nothing of the run is left, so the warden has nothing to do.
    pub(super) fn dismiss(mut self) {
        if let Some(life) = &mut self.life {
            // intentionally ignored: without this word the warden looks for itself and finds nobody.
            let _ = life.write_all(DONE);
        }
        // `drop` closes the pipe and waits.
    }
}

impl Drop for Watched {
    fn drop(&mut self) {
        drop(self.life.take());
        let deadline = Instant::now() + PATIENCE;
        while self.is_there() {
            if Instant::now() >= deadline {
                // It still works, needs the folder to know whom it looks for, and removes the folder itself.
                self.folder.leave();
                return;
            }
            thread::sleep(Duration::from_micros(200));
        }
    }
}

/// The work of the warden, in its own process. It returns when nothing of the run is left, also not its folder.
pub fn watch(folder: &Path) -> Result<()> {
    let folder = PrivateFolder::adopt(folder)?;
    match wait_for_the_end(&folder) {
        // The kernel has seen to everything.
        Ok(Seen::Done) => Ok(()),
        // Also when the pipe cannot be read: then nobody can say that the kernel is still there.
        Ok(Seen::Gone) | Err(_) => clear(&folder),
    }
    // Here the folder goes, in both cases: the kernel can be killed also after its last word.
}

fn clear(folder: &PrivateFolder) -> Result<()> {
    let mut looks = Looks::new(folder);
    end_run(folder, BLIND, || looks.look(Some(Signal::SIGKILL)))
}

/// Does the work of wardens that were killed together with their kernel, for example by their name: both are the same program.
/// A new kernel calls it with the folder for temporary files. Runs of a kernel that lives, and runs whose warden still works, are
/// let alone.
pub fn end_left_runs(boxes: &Path) {
    end_left_by(boxes, BLIND, || members::of_user().map(drop));
}

/// `list` says whether the system shows the processes at all. As long as it does not, no folder is taken: nobody could be ended, and behind the
/// wall of another sandbox there can be hundreds of folders, each with a thread that finds out the same. After the time `blind` they are left
/// where they are, for a kernel that is free.
fn end_left_by(boxes: &Path, blind: Duration, mut list: impl FnMut() -> Result<()>) {
    let (start, mut pause) = (Instant::now(), FIRST_PAUSE);
    while list().is_err() {
        if start.elapsed() >= blind {
            return;
        }
        rest(&mut pause);
    }
    let Ok(boxes) = boxes.canonicalize() else {
        return;
    };
    let entries = fs::read_dir(boxes).into_iter().flatten().flatten();
    let left: Vec<PrivateFolder> = entries
        .filter_map(|entry| left_run(&entry.path()))
        .collect();
    thread::scope(|scope| {
        // Side by side: one that does not end keeps no other one waiting.
        for folder in left {
            scope.spawn(move || clear(&folder));
        }
    });
}

/// The folder of a run whose kernel and warden are gone. From here on the folder is held, so nobody else looks after it at the same time.
fn left_run(top: &Path) -> Option<PrivateFolder> {
    // Asked before the folder is held. Without a ready warden the kernel may be about to open the pipe, and its warden needs the folder and
    // would end without it. So then it has to be certain that this kernel is gone. It may have started the check of the wall already. Without
    // `member` no warden can work on it.
    if !(top.join("ready").exists() && top.join("member").exists()) {
        folder::remove_empty(top);
        let maker = folder::lock_of_killed(top)?;
        if folder::remove_unused(top, &maker) {
            return None;
        }
    }
    let folder = PrivateFolder::adopt(top).ok()?;
    let is_left = matches!(first_look(&folder), Ok((_, Some(Seen::Gone))));
    if !is_left {
        // This was only a look.
        folder.leave();
    }
    is_left.then_some(folder)
}

enum Seen {
    Done,
    Gone,
}

/// Opens the pipe and does not wait: without a writer it finds the end, and with one it finds nothing yet.
fn first_look(folder: &PrivateFolder) -> std::io::Result<(File, Option<Seen>)> {
    let mut life = OpenOptions::new()
        .read(true)
        .custom_flags(OFlag::O_NONBLOCK.bits())
        .open(folder.life())?;
    let seen = match life.read(&mut [0; 1]) {
        Ok(0) => Some(Seen::Gone),
        Ok(_) => Some(Seen::Done),
        Err(error) if error.kind() == ErrorKind::WouldBlock => None,
        Err(error) => return Err(error),
    };
    Ok((life, seen))
}

fn wait_for_the_end(folder: &PrivateFolder) -> std::io::Result<Seen> {
    // So a kernel that was killed before this line is not waited for.
    let (mut life, seen) = first_look(folder)?;
    if let Some(seen) = seen {
        return Ok(seen);
    }
    fcntl(&life, FcntlArg::F_SETFL(OFlag::empty()))?;
    fs::write(folder.ready(), "")?;
    let mut word = [0; 1];
    loop {
        match life.read(&mut word) {
            Ok(0) => return Ok(Seen::Gone),
            Ok(_) => return Ok(Seen::Done),
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
}

/// SIGKILL until a look finds nobody for sure. Each look sends it. When the folder is not the one that was made for the run any
/// more, nobody can say who belongs to it, and it ends without another signal. When the system has shown nobody for the time `blind`, it
/// leaves the folder, with everything in it, to the next kernel (`end_left_runs`).
fn end_run(
    folder: &PrivateFolder,
    blind: Duration,
    mut look: impl FnMut() -> Result<Look>,
) -> Result<()> {
    // The kernel may have been killed just after it started the command, when that was not in the sandbox yet and so looks
    // like a stranger. From here on such a one ends by itself, because it begins with a look at this file (`run::QUOTAS`). One
    // that has seen the file is in the sandbox already, and the looks below find it.
    // intentionally ignored: only a program of the run can have closed the folder, so the command is not late.
    let _ = fs::remove_file(folder.go());
    let start = Instant::now();
    let mut pause = FIRST_PAUSE;
    let mut last_seen = start;
    // As long as it can tell who belongs to the run it never gives up: nobody comes after it.
    loop {
        let mut is_shown = true;
        match look() {
            Ok(Look::Nobody) => return Ok(()),
            Ok(Look::Lost) => {
                return Err(unavailable("the folder of the run is not there any more"));
            }
            // Every other error is about a program that was found and does not end.
            Err(error) if error.code() == Code::SandboxUnavailable => {
                if last_seen.elapsed() >= blind {
                    folder.leave();
                    return Err(error);
                }
                is_shown = false;
            }
            _ => last_seen = Instant::now(),
        }
        // A program that changes its process all the time is caught only without a pause. What is still there after that time
        // does not end for another reason, and is looked at now and then. Whoever is shown nobody catches nobody.
        if !is_shown || start.elapsed() > HURRY {
            rest(&mut pause);
        }
        thread::yield_now();
    }
}

/// Waits, and the next time twice as long.
fn rest(pause: &mut Duration) {
    thread::sleep(*pause);
    *pause = (*pause * 2).min(LONGEST_PAUSE);
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use crate::error::TrustError;

    /// A command that comes later finds the door closed, so the first look is late enough. And only one answer is the end: the
    /// list of processes can fail, and a look can prove nothing.
    #[test]
    fn the_door_is_closed_before_the_first_look_and_only_nobody_is_the_end() {
        let folder = PrivateFolder::new().unwrap();
        let mut answers = [
            Ok(Look::Unsure),
            Err(unavailable("the processes cannot be listed")),
            Ok(Look::Found(3)),
            Ok(Look::Unsure),
            Ok(Look::Nobody),
        ]
        .into_iter();
        end_run(&folder, BLIND, || {
            assert!(!folder.go().exists());
            answers.next().unwrap()
        })
        .unwrap();
        assert_eq!(answers.count(), 0);
    }

    /// The list was there each time, so it never gives up, and it does not keep the computer busy either.
    #[test]
    fn who_cannot_see_the_processes_looks_less_and_less_often() {
        let folder = PrivateFolder::new().unwrap();
        // The clock of the first look goes behind the one of the warden. So a look that is late here is late there too, also on a
        // computer that lets this program wait between the two.
        let mut start = None;
        let mut late = 0;
        end_run(&folder, Duration::ZERO, || {
            let start = *start.get_or_insert_with(Instant::now);
            if start.elapsed() < HURRY {
                return Ok(Look::Unsure);
            }
            late += 1;
            let is_enough = start.elapsed() > HURRY + Duration::from_secs(3);
            Ok(if is_enough {
                Look::Nobody
            } else {
                Look::Unsure
            })
        })
        .unwrap();
        // 0.05, 0.1, 0.2, 0.4, 0.8 and then each second. Always the same pause would be sixty looks.
        assert!((3..=9).contains(&late), "{late} looks");
    }

    /// Without the folder of the run nobody can be judged. It ends, and does not ask again.
    #[test]
    fn a_folder_that_is_gone_ends_the_work_without_another_look() {
        let folder = PrivateFolder::new().unwrap();
        let mut answers = [Ok(Look::Found(1)), Ok(Look::Lost), Ok(Look::Found(300))].into_iter();
        end_run(&folder, BLIND, || answers.next().unwrap()).unwrap_err();
        assert_eq!(answers.count(), 1);
    }

    /// Behind the wall of another sandbox the system shows nobody the processes. The warden ends after a while, and the next kernel, which may be
    /// free, finds the folder. A program that was found and does not end is another thing: it is there, so the warden stays.
    #[test]
    fn who_is_shown_nobody_for_a_while_leaves_the_folder_to_the_next_kernel() {
        const SHORT: Duration = Duration::from_millis(300);
        let folder = PrivateFolder::new().unwrap();
        let top = folder.top().to_path_buf();
        let none = || Err(unavailable("the processes cannot be listed"));
        let stays = || Err(TrustError::new(Code::SandboxTeardown, "it does not end"));
        let start = Instant::now();
        let mut last_seen = start;
        let error = end_run(&folder, SHORT, || {
            thread::sleep(Duration::from_millis(1));
            let since = start.elapsed();
            assert!(since < SHORT * 100, "it never gives up");
            // Much longer than it would wait for nothing.
            if since < SHORT * 4 {
                last_seen = Instant::now();
                return stays();
            }
            // Not shown, but not for long enough, and then one look that shows somebody.
            if since < SHORT * 4 + SHORT / 2 {
                return none();
            }
            if since < SHORT * 5 {
                last_seen = Instant::now();
                return Ok(Look::Unsure);
            }
            none()
        })
        .unwrap_err();
        assert_eq!(error.code(), Code::SandboxUnavailable, "{error}");
        assert!(last_seen.elapsed() >= SHORT, "it gave up too early");
        assert!(start.elapsed() >= SHORT * 5);
        drop(folder);
        assert!(
            top.join("member").exists(),
            "nobody could tell any more who belongs to it"
        );
        // Every kernel that starts on this computer looks into the shared folder. In one of its own nobody else is the next one.
        let boxes = tempfile::tempdir().unwrap();
        let left = boxes.path().join(top.file_name().unwrap());
        fs::rename(&top, &left).unwrap();
        mkfifo(&left.join("life"), Mode::S_IRUSR | Mode::S_IWUSR).unwrap();
        fs::write(left.join("ready"), "").unwrap();
        end_left_runs(boxes.path());
        assert!(!left.exists(), "the next kernel did not find it");
    }

    /// To hurry helps only whoever sees something. A look that is shown nothing comes with a pause from the first one on.
    #[test]
    fn who_is_shown_nobody_does_not_hurry() {
        let folder = PrivateFolder::new().unwrap();
        let top = folder.top().to_path_buf();
        let mut looks = 0;
        end_run(&folder, Duration::from_secs(1), || {
            looks += 1;
            Err(unavailable("the processes cannot be listed"))
        })
        .unwrap_err();
        assert!((3..30).contains(&looks), "{looks} looks in a second");
        drop(folder);
        fs::remove_dir_all(top).unwrap();
    }

    /// Behind the wall of another sandbox hundreds of folders can be left, and each kernel that starts there would take all of them, with a
    /// thread for each. It is shown nobody, so it leaves them where they are, for one that is free.
    #[test]
    fn a_kernel_that_is_shown_nobody_takes_no_folder() {
        let boxes = tempfile::tempdir().unwrap();
        let folder = PrivateFolder::new().unwrap();
        folder.leave();
        let left = boxes.path().join(folder.top().file_name().unwrap());
        fs::rename(folder.top(), &left).unwrap();
        drop(folder);
        mkfifo(&left.join("life"), Mode::S_IRUSR | Mode::S_IWUSR).unwrap();
        fs::write(left.join("ready"), "").unwrap();
        let mut looks = 0;
        end_left_by(boxes.path(), Duration::from_millis(300), || {
            looks += 1;
            // Nobody holds it meanwhile, so a kernel that is free can take it at any time.
            let held = File::open(left.join("held")).unwrap();
            held.try_lock().unwrap();
            Err(unavailable("the processes cannot be listed"))
        });
        assert!((2..30).contains(&looks), "{looks} looks");
        assert!(left.join("member").exists());
        // The first answer is enough.
        let mut looks = 0;
        end_left_by(boxes.path(), Duration::ZERO, || {
            looks += 1;
            Ok(())
        });
        assert_eq!((looks, left.exists()), (1, false));
    }
}
