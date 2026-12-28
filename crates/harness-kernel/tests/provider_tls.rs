//! The connection to a provider elsewhere: who is there must be proven before the key is said. The provider is a server of the test on
//! this computer with certificates that the test makes. No list of the system is changed, and nothing outside is asked.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use common::provider::{Got, answer, read_request};
use harness_kernel::provider::transport::{Http, Posted, certificates};
use harness_trust::secrets::broker::{
    AuthHeader, BodyClass, Broker, Endpoint, ProviderGrant, ProviderRequest, Shown,
};
use harness_trust::secrets::{MemoryStore, Secret, SecretName, SecretStore};
use rcgen::{BasicConstraints, CertificateParams, IsCa, Issuer, KeyPair, date_time_ymd};
use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::{ServerConfig, ServerConnection, StreamOwned};
use serde_json::Value;
use std::io::Write;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

fn key() -> String {
    format!("{}{}", "sk-example-", "w3".repeat(12))
}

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
struct Signer {
    pem: String,
    issuer: Issuer<'static, KeyPair>,
}

impl Signer {
    fn new() -> Self {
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
    fn server(&self, name: &str, change: impl FnOnce(&mut CertificateParams)) -> ServerConfig {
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

type Heard = Arc<Mutex<Vec<Got>>>;

/// A provider that speaks TLS and answers each request with an empty list. Its port and what it has heard.
fn provider(config: ServerConfig) -> (u16, Heard) {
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

/// Asks for the list of models. The text of the answer, or the message of the refusal.
fn ask(port: u16, http: &Http) -> Result<String, String> {
    let store = MemoryStore::default();
    let name = SecretName::new("cloud-key").unwrap();
    store
        .set(&name, Secret::new(key().into_bytes()).unwrap())
        .unwrap();
    let grant = ProviderGrant {
        alias: SecretName::new("cloud").unwrap(),
        origin: format!("https://localhost:{port}"),
        secret: Some(name),
        auth: AuthHeader::Bearer,
        headers: Vec::new(),
        endpoints: vec![Endpoint {
            path: "/v1/models".to_owned(),
            class: BodyClass::ModelList,
        }],
        models: Vec::new(),
        ceiling_micro_usd: 0,
        longest_answer_bytes: 1 << 20,
    };
    let request = ProviderRequest {
        alias: SecretName::new("cloud").unwrap(),
        url: format!("https://localhost:{port}/v1/models"),
        body: Value::Null,
        ceiling_micro_usd: 0,
        ceiling_tokens: 0,
    };
    let mut text = Vec::new();
    Broker::new(Arc::new(store), vec![grant])
        .unwrap()
        .send(&request, http, &mut |shown| {
            if let Shown::Data(data) = shown {
                text.extend(data);
            }
            Ok(())
        })
        .map_err(|error| error.message().to_owned())?;
    Ok(String::from_utf8(text).unwrap())
}

fn trusting(signer: &Signer) -> Http {
    Http::with_roots("a-test", &certificates(signer.pem.as_bytes()))
}

#[test]
fn a_provider_with_a_good_certificate_gets_the_key_over_an_encrypted_connection() {
    let signer = Signer::new();
    let (port, heard) = provider(signer.server("localhost", |_| {}));
    assert_eq!(
        ask(port, &trusting(&signer)),
        Ok("{\"data\":[]}".to_owned())
    );
    let [got] = heard.lock().unwrap().clone().try_into().unwrap();
    assert_eq!(got.line, "GET /v1/models HTTP/1.1");
    let expected = format!("Bearer {}", key());
    assert_eq!(got.header("authorization"), Some(expected.as_str()));
    assert_eq!(got.header("user-agent"), Some("a-test"));
}

#[test]
fn whoever_cannot_prove_who_they_are_hears_nothing() {
    let (signer, stranger) = (Signer::new(), Signer::new());
    let past = |params: &mut CertificateParams| {
        params.not_before = date_time_ymd(2020, 1, 1);
        params.not_after = date_time_ymd(2021, 1, 1);
    };
    for (what, config, http) in [
        (
            "signed by a stranger",
            stranger.server("localhost", |_| {}),
            trusting(&signer),
        ),
        (
            "for another host",
            signer.server("models.example", |_| {}),
            trusting(&signer),
        ),
        (
            "of an earlier year",
            signer.server("localhost", past),
            trusting(&signer),
        ),
        (
            "unknown to the system",
            signer.server("localhost", |_| {}),
            Http::of_the_system("a-test").unwrap(),
        ),
        (
            "nobody is trusted",
            signer.server("localhost", |_| {}),
            Http::with_roots("a-test", &[]),
        ),
    ] {
        let (port, heard) = provider(config);
        let refusal = ask(port, &http).unwrap_err();
        assert!(refusal.contains("certificate"), "{what}: {refusal}");
        assert!(
            !refusal.contains(&key()) && !refusal.contains("localhost"),
            "{what}: {refusal}"
        );
        assert!(
            heard.lock().unwrap().is_empty(),
            "{what}: something was said"
        );
    }
}

/// One request of an export (`trace.export_run`), without a grant and without a key.
fn post(port: u16, http: &Http) -> Posted {
    let url = format!("https://localhost:{port}/v1/traces");
    http.post(&url, "{\"planted\":1}", Duration::from_secs(20))
}

#[test]
fn an_export_goes_encrypted_to_a_collector_that_proves_who_it_is_and_to_nobody_else() {
    let (signer, stranger) = (Signer::new(), Signer::new());
    let (port, heard) = provider(signer.server("localhost", |_| {}));
    assert_eq!(
        post(port, &trusting(&signer)),
        Posted::Answered(200, b"{\"data\":[]}".to_vec())
    );
    let [got] = heard.lock().unwrap().clone().try_into().unwrap();
    assert_eq!(got.line, "POST /v1/traces HTTP/1.1");
    assert_eq!(got.header("content-type"), Some("application/json"));
    assert_eq!(got.header("authorization"), None);

    let past = |params: &mut CertificateParams| {
        params.not_before = date_time_ymd(2020, 1, 1);
        params.not_after = date_time_ymd(2021, 1, 1);
    };
    for (what, config, http) in [
        (
            "signed by a stranger",
            stranger.server("localhost", |_| {}),
            trusting(&signer),
        ),
        (
            "for another host",
            signer.server("otel.example", |_| {}),
            trusting(&signer),
        ),
        (
            "of an earlier year",
            signer.server("localhost", past),
            trusting(&signer),
        ),
        (
            "unknown to the system",
            signer.server("localhost", |_| {}),
            Http::of_the_system("a-test").unwrap(),
        ),
    ] {
        let (port, heard) = provider(config);
        assert_eq!(post(port, &http), Posted::NotSent("certificate"), "{what}");
        assert!(heard.lock().unwrap().is_empty(), "{what}: something went");
    }
}

#[test]
fn a_provider_without_encryption_in_the_place_of_one_with_it_hears_no_key() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let heard = thread::spawn(move || {
        use std::io::Read;
        let (mut stream, _) = listener.accept().unwrap();
        let mut first = vec![0; 4096];
        let count = stream.read(&mut first).unwrap();
        // intentionally ignored: the caller may have gone already
        let _ = stream.write_all(answer("200 OK", "", "{}").as_bytes());
        first.truncate(count);
        first
    });
    let signer = Signer::new();
    assert!(ask(port, &trusting(&signer)).is_err());
    let heard = heard.join().unwrap();
    assert_eq!(heard.first(), Some(&0x16), "the beginning of a handshake");
    let key = key();
    assert!(!heard.windows(key.len()).any(|part| part == key.as_bytes()));
}

#[test]
fn only_certificates_are_taken_from_a_file_of_roots() {
    let signer = Signer::new();
    let mixed = format!(
        "# a comment\n{}\n-----BEGIN CERTIFICATE-----\nnot base64 !\n-----END CERTIFICATE-----\n",
        signer.pem
    );
    assert_eq!(certificates(mixed.as_bytes()).len(), 1);
    assert!(certificates(b"nothing").is_empty());
}
