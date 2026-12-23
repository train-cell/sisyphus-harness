//! Why an edit is refused. Nothing was changed in any of these cases.

/// Stable names for the surfaces and the model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    /// The file is another one than the edit was made for.
    StaleBase,
    /// An anchor names no line, or more than one.
    StaleAnchor,
    /// The text or the patch does not stand in the file exactly once.
    NoMatch,
    /// Two parts of the edit touch the same lines.
    Overlap,
    /// The file is no text, or the new text cannot be kept in its encoding.
    Encoding,
    /// The edit itself is wrong.
    Invalid,
    /// The file could not be read or written.
    Io,
}

impl Code {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::StaleBase => "ERR_STALE_BASE",
            Self::StaleAnchor => "ERR_STALE_ANCHOR",
            Self::NoMatch => "ERR_EDIT_NO_MATCH",
            Self::Overlap => "ERR_EDIT_OVERLAP",
            Self::Encoding => "ERR_EDIT_ENCODING",
            Self::Invalid => "ERR_EDIT_INVALID",
            Self::Io => "ERR_EDIT_IO",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}: {message}", code.as_str())]
pub struct EditError {
    pub code: Code,
    pub message: String,
}

impl EditError {
    pub(crate) fn new(code: Code, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

pub(crate) type Result<T> = std::result::Result<T, EditError>;
