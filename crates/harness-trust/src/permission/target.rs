//! What an organ's grant covers, and which tool class may ask for which permission.

use harness_protocol::contracts_generated::organ_generated::{
    PermissionGrant, PermissionName as P,
};
use harness_protocol::contracts_generated::run_generated::ToolClass as T;
use unicode_normalization::UnicodeNormalization;

/// The permissions that a class of tools can need. Everything else is refused.
pub(super) const fn class_may(class: T, permission: P) -> bool {
    match permission {
        P::FsRead => matches!(
            class,
            T::Read | T::Search | T::Edit | T::Write | T::Shell | T::Test | T::Code | T::Mcp
        ),
        P::FsWrite => matches!(
            class,
            T::Edit | T::Write | T::Shell | T::Test | T::Code | T::Mcp
        ),
        P::ProcessExec => matches!(class, T::Search | T::Shell | T::Test | T::Code | T::Mcp),
        P::NetworkConnect => matches!(
            class,
            T::Network | T::Browser | T::Shell | T::Mcp | T::Gateway
        ),
        P::SecretUse => matches!(class, T::Network | T::Browser | T::Mcp | T::Gateway),
        P::MemoryRead | P::MemoryWrite => matches!(class, T::Memory | T::Mcp),
        P::SessionRead | P::LedgerRead => matches!(class, T::Session | T::Mcp),
        P::GatewaySend => matches!(class, T::Gateway),
        P::CronRegister => matches!(class, T::Cron),
        P::ScreenCapture | P::BrowserControl => matches!(class, T::Browser),
        P::MicrophoneRecord | P::UiPanel => matches!(class, T::Mcp),
        P::ContainerRun => matches!(class, T::Shell | T::Test | T::Code),
        P::RemoteShell => matches!(class, T::Shell),
        P::ModelCall => matches!(class, T::Agent | T::Mcp),
    }
}

/// The scopes of one permission, or nothing when the manifest does not name it.
pub(super) fn scopes(grants: &[PermissionGrant], permission: P) -> Option<Vec<String>> {
    let found: Vec<String> = grants
        .iter()
        .filter(|grant| grant.permission == permission)
        .flat_map(|grant| grant.scopes.iter().map(|scope| scope.0.clone()))
        .collect();
    (!found.is_empty()).then_some(found)
}

/// True when a path of the project is one of these places or below one. A dot is the whole project.
pub(super) fn covers_path(places: &[String], relative: &str) -> bool {
    let relative: String = relative.nfc().collect();
    places.iter().any(|place| {
        let place: String = place.nfc().collect();
        let place = place.trim_end_matches('/');
        place == "."
            || relative == place
            || relative
                .strip_prefix(place)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// A host and a port, as `example.com`, `example.com:8443`, `192.0.2.1:80` or `[::1]:80`. Without a port it is 443.
#[must_use]
pub fn host_and_port(text: &str) -> Option<(String, u16)> {
    let (host, port) = if let Some(rest) = text.strip_prefix('[') {
        let (address, rest) = rest.split_once(']')?;
        address.parse::<std::net::Ipv6Addr>().ok()?;
        (
            address,
            rest.strip_prefix(':')
                .or(rest.is_empty().then_some("443"))?,
        )
    } else {
        let (host, port) = text.split_once(':').unwrap_or((text, "443"));
        let host = host.strip_suffix('.').unwrap_or(host);
        let is_label = |label: &str| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && label
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        };
        if host.len() > 253 || !host.split('.').all(is_label) {
            return None;
        }
        (host, port)
    };
    let is_number = !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit());
    let port = port.parse().ok().filter(|port| is_number && *port != 0)?;
    Some((host.to_ascii_lowercase(), port))
}
