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

/// One row of the table.
#[derive(Debug, Clone, Copy)]
pub struct Spec {
    pub name: &'static str,
    pub who: &'static [Who],
    pub scope: Scope,
    pub writes: bool,
    pub state: State,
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
    }
}

use Scope::{Global, Run};
use State::{Missing, Registered};

/// Every method of Appendix B, in the order of the plan.
pub const METHODS: &[Spec] = &[
    // kernel.*
    row("kernel.ping", ANY, Global, false, Registered),
    row(
        "kernel.health",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row("kernel.version", ANY, Global, false, Registered),
    row(
        "kernel.shutdown",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "kernel.resource_status",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "kernel.away_mode_set",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M6.5"),
    ),
    row(
        "kernel.away_mode_status",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M6.5"),
    ),
    // trust.*
    row(
        "trust.check_permission",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    ),
    row(
        "trust.check_ring0_path",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    ),
    row("trust.run_sandboxed", SYSTEM, Run, true, Missing("M1.2")),
    row("trust.kill_sandbox", SYSTEM, Run, true, Missing("M1.2")),
    row(
        "trust.secret_status",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    ),
    row(
        "trust.secret_set",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    ),
    row(
        "trust.secret_delete",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    ),
    row("trust.approval_create", SYSTEM, Run, true, Missing("M1.2")),
    row(
        "trust.approval_resolve",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    ),
    row(
        "trust.device_pair",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    ),
    row(
        "trust.device_verify",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    ),
    row(
        "trust.device_revoke",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    ),
    // guards.*
    row("guards.acquire_lock", SYSTEM, Global, true, Missing("M1.2")),
    row("guards.release_lock", SYSTEM, Global, true, Missing("M1.2")),
    row("guards.check_budget", SYSTEM, Run, false, Missing("M1.2")),
    row("guards.reserve", SYSTEM, Run, true, Missing("M1.2")),
    row("guards.settle", SYSTEM, Run, true, Missing("M1.2")),
    row(
        "guards.killswitch_status",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.2"),
    ),
    row(
        "guards.set_killswitch",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.2"),
    ),
    // run.*
    row("run.submit", OWNER_SYSTEM, Global, true, Missing("M1.1c")),
    row("run.get", WORKER_READ, Run, false, Missing("M1.1c")),
    row("run.events", WORKER_READ, Run, false, Missing("M1.1c")),
    row("run.cancel", OWNER_SYSTEM, Run, true, Missing("M1.1c")),
    row("run.resume", OWNER_SYSTEM, Run, true, Missing("M1.1c")),
    row("run.review", OWNER_SYSTEM, Run, false, Missing("M1.1c")),
    row("run.receipt", WORKER_READ, Run, false, Missing("M1.1c")),
    row("run.reconcile", OWNER_SYSTEM, Run, true, Missing("M1.1c")),
    // store.*
    row(
        "store.list_artifacts",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "store.list_organs",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "store.get_manifest",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "store.get_blob",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "store.put_blob",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "store.stage_candidate",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "store.approve_and_promote",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "store.rollback",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "store.check_drift",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "store.archive_organ",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "store.restore_organ",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    // ledger.* (system only)
    row(
        "ledger.session_create",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "ledger.session_list",
        SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "ledger.session_get",
        SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "ledger.session_update",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "ledger.record_telemetry",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "ledger.query_telemetry",
        SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row("ledger.query_gaps", SYSTEM, Global, false, Missing("M1.1c")),
    row("ledger.write_span", SYSTEM, Global, true, Missing("M1.1c")),
    row(
        "ledger.query_trace",
        SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "ledger.save_turn_snapshot",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "ledger.get_turn_snapshots",
        SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "ledger.fork_session",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "ledger.append_stream_event",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "ledger.replay_stream_events",
        SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "ledger.outbox_enqueue",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row("ledger.outbox_ack", SYSTEM, Global, true, Missing("M1.1c")),
    row(
        "ledger.save_handoff",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "ledger.get_latest_handoff",
        SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "ledger.prune_expired",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "ledger.append_entry",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row("ledger.get_branch", SYSTEM, Global, false, Missing("M1.1c")),
    row(
        "ledger.session_search",
        SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    // cron.*
    row("cron.list", OWNER_SYSTEM, Global, false, Missing("M1.1c")),
    row(
        "cron.register",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "cron.trigger_now",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M6.1"),
    ),
    row("cron.pause", OWNER_SYSTEM, Global, true, Missing("M1.1c")),
    row("cron.resume", OWNER_SYSTEM, Global, true, Missing("M1.1c")),
    row(
        "cron.record_execution",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "cron.history",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    // memory.*
    row("memory.index_sync", SYSTEM, Global, true, Missing("M1.1c")),
    row(
        "memory.fts_search",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "memory.get_note",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "memory.list_probation",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "memory.approve_probation",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M3.1"),
    ),
    row(
        "memory.reject_probation",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M3.1"),
    ),
    // codeidx.*
    row("codeidx.build_graph", SYSTEM, Global, true, Missing("M1.6")),
    row("codeidx.impact", SYSTEM, Global, false, Missing("M1.6")),
    row("codeidx.search", SYSTEM, Global, false, Missing("M1.6")),
    row("codeidx.propose_patch", SYSTEM, Run, true, Missing("M1.6")),
    // tokenizer.*
    row("tokenizer.count", SYSTEM, Global, false, Missing("M1.4")),
    row(
        "tokenizer.discover_local",
        SYSTEM,
        Global,
        false,
        Missing("M1.4"),
    ),
    row(
        "tokenizer.calibrate_drift",
        SYSTEM,
        Global,
        false,
        Missing("M1.4"),
    ),
    row(
        "tokenizer.tokenize_search",
        SYSTEM,
        Global,
        false,
        Missing("M1.4"),
    ),
    row(
        "tokenizer.compress_tool_output",
        SYSTEM,
        Run,
        false,
        Missing("M1.4"),
    ),
    row(
        "tokenizer.list_profiles",
        SYSTEM,
        Global,
        false,
        Missing("M1.4"),
    ),
    // flags.*
    row("flags.list", OWNER_SYSTEM, Global, false, Missing("M1.1c")),
    row("flags.get", OWNER_SYSTEM, Global, false, Missing("M1.1c")),
    row("flags.set", OWNER_SYSTEM, Global, true, Missing("M1.1c")),
    // profiles.*
    row(
        "profiles.list",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "profiles.get",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    row(
        "profiles.stage",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row("profiles.verify", SYSTEM, Global, true, Missing("M2.1")),
    // promotion.*
    row(
        "promotion.start_shadow",
        SYSTEM,
        Global,
        true,
        Missing("M4.4"),
    ),
    row(
        "promotion.start_canary",
        SYSTEM,
        Global,
        true,
        Missing("M4.4"),
    ),
    row("promotion.evaluate", SYSTEM, Global, false, Missing("M4.3")),
    row("promotion.promote", SYSTEM, Global, true, Missing("M4.4")),
    row("promotion.roll_back", SYSTEM, Global, true, Missing("M4.4")),
    row(
        "promotion.drift_check",
        SYSTEM,
        Global,
        false,
        Missing("M4.4"),
    ),
    // arena.*
    row(
        "arena.register_experiment",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row("arena.record_run", SYSTEM, Global, true, Missing("M1.1c")),
    row(
        "arena.record_result",
        SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
    row(
        "arena.report",
        OWNER_SYSTEM,
        Global,
        false,
        Missing("M1.1c"),
    ),
    // ideas.*
    row("ideas.add", OWNER_SYSTEM, Global, true, Missing("M1.1c")),
    row("ideas.list", OWNER_SYSTEM, Global, false, Missing("M1.1c")),
    row(
        "ideas.resolve",
        OWNER_SYSTEM,
        Global,
        true,
        Missing("M1.1c"),
    ),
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
