//! Small settings files that decide whether something may run. A file counts only when nobody but its owner can have written
//! it. Everything else has a name, so that a person can be told what to repair.

use harness_protocol::parse_strict;
use harness_store::fsx;
use nix::errno::Errno;
use nix::fcntl::{OFlag, open, openat};
use nix::sys::stat::{FileStat, Mode, SFlag, fstat};
use nix::unistd::getuid;
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::fs::File;
use std::io::Read;
use std::os::fd::{AsFd, OwnedFd};
use std::path::{Path, PathBuf};

use crate::error::{Code, GuardError, Result};

/// A switch or a list of limits is short. A longer file is something else.
const LONGEST: usize = 64 * 1024;

/// Why a settings file does not count.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Fault {
    Missing,
    /// The file or its folder is a link.
    Link,
    NotAFile,
    /// It belongs to another user.
    ForeignOwner,
    WritableByOthers,
    Unreadable,
    TooLong,
    NotJson,
    /// JSON that does not say exactly what is expected.
    WrongShape,
}

impl Fault {
    /// The name in answers, the same as in `Serialize`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Link => "link",
            Self::NotAFile => "not_a_file",
            Self::ForeignOwner => "foreign_owner",
            Self::WritableByOthers => "writable_by_others",
            Self::Unreadable => "unreadable",
            Self::TooLong => "too_long",
            Self::NotJson => "not_json",
            Self::WrongShape => "wrong_shape",
        }
    }
}

/// One settings file below `$APP_HOME/config/`.
#[derive(Debug, Clone)]
pub(crate) struct Settings {
    home: PathBuf,
    name: &'static str,
}

fn of_errno(error: Errno) -> Fault {
    match error {
        Errno::ENOENT => Fault::Missing,
        // `O_NOFOLLOW` gives one of these for a link, and `O_DIRECTORY` the second one also for a file.
        Errno::ELOOP | Errno::ENOTDIR | Errno::EMLINK => Fault::Link,
        _ => Fault::Unreadable,
    }
}

fn is_private(found: &FileStat) -> std::result::Result<(), Fault> {
    if found.st_uid != getuid().as_raw() {
        return Err(Fault::ForeignOwner);
    }
    let others = Mode::S_IWGRP | Mode::S_IWOTH;
    if Mode::from_bits_truncate(found.st_mode).intersects(others) {
        return Err(Fault::WritableByOthers);
    }
    Ok(())
}

fn is_kind(found: &FileStat, kind: SFlag) -> bool {
    SFlag::from_bits_truncate(found.st_mode) & SFlag::S_IFMT == kind
}

impl Settings {
    pub(crate) fn new(home: &Path, name: &'static str) -> Self {
        Self {
            home: home.to_path_buf(),
            name,
        }
    }

    /// Opens `config/` itself, after the home. The file is then opened below this folder, so nobody can put another
    /// folder in its place between the check and the reading.
    fn folder(&self) -> std::result::Result<OwnedFd, Fault> {
        let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_CLOEXEC;
        // The home may be reached through a link, for example `/tmp` on macOS. What counts is where it ends.
        let home = open(&self.home, flags, Mode::empty()).map_err(of_errno)?;
        is_private(&fstat(&home).map_err(of_errno)?)?;
        let folder =
            openat(&home, "config", flags | OFlag::O_NOFOLLOW, Mode::empty()).map_err(of_errno)?;
        is_private(&fstat(&folder).map_err(of_errno)?)?;
        Ok(folder)
    }

    fn text(&self) -> std::result::Result<Vec<u8>, Fault> {
        let folder = self.folder()?;
        // Without `O_NONBLOCK` a pipe in the place of the file would hold this question for ever.
        let flags = OFlag::O_RDONLY | OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK | OFlag::O_CLOEXEC;
        let file = openat(folder.as_fd(), self.name, flags, Mode::empty()).map_err(of_errno)?;
        let found = fstat(&file).map_err(of_errno)?;
        if !is_kind(&found, SFlag::S_IFREG) {
            return Err(Fault::NotAFile);
        }
        is_private(&found)?;
        let mut text = Vec::new();
        File::from(file)
            .take(LONGEST as u64 + 1)
            .read_to_end(&mut text)
            .map_err(|_| Fault::Unreadable)?;
        if text.len() > LONGEST {
            return Err(Fault::TooLong);
        }
        Ok(text)
    }

    /// What the file says now.
    pub(crate) fn read<T: DeserializeOwned>(&self) -> std::result::Result<T, Fault> {
        let text = String::from_utf8(self.text()?).map_err(|_| Fault::NotJson)?;
        // The strict reader refuses a name that is there twice: two readers could believe different ones.
        let value = parse_strict(&text, LONGEST).map_err(|_| Fault::NotJson)?;
        // `serde` fills a struct from a list too, so `[true,true]` would switch two things on that nobody named.
        if !value.is_object() {
            return Err(Fault::WrongShape);
        }
        serde_json::from_value(value).map_err(|_| Fault::WrongShape)
    }

    /// Replaces the file in one step. A folder that others can write in is refused: what is written there would not count.
    pub(crate) fn write<T: Serialize>(&self, value: &T) -> Result<()> {
        self.folder().map_err(|fault| {
            GuardError::new(
                Code::SettingsInvalid,
                format!("the settings folder cannot be trusted: {}", fault.as_str()),
            )
        })?;
        let failed = |_| GuardError::new(Code::Internal, "the setting cannot be written");
        let text = serde_json::to_vec(value)
            .map_err(|_| GuardError::new(Code::Internal, "the setting has no text form"))?;
        let path = self.home.join("config").join(self.name);
        fsx::atomic_write(&path, &text, fsx::PRIVATE_FILE).map_err(failed)
    }
}
