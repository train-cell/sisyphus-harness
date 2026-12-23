//! `tokenizer.tokenize_search`: the words of texts as the search reads them, for programs that compare words of their own.

use super::memory::widened;
use super::{Context, decode};
use crate::errors::KernelError;
use harness_ledger::question::Word;
use harness_protocol::error::{Code, ContractError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const MAX_TEXTS: usize = 1000;
/// All texts of a call together.
const MAX_BYTES: usize = 512 * 1024;

#[derive(Serialize, Deserialize)]
struct WordsRequest {
    texts: Vec<String>,
    rules: Option<Value>,
}

/// The words of each text, folded, each with its other forms and aliases.
pub fn tokenize_search(_: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let request: WordsRequest = decode(params)?;
    let bytes: usize = request.texts.iter().map(String::len).sum();
    if request.texts.len() > MAX_TEXTS || bytes > MAX_BYTES {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaLength,
            "/texts",
            "at most 1000 texts and 512 KiB in one call",
        )));
    }
    let texts = request
        .texts
        .iter()
        .map(|text| {
            let words = widened(text, request.rules.as_ref())?;
            Ok(words.iter().map(shown).collect())
        })
        .collect::<Result<Vec<Vec<Value>>, KernelError>>()?;
    Ok(json!({ "texts": texts }))
}

fn shown(word: &Word) -> Value {
    json!({"word": word.text, "others": word.others, "is_filler": word.is_filler})
}
