//! What holds all processes of a command together. When the job goes, for whatever reason, every process in it ends.

use super::{fault, taken};
use crate::error::{Code, Result, TrustError};
use crate::windows::wall::Job as Limits;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};
use std::thread;
use std::time::{Duration, Instant};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_TIME, JOB_OBJECT_UILIMIT_DESKTOP,
    JOB_OBJECT_UILIMIT_DISPLAYSETTINGS, JOB_OBJECT_UILIMIT_EXITWINDOWS,
    JOB_OBJECT_UILIMIT_GLOBALATOMS, JOB_OBJECT_UILIMIT_HANDLES, JOB_OBJECT_UILIMIT_READCLIPBOARD,
    JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS, JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_BASIC_UI_RESTRICTIONS,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOBOBJECTINFOCLASS, JobObjectBasicAccountingInformation,
    JobObjectBasicUIRestrictions, JobObjectExtendedLimitInformation, QueryInformationJobObject,
    SetInformationJobObject, TerminateJobObject,
};
#[cfg(test)]
use windows_sys::Win32::System::{JobObjects::IsProcessInJob, Threading::GetCurrentProcess};

/// After this time a process that does not end is reported.
const TEARDOWN: Duration = Duration::from_secs(15);
const PAUSE: Duration = Duration::from_millis(10);

pub(super) struct Job(OwnedHandle);

/// Whether this program is in a job of somebody else. Windows puts a command of ours into that one too, and it takes no job inside of
/// another one when either of them closes the screen.
#[cfg(test)]
pub fn is_inside() -> bool {
    let mut is_inside = 0;
    // SAFETY: the handle of this program needs no closing, and `is_inside` is a place for one number.
    let is_read = unsafe { IsProcessInJob(GetCurrentProcess(), null_mut(), &raw mut is_inside) };
    is_read == 0 || is_inside != 0
}

impl Job {
    /// With `is_screen_closed`: no window of another program, no clipboard, no settings of the screen, and nobody signs the person out.
    pub fn new(limits: &Limits, is_screen_closed: bool) -> Result<Self> {
        // SAFETY: a job without a name and with the usual rules; nobody else gets its handle.
        let job = unsafe { CreateJobObjectW(null(), null()) };
        let job = Self(taken(job, "Windows makes no job for the command")?);
        let mut quotas = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        quotas.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_PROCESS_TIME
            | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        quotas.BasicLimitInformation.ActiveProcessLimit = limits.processes;
        quotas.BasicLimitInformation.PerProcessUserTimeLimit = limits.cpu;
        job.set(JobObjectExtendedLimitInformation, &quotas)?;
        if !is_screen_closed {
            return Ok(job);
        }
        let screen = JOBOBJECT_BASIC_UI_RESTRICTIONS {
            UIRestrictionsClass: JOB_OBJECT_UILIMIT_DESKTOP
                | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS
                | JOB_OBJECT_UILIMIT_EXITWINDOWS
                | JOB_OBJECT_UILIMIT_GLOBALATOMS
                | JOB_OBJECT_UILIMIT_HANDLES
                | JOB_OBJECT_UILIMIT_READCLIPBOARD
                | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS
                | JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
        };
        job.set(JobObjectBasicUIRestrictions, &screen)?;
        Ok(job)
    }

    fn set<T>(&self, class: JOBOBJECTINFOCLASS, value: &T) -> Result<()> {
        let length = u32::try_from(size_of::<T>()).unwrap_or(u32::MAX);
        // SAFETY: the job is open, and `value` is the structure that belongs to this class, with its length.
        let is_set = unsafe {
            SetInformationJobObject(
                self.0.as_raw_handle(),
                class,
                (&raw const *value).cast(),
                length,
            )
        };
        if is_set == 0 {
            return Err(fault("a limit of the command cannot be set"));
        }
        Ok(())
    }

    pub fn handle(&self) -> &OwnedHandle {
        &self.0
    }

    /// How many processes are in it now.
    pub fn count(&self) -> Result<u32> {
        let mut found = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        let length = u32::try_from(size_of_val(&found)).unwrap_or(u32::MAX);
        // SAFETY: the job is open, and `found` is the structure that belongs to this class, with its length.
        let is_read = unsafe {
            QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&raw mut found).cast(),
                length,
                null_mut(),
            )
        };
        if is_read == 0 {
            return Err(fault("the processes of the command cannot be counted"));
        }
        Ok(found.ActiveProcesses)
    }

    /// Ends every process and waits until none is left. The call ends those that are there at its moment. One that a process has begun
    /// just then is there after it, so it is called until nobody is left.
    pub fn end(&self) -> Result<()> {
        let until = Instant::now() + TEARDOWN;
        loop {
            // SAFETY: the job is open. It holds only what this run has started.
            if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 {
                return Err(fault("the processes of the command cannot be ended"));
            }
            if self.count()? == 0 {
                return Ok(());
            }
            if Instant::now() >= until {
                return Err(TrustError::new(
                    Code::SandboxTeardown,
                    "a process of the command does not end",
                ));
            }
            thread::sleep(PAUSE);
        }
    }
}
