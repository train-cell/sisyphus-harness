//! A server of the test that speaks TLS, with certificates that the test signs itself. No list of the system is changed.
use super::provider::{Got, answer, read_request};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rcgen::{BasicConstraints, CertificateParams, IsCa, Issuer, KeyPair};
use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::{ServerConfig, ServerConnection, StreamOwned};
use std::io::Write;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;

/// A certificate as a file of roots has it.
fn pem_of(der: &[u8]) -> String {
    let text = STANDARD.encode(der);
    let lines: Vec<&str> = text
        .as_bytes()
        .chunks(64)
        .map(|line| std::str::from_utf8(line).unwrap())
        .collect();
    format!(
        "-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n",
        lines.join("\n")
    )
}

/// Somebody who signs certificates.
pub struct Signer {
    pub pem: String,
    issuer: Issuer<'static, KeyPair>,
}

impl Signer {
    pub fn new() -> Self {
        let key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::new(Vec::<String>::new()).unwrap();
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let der = params.self_signed(&key).unwrap();
        let pem = pem_of(der.der());
        Self {
            pem,
            issuer: Issuer::new(params, key),
        }
    }

    /// The settings of a server that says it is `name`.
    pub fn server(&self, name: &str, change: impl FnOnce(&mut CertificateParams)) -> ServerConfig {
        let key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::new(vec![name.to_owned()]).unwrap();
        change(&mut params);
        let certificate = params.signed_by(&key, &self.issuer).unwrap();
        #[allow(deprecated)]
        let cipher = rustls::crypto::ring::default_provider();
        ServerConfig::builder_with_provider(Arc::new(cipher))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![certificate.der().clone()],
                PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key.serialize_der())),
            )
            .unwrap()
    }
}

pub type Heard = Arc<Mutex<Vec<Got>>>;

/// A provider that speaks TLS and answers each request with an empty list. Its port and what it has heard.
pub fn provider(config: ServerConfig) -> (u16, Heard) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let heard = Heard::default();
    let kept = Arc::clone(&heard);
    let config = Arc::new(config);
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let session = ServerConnection::new(Arc::clone(&config)).unwrap();
            let mut stream = StreamOwned::new(session, stream);
            if let Some(request) = read_request(&mut stream) {
                kept.lock().unwrap().push(request);
                let text = answer("200 OK", "", "{\"data\":[]}");
                // intentionally ignored: a caller who has gone needs no answer
                let _ = stream.write_all(text.as_bytes());
                stream.conn.send_close_notify();
                // intentionally ignored: the same
                let _ = stream.flush();
            }
        }
    });
    (port, heard)
}
