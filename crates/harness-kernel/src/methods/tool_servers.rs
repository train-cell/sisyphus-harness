//! `mcp.*`: the sign-in of the owner at a server of tools, and the messages of a run to such a server (plan M8.2, Appendix B "Brokered use").
//! The tokens go in and never come out: a run names the server and its address, and the kernel sends the message with the token. In the same way
//! it adds a stored key that the owner has named for a server in `config/mcp.json`.

use super::provider::{lease, read_flight, store_with};
use super::trust::{Judge, open_run};
use super::{Context, decode, guarded::once};
use crate::errors::KernelError;
use crate::provider::transport::Http;
use crate::provider::{Flights, company};
use crate::secret_place::SecretPlace;
use crate::server_file::{AddressKey, NamedKey, key_for};
use harness_protocol::brand;
use harness_trust::rules::Verdict;
use harness_trust::secrets::broker::{
    Event, NewSignIn, Sealed, ServerRequest, SignedIn, Transport, Way, is_server_name,
    send_with_key,
};
use harness_trust::secrets::{SecretStatus, SecretStore};
use harness_trust::{Code, TrustError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;

/// Only an address on this computer begins like this. The door takes no other one without encryption.
const OPEN: &str = "http://";

fn denied(why: &str) -> KernelError {
    KernelError::new(-32001, "ERR_DENIED", why)
}

/// `mcp.sign_in`: the owner has signed in at a server, and their program hands the tokens over. No other method takes one and none gives one.
pub fn sign_in(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    // Its own decoder: the words of an error of JSON could have a token in them.
    let given: NewSignIn = serde_json::from_value(params.clone())
        .map_err(|_| denied("this is no sign-in: a member is missing or is of another form"))?;
    let now_ms = context.app.ledger.now_ms();
    let _one_at_a_time = context.app.trust.one_act();
    let at = context.app.trust.secrets.sign_in(given, now_ms)?;
    Ok(json!(at))
}

#[derive(Serialize, Deserialize)]
struct SignOut {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    command_id: Option<String>,
    server: String,
    resource: String,
}

/// `mcp.sign_out`: forgets the tokens. The place that gave them still knows them.
pub fn sign_out(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let wish: SignOut = decode(params)?;
    once(
        context,
        "mcp.sign_out",
        params,
        || Ok(json!({})),
        || {
            let secrets = &context.app.trust.secrets;
            let was_signed_in = secrets.sign_out(&wish.server, &wish.resource)?;
            Ok(json!({"server": wish.server, "was_signed_in": was_signed_in}))
        },
    )
}

/// `mcp.sign_ins`: where the owner has signed in, and nothing of a token.
pub fn sign_ins(context: &Context<'_>, _params: &Value) -> Result<Value, KernelError> {
    let servers: Vec<SignedIn> = context.app.trust.secrets.sign_ins()?;
    Ok(json!({"servers": servers}))
}

#[derive(Serialize, Deserialize)]
struct Message {
    run_id: String,
    server: String,
    /// The whole address of the server, as the owner has signed in there.
    resource: String,
    way: String,
    #[serde(default)]
    headers: Vec<Header>,
    #[serde(default)]
    body: String,
    /// The key about which the person was asked. Without it the message goes with a sign-in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key: Option<NamedKey>,
}

#[derive(Serialize, Deserialize)]
struct Header {
    name: String,
    value: String,
}

/// The place that renews a token can be on the internet although the server is here, and the other way round. So each address has its own way.
struct Ways<'a> {
    server: &'a Http,
    resource: &'a str,
    home: &'a Path,
    secrets: &'a SecretPlace,
}

impl Transport for Ways<'_> {
    fn send(
        &self,
        request: &Sealed<'_>,
        answer: &mut dyn FnMut(Event<'_>) -> Result<(), TrustError>,
    ) -> Result<(), TrustError> {
        if request.url() == self.resource {
            return self.server.send(request, answer);
        }
        company::way_to(brand::COMMAND, request.url(), self.home, self.secrets)
            .map_err(|error| TrustError::new(Code::Internal, error.message))?
            .send(request, answer)
    }
}

/// The host and the port of an address, as the rules are asked about them. An address without a port has that of its kind.
fn target_of(address: &str) -> String {
    let rest = address.split_once("://").map_or(address, |(_, rest)| rest);
    let host = rest.split('/').next().unwrap_or_default();
    // The colons in brackets are those of a number.
    let has_port = host.rsplit(']').next().is_some_and(|end| end.contains(':'));
    if has_port || !address.starts_with(OPEN) {
        return host.to_owned();
    }
    format!("{host}:80")
}

/// The key that goes with the messages of this run to a server, and the store that has it. Nothing was sent yet when there is none.
fn keyed(
    context: &Context<'_>,
    judge: &Judge,
    at: (&str, &str),
    asked: &NamedKey,
) -> Result<(AddressKey, Arc<dyn SecretStore>), KernelError> {
    let key = key_for(context.app.home.root(), at, asked)?;
    let secrets = &context.app.trust.secrets;
    let is_there = secrets.open_for(&key.name)?.status(&key.name)? == SecretStatus::Present
        || secrets.has_command(&key.name)?;
    if !is_there {
        let why = format!("the key {} is not stored", key.name.as_str());
        return Err(TrustError::new(Code::SecretMissing, why).into());
    }
    let store = store_with(context, &judge.run, &key.name)?;
    Ok((key, store))
}

/// `mcp.open_request`: one message of a run to a server at which the owner has signed in, or for which they have named a key. The answer waits
/// for `mcp.read_answer`.
pub fn open_request(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let lease = lease(context)?;
    let wish: Message = decode(params)?;
    let judge = Judge::of(context, &lease.run_id)?;
    open_run(&judge.run)?;
    context
        .app
        .guards
        .allow_command(&context.app.ledger, &lease.run_id)?;
    // The run has written this name, and the log of the kernel has it in a line.
    if !is_server_name(&wish.server) {
        return Err(denied("the server has no plain name"));
    }
    // The rules can say no to a host, and the contract to every server of tools. Where they would ask a person, the program of the run has asked
    // before it connected, as it does for a server without a sign-in.
    let is_here = wish.resource.starts_with(OPEN);
    let request = json!({
        "permission": "network_connect", "tool_class": "mcp", "target": target_of(&wish.resource)
    });
    let decision = judge.engine.check_value(&request);
    if decision.verdict == Verdict::Deny {
        decision.into_result()?;
    }
    let stays_here = judge.run.contract.privacy.local_only;
    if stays_here && !is_here {
        return Err(denied("nothing of this run leaves this computer"));
    }
    let way = match wish.way.as_str() {
        "GET" => Way::Get,
        "POST" => Way::Post,
        "DELETE" => Way::Delete,
        _ => return Err(denied("a message goes with GET, POST or DELETE")),
    };
    let key = match &wish.key {
        None => None,
        Some(asked) => Some(keyed(
            context,
            &judge,
            (&wish.server, &wish.resource),
            asked,
        )?),
    };
    let request = ServerRequest {
        server: wish.server,
        resource: wish.resource,
        way,
        headers: wish
            .headers
            .into_iter()
            .map(|header| (header.name, header.value))
            .collect(),
        body: wish.body,
        stays_here,
    };
    let app = context.app;
    let secrets = &app.trust.secrets;
    let http = company::way_to(brand::COMMAND, &request.resource, app.home.root(), secrets)?;
    let whose = (lease.run_id.as_str(), lease.lease_epoch);
    let label = request.server.clone();
    let own = Arc::clone(app);
    let id = Flights::begin_message(app, whose, &label, http, move |http, show| {
        if let Some((AddressKey { name, header }, store)) = &key {
            return send_with_key(store.as_ref(), &request, (name, header), http, show);
        }
        let now_ms = own.ledger.now_ms();
        let ways = Ways {
            server: http,
            resource: &request.resource,
            home: own.home.root(),
            secrets: &own.trust.secrets,
        };
        own.trust
            .secrets
            .send_message(&request, &ways, now_ms, show)
    })?;
    Ok(json!({"request_id": id}))
}

/// `mcp.read_answer`: the next part of an answer, as `provider.read_answer` gives it.
pub fn read_answer(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let mut answer = read_flight(context, &context.app.messages, params)?;
    // A message to a server has no price.
    if let Some(members) = answer.as_object_mut() {
        members.remove("most_micro_usd");
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::target_of;

    #[test]
    fn the_rules_are_asked_about_the_host_and_the_port_that_are_reached() {
        for (address, target) in [
            ("https://mcp.example.com/v1/mcp", "mcp.example.com"),
            ("https://mcp.example.com:8443", "mcp.example.com:8443"),
            ("http://127.0.0.1/mcp", "127.0.0.1:80"),
            ("http://127.0.0.1:8123/mcp", "127.0.0.1:8123"),
            ("http://[::1]/mcp", "[::1]:80"),
            ("http://[::1]:8123/mcp", "[::1]:8123"),
        ] {
            assert_eq!(target_of(address), target);
        }
    }
}
