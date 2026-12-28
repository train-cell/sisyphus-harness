//! The sign-in of the owner at a server of tools (MCP over HTTP, plan M8.2 and Appendix B "Brokered use"). The tokens stay in the store of the
//! secrets. A run names the server and its address and gives a message, and this module adds the token itself, to that one address only.
//!
//! A sign-in belongs to a name, the address of the server and the place that gave the tokens. A token goes to the address of its server, and
//! what renews it goes to the address that the owner has approved for that, and neither goes anywhere else.
//!
//! Many servers want a key instead of a sign-in. Then the owner has named a stored one for this server, and it goes in the same way.

use super::grant::{AuthHeader, is_origin};
use super::{
    Answer, Event, Sealed, Shown, Transport, auth_header, broken, denied, is_plain_address,
};
use crate::error::{Code, Result, TrustError};
use crate::redact::Redactor;
use crate::secrets::{Inside, Secret, SecretName, SecretStore, needed};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt::{self, Write as _};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use zeroize::{Zeroize, Zeroizing};

const MOST_NAME: usize = 64;
const MOST_TOKEN: usize = 16 << 10;
const MOST_WORDS: usize = 4 << 10;
/// A call can carry a whole file. The client reads an answer of at most so much too.
const MOST_MESSAGE: usize = 4 << 20;
const LONGEST_ANSWER: u64 = 64 << 20;
const MOST_HEADER: usize = 1 << 10;
/// What the place of the tokens says is a few short members.
const MOST_RENEWED: usize = 64 << 10;
const TO_RENEW: Duration = Duration::from_secs(20);
/// A token that ends in this time can end on its way.
const TOO_LATE_MS: i64 = 60_000;
/// A year, for a number of seconds that nobody believes.
const LONGEST_LIFE_S: u64 = 366 * 24 * 60 * 60;
/// What the client says of itself. Everything else, such as who it is, only this module writes.
const SENT_HEADERS: [&str; 4] = [
    "accept",
    "last-event-id",
    "mcp-protocol-version",
    "mcp-session-id",
];
/// The number of the talk, and why a token is not taken. Both are needed to go on.
const SHOWN_TOO: [&str; 2] = ["mcp-session-id", "www-authenticate"];

fn wrong(why: &str) -> TrustError {
    TrustError::new(
        Code::InvalidInput,
        format!("this sign-in cannot be kept: {why}"),
    )
}

/// The owner has to sign in again. Nothing that a server has said is in it.
fn needs_owner(why: &str) -> TrustError {
    TrustError::new(Code::SignInNeeded, why)
}

/// `https://host/path` or a loopback address: the origin and the path, each in its one spelling. The path may end with a slash, as many do.
fn parts_of(address: &str) -> Option<(&str, &str)> {
    let start = address.find("://")? + 3;
    let at = address[start..]
        .find('/')
        .map_or(address.len(), |at| start + at);
    let (origin, path) = address.split_at(at);
    let is_fit = match path.strip_suffix('/').unwrap_or(path) {
        "" => is_origin(origin),
        plain => is_plain_address(origin, plain),
    };
    is_fit.then_some((origin, path))
}

/// What the owner's program has got at the end of a sign-in.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewSignIn {
    /// The name of the server in the settings.
    pub server: String,
    /// Its whole address. The token goes there and nowhere else.
    pub resource: String,
    /// Who gave the tokens.
    pub issuer: String,
    /// Where they are renewed.
    pub token_endpoint: String,
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
    /// Whether the secret of the client goes in a header (`client_secret_basic`) and not in the body.
    #[serde(default)]
    pub secret_in_header: bool,
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    /// Seconds from now.
    #[serde(default)]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub scope: Option<String>,
    /// The name of the server for a renewal, when it is not its address.
    #[serde(default)]
    pub audience: Option<String>,
}

impl Drop for NewSignIn {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
        self.client_secret.zeroize();
    }
}

impl fmt::Debug for NewSignIn {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "NewSignIn({} at {})", self.server, self.resource)
    }
}

/// Where a sign-in counts, and nothing that is a secret. The kernel lists these for the owner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SignedIn {
    pub server: String,
    pub resource: String,
    pub issuer: String,
    pub scope: Option<String>,
}

/// The tokens of one server, as they are in the store.
#[derive(Serialize, Deserialize)]
struct Tokens {
    server: String,
    resource: String,
    token_endpoint: String,
    client_id: String,
    client_secret: Option<String>,
    secret_in_header: bool,
    access_token: String,
    refresh_token: Option<String>,
    expires_at_ms: Option<i64>,
    audience: String,
}

impl Drop for Tokens {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
        self.client_secret.zeroize();
    }
}

impl fmt::Debug for Tokens {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "Tokens({} at {})", self.server, self.resource)
    }
}

/// A token as RFC 6750 spells it. Any other sign could begin another header.
fn is_token(text: &str) -> bool {
    (8..=MOST_TOKEN).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_graphic())
}

/// Something that stands in a header or a list: visible, on one line and not long.
fn is_word(text: &str, most: usize) -> bool {
    !text.is_empty()
        && text.len() <= most
        && text
            .bytes()
            .all(|byte| byte.is_ascii_graphic() || byte == b' ')
}

/// The name of a server in the settings of the owner. It stands in lists and in the log, so it is one short line of visible letters.
#[must_use]
pub fn is_server_name(name: &str) -> bool {
    is_word(name, MOST_NAME)
}

fn expires_at(now_ms: i64, seconds: Option<u64>) -> Option<i64> {
    let seconds = i64::try_from(seconds?.min(LONGEST_LIFE_S)).ok()?;
    Some(now_ms.saturating_add(seconds * 1_000))
}

/// The name in the store. The address is a part of it, so the token of one address is never found for another one.
fn name_of(server: &str, resource: &str) -> Result<SecretName> {
    let sum = Sha256::digest(format!("{server}\n{resource}").as_bytes());
    let mut name = "mcp.".to_owned();
    for byte in &sum[..20] {
        let _ = write!(name, "{byte:02x}");
    }
    SecretName::own(&name)
}

impl NewSignIn {
    /// Where it counts, when everything in it can be kept.
    pub fn check(&self) -> Result<SignedIn> {
        if !is_server_name(&self.server) {
            return Err(wrong("the server has no plain name"));
        }
        if parts_of(&self.resource).is_none() {
            return Err(wrong(
                "the address of the server is https with a plain host and path, or http to 127.0.0.1",
            ));
        }
        if parts_of(&self.token_endpoint).is_none() {
            return Err(wrong("the tokens come from an address that is not plain"));
        }
        let words = [
            Some(&self.issuer),
            Some(&self.client_id),
            self.scope.as_ref(),
            self.audience.as_ref(),
        ];
        if !words
            .into_iter()
            .flatten()
            .all(|word| is_word(word, MOST_WORDS))
        {
            return Err(wrong("one of its words is empty, too long or not visible"));
        }
        let secrets = [
            Some(&self.access_token),
            self.refresh_token.as_ref(),
            self.client_secret.as_ref(),
        ];
        if !secrets.into_iter().flatten().all(|text| is_token(text)) {
            return Err(TrustError::new(
                Code::SecretInvalid,
                "a token of this sign-in has a sign that a header cannot have, or no usual length",
            ));
        }
        Ok(SignedIn {
            server: self.server.clone(),
            resource: self.resource.clone(),
            issuer: self.issuer.clone(),
            scope: self.scope.clone(),
        })
    }

    fn tokens(mut self, now_ms: i64) -> Tokens {
        let resource = std::mem::take(&mut self.resource);
        Tokens {
            server: std::mem::take(&mut self.server),
            token_endpoint: std::mem::take(&mut self.token_endpoint),
            client_id: std::mem::take(&mut self.client_id),
            client_secret: self.client_secret.take(),
            secret_in_header: self.secret_in_header,
            access_token: std::mem::take(&mut self.access_token),
            refresh_token: self.refresh_token.take(),
            expires_at_ms: expires_at(now_ms, self.expires_in),
            audience: self.audience.take().unwrap_or_else(|| resource.clone()),
            resource,
        }
    }
}

impl SignedIn {
    #[must_use]
    pub fn is_at(&self, server: &str, resource: &str) -> bool {
        self.server == server && self.resource == resource
    }
}

/// The tokens and the secret of the client, for whoever takes secrets out of a text. Empty when nothing is there any more.
pub fn secrets_of(store: &dyn SecretStore, at: &SignedIn) -> Result<Vec<Secret>> {
    let Some(tokens) = Tokens::of(store, &at.server, &at.resource)? else {
        return Ok(Vec::new());
    };
    tokens.secrets()
}

impl Tokens {
    fn of(store: &dyn SecretStore, server: &str, resource: &str) -> Result<Option<Self>> {
        let Some(text) = store.read(&name_of(server, resource)?, &Inside(()))? else {
            return Ok(None);
        };
        let tokens: Self = serde_json::from_slice(text.expose()).map_err(|_| {
            TrustError::new(
                Code::SecretStore,
                "the stored sign-in of this server is damaged",
            )
        })?;
        // The name in the store is a digest of both, and the words say it once more.
        Ok((tokens.server == server && tokens.resource == resource).then_some(tokens))
    }

    fn keep(&self, store: &dyn SecretStore) -> Result<()> {
        let text = serde_json::to_vec(self)
            .map_err(|_| TrustError::new(Code::Internal, "the sign-in cannot be written"))?;
        store.set(&name_of(&self.server, &self.resource)?, Secret::new(text)?)
    }

    fn secrets(&self) -> Result<Vec<Secret>> {
        let each = [
            Some(&self.access_token),
            self.refresh_token.as_ref(),
            self.client_secret.as_ref(),
        ];
        each.into_iter()
            .flatten()
            .map(|text| Secret::new(text.clone().into_bytes()))
            .collect()
    }

    /// The header with which a message goes to the server.
    fn bearer(&self) -> (&'static str, Zeroizing<Vec<u8>>) {
        let mut value = Zeroizing::new(Vec::with_capacity(7 + self.access_token.len()));
        value.extend_from_slice(b"Bearer ");
        value.extend_from_slice(self.access_token.as_bytes());
        ("authorization", value)
    }

    fn ends_soon(&self, now_ms: i64) -> bool {
        self.expires_at_ms
            .is_some_and(|at| at.saturating_sub(TOO_LATE_MS) <= now_ms)
    }

    /// Asks the place that gave the tokens for new ones (RFC 6749, section 6).
    fn renewed(&self, transport: &dyn Transport, now_ms: i64) -> Result<Self> {
        let Some(refresh) = &self.refresh_token else {
            return Err(needs_owner("the sign-in at this server is over"));
        };
        let mut form = Zeroizing::new(String::with_capacity(
            3 * (refresh.len() + self.audience.len() + self.client_id.len()) + (64 << 10),
        ));
        put(&mut form, "grant_type", "refresh_token");
        put(&mut form, "refresh_token", refresh);
        put(&mut form, "resource", &self.audience);
        let mut headers: Vec<(&str, Zeroizing<Vec<u8>>)> = vec![
            ("accept", Zeroizing::new(b"application/json".to_vec())),
            (
                "content-type",
                Zeroizing::new(b"application/x-www-form-urlencoded".to_vec()),
            ),
        ];
        match &self.client_secret {
            Some(secret) if self.secret_in_header => {
                headers.push(("authorization", basic(&self.client_id, secret)));
            }
            secret => {
                put(&mut form, "client_id", &self.client_id);
                if let Some(secret) = secret {
                    put(&mut form, "client_secret", secret);
                }
            }
        }
        let sealed = Sealed {
            method: "POST",
            url: &self.token_endpoint,
            headers,
            body: form.as_bytes(),
            patience: Some(TO_RENEW),
        };
        let mut status = 0;
        let mut said = Zeroizing::new(Vec::with_capacity(MOST_RENEWED));
        let sent = transport.send(&sealed, &mut |event| {
            match event {
                Event::Head { status: head, .. } => status = head,
                Event::Data(data) if said.len() + data.len() > MOST_RENEWED => {
                    return Err(broken("the answer does not end"));
                }
                Event::Data(data) => said.extend_from_slice(data),
            }
            Ok(())
        });
        // The words of the transport and those of the other side stay here: they can have a token in them.
        sent.map_err(|_| {
            TrustError::new(
                Code::Internal,
                "the sign-in at this server could not be renewed now",
            )
        })?;
        if (400..500).contains(&status) && status != 408 && status != 429 {
            return Err(needs_owner(
                "the sign-in at this server is not taken any more",
            ));
        }
        let mut new: Renewed = (status == 200)
            .then(|| serde_json::from_slice(&said).ok())
            .flatten()
            .ok_or_else(|| {
                TrustError::new(
                    Code::Internal,
                    "the sign-in at this server could not be renewed now",
                )
            })?;
        let is_bearer = new
            .token_type
            .as_ref()
            .is_none_or(|kind| kind.eq_ignore_ascii_case("bearer"));
        let refresh_token = new.refresh_token.take().or_else(|| Some(refresh.clone()));
        if !is_bearer
            || !is_token(&new.access_token)
            || !refresh_token.as_deref().is_some_and(is_token)
        {
            return Err(needs_owner("the new token of this server cannot be used"));
        }
        Ok(Self {
            server: self.server.clone(),
            resource: self.resource.clone(),
            token_endpoint: self.token_endpoint.clone(),
            client_id: self.client_id.clone(),
            client_secret: self.client_secret.clone(),
            secret_in_header: self.secret_in_header,
            access_token: std::mem::take(&mut new.access_token),
            refresh_token,
            expires_at_ms: expires_at(now_ms, new.expires_in),
            audience: self.audience.clone(),
        })
    }
}

#[derive(Deserialize)]
struct Renewed {
    access_token: String,
    #[serde(default)]
    token_type: Option<String>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

impl Drop for Renewed {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}

/// One member of a form. Everything but letters and digits is written as `%XX`.
fn put(form: &mut String, name: &str, value: &str) {
    if !form.is_empty() {
        form.push('&');
    }
    form.push_str(name);
    form.push('=');
    encoded(form, value);
}

fn encoded(into: &mut String, value: &str) {
    const HEX: [u8; 16] = *b"0123456789ABCDEF";
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            into.push(char::from(byte));
        } else {
            into.push('%');
            into.push(char::from(HEX[usize::from(byte >> 4)]));
            into.push(char::from(HEX[usize::from(byte & 15)]));
        }
    }
}

/// RFC 6749, section 2.3.1: both parts are written as in a form first.
fn basic(client_id: &str, secret: &str) -> Zeroizing<Vec<u8>> {
    use base64::Engine;
    let mut plain = Zeroizing::new(String::with_capacity(
        3 * (client_id.len() + secret.len()) + 1,
    ));
    encoded(&mut plain, client_id);
    plain.push(':');
    encoded(&mut plain, secret);
    let mut value = Zeroizing::new(b"Basic ".to_vec());
    let coded = Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(plain.as_bytes()));
    value.extend_from_slice(coded.as_bytes());
    value
}

/// How a message goes to a server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Way {
    /// Opens the stream in which the server speaks by itself.
    Get,
    Post,
    /// Ends the talk.
    Delete,
}

/// One message of a run to a server at which the owner has signed in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerRequest {
    pub server: String,
    pub resource: String,
    pub way: Way,
    /// Names in small letters.
    pub headers: Vec<(String, String)>,
    /// JSON for `POST`, and else nothing.
    pub body: String,
    /// Nothing of the run leaves this computer, so no token is renewed elsewhere for it.
    pub stays_here: bool,
}

/// What the kernel writes down of a message: numbers, and no content.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ServerReceipt {
    pub status: u16,
    pub request_bytes: u64,
    pub answer_bytes: u64,
}

impl ServerRequest {
    fn check(&self) -> Result<()> {
        if parts_of(&self.resource).is_none() {
            return Err(denied("the address of the server is not plain"));
        }
        let is_posted = self.way == Way::Post;
        if is_posted == self.body.is_empty() || self.body.len() > MOST_MESSAGE {
            return Err(denied(
                "only a POST has a message, and it has at most 4 MiB",
            ));
        }
        for (at, (name, value)) in self.headers.iter().enumerate() {
            let is_twice = self.headers[..at].iter().any(|(other, _)| other == name);
            if is_twice || !SENT_HEADERS.contains(&name.as_str()) || !is_word(value, MOST_HEADER) {
                return Err(denied("a message to this server has no such header"));
            }
        }
        Ok(())
    }

    /// Sends it with this header, which says who asks. None of the `secrets` may stand in the message or in what is shown. When the server does
    /// not take the header, `Ok(None)` comes back and nothing was shown, if `may_renew`.
    fn send_with(
        &self,
        secrets: &[Secret],
        who: (&str, Zeroizing<Vec<u8>>),
        transport: &dyn Transport,
        may_renew: bool,
        show: &mut dyn FnMut(Shown) -> Result<()>,
    ) -> Result<Option<ServerReceipt>> {
        let redactor = Redactor::new(secrets);
        let mut stream = redactor.stream();
        let mut clean = stream.push(self.body.as_bytes());
        clean.extend(stream.finish());
        if clean != self.body.as_bytes() {
            return Err(denied(
                "the message has a part of the token or the key in it",
            ));
        }
        let mut headers: Vec<(&str, Zeroizing<Vec<u8>>)> = self
            .headers
            .iter()
            .map(|(name, value)| (name.as_str(), Zeroizing::new(value.clone().into_bytes())))
            .collect();
        if !self.body.is_empty() {
            headers.push(("content-type", Zeroizing::new(b"application/json".to_vec())));
        }
        headers.push(who);
        let sealed = Sealed {
            method: match self.way {
                Way::Get => "GET",
                Way::Post => "POST",
                Way::Delete => "DELETE",
            },
            url: &self.resource,
            headers,
            body: self.body.as_bytes(),
            patience: None,
        };
        let mut answer = Answer {
            redactor: &redactor,
            stream: redactor.stream(),
            status: None,
            bytes: 0,
            longest: LONGEST_ANSWER,
            shown_too: &SHOWN_TOO,
        };
        let mut is_refused = false;
        let sent = transport.send(&sealed, &mut |event| {
            if may_renew && matches!(event, Event::Head { status: 401, .. }) {
                is_refused = true;
                return Err(broken("the token is not taken"));
            }
            answer.take(event, show)
        });
        drop(sealed);
        if is_refused {
            return Ok(None);
        }
        sent.map_err(|error| TrustError::new(error.code(), redactor.text(error.message())))?;
        let rest = answer.stream.finish();
        let status = answer.status.ok_or_else(|| broken("there was no answer"))?;
        if !rest.is_empty() {
            show(Shown::Data(rest))?;
        }
        Ok(Some(ServerReceipt {
            status,
            request_bytes: self.body.len() as u64,
            answer_bytes: answer.bytes,
        }))
    }
}

impl AuthHeader {
    /// The header for the key of a server of tools, in any spelling of its letters. One that a message has anyway is none for a key.
    pub fn for_server(name: Option<&str>) -> Result<Self> {
        let header = Self::for_collector(name.map(str::to_ascii_lowercase).as_deref())?;
        if SENT_HEADERS.contains(&header.name()) {
            return Err(TrustError::new(
                Code::InvalidInput,
                "the header of the key is one that each message to a server has",
            ));
        }
        Ok(header)
    }
}

/// Sends one message with a stored key, and passes the answer on without it. Whoever calls has made sure that the owner has named this key and
/// this header for exactly this server.
pub fn send_with_key(
    store: &dyn SecretStore,
    request: &ServerRequest,
    (name, header): (&SecretName, &AuthHeader),
    transport: &dyn Transport,
    show: &mut dyn FnMut(Shown) -> Result<()>,
) -> Result<ServerReceipt> {
    request.check()?;
    let key = [needed(store, name)?];
    let who = auth_header(header, &key[0])?;
    request
        .send_with(&key, who, transport, false, show)?
        .ok_or_else(|| broken("there was no answer"))
}

/// Sends messages with the tokens of the owner, and renews a token that has ended.
#[derive(Debug, Default)]
pub struct ServerDoor {
    /// A place that takes each renewing word once would refuse the second of two renewals, and the sign-in would be lost.
    renews: Mutex<()>,
    /// Held only for a moment. The owner who signs out waits for no server, and a renewal that comes late brings nothing back.
    writes: Mutex<()>,
}

fn locked(mutex: &Mutex<()>) -> MutexGuard<'_, ()> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl ServerDoor {
    /// Keeps a sign-in in the place of an older one, and says where it counts.
    pub fn sign_in(
        &self,
        store: &dyn SecretStore,
        given: NewSignIn,
        now_ms: i64,
    ) -> Result<SignedIn> {
        let at = given.check()?;
        let tokens = given.tokens(now_ms);
        let _one_at_a_time = locked(&self.writes);
        tokens.keep(store)?;
        Ok(at)
    }

    /// Forgets the tokens of a server. The answer says whether there were any.
    pub fn sign_out(&self, store: &dyn SecretStore, server: &str, resource: &str) -> Result<bool> {
        let _one_at_a_time = locked(&self.writes);
        store.delete(&name_of(server, resource)?)
    }

    /// Sends one message to its server and passes the answer on without secrets. Nothing is sent without a sign-in for exactly this address.
    pub fn send(
        &self,
        store: &dyn SecretStore,
        request: &ServerRequest,
        transport: &dyn Transport,
        now_ms: i64,
        show: &mut dyn FnMut(Shown) -> Result<()>,
    ) -> Result<ServerReceipt> {
        request.check()?;
        let mut tokens = Self::tokens_for(store, request)?;
        if tokens.ends_soon(now_ms) && tokens.refresh_token.is_some() {
            tokens = self.renew(store, request, &tokens, transport, now_ms)?;
        }
        let may_renew = tokens.refresh_token.is_some();
        let (secrets, who) = (tokens.secrets()?, tokens.bearer());
        if let Some(receipt) = request.send_with(&secrets, who, transport, may_renew, show)? {
            return Ok(receipt);
        }
        // A server that says no to the token has done nothing with the message, so it can go once more.
        tokens = self.renew(store, request, &tokens, transport, now_ms)?;
        request
            .send_with(&tokens.secrets()?, tokens.bearer(), transport, false, show)?
            .ok_or_else(|| broken("there was no answer"))
    }

    fn tokens_for(store: &dyn SecretStore, request: &ServerRequest) -> Result<Tokens> {
        Tokens::of(store, &request.server, &request.resource)?
            .ok_or_else(|| needs_owner("nobody has signed in at this server"))
    }

    fn renew(
        &self,
        store: &dyn SecretStore,
        request: &ServerRequest,
        old: &Tokens,
        transport: &dyn Transport,
        now_ms: i64,
    ) -> Result<Tokens> {
        let _one_at_a_time = locked(&self.renews);
        // Another request may have done it while this one waited.
        let now = Self::tokens_for(store, request)?;
        if now.access_token != old.access_token {
            return Ok(now);
        }
        if request.stays_here && !now.token_endpoint.starts_with("http://") {
            return Err(needs_owner(
                "the sign-in at this server is renewed on the internet, and nothing of this run leaves this computer",
            ));
        }
        let new = now.renewed(transport, now_ms)?;
        let _for_a_moment = locked(&self.writes);
        // The owner can have signed out, or in anew, while the other side was asked.
        let still = Self::tokens_for(store, request)?;
        if still.access_token != old.access_token {
            return Ok(still);
        }
        new.keep(store)?;
        Ok(new)
    }
}
