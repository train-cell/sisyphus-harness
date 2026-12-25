//! The protocol version and its negotiation (plan H1).

use harness_protocol::error::Code;
use harness_protocol::version::{PROTOCOL_VERSION, ProtocolVersion, negotiate};

fn rpc_schema_version() -> (u32, u32) {
    let root = std::env::var_os("HARNESS_CONTRACTS_ROOT").map_or_else(
        || std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../schemas"),
        std::path::PathBuf::from,
    );
    let path = root.join("rpc.schema.json");
    let text = std::fs::read_to_string(&path).unwrap_or_else(|_| {
        panic!(
            "no {}: schemas/ is empty or missing; the version cannot be checked",
            path.display()
        )
    });
    let document: serde_json::Value = serde_json::from_str(&text).expect("the rpc schema is JSON");
    let version = document["x-version"].as_str().unwrap_or_default();
    let mut parts = version
        .split('.')
        .map(|part| part.parse::<u32>().unwrap_or(u32::MAX));
    (
        parts.next().unwrap_or(u32::MAX),
        parts.next().unwrap_or(u32::MAX),
    )
}

#[test]
fn protocol_version_matches_the_rpc_schema() {
    assert_eq!(
        (PROTOCOL_VERSION.major, PROTOCOL_VERSION.minor),
        rpc_schema_version()
    );
}

#[test]
fn older_minor_is_accepted_and_the_lower_one_is_used() {
    let newer = ProtocolVersion { major: 1, minor: 3 };
    let older = ProtocolVersion { major: 1, minor: 0 };
    assert_eq!(negotiate(newer, older).ok(), Some(older));
    assert_eq!(negotiate(older, newer).ok(), Some(older));
}

#[test]
fn other_major_is_refused() {
    let refused = negotiate(
        ProtocolVersion { major: 2, minor: 0 },
        ProtocolVersion { major: 1, minor: 0 },
    );
    assert_eq!(
        refused.err().map(|error| error.code),
        Some(Code::ProtocolVersion)
    );
}
