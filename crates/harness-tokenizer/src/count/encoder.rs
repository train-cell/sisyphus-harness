//! One loaded tokenizer file. The file comes from a folder with models, so it is data of somebody else: it has a size limit,
//! and whatever is wrong with it is an answer, never the end of the process.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::panic::{AssertUnwindSafe, catch_unwind};
use tokenizers::{EncodeOptions, Tokenizer};
use unicode_normalization::UnicodeNormalization;

/// Why a tokenizer file cannot be used.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum EncoderError {
    #[error("the tokenizer file is not JSON")]
    Json,
    /// The message of the library names the part of the file, not its content.
    #[error("the tokenizer file cannot be used: {0}")]
    Unsupported(String),
    #[error("the tokenizer failed on this text")]
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Form {
    Nfc,
    Nfd,
    Nfkc,
    Nfkd,
}

impl Form {
    fn named(name: &str) -> Option<Self> {
        match name {
            "NFC" => Some(Self::Nfc),
            "NFD" => Some(Self::Nfd),
            "NFKC" => Some(Self::Nfkc),
            "NFKD" => Some(Self::Nfkd),
            _ => None,
        }
    }

    fn of(self, text: &str) -> String {
        match self {
            Self::Nfc => text.nfc().collect(),
            Self::Nfd => text.nfd().collect(),
            Self::Nfkc => text.nfkc().collect(),
            Self::Nfkd => text.nfkd().collect(),
        }
    }
}

/// The tokens of a text as this file counts them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counted {
    pub tokens: u64,
    /// The text was brought into another Unicode form first. The library does that between the special tokens and this
    /// module does it for the whole text, so such a count is close and not proven to be the same.
    pub reformed: bool,
}

pub struct Encoder {
    tokenizer: Tokenizer,
    forms: Vec<Form>,
}

impl std::fmt::Debug for Encoder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Encoder")
            .field("forms", &self.forms)
            .finish_non_exhaustive()
    }
}

impl Encoder {
    pub fn read(bytes: &[u8]) -> Result<Self, EncoderError> {
        let mut file: Value = serde_json::from_slice(bytes).map_err(|_| EncoderError::Json)?;
        let forms = take_forms(&mut file);
        let text = file.to_string();
        drop(file);
        let tokenizer = guarded(|| tokenizers::from_str(&text))?
            .map_err(|error| EncoderError::Unsupported(first_line(&error.to_string())))?;
        Ok(Self { tokenizer, forms })
    }

    /// Counts a text as it stands: nothing is added around it, nothing is cut off and nothing is filled up.
    pub fn count(&self, text: &str) -> Result<Counted, EncoderError> {
        let mut formed = None;
        for form in &self.forms {
            formed = Some(form.of(formed.as_deref().unwrap_or(text)));
        }
        let reformed = formed.as_deref().is_some_and(|other| other != text);
        let options = EncodeOptions::no_specials()
            .without_padding()
            .without_truncation();
        let input = formed.as_deref().unwrap_or(text);
        let encodings = guarded(|| self.tokenizer.encode(input, &options).wait())?
            .map_err(|_| EncoderError::Failed)?;
        let tokens = encodings
            .iter()
            .map(|encoding| encoding.ids().len() as u64)
            .sum();
        Ok(Counted { tokens, reformed })
    }
}

/// The library checks its input with assertions. One of them must not take the kernel along.
fn guarded<T>(act: impl FnOnce() -> T) -> Result<T, EncoderError> {
    catch_unwind(AssertUnwindSafe(act)).map_err(|_| EncoderError::Failed)
}

/// Takes the Unicode forms that come first out of the file. The library is built without them (see Cargo.toml), and it
/// refuses a file that names one, so a form that stands behind another step makes the file unsupported.
fn take_forms(file: &mut Value) -> Vec<Form> {
    let Some(normalizer) = file.get_mut("normalizer") else {
        return Vec::new();
    };
    let named = |step: &Value| {
        step.get("type")
            .and_then(Value::as_str)
            .and_then(Form::named)
    };
    if let Some(form) = named(normalizer) {
        *normalizer = Value::Null;
        return vec![form];
    }
    let Some(steps) = normalizer
        .get_mut("normalizers")
        .and_then(Value::as_array_mut)
    else {
        return Vec::new();
    };
    let forms: Vec<Form> = steps.iter().map_while(named).collect();
    steps.drain(..forms.len());
    if steps.is_empty() {
        *normalizer = Value::Null;
    }
    forms
}

fn first_line(text: &str) -> String {
    text.lines()
        .next()
        .unwrap_or_default()
        .chars()
        .take(160)
        .collect()
}
