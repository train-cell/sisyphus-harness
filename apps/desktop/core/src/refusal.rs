//! The words of a person when the harness does not start for the window: from the error of the child and its exit code, or from what the
//! window itself has seen.
use crate::child::ChildError;
use crate::language::Language;
use crate::program::ProgramError;
use harness_protocol::brand;
use nix::unistd::Uid;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// There is no harness on this computer that the window could start.
    NoProgram,
    /// The word of the environment or the file of the package names something that is no program.
    BadProgram,
    OtherVersion,
    NoEngine,
    HomeOfOthers,
    Unavailable,
    /// It was open, and its server has ended meanwhile.
    Ended,
    Unknown,
}

/// A known code of the error decides. Without one, only the exit code 6 (something needed is not available) is named.
pub fn reason(exit_code: i64, code: Option<&str>) -> Reason {
    match code {
        Some("ERR_PROTOCOL_VERSION") => Reason::OtherVersion,
        Some("ERR_KERNEL_START" | "ERR_KERNEL_BINARY" | "ERR_KERNEL_NOT_RUNNING") => {
            Reason::NoEngine
        }
        Some(_) => Reason::Unknown,
        None if exit_code == 6 => Reason::Unavailable,
        None => Reason::Unknown,
    }
}

/// Why the child gave no page. A kernel that does not start in a home that others can change does so because of the home.
pub fn of_child(error: &ChildError, app_home: &Path) -> Reason {
    match error {
        ChildError::Refused { code, exit_code } => match reason(*exit_code, Some(code)) {
            Reason::NoEngine if !is_own_home(app_home) => Reason::HomeOfOthers,
            found => found,
        },
        ChildError::Io(_) => Reason::BadProgram,
        _ => Reason::Unknown,
    }
}

pub fn of_program(error: &ProgramError) -> Reason {
    match error {
        ProgramError::NoneFound => Reason::NoProgram,
        ProgramError::EnvUnusable(_)
        | ProgramError::BundleUnusable(_)
        | ProgramError::InstalledUnusable(_) => Reason::BadProgram,
    }
}

/// A home belongs to this person, and nobody else can write in it. One that is not there yet will be made so.
pub fn is_own_home(app_home: &Path) -> bool {
    match fs::metadata(app_home) {
        Ok(meta) => {
            meta.is_dir() && meta.uid() == Uid::effective().as_raw() && meta.mode() & 0o022 == 0
        }
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

/// The words the window shows. They never show a code or a number.
pub fn words(reason: Reason, language: Language) -> String {
    let (name, command) = (brand::NAME, brand::COMMAND);
    if language == Language::El {
        return match reason {
            Reason::NoProgram => format!(
                "Το {name} δεν είναι εγκατεστημένο σε αυτόν τον υπολογιστή. Το παράθυρο είναι μόνο η όψη του. Εγκατέστησέ το πρώτα, και μετά άνοιξε ξανά."
            ),
            Reason::BadProgram => format!(
                "Το παράθυρο δεν μπορεί να ξεκινήσει το {name}, γιατί δεν το βρίσκει εκεί που έπρεπε να είναι. Εγκατέστησέ το ξανά."
            ),
            Reason::OtherVersion => format!(
                "Τρέχει ήδη μια άλλη έκδοση του {name}. Ενημέρωσε την εφαρμογή ή την εντολή, ώστε να είναι ίδιες και οι δύο."
            ),
            Reason::NoEngine => format!(
                "Ο πυρήνας του {name} δεν ξεκινά. Στο τερματικό, η εντολή «{command} doctor» λέει τι λείπει."
            ),
            Reason::HomeOfOthers => format!(
                "Τον φάκελο του {name} μπορεί να τον αλλάξει και κάποιος άλλος σε αυτόν τον υπολογιστή, γι' αυτό δεν ξεκινά τίποτα. Στο τερματικό, η εντολή «{command} doctor» λέει τι να διορθώσεις."
            ),
            Reason::Unavailable => format!(
                "Κάτι που χρειάζεται το {name} δεν είναι διαθέσιμο τώρα. Δοκίμασε ξανά σε λίγο."
            ),
            Reason::Ended => format!(
                "Ο server της σελίδας σταμάτησε. Όποια δουλειά τρέχει στο παρασκήνιο συνεχίζει. Με «Δοκίμασε ξανά» ανοίγει καινούργια σελίδα του {name}."
            ),
            Reason::Unknown => format!(
                "Το {name} σταμάτησε με ένα πρόβλημα που δεν αναγνωρίζει. Στο τερματικό, η εντολή «{command} web» δείχνει τις λεπτομέρειες."
            ),
        };
    }
    match reason {
        Reason::NoProgram => format!(
            "{name} is not installed on this computer. This window is only its face. Install it first, then open the window again."
        ),
        Reason::BadProgram => format!(
            "The window cannot start {name}, because it is not where it should be. Install it again."
        ),
        Reason::OtherVersion => format!(
            "Another version of {name} is at work already. Update the app or the command, so that both are the same version."
        ),
        Reason::NoEngine => format!(
            "The engine of {name} does not start. In a terminal, the command \"{command} doctor\" says what is missing."
        ),
        Reason::HomeOfOthers => format!(
            "Somebody else on this computer can change the folder of {name}, so nothing starts. In a terminal, the command \"{command} doctor\" says what to repair."
        ),
        Reason::Unavailable => format!(
            "Something that {name} needs is not available right now. Try again in a moment."
        ),
        Reason::Ended => format!(
            "The server of this page has ended. Tasks that work in the background go on. \"Try again\" opens a new page of {name}."
        ),
        Reason::Unknown => format!(
            "{name} stopped with a problem that it does not know. In a terminal, the command \"{command} web\" shows the details."
        ),
    }
}
