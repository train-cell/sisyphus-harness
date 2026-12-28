//! What only a body for `/v1/responses` of OpenAI has. At that address the provider can also act for whoever asks: keep the conversation, go
//! on with a kept one, work on in the background, search the net and ask other servers. The harness wants none of it, so a body has only
//! what stands here (<https://developers.openai.com/api/reference/resources/responses/methods/create>, read on 2026-12-28).

use super::denied;
use crate::error::Result;
use serde_json::{Map, Value};

/// A member that is not here is refused, also one that says the same as nothing. A new one is added only after somebody has read what it
/// does and what it costs.
pub(super) const MEMBERS: [&str; 14] = [
    "model",
    "input",
    "instructions",
    "max_output_tokens",
    "stream",
    "store",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "temperature",
    "top_p",
    "reasoning",
    "include",
    "prompt_cache_key",
];
/// A function that the harness runs itself, behind its own rules.
const FUNCTION: [&str; 5] = ["type", "name", "description", "parameters", "strict"];
/// `mode: "pro"` is not here: it lets a model work longer for another price, and nobody has written down the most that it can cost.
const REASONING: [&str; 2] = ["effort", "summary"];
/// The thinking comes back closed, for whoever asks to keep it. The other values of `include` belong to tools of the provider.
const CLOSED_THINKING: &str = "reasoning.encrypted_content";

pub(super) fn check(members: &Map<String, Value>) -> Result<()> {
    // Without a word it is true, and then the provider keeps everything for thirty days at least
    // (<https://developers.openai.com/api/docs/guides/your-data>, read on 2026-12-28).
    if members.get("store") != Some(&Value::Bool(false)) {
        return Err(denied(
            "the provider would keep the conversation; set store to false",
        ));
    }
    if !members.get("tools").is_none_or(are_functions) {
        return Err(denied(
            "only a tool that the harness runs itself is allowed",
        ));
    }
    if !members.get("tool_choice").is_none_or(is_choice) {
        return Err(denied("the choice of a tool names no tool of the harness"));
    }
    let is_plain = |value: &Value| value.is_string() || value.is_null();
    if !members
        .get("reasoning")
        .is_none_or(|value| has_only(value, &REASONING, is_plain))
    {
        return Err(denied("of the thinking only effort and summary can be set"));
    }
    let is_known = |include: &Value| {
        include
            .as_array()
            .is_some_and(|names| names.iter().all(|name| name == CLOSED_THINKING))
    };
    if members.get("include").is_none_or(is_known) {
        Ok(())
    } else {
        Err(denied(
            "only the closed thinking can be asked for besides the answer",
        ))
    }
}

fn are_functions(tools: &Value) -> bool {
    let is_function = |tool: &Value| is_of_functions(tool) && has_only(tool, &FUNCTION, |_| true);
    tools
        .as_array()
        .is_some_and(|tools| tools.iter().all(is_function))
}

fn is_choice(choice: &Value) -> bool {
    choice.is_string()
        || is_of_functions(choice) && has_only(choice, &["type", "name"], Value::is_string)
}

fn is_of_functions(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("function")
}

fn has_only(value: &Value, names: &[&str], is_right: impl Fn(&Value) -> bool) -> bool {
    value.as_object().is_some_and(|members| {
        members
            .iter()
            .all(|(name, value)| names.contains(&name.as_str()) && is_right(value))
    })
}
