//! The program of the system that makes the sandbox, with everything that stands before the command.

use super::folder::PrivateFolder;
use super::plan::Plan;
use super::seatbelt::Profile;
use super::{bwrap, seccomp};
use crate::error::{Code, Result, TrustError, io_error};
use nix::fcntl::{FcntlArg, FdFlag, fcntl};
use std::collections::BTreeMap;
use std::fs::File;
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};
use std::process::Command;

pub(super) fn unavailable(message: &str) -> TrustError {
    TrustError::new(Code::SandboxUnavailable, message)
}

/// The sandbox program of this system. Only the places of the system are searched, never `PATH`.
pub(super) fn find_program() -> Result<PathBuf> {
    let places: &[&str] = if cfg!(target_os = "macos") {
        &["/usr/bin/sandbox-exec"]
    } else if cfg!(target_os = "linux") {
        &["/usr/bin/bwrap", "/bin/bwrap"]
    } else {
        &[]
    };
    let found = places.iter().map(PathBuf::from).find(|path| path.is_file());
    found.ok_or_else(|| unavailable("this system has no sandbox that is supported"))
}

/// Where build tools put what they make, instead of next to the sources. A caller can name another place.
const RESULTS: [(&str, &str); 4] = [
    ("CARGO_TARGET_DIR", "target"),
    ("PYTHONPYCACHEPREFIX", "pycache"),
    ("GOCACHE", "go-build"),
    ("XDG_CACHE_HOME", "cache"),
];

/// Everything that stands before the command of one run.
#[derive(Debug)]
pub(super) struct Wall {
    program: PathBuf,
    arguments: Vec<String>,
    /// The seccomp program, on Linux.
    filter: Option<PathBuf>,
    folder: PathBuf,
    environment: BTreeMap<String, String>,
}

/// A command that is ready to start, and the open file that it inherits.
pub(super) struct Ready {
    pub command: Command,
    _filter: Option<File>,
}

impl Wall {
    pub(super) fn new(program: &Path, plan: &Plan, folder: &PrivateFolder) -> Result<Self> {
        let mut environment = plan.environment.clone();
        let private = folder.results();
        let results = plan.results.as_deref().unwrap_or(&private);
        for (name, place) in RESULTS {
            let place = results.join(place);
            let place = place
                .to_str()
                .ok_or_else(|| unavailable("the folder for results has no readable name"))?;
            environment
                .entry(name.to_owned())
                .or_insert_with(|| place.to_owned());
        }
        for (name, place) in [("HOME", folder.home()), ("TMPDIR", folder.temporary())] {
            let place = place
                .to_str()
                .ok_or_else(|| unavailable("the temporary folder has no readable name"))?;
            environment.insert(name.to_owned(), place.to_owned());
        }
        let (arguments, filter) = if cfg!(target_os = "linux") {
            let architecture = seccomp::Architecture::of_this_machine()
                .ok_or_else(|| unavailable("this processor is not supported"))?;
            let file = folder.canary().with_file_name("filter");
            std::fs::write(&file, seccomp::program(architecture)).map_err(|error| {
                io_error(
                    Code::SandboxUnavailable,
                    "the filter cannot be written",
                    &error,
                )
            })?;
            (bwrap::arguments(plan, folder)?, Some(file))
        } else {
            (
                vec!["-p".to_owned(), Profile::new(plan, folder).text()],
                None,
            )
        };
        Ok(Self {
            program: program.to_path_buf(),
            arguments,
            filter,
            folder: plan.folder.clone(),
            environment,
        })
    }

    /// A command behind this wall. It gets a process group of its own.
    pub(super) fn command<'a>(&self, argv: impl IntoIterator<Item = &'a str>) -> Result<Ready> {
        use std::os::unix::process::CommandExt;
        let mut command = Command::new(&self.program);
        command
            .args(&self.arguments)
            .env_clear()
            .envs(&self.environment)
            .process_group(0);
        let filter = match &self.filter {
            None => None,
            Some(path) => {
                let failed = |error: &std::io::Error| {
                    io_error(
                        Code::SandboxUnavailable,
                        "the filter cannot be passed on",
                        error,
                    )
                };
                let file = File::open(path).map_err(|error| failed(&error))?;
                fcntl(&file, FcntlArg::F_SETFD(FdFlag::empty()))
                    .map_err(|error| failed(&error.into()))?;
                command
                    .arg("--seccomp")
                    .arg(file.as_raw_fd().to_string())
                    .arg("--");
                Some(file)
            }
        };
        // On Linux the folder has the same name inside, and `bwrap` goes there itself.
        command.current_dir(&self.folder).args(argv);
        Ok(Ready {
            command,
            _filter: filter,
        })
    }
}

#[cfg(test)]
impl Wall {
    /// For tests of the check that stands before every run.
    pub(super) fn replace_profile(&mut self, text: String) {
        self.arguments = vec!["-p".to_owned(), text];
    }
}
