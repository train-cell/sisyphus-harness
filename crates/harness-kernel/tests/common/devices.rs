//! Paired devices: one that comes in, its connection, and its answers.

use super::machine::{decision, ok};
use super::{Client, Home};
use serde_json::{Value, json};

/// A device with its ID and its token.
pub fn pair_with(home: &Home, name: &str, invitation: Value) -> (String, String) {
    let invited = ok(&mut home.owner(), "trust.device_pair", invitation);
    let code = invited["invitation"]["code"].clone();
    let paired = ok(
        &mut home.system(),
        "trust.device_pair",
        json!({"invitation": code, "name": name}),
    );
    let text = |value: &Value| value.as_str().unwrap().to_owned();
    (
        text(&paired["device"]["device_id"]),
        text(&paired["device_token"]),
    )
}

pub fn pair(home: &Home, name: &str) -> (String, String) {
    pair_with(home, name, json!({}))
}

#[track_caller]
pub fn connect(home: &Home, token: &str) -> Client {
    let mut client = Client::connect(&home.socket());
    let answer = client.handshake(Some(token));
    assert!(answer.get("result").is_some(), "{answer}");
    client
}

/// The yes of a device to a question.
pub fn answer_of(device: &str, question: &Value) -> Value {
    let mut answer = decision(&question["approval"]["approval_id"], true, 0);
    answer["decided_by"] = json!({"kind": "device", "id": device});
    answer["decided_by_surface"] = json!("mobile");
    answer
}

/// The same from somebody who has read the card: with the code that stands on it.
pub fn answer_with_code(device: &str, question: &Value) -> Value {
    let mut answer = answer_of(device, question);
    answer["short_code"] = question["short_code"].clone();
    answer
}
