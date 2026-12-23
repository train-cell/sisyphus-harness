//! Which processes belong to one run, also those that left its process group or lost their parent.

use super::folder::PrivateFolder;
use super::wall::unavailable;
use crate::error::{Code, Result, TrustError};
use nix::errno::Errno;
use nix::sys::signal::{Signal, kill};
#[cfg(target_os = "macos")]
use nix::unistd::getpgid;
use nix::unistd::{Pid, getuid};
use std::collections::HashSet;

/// What a look at all processes of the user has shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Look {
    /// So many processes of the run. Each of them got the signal.
    Found(usize),
    /// Nobody was found, but this look proves nothing.
    Unsure,
    /// No process of the run was there. Only a process of a run can start another one, so none will come.
    Nobody,
}

/// Looks for the processes of one run, until a look finds nobody for sure.
///
/// A program can change its process all the time: it makes a child and ends, and the child does the same. When somebody asks
/// about a process of the list, that one has ended already, and an ended process looks like a stranger. So on macOS a look
/// counts only when everybody in the list was still there when it was asked. The list itself is made in one step by the system,
/// and a process that ended after it can have left a child that is only in the next list.
#[derive(Debug)]
pub(super) struct Looks<'a> {
    folder: &'a PrivateFolder,
    /// The list of the look before. Who is new is asked first, because only the new ones may be in a hurry.
    before: HashSet<Pid>,
    /// Processes that had ended when they were asked. The list still has them until their parent has collected them.
    ended: HashSet<Pid>,
}

impl<'a> Looks<'a> {
    pub(super) fn new(folder: &'a PrivateFolder) -> Self {
        Self {
            folder,
            before: HashSet::new(),
            ended: HashSet::new(),
        }
    }

    /// One look. Who belongs to the run gets the signal at once.
    #[cfg(target_os = "macos")]
    pub(super) fn look(&mut self, signal: Option<Signal>) -> Result<Look> {
        let all: HashSet<Pid> = of_user()?.into_iter().collect();
        let (known, new): (Vec<Pid>, Vec<Pid>) =
            all.iter().partition(|pid| self.before.contains(pid));
        self.ended.retain(|pid| all.contains(pid));
        self.before = all;
        let mut found = 0;
        let mut is_sure = true;
        for group in [new, known] {
            for pid in group {
                match member(pid, self.folder) {
                    Member::Yes => {
                        found += 1;
                        send(pid, signal)?;
                    }
                    Member::No => {}
                    // It had ended before this look began, so its children are in this list.
                    Member::Ended if self.ended.contains(&pid) => {}
                    Member::Ended => {
                        self.ended.insert(pid);
                        is_sure = false;
                    }
                    Member::Unknown => is_sure = false,
                }
            }
            if !is_sure {
                // The next list is worth more than the rest of this one.
                break;
            }
        }
        Ok(match (found, is_sure) {
            (1.., _) => Look::Found(found),
            (0, true) => Look::Nobody,
            (0, false) => Look::Unsure,
        })
    }

    /// One look. Behind `bwrap` the processes have a table of their own, which ends with its first process, so nobody can stay
    /// behind there. This look is for a wall that is not as it should be: two empty ones in a row are enough.
    #[cfg(not(target_os = "macos"))]
    pub(super) fn look(&mut self, signal: Option<Signal>) -> Result<Look> {
        let own = Pid::this();
        let all = of_user()?;
        let members = all
            .iter()
            .filter(|pid| **pid != own && is_member(**pid, self.folder));
        let mut found = 0;
        for pid in members {
            found += 1;
            send(*pid, signal)?;
        }
        let was_empty = !self.before.is_empty();
        self.before = if found == 0 {
            all.into_iter().collect()
        } else {
            HashSet::new()
        };
        Ok(match found {
            0 if was_empty => Look::Nobody,
            0 => Look::Unsure,
            _ => Look::Found(found),
        })
    }
}

fn send(pid: Pid, signal: Option<Signal>) -> Result<()> {
    let Some(signal) = signal else {
        return Ok(());
    };
    match kill(pid, signal) {
        Ok(()) | Err(Errno::ESRCH) => Ok(()),
        Err(error) => Err(TrustError::new(
            Code::SandboxTeardown,
            format!("a process of the sandbox cannot be stopped: {error}"),
        )),
    }
}

/// The processes of this user, as they are at one moment.
#[cfg(target_os = "macos")]
pub(super) fn of_user() -> Result<Vec<Pid>> {
    system::processes_of(getuid()).ok_or_else(|| unavailable("the processes cannot be listed"))
}

/// The processes of this user.
#[cfg(not(target_os = "macos"))]
pub(super) fn of_user() -> Result<Vec<Pid>> {
    let done = std::process::Command::new("/bin/ps")
        .args(["-axo", "pid=,uid="])
        .env_clear()
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output();
    let done = done
        .ok()
        .filter(|done| done.status.success())
        .ok_or_else(|| unavailable("the processes cannot be listed"))?;
    let text = String::from_utf8_lossy(&done.stdout);
    let own = getuid().as_raw();
    let of_line = |line: &str| {
        let mut words = line.split_whitespace();
        let pid = words.next()?.parse().ok()?;
        let user: u32 = words.next()?.parse().ok()?;
        (user == own).then(|| Pid::from_raw(pid))
    };
    Ok(text.lines().filter_map(of_line).collect())
}

/// What the system says about a process and a run.
#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Member {
    Yes,
    /// It is free or in another sandbox, and it was there when it was asked.
    No,
    /// It is not there any more. What the system says about such a one means nothing.
    Ended,
    Unknown,
}

/// Asks the system what a process may do. Only a process of this run may change the file `member` of the run and not the canary
/// beside it: a free process may change both, and another sandbox or a process that has ended neither.
#[cfg(target_os = "macos")]
fn member(pid: Pid, folder: &PrivateFolder) -> Member {
    // The order matters, because each question is answered at its own moment. A program that is just entering another sandbox
    // may change everything before and little after, so "member, then canary" would take it for one of this run and stop it.
    // Nobody leaves a sandbox again: a closed canary first says that the next answer is final. The last question is for a
    // process id that went to a free program in between.
    let canary = || system::may_write(pid, &folder.canary());
    match canary() {
        // An ended process may change nothing, so this one is there.
        Some(true) => return Member::No,
        Some(false) => {}
        None => return Member::Unknown,
    }
    match system::may_write(pid, &folder.member()) {
        Some(true) if canary() == Some(false) => Member::Yes,
        Some(false) if getpgid(Some(pid)).is_err() => Member::Ended,
        Some(false) => Member::No,
        Some(true) | None => Member::Unknown,
    }
}

#[cfg(target_os = "macos")]
pub(super) fn is_member(pid: Pid, folder: &PrivateFolder) -> bool {
    member(pid, folder) == Member::Yes
}

/// The only place of this crate that calls the system directly.
#[cfg(target_os = "macos")]
#[allow(
    unsafe_code,
    reason = "Only the system knows which sandbox a process is in: a child can leave its group, its session and its \
              parent, and no crate of the project offers this question or a list of all processes in one step. The first call \
              reads two texts that end with a zero byte and live longer than the call, and it changes nothing. The second one \
              writes into a buffer that is as long as it is told."
)]
mod system {
    use nix::unistd::{Pid, Uid};
    use std::ffi::{CString, c_char, c_int, c_void};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    unsafe extern "C" {
        fn sandbox_check(pid: c_int, operation: *const c_char, filter: c_int, ...) -> c_int;
        fn proc_listpids(kind: u32, info: u32, buffer: *mut c_void, bytes: c_int) -> c_int;
    }
    /// `SANDBOX_FILTER_PATH` with `SANDBOX_CHECK_NO_REPORT`: about one path, and without a line in the log of the system.
    const PATH_QUIETLY: c_int = 1 | 0x4000_0000;
    /// `PROC_UID_ONLY`.
    const OF_USER: u32 = 4;

    /// Whether a process may write a file that exists. Nothing when the system has no answer.
    pub(super) fn may_write(pid: Pid, path: &Path) -> Option<bool> {
        let path = CString::new(path.as_os_str().as_bytes()).ok()?;
        let operation = c"file-write-data";
        match unsafe {
            sandbox_check(
                pid.as_raw(),
                operation.as_ptr(),
                PATH_QUIETLY,
                path.as_ptr(),
            )
        } {
            0 => Some(true),
            1 => Some(false),
            _ => None,
        }
    }

    /// All processes of a user, also those that have ended and were not collected yet. The system makes the list in one step:
    /// no process can start or end while it does.
    pub(super) fn processes_of(user: Uid) -> Option<Vec<Pid>> {
        const ONE: usize = size_of::<c_int>();
        let mut buffer: Vec<c_int> = vec![0; 4096];
        loop {
            let room = c_int::try_from(buffer.len() * ONE).ok()?;
            let filled =
                unsafe { proc_listpids(OF_USER, user.as_raw(), buffer.as_mut_ptr().cast(), room) };
            let count = usize::try_from(filled).ok()? / ONE;
            // This program is always in the list. A full buffer may have left somebody out.
            if count == 0 {
                return None;
            }
            if count < buffer.len() {
                buffer.truncate(count);
                return Some(buffer.into_iter().map(Pid::from_raw).collect());
            }
            buffer.resize(buffer.len() * 2, 0);
        }
    }
}

/// On Linux a process of the run lives in a mount namespace that has the folder of the run, and in none of the outside.
#[cfg(not(target_os = "macos"))]
pub(super) fn is_member(pid: Pid, folder: &PrivateFolder) -> bool {
    let of = |pid: &str, name: &str| std::path::PathBuf::from(format!("/proc/{pid}/{name}"));
    let mounts = std::fs::read_to_string(of(&pid.to_string(), "mountinfo")).unwrap_or_default();
    let theirs = std::fs::read_link(of(&pid.to_string(), "ns/mnt")).ok();
    theirs.is_some()
        && theirs != std::fs::read_link(of("self", "ns/mnt")).ok()
        && has_mount(&mounts, folder.inside())
}

/// True when a table of mounts (`/proc/<pid>/mountinfo`) has a folder as a mount point.
#[cfg_attr(
    target_os = "macos",
    allow(
        dead_code,
        reason = "only Linux has this table; its test runs everywhere"
    )
)]
fn has_mount(table: &str, folder: &std::path::Path) -> bool {
    table
        .lines()
        .filter_map(|line| line.split(' ').nth(4))
        .any(|point| std::path::Path::new(point) == folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    use std::process::Command;

    #[test]
    fn this_program_runs_and_belongs_to_no_run() {
        let folder = PrivateFolder::new().unwrap();
        assert!(of_user().unwrap().contains(&Pid::this()));
        assert!(!is_member(Pid::this(), &folder));
        assert!(!is_member(Pid::from_raw(1), &folder));
        let mut looks = Looks::new(&folder);
        let last =
            std::iter::repeat_with(|| looks.look(None).unwrap()).find(|look| *look != Look::Unsure);
        assert_eq!(last, Some(Look::Nobody));
    }

    /// The system answers about an ended process as if it were in another sandbox. It must not count as one that was asked.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_look_at_an_ended_process_proves_nothing() {
        let folder = PrivateFolder::new().unwrap();
        let mut ended = Command::new("/usr/bin/true").spawn().unwrap();
        let pid = Pid::from_raw(ended.id().cast_signed());
        while getpgid(Some(pid)).is_ok() {
            std::thread::yield_now();
        }
        // It is still in the list, because nobody has collected it.
        assert!(of_user().unwrap().contains(&pid));
        assert_eq!(member(pid, &folder), Member::Ended);
        let mut looks = Looks::new(&folder);
        assert_eq!(looks.look(None).unwrap(), Look::Unsure);
        assert!(looks.ended.contains(&pid));
        // From the second look on it is known, and does not hold up the answer.
        let last =
            std::iter::repeat_with(|| looks.look(None).unwrap()).find(|look| *look != Look::Unsure);
        assert_eq!(last, Some(Look::Nobody));
        ended.wait().unwrap();
        assert_eq!(member(pid, &folder), Member::Ended);
        assert!(!of_user().unwrap().contains(&pid));
    }

    /// Every member gets a signal at the end of a run, so a stranger that is taken for one would be killed. This test only
    /// asks and sends nothing.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_program_that_enters_another_sandbox_is_never_a_member() {
        let folder = PrivateFolder::new().unwrap();
        let canary = folder.canary().canonicalize().unwrap();
        let place = canary.parent().unwrap().to_str().unwrap();
        let profile = format!("(version 1)(allow default)(deny file-write* (subpath \"{place}\"))");
        let mut asked = 0;
        let mut taken = 0;
        for _ in 0..300 {
            let mut stranger = Command::new("/usr/bin/sandbox-exec")
                .args(["-p", &profile, "/usr/bin/true"])
                .spawn()
                .unwrap();
            let pid = Pid::from_raw(stranger.id().cast_signed());
            while stranger.try_wait().unwrap().is_none() {
                taken += usize::from(is_member(pid, &folder));
                asked += 1;
            }
        }
        assert!(asked > 300, "{asked}");
        assert_eq!(
            taken, 0,
            "a stranger was taken for a member, in {asked} questions"
        );
    }

    #[test]
    fn a_table_of_mounts_names_the_folder_of_its_run() {
        let table = "36 35 98:0 / / ro - ext4 /dev/root ro\n40 36 98:0 /x /tmp/harness-box-a/in rw,nosuid - ext4 /dev/root rw\n";
        assert!(has_mount(
            table,
            std::path::Path::new("/tmp/harness-box-a/in")
        ));
        assert!(!has_mount(
            table,
            std::path::Path::new("/tmp/harness-box-a")
        ));
        assert!(!has_mount("", std::path::Path::new("/tmp")));
    }
}
