//! The only way to use a secret (Appendix B, "Brokered use"). A caller names a provider and gives a body. The broker checks the
//! address, the model, the kind of body and the highest possible cost, and only then adds the key itself. What comes back goes
//! through the redactor, and the record of it has no content.

mod body;
mod collector;
mod grant;
mod parts;
mod responses;
mod server;

pub use body::BodyClass;
pub use collector::collector_key;
pub use grant::{AuthHeader, Endpoint, ModelGrant, ProviderGrant, is_plain_address};
pub use server::{
    NewSignIn, ServerDoor, ServerReceipt, ServerRequest, SignedIn, Way, is_server_name, secrets_of,
    send_with_key,
};

use super::store::needed;
use super::{Secret, SecretName, SecretStore};
use crate::error::{Code, Result, TrustError};
use crate::redact::Redactor;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;
use zeroize::Zeroizing;

/// The headers of an answer that somebody needs: its form, its number for a question to the provider, its limits, and whether and when
/// to ask again.
const SHOWN_HEADERS: [&str; 6] = [
    "content-type",
    "retry-after",
    "retry-after-ms",
    "x-should-retry",
    "request-id",
    "x-request-id",
];
const SHOWN_BEGINNINGS: [&str; 2] = ["anthropic-ratelimit-", "x-ratelimit-"];

/// What a caller asks for.
#[derive(Debug, Clone, PartialEq)]
pub struct ProviderRequest {
    pub alias: SecretName,
    /// The whole address. It must be one of those in the grant, letter by letter.
    pub url: String,
    /// `null` for a list of models.
    pub body: Value,
    /// What was reserved for this request, in millionths of a dollar.
    pub ceiling_micro_usd: u64,
    /// The tokens that were reserved for it.
    pub ceiling_tokens: u64,
}

/// A checked request with its key, for the transport alone. Printing it shows no key.
pub struct Sealed<'a> {
    method: &'static str,
    url: &'a str,
    headers: Vec<(&'a str, Zeroizing<Vec<u8>>)>,
    body: &'a [u8],
    /// So long it may take as a whole. Without it the transport decides.
    patience: Option<Duration>,
}

impl fmt::Debug for Sealed<'_> {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            out,
            "Sealed({} {}, {} bytes)",
            self.method,
            self.url,
            self.body.len()
        )
    }
}

impl Sealed<'_> {
    #[must_use]
    pub const fn method(&self) -> &str {
        self.method
    }

    #[must_use]
    pub const fn url(&self) -> &str {
        self.url
    }

    #[must_use]
    pub const fn body(&self) -> &[u8] {
        self.body
    }

    #[must_use]
    pub const fn patience(&self) -> Option<Duration> {
        self.patience
    }

    /// Hands over every header, one of them with the key. Beside the password of a proxy (`proxy_password`) and the key of a collector
    /// (`collector_key`) this is the one place where a secret leaves the crate: it goes to the program that writes it into the connection, and it must not be kept or logged there.
    pub fn for_each_header(&self, take: &mut dyn FnMut(&str, &[u8])) {
        for (name, value) in &self.headers {
            take(name, value);
        }
    }
}

/// What a transport reports, in the order in which it arrives.
#[derive(Debug, Clone, Copy)]
pub enum Event<'a> {
    Head {
        status: u16,
        headers: &'a [(String, String)],
    },
    Data(&'a [u8]),
}

/// Sends a request to exactly the address in it. The kernel brings one along. It must check the certificate of the host, follow
/// no redirect, use no proxy of the environment, and stop when `answer` returns an error.
pub trait Transport {
    fn send(
        &self,
        request: &Sealed<'_>,
        answer: &mut dyn FnMut(Event<'_>) -> Result<()>,
    ) -> Result<()>;
}

/// What the caller sees of an answer, already without secrets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Shown {
    Head {
        status: u16,
        headers: Vec<(String, String)>,
    },
    /// The next bytes. A letter can be cut between two pieces, so read them as text only when they are together.
    Data(Vec<u8>),
}

/// The record of a request for the ledger: numbers and names, and no content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Receipt {
    pub alias: String,
    pub url: String,
    pub class: BodyClass,
    pub model: Option<String>,
    pub request_bytes: u64,
    pub answer_bytes: u64,
    pub status: u16,
    /// The request cannot have cost more than this.
    pub most_micro_usd: u64,
}

/// Holds the grants of a run and the store with their keys.
#[derive(Debug)]
pub struct Broker {
    store: Arc<dyn SecretStore>,
    grants: BTreeMap<SecretName, ProviderGrant>,
}

fn denied(why: impl Into<String>) -> TrustError {
    TrustError::new(Code::Denied, why)
}

fn broken(why: &str) -> TrustError {
    TrustError::new(
        Code::Internal,
        format!("the connection to the provider is not in order: {why}"),
    )
}

impl Broker {
    /// The grants come from the kernel, never from a request. A grant that is not exact is refused here.
    pub fn new(store: Arc<dyn SecretStore>, grants: Vec<ProviderGrant>) -> Result<Self> {
        let mut known = BTreeMap::new();
        for grant in grants {
            grant.check()?;
            if known.insert(grant.alias.clone(), grant).is_some() {
                return Err(TrustError::new(
                    Code::InvalidInput,
                    "two grants have the same alias",
                ));
            }
        }
        Ok(Self {
            store,
            grants: known,
        })
    }

    /// Checks a request, sends it and passes the answer on without secrets. Nothing is sent when a check fails.
    pub fn send(
        &self,
        request: &ProviderRequest,
        transport: &dyn Transport,
        show: &mut dyn FnMut(Shown) -> Result<()>,
    ) -> Result<Receipt> {
        let grant = self
            .grants
            .get(&request.alias)
            .ok_or_else(|| denied("this run has no provider with this alias"))?;
        // The address is compared as a whole and never taken apart, so there is nothing to misread in it.
        let endpoint = grant
            .endpoints
            .iter()
            .find(|endpoint| request.url == format!("{}{}", grant.origin, endpoint.path))
            .ok_or_else(|| denied("the grant of this provider does not have this address"))?;
        let bytes = if request.body.is_null() {
            Vec::new()
        } else {
            serde_json::to_vec(&request.body).map_err(|_| denied("the body cannot be written"))?
        };
        let checked = body::check(endpoint.class, &request.body, &bytes, &grant.models)?;
        let ceiling = request.ceiling_micro_usd.min(grant.ceiling_micro_usd);
        if checked.most_micro_usd > ceiling {
            return Err(denied(format!(
                "the request can cost {} millionths of a dollar, and {ceiling} are allowed",
                checked.most_micro_usd
            )));
        }
        if checked.tokens > request.ceiling_tokens {
            return Err(denied(format!(
                "the request can have {} tokens, and {} are allowed",
                checked.tokens, request.ceiling_tokens
            )));
        }

        let secret = grant
            .secret
            .as_ref()
            .map(|name| needed(self.store.as_ref(), name))
            .transpose()?;
        let redactor = Redactor::new(&secret);
        let mut stream = redactor.stream();
        let mut clean = stream.push(&bytes);
        clean.extend(stream.finish());
        if clean != bytes {
            return Err(denied("the body has a part of the key in it"));
        }
        let mut headers: Vec<(&str, Zeroizing<Vec<u8>>)> = grant
            .headers
            .iter()
            .map(|(name, value)| (name.as_str(), Zeroizing::new(value.clone().into_bytes())))
            .collect();
        if !bytes.is_empty() {
            headers.push(("content-type", Zeroizing::new(b"application/json".to_vec())));
        }
        if let Some(secret) = &secret {
            headers.push(auth_header(&grant.auth, secret)?);
        }
        let method = if bytes.is_empty() { "GET" } else { "POST" };
        let sealed = Sealed {
            method,
            url: &request.url,
            headers,
            body: &bytes,
            patience: None,
        };

        let mut answer = Answer {
            redactor: &redactor,
            stream: redactor.stream(),
            status: None,
            bytes: 0,
            longest: grant.longest_answer_bytes,
            shown_too: &[],
        };
        let sent = transport.send(&sealed, &mut |event| answer.take(event, show));
        drop(sealed);
        // The transport had the key, so its words go through the redactor like everything else.
        sent.map_err(|error| TrustError::new(error.code(), redactor.text(error.message())))?;
        let rest = answer.stream.finish();
        let status = answer.status.ok_or_else(|| broken("there was no answer"))?;
        if !rest.is_empty() {
            show(Shown::Data(rest))?;
        }
        Ok(Receipt {
            alias: request.alias.as_str().to_owned(),
            url: request.url.clone(),
            class: endpoint.class,
            model: checked.model,
            request_bytes: bytes.len() as u64,
            answer_bytes: answer.bytes,
            status,
            most_micro_usd: checked.most_micro_usd,
        })
    }
}

/// The header with the key. A key with a character that ends a header would add another one.
fn auth_header<'a>(auth: &'a AuthHeader, secret: &Secret) -> Result<(&'a str, Zeroizing<Vec<u8>>)> {
    if !secret.expose().iter().all(u8::is_ascii_graphic) {
        return Err(TrustError::new(
            Code::SecretInvalid,
            "the stored key has a character that a header cannot have",
        ));
    }
    let start = match auth {
        AuthHeader::Bearer => "Bearer ",
        AuthHeader::Named(_) => "",
    };
    let mut value = Zeroizing::new(Vec::with_capacity(start.len() + secret.expose().len()));
    value.extend_from_slice(start.as_bytes());
    value.extend_from_slice(secret.expose());
    Ok((auth.name(), value))
}

/// An answer on its way to the caller.
struct Answer<'a> {
    redactor: &'a Redactor,
    stream: crate::redact::Stream,
    status: Option<u16>,
    bytes: u64,
    longest: u64,
    /// Headers beside `SHOWN_HEADERS` that the caller needs.
    shown_too: &'static [&'static str],
}

impl Answer<'_> {
    fn take(&mut self, event: Event<'_>, show: &mut dyn FnMut(Shown) -> Result<()>) -> Result<()> {
        match event {
            Event::Head { status, headers } => {
                if self.status.replace(status).is_some() {
                    return Err(broken("it answered twice"));
                }
                if (300..400).contains(&status) {
                    return Err(denied(
                        "the provider wants to send the request to another address",
                    ));
                }
                // Nobody asked for a packed answer, and the redactor finds no key in one. So it does not go on.
                let is_packed = headers.iter().any(|(name, value)| {
                    name.eq_ignore_ascii_case("content-encoding")
                        && !matches!(value.trim().to_ascii_lowercase().as_str(), "" | "identity")
                });
                if is_packed {
                    return Err(broken("the answer is packed, and nobody can read it"));
                }
                let is_shown = |name: &str| {
                    let name = name.to_ascii_lowercase();
                    SHOWN_HEADERS.contains(&name.as_str())
                        || self.shown_too.contains(&name.as_str())
                        || SHOWN_BEGINNINGS.iter().any(|start| name.starts_with(start))
                };
                let headers = headers
                    .iter()
                    .filter(|(name, _)| is_shown(name))
                    .map(|(name, value)| (name.to_ascii_lowercase(), self.redactor.text(value)))
                    .collect();
                show(Shown::Head { status, headers })
            }
            Event::Data(data) => {
                if self.status.is_none() {
                    return Err(broken("there is content before the head"));
                }
                self.bytes += data.len() as u64;
                if self.bytes > self.longest {
                    return Err(broken("the answer does not end"));
                }
                let clean = self.stream.push(data);
                if clean.is_empty() {
                    Ok(())
                } else {
                    show(Shown::Data(clean))
                }
            }
        }
    }
}
