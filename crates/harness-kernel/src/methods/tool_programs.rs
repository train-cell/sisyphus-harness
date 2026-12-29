//! `mcp.open_program`: the program of a server of tools that gets a stored key of the owner in its environment (D218). The program of a run never
//! has the key: the kernel asks the person, starts the program outside of the sandbox, and carries its bytes (`codeidx.talk_server`).

use super::provider::{must_be_stored, store_with};
use super::sandbox_settings::SandboxSettings;
use super::trust::{Addressee, Command, Judge, as_it_fits, command_line};
use super::trust_run::nobody_knows;
use super::{Context, decode};
use crate::app::App;
use crate::errors::KernelError;
use crate::project_folder;
use crate::server_file::{self, not_so};
use crate::servers::{Kind, Servers, Wish, Work};
use crate::trust::call;
use harness_ledger::{LedgerError, effects, sealed_approvals};
use harness_protocol::contracts_generated::eval_generated::ApprovalKind;
use harness_protocol::contracts_generated::organ_generated::PermissionName;
use harness_protocol::contracts_generated::rpc_generated::Id;
use harness_trust::approvals::{Action, Effect};
use harness_trust::permission::{CommandLine, Request};
use harness_trust::rules::Verdict;
use harness_trust::sandbox::outside::{Keys, Program};
use harness_trust::secrets::broker::is_server_name;
use harness_trust::{Code, TrustError};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A question of an approval has no more characters.
const LONGEST_QUESTION: usize = 500;

/// The program of a server of the owner, as their file has it now.
pub(super) struct OwnProgram {
    server: String,
    program: Program,
}

/// The program that a wish names, or nothing when it is the wish for another command. Everything that is wrong with it is said here, before a person
/// is asked and again before it starts.
pub(super) fn program_of(
    context: &Context<'_>,
    request: &Value,
) -> Result<Option<OwnProgram>, KernelError> {
    let request = Request::parse(request)?;
    let (PermissionName::ProcessExec, Some(server)) = (request.permission, request.target) else {
        return Ok(None);
    };
    // The name becomes a part of a folder.
    if !is_server_name(&server) {
        return Err(not_so());
    }
    let program = server_file::program_of(context.app.home.root(), &server)?;
    let argv = CommandLine::Argv(program.argv().to_vec());
    if request.command != Some(argv) || request.folder.is_some() {
        return Err(not_so());
    }
    let projects = project_folder::of_every_run(context.app)?;
    program.check_apart(&folder_of(context.app, &server), &projects)?;
    for name in program.keys().values() {
        must_be_stored(context, name)?;
    }
    Ok(Some(OwnProgram { server, program }))
}

/// Binds the whole entry of the server to the question, and writes the question. Another word, variable or key needs another yes, and no device gives
/// it in the place of the owner.
pub(super) fn bind(
    action: &mut Action,
    OwnProgram { server, program }: &OwnProgram,
    request: &Value,
) {
    let keys: Map<String, Value> = program
        .keys()
        .iter()
        .map(|(variable, name)| (variable.clone(), json!(name.as_str())))
        .collect();
    let bound = json!({"name": server, "env": program.environment(), "keys": keys});
    action.kind = ApprovalKind::ExternalAction;
    action.payload.insert("server".into(), bound);
    // It lives as long as its run, and no time was asked for.
    action.payload.remove("wall_ms");
    action.summary = question(server, program, request);
}

/// What the person reads first. All keys are in it (`Program::new` takes no more of them than fit), and the rest is cut when it is long. The whole
/// command stands below it, and the variables too.
fn question(server: &str, program: &Program, request: &Value) -> String {
    let keys: Vec<String> = program
        .keys()
        .iter()
        .map(|(variable, name)| format!("your key \"{}\" as {variable}", name.as_str()))
        .collect();
    let head = format!(
        "Start the program of the MCP server \"{server}\" outside of the sandbox, with {}. It can do whatever you can, and give the key to anybody: ",
        keys.join(" and ")
    );
    let variables: String = program
        .environment()
        .iter()
        .map(|(name, value)| format!(" {name}=\"{}\"", as_it_fits(value.chars()).concat()))
        .collect();
    let mut rest = command_line(request);
    if !variables.is_empty() {
        rest = format!("{rest} with{variables}");
    }
    let room = LONGEST_QUESTION - head.chars().count().min(LONGEST_QUESTION);
    if rest.chars().count() > room {
        rest = rest
            .chars()
            .take(room.saturating_sub(2))
            .collect::<String>()
            + " …";
    }
    head + &rest
}

fn wish_of(judge: &Judge, OwnProgram { server, program }: OwnProgram) -> Wish {
    Wish {
        run_id: judge.run.contract.run_id.0.clone(),
        lease_epoch: judge.run.lease_epoch,
        root: judge.engine.guard().root().to_path_buf(),
        kind: Kind::Tools(server),
        work: Work::OfOwner(program),
        // Its run keeps it, and ends it.
        idle: Duration::MAX,
    }
}

/// The same program as the file of the owner and the rules of now have it, for whoever talks with one that runs.
pub(super) fn wish_of_now(
    context: &Context<'_>,
    judge: &Judge,
    server: &str,
) -> Result<Wish, KernelError> {
    let program = server_file::program_of(context.app.home.root(), server)?;
    let decision = judge.engine.check_value(&request_of(server, &program));
    if decision.verdict == Verdict::Deny {
        decision.into_result()?;
    }
    let server = server.to_owned();
    Ok(wish_of(judge, OwnProgram { server, program }))
}

fn request_of(server: &str, program: &Program) -> Value {
    json!({"permission": "process_exec", "tool_class": "mcp", "target": server, "command": {"argv": program.argv()}})
}

#[derive(Debug, Serialize, Deserialize)]
struct ProgramAsk {
    run_id: String,
    lease_epoch: i64,
    request: Value,
    #[serde(default)]
    approval_id: Option<String>,
}

/// `mcp.open_program`: starts it after the yes of a person to exactly this, and uses the yes. The answer names the program for `codeidx.talk_server`.
pub fn open_program(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ProgramAsk {
        run_id,
        lease_epoch,
        request,
        approval_id,
    } = decode(params)?;
    let app = context.app;
    let stops = app.guards.stops(&run_id);
    let judge = Judge::of(context, &run_id)?;
    let command = Command {
        run_id,
        lease_epoch,
        request,
        wall_ms: None,
        background: false,
    };
    command.check(context, &judge.run)?;
    app.guards.allow_command(&app.ledger, &command.run_id)?;
    let own = program_of(context, &command.request)?.ok_or_else(|| {
        let text = "only the program of a server with a key starts here";
        KernelError::contract_rule("/request/target", text)
    })?;
    let decision = judge.engine.check_value(&command.request);
    if decision.verdict == Verdict::Deny {
        decision.clone().into_result()?;
    }
    // A rule that allows the command counts on the sandbox, and here is none.
    let ask_first = || {
        TrustError::new(
            Code::ApprovalRequired,
            "a person says yes to each start of a program that gets a key",
        )
    };
    let approval_id = Id(approval_id.ok_or_else(ask_first)?);
    let stored = sealed_approvals::load(&app.ledger, &approval_id.0)?
        .ok_or_else(|| LedgerError::NotFound("approval".into()))?;
    let opened = SandboxSettings::of(context, &judge.run)?;
    let to = Addressee::of(&stored.row.record);
    let mut action = judge.action(&command, &to, &decision, opened.as_ref())?;
    bind(&mut action, &own, &command.request);
    let is_same = action.is_what_was_asked(&stored.row.record);
    let approvals = app.trust.approvals()?;
    let has_yes = is_same && call(|| approvals.is_yes(&approval_id))?;
    let folder = folder_of(app, &own.server);
    let keys = if has_yes {
        Servers::has_room(app, &command.run_id)?;
        make_private(&folder)?;
        // A program that prints a key can ask a person here, so it comes before the yes is used.
        own.program.take_keys(|name| {
            store_with(context, &judge.run, name)
                .map_err(|error| TrustError::new(Code::SecretCommand, error.message))
        })?
    } else {
        // What is wrong with the yes is said by whoever uses it, in the next step.
        Keys::default()
    };
    let effect = Effect {
        command_id: Id(app.ledger.new_id("open")),
        kind: "process_exec".into(),
        value: json!({"lease_epoch": lease_epoch}),
    };
    call(|| approvals.consume(&approval_id, &action, effect, app.ledger.now_ms()))?;
    let effect_id = sealed_approvals::effect_of(&app.ledger, &approval_id.0)?
        .ok_or_else(KernelError::internal)?
        .effect_id;
    let started = effects::dispatch(&app.ledger, &effect_id, lease_epoch)
        .map_err(KernelError::from)
        .and_then(|_| Servers::start_with_keys(app, wish_of(&judge, own), stops, (keys, folder)));
    match started {
        Ok(server_id) => {
            effects::confirm(&app.ledger, &effect_id, lease_epoch)?;
            Ok(json!({"server_id": server_id}))
        }
        Err(error) => {
            nobody_knows(app, &effect_id, lease_epoch);
            Err(error)
        }
    }
}

/// Where the program of this server starts, and what it has as its home.
fn folder_of(app: &App, server: &str) -> PathBuf {
    app.home.run_dir().join("servers").join(server)
}

/// The home of the program. What it keeps there is for this user only.
fn make_private(folder: &Path) -> Result<(), KernelError> {
    use std::os::unix::fs::DirBuilderExt;
    let made = std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(folder);
    made.map_err(|_| KernelError::paused("the folder of this server cannot be made"))
}
