//! One connection's protocol state: the handshake, then the calls (decision 0002, "Socket protocol").
//! A session answers one line at a time and never touches the socket itself.

use crate::answer;
use crate::app::App;
use crate::envelope::{failure, id_of, notification, success};
use crate::errors::KernelError;
use crate::methods::{self, Context, Handler};
use crate::reply::{self, Reply};
use crate::table::{self, Repeat, Scope, State, Who};
use crate::tokens::{RunClaims, TokenError};
use crate::workers::Presence;
use harness_ledger::{devices, runs};
use harness_protocol::canonical::canonical_sha256;
use harness_protocol::contracts_generated::rpc_generated::Handshake;
use harness_protocol::decode::decode;
use harness_protocol::error::{Code, ContractError};
use harness_protocol::version::{ProtocolVersion, negotiate};
use harness_protocol::{parse_strict, validate};
use serde_json::{Value, json};
use std::sync::Arc;

/// The largest line in either direction (decision 0002): 4 MiB.
pub const MAX_LINE: usize = 4 << 20;

/// The longest principal that a command key holds. A run ID may have as many bytes, so the name of its worker may be too long.
const MAX_PRINCIPAL: usize = 128;

/// Who is calling, as the token of the handshake says. A caller without a token is `Anonymous`. A worker
/// carries the claims of its run token: the run, the project and the lease epoch it was made for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Principal {
    Anonymous,
    Owner,
    System,
    Worker(RunClaims),
    /// A paired device, by the ID that its token belongs to.
    Device(String),
}

impl Principal {
    /// The kind that the method table uses.
    pub fn who(&self) -> Who {
        match self {
            Self::Anonymous => Who::Anonymous,
            Self::Owner => Who::Owner,
            Self::System => Who::System,
            Self::Worker(_) => Who::Worker,
            Self::Device(_) => Who::Device,
        }
    }

    /// The kind as a caller names it in `caller.principal.kind`.
    pub fn kind(&self) -> &'static str {
        self.who().name()
    }

    /// The principal as the ledger stores it in a command key. It is decided here, never by a caller.
    pub fn ledger_name(&self) -> String {
        match self {
            // The commands of one lease are not those of the next: a new worker that uses the same IDs again must never
            // get the stored answer "dispatched" for an effect that the lost worker may have sent.
            Self::Worker(claims) => {
                let name = format!("worker:{}:{}", claims.run_id, claims.lease_epoch);
                if name.len() <= MAX_PRINCIPAL {
                    return name;
                }
                let run = canonical_sha256(&json!(claims.run_id));
                format!("worker-sha256:{run}:{}", claims.lease_epoch)
            }
            Self::Device(device_id) => format!("device:{device_id}"),
            other => other.kind().to_owned(),
        }
    }

    /// The grant that a caller of this kind has. The pairing is the grant of a device.
    fn grant(&self) -> Option<&str> {
        match self {
            Self::Device(device_id) => Some(device_id),
            _ => None,
        }
    }
}

/// The claims that a caller makes about itself (`caller`, decision 0002). The token decides; a claim that
/// differs from it is refused with `ERR_DENIED`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Claims {
    pub kind: Option<String>,
    pub run_id: Option<String>,
    pub project_id: Option<String>,
    pub grant_id: Option<String>,
}

impl Claims {
    /// The claims of a request envelope. A request without `caller` makes no claims.
    pub fn of(envelope: &Value) -> Self {
        let caller = envelope.get("caller");
        let text = |key: &str| {
            caller
                .and_then(|c| c.get(key))
                .and_then(Value::as_str)
                .map(str::to_owned)
        };
        Self {
            kind: caller
                .and_then(|c| c.get("principal"))
                .and_then(|p| p.get("kind"))
                .and_then(Value::as_str)
                .map(str::to_owned),
            run_id: text("run_id"),
            project_id: text("project_id"),
            grant_id: text("grant_id"),
        }
    }
}

/// A `run.events` subscription of one connection: the run, and the last sequence number that was sent.
struct Subscription {
    run_id: String,
    cursor: i64,
}

/// The most events that one pump sends. The rest follow on the next tick, so a busy run cannot starve the
/// other calls of the connection.
const PUMP_PAGE: u32 = 100;

/// How far a subscriber may fall behind the committed mark before it is sent `run.reset` instead of the events.
pub const MAX_BEHIND: i64 = 1000;

/// The protocol state of one connection.
pub struct Session {
    app: Arc<App>,
    /// Locks belong to this number, and end with it.
    connection: u64,
    principal: Option<Principal>,
    subscription: Option<Subscription>,
    /// The sign of life of the worker that this connection speaks for.
    presence: Option<Presence>,
    /// Whether the client is gone. Whoever has the socket says it.
    is_gone: IsGone,
}

/// Answers at once, and as often as somebody asks.
pub type IsGone = Box<dyn Fn() -> bool + Send>;

impl Drop for Session {
    fn drop(&mut self) {
        self.app.guards.release_all(self.connection);
        // Its row stays, so the model has no level until another measurement has a result.
        self.app.exams.leave(self.connection);
    }
}

impl Session {
    pub fn new(app: Arc<App>) -> Self {
        Self {
            connection: app.guards.connection(),
            app,
            principal: None,
            subscription: None,
            presence: None,
            is_gone: Box::new(|| false),
        }
    }

    /// A call that waits asks this again and again, because nobody reads from the connection while it waits.
    pub fn ask_whether_gone(&mut self, is_gone: IsGone) {
        self.is_gone = is_gone;
    }

    /// True after a successful handshake.
    pub fn is_ready(&self) -> bool {
        self.principal.is_some()
    }

    /// Whether a measurement of a model goes on. It ends with its connection, and a slow model can work long on one exercise.
    pub fn holds_an_exam(&self) -> bool {
        self.app.exams.is_held_by(self.connection)
    }

    /// True when this connection is a subscriber of `run.events` with `follow: true`.
    pub fn is_subscribed(&self) -> bool {
        self.subscription.is_some()
    }

    /// The notifications that are due on this connection. A subscriber gets the committed events of its run
    /// after its cursor, in order, and each row once: the rows are read from the durable ledger, so an event
    /// committed between the answer and the next read is not lost (the ledger is the buffer). The cursor moves
    /// only past what was sent.
    ///
    /// A subscriber that has a gap behind its cursor, or that is more than [`MAX_BEHIND`] events behind the
    /// committed mark, is sent `run.reset` instead: the committed mark, and the run record of the same commit
    /// as a snapshot. It then continues from that mark. A worker whose lease has moved on is refused with
    /// `ERR_STALE_LEASE`, and the caller closes the connection.
    ///
    /// A notification that no line can hold is kept as a blob, and the caller is told where, as for an answer.
    pub fn pump(&mut self) -> Result<Vec<Value>, KernelError> {
        let Some(principal) = self.principal.clone() else {
            return Ok(Vec::new());
        };
        check_token(&self.app, &principal)?;
        self.check_lease_first(&principal)?;
        let notes = self.due()?;
        for note in &notes {
            if let Some(error) = reply::too_large(&self.app, note, &project_of(&principal)) {
                return Err(error);
            }
        }
        Ok(notes)
    }

    /// The notifications of the subscription.
    fn due(&mut self) -> Result<Vec<Value>, KernelError> {
        let Some(subscription) = self.subscription.as_mut() else {
            return Ok(Vec::new());
        };
        let feed = runs::feed(
            &self.app.ledger,
            &subscription.run_id,
            subscription.cursor,
            PUMP_PAGE,
        )
        .map_err(KernelError::from)?;
        let head = feed.record.last_seq;
        if !feed.contiguous || head - subscription.cursor > MAX_BEHIND {
            subscription.cursor = head;
            let snapshot =
                serde_json::to_value(&feed.record).map_err(|_| KernelError::internal())?;
            let snapshot = answer::notification("run.reset", "Run", snapshot)?;
            return Ok(vec![notification(
                "run.reset",
                json!({
                    "run_id": subscription.run_id,
                    "cursor": head,
                    "snapshot": snapshot,
                }),
            )]);
        }
        let mut sent = Vec::new();
        for event in feed.events {
            subscription.cursor = event.run_seq;
            let value = serde_json::to_value(&event).map_err(|_| KernelError::internal())?;
            let value = answer::notification("run.event", "RunEvent", value)?;
            sent.push(notification("run.event", value));
        }
        // A run that has ended writes no more events. Its subscription ends with the last one, so the connection
        // sends nothing more for the run (no keepalive either). The state tells it, because a run that goes on may
        // have an `error` event too.
        if runs::is_terminal(feed.record.state) && subscription.cursor >= head {
            self.subscription = None;
        }
        Ok(sent)
    }

    /// Answers one line. Every line gets exactly one answer, or the connection ends.
    pub fn handle(&mut self, bytes: &[u8]) -> Reply {
        let Ok(text) = std::str::from_utf8(bytes) else {
            let error = KernelError::new(-32700, "ERR_JSON_SYNTAX", "the line is not UTF-8");
            return Reply {
                message: failure(None, &error),
                close: false,
            };
        };
        let value = match parse_strict(text, MAX_LINE) {
            Ok(value) => value,
            Err(error) => {
                return Reply {
                    message: failure(None, &KernelError::parse(&error)),
                    close: false,
                };
            }
        };
        if let Err(error) = validate("RpcRequest", &value) {
            return Reply {
                message: failure(id_of(&value), &KernelError::envelope(&error)),
                close: false,
            };
        }
        let id = value
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let method = value
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let params = value.get("params").cloned().unwrap_or_else(|| json!({}));
        match self.principal.clone() {
            None if method == "kernel.handshake" => self.handshake(&id, &params),
            None => Reply {
                message: failure(
                    Some(&id),
                    &KernelError::unauthenticated("the first message must be kernel.handshake"),
                ),
                close: true,
            },
            Some(principal) => {
                let claims = Claims::of(&value);
                let project = project_of(&principal);
                let reply = self.call(&id, &method, &params, &claims, principal);
                reply::bounded(&self.app, &id, reply, &project)
            }
        }
    }

    fn handshake(&mut self, id: &str, params: &Value) -> Reply {
        let request: Handshake = match decode(params) {
            Ok(request) => request,
            Err(error) => {
                return Reply {
                    message: failure(Some(id), &KernelError::params(&error)),
                    close: true,
                };
            }
        };
        let (Ok(major), Ok(minor)) = (
            u32::try_from(request.protocol.major),
            u32::try_from(request.protocol.minor),
        ) else {
            return Reply {
                message: failure(
                    Some(id),
                    &KernelError::new(
                        -32602,
                        "ERR_SCHEMA_RANGE",
                        "the protocol version is out of range",
                    ),
                ),
                close: true,
            };
        };
        let client = ProtocolVersion { major, minor };
        let server = harness_protocol::version::PROTOCOL_VERSION;
        if let Err(error) = negotiate(client, server) {
            return Reply {
                message: failure(Some(id), &KernelError::envelope(&error)),
                close: true,
            };
        }
        let principal = match request.session_token.as_deref() {
            None => Principal::Anonymous,
            Some(token) => match self.resolve_token(token) {
                Ok(principal) => principal,
                Err(message) => {
                    return Reply {
                        message: failure(Some(id), &KernelError::unauthenticated(message)),
                        close: true,
                    };
                }
            },
        };
        if let Principal::Worker(claims) = &principal {
            self.presence = Some(Presence::new(&self.app, &claims.run_id, claims.lease_epoch));
        }
        self.principal = Some(principal);
        Reply {
            message: success(id, self.handshake_reply()),
            close: false,
        }
    }

    /// The principal of a presented token: the owner or system file, a run token of this start, or the token of a paired device.
    fn resolve_token(&self, token: &str) -> Result<Principal, &'static str> {
        if let Some(principal) = self.app.tokens.resolve(token) {
            return Ok(principal);
        }
        match self.app.runs.verify(token, ledger_now(&self.app)) {
            Ok(claims) => Ok(Principal::Worker(claims)),
            Err(TokenError::Expired) => Err("the token has expired"),
            Err(TokenError::Malformed | TokenError::BadMac) => self
                .app
                .trust
                .devices
                .verify(token)
                .map(|device| Principal::Device(device.device_id.0))
                .map_err(|_| "the token is not known to this kernel"),
        }
    }

    fn handshake_reply(&self) -> Value {
        json!({
            "protocol": {
                "major": harness_protocol::version::PROTOCOL_VERSION.major,
                "minor": harness_protocol::version::PROTOCOL_VERSION.minor,
            },
            "server_version": env!("CARGO_PKG_VERSION"),
            "capabilities": table::offered_namespaces(),
            "instance_id": self.app.instance_id,
        })
    }

    fn call(
        &mut self,
        id: &str,
        method: &str,
        params: &Value,
        claims: &Claims,
        principal: Principal,
    ) -> Reply {
        if let Err(error) = check_token(&self.app, &principal) {
            return Reply {
                message: failure(Some(id), &error),
                close: true,
            };
        }
        // The command ID of a write is taken out first, so that the shape of the method checks the request alone.
        let checked = self.check_lease_first(&principal).and_then(|()| {
            let (command_id, request) = split_command(method, params)?;
            let handler = self.check(method, &request, claims, &principal)?;
            Ok((handler, command_id, request))
        });
        let message = match checked {
            Err(error) => failure(Some(id), &error),
            Ok((handler, command_id, request)) => {
                let context = Context {
                    app: &self.app,
                    principal: &principal,
                    caller: claims,
                    command_id,
                    connection: self.connection,
                    is_gone: &self.is_gone,
                };
                match handler(&context, &request) {
                    Ok(value) => match answer::answer(method, value) {
                        Ok(value) => {
                            self.subscribe_if_asked(method, params, &value);
                            success(id, value)
                        }
                        Err(error) => failure(Some(id), &error),
                    },
                    Err(error) => failure(Some(id), &error),
                }
            }
        };
        Reply {
            message,
            close: false,
        }
    }

    /// A `run.events` call with `follow: true` makes the connection a subscriber from the last sequence number
    /// that the answer names. A later call replaces the subscription. The subscription of a run that has ended goes
    /// at the next pump, which knows the state of the run.
    fn subscribe_if_asked(&mut self, method: &str, params: &Value, answer: &Value) {
        if method != "run.events" || params.get("follow") != Some(&Value::Bool(true)) {
            return;
        }
        let run_id = answer.get("run_id").and_then(Value::as_str);
        let cursor = answer.get("last_seq").and_then(Value::as_i64);
        if let (Some(run_id), Some(cursor)) = (run_id, cursor) {
            self.subscription = Some(Subscription {
                run_id: run_id.to_owned(),
                cursor,
            });
        }
    }

    /// The checks before any parameter is used, in this order: the method is registered; the kind of the
    /// caller may use it; the caller's claims agree with its token; for a run method, the run is the one
    /// the token names (for a worker), its project agrees and its lease epoch is current. A refused call
    /// has no side effect.
    fn check(
        &self,
        method: &str,
        params: &Value,
        claims: &Claims,
        principal: &Principal,
    ) -> Result<Handler, KernelError> {
        let spec = table::find(method).ok_or_else(KernelError::unknown_method)?;
        let handler = match (spec.state, methods::handler(method)) {
            (State::Registered, Some(handler)) => handler,
            _ => return Err(KernelError::unknown_method()),
        };
        if !spec.who.contains(&principal.who()) {
            return Err(if *principal == Principal::Anonymous {
                KernelError::unauthenticated("this method needs a token")
            } else {
                KernelError::denied()
            });
        }
        if claims
            .kind
            .as_deref()
            .is_some_and(|kind| kind != principal.kind())
        {
            return Err(KernelError::denied());
        }
        if claims
            .grant_id
            .as_deref()
            .is_some_and(|grant| Some(grant) != principal.grant())
        {
            return Err(KernelError::denied());
        }
        if spec.scope == Scope::Run {
            self.check_run(params, claims, principal)?;
        }
        Ok(handler)
    }

    /// A worker's token is refused first, for every method, once its run has moved to a later lease epoch
    /// (decision 0002). This runs before the method's permission check, so a stale token gets the same answer
    /// from every method.
    fn check_lease_first(&self, principal: &Principal) -> Result<(), KernelError> {
        let Principal::Worker(token) = principal else {
            return Ok(());
        };
        let record = runs::get(&self.app.ledger, &token.run_id).map_err(KernelError::from)?;
        if record.lease_epoch != token.lease_epoch {
            return Err(KernelError::stale_lease());
        }
        Ok(())
    }

    /// The run of a run method: a worker may touch only its own run, in its own project, at its lease epoch.
    /// Every caller's run and project claims must agree with the run.
    fn check_run(
        &self,
        params: &Value,
        claims: &Claims,
        principal: &Principal,
    ) -> Result<(), KernelError> {
        let run_id = params.get("run_id").and_then(Value::as_str);
        if let Principal::Worker(token) = principal
            && run_id != Some(token.run_id.as_str())
        {
            return Err(KernelError::denied());
        }
        let Some(run_id) = run_id else {
            return Ok(());
        };
        if claims
            .run_id
            .as_deref()
            .is_some_and(|claimed| claimed != run_id)
        {
            return Err(KernelError::denied());
        }
        // Without a claim or a worker token there is nothing to compare, so the handler checks the
        // parameters first and reports a missing run after them.
        let worker = matches!(principal, Principal::Worker(_));
        if !worker && claims.project_id.is_none() {
            return Ok(());
        }
        let record = runs::get(&self.app.ledger, run_id).map_err(KernelError::from)?;
        let project = record
            .project_id
            .clone()
            .unwrap_or_else(|| HOME_PROJECT.to_owned());
        if claims
            .project_id
            .as_deref()
            .is_some_and(|claimed| claimed != project)
        {
            return Err(KernelError::denied());
        }
        if let Principal::Worker(token) = principal {
            if project != token.project_id {
                return Err(KernelError::denied());
            }
            if record.lease_epoch != token.lease_epoch {
                return Err(KernelError::stale_lease());
            }
        }
        Ok(())
    }
}

pub use harness_ledger::runs::HOME_PROJECT;

pub fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX)
        })
}

/// The current time in unix seconds, on the clock of the ledger, so that a debug build can move it (`HARNESS_CLOCK`). Tokens and
/// the renewal of a run are judged by this clock.
pub fn ledger_now(app: &App) -> i64 {
    app.ledger.now_ms().div_euclid(1000)
}

/// The project that a call is charged to: the project of a run token, else the reserved `home` project.
fn project_of(principal: &Principal) -> String {
    match principal {
        Principal::Worker(claims) => claims.project_id.clone(),
        _ => HOME_PROJECT.to_owned(),
    }
}

/// Refuses a worker whose token has expired and a device that was removed, for a call and for what a subscriber is sent.
fn check_token(app: &App, principal: &Principal) -> Result<(), KernelError> {
    match principal {
        Principal::Worker(run) if ledger_now(app) >= run.expires_at => {
            Err(KernelError::unauthenticated("the token has expired"))
        }
        Principal::Device(device_id) => match devices::get(&app.ledger, device_id) {
            Ok(device) if device.revoked_at_utc.is_none() => Ok(()),
            Ok(_) => Err(KernelError::unauthenticated("this device was removed")),
            Err(error) => Err(error.into()),
        },
        _ => Ok(()),
    }
}

/// The optional `command_id` of a writing method, taken out of its parameters (decision 0002, "Repeats"). A read has
/// none, so a `command_id` in a read is a parameter that the method does not have. The ID is checked as an `Id`.
fn split_command(method: &str, params: &Value) -> Result<(Option<String>, Value), KernelError> {
    let writes = matches!(
        table::find(method).map(|spec| spec.repeat),
        Some(Repeat::CommandId | Repeat::SameKey(_))
    );
    let Some(object) = params.as_object() else {
        return Ok((None, params.clone()));
    };
    if !writes || !object.contains_key("command_id") {
        return Ok((None, params.clone()));
    }
    let mut request = object.clone();
    let value = request.remove("command_id").unwrap_or(Value::Null);
    let text = value
        .as_str()
        .filter(|text| !text.is_empty() && validate("Id", &value).is_ok())
        .ok_or_else(|| {
            KernelError::params(&ContractError::new(
                Code::SchemaType,
                "/command_id",
                "command_id must be an ID",
            ))
        })?;
    Ok((Some(text.to_owned()), Value::Object(request)))
}
