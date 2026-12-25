//! Stable error codes and the error type of the contract validators (ADR 0001).

use std::fmt;

/// Every code the three languages return. The same input gives the same code in all of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Code {
    SchemaType,
    SchemaRequired,
    SchemaUnknownField,
    SchemaConst,
    SchemaEnum,
    SchemaLength,
    SchemaPattern,
    SchemaFormat,
    SchemaRange,
    SchemaItems,
    SchemaUnique,
    SchemaVariant,
    SchemaDepth,
    UnknownType,
    JsonSyntax,
    JsonDuplicateKey,
    JsonNumber,
    JsonDepth,
    JsonUnicode,
    JsonSize,
    UnknownPermission,
    UnknownAction,
    ProtocolVersion,
}

impl Code {
    /// The code as it appears on the wire and in the decision record.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SchemaType => "ERR_SCHEMA_TYPE",
            Self::SchemaRequired => "ERR_SCHEMA_REQUIRED",
            Self::SchemaUnknownField => "ERR_SCHEMA_UNKNOWN_FIELD",
            Self::SchemaConst => "ERR_SCHEMA_CONST",
            Self::SchemaEnum => "ERR_SCHEMA_ENUM",
            Self::SchemaLength => "ERR_SCHEMA_LENGTH",
            Self::SchemaPattern => "ERR_SCHEMA_PATTERN",
            Self::SchemaFormat => "ERR_SCHEMA_FORMAT",
            Self::SchemaRange => "ERR_SCHEMA_RANGE",
            Self::SchemaItems => "ERR_SCHEMA_ITEMS",
            Self::SchemaUnique => "ERR_SCHEMA_UNIQUE",
            Self::SchemaVariant => "ERR_SCHEMA_VARIANT",
            Self::SchemaDepth => "ERR_SCHEMA_DEPTH",
            Self::UnknownType => "ERR_UNKNOWN_TYPE",
            Self::JsonSyntax => "ERR_JSON_SYNTAX",
            Self::JsonDuplicateKey => "ERR_JSON_DUPLICATE_KEY",
            Self::JsonNumber => "ERR_JSON_NUMBER",
            Self::JsonDepth => "ERR_JSON_DEPTH",
            Self::JsonUnicode => "ERR_JSON_UNICODE",
            Self::JsonSize => "ERR_JSON_SIZE",
            Self::UnknownPermission => "ERR_UNKNOWN_PERMISSION",
            Self::UnknownAction => "ERR_UNKNOWN_ACTION",
            Self::ProtocolVersion => "ERR_PROTOCOL_VERSION",
        }
    }

    /// The code named by an `x-error` keyword. Only the two codes of ADR 0001 are allowed.
    #[must_use]
    pub fn from_x_error(text: &str) -> Option<Self> {
        match text {
            "ERR_UNKNOWN_PERMISSION" => Some(Self::UnknownPermission),
            "ERR_UNKNOWN_ACTION" => Some(Self::UnknownAction),
            _ => None,
        }
    }
}

impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A value or a text is refused. `path` is a JSON pointer (RFC 6901), empty for the whole value.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{code} at {path:?}: {message}")]
pub struct ContractError {
    pub code: Code,
    pub path: String,
    pub message: String,
}

impl ContractError {
    #[must_use]
    pub fn new(code: Code, path: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code,
            path: path.into(),
            message: message.into(),
        }
    }
}
