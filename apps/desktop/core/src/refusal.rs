//! The words of a person for a refusal of the child, from its exit code and the code of its error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    OtherVersion,
    NoEngine,
    Unavailable,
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

/// The words the window shows. They never show a code or a number.
pub fn words(reason: Reason) -> &'static str {
    match reason {
        Reason::OtherVersion => {
            "This computer runs another version of Sisyphus than this window. Update the app or the command, so that both are the same version."
        }
        Reason::NoEngine => {
            "The engine of Sisyphus does not start on this computer. The first guide says what is missing."
        }
        Reason::Unavailable => {
            "Something that Sisyphus needs is not available right now. Try again in a moment."
        }
        Reason::Unknown => {
            "Sisyphus stopped with a problem it does not know. The terminal shows the details."
        }
    }
}
