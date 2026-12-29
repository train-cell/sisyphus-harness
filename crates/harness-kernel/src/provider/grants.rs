//! `$APP_HOME/config/models.json`: which providers the owner has set up, with the name of a key, the models and what they cost. The
//! command line program writes the same file. The kernel reads it again for each request, so a change counts at once, and a file that
//! somebody else could have written does not count.

use super::company::is_near;
use crate::errors::KernelError;
use harness_guards::{Fault, Settings};
use harness_trust::secrets::SecretName;
use harness_trust::secrets::broker::{AuthHeader, BodyClass, Endpoint, ModelGrant, ProviderGrant};
use serde::Deserialize;

use std::path::Path;

const NAME: &str = "models.json";
/// The same as in `packages/cli/src/work/provider.ts`: what a model may write of which nobody has said it.
const CAREFUL_OUTPUT: u64 = 4_096;
const LONGEST_ANSWER: u64 = 64 << 20;
/// The same as in `packages/cli/src/models/settings.ts`.
const MOST_KEYS: usize = 8;
/// Writing to a cache for an hour costs twice the price of the input, and no other token of the input costs more
/// (<https://platform.claude.com/docs/en/build-with-claude/prompt-caching>, read on 2026-12-23).
const DEAREST_INPUT: u64 = 2;
const MICRO: f64 = 1_000_000.0;
/// No price of a million tokens is higher. It keeps every number below whole and exact.
const MOST_USD: f64 = 1_000_000.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Dialect {
    Openai,
    /// The second form of OpenAI. A provider has one address for a conversation, so this one is a provider of its own.
    OpenaiResponses,
    Anthropic,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Price {
    input_per_mtok: f64,
    cached_input_per_mtok: f64,
    output_per_mtok: f64,
    #[serde(rename = "as_of")]
    _as_of: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Model {
    id: String,
    #[serde(default, rename = "context_window")]
    _context_window: Option<u64>,
    #[serde(default)]
    max_output_tokens: Option<u64>,
    /// The most that one picture can cost with this model, whatever its size. Nothing: it gets none.
    #[serde(default)]
    most_tokens_per_picture: Option<u64>,
    /// The levels of effort that the command line may ask it for. They cost only what the answer costs, so the kernel asks nothing of them.
    #[serde(default, rename = "efforts")]
    _efforts: Option<serde::de::IgnoredAny>,
    #[serde(default)]
    price: Option<Price>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Provider {
    id: String,
    dialect: Dialect,
    base_url: String,
    #[serde(default)]
    secret: Option<String>,
    /// Several keys in the order of the owner, in the place of `secret`.
    #[serde(default)]
    keys: Option<Vec<String>>,
    #[serde(default)]
    models: Vec<Model>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct ModelsFile {
    #[serde(default, rename = "default")]
    _default: Option<String>,
    #[serde(default)]
    providers: Vec<Provider>,
    /// Between which models the command line chooses. What a run may ask stands in its contract, so the kernel asks nothing of this.
    #[serde(default, rename = "routing")]
    _routing: Option<serde::de::IgnoredAny>,
    #[serde(default, rename = "ask_ports")]
    _ask_ports: Option<Vec<u16>>,
}

/// One provider of the owner, ready for the broker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Granted {
    /// With the first of its keys, until a request takes another one.
    pub grant: ProviderGrant,
    /// The names of all its keys, in the order of the owner.
    keys: Vec<SecretName>,
    /// Before the path of every address. Empty, or with a slash in front.
    folder: String,
    /// Nothing leaves this computer.
    pub is_local: bool,
    /// Models that cannot be asked, because nobody has written what they cost.
    pub unpriced: Vec<String>,
}

fn invalid(why: &str) -> KernelError {
    let text = format!("config/{NAME} does not count: {why}");
    KernelError::new(-32005, "ERR_SETTINGS_INVALID", text)
}

/// The provider with this name. Nothing when the owner has none.
pub fn find(home: &Path, alias: &str) -> Result<Option<Granted>, KernelError> {
    listed(home, alias)?.as_ref().map(granted).transpose()
}

/// Whether the owner has a provider with this name on another computer. The runtime may ask a server of this computer without a key by
/// every name that it has, so more addresses are here than `is_here` allows for a request with a key.
pub fn is_far(home: &Path, alias: &str) -> Result<bool, KernelError> {
    let Some(provider) = listed(home, alias)? else {
        return Ok(false);
    };
    Ok(!is_near(&provider.base_url))
}

fn listed(home: &Path, alias: &str) -> Result<Option<Provider>, KernelError> {
    let file: ModelsFile = match Settings::new(home, NAME).read() {
        Ok(file) => file,
        Err(Fault::Missing) => return Ok(None),
        Err(fault) => return Err(invalid(fault.as_str())),
    };
    let mut found = file.providers.into_iter().filter(|one| one.id == alias);
    let provider = found.next();
    if found.next().is_some() {
        return Err(invalid("two providers have the same id"));
    }
    Ok(provider)
}

/// Dollars as whole millionths, rounded up.
fn micro(usd: f64) -> Result<u64, KernelError> {
    if !(0.0..=MOST_USD).contains(&usd) {
        return Err(invalid("a price is no amount of dollars"));
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    Ok((usd * MICRO).ceil() as u64)
}

fn granted(provider: &Provider) -> Result<Granted, KernelError> {
    let name = |text: &str| {
        SecretName::new(text).map_err(|_| invalid("the name of a provider or of its key"))
    };
    let keys = keys_of(provider)?;
    let (origin, folder) = place_of(&provider.base_url)?;
    let is_local = is_here(&origin);
    let mut models = Vec::new();
    let mut unpriced = Vec::new();
    for model in &provider.models {
        if model.most_tokens_per_picture == Some(0) {
            return Err(invalid(
                "a picture is never free: leave most_tokens_per_picture out, and the model gets none",
            ));
        }
        let (input, output) = match &model.price {
            // What runs on this computer has no price. A server elsewhere has one, and nobody has said it.
            None if is_local => (0, 0),
            None => {
                unpriced.push(model.id.clone());
                continue;
            }
            Some(price) => {
                let input = micro(price.input_per_mtok)?.max(micro(price.cached_input_per_mtok)?);
                (input * DEAREST_INPUT, micro(price.output_per_mtok)?)
            }
        };
        models.push(ModelGrant {
            model: model.id.clone(),
            input_micro_usd_per_million: input,
            output_micro_usd_per_million: output,
            max_output_tokens: model.max_output_tokens.unwrap_or(CAREFUL_OUTPUT),
            // The owner says it, also for a model on this computer. Where nobody has said it, no picture is sent.
            most_tokens_per_image: model.most_tokens_per_picture,
        });
    }
    let endpoint = |path: &str, class| Endpoint {
        path: format!("{folder}{path}"),
        class,
    };
    let (auth, headers, endpoints) = match provider.dialect {
        Dialect::Openai => (
            AuthHeader::Bearer,
            Vec::new(),
            vec![
                endpoint("/chat/completions", BodyClass::Chat),
                endpoint("/models", BodyClass::ModelList),
            ],
        ),
        Dialect::OpenaiResponses => (
            AuthHeader::Bearer,
            Vec::new(),
            vec![
                endpoint("/responses", BodyClass::Responses),
                endpoint("/models", BodyClass::ModelList),
            ],
        ),
        Dialect::Anthropic => (
            AuthHeader::Named("x-api-key".to_owned()),
            vec![("anthropic-version".to_owned(), "2023-06-01".to_owned())],
            vec![
                endpoint("/v1/messages", BodyClass::Chat),
                endpoint("/v1/messages/count_tokens", BodyClass::TokenCount),
                endpoint("/v1/models", BodyClass::ModelList),
            ],
        ),
    };
    Ok(Granted {
        grant: ProviderGrant {
            alias: name(&provider.id)?,
            origin,
            secret: keys.first().cloned(),
            auth,
            headers,
            endpoints,
            models,
            // What was reserved is the limit, and it comes with each request.
            ceiling_micro_usd: u64::MAX,
            longest_answer_bytes: LONGEST_ANSWER,
        },
        keys,
        folder,
        is_local,
        unpriced,
    })
}

fn keys_of(provider: &Provider) -> Result<Vec<SecretName>, KernelError> {
    let names = match (&provider.secret, &provider.keys) {
        (secret, None) => secret.as_slice(),
        (Some(_), Some(_)) => return Err(invalid("a provider has secret or keys, and not both")),
        (None, Some(keys)) if (1..=MOST_KEYS).contains(&keys.len()) => keys,
        (None, Some(_)) => return Err(invalid("keys of a provider are one to eight names")),
    };
    let mut keys = Vec::new();
    for text in names {
        let name =
            SecretName::new(text).map_err(|_| invalid("the name of the key of a provider"))?;
        if keys.contains(&name) {
            return Err(invalid("a provider has the same key twice"));
        }
        keys.push(name);
    }
    Ok(keys)
}

/// The address is a number of this computer itself. A name can lead anywhere, so no name counts.
pub(crate) fn is_here(origin: &str) -> bool {
    let host = origin.split_once("://").map_or("", |(_, host)| host);
    ["127.0.0.1", "[::1]"].iter().any(|here| {
        host.strip_prefix(here)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(':'))
    })
}

/// `https://host/v1` as its origin and its folder. The broker checks both again, letter by letter.
fn place_of(base_url: &str) -> Result<(String, String), KernelError> {
    let plain = base_url.strip_suffix('/').unwrap_or(base_url);
    let after = plain
        .find("://")
        .map(|at| at + 3)
        .ok_or_else(|| invalid("base_url is no address"))?;
    let end = plain[after..]
        .find('/')
        .map_or(plain.len(), |at| after + at);
    let origin = plain[..end].to_owned();
    if origin.starts_with("http://localhost") {
        return Err(invalid(
            "write 127.0.0.1 for this computer: the name localhost can lead elsewhere",
        ));
    }
    Ok((origin, plain[end..].to_owned()))
}

impl Granted {
    /// The same provider with the key that a request names. Nothing when the owner has not given it this one.
    pub fn with_key(mut self, wished: Option<&str>) -> Option<Self> {
        if let Some(wished) = wished {
            let mut keys = self.keys.iter();
            self.grant.secret = Some(keys.find(|name| name.as_str() == wished)?.clone());
        }
        Some(self)
    }

    pub fn is_encrypted(&self) -> bool {
        self.grant.origin.starts_with("https://")
    }

    /// The whole address of a path below the base address.
    pub fn url(&self, path: &str) -> String {
        format!("{}{}/{path}", self.grant.origin, self.folder)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn of(provider: Value) -> Result<Granted, KernelError> {
        granted(&serde_json::from_value(provider).unwrap())
    }

    fn remote(more: &Value) -> Value {
        let mut value = json!({
            "id": "cloud", "dialect": "openai", "base_url": "https://models.example/v1/", "secret": "cloud-key",
            "models": [{"id": "big", "max_output_tokens": 9000, "price": {
                "input_per_mtok": 3.0, "cached_input_per_mtok": 0.3, "output_per_mtok": 15.0, "as_of": "2026-12-01"
            }}, {"id": "unknown"}],
        });
        for (name, item) in more.as_object().unwrap() {
            value[name] = item.clone();
        }
        value
    }

    #[test]
    fn the_dearest_token_of_a_model_counts_and_a_model_without_a_price_is_left_out() {
        let granted = of(remote(&json!({}))).unwrap();
        assert_eq!(granted.grant.origin, "https://models.example");
        assert_eq!(
            granted.url("chat/completions"),
            "https://models.example/v1/chat/completions"
        );
        let [model] = granted.grant.models.as_slice() else {
            panic!("one model has a price");
        };
        assert_eq!(model.input_micro_usd_per_million, 6_000_000);
        assert_eq!(model.output_micro_usd_per_million, 15_000_000);
        assert_eq!(model.max_output_tokens, 9_000);
        assert_eq!(granted.unpriced, ["unknown"]);
        assert!(!granted.is_local);
    }

    /// The members of `modelsIn` in `packages/cli/src/models/settings.ts`. One that only one side knows would end every request.
    #[test]
    fn the_file_of_the_command_line_is_read_with_every_member_that_it_may_have() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir(home.path().join("config")).unwrap();
        let mut with_pictures = remote(&json!({}));
        with_pictures["models"][0]["context_window"] = json!(200_000);
        with_pictures["models"][0]["most_tokens_per_picture"] = json!(1_600);
        with_pictures["models"][0]["efforts"] = json!(["low", "high"]);
        let file = json!({
            "default": "cloud/big", "providers": [with_pictures], "ask_ports": [11434],
            "routing": {"models": ["cloud/big"], "local_only": false, "prefer": "economy"},
        });
        let empty = json!({"default": null, "providers": [remote(&json!({}))], "routing": null, "ask_ports": null});
        for text in [file, empty] {
            std::fs::write(home.path().join("config").join(NAME), text.to_string()).unwrap();
            let found = find(home.path(), "cloud").unwrap().unwrap();
            assert_eq!(found.grant.models[0].model, "big");
        }
    }

    /// Which addresses a provider has depends on its form alone, and each of the three has one for a conversation.
    #[test]
    fn a_provider_has_the_one_address_of_its_form() {
        let of_form = |dialect: &str| {
            let granted = of(remote(&json!({"dialect": dialect}))).unwrap();
            let endpoints = granted.grant.endpoints.into_iter();
            let found = endpoints.map(|one| (one.path, one.class));
            (found.collect::<Vec<_>>(), granted.grant.auth)
        };
        let at = |path: &str, class| (format!("/v1{path}"), class);
        let list = || at("/models", BodyClass::ModelList);
        assert_eq!(
            of_form("openai"),
            (
                vec![at("/chat/completions", BodyClass::Chat), list()],
                AuthHeader::Bearer
            )
        );
        assert_eq!(
            of_form("openai-responses"),
            (
                vec![at("/responses", BodyClass::Responses), list()],
                AuthHeader::Bearer
            )
        );
        let (theirs, auth) = of_form("anthropic");
        assert_eq!(auth, AuthHeader::Named("x-api-key".to_owned()));
        assert_eq!(
            theirs,
            [
                at("/v1/messages", BodyClass::Chat),
                at("/v1/messages/count_tokens", BodyClass::TokenCount),
                at("/v1/models", BodyClass::ModelList),
            ]
        );
        for other in [
            "responses",
            "openairesponses",
            "OpenAI",
            "openai_responses",
            "",
        ] {
            let wrong = remote(&json!({"dialect": other}));
            assert!(
                serde_json::from_value::<Provider>(wrong).is_err(),
                "{other}"
            );
        }
    }

    #[test]
    fn what_runs_here_costs_nothing_and_needs_no_key() {
        let local = json!({"id": "here", "dialect": "anthropic", "base_url": "http://127.0.0.1:9", "models": [{"id": "m"}]});
        let granted = of(local).unwrap();
        assert!(granted.is_local && granted.grant.secret.is_none());
        assert_eq!(granted.grant.models[0].input_micro_usd_per_million, 0);
        assert_eq!(granted.url("v1/messages"), "http://127.0.0.1:9/v1/messages");
    }

    /// Also for a model on this computer, which costs no money: the limits of tokens count its pictures.
    #[test]
    fn no_picture_goes_to_a_model_of_which_nobody_has_said_what_one_costs() {
        let here = |model: Value| {
            let local = json!({"id": "here", "dialect": "openai", "base_url": "http://127.0.0.1:9", "models": [model]});
            of(local).map(|granted| granted.grant.models[0].most_tokens_per_image)
        };
        assert_eq!(here(json!({"id": "m"})).unwrap(), None);
        assert_eq!(
            here(json!({"id": "m", "most_tokens_per_picture": null})).unwrap(),
            None
        );
        assert_eq!(
            here(json!({"id": "m", "most_tokens_per_picture": 1_600})).unwrap(),
            Some(1_600)
        );
        let error = here(json!({"id": "m", "most_tokens_per_picture": 0})).unwrap_err();
        assert_eq!(error.code, "ERR_SETTINGS_INVALID");
    }

    #[test]
    fn only_a_number_of_this_computer_is_here() {
        for here in [
            "http://127.0.0.1",
            "https://127.0.0.1:8443",
            "http://[::1]:9",
        ] {
            assert!(is_here(here), "{here}");
        }
        for away in [
            "https://127.0.0.1.example",
            "https://127.0.0.10",
            "https://models.example",
            "127.0.0.1",
        ] {
            assert!(!is_here(away), "{away}");
        }
    }

    #[test]
    fn a_wrong_setting_is_refused_as_a_whole() {
        let price = |input: f64| {
            json!([{"id": "m", "price": {
                "input_per_mtok": input, "cached_input_per_mtok": 0.0, "output_per_mtok": 1.0, "as_of": "2026-12-01"
            }}])
        };
        for wrong in [
            json!({"models": price(-1.0)}),
            json!({"models": price(1e12)}),
            json!({"id": "With Space"}),
            json!({"secret": "own:seal"}),
            json!({"base_url": "http://localhost:8000/v1"}),
            json!({"base_url": "models.example"}),
        ] {
            let error = of(remote(&wrong)).unwrap_err();
            assert_eq!(error.code, "ERR_SETTINGS_INVALID", "{wrong}");
        }
        assert!(serde_json::from_value::<Provider>(remote(&json!({"key": "x"}))).is_err());
    }
}
