//! The sign-in of the owner at a server of tools. The other side is always played by the test: a transport that writes down what it was given.
#![cfg(unix)]
#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a test stops at the first surprise"
)]

use harness_trust::redact::Redactor;
use harness_trust::secrets::broker::{
    Event, NewSignIn, Sealed, ServerDoor, ServerReceipt, ServerRequest, Shown, SignedIn, Transport,
    Way, secrets_of,
};
use harness_trust::secrets::{MemoryStore, SecretStore};
use harness_trust::{Code, Result, TrustError};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

const RESOURCE: &str = "https://mcp.example.com/v1/mcp";
const RENEWS: &str = "https://login.example.com/token";
const NOW: i64 = 1_800_000_000_000;

/// Put together at run time.
fn token(name: &str) -> String {
    ["tok", name, "Zx81QvLm2Rk09pTqWe"].join("-")
}

fn given() -> NewSignIn {
    NewSignIn {
        server: "tickets".into(),
        resource: RESOURCE.into(),
        issuer: "https://login.example.com".into(),
        token_endpoint: RENEWS.into(),
        client_id: "client 1".into(),
        client_secret: None,
        secret_in_header: false,
        access_token: token("first"),
        refresh_token: Some(token("renew")),
        expires_in: Some(3_600),
        scope: Some("read write".into()),
        audience: None,
    }
}

fn changed(change: impl FnOnce(&mut NewSignIn)) -> NewSignIn {
    let mut one = given();
    change(&mut one);
    one
}

fn message() -> ServerRequest {
    ServerRequest {
        server: "tickets".into(),
        resource: RESOURCE.into(),
        way: Way::Post,
        headers: vec![("mcp-session-id".into(), "talk-1".into())],
        body: "{\"jsonrpc\":\"2.0\"}".into(),
        stays_here: false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Sent {
    line: String,
    headers: Vec<(String, String)>,
    body: String,
}

impl Sent {
    fn header(&self, name: &str) -> Option<&str> {
        let mut found = self.headers.iter().filter(|(known, _)| known == name);
        let value = found.next().map(|(_, value)| value.as_str());
        assert!(found.next().is_none(), "{name} is there twice");
        value
    }
}

type Said = (u16, Vec<(String, String)>, String);

struct Played<F> {
    says: F,
    sent: Mutex<Vec<Sent>>,
}

impl<F: Fn(&Sent) -> Said> Played<F> {
    fn new(says: F) -> Self {
        Self {
            says,
            sent: Mutex::default(),
        }
    }

    fn sent(&self) -> Vec<Sent> {
        self.sent.lock().unwrap().clone()
    }
}

// stands in: a server of tools and the place that renews its tokens, both on the net. What they say is the test's.
impl<F: Fn(&Sent) -> Said> Transport for Played<F> {
    fn send(
        &self,
        request: &Sealed<'_>,
        answer: &mut dyn FnMut(Event<'_>) -> Result<()>,
    ) -> Result<()> {
        let mut headers = Vec::new();
        request.for_each_header(&mut |name, value| {
            let value = String::from_utf8(value.to_vec()).unwrap();
            headers.push((name.to_owned(), value));
        });
        let sent = Sent {
            line: format!("{} {}", request.method(), request.url()),
            headers,
            body: String::from_utf8(request.body().to_vec()).unwrap(),
        };
        assert!(!format!("{request:?}").contains("Zx81"));
        self.sent.lock().unwrap().push(sent.clone());
        let (status, headers, body) = (self.says)(&sent);
        // Nobody has answered, and the words are those of the connection.
        if status == 0 {
            return Err(TrustError::new(Code::Internal, body));
        }
        answer(Event::Head {
            status,
            headers: &headers,
        })?;
        answer(Event::Data(body.as_bytes()))
    }
}

fn fine() -> Said {
    (200, Vec::new(), "{\"ok\":true}".into())
}

fn renewal(body: &str) -> Said {
    (200, Vec::new(), body.to_owned())
}

struct Place {
    store: MemoryStore,
    door: ServerDoor,
}

impl Place {
    fn signed_in(given: NewSignIn) -> (Self, SignedIn) {
        let place = Self {
            store: MemoryStore::default(),
            door: ServerDoor::default(),
        };
        let at = place.door.sign_in(&place.store, given, NOW).unwrap();
        (place, at)
    }

    fn send(
        &self,
        request: &ServerRequest,
        played: &dyn Transport,
        now_ms: i64,
    ) -> (Result<ServerReceipt>, Vec<Shown>) {
        let mut shown = Vec::new();
        let sent = self
            .door
            .send(&self.store, request, played, now_ms, &mut |one| {
                shown.push(one);
                Ok(())
            });
        (sent, shown)
    }

    /// Whether the store has this token for the server, as far as the redactor can say. It hides every text with the same first eight letters.
    fn holds(&self, at: &SignedIn, text: &str) -> bool {
        let known = Redactor::new(&secrets_of(&self.store, at).unwrap());
        known.text(&format!("<{text}>")) == "<***>"
    }
}

#[test]
fn a_message_goes_to_its_server_with_the_token_and_the_answer_has_none() {
    let (place, at) = Place::signed_in(given());
    assert_eq!(
        at,
        SignedIn {
            server: "tickets".into(),
            resource: RESOURCE.into(),
            issuer: "https://login.example.com".into(),
            scope: Some("read write".into()),
        }
    );
    let played = Played::new(|_| {
        let headers = vec![
            ("Content-Type".into(), "application/json".into()),
            ("Mcp-Session-Id".into(), "talk-1".into()),
            ("Set-Cookie".into(), "a=b".into()),
        ];
        (200, headers, format!("your token is {}", token("first")))
    });
    let (receipt, shown) = place.send(&message(), &played, NOW);
    assert_eq!(receipt.unwrap().status, 200);
    let [sent] = &played.sent()[..] else {
        panic!("one message")
    };
    assert_eq!(sent.line, format!("POST {RESOURCE}"));
    let bearer = format!("Bearer {}", token("first"));
    assert_eq!(sent.header("authorization"), Some(bearer.as_str()));
    assert_eq!(sent.header("mcp-session-id"), Some("talk-1"));
    assert_eq!(sent.header("content-type"), Some("application/json"));
    assert_eq!(sent.body, message().body);
    let Shown::Head { headers, .. } = &shown[0] else {
        panic!("a head first")
    };
    assert_eq!(
        headers,
        &[
            ("content-type".to_owned(), "application/json".to_owned()),
            ("mcp-session-id".to_owned(), "talk-1".to_owned())
        ]
    );
    let said: Vec<u8> = shown
        .iter()
        .filter_map(|one| match one {
            Shown::Data(data) => Some(data.clone()),
            Shown::Head { .. } => None,
        })
        .flatten()
        .collect();
    assert_eq!(String::from_utf8(said).unwrap(), "your token is ***");
}

#[test]
fn a_token_is_for_its_server_and_its_address_alone() {
    let (place, _) = Place::signed_in(given());
    let played = Played::new(|_| fine());
    for (server, resource) in [
        ("tickets", "https://mcp.example.com/v1"),
        ("tickets", "https://mcp.example.com/v1/mcp/"),
        ("tickets", "https://mcp.example.org/v1/mcp"),
        ("other", RESOURCE),
    ] {
        let mut request = message();
        (request.server, request.resource) = (server.into(), resource.into());
        let (sent, _) = place.send(&request, &played, NOW);
        assert_eq!(sent.unwrap_err().code(), Code::SignInNeeded, "{resource}");
    }
    assert!(played.sent().is_empty());

    // Another address of the same server has a token of its own, and the first one keeps its token.
    let there = "https://mcp.example.com/v1";
    let other = changed(|one| {
        one.resource = there.into();
        one.access_token = token("other");
    });
    place.door.sign_in(&place.store, other, NOW).unwrap();
    for (resource, name) in [(RESOURCE, "first"), (there, "other")] {
        let request = ServerRequest {
            resource: resource.into(),
            ..message()
        };
        place.send(&request, &played, NOW).0.unwrap();
        let bearer = format!("Bearer {}", token(name));
        let sent = played.sent().pop().unwrap();
        assert_eq!(sent.header("authorization"), Some(bearer.as_str()));
    }
}

#[test]
fn a_message_cannot_bring_a_header_or_an_address_of_its_own() {
    let (place, _) = Place::signed_in(given());
    let played = Played::new(|_| fine());
    let refused = |change: &dyn Fn(&mut ServerRequest)| {
        let mut request = message();
        change(&mut request);
        let (sent, _) = place.send(&request, &played, NOW);
        assert_eq!(sent.unwrap_err().code(), Code::Denied);
    };
    for name in [
        "authorization",
        "host",
        "cookie",
        "Accept",
        "content-length",
        "x-any",
    ] {
        refused(&|request| request.headers = vec![(name.into(), "a".into())]);
    }
    refused(&|request| request.headers = vec![("accept".into(), "a\r\nhost: b".into())]);
    refused(&|request| request.headers = vec![("accept".into(), "a".into()); 2]);
    refused(&|request| request.headers = vec![("accept".into(), "a".repeat(1_025))]);
    refused(&|request| request.way = Way::Get);
    refused(&|request| request.body = String::new());
    refused(&|request| request.body = "x".repeat((4 << 20) + 1));
    refused(&|request| request.body = format!("[\"{}\"]", token("first")));
    refused(&|request| request.body = format!("[\"{}\"]", token("renew")));
    for address in [
        "http://mcp.example.com/v1",
        "https://user:pw@mcp.example.com/v1",
        "https://mcp.example.com/v1?key=1",
        "https://mcp.example.com/a/../b",
        "https://127.1/v1",
        "file:///etc/passwd",
        "",
    ] {
        refused(&|request| request.resource = address.into());
    }
    assert!(played.sent().is_empty());
}

#[test]
fn a_token_that_ends_is_renewed_first_and_what_is_new_is_kept() {
    let (place, at) = Place::signed_in(given());
    let played = Played::new(|sent| {
        if sent.line.ends_with("/token") {
            let (new, renew) = (token("second"), token("other"));
            return renewal(&format!(
                "{{\"access_token\":\"{new}\",\"token_type\":\"Bearer\",\"expires_in\":60,\"refresh_token\":\"{renew}\"}}"
            ));
        }
        fine()
    });
    // A minute before its end it counts as over.
    let (sent, _) = place.send(&message(), &played, NOW + 3_540_000);
    assert_eq!(sent.unwrap().status, 200);
    let [renews, asks] = &played.sent()[..] else {
        panic!("a renewal and a message")
    };
    assert_eq!(renews.line, format!("POST {RENEWS}"));
    assert_eq!(renews.header("authorization"), None);
    assert_eq!(
        renews.body,
        format!(
            "grant_type=refresh_token&refresh_token={}&resource=https%3A%2F%2Fmcp.example.com%2Fv1%2Fmcp&client_id=client%201",
            token("renew")
        )
    );
    let bearer = format!("Bearer {}", token("second"));
    assert_eq!(asks.header("authorization"), Some(bearer.as_str()));
    assert!(place.holds(&at, &token("second")) && place.holds(&at, &token("other")));
    assert!(!place.holds(&at, &token("first")) && !place.holds(&at, &token("renew")));
}

#[test]
fn a_token_that_the_server_does_not_take_is_renewed_once_and_the_message_goes_again() {
    let (place, at) = Place::signed_in(changed(|one| {
        one.client_secret = Some(token("client"));
        one.secret_in_header = true;
        one.expires_in = None;
    }));
    let first = format!("Bearer {}", token("first"));
    let played = Played::new(|sent| {
        if sent.line.ends_with("/token") {
            return renewal(&format!("{{\"access_token\":\"{}\"}}", token("second")));
        }
        if sent.header("authorization") == Some(first.as_str()) {
            return (401, Vec::new(), "no".into());
        }
        fine()
    });
    let (sent, shown) = place.send(&message(), &played, NOW);
    assert_eq!(sent.unwrap().status, 200);
    // Nobody hears of the first answer.
    assert!(matches!(shown[0], Shown::Head { status: 200, .. }));
    let [_, renews, again] = &played.sent()[..] else {
        panic!("a message, a renewal and the message again")
    };
    assert!(
        renews
            .header("authorization")
            .unwrap()
            .starts_with("Basic ")
    );
    assert!(!renews.body.contains("client_id") && !renews.body.contains("client_secret"));
    assert_eq!(again.body, message().body);
    // The word that renews stays when no new one comes.
    assert!(place.holds(&at, &token("renew")) && place.holds(&at, &token("client")));

    let stubborn = Played::new(|sent| {
        if sent.line.ends_with("/token") {
            return renewal(&format!("{{\"access_token\":\"{}\"}}", token("third")));
        }
        (401, Vec::new(), "no".into())
    });
    let (sent, shown) = place.send(&message(), &stubborn, NOW);
    assert_eq!(sent.unwrap().status, 401);
    assert_eq!(stubborn.sent().len(), 3);
    assert!(matches!(shown[0], Shown::Head { status: 401, .. }));
}

#[test]
fn a_sign_in_that_is_over_says_so_and_nothing_of_the_other_side_is_told() {
    let secret = token("renew");
    let over = Played::new(|sent| {
        let says = format!(
            "{{\"error\":\"invalid_grant\",\"error_description\":\"{}\"}}",
            sent.body
        );
        (400, Vec::new(), says)
    });
    let (place, at) = Place::signed_in(given());
    let (sent, shown) = place.send(&message(), &over, NOW + 7_200_000);
    let error = sent.unwrap_err();
    assert_eq!((error.code(), shown.len()), (Code::SignInNeeded, 0));
    assert!(!error.to_string().contains(&secret) && !error.to_string().contains("invalid"));
    // It is the owner who forgets it.
    assert!(place.holds(&at, &secret));

    let without_end = format!(
        "{{\"access_token\":\"{}\",\"more\":\"{}\"}}",
        token("second"),
        "x".repeat(64 << 10)
    );
    for (status, body) in [
        (0, format!("no way there with {secret}")),
        (500, "{}".to_owned()),
        (429, "{}".to_owned()),
        (302, format!("{{\"access_token\":\"{}\"}}", token("second"))),
        (200, "no json".to_owned()),
        (200, "{}".to_owned()),
        (200, without_end),
    ] {
        let broken = Played::new(|_| (status, Vec::new(), body.clone()));
        let (sent, _) = place.send(&message(), &broken, NOW + 7_200_000);
        let error = sent.unwrap_err();
        assert_eq!(error.code(), Code::Internal, "{status}");
        assert!(!error.to_string().contains(&secret) && !error.to_string().contains("no way"));
        assert!(place.holds(&at, &secret));
    }
    for body in [
        format!(
            "{{\"access_token\":\"{}\",\"token_type\":\"mac\"}}",
            token("x")
        ),
        "{\"access_token\":\"two words here\"}".to_owned(),
        "{\"access_token\":\"line\\r\\nhost: b\"}".to_owned(),
    ] {
        let odd = Played::new(|_| renewal(&body));
        let (sent, _) = place.send(&message(), &odd, NOW + 7_200_000);
        assert_eq!(sent.unwrap_err().code(), Code::SignInNeeded, "{body}");
    }
}

#[test]
fn many_messages_at_once_renew_the_token_once() {
    let (place, _) = Place::signed_in(given());
    let renewals = AtomicUsize::new(0);
    let played = Played::new(|sent| {
        if sent.line.ends_with("/token") {
            let count = renewals.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(100));
            let new = token(&format!("new{count}"));
            return renewal(&format!(
                "{{\"access_token\":\"{new}\",\"expires_in\":3600}}"
            ));
        }
        fine()
    });
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                let (sent, _) = place.send(&message(), &played, NOW + 7_200_000);
                assert_eq!(sent.unwrap().status, 200);
            });
        }
    });
    assert_eq!(renewals.load(Ordering::SeqCst), 1);
}

#[test]
fn a_renewal_that_comes_after_the_sign_out_brings_nothing_back() {
    let (place, at) = Place::signed_in(given());
    let played = Played::new(|sent| {
        assert!(sent.line.ends_with("/token"), "nothing goes to the server");
        assert!(
            place
                .door
                .sign_out(&place.store, "tickets", RESOURCE)
                .unwrap()
        );
        renewal(&format!("{{\"access_token\":\"{}\"}}", token("late")))
    });
    let (sent, _) = place.send(&message(), &played, NOW + 7_200_000);
    assert_eq!(sent.unwrap_err().code(), Code::SignInNeeded);
    assert!(secrets_of(&place.store, &at).unwrap().is_empty());
}

#[test]
fn a_run_that_stays_here_renews_nothing_on_the_internet() {
    let here = "http://127.0.0.1:8080/mcp";
    let (place, _) = Place::signed_in(changed(|one| one.resource = here.into()));
    let played = Played::new(|_| fine());
    let request = ServerRequest {
        resource: here.into(),
        stays_here: true,
        ..message()
    };
    assert_eq!(place.send(&request, &played, NOW).0.unwrap().status, 200);
    let (sent, _) = place.send(&request, &played, NOW + 7_200_000);
    assert_eq!(sent.unwrap_err().code(), Code::SignInNeeded);
    assert_eq!(played.sent().len(), 1);
}

#[test]
fn a_sign_in_that_is_not_plain_is_not_kept() {
    type Change = Box<dyn Fn(&mut NewSignIn)>;
    let store = MemoryStore::default();
    let refused = |code: Code, change: Change| {
        let kept = ServerDoor::default().sign_in(&store, changed(change), NOW);
        assert_eq!(kept.unwrap_err().code(), code);
    };
    for address in [
        "http://mcp.example.com/",
        "https://a/b?c",
        "https://a b/",
        "ftp://a/",
    ] {
        refused(
            Code::InvalidInput,
            Box::new(move |one| one.resource = address.into()),
        );
        refused(
            Code::InvalidInput,
            Box::new(move |one| one.token_endpoint = address.into()),
        );
    }
    refused(
        Code::InvalidInput,
        Box::new(|one| one.server = String::new()),
    );
    refused(
        Code::InvalidInput,
        Box::new(|one| one.client_id = "a\nb".into()),
    );
    refused(
        Code::SecretInvalid,
        Box::new(|one| one.access_token = "short".into()),
    );
    refused(
        Code::SecretInvalid,
        Box::new(|one| one.access_token = "a\r\nhost: evil".into()),
    );
    refused(
        Code::SecretInvalid,
        Box::new(|one| one.refresh_token = Some("two words".into())),
    );
    assert!(format!("{:?}", given()).contains("tickets"));
    assert!(!format!("{:?}", given()).contains("Zx81"));
    // The roots of a host are common, and so is a slash at the end.
    for address in [
        "https://mcp.example.com",
        "https://mcp.example.com/",
        "https://mcp.example.com/mcp/",
    ] {
        let one = changed(|one| one.resource = address.into());
        ServerDoor::default().sign_in(&store, one, NOW).unwrap();
    }
    let _: &dyn SecretStore = &store;
}
