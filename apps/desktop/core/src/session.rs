//! The session of the menu bar: a second one beside that of the page, through the same routes, with a cookie and a token of its own. It
//! speaks only to the address of the child, follows no redirect, uses no proxy and reads no answer without a limit.
use crate::address::Origin;
use serde_json::{Map, Value, json};
use std::fs::File;
use std::io::Read;
use std::time::Duration;

const API: &str = "api/v1";
const API_VERSION: i64 = 1;
/// The server waits up to this long for its kernel. After it nobody knows, and the menu bar says so.
const ANSWER: Duration = Duration::from_secs(10);
/// The longest answer that this session reads is a page of runs.
const MOST_BYTES: u64 = 4 << 20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CallError {
    /// The session has ended, or the server has begun anew.
    SignedOut,
    Refused {
        status: u16,
        code: String,
    },
    Malformed,
    /// No answer came. After a change nobody knows whether it was done.
    Unreachable,
}

pub struct Session {
    agent: ureq::Agent,
    origin: String,
    cookie: String,
    token: String,
}

impl Session {
    pub fn sign_in(origin: &Origin, code: &str) -> Result<Session, CallError> {
        let agent = ureq::Agent::new_with_config(
            ureq::Agent::config_builder()
                .http_status_as_error(false)
                .proxy(None)
                .max_redirects(0)
                .timeout_global(Some(ANSWER))
                .build(),
        );
        let origin = origin.url().trim_end_matches('/').to_string();
        let answer = agent
            .post(format!("{origin}/{API}/auth/session"))
            .header("origin", &origin)
            .header("content-type", "application/json")
            .send(json!({ "code": code }).to_string())
            .map_err(|_| CallError::Unreachable)?;
        let cookie = answer
            .headers()
            .get("set-cookie")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .filter(|pair| {
                pair.split_once('=')
                    .is_some_and(|(name, key)| is_plain(name) && is_plain(key))
            })
            .map(str::to_string);
        let data = read(answer)?;
        let token = data
            .get("csrf_token")
            .and_then(Value::as_str)
            .filter(|token| is_plain(token))
            .map(str::to_string);
        match (cookie, token) {
            (Some(cookie), Some(token)) => Ok(Session {
                agent,
                origin,
                cookie,
                token,
            }),
            _ => Err(CallError::Malformed),
        }
    }

    pub fn get(&self, path: &str) -> Result<Value, CallError> {
        self.get_within(path, ANSWER)
    }

    pub fn get_within(&self, path: &str, limit: Duration) -> Result<Value, CallError> {
        let answer = self
            .agent
            .get(self.url(path))
            .config()
            .timeout_global(Some(limit))
            .build()
            .header("cookie", &self.cookie)
            .header("x-csrf-token", &self.token)
            .call()
            .map_err(|_| CallError::Unreachable)?;
        read(answer)
    }

    /// `method` is PUT or POST. Each change is a command of its own.
    pub fn change(&self, method: &str, path: &str, wish: &Value) -> Result<Value, CallError> {
        let mut body = wish.as_object().cloned().unwrap_or_else(Map::new);
        body.insert("command_id".to_string(), Value::String(command_id()?));
        let asked = if method == "PUT" {
            self.agent.put(self.url(path))
        } else {
            self.agent.post(self.url(path))
        };
        let answer = asked
            .header("origin", &self.origin)
            .header("content-type", "application/json")
            .header("cookie", &self.cookie)
            .header("x-csrf-token", &self.token)
            .send(Value::Object(body).to_string())
            .map_err(|_| CallError::Unreachable)?;
        read(answer)
    }

    fn url(&self, path: &str) -> String {
        format!("{}/{API}{path}", self.origin)
    }
}

/// What may stand in a header: nothing that ends it.
fn is_plain(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && !matches!(byte, b';' | b','))
}

fn read(mut answer: ureq::http::Response<ureq::Body>) -> Result<Value, CallError> {
    let status = answer.status().as_u16();
    let text = answer
        .body_mut()
        .with_config()
        .limit(MOST_BYTES)
        .read_to_string();
    let envelope = match text {
        Ok(text) => serde_json::from_str::<Value>(&text).unwrap_or(Value::Null),
        Err(ureq::Error::BodyExceedsLimit(_)) => return Err(CallError::Malformed),
        Err(_) => return Err(CallError::Unreachable),
    };
    if status == 401 {
        return Err(CallError::SignedOut);
    }
    // The server says itself that it does not know whether the kernel has done it.
    if envelope["error"]["retry"] == "after_reconcile" {
        return Err(CallError::Unreachable);
    }
    if !(200..300).contains(&status) {
        let code = envelope["error"]["code"].as_str().unwrap_or("ERR_UNKNOWN");
        return Err(CallError::Refused {
            status,
            code: code.to_string(),
        });
    }
    let is_whole = envelope["v"].as_i64() == Some(API_VERSION) && envelope["ok"] == json!(true);
    match envelope.get("data") {
        Some(data) if is_whole => Ok(data.clone()),
        _ => Err(CallError::Malformed),
    }
}

/// 32 signs that nobody has used before.
fn command_id() -> Result<String, CallError> {
    let mut bytes = [0_u8; 16];
    File::open("/dev/urandom")
        .and_then(|mut source| source.read_exact(&mut bytes))
        .map_err(|_| CallError::Unreachable)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}
