//! What the kernel allows for one provider.

use super::BodyClass;
use crate::error::{Code, Result, TrustError};
use crate::secrets::SecretName;
use std::net::Ipv4Addr;

/// Headers that say where a message goes or where it ends, or that carry a key. No grant sets them as plain text.
const RESERVED: [&str; 10] = [
    "connection",
    "content-length",
    "content-type",
    "cookie",
    "expect",
    "host",
    "proxy-authorization",
    "te",
    "transfer-encoding",
    "upgrade",
];
const NAMES_OF_KEYS: [&str; 5] = ["auth", "key", "token", "secret", "cookie"];

/// Where the key goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthHeader {
    /// `authorization: Bearer <key>`
    Bearer,
    /// A header with only the key in it, like `x-api-key`.
    Named(String),
}

/// One address of a provider and what is sent there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub path: String,
    pub class: BodyClass,
}

/// A model with the highest price that a token of it can have, with cache writes and long prompts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelGrant {
    pub model: String,
    /// Millionths of a dollar for a million tokens. 3 dollars are 3,000,000. This must be the highest price that a token of this
    /// model can have: writing to a cache, a long conversation and a faster service cost more than the first price of a list.
    pub input_micro_usd_per_million: u64,
    pub output_micro_usd_per_million: u64,
    pub max_output_tokens: u64,
    /// The most tokens that one picture can cost with this model, whatever its size and its level of detail. `None` refuses
    /// pictures. Documented on 2026-12-23: Anthropic 4,784 from Claude 4.7 on and 1,568 before
    /// (<https://platform.claude.com/docs/en/build-with-claude/vision>); OpenAI 36,000 for the models that count patches (30,000 at
    /// most, times 1.2; some older ones have a higher factor), 1,445 for `gpt-4o` and 48,169 for `gpt-4o-mini`
    /// (<https://developers.openai.com/api/docs/guides/images-vision>).
    pub most_tokens_per_image: Option<u64>,
}

/// Everything that a run may do with one provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderGrant {
    /// The name that a caller uses.
    pub alias: SecretName,
    /// `https://host` or `https://host:port`. Without encryption only a loopback address.
    pub origin: String,
    /// The name of the key in the store. A local server can do without one.
    pub secret: Option<SecretName>,
    pub auth: AuthHeader,
    /// Fixed headers, like `anthropic-version`.
    pub headers: Vec<(String, String)>,
    pub endpoints: Vec<Endpoint>,
    pub models: Vec<ModelGrant>,
    /// The most that one request may cost.
    pub ceiling_micro_usd: u64,
    /// A longer answer is cut off with an error. 64 MiB are more than any model writes.
    pub longest_answer_bytes: u64,
}

fn wrong(why: &str) -> TrustError {
    TrustError::new(
        Code::InvalidInput,
        format!("the grant of a provider is wrong: {why}"),
    )
}

fn is_port(text: &str) -> bool {
    !text.starts_with('0')
        && text.parse::<u16>().is_ok()
        && text.bytes().all(|byte| byte.is_ascii_digit())
}

pub(super) fn is_origin(origin: &str) -> bool {
    if let Some(rest) = origin.strip_prefix("http://") {
        // A name like `localhost` can lead anywhere. A number cannot.
        let port = rest
            .strip_prefix("127.0.0.1")
            .or_else(|| rest.strip_prefix("[::1]"));
        return port
            .is_some_and(|port| port.is_empty() || port.strip_prefix(':').is_some_and(is_port));
    }
    let Some(rest) = origin.strip_prefix("https://") else {
        return false;
    };
    let (host, port) = rest
        .split_once(':')
        .map_or((rest, None), |(host, port)| (host, Some(port)));
    let is_label = |label: &str| {
        (1..=63).contains(&label.len())
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    };
    host.len() <= 253
        && host.split('.').all(is_label)
        && !is_odd_number(host)
        && port.is_none_or(is_port)
}

/// Whether a host is an address in a way that nobody can read: `2130706433`, `0x7f.1` and `127.1` lead to this computer. No name ends in a
/// number, so what does is an address, and it has one spelling: four numbers.
fn is_odd_number(host: &str) -> bool {
    let last = host.rsplit('.').next().unwrap_or(host);
    let is_number = last.bytes().all(|byte| byte.is_ascii_digit())
        || last
            .strip_prefix("0x")
            .is_some_and(|rest| rest.bytes().all(|byte| byte.is_ascii_hexdigit()));
    is_number && host.parse::<Ipv4Addr>().is_err()
}

/// A path that means the same to everybody who reads it.
fn is_path(path: &str) -> bool {
    let is_plain = |part: &str| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_' | b':')
            })
    };
    path.strip_prefix('/')
        .is_some_and(|rest| rest.split('/').all(is_plain))
}

/// Whether an address of the owner can be used as it stands: `https` to a plain host, or `http` to this computer, and a plain path.
/// Whoever sends something of the owner without a grant asks here first, so there is one rule for every address.
#[must_use]
pub fn is_plain_address(origin: &str, path: &str) -> bool {
    is_origin(origin) && is_path(path)
}

pub(super) fn is_header_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        && !RESERVED.contains(&name)
}

impl ProviderGrant {
    pub(super) fn check(&self) -> Result<()> {
        if !is_origin(&self.origin) {
            return Err(wrong(
                "its origin must be https with a plain host name, or http with a loopback address",
            ));
        }
        if !self
            .endpoints
            .iter()
            .all(|endpoint| is_path(&endpoint.path))
        {
            return Err(wrong("a path has something else than plain names"));
        }
        let mut paths: Vec<&str> = self
            .endpoints
            .iter()
            .map(|endpoint| endpoint.path.as_str())
            .collect();
        let mut models: Vec<&str> = self
            .models
            .iter()
            .map(|model| model.model.as_str())
            .collect();
        for names in [&mut paths, &mut models] {
            let count = names.len();
            names.sort_unstable();
            names.dedup();
            if names.len() != count {
                return Err(wrong("a path or a model is there twice"));
            }
        }
        if self
            .models
            .iter()
            .any(|model| model.most_tokens_per_image == Some(0))
        {
            return Err(wrong(
                "a picture is never free; leave its number out to refuse pictures",
            ));
        }
        if let AuthHeader::Named(name) = &self.auth
            && !is_header_name(name)
        {
            return Err(wrong("the header of the key has another meaning"));
        }
        for (name, value) in &self.headers {
            let is_key = NAMES_OF_KEYS.iter().any(|part| name.contains(part));
            let is_text = value
                .bytes()
                .all(|byte| byte.is_ascii_graphic() || byte == b' ');
            if !is_header_name(name) || is_key || !is_text {
                return Err(wrong("a fixed header is not plain, or it is one for a key"));
            }
        }
        Ok(())
    }
}
