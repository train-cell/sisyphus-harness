//! Which processes belong to one run, also those that left its process group or lost their parent.
//!
//! Whoever is taken for a member gets SIGKILL, so a mistake here ends programs of the person. Once it did: the system answers "no"
//! to every question about a file that is not there, and while the folder of a run was being removed, free programs looked like
//! members. So nobody is a member because of what it may NOT do. A member is only who passes all of these, and every one of them
//! alone keeps the programs of the person safe:
//! - it began after the run did (`PrivateFolder::since`), on a clock that nobody can set,
//! - it is in a sandbox at all,
//! - it may change the file `member`, and it may not change the canary beside it,
//! - and after these answers the files are still the ones of the run, and this program, which is free, may change both.
//!
//! Without the folder nobody can be judged, and then nobody gets a signal (`Look::Lost`). And the signal goes to the process that was
//! asked, or to nobody: not to another one that got its process id meanwhile.

use super::folder::PrivateFolder;
use super::wall::unavailable;
use crate::error::{Code, Result, TrustError};
use nix::errno::Errno;
use nix::sys::signal::Signal;
#[cfg(not(target_os = "macos"))]
use nix::sys::signal::kill;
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
    /// The folder of the run is not the one that was made for it any more. Nobody can say who belongs to the run, now or later.
    Lost,
}

/// Looks for the processes of one run, until a look finds nobody for sure.
///
/// A program can change its process all the time: it makes a child and ends, and the child does the same. When somebody asks
/// about a process of the list, that one has ended already, and an ended process looks like a stranger. So on macOS a look
/// counts only when everybody in the list was still there when it was asked. The list itself is made in one step by the system,
/// and a process that ended after it can have left a child that is only in the next list.
///
/// On a busy machine some stranger ends during every look, and the end of a run was not proven for many seconds. But whoever was a
/// stranger while it was there leaves only strangers behind, so its end is no reason to look again. One program is another case: the
/// command of the run is free until it has entered its sandbox. The warden needs no such exception, because it closes the door first
/// (`warden::end_run`).
#[derive(Debug)]
pub(super) struct Looks<'a> {
    folder: &'a PrivateFolder,
    /// The command of the run, when the one who looks has started it.
    command: Option<Pid>,
    /// The list of the look before. Who is new is asked first, because only the new ones may be in a hurry.
    before: HashSet<Pid>,
    /// Processes that had ended when they were asked. The list still has them until their parent has collected them.
    ended: HashSet<Pid>,
    /// Processes that were there when they were asked, and were not of the run. They have been in every list since then: nobody can
    /// start so many processes during one look that a process id comes round again.
    strangers: HashSet<Pid>,
}

impl<'a> Looks<'a> {
    pub(super) fn new(folder: &'a PrivateFolder) -> Self {
        Self {
            folder,
            command: None,
            before: HashSet::new(),
            ended: HashSet::new(),
            strangers: HashSet::new(),
        }
    }

    /// For the one who has started the command, which may not be in its sandbox yet.
    pub(super) fn with_command(folder: &'a PrivateFolder, command: Pid) -> Self {
        Self {
            command: Some(command),
            ..Self::new(folder)
        }
    }

    /// One look. Who belongs to the run gets the signal at once.
    #[cfg(target_os = "macos")]
    pub(super) fn look(&mut self, signal: Option<Signal>) -> Result<Look> {
        self.look_at(of_user, signal)
    }

    /// The same with the list from somewhere else, for tests.
    #[cfg(target_os = "macos")]
    fn look_at(
        &mut self,
        list: impl FnOnce() -> Result<Vec<Pid>>,
        signal: Option<Signal>,
    ) -> Result<Look> {
        let folder = self.folder;
        self.look_by(list, |pid| member(pid, folder), signal)
    }

    #[cfg(target_os = "macos")]
    fn look_by(
        &mut self,
        list: impl FnOnce() -> Result<Vec<Pid>>,
        ask: impl Fn(Pid) -> Member,
        signal: Option<Signal>,
    ) -> Result<Look> {
        let Some(state) = state(self.folder) else {
            self.strangers.clear();
            return Ok(Look::Lost);
        };
        let all: HashSet<Pid> = list()?.into_iter().collect();
        let (known, new): (Vec<Pid>, Vec<Pid>) =
            all.iter().partition(|pid| self.before.contains(pid));
        self.ended.retain(|pid| all.contains(pid));
        self.strangers.retain(|pid| all.contains(pid));
        self.before = all;
        let mut found = 0;
        let mut is_sure = true;
        let mut asked = Vec::new();
        for group in [new, known] {
            for pid in group {
                let was_stranger = self.strangers.remove(&pid);
                match ask(pid) {
                    Member::Yes(version) => {
                        found += 1;
                        send(
                            signal,
                            |signal| system::signal(pid, version, signal),
                            || is_gone(pid, version),
                        )?;
                    }
                    Member::No => {
                        if self.command != Some(pid) {
                            asked.push(pid);
                        }
                    }
                    // It had ended before this look began, so its children are in this list. Those of a stranger are strangers.
                    Member::Ended if was_stranger || self.ended.contains(&pid) => {
                        self.ended.insert(pid);
                    }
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
        // A folder that went away during the look made everybody a stranger, also when it came back.
        let state_now = self::state(self.folder);
        let is_proven = state_now == Some(state);
        if is_proven {
            self.strangers.extend(asked);
        } else {
            self.strangers.clear();
        }
        Ok(match (found, is_sure && is_proven) {
            (1.., _) => Look::Found(found),
            (0, _) if state_now.is_none() => Look::Lost,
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
            // Linux answers about an ended process as about one that got the signal.
            send(signal, |signal| kill(*pid, signal), || false)?;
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

/// Sends a signal by `to`. `is_gone` is asked when the system refuses it.
fn send(
    signal: Option<Signal>,
    to: impl FnOnce(Signal) -> nix::Result<()>,
    is_gone: impl FnOnce() -> bool,
) -> Result<()> {
    let Some(signal) = signal else {
        return Ok(());
    };
    match to(signal) {
        // One that is gone needs none, and one that runs another program now is asked again by the next look.
        Ok(()) | Err(Errno::ESRCH) => Ok(()),
        // macOS says this about a process that is on its way out. One that lives and cannot be stopped stays an error.
        Err(Errno::EPERM) if is_gone() => Ok(()),
        Err(error) => Err(TrustError::new(
            Code::SandboxTeardown,
            format!("a process of the sandbox cannot be stopped: {error}"),
        )),
    }
}

/// Whether the process that had this version is ending or has ended, or runs another program now. It says nothing about who may get a
/// signal.
#[cfg(target_os = "macos")]
fn is_gone(pid: Pid, version: u32) -> bool {
    match system::version(pid) {
        Some(now) => now != version,
        // No number is no proof yet: the system has to say that it ends.
        None => system::is_ending(pid),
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
    /// With the number by which a signal reaches this process and no other one.
    Yes(u32),
    /// It is free or in another sandbox, and it was there when it was asked.
    No,
    /// It is not there any more. What the system says about such a one means nothing.
    Ended,
    Unknown,
}

/// What the system says about one process. What was not asked, because an answer before it was enough, is not there, and nobody is a
/// member with less than all of it.
#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Answers {
    is_this_program: bool,
    may_write_canary: Option<bool>,
    may_write_member: Option<bool>,
    has_ended: bool,
    /// Read before the questions that follow. A process that is another one by the time of the signal has another number.
    version: Option<u32>,
    may_write_canary_later: Option<bool>,
    may_write_member_later: Option<bool>,
    is_in_a_sandbox: Option<bool>,
    began: Option<Moment>,
    /// The last question: a file that was removed does not come back, so the files were there all the time.
    can_tell_apart: bool,
}

/// Asks the system what a process may do. Only a process of this run may change the file `member` of the run and not the canary
/// beside it: a free process may change both, and another sandbox or a process that has ended neither.
///
/// The order matters, because each question is answered at its own moment. A program that is just entering another sandbox may change
/// everything before and little after, so "member, then canary" would take it for one of this run and stop it. Nobody leaves a sandbox
/// again: a closed canary first says that the next answer is final. The second question about it is for a process id that went to a
/// free program in between.
#[cfg(target_os = "macos")]
fn ask(
    pid: Pid,
    folder: &PrivateFolder,
    may_write: impl Fn(Pid, &std::path::Path) -> Option<bool>,
) -> Answers {
    let canary = || may_write(pid, &folder.canary());
    let member = || may_write(pid, &folder.member());
    let mut answers = Answers {
        is_this_program: pid == Pid::this(),
        may_write_canary: canary(),
        ..Answers::default()
    };
    // Most processes are free, and a look asks about all of them.
    if answers.may_write_canary != Some(false) {
        return answers;
    }
    answers.may_write_member = member();
    if answers.may_write_member != Some(true) {
        answers.has_ended = getpgid(Some(pid)).is_err();
        return answers;
    }
    Answers {
        version: system::version(pid),
        may_write_canary_later: canary(),
        may_write_member_later: member(),
        is_in_a_sandbox: system::is_in_a_sandbox(pid),
        began: system::began(pid),
        can_tell_apart: tells_apart(folder),
        ..answers
    }
}

/// Who gets SIGKILL. It depends on nothing but the answers, so a test can take each of them away. Every answer but a clear one is
/// "unknown".
#[cfg(target_os = "macos")]
fn judge(answers: &Answers, since: Moment) -> Member {
    match (answers.may_write_canary, answers.may_write_member) {
        // An ended process may change nothing, so this one is there.
        (Some(true), _) => return Member::No,
        (Some(false), Some(false)) if answers.has_ended => return Member::Ended,
        (Some(false), Some(false)) => return Member::No,
        (Some(false), Some(true)) => {}
        _ => return Member::Unknown,
    }
    let is_proven = !answers.is_this_program
        && answers.may_write_canary_later == Some(false)
        && answers.may_write_member_later == Some(true)
        && answers.is_in_a_sandbox == Some(true)
        && answers.began.is_some_and(|began| began >= since)
        && answers.can_tell_apart;
    match answers.version {
        Some(version) if is_proven => Member::Yes(version),
        _ => Member::Unknown,
    }
}

#[cfg(target_os = "macos")]
fn member(pid: Pid, folder: &PrivateFolder) -> Member {
    judge(&ask(pid, folder, system::may_write), folder.since())
}

/// Whether the two files can tell a member from others now: they are the ones of the run, and the system says about this
/// program, which is in no sandbox, that it may change both. About files that are not there it says "no" for everybody.
#[cfg(target_os = "macos")]
fn tells_apart(folder: &PrivateFolder) -> bool {
    let may_write = |file: &std::path::Path| system::may_write(Pid::this(), file) == Some(true);
    folder.is_whole() && may_write(&folder.canary()) && may_write(&folder.member())
}

/// When the folder was changed last, and nothing when it tells nobody apart. A folder that was moved has another moment, also when it is
/// back, and nobody can set it. So the same moment before and after a look says that the files of the second answer were there all the
/// time. Not seen: that somebody moved a folder above it.
#[cfg(target_os = "macos")]
fn state(folder: &PrivateFolder) -> Option<(i64, i64)> {
    tells_apart(folder).then(|| folder.changed()).flatten()
}

#[cfg(target_os = "macos")]
pub(super) fn is_member(pid: Pid, folder: &PrivateFolder) -> bool {
    matches!(member(pid, folder), Member::Yes(_))
}

/// A moment on the clock by which the system says when a process began. It counts from the start of the machine, and nobody can set
/// it: after a jump of the clock on the wall an older program would look newer than a run. Ticks of the processor on macOS,
/// hundredths of a second on Linux.
pub(super) type Moment = u64;

#[cfg(target_os = "macos")]
#[allow(clippy::unnecessary_wraps, reason = "Linux may have no answer")]
pub(super) fn now() -> Option<Moment> {
    Some(system::now())
}

#[cfg(not(target_os = "macos"))]
pub(super) fn now() -> Option<Moment> {
    let text = std::fs::read_to_string("/proc/uptime").ok()?;
    let (seconds, parts) = text.split_whitespace().next()?.split_once('.')?;
    let parts: u64 = format!("{parts:0<2}").get(..2)?.parse().ok()?;
    Some(seconds.parse::<u64>().ok()? * 100 + parts)
}

/// The only place of this crate that calls the system directly.
#[cfg(target_os = "macos")]
#[allow(
    unsafe_code,
    reason = "Only the system knows which sandbox a process is in: a child can leave its group, its session and its \
              parent, and no crate of the project offers this question, a list of all processes in one step, the moment at \
              which one began, or a signal to a process that is still the same. The first call reads two texts that end with a \
              zero byte and live longer than the call, or none. The next three write into a buffer that is as long as they expect \
              or are told. The one with the signal reads eight numbers."
)]
mod system;

/// On Linux a process of the run lives in a mount namespace that has the folder of the run, and in none of the outside.
#[cfg(not(target_os = "macos"))]
pub(super) fn is_member(pid: Pid, folder: &PrivateFolder) -> bool {
    let facts = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
    if began(&facts).is_none_or(|began| began < folder.since()) {
        return false;
    }
    let of = |pid: &str, name: &str| std::path::PathBuf::from(format!("/proc/{pid}/{name}"));
    let mounts = std::fs::read_to_string(of(&pid.to_string(), "mountinfo")).unwrap_or_default();
    let theirs = std::fs::read_link(of(&pid.to_string(), "ns/mnt")).ok();
    theirs.is_some()
        && theirs != std::fs::read_link(of("self", "ns/mnt")).ok()
        && has_mount(&mounts, folder.inside())
}

/// When a process began, from the line `/proc/<pid>/stat`: its field 22. The name in the second field may have spaces and
/// brackets, so counting begins after the last bracket.
#[cfg_attr(
    target_os = "macos",
    allow(
        dead_code,
        reason = "only Linux has this line; its test runs everywhere"
    )
)]
fn began(facts: &str) -> Option<Moment> {
    let after = facts.rsplit_once(')')?.1;
    after.split_whitespace().nth(19)?.parse().ok()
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
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests;
