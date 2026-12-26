//! What the window may show, and what a link in the page may do.
//!
//! The window shows one origin only: the loopback address of the child it started. A link on that origin stays. A link to an
//! outside web address is asked about in a question that shows the whole address. Every other address is refused.
use std::fmt::Write as _;

const MAX_URL: usize = 2048;

/// The first value is the port 0, at which nothing ever listens.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Origin {
    port: u16,
}

impl Origin {
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddressError {
    Malformed,
}

/// The address that the child answers with: exactly the loopback address of its port, with one slash and nothing after it.
pub fn child_origin(url: &str) -> Result<Origin, AddressError> {
    let rest = url
        .strip_prefix("http://127.0.0.1:")
        .ok_or(AddressError::Malformed)?;
    let port_text = rest.strip_suffix('/').ok_or(AddressError::Malformed)?;
    let port = parse_port(port_text).ok_or(AddressError::Malformed)?;
    Ok(Origin { port })
}

/// A port written in digits only, without a leading zero, between 1 and 65535.
fn parse_port(text: &str) -> Option<u16> {
    if text.is_empty() || text.len() > 5 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    if text.len() > 1 && text.starts_with('0') {
        return None;
    }
    let port: u16 = text.parse().ok()?;
    (port != 0).then_some(port)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    Scheme,
    Host,
    Credentials,
    Malformed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Navigation {
    Stay,
    Ask(String),
    Refuse(Refused),
}

/// What a navigation of the window to `target` may do.
pub fn navigation(origin: &Origin, target: &str) -> Navigation {
    if target.len() > MAX_URL
        || target
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Navigation::Refuse(Refused::Malformed);
    }
    let own = origin.url();
    let own_base = own.trim_end_matches('/');
    if let Some(after) = target.strip_prefix(own_base)
        && (after.is_empty() || after.starts_with(['/', '?', '#']))
    {
        return Navigation::Stay;
    }
    let Some((scheme, rest)) = target.split_once(':') else {
        return Navigation::Refuse(Refused::Malformed);
    };
    if scheme != "http" && scheme != "https" {
        return Navigation::Refuse(Refused::Scheme);
    }
    let Some(after_slashes) = rest.strip_prefix("//") else {
        return Navigation::Refuse(Refused::Malformed);
    };
    let authority_end = after_slashes
        .find(['/', '?', '#'])
        .unwrap_or(after_slashes.len());
    let authority = &after_slashes[..authority_end];
    if authority.contains('@') {
        return Navigation::Refuse(Refused::Credentials);
    }
    if authority.starts_with('[') {
        return Navigation::Refuse(Refused::Host);
    }
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    if host.is_empty() || !host_names_an_outside_place(host) {
        return Navigation::Refuse(Refused::Host);
    }
    if let Some(port) = port
        && parse_port(port).is_none()
    {
        return Navigation::Refuse(Refused::Host);
    }
    Navigation::Ask(exposed(target))
}

/// Not this machine: no loopback name, no other program of this computer. `localhost` with a dot at its end and every name below it are
/// this machine too. Letters that are not ASCII are allowed, and the
/// question shows them as escapes so that a look-alike name cannot pass as another.
fn host_names_an_outside_place(host: &str) -> bool {
    if !host.is_ascii() {
        return true;
    }
    let name = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    let loopback = name == "localhost"
        || name.ends_with(".localhost")
        || name.starts_with("127.")
        || name == "0.0.0.0";
    let plain = host
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'.');
    !loopback && plain
}

/// The text of an address as a person can check it: characters that are not plain ASCII are shown as escapes.
pub fn exposed(text: &str) -> String {
    let mut shown = String::with_capacity(text.len());
    for ch in text.chars() {
        if ch.is_ascii() && !ch.is_ascii_control() {
            shown.push(ch);
        } else {
            let _ = write!(shown, "\\u{{{:x}}}", ch as u32);
        }
    }
    shown
}
