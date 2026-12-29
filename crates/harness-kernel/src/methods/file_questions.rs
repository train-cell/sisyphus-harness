//! Questions about files (finding H2 of the audit, D240). A tool reads and writes the files of a project outside of the sandbox, in the program
//! that works on the run. When the rules ask about that, the question waits here like the one about a command, so every surface of the person can
//! answer it. The kernel reads the files itself, makes the lines that the person sees and binds both digests of each file. Right before the
//! tool acts, `trust.approval_use` compares all of it again and uses the yes.

use super::trust::{Addressee, Command, Judge, as_it_fits, end_of_path, wrong};
use super::{Context, decode, guarded::once};
use crate::changed_lines::{Room, Text, between};
use crate::errors::KernelError;
use crate::trust::call;
use harness_ledger::{LedgerError, sealed_approvals};
use harness_protocol::contracts_generated::eval_generated::ApprovalScope;
use harness_protocol::contracts_generated::rpc_generated::Id;
use harness_protocol::error::Code;
use harness_store::PutOptions;
use harness_store::ports::RetentionClass;
use harness_trust::TrustError;
use harness_trust::approvals::{Action, Effect};
use harness_trust::paths::{Access, PathGuard};
use harness_trust::rules::Verdict;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Read};
use std::path::Path;

/// A person waits for this, so it reads so much and no more.
const MOST_BYTES: u64 = 64 << 20;
const MOST_FILES: usize = 100;
/// So many files stand in the line that the person reads first.
const MOST_NAMED: usize = 6;
const LONGEST_TOOL: usize = 64;
/// The effect of a yes that was used. Each file that is written then has an effect of its own, which the worker looks after.
const KIND: &str = "approved_files";

/// What a tool is about to do to the files of its request.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    tool: String,
    /// One for each path of the request, in the same order.
    files: Vec<FileChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FileChange {
    /// Nothing for a file that is not there yet.
    before_sha256: Option<String>,
    after_sha256: String,
    /// Between the first and the last byte that is another one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    edit: Option<Edit>,
    /// Instead of it: why nobody shows the lines. The person hears that.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    why: Option<Untold>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    at: usize,
    gone: usize,
    text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Untold {
    TooLarge,
    /// A file that usually holds passwords or keys.
    Private,
}

/// A question about files, ready to be written down.
#[derive(Debug)]
pub(super) struct Files {
    scope: &'static str,
    /// The files that are only read, as the project names them.
    read: Vec<String>,
    /// The others as the person is asked about them.
    change: Option<Value>,
    lines: Vec<u8>,
}

/// The right that a request about files names.
fn scope_of(request: &Value) -> Option<&'static str> {
    match request["permission"].as_str() {
        Some("fs_read") => Some("fs_read"),
        Some("fs_write") => Some("fs_write"),
        _ => None,
    }
}

/// The files of a request, as they are now. Nothing when it is about something else.
pub(super) fn of(
    context: &Context<'_>,
    judge: &Judge,
    command: &Command,
    change: Option<&Change>,
) -> Result<Option<Files>, KernelError> {
    let Some(scope) = scope_of(&command.request) else {
        return match change {
            None => Ok(None),
            Some(_) => Err(rule("/change", "only a request about files has a change")),
        };
    };
    if command.wall_ms.is_some() || command.background {
        return Err(rule("/wall_ms", "only a command has a time"));
    }
    match (scope, change) {
        ("fs_read", None) => Ok(Some(Files {
            scope,
            read: names_of(judge, &command.request)?,
            change: None,
            lines: Vec::new(),
        })),
        ("fs_write", Some(change)) => {
            let (change, lines) = looked_at(context, judge, &command.request, change)?;
            Ok(Some(Files {
                scope,
                read: Vec::new(),
                change: Some(change),
                lines,
            }))
        }
        _ => Err(rule(
            "/change",
            "whoever changes files tells the change, and whoever reads them has none",
        )),
    }
}

fn rule(path: &str, why: &str) -> KernelError {
    KernelError::contract_rule(path, why)
}

/// Another content than the one that this is about. Whoever wants to change the file looks at it again and asks again.
fn moved(name: &str) -> KernelError {
    let name = end_of_path(name);
    TrustError::new(
        harness_trust::Code::ApprovalDrift,
        format!("the file \"{name}\" is not what this is about; read it and ask again"),
    )
    .into()
}

fn hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_digest(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// A file as the guard lets a tool read it, with the name that it has in the project. No content: there is none.
fn read_now(
    guard: &PathGuard,
    path: &str,
    left: &mut u64,
) -> Result<(String, Option<Vec<u8>>), KernelError> {
    let place = guard.check(Path::new(path), Access::Write)?;
    if !place.exists {
        return Ok((place.relative, None));
    }
    let opened = guard.open_read(Path::new(path))?;
    let mut bytes = Vec::new();
    let read = opened.file.take(*left + 1).read_to_end(&mut bytes);
    let length = read.map_err(|_| KernelError::paused("a file of this change cannot be read"))?;
    let length = u64::try_from(length).unwrap_or(u64::MAX);
    if length > *left {
        return Err(rule(
            "/request/paths",
            "these files are too large to look at",
        ));
    }
    *left -= length;
    Ok((opened.path.relative, Some(bytes)))
}

fn paths_of(request: &Value) -> Vec<&str> {
    let paths = request["paths"].as_array();
    paths
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

fn names_of(judge: &Judge, request: &Value) -> Result<Vec<String>, KernelError> {
    let guard = judge.engine.guard();
    let paths = paths_of(request).into_iter();
    let names = paths.map(|path| Ok(guard.check(Path::new(path), Access::Read)?.relative));
    names.collect()
}

/// Compares the change with the files, and makes what is bound and what is shown.
fn looked_at(
    context: &Context<'_>,
    judge: &Judge,
    request: &Value,
    change: &Change,
) -> Result<(Value, Vec<u8>), KernelError> {
    let paths = paths_of(request);
    if paths.len() != change.files.len() || !(1..=MOST_FILES).contains(&paths.len()) {
        return Err(rule(
            "/change/files",
            "a change has one file for each path, and at most 100",
        ));
    }
    let is_name = |sign: char| sign.is_ascii_alphanumeric() || "_-.:".contains(sign);
    if !(1..=LONGEST_TOOL).contains(&change.tool.len()) || !change.tool.chars().all(is_name) {
        return Err(rule("/change/tool", "a tool has a plain name"));
    }
    let guard = judge.engine.guard();
    let redactor = context.app.trust.redactor_of(guard.root())?;
    let (mut left, mut room) = (MOST_BYTES, Room::default());
    let (mut bound, mut shown) = (Vec::new(), Vec::new());
    for (path, file) in paths.into_iter().zip(&change.files) {
        let (name, before) = read_now(guard, path, &mut left)?;
        if before.as_deref().map(hex) != file.before_sha256 {
            return Err(moved(&name));
        }
        if !is_digest(&file.after_sha256) || Some(&file.after_sha256) == file.before_sha256.as_ref()
        {
            return Err(rule("/change/files", "a change leads to another content"));
        }
        let mut told = Map::new();
        told.insert("path".into(), json!(name));
        told.insert("before_sha256".into(), json!(file.before_sha256));
        told.insert("after_sha256".into(), json!(file.after_sha256));
        told.insert("why".into(), json!(file.why));
        let lines = match (&file.edit, file.why) {
            (Some(edit), None) => {
                let before = text(before.unwrap_or_default())?;
                let after = edit.of(&before)?;
                if hex(after.as_bytes()) != file.after_sha256 {
                    return Err(rule(
                        "/change/files",
                        "the lines do not lead to this digest",
                    ));
                }
                let clean = [&before, &after].map(|text| redactor.same_length(text));
                let [old, new] = [(&before, &clean[0]), (&after, &clean[1])]
                    .map(|(text, clean)| Text::new(text, clean));
                let lines = between(&old, &new, &mut room);
                told.insert("added".into(), json!(lines.added));
                told.insert("removed".into(), json!(lines.removed));
                told.insert("missing".into(), json!(lines.missing));
                told.insert("partial".into(), json!(lines.partial));
                lines.lines
            }
            (None, Some(_)) => {
                for name in ["added", "removed"] {
                    told.insert(name.into(), Value::Null);
                }
                for name in ["missing", "partial"] {
                    told.insert(name.into(), json!(0));
                }
                Vec::new()
            }
            _ => {
                return Err(rule(
                    "/change/files",
                    "a file has its lines, or a word why nobody shows them",
                ));
            }
        };
        shown.push(json!({"path": name, "lines": lines}));
        bound.push(Value::Object(told));
    }
    let lines = Value::Array(shown).to_string().into_bytes();
    let change = json!({"tool": change.tool, "files": bound, "lines": hex(&lines)});
    Ok((change, lines))
}

fn text(bytes: Vec<u8>) -> Result<String, KernelError> {
    String::from_utf8(bytes).map_err(|_| {
        rule(
            "/change/files",
            "only a text has lines that a person can read",
        )
    })
}

impl Edit {
    /// The text with this edit in it.
    fn of(&self, before: &str) -> Result<String, KernelError> {
        let outside = || rule("/change/files", "the edit is outside of the file");
        let end = self.at.checked_add(self.gone).ok_or_else(outside)?;
        let begin = before.get(..self.at).ok_or_else(outside)?;
        let rest = before.get(end..).ok_or_else(outside)?;
        Ok([begin, &self.text, rest].concat())
    }
}

impl Files {
    /// Makes the question one about files: what a command has goes, and what the person reads comes from the kernel.
    pub fn bind(&self, action: &mut Action, project: &str) {
        for name in ["files", "wall_ms"] {
            action.payload.remove(name);
        }
        if let Some(change) = &self.change {
            action.payload.insert("file_change".into(), change.clone());
        }
        action.scopes = vec![ApprovalScope(self.scope.into())];
        action.summary = summary(project, &self.read, self.change.as_ref());
    }

    /// Stores the lines. The question names their digest, so they are kept as long as it is.
    pub fn keep(&self, context: &Context<'_>, project: &str) -> Result<(), KernelError> {
        if self.change.is_none() {
            return Ok(());
        }
        let options = PutOptions {
            project,
            retention: RetentionClass::Session,
            limit: u64::MAX,
        };
        context
            .app
            .store
            .blobs
            .put(Cursor::new(&self.lines), &options)?;
        Ok(())
    }
}

/// What the person reads first: each file with the number of its lines, and what is not shown.
fn summary(project: &str, read: &[String], change: Option<&Value>) -> String {
    let project = as_it_fits(project.chars()).concat();
    let quoted = |name: &str| format!("\"{}\"", end_of_path(name));
    let named = |all: Vec<String>| {
        let more = all.len().saturating_sub(MOST_NAMED);
        let some: Vec<String> = all.into_iter().take(MOST_NAMED).collect();
        let some = some.join(", ");
        if more == 0 {
            some
        } else {
            format!("{some} and {more} more")
        }
    };
    let Some(change) = change else {
        let names = read.iter().map(|name| quoted(name)).collect();
        return format!("Read in \"{project}\": {}", named(names));
    };
    let files = change["files"].as_array().map_or(&[][..], Vec::as_slice);
    let of_file = |file: &Value| {
        let mut words = Vec::new();
        if file["before_sha256"].is_null() {
            words.push("new".to_owned());
        }
        if file["why"].is_null() {
            let mut counts = Vec::new();
            for (sign, name) in [('+', "added"), ('-', "removed")] {
                let count = file[name].as_u64().unwrap_or(0);
                if count > 0 {
                    counts.push(format!("{sign}{count}"));
                }
            }
            words.push(counts.join(" "));
        } else {
            words.push("its lines are not shown".to_owned());
        }
        words.retain(|word| !word.is_empty());
        let name = quoted(file["path"].as_str().unwrap_or_default());
        format!("{name} ({})", words.join(", "))
    };
    let of_all = |name: &str, words: [&str; 3]| {
        let count: u64 = files.iter().filter_map(|file| file[name].as_u64()).sum();
        let is = if count == 1 { words[1] } else { words[2] };
        match count {
            0 => String::new(),
            _ => format!(". {count} of {} {is}", words[0]),
        }
    };
    let rest = [
        of_all("missing", ["these lines", "is not shown", "are not shown"]),
        of_all(
            "partial",
            ["the shown lines", "is not whole", "are not whole"],
        ),
    ]
    .concat();
    let tool = change["tool"].as_str().unwrap_or_default();
    let files = named(files.iter().map(of_file).collect());
    format!("Change in \"{project}\" with {tool}: {files}{rest}")
}

#[derive(Debug, Serialize, Deserialize)]
struct UseAsk {
    run_id: String,
    lease_epoch: i64,
    request: Value,
    #[serde(default)]
    change: Option<Change>,
    approval_id: String,
}

/// The change that the yes is about, when the caller names the same one and every file is still the one of before.
fn same_change(
    judge: &Judge,
    request: &Value,
    asked: Option<&Value>,
    change: Option<&Change>,
) -> Result<Option<Value>, KernelError> {
    let (asked, change) = match (asked, change) {
        (None, None) => return Ok(None),
        (Some(asked), Some(change)) => (asked, change),
        _ => return Err(moved("")),
    };
    let paths = paths_of(request);
    let files = asked["files"].as_array().map_or(&[][..], Vec::as_slice);
    let is_whole = files.len() == change.files.len() && files.len() == paths.len();
    if !is_whole || asked["tool"] != json!(change.tool) {
        return Err(moved(""));
    }
    let mut left = MOST_BYTES;
    for ((path, file), bound) in paths.into_iter().zip(&change.files).zip(files) {
        let (name, now) = read_now(judge.engine.guard(), path, &mut left)?;
        let is_same = bound["path"] == json!(name)
            && bound["before_sha256"] == json!(file.before_sha256)
            && bound["after_sha256"] == json!(file.after_sha256)
            && now.as_deref().map(hex) == file.before_sha256;
        if !is_same {
            return Err(moved(&name));
        }
    }
    Ok(Some(asked.clone()))
}

/// `trust.approval_use`: uses the yes of a person to a change of files, or to read some, right before the tool does it. The files are read again
/// and compared with what the person has seen. The writer compares the digest of before once more when it puts the new file in its place.
pub fn approval_use(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: UseAsk = decode(params)?;
    let app = context.app;
    let judge = Judge::of(context, &ask.run_id)?;
    let command = Command {
        run_id: ask.run_id,
        lease_epoch: ask.lease_epoch,
        request: ask.request,
        wall_ms: None,
        background: false,
    };
    command.check(context, &judge.run)?;
    let scope = scope_of(&command.request).ok_or_else(|| {
        wrong(
            Code::SchemaEnum,
            "/request/permission",
            "the yes to a command is used by the method that runs it",
        )
    })?;
    let decision = judge.engine.check_value(&command.request);
    if decision.verdict == Verdict::Deny {
        decision.clone().into_result()?;
    }
    let approval_id = Id(ask.approval_id);
    let stored = sealed_approvals::load(&app.ledger, &approval_id.0)?
        .ok_or_else(|| LedgerError::NotFound("approval".into()))?;
    once(
        context,
        "trust.approval_use",
        params,
        || Ok(json!({})),
        || {
            let record = &stored.row.record;
            let asked = record.payload.get("file_change");
            let change = same_change(&judge, &command.request, asked, ask.change.as_ref())?;
            let read = match change {
                Some(_) => Vec::new(),
                None => names_of(&judge, &command.request)?,
            };
            let files = Files {
                scope,
                read,
                change,
                lines: Vec::new(),
            };
            let mut action = judge.action(&command, &Addressee::of(record), &decision, None)?;
            files.bind(&mut action, &judge.run.contract.project.display_name);
            let effect = Effect {
                command_id: Id(app.ledger.new_id("files")),
                kind: KIND.into(),
                value: json!({"lease_epoch": command.lease_epoch, "is_done": true}),
            };
            let approvals = app.trust.approvals()?;
            call(|| approvals.consume(&approval_id, &action, effect, app.ledger.now_ms()))?;
            Ok(json!({"approval_id": approval_id}))
        },
    )
}
