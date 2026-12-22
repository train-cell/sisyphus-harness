//! Protocol version and negotiation (plan H1): another major is refused, the lower minor is used.

use crate::error::{Code, ContractError};

/// A major and a minor version of the protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProtocolVersion {
    pub major: u32,
    pub minor: u32,
}

/// Must equal the `x-version` of schemas/rpc.schema.json (major and minor). A test checks it.
pub const PROTOCOL_VERSION: ProtocolVersion = ProtocolVersion { major: 1, minor: 0 };

/// Both sides speak the lower minor of one major. Other majors are refused before any write.
pub fn negotiate(
    client: ProtocolVersion,
    server: ProtocolVersion,
) -> Result<ProtocolVersion, ContractError> {
    if client.major != server.major {
        return Err(ContractError::new(
            Code::ProtocolVersion,
            "",
            format!(
                "client major {} does not match server major {}",
                client.major, server.major
            ),
        ));
    }
    Ok(ProtocolVersion {
        major: server.major,
        minor: client.minor.min(server.minor),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lower_minor_is_used_and_other_majors_are_refused() {
        let older = ProtocolVersion { major: 1, minor: 0 };
        let newer = ProtocolVersion { major: 1, minor: 3 };
        assert_eq!(negotiate(newer, older).ok(), Some(older));
        assert_eq!(negotiate(older, newer).ok(), Some(older));
        let other = ProtocolVersion { major: 2, minor: 0 };
        assert_eq!(
            negotiate(other, newer).err().map(|e| e.code),
            Some(Code::ProtocolVersion)
        );
    }
}
