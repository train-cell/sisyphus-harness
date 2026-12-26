//! Takes secrets out of a stream of text (Appendix B, "Redaction"): output, logs, traces and messages of a channel.
//!
//! It finds a secret and every beginning of it as plain text, percent-encoded, with the escapes of JSON, in hexadecimal and in
//! both kinds of base64, also inside a longer encoded text and over line breaks. The answer does not depend on how the text is
//! cut: what could still become a secret is held back until it is clear, and that is never much. It does not say either how much of
//! a guess was right: from the eighth letter on, what is hidden depends only on the kind of the letters and never on the secret.

mod escape;
mod pattern;
mod stream;

pub use stream::Stream;

use crate::secrets::Secret;
use pattern::{Fits, Pattern, patterns};
use serde_json::Value;
use std::fmt;
use std::sync::Arc;
use stream::Mark;

struct Patterns {
    all: Vec<Pattern>,
    /// The bytes that can begin one. Most text is passed on after a look at this.
    first: Fits,
    secrets: usize,
}

/// One piece of a text that goes out piece by piece, as it may be seen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Piece {
    pub text: String,
    /// The end of the piece could be the beginning of a secret, so it is not in the text yet.
    pub is_holding: bool,
}

/// Knows the secrets of one run. A copy is cheap and shares them.
#[derive(Clone)]
pub struct Redactor(Arc<Patterns>);

impl fmt::Debug for Redactor {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "Redactor({})", self.0.secrets)
    }
}

impl Redactor {
    #[must_use]
    pub fn new<'a>(secrets: impl IntoIterator<Item = &'a Secret>) -> Self {
        let mut found = Patterns {
            all: Vec::new(),
            first: Fits::NONE,
            secrets: 0,
        };
        for secret in secrets {
            found.secrets += 1;
            found.all.extend(patterns(secret.expose()));
        }
        if !found.all.is_empty() {
            found.first = Fits::of(b"%\\");
        }
        for pattern in &found.all {
            found.first.join(pattern.first());
        }
        Self(Arc::new(found))
    }

    /// A stream of its own. Two streams of text must not share one.
    #[must_use]
    pub fn stream(&self) -> Stream {
        Stream::new(Arc::clone(&self.0), Mark::Short)
    }

    /// A stream of its own that gives out as many bytes as it takes: each byte of a secret becomes a `*`. For a protocol that says
    /// how long a message is before the message.
    #[must_use]
    pub fn stream_of_same_length(&self) -> Stream {
        Stream::new(Arc::clone(&self.0), Mark::EachByte)
    }

    /// A whole text at once.
    #[must_use]
    pub fn text(&self, text: &str) -> String {
        let mut stream = self.stream();
        let mut found = stream.push(text.as_bytes());
        found.extend(stream.finish());
        String::from_utf8_lossy(&found).into_owned()
    }

    /// A whole text at once, byte for byte: each byte of a secret is a `*`. So a place in the text is the same place here.
    #[must_use]
    pub fn same_length(&self, text: &str) -> Vec<u8> {
        let mut stream = self.stream_of_same_length();
        let mut found = stream.push(text.as_bytes());
        found.extend(stream.finish());
        found
    }

    /// The pieces of one text, in their order. A secret that lies over a cut is in none of them. What is held at the end of a piece comes
    /// with the next one, or with the piece itself where the caller says that nobody waits for more (`true`). The number says how many
    /// pieces from the first on the text after them does not depend on: whoever goes on later needs only those behind it.
    #[must_use]
    pub fn pieces<'a>(
        &self,
        pieces: impl IntoIterator<Item = (&'a str, bool)>,
    ) -> (Vec<Piece>, usize) {
        let mut stream = self.stream();
        let mut shown = Vec::new();
        let mut settled = 0;
        for (piece, is_awaited) in pieces {
            let mut text = stream.push(piece.as_bytes());
            if is_awaited {
                text.extend(stream.show_held());
            }
            shown.push(Piece {
                text: String::from_utf8_lossy(&text).into_owned(),
                is_holding: stream.is_holding(),
            });
            if stream.is_settled() {
                settled = shown.len();
            }
        }
        (shown, settled)
    }

    /// A JSON value: every text and every name in it.
    #[must_use]
    pub fn value(&self, value: &Value) -> Value {
        match value {
            Value::String(text) => Value::String(self.text(text)),
            Value::Array(items) => items.iter().map(|item| self.value(item)).collect(),
            Value::Object(members) => Value::Object(
                members
                    .iter()
                    .map(|(name, item)| (self.text(name), self.value(item)))
                    .collect(),
            ),
            Value::Null | Value::Bool(_) | Value::Number(_) => value.clone(),
        }
    }
}
