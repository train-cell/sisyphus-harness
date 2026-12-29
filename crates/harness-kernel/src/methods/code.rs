//! `codeidx.*` (plan §7.5, H4, Appendix B): lines with anchors, edits by anchors, the graph of the code, and language servers.
//!
//! The kernel reads no code. It judges the path, asks the code program of the run in the sandbox, and takes stored secrets out of the
//! answer. Nothing here changes a file: an edit is a proposal, and the tool that makes it goes through the same rules as every write.

use super::tool_programs::wish_of_now;
use super::trust::{Judge, open_run, shared_git, wrong};
use super::{Context, decode, id_param, only_keys};
use crate::errors::{KernelError, short};
use crate::servers::{Kind, Server, Servers, Wish, Work, stopped};
use harness_guards::Settings;
use harness_protocol::error::Code;
use harness_trust::redact::Redactor;
use harness_trust::rules::Verdict;
use harness_trust::sandbox::{Limits, SandboxSpec};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The code program ends when nobody has asked for so long, and a language server when its settings say nothing else.
const IDLE: Duration = Duration::from_secs(300);
/// A program that nobody forgets still ends after this time.
const LONGEST: Duration = Duration::from_secs(24 * 3600);
/// One answer of `codeidx.talk_server` has so many bytes, and waits so long for them.
const MOST_BYTES: usize = 1 << 20;
const LONGEST_WAIT_MS: u64 = 30_000;
/// A refused edit names lines, and a caller can show all of them.
const LONGEST_TEXT: usize = 2_000;

/// The refusals of the code program, with their family in decision 0002.
const REFUSALS: [(&str, i32); 12] = [
    ("ERR_CODE_INDEX", -32005),
    ("ERR_CODE_LANGUAGE", -32003),
    ("ERR_CODE_QUESTION", -32602),
    ("ERR_CODE_UNKNOWN", -32003),
    ("ERR_EDIT_ENCODING", -32602),
    ("ERR_EDIT_INVALID", -32602),
    ("ERR_EDIT_IO", -32003),
    ("ERR_EDIT_NO_MATCH", -32002),
    ("ERR_EDIT_OVERLAP", -32602),
    ("ERR_EDIT_TOO_LARGE", -32004),
    ("ERR_STALE_ANCHOR", -32002),
    ("ERR_STALE_BASE", -32002),
];

/// `$APP_HOME/config/code.json`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CodeSettings {
    /// A language server starts only for a project below one of these folders, or for a worktree of such a project.
    trusted: Vec<PathBuf>,
    #[serde(default)]
    servers: Vec<ServerSettings>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ServerSettings {
    language: String,
    argv: Vec<String>,
    /// What it needs beside the project: its own files, the runtime that it starts with.
    #[serde(default)]
    tools: Vec<PathBuf>,
    #[serde(default)]
    environment: BTreeMap<String, String>,
    #[serde(default)]
    idle_seconds: Option<u64>,
}

/// A run that may still ask, with the rules of now, and how often it was stopped before.
fn judge(context: &Context<'_>, run_id: &str) -> Result<(Judge, u64), KernelError> {
    let app = context.app;
    let stops = app.guards.stops(run_id);
    let judge = Judge::of(context, run_id)?;
    open_run(&judge.run)?;
    app.guards.allow_command(&app.ledger, run_id)?;
    Ok((judge, stops))
}

/// Refuses what the rules deny. Where they would ask a person nothing is shown to anybody yet and nothing is written, so the caller asks,
/// as it does before it reads or writes a file itself.
fn allow(judge: &Judge, permission: &str, class: &str, path: &str) -> Result<(), KernelError> {
    let request = json!({"permission": permission, "tool_class": class, "paths": [path]});
    let decision = judge.engine.check_value(&request);
    if decision.verdict == Verdict::Deny {
        decision.into_result()?;
    }
    Ok(())
}

/// The settings of a program that reads the project of a run and nothing else but its own files.
fn reader(
    judge: &Judge,
    argv: Vec<String>,
    tools: Vec<PathBuf>,
) -> Result<SandboxSpec, KernelError> {
    let mut spec = judge.engine.reader_spec(argv, ".");
    spec.tools = tools;
    // A worktree keeps its git data beside the main checkout, and the list of files comes from git. Any other `.git` file, like that of
    // a submodule, opens nothing, and then the program lists the files by itself.
    spec.git = shared_git(&spec.folder);
    spec.limits = Limits {
        wall: LONGEST,
        cpu_seconds: LONGEST.as_secs(),
        ..Limits::default()
    };
    Ok(spec)
}

/// True when this has a stored secret that does not stand in the question: whoever asked did not know it. `whole` are the bytes for a
/// file from the first changed line to the last one, with everything between them. A secret is never longer than a line.
fn tells_a_secret(redactor: &Redactor, whole: &[u8], question: &Value) -> bool {
    fn has(value: &Value, part: &str) -> bool {
        match value {
            Value::String(text) => text.contains(part),
            Value::Array(items) => items.iter().any(|item| has(item, part)),
            Value::Object(members) => members.values().any(|item| has(item, part)),
            _ => false,
        }
    }
    let mut stream = redactor.stream_of_same_length();
    let mut clean = stream.push(whole);
    clean.extend(stream.finish());
    let is_same = |at: &usize| whole[*at] == clean[*at];
    let places: Vec<usize> = (0..whole.len()).filter(|at| !is_same(at)).collect();
    let mut parts = places.chunk_by(|one, next| one + 1 == *next);
    parts.any(|part| {
        let hidden = String::from_utf8_lossy(&whole[part[0]..part[0] + part.len()]);
        !has(question, &hidden)
    })
}

/// Asks the code program of the run.
fn ask(
    context: &Context<'_>,
    (judge, stops): &(Judge, u64),
    question: &Value,
) -> Result<Value, KernelError> {
    let missing = |_| {
        let text = "the program harness-code does not lie beside the kernel";
        KernelError::new(-32005, "ERR_CODE_STOPPED", text)
    };
    let program = std::env::current_exe()
        .and_then(|kernel| kernel.with_file_name("harness-code").canonicalize())
        .map_err(missing)?;
    let root = judge.engine.guard().root();
    let argv = [&program, root].map(|path| path.to_string_lossy().into_owned());
    let wish = Wish {
        run_id: judge.run.contract.run_id.0.clone(),
        lease_epoch: judge.run.lease_epoch,
        kind: Kind::Code,
        root: root.to_path_buf(),
        work: Work::InSandbox(Box::new(reader(judge, argv.to_vec(), vec![program])?)),
        idle: IDLE,
    };
    let line = Servers::ask(context.app, &wish, *stops, &question.to_string())?;
    let mut answer: Value = serde_json::from_slice(&line).map_err(|_| KernelError::internal())?;
    let redactor = context.app.trust.redactor()?;
    if let Some(found) = answer.get_mut("ok") {
        // The new bytes go into the file as they are. Everything else is for people and models.
        let bytes = found.get_mut("insert_hex").map(Value::take);
        let whole = bytes.as_ref().and_then(Value::as_str).and_then(bytes_of);
        if whole.is_some_and(|whole| tells_a_secret(&redactor, &whole, question)) {
            let text = "a stored secret stands in the changed lines or between them, and it stays here. Change one place at a time";
            return Err(KernelError::new(-32602, "ERR_EDIT_INVALID", text));
        }
        let mut clean = redactor.value(found);
        if let Some(bytes) = bytes {
            clean["insert_hex"] = bytes;
        }
        return Ok(clean);
    }
    let said = |member: &str| answer["error"][member].as_str().unwrap_or_default();
    let (code, rpc) = REFUSALS
        .into_iter()
        .find(|(code, _)| *code == said("code"))
        .ok_or_else(KernelError::internal)?;
    let text: String = redactor
        .text(said("message"))
        .chars()
        .take(LONGEST_TEXT)
        .collect();
    let error = KernelError::new(rpc, code, short(&text));
    // A message for people is short. What was cut off names lines that the caller needs.
    let is_whole = error.message == text;
    Err(if is_whole {
        error
    } else {
        error.with_details(json!({"text": text}))
    })
}

/// `codeidx.build_graph`: reads what has changed and says how much of the project the index knows.
pub fn build_graph(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id"])?;
    let judge = judge(context, id_param(params, "run_id")?)?;
    allow(&judge.0, "fs_read", "read", ".")?;
    ask(context, &judge, &json!({"op": "graph"}))
}

/// `codeidx.changes`: which files are different since an earlier answer, for whoever keeps what it has read.
pub fn changes(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id", "since"])?;
    let judge = judge(context, id_param(params, "run_id")?)?;
    allow(&judge.0, "fs_read", "read", ".")?;
    let since = params.get("since").unwrap_or(&Value::Null);
    ask(context, &judge, &json!({"op": "changes", "since": since}))
}

#[derive(Debug, Serialize, Deserialize)]
struct ImpactAsk {
    run_id: String,
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    symbols: Vec<String>,
    hops: u8,
    /// What these files had before a change. Whoever used something that the change took away is found only by it.
    #[serde(default)]
    before: Vec<EarlierText>,
}

#[derive(Debug, Serialize, Deserialize)]
struct EarlierText {
    path: String,
    text: String,
}

/// `codeidx.impact`: who uses these files and symbols, over one or two hops, and which tests.
pub fn impact(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let wish: ImpactAsk = decode(params)?;
    let judge = judge(context, &wish.run_id)?;
    allow(&judge.0, "fs_read", "read", ".")?;
    let question = json!({
        "op": "impact", "paths": wish.paths, "symbols": wish.symbols, "hops": wish.hops, "before": wish.before,
    });
    ask(context, &judge, &question)
}

#[derive(Debug, Serialize, Deserialize)]
struct SearchAsk {
    run_id: String,
    text: String,
    limit: u32,
}

/// `codeidx.search`: symbols whose name has this text.
pub fn search(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let wish: SearchAsk = decode(params)?;
    let judge = judge(context, &wish.run_id)?;
    allow(&judge.0, "fs_read", "read", ".")?;
    let question = json!({"op": "search", "text": wish.text, "limit": wish.limit});
    ask(context, &judge, &question)
}

#[derive(Debug, Serialize, Deserialize)]
struct LinesAsk {
    run_id: String,
    path: String,
    from: u32,
    count: u32,
}

/// `codeidx.read`: lines of a file with their anchors.
pub fn read(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let wish: LinesAsk = decode(params)?;
    let judge = judge(context, &wish.run_id)?;
    allow(&judge.0, "fs_read", "read", &wish.path)?;
    let question =
        json!({"op": "lines", "path": wish.path, "from": wish.from, "count": wish.count});
    ask(context, &judge, &question)
}

#[derive(Debug, Serialize, Deserialize)]
struct PatchAsk {
    run_id: String,
    path: String,
    base_sha256: String,
    edits: Vec<Value>,
}

/// `codeidx.propose_patch`: what an edit by anchors makes of one file. A stale anchor or another version of the file is refused, and
/// nothing is written here in any case.
pub fn propose_patch(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let wish: PatchAsk = decode(params)?;
    let judge = judge(context, &wish.run_id)?;
    allow(&judge.0, "fs_read", "read", &wish.path)?;
    allow(&judge.0, "fs_write", "edit", &wish.path)?;
    let question = json!({
        "op": "edit", "path": wish.path, "base_sha256": wish.base_sha256, "edits": wish.edits,
    });
    ask(context, &judge, &question)
}

/// The settings of the owner, or nothing when there are none. A file that somebody else could have written does not count.
fn settings(context: &Context<'_>) -> Result<Option<CodeSettings>, KernelError> {
    use harness_guards::Fault;
    match Settings::new(context.app.home.root(), "code.json").read() {
        Ok(settings) => Ok(Some(settings)),
        Err(Fault::Missing) => Ok(None),
        Err(fault) => {
            let text = format!("config/code.json does not count: {}", fault.as_str());
            Err(KernelError::new(-32005, "ERR_SETTINGS_INVALID", text))
        }
    }
}

/// Did the owner name this project, or the project that this worktree belongs to?
fn is_trusted(root: &Path, trusted: &[PathBuf]) -> bool {
    let shared = shared_git(root);
    let below = |folder: &PathBuf| {
        // A relative name would mean another folder wherever the kernel was started.
        folder.is_absolute()
            && folder.canonicalize().is_ok_and(|folder| {
                // The file system as a whole is no folder that somebody trusts.
                folder.parent().is_some()
                    && (root.starts_with(&folder)
                        || shared.iter().any(|data| data.starts_with(&folder)))
            })
    };
    trusted.iter().any(below)
}

/// The language server that this run may have now, as the owner has set it up.
fn language_server(
    context: &Context<'_>,
    judge: &Judge,
    language: &str,
) -> Result<Wish, KernelError> {
    allow(judge, "fs_read", "read", ".")?;
    let none = || {
        KernelError::from(harness_ledger::LedgerError::NotFound(
            "language server".into(),
        ))
    };
    let settings = settings(context)?.ok_or_else(none)?;
    let found = settings
        .servers
        .into_iter()
        .find(|one| one.language == language);
    let server = found.ok_or_else(none)?;
    if !is_trusted(judge.engine.guard().root(), &settings.trusted) {
        return Err(KernelError::new(
            -32001,
            "ERR_FOLDER_UNTRUSTED",
            "a language server starts only in a project that the owner trusts (config/code.json)",
        ));
    }
    let mut spec = reader(judge, server.argv, server.tools)?;
    spec.environment = server.environment;
    Ok(Wish {
        run_id: judge.run.contract.run_id.0.clone(),
        lease_epoch: judge.run.lease_epoch,
        kind: Kind::Language(language.to_owned()),
        root: judge.engine.guard().root().to_path_buf(),
        work: Work::InSandbox(Box::new(spec)),
        idle: server.idle_seconds.map_or(IDLE, Duration::from_secs),
    })
}

/// `codeidx.open_server`: starts the language server that the owner has set up for this language.
pub fn open_server(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    only_keys(params, &["run_id", "language"])?;
    let (judge, stops) = judge(context, id_param(params, "run_id")?)?;
    let language = params
        .get("language")
        .and_then(Value::as_str)
        .ok_or_else(|| wrong(Code::SchemaRequired, "/language", "language is missing"))?;
    let wish = language_server(context, &judge, language)?;
    let root = judge.engine.guard().root().to_string_lossy().into_owned();
    let server_id = Servers::start(context.app, wish, stops)?;
    Ok(json!({"server_id": server_id, "language": language, "root": root}))
}

/// Asks the rules and the settings of now whether this server could be started as it is. When they say anything else it ends: its
/// sandbox has what counted at its start. A run that has ended is no reason here, because its programs may say their last words.
fn keeps_its_right(context: &Context<'_>, server: &Server) -> Result<(), KernelError> {
    let own = server.wish();
    let asked = || {
        let app = context.app;
        app.guards.allow_command(&app.ledger, &own.run_id)?;
        let judge = Judge::of(context, &own.run_id)?;
        let is_same = match &own.kind {
            Kind::Language(language) => language_server(context, &judge, language)? == *own,
            Kind::Tools(name) => wish_of_now(context, &judge, name)? == *own,
            Kind::Code => false,
        };
        let text = "the rules or the settings of this server have changed";
        is_same.then_some(()).ok_or_else(|| stopped(text))
    };
    asked().inspect_err(|_| server.stop())
}

#[derive(Debug, Serialize, Deserialize)]
struct TalkAsk {
    run_id: String,
    server_id: String,
    #[serde(default)]
    send_hex: Option<String>,
    #[serde(default)]
    wait_ms: Option<u64>,
    #[serde(default)]
    stop: Option<bool>,
}

fn bytes_of(hex: &str) -> Option<Vec<u8>> {
    let digit = |byte: u8| char::from(byte).to_digit(16);
    let (pairs, rest) = hex.as_bytes().as_chunks::<2>();
    let byte = |[high, low]: &[u8; 2]| u8::try_from(digit(*high)? << 4 | digit(*low)?).ok();
    rest.is_empty().then(|| pairs.iter().map(byte).collect())?
}

/// `codeidx.talk_server`: gives bytes to a language server of the run or to the program of a server of tools (`mcp.open_program`), and with `wait_ms` gets what it has said. With `stop` its input
/// is closed. For a program that gets keys the second `stop` ends it.
pub fn talk_server(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let wish: TalkAsk = decode(params)?;
    let server = context.app.servers.get(&wish.run_id, &wish.server_id)?;
    // Whoever only ends it needs no right.
    if wish.send_hex.is_some() || wish.wait_ms.is_some() {
        keeps_its_right(context, &server)?;
    }
    // Whoever only gives something, or closes, takes nothing: somebody else may be waiting for it on another connection.
    let most = if wish.wait_ms.is_some() {
        MOST_BYTES
    } else {
        0
    };
    let wait = wish.wait_ms.unwrap_or_default();
    if wait > LONGEST_WAIT_MS {
        let text = "one call waits at most half a minute";
        return Err(wrong(Code::SchemaRange, "/wait_ms", text));
    }
    if let Some(hex) = &wish.send_hex {
        let bytes = bytes_of(hex).ok_or_else(|| {
            wrong(
                Code::SchemaRange,
                "/send_hex",
                "the bytes are not hexadecimal",
            )
        })?;
        if wish.wait_ms.is_some() {
            // What it has said before its end still comes, and so does the reason.
            server.send(&bytes)?;
        } else {
            server.tell(&bytes)?;
        }
    }
    if wish.stop == Some(true) {
        server.close_or_stop();
    }
    let (bytes, has_ended) = server.receive(most, Duration::from_millis(wait));
    if wait > 0 && !bytes.is_empty() {
        // The owner can have closed something while somebody waited here.
        keeps_its_right(context, &server)?;
    }
    let mut data = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        // intentionally ignored: writing to a String cannot fail.
        let _ = write!(data, "{byte:02x}");
    }
    let why = has_ended.then(|| server.why_it_ended().to_string());
    Ok(json!({"data_hex": data, "has_ended": has_ended, "why": why}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_refusal_stands_in_the_family_that_the_decision_gives_it() {
        let decision = include_str!("../../../../docs/decisions/0002-kernel.md");
        let own = [
            ("ERR_CODE_STOPPED", -32005),
            ("ERR_FOLDER_UNTRUSTED", -32001),
        ];
        for (code, family) in REFUSALS.into_iter().chain(own) {
            let rows: Vec<&str> = decision
                .lines()
                .filter(|line| line.starts_with("| -32") && line.contains(&format!("`{code}`")))
                .collect();
            assert_eq!(rows.len(), 1, "{code} stands in one row");
            assert!(
                rows[0]
                    .split('|')
                    .nth(1)
                    .unwrap()
                    .contains(&family.to_string()),
                "{code}"
            );
        }
    }

    #[test]
    fn bytes_come_only_from_whole_pairs_of_digits() {
        assert_eq!(bytes_of("00ffAb"), Some(vec![0, 255, 0xab]));
        assert_eq!(bytes_of(""), Some(Vec::new()));
        for wrong in ["0", "0g", "+1", "ώ", "00 1"] {
            assert_eq!(bytes_of(wrong), None, "{wrong}");
        }
    }
}
