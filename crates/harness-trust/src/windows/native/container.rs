//! The container of one run, and the rules for it on the files of the person.
//!
//! The rules stay on the disk when this program dies in the middle of a run. So everything that a run opens is written down before, in a
//! note, and the next start takes away what an old note names. A note that is still held belongs to a run that goes on.

use super::account::text_of;
use super::turn::Turn;
use super::{Local, done, fault, wide};
use crate::error::{Code, Result, TrustError, io_error};
use crate::windows::names::Place;
use crate::windows::wall::{Reach, Rule};
use harness_protocol::brand::BUNDLE_ID;
use rand::RngExt;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Security::Authorization::{
    EXPLICIT_ACCESS_W, GRANT_ACCESS, GetNamedSecurityInfoW, SE_FILE_OBJECT, SetEntriesInAclW,
    SetNamedSecurityInfoW, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
};
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeleteAppContainerProfile, DeriveAppContainerSidFromAppContainerName,
};
use windows_sys::Win32::Security::{
    ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION,
    DeleteAce, EqualSid, FreeSid, GetAce, GetSecurityDescriptorControl, INHERIT_ONLY_ACE,
    INHERITED_ACE, NO_INHERITANCE, OBJECT_INHERIT_ACE, PROTECTED_DACL_SECURITY_INFORMATION, PSID,
    SE_DACL_PROTECTED,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, GetFinalPathNameByHandleW,
};

/// The kind of a rule that lets somebody in, with the number that Windows gives it.
const ALLOWED: u8 = 0;
/// Every container, and every one with even fewer rights than a usual one.
const ALL_CONTAINERS: [&str; 2] = ["S-1-15-2-1", "S-1-15-2-2"];
/// `HRESULT` for a name that is taken.
const EXISTS: i32 = 0x8007_00B7_u32.cast_signed();

/// The number of a container in the form that Windows compares.
struct Sid(PSID);

impl Drop for Sid {
    fn drop(&mut self) {
        // SAFETY: the calls that made it ask for exactly this, and it is given back once.
        unsafe { FreeSid(self.0) };
    }
}

/// A container with its rules. When it goes, they go.
pub(super) struct Container {
    name: String,
    sid: Sid,
    /// What has a rule. A folder is held, so that nobody else can move it or take it away.
    held: Vec<(Place, Option<File>)>,
    note: Option<File>,
    path: PathBuf,
}

impl Container {
    /// A new one, with a name that nobody has had.
    pub fn new(notes: &Path) -> Result<Self> {
        let name = name_of(rand::rng().random());
        let path = notes.join(format!("{name}.txt"));
        let unwritten = |error: std::io::Error| {
            io_error(
                Code::SandboxUnavailable,
                "the note about a run cannot be written",
                &error,
            )
        };
        fs::create_dir_all(notes).map_err(unwritten)?;
        // Nobody else reads it while it is held. That is how the next start knows that this run goes on. It can be deleted, so that it is
        // held until it is gone: otherwise that start could take it up in the moment between.
        let note = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(FILE_SHARE_DELETE)
            .open(&path)
            .map_err(unwritten)?;
        let sid = create(&name).inspect_err(|_| {
            // intentionally ignored: nothing was opened, so the note has nothing to say. When it stays, the next start reads it.
            let _ = fs::remove_file(&path);
        })?;
        Ok(Self {
            name,
            sid,
            held: Vec::new(),
            note: Some(note),
            path,
        })
    }

    pub fn sid(&self) -> PSID {
        self.sid.0
    }

    /// Sets the rules. No program is in the container yet.
    pub fn give(&mut self, rules: &[Rule]) -> Result<()> {
        let mut places: BTreeMap<String, Vec<&Rule>> = BTreeMap::new();
        for rule in rules {
            places.entry(rule.place.text()).or_default().push(rule);
        }
        let list: String = places.keys().map(|place| format!("{place}\n")).collect();
        let note = self.note.as_mut().ok_or_else(|| {
            TrustError::new(Code::SandboxUnavailable, "the container is closed already")
        })?;
        note.write_all(list.as_bytes())
            .and_then(|()| note.sync_all())
            .map_err(|error| {
                io_error(
                    Code::SandboxUnavailable,
                    "the note about a run cannot be written",
                    &error,
                )
            })?;
        let _turn = Turn::wait()?;
        for own in places.values() {
            let place = &own[0].place;
            // What has gone since the look at the disk needs no rule, and what has come instead gets none.
            let Some(file) = hold(place)? else {
                continue;
            };
            let is_folder = file.metadata().is_ok_and(|meta| meta.is_dir());
            // It is in the list first: a rule that was set halfway is taken away too.
            self.held.push((place.clone(), Some(file)));
            set(place, self.sid.0, own, is_folder)?;
            // A folder stays where it is until the end. A single file is let go, because an editor saves by putting a new one in its place.
            // The new one has no rule, and taking one away changes nothing there.
            if !is_folder && let Some((_, file)) = self.held.last_mut() {
                *file = None;
            }
        }
        Ok(())
    }

    /// What is left when this program dies in the middle of a run.
    #[cfg(test)]
    pub fn die(mut self) {
        self.note = None;
        self.held.clear();
    }

    /// Takes every rule away again. The error says that something is left; the note stays then.
    pub fn end(mut self) -> Result<()> {
        self.close()
    }

    fn close(&mut self) -> Result<()> {
        let Some(_note) = self.note.take() else {
            return Ok(());
        };
        let turn = Turn::wait();
        let mut result = turn.as_ref().map(|_| ()).map_err(Clone::clone);
        while let Some((place, file)) = self.held.pop() {
            if turn.is_ok() {
                result = result.and(take_back(&place, self.sid.0));
            }
            drop(file);
        }
        drop(turn);
        result.and_then(|()| forget(&self.name, &self.path))
    }
}

impl Drop for Container {
    fn drop(&mut self) {
        // intentionally ignored: what cannot be taken away now stands in the note, and the next start does it.
        let _ = self.close();
    }
}

/// Takes away what runs have left behind whose program has died. A note of a run that goes on cannot be opened, and neither can one that
/// another program takes up at this moment.
pub(super) fn clean(notes: &Path) -> Result<()> {
    let Ok(entries) = fs::read_dir(notes) else {
        return Ok(());
    };
    let mut result = Ok(());
    for path in entries.flatten().map(|entry| entry.path()) {
        let name = path.file_stem().and_then(|name| name.to_str());
        let Some(name) = name.filter(|name| is_ours(name)) else {
            continue;
        };
        let opened = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_DELETE)
            .open(&path);
        let Ok(mut note) = opened else {
            continue;
        };
        let mut list = String::new();
        if note.read_to_string(&mut list).is_err() {
            continue;
        }
        let sid = derive(name)?;
        let _turn = Turn::wait()?;
        let mut cleaned = Ok(());
        for place in list.lines().rev() {
            let Ok(place) = Place::new(place) else {
                continue;
            };
            // What was moved away took its rule along. That one names a container which nobody has any more, so it opens nothing.
            cleaned = cleaned.and(match hold(&place) {
                Ok(Some(_held)) => take_back(&place, sid.0),
                Ok(None) => Ok(()),
                Err(error) => Err(error),
            });
        }
        result = result.and(cleaned.and_then(|()| forget(name, &path)));
    }
    result
}

/// The beginning of every name, the same for each run of this product.
fn beginning() -> String {
    let digest = Sha256::digest(BUNDLE_ID.as_bytes());
    let short: String = digest[..6]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("run-{short}-")
}

/// Windows takes 64 letters, and only plain ones.
fn name_of(number: u128) -> String {
    format!("{}{number:032x}", beginning())
}

fn is_ours(name: &str) -> bool {
    name.strip_prefix(&beginning())
        .is_some_and(|rest| rest.len() == 32 && rest.chars().all(|one| one.is_ascii_hexdigit()))
}

fn create(name: &str) -> Result<Sid> {
    let text = wide(name);
    let mut sid = null_mut();
    // SAFETY: the texts end with a zero and live longer than the call, there are no capabilities, and `sid` is a place for one pointer.
    let status = unsafe {
        CreateAppContainerProfile(
            text.as_ptr(),
            text.as_ptr(),
            text.as_ptr(),
            null(),
            0,
            &raw mut sid,
        )
    };
    if status == 0 && !sid.is_null() {
        return Ok(Sid(sid));
    }
    Err(TrustError::new(
        Code::SandboxUnavailable,
        if status == EXISTS {
            "the container of the run is there already".to_owned()
        } else {
            format!("Windows makes no container: {status:#x}")
        },
    ))
}

fn derive(name: &str) -> Result<Sid> {
    let text = wide(name);
    let mut sid = null_mut();
    // SAFETY: the text ends with a zero and lives longer than the call, and `sid` is a place for one pointer.
    let status = unsafe { DeriveAppContainerSidFromAppContainerName(text.as_ptr(), &raw mut sid) };
    if status == 0 && !sid.is_null() {
        Ok(Sid(sid))
    } else {
        Err(TrustError::new(
            Code::SandboxUnavailable,
            format!("Windows does not name an old container: {status:#x}"),
        ))
    }
}

/// Takes away the container itself and its note.
fn forget(name: &str, note: &Path) -> Result<()> {
    let text = wide(name);
    // SAFETY: the text ends with a zero and lives longer than the call. A container that is gone already is no fault.
    let status = unsafe { DeleteAppContainerProfile(text.as_ptr()) };
    if status != 0 {
        return Err(TrustError::new(
            Code::SandboxUnavailable,
            format!("a container stays behind: {status:#x}"),
        ));
    }
    fs::remove_file(note).map_err(|error| {
        io_error(
            Code::SandboxUnavailable,
            "the note about a run stays behind",
            &error,
        )
    })
}

/// Opens a place so that nobody can move it or put another one there, and looks once more whether it is the one that was checked.
/// Nothing when it is gone or another one now.
fn hold(place: &Place) -> Result<Option<File>> {
    let unheld = |error: std::io::Error| {
        io_error(
            Code::SandboxUnavailable,
            "a place of the sandbox cannot be held",
            &error,
        )
    };
    let opened = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(place.verbatim());
    let file = match opened {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        opened => opened.map_err(unheld)?,
    };
    let meta = file.metadata().map_err(unheld)?;
    let is_link = meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    let is_same = !is_link && name_on_disk(&file)?.as_ref() == Some(place);
    Ok(is_same.then_some(file))
}

/// Nothing when it is no place that anything of ours could mean, like one on another computer.
fn name_on_disk(file: &File) -> Result<Option<Place>> {
    let mut name = vec![0_u16; 32_768];
    let room = u32::try_from(name.len()).unwrap_or(u32::MAX);
    // SAFETY: the file is open, and `name` has as many places as `room` says.
    let length =
        unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), name.as_mut_ptr(), room, 0) };
    if length == 0 || length >= room {
        return Err(fault("the name of a place cannot be read"));
    }
    // A name that is no text is another one than any that was checked.
    let name = String::from_utf16(&name[..length as usize]).ok();
    Ok(name.and_then(|name| Place::new(&name).ok()))
}

/// The rules of a file, in memory of Windows. They can be missing: then everybody may do everything, and no rule of ours holds.
struct Rules {
    list: *mut ACL,
    /// The place takes no rule from a folder above it.
    is_protected: bool,
    _memory: Local,
}

fn rules_of(place: &Place) -> Result<Rules> {
    let name = wide(&place.verbatim());
    let (mut list, mut memory) = (null_mut(), null_mut());
    // SAFETY: the name ends with a zero and lives longer than the call. What is not asked for is nothing, and the two others are places
    // for one pointer. `list` points into `memory`, which `Rules` holds.
    let status = unsafe {
        GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &raw mut list,
            null_mut(),
            &raw mut memory,
        )
    };
    done(status, "the rules of a place cannot be read")?;
    let memory = Local(memory);
    let (mut control, mut revision) = (0, 0);
    // SAFETY: the call before has made this memory, and the two others are places for one number.
    let is_read =
        unsafe { GetSecurityDescriptorControl(memory.0, &raw mut control, &raw mut revision) };
    if is_read == 0 {
        return Err(fault("the rules of a place cannot be read"));
    }
    let rules = Rules {
        list,
        is_protected: control & SE_DACL_PROTECTED != 0,
        _memory: memory,
    };
    if rules.list.is_null() {
        return Err(TrustError::new(
            Code::SandboxUnavailable,
            "a place of the sandbox has no rules, so nothing in it can be closed",
        ));
    }
    Ok(rules)
}

/// Writes the rules of a place. Windows hands them down to everything in it, which takes a while in a large folder.
///
/// A place that takes no rule from above has to be named as one each time. Others have seen that Windows forgets it otherwise, and then
/// the file of the person would be open for whoever may read the folder around it, also after the run.
fn write(place: &Place, list: *const ACL, is_protected: bool) -> Result<()> {
    let name = wide(&place.verbatim());
    let what = if is_protected {
        DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION
    } else {
        DACL_SECURITY_INFORMATION
    };
    // SAFETY: the name ends with a zero, and the list is a valid one that the caller holds. Nothing else is changed.
    let status = unsafe {
        SetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            what,
            null_mut(),
            null_mut(),
            list,
            null(),
        )
    };
    done(status, "the rules of a place cannot be written")
}

fn set(place: &Place, sid: PSID, rules: &[&Rule], is_folder: bool) -> Result<()> {
    let before = rules_of(place)?;
    let whom = TRUSTEE_W {
        TrusteeForm: TRUSTEE_IS_SID,
        TrusteeType: TRUSTEE_IS_UNKNOWN,
        ptstrName: sid.cast::<u16>(),
        ..TRUSTEE_W::default()
    };
    let entries: Vec<EXPLICIT_ACCESS_W> = rules
        .iter()
        .filter(|rule| is_folder || rule.reach != Reach::Below)
        .map(|rule| EXPLICIT_ACCESS_W {
            grfAccessPermissions: rule.rights,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: match rule.reach {
                Reach::Whole if is_folder => OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE,
                Reach::Below => OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE | INHERIT_ONLY_ACE,
                Reach::Whole | Reach::Itself => NO_INHERITANCE,
            },
            Trustee: whom,
        })
        .collect();
    let count = u32::try_from(entries.len()).unwrap_or(u32::MAX);
    let mut after: *mut ACL = null_mut();
    // SAFETY: `entries` has `count` entries whose account the caller holds, the old list is held by `before`, and `after` is a place for
    // one pointer.
    let status = unsafe { SetEntriesInAclW(count, entries.as_ptr(), before.list, &raw mut after) };
    let _memory = Local(after.cast::<c_void>());
    done(status, "the rules of a place cannot be made")?;
    write(place, after, before.is_protected)
}

impl Rules {
    fn count(&self) -> u32 {
        // SAFETY: the list is valid and held.
        u32::from(unsafe { (*self.list).AceCount })
    }

    /// Whom an entry lets in, and whether it stands at the place itself or comes from a folder above. Nothing for another kind of entry.
    fn lets_in(&self, at: u32) -> Result<Option<(PSID, bool)>> {
        let mut entry = null_mut();
        // SAFETY: the list is valid and held, and `entry` is a place for one pointer. A number that is too high is an error of the call.
        if unsafe { GetAce(self.list, at, &raw mut entry) } == 0 {
            return Err(fault("the rules of a place cannot be read"));
        }
        // SAFETY: every entry begins with this head.
        let head = unsafe { entry.cast::<ACE_HEADER>().read() };
        if head.AceType != ALLOWED {
            return Ok(None);
        }
        // SAFETY: an entry of this kind has its account there. It points into the list.
        let account = unsafe { &raw mut (*entry.cast::<ACCESS_ALLOWED_ACE>()).SidStart };
        let is_own = u32::from(head.AceFlags) & INHERITED_ACE == 0;
        Ok(Some((account.cast(), is_own)))
    }
}

/// Also a link that leads nowhere. Its rules cannot be read.
fn is_gone(place: &Place) -> bool {
    fs::metadata(place.verbatim()).is_err_and(|error| error.kind() == ErrorKind::NotFound)
}

/// Looks whether what gets no rule is closed without one. A file that somebody has opened for every container is open to this one too.
pub(super) fn check_shut(places: &[Place]) -> Result<()> {
    for place in places {
        if is_gone(place) {
            continue;
        }
        let rules = rules_of(place)?;
        for at in 0..rules.count() {
            if let Some((account, _)) = rules.lets_in(at)?
                && ALL_CONTAINERS.contains(&text_of(account)?.as_str())
            {
                return Err(TrustError::new(
                    Code::SandboxUnavailable,
                    "a file that has to stay closed is open for every container",
                ));
            }
        }
    }
    Ok(())
}

/// Takes away the rules of one container, and no other one. What is gone has none.
fn take_back(place: &Place, sid: PSID) -> Result<()> {
    if is_gone(place) {
        return Ok(());
    }
    let rules = rules_of(place)?;
    let mut is_changed = false;
    // From the last one on, so that taking one away moves no entry that is still to come.
    for at in (0..rules.count()).rev() {
        let Some((account, true)) = rules.lets_in(at)? else {
            continue;
        };
        // SAFETY: both accounts are valid: one stands in the list that `rules` holds, the caller holds the other one.
        if unsafe { EqualSid(account, sid) } != 0 {
            // SAFETY: the list is valid and held, and `at` is an entry of it.
            if unsafe { DeleteAce(rules.list, at) } == 0 {
                return Err(fault("a rule of a run cannot be taken away"));
            }
            is_changed = true;
        }
    }
    if is_changed {
        write(place, rules.list, rules.is_protected)
    } else {
        Ok(())
    }
}
