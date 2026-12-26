//! What a name of a file means to Windows. One file has many names there: another letter case, a dot at the end, `/` for `\`, a second
//! stream, a short name from the time of DOS. And some names are no files at all. A path is taken apart here before anything opens it,
//! and what could mean something else than it says is refused.
//!
//! Only text is looked at, so the tests run on every system. Where a link leads is asked at the disk (`native::disk`).

use crate::error::{Code, Result, TrustError};
use crate::text::{fold, is_deceptive};
use std::fmt;

/// The disk takes 255 units of UTF-16 for one name.
const LONGEST_NAME: usize = 255;
/// The longest path that Windows takes at all, with room for its own beginning.
const LONGEST_PATH: usize = 32_000;
/// These are devices in every folder, with every ending: `nul.txt` is `NUL`.
const DEVICES: [&str; 6] = ["con", "prn", "aux", "nul", "conin$", "conout$"];
/// The same with a number behind it. The three raised digits count too.
const NUMBERED: [&str; 2] = ["com", "lpt"];
const NUMBERS: &str = "0123456789¹²³";

/// A folder or file on a disk of this computer: a drive and the names below it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    drive: char,
    names: Vec<String>,
}

fn wrong(why: &str) -> TrustError {
    TrustError::new(Code::PathInvalid, why)
}

fn elsewhere(why: &str) -> TrustError {
    TrustError::new(Code::PathOutside, why)
}

const fn is_separator(character: char) -> bool {
    matches!(character, '\\' | '/')
}

impl Place {
    /// Reads a whole path: `C:\work\a.txt`, also with `/`, and with `\\?\` before it.
    pub fn new(text: &str) -> Result<Self> {
        if text.encode_utf16().count() > LONGEST_PATH {
            return Err(wrong("the path is too long"));
        }
        // Behind this beginning Windows takes every letter as it stands, so `/`, `.` and `..` are names there.
        let (rest, is_plain) = match text.strip_prefix(r"\\?\") {
            Some(rest) => (rest, true),
            None => (text, false),
        };
        let mut letters = rest.chars();
        let drive = match (letters.next(), letters.next(), letters.next()) {
            (Some(drive), Some(':'), Some(next)) if drive.is_ascii_alphabetic() => {
                if !is_separator(next) {
                    return Err(wrong(
                        "a drive without a folder means the folder in which somebody stands",
                    ));
                }
                drive.to_ascii_uppercase()
            }
            (Some(drive), Some(':'), None) if drive.is_ascii_alphabetic() => {
                return Err(wrong(
                    "a drive without a folder means the folder in which somebody stands",
                ));
            }
            _ => return Err(no_drive(text)),
        };
        let names = letters.as_str();
        if is_plain {
            let names = names.split('\\').filter(|name| !name.is_empty());
            let names = names.map(checked).collect::<Result<_>>()?;
            return Ok(Self { drive, names });
        }
        let mut place = Self {
            drive,
            names: Vec::new(),
        };
        place.walk(names, 0)?;
        Ok(place)
    }

    /// A path of a project: `src/a.txt`, seen from this folder. It never leaves it.
    pub fn below(&self, relative: &str) -> Result<Self> {
        let mut letters = relative.chars();
        if letters.next().is_some_and(is_separator) || letters.next() == Some(':') {
            return Err(wrong("a path of the project begins with a name"));
        }
        let mut place = self.clone();
        place.walk(relative, self.names.len())?;
        if place.text().encode_utf16().count() > LONGEST_PATH {
            return Err(wrong("the path is too long"));
        }
        Ok(place)
    }

    /// Windows takes `..` back in the text, before it looks at the disk. At the top of a drive it stays where it is.
    fn walk(&mut self, text: &str, least: usize) -> Result<()> {
        for name in text.split(is_separator) {
            match name {
                "" | "." => {}
                ".." if self.names.len() > least => {
                    self.names.pop();
                }
                ".." if least == 0 => {}
                ".." => return Err(elsewhere("the path is outside the project")),
                name => self.names.push(checked(name)?),
            }
        }
        Ok(())
    }

    /// True for the folder itself and everything in it. Two names that a person could take for the same count as the same, also some that
    /// Windows can keep apart, like `ı` and `i`. So this may only close a place. Whoever opens one asks `surely_holds`.
    #[must_use]
    pub fn holds(&self, other: &Self) -> bool {
        self.drive == other.drive
            && self.names.len() <= other.names.len()
            && self
                .names
                .iter()
                .zip(&other.names)
                .all(|(ours, theirs)| fold(ours) == fold(theirs))
    }

    /// The same letter by letter, for two places as the disk has said them (`Disk::real`).
    #[must_use]
    pub fn surely_holds(&self, other: &Self) -> bool {
        self.drive == other.drive && other.names.starts_with(&self.names)
    }

    /// A whole drive. Nothing opens one.
    #[must_use]
    pub fn is_top(&self) -> bool {
        self.names.is_empty()
    }

    /// The last name, for an ending like `.exe`.
    #[must_use]
    pub fn name(&self) -> &str {
        self.names.last().map_or("", String::as_str)
    }

    #[must_use]
    pub fn text(&self) -> String {
        format!(r"{}:\{}", self.drive, self.names.join(r"\"))
    }

    /// In the form that Windows reads letter by letter, for every call that opens it.
    #[must_use]
    pub fn verbatim(&self) -> String {
        format!(r"\\?\{}", self.text())
    }
}

impl fmt::Display for Place {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(&self.text())
    }
}

/// Why a path that begins without a drive is none.
fn no_drive(text: &str) -> TrustError {
    let plain = text.replace('/', r"\");
    if plain.starts_with(r"\\.\") || plain.starts_with(r"\??\") || plain.starts_with(r"\\?\") {
        // The one for another computer has this form too: `\\?\UNC\server\share`.
        return wrong("the path names a device or a part of the system, and no file");
    }
    if plain.starts_with(r"\\") {
        // Windows would sign in there, and so give away the password of the person in a form that can be broken.
        return elsewhere("the path is on another computer");
    }
    if plain.starts_with('\\') {
        return wrong("a path without a drive means the drive on which somebody stands");
    }
    wrong("the path is not whole: it begins with a drive, like C:\\")
}

/// One name of a path, when it means only itself.
fn checked(name: &str) -> Result<String> {
    if name == "." || name == ".." {
        return Err(wrong("a dot is no name of a file"));
    }
    if name.chars().any(is_deceptive) {
        return Err(wrong("a name of the path has control characters"));
    }
    if name.contains(':') {
        return Err(wrong(
            "a colon in a name opens another stream of the file, which nobody sees",
        ));
    }
    if name.contains(['<', '>', '"', '|', '?', '*', '/', '\\']) {
        return Err(wrong("a name has a character that Windows does not take"));
    }
    if name.ends_with(['.', ' ']) {
        return Err(wrong(
            "Windows leaves out a dot or a space at the end of a name, so it would be another file",
        ));
    }
    if name.encode_utf16().count() > LONGEST_NAME {
        return Err(wrong("a name of the path is too long"));
    }
    if is_device(name) {
        return Err(wrong("the name is a device of Windows, and no file"));
    }
    if is_short(name) {
        return Err(wrong(
            "the name has the form of a short name, which can mean another file",
        ));
    }
    Ok(name.to_owned())
}

/// `nul`, `NUL.txt`, `com1 .tar.gz`.
fn is_device(name: &str) -> bool {
    let first = name.split('.').next().unwrap_or_default();
    let first = first.trim_end_matches(' ').to_lowercase();
    if DEVICES.contains(&first.as_str()) {
        return true;
    }
    NUMBERED.iter().any(|device| {
        first.strip_prefix(device).is_some_and(|rest| {
            let mut letters = rest.chars();
            letters.next().is_some_and(|one| NUMBERS.contains(one)) && letters.next().is_none()
        })
    })
}

/// `PROGRA~1`: the second name that the disk can give to a file whose name is long. The long name can have a `~` too, as in `A~BCDE~1`.
fn is_short(name: &str) -> bool {
    let (base, ending) = name.split_once('.').unwrap_or((name, ""));
    if base.chars().count() > 8 || ending.chars().count() > 3 || ending.contains('.') {
        return false;
    }
    base.rsplit_once('~').is_some_and(|(_, number)| {
        !number.is_empty() && number.chars().all(|one| one.is_ascii_digit())
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;

    fn told(text: &str) -> String {
        match Place::new(text) {
            Ok(place) => place.text(),
            Err(error) => error.code().as_str().to_owned(),
        }
    }

    const NO: &str = "ERR_PATH_INVALID";
    const OUT: &str = "ERR_PATH_OUTSIDE";

    #[test]
    fn a_path_is_read_as_windows_reads_it_or_not_at_all() {
        let rows = [
            // Files.
            (r"C:\work\a.txt", r"C:\work\a.txt"),
            (r"c:\work\a.txt", r"C:\work\a.txt"),
            ("C:/work/a.txt", r"C:\work\a.txt"),
            (r"C:\work/sub\a.txt", r"C:\work\sub\a.txt"),
            (r"C:\work\\sub\\\a.txt", r"C:\work\sub\a.txt"),
            (r"C:\work\sub\", r"C:\work\sub"),
            (r"C:\work\.\a.txt", r"C:\work\a.txt"),
            (r"C:\work\sub\..\a.txt", r"C:\work\a.txt"),
            (r"C:\work\..\..\..\a.txt", r"C:\a.txt"),
            (r"C:\", r"C:\"),
            (r"C:\Έργα\σημείωση.txt", r"C:\Έργα\σημείωση.txt"),
            (r"D:\δοκιμή\ΑΡΧΕΙΟ.md", r"D:\δοκιμή\ΑΡΧΕΙΟ.md"),
            (r"C:\work\.gitignore", r"C:\work\.gitignore"),
            (r"C:\work\a b.txt", r"C:\work\a b.txt"),
            (r"C:\work\ a.txt", r"C:\work\ a.txt"),
            (r"C:\work\console.txt", r"C:\work\console.txt"),
            (r"C:\work\com.txt", r"C:\work\com.txt"),
            (r"C:\work\com10.txt", r"C:\work\com10.txt"),
            (r"C:\work\auxiliary", r"C:\work\auxiliary"),
            (r"C:\work\a.nul", r"C:\work\a.nul"),
            (r"C:\work\notes~.txt", r"C:\work\notes~.txt"),
            (r"C:\work\a~b.txt", r"C:\work\a~b.txt"),
            (r"C:\work\longer-name~1.txt", r"C:\work\longer-name~1.txt"),
            (r"C:\work\a~1.json", r"C:\work\a~1.json"),
            (r"\\?\C:\work\a.txt", r"C:\work\a.txt"),
            (r"\\?\C:\work\\a.txt", r"C:\work\a.txt"),
            // For the disk this is another file than `.git`. `holds` takes both for the same.
            ("C:\\work\\.g\u{200d}it", "C:\\work\\.g\u{200d}it"),
            // Not whole: they mean the place where somebody stands.
            ("C:", NO),
            ("C:a.txt", NO),
            (r"C:..\a.txt", NO),
            (r"\work\a.txt", NO),
            ("/work/a.txt", NO),
            (r"work\a.txt", NO),
            ("a.txt", NO),
            ("", NO),
            ("1:\\a", NO),
            ("Γ:\\a", NO),
            // Another computer.
            (r"\\server\share\a.txt", OUT),
            ("//server/share/a.txt", OUT),
            (r"\/server/share", OUT),
            // Devices and the system.
            (r"\\?\UNC\server\share\a.txt", NO),
            (r"\\.\PhysicalDrive0", NO),
            (r"\\.\pipe\other", NO),
            ("//./pipe/other", NO),
            (r"\??\C:\work\a.txt", NO),
            (r"\\?\GLOBALROOT\Device\Null", NO),
            (r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\a", NO),
            (r"C:\work\nul", NO),
            (r"C:\work\NUL.txt", NO),
            (r"C:\work\nul.tar.gz", NO),
            (r"C:\work\con .txt", NO),
            (r"C:\work\Aux\a.txt", NO),
            (r"C:\work\prn", NO),
            (r"C:\work\COM1", NO),
            (r"C:\work\com0.log", NO),
            (r"C:\work\lpt9.txt", NO),
            (r"C:\work\COM¹.txt", NO),
            (r"C:\work\CONIN$", NO),
            (r"C:\work\conout$.txt", NO),
            // Another name of a file.
            (r"C:\work\a.txt.", NO),
            (r"C:\work\a.txt ", NO),
            (r"C:\work\sub.\a.txt", NO),
            (r"C:\work\...", NO),
            (r"C:\work\.ssh.", NO),
            (r"C:\PROGRA~1\a.txt", NO),
            (r"C:\work\a~1.txt", NO),
            (r"C:\work\ΣΗΜΕΙΩ~1.TXT", NO),
            // The long name had a `~` of its own, and Windows keeps it.
            (r"C:\work\A~BCDE~1.TXT", NO),
            (r"C:\work\~B~2\a.txt", NO),
            (r"C:\work\a.txt:hidden", NO),
            (r"C:\work\a.txt::$DATA", NO),
            (r"C:\work\folder:$I30:$INDEX_ALLOCATION", NO),
            // Behind the plain beginning nothing is taken back.
            (r"\\?\C:\work\..\a.txt", NO),
            (r"\\?\C:\work\.\a.txt", NO),
            (r"\\?\C:\work/a.txt", NO),
            (r"\\?\C:", NO),
            // Letters that no name has.
            (r"C:\work\a?.txt", NO),
            (r"C:\work\*.txt", NO),
            (r"C:\work\a|b", NO),
            (r"C:\work\<a>", NO),
            ("C:\\work\\a\"b", NO),
            ("C:\\work\\a\0.txt", NO),
            ("C:\\work\\a\nb.txt", NO),
            ("C:\\work\\a\u{202e}txt.exe", NO),
        ];
        assert!(rows.len() >= 60, "{} rows", rows.len());
        for (text, wanted) in rows {
            assert_eq!(told(text), wanted, "{text:?}");
        }
    }

    #[test]
    fn what_is_too_long_is_refused() {
        let name = "α".repeat(LONGEST_NAME);
        assert!(Place::new(&format!(r"C:\{name}")).is_ok());
        assert_eq!(told(&format!(r"C:\{name}α")), NO);
        // One sign that takes two units on the disk.
        assert_eq!(told(&format!(r"C:\{}", "😀".repeat(128))), NO);
        let deep = r"\folder-name".repeat(LONGEST_PATH / 12);
        assert_eq!(told(&format!("C:{deep}{deep}")), NO);
        // Each half is short enough, and both together are not.
        let project = Place::new(&format!("C:{deep}")).unwrap();
        assert!(project.below("a.txt").is_ok());
        let below = project.below(deep.trim_start_matches('\\'));
        assert_eq!(below.unwrap_err().code().as_str(), NO);
    }

    #[test]
    fn a_path_of_the_project_never_leaves_it() {
        let project = Place::new(r"C:\Έργα\app").unwrap();
        let rows = [
            ("a.txt", r"C:\Έργα\app\a.txt"),
            ("src/lib/a.txt", r"C:\Έργα\app\src\lib\a.txt"),
            (r"src\..\a.txt", r"C:\Έργα\app\a.txt"),
            (".", r"C:\Έργα\app"),
            ("", r"C:\Έργα\app"),
            ("..", OUT),
            (r"src\..\..\other", OUT),
            ("../app/a.txt", OUT),
            (r"\a.txt", NO),
            ("/a.txt", NO),
            (r"\\server\share", NO),
            (r"C:\Έργα\app\a.txt", NO),
            ("c:a.txt", NO),
            ("src/nul", NO),
            ("a.txt:b", NO),
        ];
        for (text, wanted) in rows {
            let found = match project.below(text) {
                Ok(place) => place.text(),
                Err(error) => error.code().as_str().to_owned(),
            };
            assert_eq!(found, wanted, "{text:?}");
        }
    }

    #[test]
    fn a_folder_holds_what_is_in_it_in_every_spelling() {
        let project = Place::new(r"C:\Έργα\app").unwrap();
        for inside in [
            r"C:\Έργα\app",
            r"c:\έργα\APP\a.txt",
            r"C:\ΈΡΓΑ\App\src\a.txt",
            "C:/Έργα/app/x",
            "C:\\Έργα\\a\u{200d}pp\\x",
        ] {
            assert!(project.holds(&Place::new(inside).unwrap()), "{inside}");
        }
        for outside in [
            r"D:\Έργα\app\a.txt",
            r"C:\Έργα",
            r"C:\Έργα\app2\a.txt",
            r"C:\Έργα\ap",
            r"C:\",
        ] {
            assert!(!project.holds(&Place::new(outside).unwrap()), "{outside}");
        }
        let there = Place::new(r"C:\Έργα\app\a.txt").unwrap();
        assert!(project.surely_holds(&there) && project.surely_holds(&project));
        for other in [r"D:\Έργα\app\a.txt", r"C:\έργα\app\a.txt", r"C:\Έργα"] {
            assert!(
                !project.surely_holds(&Place::new(other).unwrap()),
                "{other}"
            );
        }
        assert!(Place::new(r"C:\").unwrap().holds(&project));
        assert!(Place::new(r"C:\").unwrap().is_top());
    }

    #[test]
    fn a_letter_that_windows_takes_for_another_one_is_the_same_letter() {
        let folder = |letter: char| Place {
            drive: 'C',
            names: vec![letter.to_string()],
        };
        let mut pairs = 0;
        for letter in ('\0'..='\u{ffff}').filter(|letter| letter.is_alphabetic()) {
            let mut capitals = letter.to_uppercase();
            // The disk compares capital letters, one for one. `ß` has none of its own there.
            if let (Some(capital), None) = (capitals.next(), capitals.next())
                && capital != letter
            {
                pairs += 1;
                let (one, two) = (folder(letter), folder(capital));
                assert!(one.holds(&two) && two.holds(&one), "{letter:?} {capital:?}");
            }
        }
        assert!(pairs > 1000, "{pairs}");
    }

    #[test]
    fn a_place_comes_back_as_it_was() {
        let place = Place::new(r"c:/Έργα/./app/a.txt").unwrap();
        assert_eq!(place.to_string(), r"C:\Έργα\app\a.txt");
        assert_eq!(place.verbatim(), r"\\?\C:\Έργα\app\a.txt");
        assert_eq!(place.name(), "a.txt");
        assert_eq!(Place::new(&place.verbatim()).unwrap(), place);
    }
}
