//! Token counts that say how sure they are (plan H6, "Model accounting").
//!
//! A count is `exact` only when three things hold: the tokenizer file of the model is here, samples of every kind of text
//! gave the same number as the server (`parity.rs`), and the text is the serialized prompt itself. Every other count is
//! `estimated`, with an error and an upper bound. Admission uses the bound. Without a tokenizer the count is a guess from
//! the letters (`guess.rs`), and a tokenizer that cannot be used is an error with a reason, never a silent guess.

mod class;
mod encoder;
mod files;
mod guess;
mod parity;

pub use class::{CLASSES, classify};
pub use encoder::{Counted, Encoder, EncoderError};
pub use files::{SearchError, Skipped};
pub use guess::{Guess, guess};
pub use parity::{Parity, SMALLEST_SAMPLE, Sample, UNTESTED_MARGIN, Verdict, judge};

use class::index;
use files::ModelFiles;
use harness_protocol::contracts_generated::tokenizer_generated::{
    TextClass, TokenCount, TokenizerProfile,
};
use harness_protocol::decode;
use harness_protocol::error::ContractError;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

/// The profile of every model whose tokenizer is not here.
pub const NO_TOKENIZER: &str = "estimate-without-tokenizer";
/// Tokenizers that stay loaded. One takes up to some hundred megabytes, and a session rarely has more than two models.
const LOADED: usize = 2;
/// Tokens that a server may put around a text, for a text that is not the whole prompt.
const AROUND: u64 = 4;
const MOST_SAMPLES: usize = 64;

/// A profile, and what the comparison with the server said.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ProfileReport {
    pub profile: TokenizerProfile,
    pub parity: Verdict,
    pub needs_diagnosis: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Discovery {
    pub profiles: Vec<ProfileReport>,
    pub skipped: Vec<Skipped>,
}

/// What to count.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CountRequest {
    /// Without one the letters are counted.
    #[serde(default)]
    pub profile_id: Option<String>,
    pub text: String,
    /// The text is the whole prompt as the server gets it, with the marks of the template.
    #[serde(default)]
    pub serialized: bool,
    /// The kind of the text. Without it the text is looked at.
    #[serde(default)]
    pub text_class: Option<TextClass>,
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum CountError {
    #[error("no tokenizer profile has this ID; look for the models first")]
    UnknownProfile,
    /// Nobody knows how many tokens it is, and the caller has to hear that (plan H6).
    #[error("this profile cannot count now: {0}")]
    Unavailable(String),
    #[error("{0}")]
    Search(#[from] SearchError),
    #[error("{0}")]
    Samples(&'static str),
    #[error("the count breaks its contract: {0}")]
    Contract(String),
}

impl From<ContractError> for CountError {
    fn from(error: ContractError) -> Self {
        Self::Contract(format!("{} at {}", error.message, error.path))
    }
}

/// The profiles that one process has found, with the tokenizers that it uses now. Nothing is kept on the disk: after a
/// start the models are looked for again, and so every digest is the digest of the file that is really there.
#[derive(Debug, Default)]
pub struct Book {
    known: Mutex<BTreeMap<String, Arc<Known>>>,
    /// The one used last stands last.
    loaded: Mutex<Vec<(String, Arc<Encoder>)>>,
}

#[derive(Debug)]
struct Known {
    report: ProfileReport,
    parity: Parity,
    path: PathBuf,
    sha256: String,
}

impl Book {
    /// Looks for the models below a folder. Samples belong to one model, so with them the model is named.
    pub fn discover(
        &self,
        root: &Path,
        model_id: Option<&str>,
        samples: &[Sample],
    ) -> Result<Discovery, CountError> {
        if !samples.is_empty() && model_id.is_none() {
            return Err(CountError::Samples(
                "samples belong to one model, so the model must be named",
            ));
        }
        if samples.len() > MOST_SAMPLES {
            return Err(CountError::Samples("at most 64 samples in one call"));
        }
        let (found, mut skipped) = files::search(root)?;
        let mut profiles = Vec::new();
        for model in found
            .into_iter()
            .filter(|model| model_id.is_none_or(|wanted| wanted == model.model_id))
        {
            let parity = match self.compare(&model, samples) {
                Ok(parity) => parity,
                Err(reason) => {
                    skipped.push(Skipped {
                        path: model.relative,
                        reason,
                    });
                    continue;
                }
            };
            match known(model, parity) {
                Ok(known) => profiles.push(self.keep(known)),
                Err((path, error)) => skipped.push(Skipped {
                    path,
                    reason: error.message,
                }),
            }
        }
        Ok(Discovery { profiles, skipped })
    }

    /// The profiles found so far, and last the one that needs no tokenizer.
    pub fn list(&self, model_id: Option<&str>) -> Result<Vec<ProfileReport>, CountError> {
        let known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        let mut reports: Vec<ProfileReport> = known
            .values()
            .map(|known| &known.report)
            .filter(|report| model_id.is_none_or(|wanted| report.profile.model_id.0 == wanted))
            .cloned()
            .collect();
        drop(known);
        reports.push(ProfileReport {
            profile: without_tokenizer(model_id)?,
            parity: Verdict::NotTested,
            needs_diagnosis: false,
        });
        Ok(reports)
    }

    pub fn count(&self, request: &CountRequest) -> Result<TokenCount, CountError> {
        let class = request
            .text_class
            .unwrap_or_else(|| classify(&request.text));
        let id = request.profile_id.as_deref().unwrap_or(NO_TOKENIZER);
        if id == NO_TOKENIZER {
            return guessed(id, class, &request.text);
        }
        let known = self
            .known
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .cloned()
            .ok_or(CountError::UnknownProfile)?;
        // Its numbers have nothing to do with the model, so the letters say more.
        if known.parity.verdict == Verdict::WrongTokenizer {
            return guessed(id, class, &request.text);
        }
        let encoder = self
            .encoder(&known.path, &known.sha256)
            .map_err(CountError::Unavailable)?;
        let counted = encoder
            .count(&request.text)
            .map_err(|error| CountError::Unavailable(error.to_string()))?;
        if known.parity.verdict == Verdict::Passed && request.serialized && !counted.reformed {
            return answer(id, class, counted.tokens, counted.tokens, None);
        }
        let class_index = index(class);
        let corrected = (counted.tokens as f64 * known.parity.corrections[class_index]).ceil();
        let tokens = (corrected as u64).saturating_add_signed(known.parity.offset);
        let around = if request.serialized || request.text.is_empty() {
            0
        } else {
            AROUND
        };
        let margin = known.parity.margins[class_index];
        let upper = (tokens as f64 * (1.0 + margin / 100.0)).ceil() as u64 + around;
        answer(id, class, tokens, upper, Some(margin))
    }

    fn keep(&self, known: Known) -> ProfileReport {
        let report = known.report.clone();
        let mut book = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        book.insert(report.profile.profile_id.0.clone(), Arc::new(known));
        report
    }

    fn compare(&self, model: &ModelFiles, samples: &[Sample]) -> Result<Parity, String> {
        if samples.is_empty() {
            return Ok(Parity::untested());
        }
        let encoder = self.encoder(&model.path, &model.tokenizer_sha256)?;
        let counts = samples
            .iter()
            .map(|sample| encoder.count(&sample.input).map(|counted| counted.tokens))
            .collect::<Result<Vec<u64>, _>>()
            .map_err(|error| error.to_string())?;
        let mut parity = judge(samples, &counts);
        // `exact` promises the template too, and a model without one has nothing to promise (schemas/README.md).
        if parity.verdict == Verdict::Passed && model.template_sha256.is_none() {
            parity.verdict = Verdict::Incomplete;
        }
        Ok(parity)
    }

    /// The tokenizer with this digest. The file is read again when it is not loaded, and another content is refused.
    fn encoder(&self, path: &Path, sha256: &str) -> Result<Arc<Encoder>, String> {
        // One file is loaded at a time, so that two calls do not both load the same one.
        let mut loaded = self.loaded.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(at) = loaded.iter().position(|(digest, _)| digest == sha256) {
            let entry = loaded.remove(at);
            let encoder = Arc::clone(&entry.1);
            loaded.push(entry);
            return Ok(encoder);
        }
        let bytes = files::read_tokenizer(path)?;
        if files::digest(&bytes) != sha256 {
            return Err("the tokenizer file has changed; look for the models again".to_owned());
        }
        let encoder = Arc::new(Encoder::read(&bytes).map_err(|error| error.to_string())?);
        if loaded.len() >= LOADED {
            loaded.remove(0);
        }
        loaded.push((sha256.to_owned(), Arc::clone(&encoder)));
        Ok(encoder)
    }
}

fn known(model: ModelFiles, parity: Parity) -> Result<Known, (String, ContractError)> {
    let identity = format!(
        "{}\n{}\n{}\n{:?}",
        model.model_id, model.revision, model.tokenizer_sha256, model.template_sha256
    );
    let id = format!("tok-{}", &files::digest(identity.as_bytes())[..16]);
    let exact = parity.verdict == Verdict::Passed;
    let profile = profile_of(&json!({
        "profile_id": id,
        "model_id": model.model_id,
        "model_revision": model.revision,
        "tokenizer_file": model.relative,
        "tokenizer_sha256": model.tokenizer_sha256,
        "chat_template_sha256": model.template_sha256,
        "special_tokens": model.special_tokens,
        "tool_serialization": model.tool_serialization,
        "corrections": corrections(&parity),
        "count_method": if exact { "exact" } else { "estimated" },
        "observed_drift_mape": parity.mape,
    }))
    .map_err(|error| (model.relative.clone(), error))?;
    let report = ProfileReport {
        profile,
        parity: parity.verdict,
        needs_diagnosis: parity.needs_diagnosis(),
    };
    Ok(Known {
        report,
        parity,
        path: model.path,
        sha256: model.tokenizer_sha256,
    })
}

fn corrections(parity: &Parity) -> serde_json::Value {
    let of = |class| parity.corrections[index(class)];
    json!({
        "greek": of(TextClass::Greek),
        "english": of(TextClass::English),
        "code": of(TextClass::Code),
        "mixed": of(TextClass::Mixed),
        "tool_schema": of(TextClass::ToolSchema),
    })
}

fn without_tokenizer(model_id: Option<&str>) -> Result<TokenizerProfile, CountError> {
    Ok(profile_of(&json!({
        "profile_id": NO_TOKENIZER,
        "model_id": model_id.unwrap_or("any model"),
        "model_revision": "unknown",
        "tokenizer_file": null,
        "tokenizer_sha256": null,
        "chat_template_sha256": null,
        "special_tokens": [],
        "tool_serialization": "unknown",
        "corrections": corrections(&Parity::untested()),
        "count_method": "estimated",
        "observed_drift_mape": null,
    }))?)
}

/// The profile with the parts that counting does not decide. It is read as JSON, so that a member which the search adds to
/// its rules needs no change here.
fn profile_of(counting: &serde_json::Value) -> Result<TokenizerProfile, ContractError> {
    let mut profile = counting.clone();
    profile["search"] = json!({
        "algorithm_version": "1.0.0",
        "normalization": "nfd_casefold_sigma_nfc",
        "split_points": ["_", "-", "::", "/"],
        "aliases": [],
        "keep_exact_terms": true,
    });
    profile["output_filters"] = json!([]);
    decode(&profile)
}

fn guessed(id: &str, class: TextClass, text: &str) -> Result<TokenCount, CountError> {
    let found = guess(text);
    let margin = (found.upper as f64 / found.tokens.max(1) as f64 - 1.0).max(0.0) * 100.0;
    answer(
        id,
        class,
        found.tokens,
        found.upper,
        Some(margin.min(100.0)),
    )
}

/// `margin` is null for an exact count only.
fn answer(
    id: &str,
    class: TextClass,
    tokens: u64,
    upper: u64,
    margin: Option<f64>,
) -> Result<TokenCount, CountError> {
    let method = if margin.is_none() {
        "exact"
    } else {
        "estimated"
    };
    Ok(decode(&json!({
        "tokens": tokens,
        "method": method,
        "upper_bound": upper.max(tokens),
        "error_margin_pct": margin.map(|percent| (percent * 100.0).round() / 100.0),
        "profile_id": id,
        "text_class": class,
    }))?)
}
