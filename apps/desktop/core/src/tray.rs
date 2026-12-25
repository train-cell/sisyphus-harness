//! What the tray says about learning, read from the server, and when a change asks first.
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Learning {
    On,
    Off,
    Unknown,
}

/// The server's answer is exactly `{"learning":"on"}` or `{"learning":"off"}`. Anything else is unknown, and unknown is never on.
pub fn read_learning(answer: &Value) -> Learning {
    let Some(object) = answer.as_object() else {
        return Learning::Unknown;
    };
    if object.len() != 1 {
        return Learning::Unknown;
    }
    match object.get("learning").and_then(Value::as_str) {
        Some("on") => Learning::On,
        Some("off") => Learning::Off,
        _ => Learning::Unknown,
    }
}

pub fn words(state: Learning) -> &'static str {
    match state {
        Learning::On => "on",
        Learning::Off => "off",
        Learning::Unknown => "unknown",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    Apply,
    Ask,
}

/// Turning learning on asks first, unless it is on already. Turning it off goes at once.
pub fn change(current: Learning, wanted: Learning) -> Change {
    match (wanted, current) {
        (Learning::On, Learning::On) | (Learning::Off, _) => Change::Apply,
        (Learning::On, _) | (Learning::Unknown, _) => Change::Ask,
    }
}
