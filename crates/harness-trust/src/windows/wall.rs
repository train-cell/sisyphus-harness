//! What a command may reach on Windows, worked out from the same request as on the other systems (`SandboxSpec`).
//!
//! The wall is an AppContainer: a program in it reaches only files that carry a rule for it, and it has no right to use a network (others
//! have found a way past that, `docs/guides/WINDOWS.md`). So each run gets a container of its own, and the places of the request get a rule
//! for that container. Here stands which rules those are. Nothing here calls Windows; `native` writes down what stands in a `Wall`, takes
//! it away again, and decides nothing.
//!
//! **Every rule allows.** Others have measured that Windows passes over a rule that refuses something to a container, and no page of
//! Microsoft says the opposite. So a file that stays closed gets no rule, and no folder around it gets one that it hands down: what lies
//! beside the file is opened piece by piece. What is made new in such a folder while the command runs stays closed too. In a folder that
//! was opened as a whole it is open, also when it has the name of a file that nobody reads.
//!
//! A rule belongs to a file and not to one of its names. So every other name of a closed file is closed too.
//!
//! What Windows cannot hold is refused with `ERR_SANDBOX_UNAVAILABLE`, and then nothing runs:
//! - **a network through the recording proxy.** A container does not reach the loopback address, and only an administrator can open it.
//! - **a change of the project.** A rule holds files that are there. A file that a command makes new, like `.git/config` or a task of an
//!   editor, would run by itself later, and no rule can name it before it is there. The command may fill the folder for results.
//! - **a program that is no `.exe`.** For a `.bat` or `.cmd` Windows starts its shell, which reads the words of the command once more.
//!
//! Three limits of the request are not held, because Windows has none like them: the size of one file, the number of open files, and the
//! time between asking a command to end and ending it. It is ended at once.

use crate::error::{Code, Result, TrustError};
use crate::sandbox::spec::{KEYS, Limits, SandboxSpec, is_known_variable, refuse};
use crate::text::Pattern;
use crate::windows::names::Place;
use crate::windows::pipe::{USUAL_TRUST, Who};
use std::collections::BTreeMap;
use std::path::Path;

/// The parts of an access rule, with the numbers that Windows gives them. `native` compares them with those of the system.
pub mod rights {
    pub const READ_DATA: u32 = 0x1;
    pub const WRITE_DATA: u32 = 0x2;
    pub const APPEND_DATA: u32 = 0x4;
    pub const READ_EA: u32 = 0x8;
    pub const WRITE_EA: u32 = 0x10;
    pub const EXECUTE: u32 = 0x20;
    pub const DELETE_CHILD: u32 = 0x40;
    pub const READ_ATTRIBUTES: u32 = 0x80;
    pub const WRITE_ATTRIBUTES: u32 = 0x100;
    pub const DELETE: u32 = 0x1_0000;
    pub const READ_CONTROL: u32 = 0x2_0000;
    pub const WRITE_DAC: u32 = 0x4_0000;
    pub const WRITE_OWNER: u32 = 0x8_0000;
    pub const SYNCHRONIZE: u32 = 0x10_0000;

    /// To look at a file and to start it.
    pub const READ: u32 =
        READ_DATA | READ_EA | EXECUTE | READ_ATTRIBUTES | READ_CONTROL | SYNCHRONIZE;
    /// To fill a folder. Who may do that cannot change the rules, and cannot take away the folder itself.
    pub const FILL: u32 = READ | WRITE_DATA | APPEND_DATA | WRITE_EA | WRITE_ATTRIBUTES;
}

/// For which files a rule counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// The folder and everything in it, at any depth.
    Whole,
    /// Everything in it, and not the folder itself.
    Below,
    /// The folder itself, and nothing in it.
    Itself,
}

/// One rule for the container of this run: what it may do at a place. Nothing takes a right back that another rule gives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rule {
    pub place: Place,
    pub rights: u32,
    pub reach: Reach,
}

/// What the computer is like.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Machine {
    /// `C:\Windows`. Every container may read it.
    pub system: Place,
    /// `C:\Program Files` and its brother. Every container may read them too.
    pub programs: Vec<Place>,
    pub home: Place,
    /// The home of the harness and others that nothing opens.
    pub closed: Vec<Place>,
}

/// The questions about the disk.
pub trait Disk {
    /// Where a folder or a file really is, with every link followed. Nothing when it is not there.
    fn real(&self, place: &Place) -> Result<Option<Place>>;
    /// Every file and folder in it that fits a pattern. An error when one could be missed.
    fn fitting(&self, folder: &Place, patterns: &[Pattern]) -> Result<Vec<Place>>;
    /// What lies directly in a folder, without the links. What is left out here stays closed.
    fn inside(&self, folder: &Place) -> Result<Vec<Place>>;
    /// The other names of a file, or of every file in a folder. An error when one could be missed.
    fn second_names(&self, place: &Place) -> Result<Vec<Place>>;
}

/// What Windows is told to hold for the whole run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Job {
    /// All processes together, the first one too.
    pub processes: u32,
    /// For each process, in steps of 100 nanoseconds.
    pub cpu: i64,
}

/// A checked run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wall {
    pub program: Place,
    /// The whole command in one line, as Windows wants it.
    pub line: String,
    pub folder: Place,
    pub rules: Vec<Rule>,
    /// What stays closed. None of it may be open to every container already, as it is below the folders of the system. `native` asks.
    pub shut: Vec<Place>,
    /// Sorted as Windows sorts names.
    pub environment: Vec<(String, String)>,
    pub job: Job,
    pub input: Vec<u8>,
    pub limits: Limits,
}

/// Where Windows programs keep the settings of a person, their cookies and their passwords. curl, and git with it, reads `_netrc` like
/// `.netrc` there.
const SETTINGS: [&str; 2] = ["AppData", "_netrc"];
const OWN_PROGRAMS: &str = "AppData/Local/Programs";

/// Whether this program may run commands at all. One that an administrator has started has rights that go past every rule of a file, and
/// nobody knows here whether a container loses them. One that is locked in itself cannot make a container.
pub fn may_run(ours: &Who) -> Result<()> {
    if ours.is_contained || ours.trust < USUAL_TRUST {
        return Err(unavailable(
            "a program that is locked in cannot lock in a command",
        ));
    }
    if ours.trust >= ADMINISTRATOR {
        return Err(unavailable(
            "commands run only when the program was started as usual, and not as administrator",
        ));
    }
    Ok(())
}

/// The trust of a program that was started as administrator (`SECURITY_MANDATORY_HIGH_RID`).
pub(crate) const ADMINISTRATOR: u32 = 0x3000;
/// The longest command line of Windows, without its end.
const LONGEST_LINE: usize = 32_766;
/// The longest list of variables that every call takes.
const LONGEST_LIST: usize = 32_766;

fn unavailable(message: &str) -> TrustError {
    TrustError::new(Code::SandboxUnavailable, message)
}

/// The text of a path of the request, as a place on this computer.
fn place_of(path: &Path) -> Result<Place> {
    path.to_str()
        .ok_or_else(|| refuse("a path of the sandbox cannot be read as text"))
        .and_then(Place::new)
}

/// Whether one of them holds this place, or one that only looks like it. For what is closed.
fn is_in(place: &Place, others: &[Place]) -> bool {
    others.iter().any(|other| other.holds(place))
}

/// Whether one of them holds exactly this place. For what is opened: nobody looks at the disk once more after it.
fn is_surely_in(place: &Place, others: &[Place]) -> bool {
    others.iter().any(|other| other.surely_holds(place))
}

impl Wall {
    /// Checks a request. `private` is a folder that was made for this run alone.
    pub fn new(
        spec: &SandboxSpec,
        machine: &Machine,
        disk: &dyn Disk,
        private: &Place,
    ) -> Result<Self> {
        if spec.proxy_port.is_some() {
            return Err(unavailable(
                "a command with a network cannot be locked in on Windows",
            ));
        }
        if !spec.writable.is_empty() {
            return Err(unavailable(
                "a command that changes the project cannot be locked in on Windows",
            ));
        }
        let there = |path: &Path| -> Result<Place> {
            disk.real(&place_of(path)?)?
                .ok_or_else(|| refuse("a path of the sandbox is not there"))
        };
        let all = |paths: &[std::path::PathBuf]| -> Result<Vec<Place>> {
            paths.iter().map(|path| there(path)).collect()
        };
        let (project, tools) = (all(&spec.project)?, all(&spec.tools)?);
        let results = spec.results.as_deref().map(there).transpose()?;
        let folder = there(&spec.folder)?;
        if !is_surely_in(&folder, &project) {
            return Err(refuse("the command must start in the project"));
        }
        if let Some(results) = &results
            && project
                .iter()
                .any(|place| place.holds(results) || results.holds(place))
        {
            return Err(refuse(
                "the folder for results must lie outside the project",
            ));
        }
        let of_system: Vec<Place> = [&machine.system]
            .into_iter()
            .chain(&machine.programs)
            .cloned()
            .collect();
        let keys = Keys::of(machine, disk)?;
        // Every container may read the system, and only an administrator could write a rule there.
        let read: Vec<&Place> = project
            .iter()
            .chain(&tools)
            .filter(|place| !is_surely_in(place, &of_system))
            .collect();
        for place in read.iter().copied().chain(&results) {
            check_opened(place, machine, &of_system, &keys)?;
        }
        if results.iter().any(|place| is_in(place, &of_system)) {
            return Err(refuse("a folder of the system cannot be writable"));
        }
        let given: Vec<&Place> = read.iter().copied().chain(&results).collect();
        if given
            .iter()
            .any(|place| place.holds(private) || private.holds(place))
        {
            return Err(refuse(
                "the folder of the run lies in a place of the request",
            ));
        }

        let mut shut = Vec::new();
        for path in &spec.hidden {
            shut.extend(disk.real(&place_of(path)?)?);
        }
        for root in &project {
            shut.extend(disk.fitting(root, &spec.unreadable)?);
        }
        // The other places with keys lie in nothing that is opened. One of them holds the programs of the person, and these can be a tool.
        let is_given = |key: &&Place| given.iter().any(|given| given.holds(key));
        shut.extend(keys.real.iter().filter(is_given).cloned());
        // A rule belongs to the file. One for another name of it would open it under every name.
        let mut others = Vec::new();
        for place in &shut {
            others.extend(disk.second_names(place)?);
        }
        shut.extend(others);
        // Its own rule would open it, whatever lies around it.
        if given.iter().any(|place| is_in(place, &shut)) {
            return Err(refuse("a place that is closed cannot be opened"));
        }
        shut.sort_by_key(Place::text);
        shut.dedup();
        if let Some(results) = &results
            && shut.iter().any(|place| results.holds(place))
        {
            return Err(unavailable(
                "a folder for results with something closed in it cannot be locked in on Windows",
            ));
        }

        let program = program_of(spec, disk)?;
        let can_read = is_surely_in(&program, &of_system)
            || read.iter().any(|place| place.surely_holds(&program));
        let can_start = can_read && !is_in(&program, &shut);
        if !can_start {
            return Err(refuse(
                "the program of the command does not lie in a place that it can read",
            ));
        }
        let limits = spec.limits.checked()?;
        Ok(Self {
            line: line_of(&program, &spec.argv[1..])?,
            environment: environment(spec, machine, private)?,
            rules: rules(
                &read,
                &results.iter().chain([private]).collect::<Vec<_>>(),
                &shut,
                disk,
            )?,
            shut,
            job: Job {
                processes: limits.processes,
                cpu: i64::try_from(limits.cpu_seconds.saturating_mul(10_000_000))
                    .unwrap_or(i64::MAX),
            },
            input: spec.input.clone(),
            program,
            folder,
            limits,
        })
    }

    /// The variables as one text: each one ends with a zero, and the whole with another one.
    #[must_use]
    pub fn environment_block(&self) -> Vec<u16> {
        let mut block: Vec<u16> = Vec::new();
        for (name, value) in &self.environment {
            block.extend(format!("{name}={value}").encode_utf16());
            block.push(0);
        }
        block.push(0);
        block
    }
}

/// Places that nothing opens.
struct Keys {
    places: Vec<Place>,
    /// Where those of them lie that are there. A usual name can be a link to somewhere else.
    real: Vec<Place>,
    /// Where Windows puts the programs that a person has installed for themself, when it is there. It lies in a closed place.
    programs: Option<Place>,
}

impl Keys {
    fn of(machine: &Machine, disk: &dyn Disk) -> Result<Self> {
        let of_home = KEYS.iter().chain(&SETTINGS);
        let mut places = of_home
            .map(|name| machine.home.below(name))
            .collect::<Result<Vec<Place>>>()?;
        places.extend(machine.closed.iter().cloned());
        let real = places.iter().filter_map(|key| disk.real(key).transpose());
        Ok(Self {
            real: real.collect::<Result<Vec<Place>>>()?,
            places,
            programs: disk.real(&machine.home.below(OWN_PROGRAMS)?)?,
        })
    }

    fn hold(&self, place: &Place) -> bool {
        let programs = self.programs.as_ref();
        let is_own_program =
            programs.is_some_and(|programs| programs.surely_holds(place) && programs != place);
        (is_in(place, &self.places) || is_in(place, &self.real)) && !is_own_program
    }
}

/// A home, a drive or the whole system is never opened, and neither is a place with keys.
fn check_opened(place: &Place, machine: &Machine, of_system: &[Place], keys: &Keys) -> Result<()> {
    if place.is_top()
        || place.holds(&machine.home)
        || of_system.iter().any(|system| place.holds(system))
        || machine.closed.iter().any(|closed| place.holds(closed))
    {
        return Err(refuse(
            "a home or another private place cannot be opened as a whole",
        ));
    }
    if keys.hold(place) {
        return Err(refuse("a place with keys cannot be opened"));
    }
    Ok(())
}

/// The rules of a run. A folder with something closed in it is opened by itself, and then what lies in it one after the other.
fn rules(read: &[&Place], filled: &[&Place], shut: &[Place], disk: &dyn Disk) -> Result<Vec<Rule>> {
    let mut rules = Vec::new();
    let mut waiting: Vec<Place> = read.iter().copied().cloned().collect();
    waiting.reverse();
    while let Some(place) = waiting.pop() {
        if is_in(&place, shut) {
            continue;
        }
        let is_whole = !shut.iter().any(|closed| place.holds(closed));
        if !is_whole {
            waiting.extend(disk.inside(&place)?);
        }
        rules.push(Rule {
            place,
            rights: rights::READ,
            reach: if is_whole {
                Reach::Whole
            } else {
                Reach::Itself
            },
        });
    }
    for place in filled {
        for (rights, reach) in [
            (rights::FILL, Reach::Itself),
            (rights::FILL | rights::DELETE, Reach::Below),
        ] {
            rules.push(Rule {
                place: (*place).clone(),
                rights,
                reach,
            });
        }
    }
    Ok(rules)
}

/// The program itself. It is named whole, so nobody looks for it in a folder that somebody else can fill.
fn program_of(spec: &SandboxSpec, disk: &dyn Disk) -> Result<Place> {
    let Some(first) = spec.argv.first().filter(|first| !first.is_empty()) else {
        return Err(refuse("the command is empty or has a zero byte"));
    };
    let named = Place::new(first)
        .map_err(|_| refuse("the program of a command is named with its whole path"))?;
    let program = disk
        .real(&named)?
        .ok_or_else(|| refuse("the program of the command is not there"))?;
    let is_program = |place: &Place| place.name().to_lowercase().ends_with(".exe");
    if is_program(&named) && is_program(&program) {
        Ok(program)
    } else {
        Err(unavailable(
            "only a program with the ending .exe can be locked in on Windows",
        ))
    }
}

/// The words of a command in the one line that a program of Windows gets, so that it reads the same words again.
fn line_of(program: &Place, words: &[String]) -> Result<String> {
    let mut line = format!("\"{}\"", program.text());
    for word in words {
        if word.contains('\0') {
            return Err(refuse("the command is empty or has a zero byte"));
        }
        line.push(' ');
        line.push_str(&quoted(word));
    }
    if line.encode_utf16().count() > LONGEST_LINE {
        return Err(refuse("the command is too long for Windows"));
    }
    Ok(line)
}

/// One word. A `\` means itself, but not when a `"` comes after it: then each one is written twice.
fn quoted(word: &str) -> String {
    let is_plain = !word.is_empty() && !word.contains([' ', '\t', '\n', '\u{b}', '"']);
    if is_plain {
        return word.to_owned();
    }
    let mut out = String::from("\"");
    let mut slashes = 0;
    for character in word.chars() {
        match character {
            '\\' => slashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(slashes * 2 + 1));
                out.push('"');
                slashes = 0;
            }
            other => {
                out.push_str(&"\\".repeat(slashes));
                out.push(other);
                slashes = 0;
            }
        }
    }
    out.push_str(&"\\".repeat(slashes * 2));
    out.push('"');
    out
}

/// The variables of the command: those that Windows itself needs, those that lead into the private folder, and those of the request.
fn environment(
    spec: &SandboxSpec,
    machine: &Machine,
    private: &Place,
) -> Result<Vec<(String, String)>> {
    let system = machine.system.text();
    let own = private.text();
    let drive = system.split('\\').next().unwrap_or_default().to_owned();
    // Names of variables have no difference of case, and Windows wants them in the order of their capital letters.
    let mut found: BTreeMap<String, (String, String)> = BTreeMap::new();
    let mut set = |name: &str, value: &str| {
        found.insert(name.to_uppercase(), (name.to_owned(), value.to_owned()));
    };
    set("PATH", &format!(r"{system}\System32;{system}"));
    set("PATHEXT", ".EXE");
    set("SystemDrive", &drive);
    set("SystemRoot", &system);
    set("windir", &system);
    for name in [
        "APPDATA",
        "HOME",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "USERPROFILE",
    ] {
        set(name, &own);
    }
    for (name, value) in &spec.environment {
        if !is_known_variable(name) || value.contains('\0') {
            return Err(refuse(format!(
                "the variable {name:?} is not on the list of the sandbox"
            )));
        }
        set(name, value);
    }
    let found: Vec<(String, String)> = found.into_values().collect();
    let length: usize = found
        .iter()
        .map(|(name, value)| name.encode_utf16().count() + value.encode_utf16().count() + 2)
        .sum();
    if length > LONGEST_LIST {
        return Err(refuse("the variables of the command are too long"));
    }
    Ok(found)
}

#[cfg(test)]
mod tests;
