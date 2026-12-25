//! Reads a conversation part by part. Every kind of part is in a list here with its members. A kind or a member that is not in it
//! is refused: it could name something for the provider to load, or be a recording, a film or a file of unknown cost.

use super::denied;
use crate::error::Result;
use serde_json::{Map, Value};

const DEEPEST: usize = 64;
/// What every part can have.
const COMMON: [&str; 4] = ["type", "id", "status", "cache_control"];
const PICTURES: [&str; 4] = ["image/jpeg", "image/png", "image/gif", "image/webp"];

struct Shape {
    kind: &'static str,
    /// Members that are text to the model or only a mark. Whatever is in them is paid by its length.
    text: &'static [&'static str],
    /// Members with more parts.
    parts: &'static [&'static str],
}

const fn shape(
    kind: &'static str,
    text: &'static [&'static str],
    parts: &'static [&'static str],
) -> Shape {
    Shape { kind, text, parts }
}

const MESSAGE: Shape = shape(
    "message",
    &[
        "role",
        "name",
        "phase",
        "refusal",
        "reasoning",
        "reasoning_content",
        "reasoning_details",
        "tool_calls",
        "tool_call_id",
        "function_call",
    ],
    &["content"],
);

/// `thinking`, `redacted_thinking` and `reasoning` can carry the thoughts of the model encrypted, and nobody but the provider knows how
/// many tokens are in there. Their length is taken for it. That is an assumption: it is wrong when a provider packs the text
/// so well that a token needs less than one byte of Base64.
const SHAPES: [Shape; 16] = [
    MESSAGE,
    shape("text", &["text", "citations"], &[]),
    shape("input_text", &["text"], &[]),
    shape("output_text", &["text", "annotations", "logprobs"], &[]),
    shape("summary_text", &["text"], &[]),
    shape("reasoning_text", &["text"], &[]),
    shape("refusal", &["refusal"], &[]),
    shape("thinking", &["thinking", "signature"], &[]),
    shape("redacted_thinking", &["data"], &[]),
    shape("reasoning", &["encrypted_content"], &["summary", "content"]),
    shape("tool_use", &["name", "input"], &[]),
    shape("tool_result", &["tool_use_id", "is_error"], &["content"]),
    shape("function_call", &["call_id", "name", "arguments"], &[]),
    shape("function_call_output", &["call_id"], &["output"]),
    shape(
        "search_result",
        &["source", "title", "citations"],
        &["content"],
    ),
    shape("document", &["title", "context", "citations"], &["source"]),
];

/// What a conversation has that is not paid by its length.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Pictures {
    pub count: u64,
    /// The length of their data in the body.
    pub bytes: u64,
}

impl Pictures {
    /// Reads `messages`, `input`, `system` or `instructions`: a text or a list of parts.
    pub fn read(&mut self, value: &Value, depth: usize) -> Result<()> {
        if depth > DEEPEST {
            return Err(denied("the conversation has parts in parts without an end"));
        }
        match value {
            Value::Null | Value::String(_) => Ok(()),
            Value::Array(items) => items.iter().try_for_each(|item| self.part(item, depth)),
            _ => Err(denied("a content is neither a text nor a list of parts")),
        }
    }

    fn part(&mut self, value: &Value, depth: usize) -> Result<()> {
        let members = value
            .as_object()
            .ok_or_else(|| denied("a part of the conversation is no JSON object"))?;
        let kind = match members.get("type") {
            Some(kind) => kind.as_str().unwrap_or_default(),
            None => MESSAGE.kind,
        };
        if matches!(kind, "image" | "image_url" | "input_image") {
            return self.picture(kind, members);
        }
        let shape = SHAPES
            .iter()
            .find(|shape| shape.kind == kind)
            .ok_or_else(|| {
                denied(format!(
                    "nobody knows what a part of the kind {kind:?} costs"
                ))
            })?;
        for (name, item) in members {
            let name = name.as_str();
            if kind == "document" && name == "source" {
                self.document(item, depth + 1)?;
            } else if shape.parts.contains(&name) {
                self.read(item, depth + 1)?;
            } else if !shape.text.contains(&name) && !COMMON.contains(&name) {
                return Err(denied(format!(
                    "a part of the kind {kind:?} has the member {name:?}, which is not allowed"
                )));
            }
        }
        Ok(())
    }

    /// A document as text, or made of parts. A file is refused: each page of it is a picture and all its text, a small file can
    /// have hundreds of them, and they can be counted only by whoever unpacks it.
    /// (<https://platform.claude.com/docs/en/build-with-claude/pdf-support>: at most 1,568 tokens for the picture of a page, and for
    /// its text "typically" 1,500 to 3,000, without a limit.)
    fn document(&mut self, source: &Value, depth: usize) -> Result<()> {
        let is_text =
            |name: &str, text: &str| source.get(name).and_then(Value::as_str) == Some(text);
        if is_text("type", "text")
            && is_text("media_type", "text/plain")
            && has_only(source, &["type", "media_type", "data"])
        {
            return Ok(());
        }
        if is_text("type", "content") && has_only(source, &["type", "content"]) {
            return self.read(source.get("content").unwrap_or(&Value::Null), depth);
        }
        Err(denied(
            "nobody knows how many pages a file has; send its text or its pages as pictures",
        ))
    }

    fn picture(&mut self, kind: &str, members: &Map<String, Value>) -> Result<()> {
        let refused = || denied("a picture must be inline, in Base64, as JPEG, PNG, GIF or WebP");
        let (member, others): (&str, &[&str]) = match kind {
            "image" => ("source", &["transformations"]),
            _ => ("image_url", &["detail"]),
        };
        let is_known = |name: &String| {
            name == member || others.contains(&name.as_str()) || COMMON.contains(&name.as_str())
        };
        let value = members.get(member).ok_or_else(refused)?;
        let text = |name: &str| value.get(name).and_then(Value::as_str);
        let data = if kind == "image" {
            let is_inline = text("type") == Some("base64")
                && text("media_type").is_some_and(|kind| PICTURES.contains(&kind))
                && has_only(value, &["type", "media_type", "data"]);
            text("data").filter(|_| is_inline)
        } else {
            let is_plain = value.is_string() || has_only(value, &["url", "detail"]);
            value
                .as_str()
                .or_else(|| text("url"))
                .filter(|_| is_plain)
                .and_then(inline)
        };
        let data = data.ok_or_else(refused)?;
        let is_base64 =
            |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=');
        if !members.keys().all(is_known) || !data.bytes().all(is_base64) {
            return Err(refused());
        }
        self.count += 1;
        self.bytes += data.len() as u64;
        Ok(())
    }
}

fn has_only(value: &Value, names: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|members| members.keys().all(|name| names.contains(&name.as_str())))
}

/// The data of `data:image/png;base64,…`.
fn inline(url: &str) -> Option<&str> {
    let (kind, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    PICTURES.contains(&kind).then_some(data)
}
