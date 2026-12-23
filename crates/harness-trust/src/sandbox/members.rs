//! Which processes belong to one run, also those that left its process group or lost their parent.

use super::folder::PrivateFolder;
use super::wall::unavailable;
use crate::error::Result;
use nix::unistd::{Pid, getuid};
use std::process::{Command, Stdio};

/// The processes of this user.
pub(super) fn of_user() -> Result<Vec<Pid>> {
    // `ps` is the way to ask that needs no direct call into the system.
    let done = Command::new("/bin/ps")
        .args(["-axo", "pid=,uid="])
        .env_clear()
        .stdin(Stdio::null())
        .stderr(Stdio::null())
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

/// The processes that run behind the wall of this folder.
pub(super) fn of_run(folder: &PrivateFolder) -> Result<Vec<Pid>> {
    let own = Pid::this();
    Ok(of_user()?
        .into_iter()
        .filter(|pid| *pid != own && is_member(*pid, folder))
        .collect())
}

/// Asks the system what a process may do. Only a process of this run may change the sign of the run and not the canary
/// beside it: a free process may change both, and another sandbox or a process that has ended neither.
#[cfg(target_os = "macos")]
pub(super) fn is_member(pid: Pid, folder: &PrivateFolder) -> bool {
    // The order matters, because each question is answered at its own moment. A program that is just entering another sandbox
    // may change everything before and little after, so "sign, then canary" would take it for one of this run and stop it.
    // Nobody leaves a sandbox again: a closed canary first says that the next answer is final. The last question is for a
    // process id that went to a free program in between.
    let is_closed = || policy::may_write(pid, &folder.canary()) == Some(false);
    is_closed() && policy::may_write(pid, &folder.sign()) == Some(true) && is_closed()
}

/// The only place of this crate that calls the system directly.
#[cfg(target_os = "macos")]
#[allow(
    unsafe_code,
    reason = "Only the system knows which sandbox a process is in: a child can leave its group, its session and its \
              parent, and no crate of the project offers this question. The call reads two texts that end with a zero \
              byte and live longer than the call, and it changes nothing."
)]
mod policy {
    use nix::unistd::Pid;
    use std::ffi::{CString, c_char, c_int};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    unsafe extern "C" {
        fn sandbox_check(pid: c_int, operation: *const c_char, filter: c_int, ...) -> c_int;
    }
    /// `SANDBOX_FILTER_PATH` with `SANDBOX_CHECK_NO_REPORT`: about one path, and without a line in the log of the system.
    const PATH_QUIETLY: c_int = 1 | 0x4000_0000;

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

    #[test]
    fn this_program_runs_and_belongs_to_no_run() {
        let folder = PrivateFolder::new().unwrap();
        assert!(of_user().unwrap().contains(&Pid::this()));
        assert!(!is_member(Pid::this(), &folder));
        assert!(!is_member(Pid::from_raw(1), &folder));
        assert_eq!(of_run(&folder).unwrap(), []);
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
