//! `trace.*`: the spans of one run for a collector of the owner (plan §15, decision D72). Nothing goes by itself: the owner looks at what
//! would go, says yes to exactly that, and it goes once.

use super::{Context, command_key, decode};
use crate::errors::KernelError;
use crate::otlp::{self, Parcel};
use crate::provider::company;
use crate::provider::grants::is_here;
use crate::provider::transport::{Http, Posted};
use crate::secret_place::SecretPlace;
use crate::{fault, logs};
use harness_guards::{Fault, Settings};
use harness_ledger::commands::Begun;
use harness_ledger::{Space, clock, runs, spans};
use harness_protocol::brand;
use harness_protocol::error::{Code, ContractError};
use harness_trust::secrets::broker::{AuthHeader, collector_key, is_plain_address};
use harness_trust::secrets::{SecretName, SecretStatus};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::thread;
use std::time::{Duration, Instant};

const EXPORT: &str = "trace.export_run";
const NAME: &str = "telemetry.json";
/// All requests of one export together. The clients wait a little longer than this.
const LONGEST: Duration = Duration::from_secs(120);
/// How often a send looks whether its owner is still there.
const LOOK: Duration = Duration::from_millis(100);
/// A part of a path with so many signs can be a key.
const LIKE_A_KEY: usize = 20;
/// So many signs of such a part are shown.
const BEGINNING: usize = 6;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct TelemetryFile {
    /// `url`, and for a collector that wants a key its name (`key`) and its header. A map, because `serde` fills a struct from a list too.
    #[serde(default)]
    otlp: Option<BTreeMap<String, String>>,
}

/// The collector that the owner has set.
struct Place {
    url: String,
    /// With its port, as a person reads it.
    host: String,
    /// As the look says it (`shown`). It stays out of every record.
    path: String,
    is_here: bool,
    key: Option<Key>,
}

/// The stored key that goes along (decision D177). Its value is not in here.
struct Key {
    name: SecretName,
    header: AuthHeader,
}

impl Place {
    /// What a yes counts for beside the bodies. No address has the end of a line in it.
    fn whole(&self) -> String {
        match &self.key {
            None => self.url.clone(),
            Some(Key { name, header }) => {
                format!("{}\n{} {}", self.url, header.name(), name.as_str())
            }
        }
    }
}

/// It never says what stands in the file: somebody could have put a key there. `fault` is a word for the programs that translate it.
fn invalid(fault: &str, why: &str) -> KernelError {
    let text = format!("config/{NAME} does not count: {why}");
    KernelError::new(-32005, "ERR_SETTINGS_INVALID", text).with_details(json!({"fault": fault}))
}

fn missing(what: &str) -> KernelError {
    KernelError::new(-32003, "ERR_NOT_FOUND", what)
}

/// On a host that serves many people the path says who gets the spans, so whoever says yes has to see it. Some collectors want a key in
/// it, and of a part that can be one only the beginning is said.
fn shown(path: &str) -> String {
    let parts = path.split('/').map(|part| match part.get(..BEGINNING) {
        Some(beginning) if part.len() >= LIKE_A_KEY => format!("{beginning}…"),
        _ => part.to_owned(),
    });
    parts.collect::<Vec<_>>().join("/")
}

fn place(home: &Path, secrets: &SecretPlace) -> Result<Place, KernelError> {
    let file: TelemetryFile = match Settings::new(home, NAME).read() {
        Ok(file) => file,
        Err(Fault::Missing) => TelemetryFile { otlp: None },
        Err(fault) => return Err(invalid(fault.as_str(), fault.as_str())),
    };
    let Some(mut otlp) = file.otlp else {
        return Err(missing(&format!("no collector is set in config/{NAME}")));
    };
    let (url, key, header) = (
        otlp.remove("url"),
        otlp.remove("key"),
        otlp.remove("header"),
    );
    let (Some(url), true) = (url, otlp.is_empty()) else {
        let fault = Fault::WrongShape.as_str();
        return Err(invalid(fault, fault));
    };
    let (_, rest) = url.split_once("://").unwrap_or_default();
    let host = rest.split('/').next().unwrap_or_default().to_owned();
    let (origin, path) = url.split_at(url.len() - rest.len() + host.len());
    if !is_plain_address(origin, path) {
        return Err(invalid(
            "address",
            "the address must be https with a plain host name, or http with 127.0.0.1 or [::1], and a plain path such as /v1/traces",
        ));
    }
    Ok(Place {
        key: key_of(key.as_deref(), header.as_deref(), secrets)?,
        is_here: is_here(origin),
        path: shown(path),
        host,
        url,
    })
}

/// The errors do not repeat the name: somebody can have written the key itself there.
fn key_of(
    name: Option<&str>,
    header: Option<&str>,
    secrets: &SecretPlace,
) -> Result<Option<Key>, KernelError> {
    let Some(name) = name else {
        return match header {
            None => Ok(None),
            Some(_) => Err(invalid("key_header", "there is a header and no key for it")),
        };
    };
    let name = SecretName::new(name).map_err(|_| {
        invalid(
            "key_name",
            "key is the NAME of a stored key, and never the key itself",
        )
    })?;
    let header = AuthHeader::for_collector(header)
        .map_err(|error| invalid("key_header", error.message()))?;
    if secrets.open_for(&name)?.status(&name)? == SecretStatus::Missing {
        // Such a program can wait for a person, and an export has two minutes.
        return Err(if secrets.has_command(&name)? {
            invalid(
                "key_of_a_program",
                "key names one that comes from a program, and the key of a collector has to be stored",
            )
        } else {
            invalid("key_missing", "key names one that is not stored")
        });
    }
    Ok(Some(Key { name, header }))
}

/// Everything that would go now, and to whom.
fn packed(context: &Context<'_>, run_id: &str) -> Result<(Place, Parcel), KernelError> {
    let (app, ledger) = (context.app, &context.app.ledger);
    let place = place(app.home.root(), &app.trust.secrets)?;
    let run = runs::get(ledger, run_id)?;
    if run.contract.privacy.local_only && !place.is_here {
        let text = "this run stays on this computer";
        return Err(KernelError::new(-32001, "ERR_DENIED", text));
    }
    let found = spans::trace(ledger, run_id)?
        .into_iter()
        .map(|span| {
            let events = spans::events_of(ledger, &span.span_id)?;
            let count = events.and_then(|events| Some(events.as_array()?.len()));
            Ok((span, count.unwrap_or(0)))
        })
        .collect::<Result<Vec<_>, KernelError>>()?;
    let begun_ms = clock::utc_millis(&run.created_at).ok_or_else(KernelError::internal)?;
    let parcel = Parcel::of(&run, begun_ms, &found, &app.trust.redactor()?);
    Ok((place, parcel))
}

#[derive(Debug, Serialize, Deserialize)]
struct Look {
    run_id: String,
}

/// `trace.export_preview`: what `trace.export_run` would send now, byte for byte, and what it leaves out. Nothing is sent.
pub fn export_preview(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: Look = decode(params)?;
    let (place, parcel) = packed(context, &ask.run_id)?;
    let bodies: Vec<&str> = parcel
        .bodies
        .iter()
        .map(|(body, _)| body.as_str())
        .collect();
    Ok(json!({
        "run_id": ask.run_id,
        "host": place.host,
        "path": place.path,
        "key_name": place.key.as_ref().map(|key| key.name.as_str()),
        "key_header": place.key.as_ref().map(|key| key.header.name()),
        "spans": parcel.spans,
        "attributes": parcel.names,
        "spans_left_out": parcel.left_out.spans,
        "attributes_left_out": parcel.left_out.attributes,
        "events_left_out": parcel.left_out.events,
        "bodies": bodies,
        "sha256": parcel.sha256(&place.whole()),
    }))
}

#[derive(Debug, Serialize, Deserialize)]
struct Yes {
    run_id: String,
    /// The digest of what the owner has seen (`export_preview`).
    agreed_sha256: String,
}

/// `trace.export_run`: sends the spans of one run to the collector of the owner, once, when they are still what the owner has seen. The
/// intent is written first, so a kernel that dies in between never sends them again by itself (`crate::intents`).
pub fn export_run(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: Yes = decode(params)?;
    let app = context.app;
    let Some(command_id) = context.command_id.as_deref() else {
        return Err(KernelError::params(&ContractError::new(
            Code::SchemaRequired,
            "/command_id",
            "what goes out has an ID",
        )));
    };
    let key = command_key(context, EXPORT, params, command_id);
    if let Some(answer) = app.ledger.command_replay(&key, params)? {
        return Ok(answer);
    }
    let (place, parcel) = packed(context, &ask.run_id)?;
    if parcel.spans == 0 {
        return Err(missing("this run has no spans that could go"));
    }
    if parcel.sha256(&place.whole()) != ask.agreed_sha256 {
        let text = "what would go is not what was shown any more. Look at it again";
        return Err(KernelError::new(-32002, "ERR_STALE_EXPORT", text));
    }
    let secrets = &app.trust.secrets;
    let http = company::way_to(brand::COMMAND, &place.url, app.home.root(), secrets)?;
    let decision = json!({"run_id": ask.run_id, "host": place.host, "spans": parcel.spans});
    if let Begun::Replayed(answer) =
        app.ledger
            .command_begin(Space::Normal, &key, params, &decision)?
    {
        return Ok(answer);
    }
    fault::point("kernel.trace_export.after_intent");
    let until = Instant::now() + LONGEST;
    let sent = |key: Option<(&str, &[u8])>| {
        let to = (place.url.as_str(), key);
        send(&http, to, &parcel, until, context.is_gone)
    };
    let end = match &place.key {
        None => sent(None),
        // A key that went away since the look: nothing has left yet, and the answer says so.
        Some(Key { name, header }) => secrets
            .open_for(name)
            .and_then(|store| {
                collector_key(store.as_ref(), name, header, |header, value| {
                    sent(Some((header, value)))
                })
            })
            .unwrap_or(End::NO_KEY),
    };
    fault::point("kernel.trace_export.after_send");
    let status = end
        .status
        .map_or("none".to_owned(), |status| status.to_string());
    let reason = end
        .reason
        .map_or(String::new(), |reason| format!(" reason={reason}"));
    logs::line(
        &app.home,
        &format!(
            "{EXPORT} run={} host={} spans={} taken={} outcome={} status={status}{reason}",
            ask.run_id, place.host, parcel.spans, end.taken, end.outcome
        ),
    );
    let answer = json!({
        "run_id": ask.run_id,
        "host": place.host,
        "spans": parcel.spans,
        "taken": end.taken,
        "outcome": end.outcome,
        "http_status": end.status,
        "reason": end.reason,
        "rejected": end.rejected,
    });
    // It has gone already, so the owner hears what became of it also when that cannot be written down. The intent then stays open, and
    // the next start asks somebody to look.
    if let Err(error) = app.ledger.command_finish(&key, &answer) {
        let text = format!("{EXPORT} could not be written down: {}", error.code());
        logs::line(&app.home, &text);
    }
    Ok(answer)
}

/// An address of the owner, and the header with its key.
type To<'a> = (&'a str, Option<(&'a str, &'a [u8])>);

/// What became of an export: of all its requests when each was taken, and else of the first that was not.
struct End {
    outcome: &'static str,
    status: Option<u16>,
    reason: Option<&'static str>,
    taken: usize,
    rejected: usize,
}

impl End {
    const NO_KEY: Self = Self {
        outcome: "refused",
        status: None,
        reason: Some("key"),
        taken: 0,
        rejected: 0,
    };
}

/// One request after the other and one try for each, and after `until` none begins any more. `refused` is said only when
/// nothing was sent or the collector said no.
fn send(
    http: &Http,
    to: To<'_>,
    parcel: &Parcel,
    until: Instant,
    is_gone: &dyn Fn() -> bool,
) -> End {
    let mut end = End {
        outcome: "taken",
        status: None,
        reason: None,
        taken: 0,
        rejected: 0,
    };
    for (body, spans) in &parcel.bodies {
        let left = until.saturating_duration_since(Instant::now());
        let (outcome, status, reason) = match post(http, to, body, left, is_gone) {
            Posted::NotSent(why) => ("refused", None, Some(why)),
            Posted::Unknown(status, why) => ("unknown", status, Some(why)),
            Posted::Answered(status @ 200..=299, answer) => match otlp::rejected(&answer) {
                Some(rejected) => {
                    // More than were sent is a mistake of the collector.
                    let rejected = rejected.min(*spans);
                    end.taken += spans - rejected;
                    end.rejected += rejected;
                    ("taken", Some(status), None)
                }
                None => ("unknown", Some(status), Some("not_otlp")),
            },
            Posted::Answered(status @ 300..=399, _) => ("refused", Some(status), Some("redirect")),
            // Somebody in between gave up. What the collector behind has taken by then nobody says. The numbers above 511 are in no standard,
            // and those who stand before a server use them for this.
            Posted::Answered(status @ (502 | 504 | 512..=599), _) => {
                ("unknown", Some(status), Some("gateway"))
            }
            Posted::Answered(status @ 400..=599, _) => ("refused", Some(status), Some("status")),
            // Neither a yes nor a no.
            Posted::Answered(status, _) => ("unknown", Some(status), Some("not_otlp")),
        };
        (end.outcome, end.status, end.reason) = (outcome, status, reason);
        if outcome != "taken" {
            break;
        }
    }
    end
}

/// Sends on a thread of its own, and stops when nobody waits for it any more.
fn post(
    http: &Http,
    (url, key): To<'_>,
    body: &str,
    left: Duration,
    is_gone: &dyn Fn() -> bool,
) -> Posted {
    if left.is_zero() {
        return Posted::NotSent("timed_out");
    }
    if is_gone() {
        return Posted::NotSent("stopped");
    }
    thread::scope(|scope| {
        let (say, heard) = channel();
        scope.spawn(move || say.send(http.post(url, key, body, left)));
        loop {
            match heard.recv_timeout(LOOK) {
                Ok(posted) => return posted,
                Err(RecvTimeoutError::Timeout) if is_gone() => http.cord().pull(),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Posted::Unknown(None, "broke_off"),
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn when_the_time_of_an_export_is_over_no_other_request_goes() {
        let parcel = Parcel {
            bodies: vec![("{}".to_owned(), 1)],
            ..Parcel::default()
        };
        let http = Http::with_roots("a-test", &[]);
        let url = "http://127.0.0.1:9/v1/traces";
        let end = send(&http, (url, None), &parcel, Instant::now(), &|| false);
        assert_eq!(
            (end.outcome, end.reason, end.taken),
            ("refused", Some("timed_out"), 0)
        );
    }
}
