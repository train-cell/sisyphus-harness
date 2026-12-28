//! Looks at the body of a request: it must be what the address is for, and its highest cost must be known.

use super::parts::Pictures;
use super::{ModelGrant, denied, responses};
use crate::error::Result;
use serde::Serialize;
use serde_json::{Map, Value};
use unicode_normalization::UnicodeNormalization;

/// What is sent to an address.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BodyClass {
    /// A conversation with a model, in one of the three common forms.
    Chat,
    /// A conversation at `/v1/responses`, where a provider can do more than answer.
    Responses,
    Embedding,
    /// Only counts the tokens of a conversation. It has no price.
    TokenCount,
    /// The list of models. It has no body.
    ModelList,
}

/// The members that a conversation can have. One that is not here could name another model, another price or another place,
/// so a new one is added only after somebody has read what it does.
const CHAT: [&str; 35] = [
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
    // Only says which machine of OpenAI answers, so that a conversation finds its cache again. It has no price
    // (<https://developers.openai.com/api/docs/guides/prompt-caching>, read on 2026-12-23).
    "prompt_cache_key",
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
/// What a provider adds by itself, in tokens. The highest number that a provider writes down is 804, for tools. For the rest there
/// is none, so these are high guesses and no promise of anybody. The cost that a provider reports is what counts in the end.
///
/// Around every conversation: a first instruction of the model or its template. The marks around one message are shorter than
/// the JSON around it, which is counted already.
const ADDED: u64 = 1_024;
/// The hidden instruction for tools. Anthropic: 285 to 804 tokens, read on 2026-12-23
/// (<https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview>, "Pricing"). OpenAI: "functions are injected into the
/// system message", without a number (<https://developers.openai.com/api/docs/guides/function-calling>).
const ADDED_FOR_TOOLS: u64 = 2_048;
/// The words around the definition of one tool. The definition itself is in the body.
const ADDED_FOR_EACH_TOOL: u64 = 64;
/// The instruction for a form of the answer. Anthropic: "an additional system prompt that explains the output format", without a
/// number (<https://platform.claude.com/docs/en/build-with-claude/structured-outputs>).
const ADDED_FOR_FORMAT: u64 = 1_024;
const FORMATS: [&str; 3] = ["response_format", "output_config", "text"];
const CONVERSATION: [&str; 4] = ["messages", "input", "system", "instructions"];

/// So many bytes of a text stand for a token at least, in the languages that people write. It is the rule by which a run reserves
/// (`packages/runtime/src/loop/spend.ts`), and the measured number takes its place after the answer.
const BYTES_OF_A_TOKEN: u64 = 3;

pub(super) struct Checked {
    pub model: Option<String>,
    pub most_micro_usd: u64,
    /// By this number a request counts against a limit of tokens, until somebody has measured it.
    pub tokens: u64,
}

pub(super) fn check(
    class: BodyClass,
    body: &Value,
    wire: &[u8],
    models: &[ModelGrant],
) -> Result<Checked> {
    let known: &[&str] = match class {
        BodyClass::Chat => &CHAT,
        BodyClass::Responses => &responses::MEMBERS,
        BodyClass::Embedding => &EMBEDDING,
        BodyClass::TokenCount => &TOKEN_COUNT,
        BodyClass::ModelList => {
            return if body.is_null() {
                Ok(Checked {
                    model: None,
                    most_micro_usd: 0,
                    tokens: 0,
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
    let (mut pictures, mut output) = (Pictures::default(), 0);
    if class == BodyClass::Embedding {
        if !is_text_to_embed(members.get("input").unwrap_or(&Value::Null)) {
            return Err(denied("only texts and tokens can be embedded"));
        }
    } else {
        for part in CONVERSATION.iter().filter_map(|part| members.get(*part)) {
            pictures.read(part, 0)?;
        }
    }
    if class == BodyClass::Chat {
        output = conversation(members, model)?;
    } else if class == BodyClass::Responses {
        responses::check(members)?;
        output = longest_answer(members, model)?;
    }
    let (most, tokens) = if class == BodyClass::TokenCount {
        (0, 0)
    } else {
        let for_pictures = picture_tokens(&pictures, model)?;
        let text = (wire.len() as u64).saturating_sub(pictures.bytes);
        let tokens = text
            .div_ceil(BYTES_OF_A_TOKEN)
            .saturating_add(for_pictures)
            .saturating_add(output);
        let input = u128::from(input_tokens(members, wire, &pictures, for_pictures));
        let input = input * u128::from(model.input_micro_usd_per_million);
        let output = u128::from(output) * u128::from(model.output_micro_usd_per_million);
        ((input + output).div_ceil(1_000_000), tokens)
    };
    Ok(Checked {
        model: Some(name.to_owned()),
        most_micro_usd: u64::try_from(most).unwrap_or(u64::MAX),
        tokens,
    })
}

fn picture_tokens(pictures: &Pictures, model: &ModelGrant) -> Result<u64> {
    match (pictures.count, model.most_tokens_per_image) {
        (0, _) => Ok(0),
        (_, None) => Err(denied("the grant of this model has no price for a picture")),
        (count, Some(most)) => Ok(count.saturating_mul(most)),
    }
}

/// More tokens than the provider can count for what goes in. Text is paid by its length, a picture by the number of the grant, and
/// what the provider adds by the numbers above.
fn input_tokens(
    members: &Map<String, Value>,
    wire: &[u8],
    pictures: &Pictures,
    for_pictures: u64,
) -> u64 {
    let tools = members
        .get("tools")
        .and_then(Value::as_array)
        .map_or(0, |tools| tools.len() as u64);
    let for_tools = if tools == 0 {
        0
    } else {
        ADDED_FOR_TOOLS + tools.saturating_mul(ADDED_FOR_EACH_TOOL)
    };
    let has_format = FORMATS.iter().any(|name| members.contains_key(*name));
    longest_text(wire)
        .saturating_sub(pictures.bytes)
        .saturating_add(for_pictures)
        .saturating_add(ADDED + for_tools)
        .saturating_add(if has_format { ADDED_FOR_FORMAT } else { 0 })
}

/// The length of the body as the tokenizer can see it. A token stands for one byte of that at least. Most tokenizers read the text
/// as it is. Some, often in models for embeddings, first write a character with its plain letters (NFKC), and one sign of
/// three bytes can become eighteen letters. So each character counts with the longer of its two forms.
fn longest_text(wire: &[u8]) -> u64 {
    if wire.is_ascii() {
        return wire.len() as u64;
    }
    let longest = |letter: char| {
        let plain: usize = std::iter::once(letter).nfkc().map(char::len_utf8).sum();
        plain.max(letter.len_utf8()) as u64
    };
    String::from_utf8_lossy(wire).chars().map(longest).sum()
}

fn is_text_to_embed(input: &Value) -> bool {
    let is_tokens = |value: &Value| {
        value
            .as_array()
            .is_some_and(|items| !items.is_empty() && items.iter().all(Value::is_u64))
    };
    input.is_string()
        || is_tokens(input)
        || input
            .as_array()
            .is_some_and(|items| items.iter().all(|item| item.is_string() || is_tokens(item)))
}

/// The highest number of tokens that can come back.
fn longest_answer(members: &Map<String, Value>, model: &ModelGrant) -> Result<u64> {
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
    Ok(most)
}

/// Checks what only a conversation has. The answer is the highest number of tokens that can come back.
fn conversation(members: &Map<String, Value>, model: &ModelGrant) -> Result<u64> {
    let most = longest_answer(members, model)?;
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
    // This form is the one of `/v1/responses`, which keeps a conversation for thirty days when nobody says anything
    // (<https://developers.openai.com/api/docs/guides/your-data>).
    if members.contains_key("input") && !members.contains_key("store") {
        return Err(denied(
            "the provider would keep the conversation; set store to false",
        ));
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
