//! The method table: every method of plan Appendix B in one list, with who may call it, what it is scoped to,
//! whether it writes, and whether this build registers it (decision 0002, "Socket protocol").
//!
//! A method that is not registered answers `-32601`, and its namespace is missing from `capabilities`.
//! `METHODS` is the only place that says so. A test reads Appendix B and compares it with this list.

/// The kinds of caller. A token decides the kind; the claim in a request never does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Who {
    /// No token: only `kernel.ping` and `kernel.version`.
    Anonymous,
    /// The owner, with `run/owner.token`.
    Owner,
    /// The runtime of the same user, with `run/system.token`.
    System,
    /// A worker, with a run token for one run and one lease epoch.
    Worker,
}

/// What a method is tied to. A worker may touch only its own run; an owner or system call is not scoped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// Not tied to a run or project.
    Global,
    /// The `run_id` of the call must be the run of the token.
    Run,
}

/// Whether this build registers a method. A missing method names the chunk that brings it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Registered,
    Missing(&'static str),
}

/// The contract shape of an answer (decision 0002, "Answers"). Every answer is checked against it before it is sent,
/// and the members that are null and optional are left out first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    /// No shape given. Only a bug leaves a row like this; the table test refuses it.
    Unset,
    /// The answer has no contract type yet. The reason says why, and the table test refuses an empty one.
    Untyped(&'static str),
    /// The whole answer is a value of this contract type.
    Whole(&'static str),
    /// An envelope: each part is a value of its contract type, found by its path.
    Parts(&'static [Part]),
}

/// One contract-typed member of an envelope. `path` is made of keys separated by `/`; the step `*` goes through
/// every item of a list. `optional` is true when the member may be absent or null.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Part {
    pub path: &'static str,
    pub contract: &'static str,
    pub optional: bool,
}

/// One row of the table.
#[derive(Debug, Clone, Copy)]
pub struct Spec {
    pub name: &'static str,
    pub who: &'static [Who],
    pub scope: Scope,
    pub writes: bool,
    pub state: State,
    /// The call takes a `command_id`: a repeated command gets the first answer.
    pub command_id: bool,
    /// The contract type of the parameters, when one type holds all of them.
    pub params: Option<&'static str>,
    /// The contract shape of the answer.
    pub answer: Answer,
}

impl Spec {
    /// The call takes a `command_id`.
    pub const fn with_command_id(self) -> Self {
        Self {
            command_id: true,
            ..self
        }
    }

    /// The parameters are one contract type.
    pub const fn with_params(self, name: &'static str) -> Self {
        Self {
            params: Some(name),
            ..self
        }
    }

    /// The answer has this shape.
    pub const fn answers(self, answer: Answer) -> Self {
        Self { answer, ..self }
    }
}

const ANY: &[Who] = &[Who::Anonymous, Who::Owner, Who::System, Who::Worker];
const OWNER_SYSTEM: &[Who] = &[Who::Owner, Who::System];
const SYSTEM: &[Who] = &[Who::System];
const WORKER_READ: &[Who] = &[Who::Owner, Who::System, Who::Worker];

const fn row(
    name: &'static str,
    who: &'static [Who],
    scope: Scope,
    writes: bool,
    state: State,
) -> Spec {
    Spec {
        name,
        who,
        scope,
        writes,
        state,
        command_id: false,
        params: None,
        answer: Answer::Unset,
    }
}

use Scope::{Global, Run};
use State::{Missing, Registered};

/// The notifications that the kernel sends, with the contract type of each one (`None` when it has none yet).
pub const NOTIFICATIONS: &[(&str, Option<&str>)] = &[
    ("run.event", Some("RunEvent")),
    ("run.reset", None),
    ("kernel.keepalive", None),
];

/// Every method of Appendix B, in the order of the plan.
pub const METHODS: &[Spec] = &[
    // kernel.*
    row("kernel.ping", ANY, Global, false, Registered).answers(Answer::Untyped(
        "the pong of a ping has no contract type yet",
    )),
    row("kernel.health", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the health counters have no contract type yet",
    )),
    row("kernel.version", ANY, Global, false, Registered).answers(Answer::Untyped(
        "the version of the kernel has no contract type yet",
    )),
    row("kernel.shutdown", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the acknowledgement of a shutdown has no contract type yet",
    )),
    row(
        "kernel.resource_status",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .answers(Answer::Untyped(
        "the resource counters have no contract type yet",
    )),
    row(
        "kernel.away_mode_set",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M6.5"),
    )
    .answers(Answer::Untyped("not registered in this build until M6.5")),
    row(
        "kernel.away_mode_status",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M6.5"),
    )
    .answers(Answer::Untyped("not registered in this build until M6.5")),
    // trust.*
    row(
        "trust.check_permission",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "trust.check_ring0_path",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row("trust.run_sandboxed", SYSTEM, Run, true, Missing("M1.2"))
        .answers(Answer::Untyped("not registered in this build until M1.2")),
    row("trust.kill_sandbox", SYSTEM, Run, true, Missing("M1.2"))
        .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "trust.secret_status",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "trust.secret_set",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "trust.secret_delete",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row("trust.approval_create", SYSTEM, Run, true, Missing("M1.2"))
        .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "trust.approval_resolve",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "trust.device_pair",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "trust.device_verify",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "trust.device_revoke",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    // guards.*
    row("guards.acquire_lock", SYSTEM, Global, true, Missing("M1.2"))
        .answers(Answer::Untyped("not registered in this build until M1.2")),
    row("guards.release_lock", SYSTEM, Global, true, Missing("M1.2"))
        .answers(Answer::Untyped("not registered in this build until M1.2")),
    row("guards.check_budget", SYSTEM, Run, false, Missing("M1.2"))
        .answers(Answer::Untyped("not registered in this build until M1.2")),
    row("guards.reserve", SYSTEM, Run, true, Missing("M1.2"))
        .answers(Answer::Untyped("not registered in this build until M1.2")),
    row("guards.settle", SYSTEM, Run, true, Missing("M1.2"))
        .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "guards.killswitch_status",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    row(
        "guards.set_killswitch",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.2")),
    // run.*
    row("run.submit", OWNER_SYSTEM, Global, true, Registered)
        .with_command_id()
        .answers(Answer::Parts(&[Part {
            path: "run",
            contract: "Run",
            optional: false,
        }])),
    row("run.get", WORKER_READ, Run, false, Registered).answers(Answer::Whole("Run")),
    row("run.events", WORKER_READ, Run, false, Registered).answers(Answer::Parts(&[
        Part {
            path: "events/*",
            contract: "RunEvent",
            optional: false,
        },
        Part {
            path: "reset/snapshot",
            contract: "Run",
            optional: true,
        },
    ])),
    row("run.cancel", OWNER_SYSTEM, Run, true, Registered)
        .with_command_id()
        .with_params("CancelRequest")
        .answers(Answer::Parts(&[Part {
            path: "run",
            contract: "Run",
            optional: false,
        }])),
    row("run.resume", OWNER_SYSTEM, Run, true, Registered)
        .with_command_id()
        .answers(Answer::Parts(&[Part {
            path: "run",
            contract: "Run",
            optional: false,
        }])),
    row("run.review", OWNER_SYSTEM, Run, false, Registered).answers(Answer::Untyped(
        "the review of a run has no contract type yet",
    )),
    row("run.receipt", WORKER_READ, Run, false, Registered).answers(Answer::Parts(&[Part {
        path: "receipt",
        contract: "ResultReceipt",
        optional: true,
    }])),
    row("run.reconcile", OWNER_SYSTEM, Run, true, Registered).answers(Answer::Untyped(
        "the reconciliation report has no contract type yet",
    )),
    // store.*
    row(
        "store.list_artifacts",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row("store.list_organs", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row(
        "store.get_manifest",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row("store.get_blob", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row("store.put_blob", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row("store.stage_candidate", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row(
        "store.approve_and_promote",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row("store.rollback", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row("store.check_drift", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row(
        "store.archive_organ",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    row(
        "store.restore_organ",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a store call has no contract type yet",
    )),
    // ledger.* (system only)
    row("ledger.session_create", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.session_list", SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.session_get", SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.session_update", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.record_telemetry", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.query_telemetry", SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.query_gaps", SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.write_span", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.query_trace", SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row(
        "ledger.save_turn_snapshot",
        SYSTEM,
        Global,
        true,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row(
        "ledger.get_turn_snapshots",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.fork_session", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row(
        "ledger.append_stream_event",
        SYSTEM,
        Global,
        true,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row(
        "ledger.replay_stream_events",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.outbox_enqueue", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.outbox_ack", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.save_handoff", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row(
        "ledger.get_latest_handoff",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.prune_expired", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.append_entry", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.get_branch", SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    row("ledger.session_search", SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a ledger call has no contract type yet",
    )),
    // cron.*
    row("cron.list", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a cron call has no contract type yet",
    )),
    row("cron.register", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a cron call has no contract type yet",
    )),
    row(
        "cron.trigger_now",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M6.1"),
    )
    .answers(Answer::Untyped("not registered in this build until M6.1")),
    row("cron.pause", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a cron call has no contract type yet",
    )),
    row("cron.resume", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a cron call has no contract type yet",
    )),
    row("cron.record_execution", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a cron call has no contract type yet",
    )),
    row("cron.history", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a cron call has no contract type yet",
    )),
    // memory.*
    row("memory.index_sync", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a memory call has no contract type yet",
    )),
    row("memory.fts_search", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a memory call has no contract type yet",
    )),
    row("memory.get_note", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a memory call has no contract type yet",
    )),
    row(
        "memory.list_probation",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of a memory call has no contract type yet",
    )),
    row(
        "memory.approve_probation",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M3.1"),
    )
    .answers(Answer::Untyped("not registered in this build until M3.1")),
    row(
        "memory.reject_probation",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M3.1"),
    )
    .answers(Answer::Untyped("not registered in this build until M3.1")),
    // codeidx.*
    row("codeidx.build_graph", SYSTEM, Global, true, Missing("M1.6"))
        .answers(Answer::Untyped("not registered in this build until M1.6")),
    row("codeidx.impact", SYSTEM, Global, false, Missing("M1.6"))
        .answers(Answer::Untyped("not registered in this build until M1.6")),
    row("codeidx.search", SYSTEM, Global, false, Missing("M1.6"))
        .answers(Answer::Untyped("not registered in this build until M1.6")),
    row("codeidx.propose_patch", SYSTEM, Run, true, Missing("M1.6"))
        .answers(Answer::Untyped("not registered in this build until M1.6")),
    // tokenizer.*
    row("tokenizer.count", SYSTEM, Global, false, Missing("M1.4"))
        .answers(Answer::Untyped("not registered in this build until M1.4")),
    row(
        "tokenizer.discover_local",
        SYSTEM,
        Global,
        false,
        Missing("M1.4"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.4")),
    row(
        "tokenizer.calibrate_drift",
        SYSTEM,
        Global,
        false,
        Missing("M1.4"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.4")),
    row(
        "tokenizer.tokenize_search",
        SYSTEM,
        Global,
        false,
        Missing("M1.4"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.4")),
    row(
        "tokenizer.compress_tool_output",
        SYSTEM,
        Run,
        false,
        Missing("M1.4"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.4")),
    row(
        "tokenizer.list_profiles",
        SYSTEM,
        Global,
        false,
        Missing("M1.4"),
    )
    .answers(Answer::Untyped("not registered in this build until M1.4")),
    // flags.*
    row("flags.list", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a flags call has no contract type yet",
    )),
    row("flags.get", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a flags call has no contract type yet",
    )),
    row("flags.set", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a flags call has no contract type yet",
    )),
    // profiles.*
    row("profiles.list", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a profiles call has no contract type yet",
    )),
    row("profiles.get", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of a profiles call has no contract type yet",
    )),
    row("profiles.stage", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of a profiles call has no contract type yet",
    )),
    row("profiles.verify", SYSTEM, Global, true, Missing("M2.1"))
        .answers(Answer::Untyped("not registered in this build until M2.1")),
    // promotion.*
    row(
        "promotion.start_shadow",
        SYSTEM,
        Global,
        true,
        Missing("M4.4"),
    )
    .answers(Answer::Untyped("not registered in this build until M4.4")),
    row(
        "promotion.start_canary",
        SYSTEM,
        Global,
        true,
        Missing("M4.4"),
    )
    .answers(Answer::Untyped("not registered in this build until M4.4")),
    row("promotion.evaluate", SYSTEM, Global, false, Missing("M4.3"))
        .answers(Answer::Untyped("not registered in this build until M4.3")),
    row("promotion.promote", SYSTEM, Global, true, Missing("M4.4"))
        .answers(Answer::Untyped("not registered in this build until M4.4")),
    row("promotion.roll_back", SYSTEM, Global, true, Missing("M4.4"))
        .answers(Answer::Untyped("not registered in this build until M4.4")),
    row(
        "promotion.drift_check",
        SYSTEM,
        Global,
        false,
        Missing("M4.4"),
    )
    .answers(Answer::Untyped("not registered in this build until M4.4")),
    // arena.*
    row(
        "arena.register_experiment",
        SYSTEM,
        Global,
        true,
        Registered,
    )
    .answers(Answer::Untyped(
        "the answer of an arena call has no contract type yet",
    )),
    row("arena.record_run", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of an arena call has no contract type yet",
    )),
    row("arena.record_result", SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of an arena call has no contract type yet",
    )),
    row("arena.report", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of an arena call has no contract type yet",
    )),
    // ideas.*
    row("ideas.add", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of an ideas call has no contract type yet",
    )),
    row("ideas.list", OWNER_SYSTEM, Global, false, Registered).answers(Answer::Untyped(
        "the answer of an ideas call has no contract type yet",
    )),
    row("ideas.resolve", OWNER_SYSTEM, Global, true, Registered).answers(Answer::Untyped(
        "the answer of an ideas call has no contract type yet",
    )),
];

/// The row of a method, if the table has one.
pub fn find(name: &str) -> Option<&'static Spec> {
    METHODS.iter().find(|spec| spec.name == name)
}

/// The namespace of a method name: the part before the dot.
pub fn namespace_of(name: &str) -> &str {
    name.split('.').next().unwrap_or(name)
}

/// Namespaces that have at least one registered method, in the order of the table, without repeats.
pub fn offered_namespaces() -> Vec<&'static str> {
    let mut offered: Vec<&'static str> = Vec::new();
    for spec in METHODS.iter().filter(|spec| spec.state == Registered) {
        let namespace = namespace_of(spec.name);
        if !offered.contains(&namespace) {
            offered.push(namespace);
        }
    }
    offered
}
