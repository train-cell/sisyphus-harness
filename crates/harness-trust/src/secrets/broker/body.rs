//! Looks at the body of a request: it must be what the address is for, and its highest cost must be known.

use super::{ModelGrant, denied};
use crate::error::Result;
use serde::Serialize;
use serde_json::{Map, Value};

/// What is sent to an address.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BodyClass {
    /// A conversation with a model, in one of the three common forms.
    Chat,
    Embedding,
    /// Only counts the tokens of a conversation. It has no price.
    TokenCount,
    /// The list of models. It has no body.
    ModelList,
}

/// The members that a conversation can have. One that is not here could name another model, another price or another place,
/// so a new one is added only after somebody has read what it does.
const CHAT: [&str; 34] = [
    "model",
    "messages",
    "input",
    "instructions",
    "system",
    "max_tokens",
    "max_completion_tokens",
    "max_output_tokens",
    "temperature",
    "top_p",
    "top_k",
    "min_p",
    "stop",
    "stop_sequences",
    "stream",
    "stream_options",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "response_format",
    "output_config",
    "text",
    "reasoning",
    "reasoning_effort",
    "thinking",
    "include",
    "seed",
    "logit_bias",
    "presence_penalty",
    "frequency_penalty",
    "repetition_penalty",
    "cache_control",
    "store",
    "n",
];
const EMBEDDING: [&str; 4] = ["model", "input", "encoding_format", "dimensions"];
const TOKEN_COUNT: [&str; 6] = [
    "model",
    "messages",
    "system",
    "tools",
    "tool_choice",
    "thinking",
];
const OUTPUT_LIMITS: [&str; 3] = ["max_tokens", "max_completion_tokens", "max_output_tokens"];
/// Members that name something for the provider to load.
const ADDRESSES: [&str; 6] = [
    "url",
    "image_url",
    "file_url",
    "audio_url",
    "video_url",
    "file_data",
];
const DEEPEST: usize = 64;

pub(super) struct Checked {
    pub model: Option<String>,
    pub most_micro_usd: u64,
}

pub(super) fn check(
    class: BodyClass,
    body: &Value,
    bytes: u64,
    models: &[ModelGrant],
) -> Result<Checked> {
    let known: &[&str] = match class {
        BodyClass::Chat => &CHAT,
        BodyClass::Embedding => &EMBEDDING,
        BodyClass::TokenCount => &TOKEN_COUNT,
        BodyClass::ModelList => {
            return if body.is_null() {
                Ok(Checked {
                    model: None,
                    most_micro_usd: 0,
                })
            } else {
                Err(denied("a list of models is asked for without a body"))
            };
        }
    };
    let members = body
        .as_object()
        .ok_or_else(|| denied("the body is no JSON object"))?;
    if let Some(name) = members.keys().find(|name| !known.contains(&name.as_str())) {
        return Err(denied(format!(
            "the body has the member {name:?}, which is not allowed here"
        )));
    }
    let name = members
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let model = models
        .iter()
        .find(|model| model.model == name)
        .ok_or_else(|| denied("the grant of this provider does not have this model"))?;
    let output = if class == BodyClass::Chat {
        conversation(members, model)?
    } else {
        0
    };
    let is_loading = ["messages", "input", "system"]
        .iter()
        .filter_map(|part| members.get(*part));
    if is_loading.into_iter().any(|part| loads(part, 0)) {
        return Err(denied(
            "the provider would load something of unknown size; put it into the message",
        ));
    }
    // A token has at least one byte, and the signs of JSON around a message are more than what a template adds to it. So the
    // number of bytes is never smaller than the number of tokens.
    let most = match class {
        BodyClass::TokenCount | BodyClass::ModelList => 0,
        BodyClass::Chat | BodyClass::Embedding => {
            let input = u128::from(bytes) * u128::from(model.input_micro_usd_per_million);
            let output = u128::from(output) * u128::from(model.output_micro_usd_per_million);
            (input + output).div_ceil(1_000_000)
        }
    };
    Ok(Checked {
        model: Some(name.to_owned()),
        most_micro_usd: u64::try_from(most).unwrap_or(u64::MAX),
    })
}

/// Checks what only a conversation has. The answer is the highest number of tokens that can come back.
fn conversation(members: &Map<String, Value>, model: &ModelGrant) -> Result<u64> {
    let mut limits = OUTPUT_LIMITS
        .iter()
        .filter_map(|name| members.get(*name))
        .peekable();
    if limits.peek().is_none() {
        return Err(denied(
            "the body has no limit for the answer, so nobody knows what it can cost",
        ));
    }
    let mut most = 0;
    for limit in limits {
        let limit = limit
            .as_u64()
            .filter(|limit| *limit <= model.max_output_tokens);
        most =
            most.max(limit.ok_or_else(|| {
                denied("the limit for the answer is no number, or it is too high")
            })?);
    }
    if members
        .get("n")
        .is_some_and(|count| count.as_u64() != Some(1))
    {
        return Err(denied("more than one answer costs more than one"));
    }
    if members
        .get("store")
        .is_some_and(|store| *store != Value::Bool(false))
    {
        return Err(denied("the provider would keep the conversation"));
    }
    // A tool of the provider reaches the network and costs extra. The tools of the harness have no type, or one of these.
    let is_own = |tool: &Value| match tool.get("type") {
        None => tool.is_object(),
        Some(kind) => matches!(kind.as_str(), Some("function" | "custom")),
    };
    let are_own = members.get("tools").is_none_or(|tools| {
        tools
            .as_array()
            .is_some_and(|tools| tools.iter().all(is_own))
    });
    if are_own {
        Ok(most)
    } else {
        Err(denied(
            "a tool that the provider runs itself is not allowed",
        ))
    }
}

/// True when a part of a message is only the name of something: an address or the number of a file.
fn loads(value: &Value, depth: usize) -> bool {
    if depth > DEEPEST {
        return true;
    }
    match value {
        Value::Array(items) => items.iter().any(|item| loads(item, depth + 1)),
        Value::Object(members) => {
            // The arguments of a call that the model made are text to the provider.
            let is_call = matches!(
                members.get("type").and_then(Value::as_str),
                Some("tool_use" | "function_call")
            );
            members.iter().any(|(name, item)| {
                let is_address = ADDRESSES.contains(&name.as_str())
                    && item.as_str().is_some_and(|text| {
                        !text
                            .get(..5)
                            .is_some_and(|start| start.eq_ignore_ascii_case("data:"))
                    });
                is_address
                    || name == "file_id"
                    || (!(is_call && name == "input") && loads(item, depth + 1))
            })
        }
        _ => false,
    }
}
