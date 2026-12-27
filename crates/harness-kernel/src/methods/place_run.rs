//! `trust.run_place` (D71): a command in a container or on another computer. It takes the same steps as a command in the sandbox
//! (`trust_run::through`), and what is different stands here: the owner has stored the place, a person says yes to every single command, and
//! only a run that a person leads can ask at all.

use super::Context;
use super::decode;
use super::place_list::{key_of, named};
use super::trust::{Command, SHOWN, WALL_MS, as_it_fits, value_of, visible, wrong};
use super::trust_run::{Judged, Ready, RunAsk, judged, through};
use crate::containers;
use crate::errors::KernelError;
use crate::fault;
use crate::guards::Entry;
use harness_ledger::{flags, runs};
use harness_protocol::contracts_generated::eval_generated::{ApprovalKind, ApprovalScope};
use harness_protocol::contracts_generated::place_generated::{
    Place, PlaceAccess, PlaceContainer, PlaceRemote,
};
use harness_protocol::contracts_generated::run_generated::ToolClass;
use harness_protocol::error::Code;
use harness_trust::TrustError;
use harness_trust::approvals::Action;
use harness_trust::permission::{CommandLine, Request};
use harness_trust::place::{check_argv, check_folder, name_of};
use harness_trust::sandbox::{
    Asked, AskedRemote, End, Outcome, PreparedContainer, PreparedRemote, SandboxSpec, Stop,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

const METHOD: &str = "trust.run_place";
/// So long the answer waits until a container is gone. After that it says that nobody knows.
const GONE: Duration = Duration::from_secs(45);

#[derive(Debug, Serialize, Deserialize)]
struct PlaceAsk {
    run_id: String,
    lease_epoch: i64,
    place: String,
    argv: Vec<String>,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    wall_ms: Option<u64>,
    #[serde(default)]
    approval_id: Option<String>,
}

/// The permission that a command for this place needs.
pub(super) fn permission_of(place: &Place) -> &'static str {
    match place {
        Place::Container(_) => "container_run",
        Place::Remote(_) => "remote_shell",
    }
}

/// The switch of the owner for this kind of place. It is off until they turn it on, and it is the same for every model.
fn switch_of(place: &Place) -> &'static str {
    match place {
        Place::Container(_) => "backend.docker",
        Place::Remote(_) => "backend.ssh",
    }
}

fn wish(permission: &str, name: &str, argv: &[String], folder: Option<&str>) -> Value {
    json!({
        "permission": permission,
        "tool_class": "shell",
        "target": name,
        "command": {"argv": argv},
        "folder": folder.unwrap_or("."),
    })
}

/// The place that a wish names, or nothing when it is no wish for one. The wish gets the one form that a question and a run both have, so that
/// a yes to the one is a yes to the other, and everything that is wrong with it is said here.
pub(super) fn place_of(
    context: &Context<'_>,
    command: &mut Command,
) -> Result<Option<Place>, KernelError> {
    let request = Request::parse(&command.request)?;
    let permission = value_of(&request.permission)?;
    let permission = permission.as_str().unwrap_or_default();
    if !["container_run", "remote_shell"].contains(&permission) {
        return Ok(None);
    }
    let Some(CommandLine::Argv(argv)) = &request.command else {
        let text = "a command for another place is a program with its words";
        return Err(KernelError::contract_rule("/request/command", text));
    };
    let app = context.app;
    let place = named(
        app.home.root(),
        request.target.as_deref().unwrap_or_default(),
    )?;
    if permission_of(&place) != permission {
        let text = "the place is of another kind";
        return Err(KernelError::contract_rule("/request/permission", text));
    }
    let switch = switch_of(&place);
    if !flags::enabled(&app.ledger, switch, flags::ANY_MODEL)? {
        let text = format!("the owner has not switched this kind of place on ({switch})");
        return Err(KernelError::new(-32001, "ERR_DENIED", text));
    }
    if request.tool_class != ToolClass::Shell {
        let text = "a command for another place comes from a tool of the class \"shell\"";
        return Err(KernelError::contract_rule("/request/tool_class", text));
    }
    if command.background {
        let text = "a job runs in the sandbox and in no other place";
        return Err(KernelError::contract_rule("/background", text));
    }
    check_argv(argv).map_err(TrustError::from)?;
    let folder = request.folder.as_deref().unwrap_or(".");
    check_folder(folder).map_err(TrustError::from)?;
    let minutes = match &place {
        Place::Container(container) => container.minutes,
        Place::Remote(remote) => remote.minutes,
    };
    let longest = u64::try_from(minutes).unwrap_or(1) * 60_000;
    let wall_ms = command.wall_ms.unwrap_or(WALL_MS.min(longest));
    if !(1..=longest).contains(&wall_ms) {
        let text = format!("a command has at most {minutes} minutes in this place");
        return Err(wrong(Code::SchemaRange, "/wall_ms", &text));
    }
    // A plan, a trial, a job of the clock and a helper have nobody who has asked for this very thing.
    if !runs::is_led_by_a_person(&app.ledger, &command.run_id)? {
        let text = "only a run that a person leads has a way to another place";
        return Err(KernelError::new(-32001, "ERR_DENIED", text));
    }
    command.request = wish(permission, &name_of(&place).0, argv, Some(folder));
    command.wall_ms = Some(wall_ms);
    Ok(Some(place))
}

/// Binds the whole entry of the place to the question, and says to the person what the place is. When the owner changes the place, no yes
/// from before counts.
pub(super) fn bind(
    action: &mut Action,
    place: &Place,
    command: &Command,
) -> Result<(), KernelError> {
    action.payload.insert("place".into(), value_of(place)?);
    action.scopes = vec![ApprovalScope(permission_of(place).into())];
    if let Place::Remote(_) = place {
        // It leaves this computer, so no device answers instead of the owner. And the names in the command are names of files over there.
        action.kind = ApprovalKind::ExternalAction;
        action.payload.insert("files".into(), json!({}));
    }
    action.summary = summary(place, &command.request);
    Ok(())
}

/// What the person reads first: where, what it may change there, and the command.
fn summary(place: &Place, request: &Value) -> String {
    let line = visible(&request["command"]["argv"].to_string());
    let length = line.chars().count();
    let shown: String = line.chars().take(SHOWN).collect();
    let rest = if length > SHOWN {
        format!(" … and {} more characters", length - SHOWN)
    } else {
        String::new()
    };
    let folder = request["folder"].as_str().unwrap_or(".");
    let folder = as_it_fits(folder.chars()).concat();
    let begin = match place {
        Place::Container(container) => {
            let may = match container.access {
                PlaceAccess::Read => "it reads the project and changes nothing",
                PlaceAccess::Write => "it may change what this run may change",
            };
            format!(
                "Run in a new container (place \"{}\", folder \"{folder}\"; no network, {may})",
                container.name.0
            )
        }
        Place::Remote(remote) => format!(
            "Run on ANOTHER COMPUTER, {}@{}:{} (place \"{}\", from \"{}\", folder \"{folder}\"). There the command can do what the user {} can do",
            remote.user,
            remote.host,
            remote.port,
            remote.name.0,
            visible(&remote.folder.0),
            remote.user
        ),
    };
    format!("{begin}: {shown}{rest}")
}

/// A command that is ready for its place. Nothing of it has begun.
enum Work {
    Container(Box<PreparedContainer>),
    Remote(Box<PreparedRemote>),
}

/// `trust.run_place`: once for its command, like `trust.run_sandboxed`.
pub fn run_place(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: PlaceAsk = decode(params)?;
    let place = named(context.app.home.root(), &ask.place)?;
    let mut command = Command {
        run_id: ask.run_id,
        lease_epoch: ask.lease_epoch,
        request: wish(
            permission_of(&place),
            &ask.place,
            &ask.argv,
            ask.folder.as_deref(),
        ),
        wall_ms: ask.wall_ms,
        background: false,
    };
    // Read once: what is judged, bound to the yes and used is this very entry.
    let place = place_of(context, &mut command)?.ok_or_else(KernelError::internal)?;
    let ask = RunAsk {
        command,
        approval_id: ask.approval_id,
        place: Some(place),
    };
    let prepare = |entry: &Entry, stop: &Stop| prepare(context, &ask, entry, stop);
    through(context, METHOD, params, &ask, prepare, |work, stop| {
        run(context, work, stop)
    })
}

fn prepare(
    context: &Context<'_>,
    ask: &RunAsk,
    entry: &Entry,
    stop: &Stop,
) -> Result<(Ready, Work), KernelError> {
    let Judged {
        mut ready,
        spec,
        has_yes,
    } = judged(context, ask, entry, stop)?;
    // Without a yes that counts nothing outside of the kernel is asked, not even whether Docker is there. `begin` then says what is wrong
    // with the yes, before anything starts.
    let only_a_look = Stop::default();
    if !has_yes {
        only_a_look.now();
    }
    let stop = if has_yes { stop } else { &only_a_look };
    let request = Request::parse(&ask.command.request)?;
    let folder = request.folder.as_deref().unwrap_or(".");
    let work = match (&ask.place, &request.command) {
        (Some(Place::Container(place)), Some(CommandLine::Argv(argv))) => {
            let prepared = container(context, place, argv, folder, spec, stop)?;
            Work::Container(Box::new(prepared))
        }
        (Some(Place::Remote(place)), Some(CommandLine::Argv(argv))) => {
            let prepared = remote(context, place, argv, folder, &spec, stop)?;
            ready.address = prepared.address();
            Work::Remote(Box::new(prepared))
        }
        _ => return Err(KernelError::internal()),
    };
    Ok((ready, work))
}

fn container(
    context: &Context<'_>,
    place: &PlaceContainer,
    argv: &[String],
    folder: &str,
    mut spec: SandboxSpec,
    stop: &Stop,
) -> Result<PreparedContainer, KernelError> {
    let app = context.app;
    if place.access == PlaceAccess::Read {
        spec.writable.clear();
    }
    let project = spec
        .project
        .first()
        .cloned()
        .ok_or_else(KernelError::internal)?;
    let asked = Asked {
        place,
        argv,
        folder,
        home: &containers::id(&app.home),
        project: &project,
        records: &containers::records(&app.home),
        patience: GONE,
    };
    Ok(super::trust::sandbox(context)?.prepare_container(&spec, &asked, stop)?)
}

/// `ssh` gets nothing of the project: of what the rules open here only the limits and the variables of the owner count.
fn remote(
    context: &Context<'_>,
    place: &PlaceRemote,
    argv: &[String],
    folder: &str,
    spec: &SandboxSpec,
    stop: &Stop,
) -> Result<PreparedRemote, KernelError> {
    let key = key_of(context.app.home.root(), &place.name)?;
    let asked = AskedRemote {
        place,
        argv,
        folder,
        key: key.text(),
        values: &spec.environment,
        limits: &spec.limits,
    };
    Ok(super::trust::sandbox(context)?.prepare_remote(&asked, stop)?)
}

fn run(context: &Context<'_>, work: Work, stop: &Stop) -> Result<Outcome, KernelError> {
    // Nobody would hear the answer of a command whose worker is gone, and it is not in the sandbox, where it could do no harm.
    let is_stopped = || stop.is_set() || (context.is_gone)();
    match work {
        Work::Container(prepared) => {
            if is_stopped() {
                return Ok(Outcome {
                    end: End::Stopped,
                    stdout: Vec::new(),
                    stderr: Vec::new(),
                    left_behind: 0,
                    has_begun: false,
                    duration: Duration::ZERO,
                });
            }
            let written = prepared.write_down()?;
            fault::point("kernel.container.after_record");
            let running = written.start()?;
            fault::point("kernel.container.after_start");
            Ok(running.wait(is_stopped)?)
        }
        Work::Remote(prepared) => Ok(prepared.run(is_stopped)?),
    }
}
