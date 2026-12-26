//! The way out to a provider: HTTP/1.1 over TLS, to exactly the address that the broker has checked. The certificate of the host is
//! checked against the roots that the system keeps, no redirect is followed, no proxy or key comes from the environment, and a
//! request can be stopped at any moment.

use harness_trust::secrets::broker::{Event, Sealed, Transport};
use harness_trust::{Code, Result, TrustError};
use std::fs;
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use ureq::Agent;
use ureq::http::{HeaderValue, Request, Response};
use ureq::tls::{Certificate, PemItem, RootCerts, TlsConfig, parse_pem};

/// Where systems keep the roots that they trust: macOS and Alpine, Debian, Fedora, SUSE.
const ROOTS: [&str; 4] = [
    "/etc/ssl/cert.pem",
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/ca-bundle.pem",
];
const TO_CONNECT: Duration = Duration::from_secs(20);
const TO_SEND: Duration = Duration::from_secs(120);
/// A model can think for a while before its next word. Whoever has less patience stops the request.
const BETWEEN_WORDS: Duration = Duration::from_secs(600);
const LONGEST: Duration = Duration::from_secs(3600);
const PIECE: usize = 64 << 10;
/// For one request of an export (`Http::post`). Somebody waits at the terminal for it.
const TO_REACH: Duration = Duration::from_secs(5);
const TO_TAKE: Duration = Duration::from_secs(20);
/// The answer of a collector says two short things.
const MOST_ANSWER: usize = 64 << 10;
const UNPROVEN: &str = "its certificate or its encryption is not in order";

/// Stops one request, from any thread.
#[derive(Debug, Clone)]
pub struct Cord {
    agent: Agent,
    is_pulled: Arc<AtomicBool>,
}

impl Cord {
    pub fn pull(&self) {
        self.is_pulled.store(true, Ordering::SeqCst);
        self.agent.clone().shutdown();
    }

    pub fn is_pulled(&self) -> bool {
        self.is_pulled.load(Ordering::SeqCst)
    }
}

/// What became of one `Http::post`, with a word for the reason.
#[derive(Debug, PartialEq, Eq)]
pub enum Posted {
    /// Certainly no byte of the body has left.
    NotSent(&'static str),
    /// It can have arrived. The status is there when at least the head of an answer came.
    Unknown(Option<u16>, &'static str),
    /// A whole answer. Only one of the 200s has a body here: what somebody else says about a failure is not read.
    Answered(u16, Vec<u8>),
}

/// Sends one request. It keeps no connection for the next one.
#[derive(Debug)]
pub struct Http {
    cord: Cord,
}

impl Http {
    /// With the roots of the system. A loopback address without encryption needs none.
    pub fn of_the_system(name: &str) -> Result<Self> {
        Ok(Self::with_roots(name, &system_roots()?))
    }

    pub fn with_roots(name: &str, roots: &[Certificate<'static>]) -> Self {
        // `ring` agrees on no key that also withstands a quantum computer, and that is why `rustls` calls it old. The other choice needs
        // a license that is not on the list of this project.
        #[allow(deprecated)]
        let cipher = rustls::crypto::ring::default_provider();
        let tls = TlsConfig::builder()
            .root_certs(RootCerts::new_with_certs(roots))
            .unversioned_rustls_crypto_provider(Arc::new(cipher))
            .build();
        let agent = Agent::config_builder()
            .proxy(None)
            // The head of a redirect is an answer, and the broker refuses it.
            .max_redirects(0)
            .max_redirects_will_error(false)
            .http_status_as_error(false)
            .user_agent(name)
            .accept("application/json, text/event-stream")
            .max_idle_connections(0)
            .timeout_resolve(Some(TO_CONNECT))
            .timeout_connect(Some(TO_CONNECT))
            .timeout_send_request(Some(TO_SEND))
            .timeout_send_body(Some(TO_SEND))
            .timeout_per_read(Some(BETWEEN_WORDS))
            .timeout_global(Some(LONGEST))
            .tls_config(tls)
            .build()
            .new_agent();
        let cord = Cord {
            agent,
            is_pulled: Arc::default(),
        };
        Self { cord }
    }

    pub fn cord(&self) -> Cord {
        self.cord.clone()
    }

    /// Sends one JSON body to an address of the owner and reads its short answer, all of it in `left` at most. No secret goes along and no
    /// grant is needed: the caller has checked the address, and the owner has seen the body (decision D72). It tries once.
    pub fn post(&self, url: &str, body: &str, left: Duration) -> Posted {
        let request = Request::post(url)
            .header("content-type", "application/json")
            .body(body.as_bytes());
        let Ok(request) = request else {
            return Posted::NotSent("address");
        };
        let request = self
            .cord
            .agent
            .configure_request(request)
            .accept("application/json")
            .timeout_resolve(Some(TO_REACH))
            .timeout_connect(Some(TO_REACH))
            .timeout_global(Some(left.min(TO_TAKE)))
            .build();
        let response = match self.cord.agent.run(request) {
            Ok(response) => response,
            Err(error) => return self.lost(&error, None),
        };
        let status = response.status().as_u16();
        if !response.status().is_success() {
            return Posted::Answered(status, Vec::new());
        }
        let mut answer = Vec::new();
        let mut reader = response
            .into_body()
            .into_reader()
            .take(MOST_ANSWER as u64 + 1);
        match reader.read_to_end(&mut answer) {
            Err(error) => self.lost(&error.into(), Some(status)),
            // A stop can look like the end of an answer that says nothing about its length.
            Ok(_) if self.cord.is_pulled() => Posted::Unknown(Some(status), "stopped"),
            Ok(_) if answer.len() > MOST_ANSWER => Posted::Unknown(Some(status), "too_long"),
            Ok(_) => Posted::Answered(status, answer),
        }
    }

    /// Whether a request that failed can have arrived. When that is not certain, it can.
    fn lost(&self, error: &ureq::Error, status: Option<u16>) -> Posted {
        use std::io::ErrorKind;
        use ureq::{Error, Timeout};
        let is_unproven = |error: &rustls::Error| {
            matches!(
                error,
                rustls::Error::InvalidCertificate(_) | rustls::Error::PeerIncompatible(_)
            )
        };
        match error {
            _ if self.cord.is_pulled() => Posted::Unknown(status, "stopped"),
            Error::HostNotFound => Posted::NotSent("no_host"),
            Error::ConnectionFailed | Error::Timeout(Timeout::Resolve | Timeout::Connect) => {
                Posted::NotSent("no_connection")
            }
            Error::Timeout(_) => Posted::Unknown(status, "timed_out"),
            Error::Rustls(error) if is_unproven(error) => Posted::NotSent("certificate"),
            Error::Io(error) => {
                let inner = error.get_ref().and_then(|inner| inner.downcast_ref());
                match error.kind() {
                    _ if inner.is_some_and(is_unproven) => Posted::NotSent("certificate"),
                    ErrorKind::ConnectionRefused
                    | ErrorKind::HostUnreachable
                    | ErrorKind::NetworkUnreachable
                    | ErrorKind::AddrNotAvailable => Posted::NotSent("no_connection"),
                    _ => Posted::Unknown(status, "broke_off"),
                }
            }
            _ => Posted::Unknown(status, "broke_off"),
        }
    }

    /// An error in words of this program. The library could name an address or a header.
    fn failed(&self, error: &ureq::Error) -> TrustError {
        use ureq::Error;
        let why = match error {
            _ if self.cord.is_pulled() => "it was stopped",
            Error::Timeout(_) => "it took too long",
            Error::HostNotFound => "nobody knows its host",
            Error::Rustls(_) | Error::Tls(_) => UNPROVEN,
            // During the handshake the reason is wrapped once more.
            Error::Io(inner)
                if inner
                    .get_ref()
                    .is_some_and(|inner| inner.is::<rustls::Error>()) =>
            {
                UNPROVEN
            }
            Error::Http(_) | Error::BadUri(_) => {
                return TrustError::new(Code::Denied, "the request cannot be written");
            }
            _ => "it broke off",
        };
        broken(why)
    }

    fn ask(&self, request: &Sealed<'_>) -> Result<Response<ureq::Body>> {
        let mut builder = Request::builder()
            .method(request.method())
            .uri(request.url());
        request.for_each_header(&mut |name, value| {
            if let (Some(headers), Ok(name), Ok(mut value)) = (
                builder.headers_mut(),
                ureq::http::HeaderName::from_bytes(name.as_bytes()),
                HeaderValue::from_bytes(value),
            ) {
                // So no log and no error of the library prints it.
                value.set_sensitive(true);
                headers.insert(name, value);
            }
        });
        let unwritten = |_| TrustError::new(Code::Denied, "the request cannot be written");
        let answer = if request.body().is_empty() {
            self.cord.agent.run(builder.body(()).map_err(unwritten)?)
        } else {
            let body = builder.body(request.body()).map_err(unwritten)?;
            self.cord.agent.run(body)
        };
        answer.map_err(|error| self.failed(&error))
    }
}

fn broken(why: &str) -> TrustError {
    TrustError::new(
        Code::Internal,
        format!("the connection to the provider failed: {why}"),
    )
}

impl Transport for Http {
    fn send(
        &self,
        request: &Sealed<'_>,
        answer: &mut dyn FnMut(Event<'_>) -> Result<()>,
    ) -> Result<()> {
        let response = self.ask(request)?;
        let headers: Vec<(String, String)> = response
            .headers()
            .iter()
            .filter_map(|(name, value)| Some((name.to_string(), value.to_str().ok()?.to_owned())))
            .collect();
        answer(Event::Head {
            status: response.status().as_u16(),
            headers: &headers,
        })?;
        let mut body = response.into_body().into_reader();
        let mut piece = vec![0; PIECE];
        loop {
            let read = match body.read(&mut piece) {
                Ok(read) => read,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    let is_stopped = self.cord.is_pulled();
                    return Err(broken(if is_stopped {
                        "it was stopped"
                    } else {
                        "the answer broke off"
                    }));
                }
            };
            // A stop can look like the end of an answer that says nothing about its length.
            if self.cord.is_pulled() {
                return Err(broken("it was stopped"));
            }
            if read == 0 {
                return Ok(());
            }
            answer(Event::Data(&piece[..read]))?;
        }
    }
}

/// The roots of the first of the known files that is there. Only the system itself may be able to change it.
fn system_roots() -> Result<Vec<Certificate<'static>>> {
    for path in ROOTS {
        let is_of_the_system =
            fs::metadata(path).is_ok_and(|found| found.uid() == 0 && found.mode() & 0o022 == 0);
        if !is_of_the_system {
            continue;
        }
        if let Ok(text) = fs::read(path) {
            let roots = certificates(&text);
            if !roots.is_empty() {
                return Ok(roots);
            }
        }
    }
    Err(TrustError::new(
        Code::Internal,
        "this system has no list of the certificates that it trusts, so no provider can be reached safely",
    ))
}

/// What cannot be read is left out: it trusts nobody.
pub fn certificates(pem: &[u8]) -> Vec<Certificate<'static>> {
    parse_pem(pem)
        .filter_map(|item| match item {
            Ok(PemItem::Certificate(found)) => Some(found),
            _ => None,
        })
        .collect()
}
