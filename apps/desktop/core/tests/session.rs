//! The session of the menu bar against small servers that answer as badly as a server can.
use desktop_core::address::child_origin;
use desktop_core::session::{CallError, Session};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::thread;

/// stands in: a page server that is broken or hostile, which the real one never is on purpose
fn answers_with(raw: Vec<Vec<u8>>) -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let url = format!(
        "http://127.0.0.1:{}/",
        listener.local_addr().expect("its address").port()
    );
    let (sender, asked) = mpsc::channel();
    thread::spawn(move || {
        for answer in raw {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut seen = Vec::new();
            let mut part = [0_u8; 4096];
            // The head, and as much of the body as its length says.
            while let Ok(count) = stream.read(&mut part) {
                seen.extend_from_slice(&part[..count]);
                let text = String::from_utf8_lossy(&seen).to_string();
                let length = text
                    .lines()
                    .find_map(|line| {
                        line.to_lowercase()
                            .strip_prefix("content-length: ")
                            .map(str::to_string)
                    })
                    .and_then(|value| value.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                if count == 0
                    || text
                        .split_once("\r\n\r\n")
                        .is_some_and(|(_, body)| body.len() >= length)
                {
                    break;
                }
            }
            sender
                .send(String::from_utf8_lossy(&seen).to_string())
                .expect("the test listens");
            stream.write_all(&answer).expect("the answer");
        }
    });
    (url, asked)
}

fn http(status: &str, headers: &str, body: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n{headers}\r\n{body}",
        body.len()
    )
    .into_bytes()
}

fn signed_in() -> Vec<u8> {
    http(
        "201 Created",
        "set-cookie: session_1=KEY; HttpOnly; Path=/api/v1\r\n",
        r#"{"v":1,"ok":true,"data":{"csrf_token":"TOKEN","expires_at":"x"},"revision":null}"#,
    )
}

fn session(raw: Vec<Vec<u8>>) -> (Result<Session, CallError>, mpsc::Receiver<String>) {
    let mut all = vec![signed_in()];
    all.extend(raw);
    let (url, asked) = answers_with(all);
    let origin = child_origin(&url).expect("a loopback address");
    (Session::sign_in(&origin, "ABCD-2345"), asked)
}

#[test]
fn it_sends_the_cookie_and_the_token_with_every_call_and_the_origin_with_a_change() {
    let good = r#"{"v":1,"ok":true,"data":{"is_on":false},"revision":null}"#;
    let (session, asked) = session(vec![http("200 OK", "", good), http("200 OK", "", good)]);
    let session = session.expect("signed in");
    session.get("/away").expect("an answer");
    session
        .change(
            "PUT",
            "/killswitch",
            &serde_json::json!({"growth_enabled": false}),
        )
        .expect("an answer");
    let begun = asked.recv().expect("the sign-in");
    assert!(begun.starts_with("POST /api/v1/auth/session "), "{begun}");
    assert!(begun.contains(r#""code":"ABCD-2345""#), "{begun}");
    let read = asked.recv().expect("the read").to_lowercase();
    assert!(read.starts_with("get /api/v1/away "), "{read}");
    assert!(
        read.contains("cookie: session_1=key\r\n") && read.contains("x-csrf-token: token\r\n"),
        "{read}"
    );
    let changed = asked.recv().expect("the change").to_lowercase();
    assert!(
        changed.starts_with("put /api/v1/killswitch ")
            && changed.contains("origin: http://127.0.0.1:"),
        "{changed}"
    );
    assert!(
        changed.contains(r#""growth_enabled":false"#) && changed.contains(r#""command_id":""#),
        "{changed}"
    );
}

#[test]
fn two_changes_never_have_the_same_command() {
    let good = r#"{"v":1,"ok":true,"data":{},"revision":null}"#;
    let (session, asked) = session(vec![http("200 OK", "", good), http("200 OK", "", good)]);
    let session = session.expect("signed in");
    let ids: Vec<String> = (0..2)
        .map(|round| {
            session
                .change("PUT", "/killswitch", &serde_json::json!({}))
                .expect("an answer");
            let skip = if round == 0 { 1 } else { 0 };
            let sent = asked.iter().nth(skip).expect("the change");
            let (_, rest) = sent.split_once(r#""command_id":""#).expect("a command");
            rest.split('"').next().expect("its end").to_string()
        })
        .collect();
    assert_ne!(ids[0], ids[1]);
    assert!(
        ids.iter()
            .all(|id| id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())),
        "{ids:?}"
    );
}

#[test]
fn a_session_that_has_ended_is_told_apart_from_a_refusal() {
    let gone =
        r#"{"v":1,"ok":false,"error":{"code":"ERR_SIGNED_OUT","message":"m","retry":"never"}}"#;
    let refused =
        r#"{"v":1,"ok":false,"error":{"code":"ERR_UNAVAILABLE","message":"m","retry":"safe"}}"#;
    let (session, _asked) = session(vec![
        http("401 Unauthorized", "", gone),
        http("503 Service Unavailable", "", refused),
    ]);
    let session = session.expect("signed in");
    assert_eq!(session.get("/away"), Err(CallError::SignedOut));
    assert_eq!(
        session.get("/away"),
        Err(CallError::Refused {
            status: 503,
            code: "ERR_UNAVAILABLE".to_string()
        })
    );
}

#[test]
fn hostile_answers_are_no_answers() {
    let huge = format!(r#"{{"v":1,"ok":true,"data":"{}"}}"#, "a".repeat(5 << 20));
    let answers = vec![
        http("200 OK", "", "not json"),
        http("200 OK", "", "[]"),
        http("200 OK", "", r#"{"v":1,"ok":false,"data":{}}"#),
        http("200 OK", "", r#"{"v":1,"ok":"true","data":{}}"#),
        http("200 OK", "", r#"{"v":2,"ok":true,"data":{}}"#),
        http("200 OK", "", r#"{"v":1,"ok":true}"#),
        http("200 OK", "", &huge),
        b"no http at all".to_vec(),
        Vec::new(),
    ];
    let count = answers.len();
    let (session, _asked) = session(answers);
    let session = session.expect("signed in");
    for round in 0..count {
        let answer = session.get("/away");
        assert!(
            matches!(answer, Err(CallError::Malformed | CallError::Unreachable)),
            "{round}: {answer:?}"
        );
    }
}

/// A redirect would take the cookie to an address that nobody has checked.
#[test]
fn a_redirect_is_never_followed() {
    let elsewhere = TcpListener::bind("127.0.0.1:0").expect("a port");
    elsewhere
        .set_nonblocking(true)
        .expect("a listener that does not wait");
    let to = format!(
        "location: http://127.0.0.1:{}/api/v1/away\r\n",
        elsewhere.local_addr().expect("its address").port()
    );
    let (session, _asked) = session(vec![
        http("302 Found", &to, "{}"),
        http("307 Temporary Redirect", &to, "{}"),
    ]);
    let session = session.expect("signed in");
    assert!(session.get("/away").is_err());
    assert!(
        session
            .change("PUT", "/killswitch", &serde_json::json!({}))
            .is_err()
    );
    assert!(
        elsewhere.accept().is_err(),
        "somebody came to the other address"
    );
}

#[test]
fn a_sign_in_without_a_cookie_or_a_token_is_none() {
    for answer in [
        http(
            "201 Created",
            "",
            r#"{"v":1,"ok":true,"data":{"csrf_token":"T"},"revision":null}"#,
        ),
        http(
            "201 Created",
            "set-cookie: a=b\r\n",
            r#"{"v":1,"ok":true,"data":{},"revision":null}"#,
        ),
        http(
            "201 Created",
            "set-cookie: a=b\r\n",
            r#"{"v":1,"ok":true,"data":{"csrf_token":"T\r\nx: y"},"revision":null}"#,
        ),
        http(
            "200 OK",
            "set-cookie: \r\n",
            r#"{"v":1,"ok":true,"data":{"csrf_token":"T"},"revision":null}"#,
        ),
    ] {
        let (url, _asked) = answers_with(vec![answer]);
        let origin = child_origin(&url).expect("a loopback address");
        assert!(Session::sign_in(&origin, "ABCD-2345").is_err());
    }
}

/// The server itself did not hear its kernel in time. Then a change may have been done, and nobody may say that it was not.
#[test]
fn a_refusal_that_does_not_know_is_no_refusal() {
    let unsure = r#"{"v":1,"ok":false,"error":{"code":"ERR_UNAVAILABLE","message":"m","retry":"after_reconcile"}}"#;
    let (session, _asked) = session(vec![http("503 Service Unavailable", "", unsure)]);
    let session = session.expect("signed in");
    assert_eq!(
        session.change("PUT", "/killswitch", &serde_json::json!({})),
        Err(CallError::Unreachable)
    );
}
