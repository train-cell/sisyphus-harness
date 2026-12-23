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

/// The type of an answer (decision 0002, "Answers"). A type is a contract type, a shape of `SHAPES`, or a list
/// `[T]`. Inside a shape a member's type is a primitive (`boolean`, `integer`, `number`, `string`, `any`), `T|null`,
/// `?T` (the member may be absent), `[T]`, or another type name. Every answer is checked against its type before it
/// is sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    /// No type given. Only a row of a method that is not registered may stay like this; the table test refuses it.
    Unset,
    /// The method never answers: every call is refused before an answer is made. The reason says why.
    Refused(&'static str),
    /// The answer is a value of this type.
    Shape(&'static str),
}

/// The type of the parameters of a call. A method that takes none says so, so that `null` in the catalog only ever
/// means "takes nothing".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Params {
    /// No type given. Only a row of a method that is not registered may stay like this.
    Unset,
    /// The method takes no parameters.
    Nothing,
    /// The parameters are a value of this type.
    Shape(&'static str),
}

/// How a call behaves when it is repeated, for example after a lost connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Repeat {
    /// Not a write: a repeat is an ordinary read.
    Read,
    /// The call takes a `command_id`: a repeat with the same command answers the first time and changes nothing.
    CommandId,
    /// A repeat with the same key answers the first time and changes nothing. The same key with other content is
    /// `ERR_COMMAND_CONFLICT`. The key is the named parameters; a dotted name is a member of a parameter.
    SameKey(&'static [&'static str]),
    /// A repeat is not safe. The reason says what it would do.
    NotSafe(&'static str),
}

/// An object type that has no contract type: its exact members, each with its type (see `Answer`).
#[derive(Debug, Clone, Copy)]
pub struct Shape {
    pub name: &'static str,
    pub fields: &'static [(&'static str, &'static str)],
}

/// One row of the table.
#[derive(Debug, Clone, Copy)]
pub struct Spec {
    pub name: &'static str,
    pub who: &'static [Who],
    pub scope: Scope,
    pub writes: bool,
    pub state: State,
    /// What a repeat of the call does. A write has a rule other than `Read`.
    pub repeat: Repeat,
    /// The type of the parameters.
    pub params: Params,
    /// The type of the answer.
    pub answer: Answer,
}

impl Spec {
    /// The parameters have this type.
    pub const fn takes(self, params: Params) -> Self {
        Self { params, ..self }
    }

    /// The answer has this type.
    pub const fn answers(self, answer: Answer) -> Self {
        Self { answer, ..self }
    }

    /// A repeat of the call behaves as given.
    pub const fn repeats(self, repeat: Repeat) -> Self {
        Self { repeat, ..self }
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
        repeat: Repeat::Read,
        params: Params::Unset,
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

pub const METHODS: &[Spec] = &[
    row("kernel.ping", ANY, Global, false, Registered).takes(Params::Nothing).answers(Answer::Shape("Pong")),
    row("kernel.health", OWNER_SYSTEM, Global, false, Registered).takes(Params::Nothing).answers(Answer::Shape("Health")),
    row("kernel.version", ANY, Global, false, Registered).takes(Params::Nothing).answers(Answer::Shape("Version")),
    row("kernel.shutdown", OWNER_SYSTEM, Global, true, Registered).takes(Params::Nothing).answers(Answer::Shape("Stopping")).repeats(Repeat::NotSafe("it stops the kernel, so a repeat has nothing to answer after the first stop")),
    row("kernel.resource_status", OWNER_SYSTEM, Global, false, Registered).takes(Params::Nothing).answers(Answer::Shape("ResourceStatus")),
    row("kernel.away_mode_set", OWNER_SYSTEM, Global, true, Missing("M6.5")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M6.5")),
    row("kernel.away_mode_status", OWNER_SYSTEM, Global, false, Missing("M6.5")).answers(Answer::Unset),
    row("trust.check_permission", OWNER_SYSTEM, Global, false, Missing("M1.2")).answers(Answer::Unset),
    row("trust.check_ring0_path", OWNER_SYSTEM, Global, false, Missing("M1.2")).answers(Answer::Unset),
    row("trust.run_sandboxed", SYSTEM, Run, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("trust.kill_sandbox", SYSTEM, Run, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("trust.secret_status", OWNER_SYSTEM, Global, false, Missing("M1.2")).answers(Answer::Unset),
    row("trust.secret_set", OWNER_SYSTEM, Global, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("trust.secret_delete", OWNER_SYSTEM, Global, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("trust.approval_create", SYSTEM, Run, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("trust.approval_resolve", OWNER_SYSTEM, Global, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("trust.device_pair", OWNER_SYSTEM, Global, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("trust.device_verify", OWNER_SYSTEM, Global, false, Missing("M1.2")).answers(Answer::Unset),
    row("trust.device_revoke", OWNER_SYSTEM, Global, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("guards.acquire_lock", SYSTEM, Global, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("guards.release_lock", SYSTEM, Global, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("guards.check_budget", SYSTEM, Run, false, Missing("M1.2")).answers(Answer::Unset),
    row("guards.reserve", SYSTEM, Run, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("guards.settle", SYSTEM, Run, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("guards.killswitch_status", OWNER_SYSTEM, Global, false, Missing("M1.2")).answers(Answer::Unset),
    row("guards.set_killswitch", OWNER_SYSTEM, Global, true, Missing("M1.2")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.2")),
    row("run.submit", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("RunSubmit")).answers(Answer::Shape("RunWithToken")).repeats(Repeat::CommandId),
    row("run.get", WORKER_READ, Run, false, Registered).takes(Params::Shape("RunRef")).answers(Answer::Shape("Run")),
    row("run.events", WORKER_READ, Run, false, Registered).takes(Params::Shape("EventsRequest")).answers(Answer::Shape("EventsReply")),
    row("run.cancel", OWNER_SYSTEM, Run, true, Registered).takes(Params::Shape("CancelRequest")).answers(Answer::Shape("RunReply")).repeats(Repeat::CommandId),
    row("run.resume", OWNER_SYSTEM, Run, true, Registered).takes(Params::Shape("ResumeRequest")).answers(Answer::Shape("RunWithToken")).repeats(Repeat::CommandId),
    row("run.review", OWNER_SYSTEM, Run, false, Registered).takes(Params::Shape("RunRef")).answers(Answer::Shape("ReviewReply")),
    row("run.receipt", WORKER_READ, Run, false, Registered).takes(Params::Shape("RunRef")).answers(Answer::Shape("ReceiptReply")),
    row("run.reconcile", OWNER_SYSTEM, Run, true, Registered).takes(Params::Shape("ReconcileRequest")).answers(Answer::Shape("EffectRecord")).repeats(Repeat::NotSafe("a repeat is refused with the state the effect already has, not answered like the first time")),
    row("store.list_artifacts", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("Listing")).answers(Answer::Shape("ArtifactPage")),
    row("store.list_organs", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("Listing")).answers(Answer::Shape("OrganPage")),
    row("store.get_manifest", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("ArtifactRef")).answers(Answer::Shape("ArtifactManifest")),
    row("store.get_blob", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("BlobRange")).answers(Answer::Shape("BlobBytes")),
    row("store.put_blob", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("BlobPut")).answers(Answer::Shape("BlobStored")).repeats(Repeat::NotSafe("the bytes are written again on each call; no key is checked on a repeat")),
    row("store.stage_candidate", SYSTEM, Global, true, Registered).takes(Params::Shape("StageCandidate")).answers(Answer::Shape("StagedVersion")).repeats(Repeat::NotSafe("the stored version depends on the files of the candidate folder at the time of the call")),
    row("store.approve_and_promote", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("ArtifactRef")).answers(Answer::Refused("every call is refused until M1.2 brings the approval receipt")).repeats(Repeat::NotSafe("every call is refused until M1.2, so nothing is written; the approval it will need is not yet a key")),
    row("store.rollback", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("ArtifactRef")).answers(Answer::Shape("RollbackReceipt")).repeats(Repeat::NotSafe("it moves the live pointer and writes a new receipt on each call")),
    row("store.check_drift", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("ArtifactId")).answers(Answer::Shape("DriftReport")),
    row("store.archive_organ", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("ArtifactId")).answers(Answer::Shape("OrganArchived")).repeats(Repeat::NotSafe("it writes a new archive copy on each call")),
    row("store.restore_organ", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("ArtifactId")).answers(Answer::Shape("OrganRestored")).repeats(Repeat::NotSafe("it overwrites the live folder from the archive on each call")),
    row("ledger.session_create", SYSTEM, Global, true, Registered).takes(Params::Shape("NewSession")).answers(Answer::Shape("SessionRecord")).repeats(Repeat::NotSafe("without a session_id a repeat creates a second session")),
    row("ledger.session_list", SYSTEM, Global, false, Registered).takes(Params::Shape("SessionList")).answers(Answer::Shape("SessionPage")),
    row("ledger.session_get", SYSTEM, Global, false, Registered).takes(Params::Shape("SessionRef")).answers(Answer::Shape("SessionRecord")),
    row("ledger.session_update", SYSTEM, Global, true, Registered).takes(Params::Shape("SessionUpdate")).answers(Answer::Shape("SessionRecord")).repeats(Repeat::NotSafe("a repeat after a later status change sets the earlier status again")),
    row("ledger.record_telemetry", SYSTEM, Global, true, Registered).takes(Params::Shape("NewTelemetry")).answers(Answer::Shape("string|null")).repeats(Repeat::NotSafe("each call writes a new telemetry row")),
    row("ledger.query_telemetry", SYSTEM, Global, false, Registered).takes(Params::Shape("TelemetryQuery")).answers(Answer::Shape("[TelemetryRecord]")),
    row("ledger.query_gaps", SYSTEM, Global, false, Registered).takes(Params::Shape("SinceRequest")).answers(Answer::Shape("[GapCount]")),
    row("ledger.write_span", SYSTEM, Global, true, Registered).takes(Params::Shape("NewSpan")).answers(Answer::Shape("string|null")).repeats(Repeat::NotSafe("span_id is optional; without one a repeat writes a second span")),
    row("ledger.query_trace", SYSTEM, Global, false, Registered).takes(Params::Shape("TraceRequest")).answers(Answer::Shape("[SpanRecord]")),
    row("ledger.save_turn_snapshot", SYSTEM, Global, true, Registered).takes(Params::Shape("NewSnapshot")).answers(Answer::Shape("SnapshotSaved")).repeats(Repeat::SameKey(&["session_id", "turn_index"])),
    row("ledger.get_turn_snapshots", SYSTEM, Global, false, Registered).takes(Params::Shape("SnapshotRequest")).answers(Answer::Shape("SnapshotRecord")),
    row("ledger.fork_session", SYSTEM, Global, true, Registered).takes(Params::Shape("ForkRequest")).answers(Answer::Shape("SessionRecord")).repeats(Repeat::NotSafe("without new_id a repeat makes another fork")),
    row("ledger.append_stream_event", SYSTEM, Global, true, Registered).takes(Params::Shape("AppendText")).answers(Answer::Shape("AppendReply")).repeats(Repeat::NotSafe("the text is appended again; stream text has no key yet")),
    row("ledger.replay_stream_events", SYSTEM, Global, false, Registered).takes(Params::Shape("ReplayRequest")).answers(Answer::Shape("[RunEvent]")),
    row("ledger.outbox_enqueue", SYSTEM, Global, true, Registered).takes(Params::Shape("OutboxRequest")).answers(Answer::Shape("OutboxEnqueued")).repeats(Repeat::SameKey(&["target", "key"])),
    row("ledger.outbox_ack", SYSTEM, Global, true, Registered).takes(Params::Shape("OutboxAck")).answers(Answer::Shape("OutboxRecord")).repeats(Repeat::SameKey(&["outbox_id"])),
    row("ledger.save_handoff", SYSTEM, Global, true, Registered).takes(Params::Shape("NewHandoff")).answers(Answer::Shape("HandoffSaved")).repeats(Repeat::SameKey(&["session_id", "compaction_epoch"])),
    row("ledger.get_latest_handoff", SYSTEM, Global, false, Registered).takes(Params::Shape("LatestHandoff")).answers(Answer::Shape("HandoffRecord|null")),
    row("ledger.prune_expired", SYSTEM, Global, true, Registered).takes(Params::Nothing).answers(Answer::Shape("PruneReport")).repeats(Repeat::NotSafe("it prunes what has expired when it is called; the answer counts that call")),
    row("ledger.append_entry", SYSTEM, Global, true, Registered).takes(Params::Shape("NewEntry")).answers(Answer::Shape("EntryRecord")).repeats(Repeat::NotSafe("without an entry_id a repeat appends a second entry")),
    row("ledger.get_branch", SYSTEM, Global, false, Registered).takes(Params::Shape("BranchRequest")).answers(Answer::Shape("[EntryRecord]")),
    row("ledger.session_search", SYSTEM, Global, false, Registered).takes(Params::Shape("EntrySearch")).answers(Answer::Shape("[EntryHit]")),
    row("cron.list", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("Listing")).answers(Answer::Shape("CronPage")),
    row("cron.register", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("NewJob")).answers(Answer::Shape("JobRecord")).repeats(Repeat::NotSafe("without a job_id a repeat registers a second job")),
    row("cron.trigger_now", OWNER_SYSTEM, Global, true, Missing("M6.1")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M6.1")),
    row("cron.pause", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("JobRef")).answers(Answer::Shape("JobRecord")).repeats(Repeat::NotSafe("a repeat after a later resume pauses the job again")),
    row("cron.resume", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("JobRef")).answers(Answer::Shape("JobRecord")).repeats(Repeat::NotSafe("a repeat after a later pause resumes the job again")),
    row("cron.record_execution", SYSTEM, Global, true, Registered).takes(Params::Shape("ExecutionReport")).answers(Answer::Shape("ExecutionRecord")).repeats(Repeat::SameKey(&["job_id", "scheduled_utc"])),
    row("cron.history", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("JobRef")).answers(Answer::Shape("[ExecutionRecord]")),
    row("memory.index_sync", SYSTEM, Global, true, Registered).takes(Params::Shape("ProjectRef")).answers(Answer::Shape("IndexSync")).repeats(Repeat::NotSafe("the answer counts the work of this call; a repeat reports the work since")),
    row("memory.fts_search", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("NoteSearch")).answers(Answer::Shape("[NoteRecord]")),
    row("memory.get_note", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("NoteRef")).answers(Answer::Shape("NoteRecord")),
    row("memory.list_probation", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("ProbationList")).answers(Answer::Shape("ProbationPage")),
    row("memory.approve_probation", OWNER_SYSTEM, Global, true, Missing("M3.1")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M3.1")),
    row("memory.reject_probation", OWNER_SYSTEM, Global, true, Missing("M3.1")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M3.1")),
    row("codeidx.build_graph", SYSTEM, Global, true, Missing("M1.6")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.6")),
    row("codeidx.impact", SYSTEM, Global, false, Missing("M1.6")).answers(Answer::Unset),
    row("codeidx.search", SYSTEM, Global, false, Missing("M1.6")).answers(Answer::Unset),
    row("codeidx.propose_patch", SYSTEM, Run, true, Missing("M1.6")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M1.6")),
    row("tokenizer.count", SYSTEM, Global, false, Missing("M1.4")).answers(Answer::Unset),
    row("tokenizer.discover_local", SYSTEM, Global, false, Missing("M1.4")).answers(Answer::Unset),
    row("tokenizer.calibrate_drift", SYSTEM, Global, false, Missing("M1.4")).answers(Answer::Unset),
    row("tokenizer.tokenize_search", SYSTEM, Global, false, Missing("M1.4")).answers(Answer::Unset),
    row("tokenizer.compress_tool_output", SYSTEM, Run, false, Missing("M1.4")).answers(Answer::Unset),
    row("tokenizer.list_profiles", SYSTEM, Global, false, Missing("M1.4")).answers(Answer::Unset),
    row("flags.list", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("Listing")).answers(Answer::Shape("FlagPage")),
    row("flags.get", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("FlagRef")).answers(Answer::Shape("FlagState")),
    row("flags.set", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("FlagSetting")).answers(Answer::Shape("Saved")).repeats(Repeat::NotSafe("a repeat after a later change sets the earlier value again")),
    row("profiles.list", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("Listing")).answers(Answer::Shape("ProfilePage")),
    row("profiles.get", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("ProfileRef")).answers(Answer::Shape("ProfileRecord")),
    row("profiles.stage", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("ProfileStage")).answers(Answer::Shape("ProfileRecord")).repeats(Repeat::NotSafe("a repeat after a later stage sets the earlier profile again")),
    row("profiles.verify", SYSTEM, Global, true, Missing("M2.1")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M2.1")),
    row("promotion.start_shadow", SYSTEM, Global, true, Missing("M4.4")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M4.4")),
    row("promotion.start_canary", SYSTEM, Global, true, Missing("M4.4")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M4.4")),
    row("promotion.evaluate", SYSTEM, Global, false, Missing("M4.3")).answers(Answer::Unset),
    row("promotion.promote", SYSTEM, Global, true, Missing("M4.4")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M4.4")),
    row("promotion.roll_back", SYSTEM, Global, true, Missing("M4.4")).answers(Answer::Unset).repeats(Repeat::NotSafe("not registered in this build until M4.4")),
    row("promotion.drift_check", SYSTEM, Global, false, Missing("M4.4")).answers(Answer::Unset),
    row("arena.register_experiment", SYSTEM, Global, true, Registered).takes(Params::Shape("NewExperiment")).answers(Answer::Shape("Registered")).repeats(Repeat::SameKey(&["experiment_id"])),
    row("arena.record_run", SYSTEM, Global, true, Registered).takes(Params::Shape("NewArenaRun")).answers(Answer::Shape("Started")).repeats(Repeat::SameKey(&["arena_run_id"])),
    row("arena.record_result", SYSTEM, Global, true, Registered).takes(Params::Shape("ArenaResultRequest")).answers(Answer::Shape("Recorded")).repeats(Repeat::SameKey(&["arena_run_id", "result.task_id", "result.repetition"])),
    row("arena.report", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("ExperimentRef")).answers(Answer::Shape("ArmCounts")),
    row("ideas.add", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("IdeaAdd")).answers(Answer::Shape("IdeaCard")).repeats(Repeat::SameKey(&["source_url"])),
    row("ideas.list", OWNER_SYSTEM, Global, false, Registered).takes(Params::Shape("Listing")).answers(Answer::Shape("IdeaPage")),
    row("ideas.resolve", OWNER_SYSTEM, Global, true, Registered).takes(Params::Shape("IdeaMove")).answers(Answer::Shape("IdeaCard")).repeats(Repeat::NotSafe("a repeat after a later move sets the earlier state again")),
];

/// The types that are objects and have no contract type, with their exact members. A member whose type starts
/// with `?` may be absent; `|null` allows null; `[T]` is a list of `T`. Other names are contract types.
pub const SHAPES: &[Shape] = &[
    Shape {
        name: "AppendReply",
        fields: &[("written", "integer"), ("replayed", "boolean")],
    },
    Shape {
        name: "AppendText",
        fields: &[
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("text", "string"),
        ],
    },
    Shape {
        name: "ArenaResultRequest",
        fields: &[("arena_run_id", "string"), ("result", "NewResult")],
    },
    Shape {
        name: "ArmCounts",
        fields: &[("counts", "[ArmOutcomeCount]")],
    },
    Shape {
        name: "ArmOutcomeCount",
        fields: &[
            ("arm", "string"),
            ("outcome", "string"),
            ("count", "integer"),
        ],
    },
    Shape {
        name: "ArtifactEntry",
        fields: &[("artifact_id", "string"), ("current_sha256", "string|null")],
    },
    Shape {
        name: "ArtifactId",
        fields: &[("artifact_id", "string")],
    },
    Shape {
        name: "ArtifactPage",
        fields: &[("items", "[ArtifactEntry]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "ArtifactRef",
        fields: &[("artifact_id", "string"), ("sha256", "string")],
    },
    Shape {
        name: "BlobBytes",
        fields: &[
            ("sha256", "string"),
            ("project_id", "string"),
            ("total", "integer"),
            ("offset", "integer"),
            ("length", "integer"),
            ("data_hex", "string"),
        ],
    },
    Shape {
        name: "BlobPut",
        fields: &[
            ("project_id", "string"),
            ("retention_class", "string"),
            ("data_hex", "string"),
        ],
    },
    Shape {
        name: "BlobRange",
        fields: &[
            ("sha256", "string"),
            ("project_id", "string"),
            ("offset", "?integer"),
            ("length", "?integer"),
        ],
    },
    Shape {
        name: "BlobStored",
        fields: &[
            ("sha256", "string"),
            ("bytes", "integer"),
            ("project_id", "string"),
            ("retention_class", "string"),
        ],
    },
    Shape {
        name: "BranchRequest",
        fields: &[("leaf_entry_id", "string")],
    },
    Shape {
        name: "CronPage",
        fields: &[("items", "[JobRecord]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "DriftReport",
        fields: &[
            ("artifact_id", "string"),
            ("promoted", "string|null"),
            ("live", "string|null"),
            ("drifted", "boolean"),
            ("detail", "string|null"),
        ],
    },
    Shape {
        name: "EffectRecord",
        fields: &[
            ("effect_id", "string"),
            ("run_id", "string"),
            ("approval_id", "string|null"),
            ("kind", "string"),
            ("target", "string"),
            ("before_sha256", "string|null"),
            ("after_sha256", "string|null"),
            ("state", "string"),
            ("updated_at", "string"),
        ],
    },
    Shape {
        name: "EntryHit",
        fields: &[
            ("entry_id", "string"),
            ("session_id", "string"),
            ("exact", "boolean"),
        ],
    },
    Shape {
        name: "EntryRecord",
        fields: &[
            ("entry_id", "string"),
            ("session_id", "string"),
            ("parent_entry_id", "string|null"),
            ("turn_index", "integer"),
            ("role", "string"),
            ("content_sha256", "string"),
            ("created_at", "string"),
        ],
    },
    Shape {
        name: "EntrySearch",
        fields: &[
            ("session_id", "string"),
            ("query", "string"),
            ("limit", "integer"),
        ],
    },
    Shape {
        name: "EventsReply",
        fields: &[
            ("run_id", "string"),
            ("events", "[RunEvent]"),
            ("last_seq", "integer"),
            ("head_seq", "integer"),
            ("reset", "?ResetReply"),
        ],
    },
    Shape {
        name: "EventsRequest",
        fields: &[
            ("run_id", "string"),
            ("after_seq", "?integer"),
            ("limit", "?integer"),
            ("follow", "?boolean"),
        ],
    },
    Shape {
        name: "ExecutionRecord",
        fields: &[
            ("exec_id", "string"),
            ("job_id", "string"),
            ("scheduled_utc", "string"),
            ("lease_epoch", "integer"),
            ("status", "string"),
            ("tokens_used", "integer|null"),
        ],
    },
    Shape {
        name: "ExecutionReport",
        fields: &[
            ("job_id", "string"),
            ("scheduled_utc", "string"),
            ("started_utc", "string"),
            ("finished_utc", "string"),
            ("ok", "boolean"),
            ("tokens_used", "integer"),
        ],
    },
    Shape {
        name: "ExperimentRef",
        fields: &[("experiment_id", "string")],
    },
    Shape {
        name: "FlagPage",
        fields: &[("items", "[FlagRow]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "FlagRef",
        fields: &[("flag_id", "string"), ("model_id", "string")],
    },
    Shape {
        name: "FlagRow",
        fields: &[
            ("flag_id", "string"),
            ("model_id", "string"),
            ("value", "any"),
            ("proven_benefit", "boolean"),
            ("evidence_run_id", "string|null"),
            ("times_fired_30d", "integer"),
            ("updated_at", "string"),
        ],
    },
    Shape {
        name: "FlagSetting",
        fields: &[
            ("flag_id", "string"),
            ("model_id", "string"),
            ("enabled", "boolean"),
            ("proven_benefit", "boolean"),
            ("evidence_run_id", "?string|null"),
        ],
    },
    Shape {
        name: "FlagState",
        fields: &[("enabled", "boolean"), ("times_fired", "integer")],
    },
    Shape {
        name: "ForkRequest",
        fields: &[
            ("source_id", "string"),
            ("at_turn", "integer"),
            ("new_id", "?string|null"),
        ],
    },
    Shape {
        name: "GapCount",
        fields: &[("gap_signature", "string"), ("count", "integer")],
    },
    Shape {
        name: "HandoffRecord",
        fields: &[
            ("handoff_id", "string"),
            ("content", "NewHandoff"),
            ("created_at", "string"),
        ],
    },
    Shape {
        name: "HandoffSaved",
        fields: &[("handoff", "HandoffRecord"), ("created", "boolean")],
    },
    Shape {
        name: "Health",
        fields: &[
            ("status", "string"),
            ("instance_id", "string"),
            ("server_version", "string"),
            ("clients", "integer"),
        ],
    },
    Shape {
        name: "IdeaAdd",
        fields: &[
            ("source_url", "string"),
            ("source_version", "?string|null"),
            ("license", "?string|null"),
            ("summary", "string"),
        ],
    },
    Shape {
        name: "IdeaMove",
        fields: &[
            ("idea_id", "string"),
            ("to", "string"),
            ("reason", "?string|null"),
        ],
    },
    Shape {
        name: "IdeaPage",
        fields: &[("items", "[IdeaCard]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "IndexSync",
        fields: &[
            ("indexed", "integer"),
            ("removed", "integer"),
            ("unindexed", "[string]"),
        ],
    },
    Shape {
        name: "JobRecord",
        fields: &[
            ("job_id", "string"),
            ("name", "string"),
            ("enabled", "boolean"),
            ("consecutive_failures", "integer"),
            ("last_run_utc", "string|null"),
            ("next_run_utc", "string|null"),
        ],
    },
    Shape {
        name: "JobRef",
        fields: &[("job_id", "string")],
    },
    Shape {
        name: "LatestHandoff",
        fields: &[("session_id", "string")],
    },
    Shape {
        name: "Listing",
        fields: &[("limit", "?integer"), ("cursor", "?string|null")],
    },
    Shape {
        name: "NewArenaRun",
        fields: &[
            ("arena_run_id", "string"),
            ("experiment_id", "?string|null"),
            ("purpose", "string"),
            ("arm", "string"),
            ("model_id", "string"),
            ("suite_id", "string"),
            ("suite_sha256", "string"),
            ("started_utc", "string"),
        ],
    },
    Shape {
        name: "NewEntry",
        fields: &[
            ("entry_id", "?string|null"),
            ("session_id", "string"),
            ("parent_entry_id", "?string|null"),
            ("turn_index", "integer"),
            ("role", "string"),
            ("body", "string"),
            ("project_id", "?string|null"),
        ],
    },
    Shape {
        name: "NewExperiment",
        fields: &[
            ("experiment_id", "string"),
            ("hypothesis", "string"),
            ("primary_outcome", "string"),
            ("margin", "number"),
            ("max_attempts", "integer"),
            ("stopping_rule", "string"),
            ("scorer_sha256", "string"),
            ("registered_utc", "string"),
        ],
    },
    Shape {
        name: "NewHandoff",
        fields: &[
            ("project_id", "string"),
            ("repo_root", "string"),
            ("git_branch", "?string|null"),
            ("session_id", "string"),
            ("compaction_epoch", "integer"),
            ("active_contract", "?any|null"),
            ("open_acs", "?any|null"),
            ("pinned_state", "any"),
            ("summary_md", "string"),
        ],
    },
    Shape {
        name: "NewJob",
        fields: &[
            ("job_id", "?string|null"),
            ("name", "string"),
            ("schedule_expr", "string"),
            ("timezone", "string"),
            ("origin", "string"),
            ("blueprint_sha256", "string"),
            ("delivery_channel", "?string|null"),
            ("quiet_hours", "?any|null"),
            ("next_run_utc", "?string|null"),
        ],
    },
    Shape {
        name: "NewResult",
        fields: &[
            ("task_id", "string"),
            ("repetition", "integer"),
            ("outcome", "string"),
            ("cost_usd", "?number|null"),
            ("input_uncached_tokens", "?integer|null"),
            ("input_cached_tokens", "?integer|null"),
            ("output_tokens", "?integer|null"),
            ("turns", "?integer|null"),
            ("tool_errors", "?integer|null"),
            ("wall_ms", "?integer|null"),
            ("evidence_sha256", "string"),
        ],
    },
    Shape {
        name: "NewSession",
        fields: &[
            ("session_id", "?string|null"),
            ("surface", "string"),
            ("mode", "string"),
            ("model_profile", "string"),
            ("project_id", "?string|null"),
            ("repo_root", "?string|null"),
            ("worktree_path", "?string|null"),
            ("git_branch", "?string|null"),
        ],
    },
    Shape {
        name: "NewSnapshot",
        fields: &[
            ("session_id", "string"),
            ("turn_index", "integer"),
            ("parent_snapshot_id", "?string|null"),
            ("project_id", "?string|null"),
            ("git_branch", "?string|null"),
            ("git_head_sha", "?string|null"),
            ("model_id", "string"),
            ("tokenizer_profile_id", "string"),
            ("context_budget", "any"),
            ("messages_manifest", "any"),
            ("hooks_executed", "any"),
            ("compaction_diff", "?any|null"),
            ("pinned_state", "any"),
        ],
    },
    Shape {
        name: "NewSpan",
        fields: &[
            ("span_id", "?string|null"),
            ("trace_id", "string"),
            ("parent_span_id", "?string|null"),
            ("session_id", "?string|null"),
            ("turn_index", "?integer|null"),
            ("name", "string"),
            ("start_ns", "integer"),
            ("end_ns", "integer"),
            ("status", "string"),
            ("attributes", "any"),
            ("events", "any"),
        ],
    },
    Shape {
        name: "NewTelemetry",
        fields: &[
            ("origin_id", "string"),
            ("session_hash", "string"),
            ("project_id", "?string|null"),
            ("model_id", "string"),
            ("provider_id", "string"),
            ("kind", "string"),
            ("failure_class", "?string|null"),
            ("gap_signature", "?string|null"),
            ("artifact_versions", "any"),
            ("prompt_tokens", "integer"),
            ("cached_tokens", "integer"),
            ("completion_tokens", "integer"),
            ("predicted_tokens", "?integer|null"),
            ("wall_ms", "integer"),
            ("ttft_ms", "?integer|null"),
            ("decode_tps", "?number|null"),
            ("metadata", "any"),
        ],
    },
    Shape {
        name: "NoteRecord",
        fields: &[
            ("note_id", "string"),
            ("rel_path", "string"),
            ("project_id", "string"),
            ("layer", "string"),
            ("title", "string"),
            ("content_sha256", "string"),
            ("valid_from", "string"),
            ("valid_to", "string|null"),
            ("expired_reason", "string|null"),
            ("pinned", "boolean"),
            ("ai_visible", "boolean"),
            ("probation", "boolean"),
            ("tags", "[string]"),
        ],
    },
    Shape {
        name: "NoteRef",
        fields: &[("note_id", "string")],
    },
    Shape {
        name: "NoteSearch",
        fields: &[
            ("project_id", "string"),
            ("query", "string"),
            ("for_ai", "boolean"),
            ("limit", "integer"),
        ],
    },
    Shape {
        name: "OrganArchived",
        fields: &[("artifact_id", "string"), ("archived_sha256", "string")],
    },
    Shape {
        name: "OrganPage",
        fields: &[("items", "[string]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "OrganRestored",
        fields: &[("artifact_id", "string"), ("restored", "boolean")],
    },
    Shape {
        name: "OutboxAck",
        fields: &[("outbox_id", "string")],
    },
    Shape {
        name: "OutboxEnqueued",
        fields: &[("outbox", "OutboxRecord"), ("created", "boolean")],
    },
    Shape {
        name: "OutboxRecord",
        fields: &[
            ("outbox_id", "string"),
            ("target", "string"),
            ("idempotency_key", "string"),
            ("payload", "any"),
            ("attempts", "integer"),
            ("next_retry_utc", "string"),
            ("last_error", "string|null"),
            ("state", "string"),
        ],
    },
    Shape {
        name: "OutboxRequest",
        fields: &[
            ("target", "string"),
            ("key", "string"),
            ("payload", "any"),
            ("next_retry_utc", "string"),
        ],
    },
    Shape {
        name: "Pong",
        fields: &[("pong", "boolean")],
    },
    Shape {
        name: "ProbationList",
        fields: &[
            ("project_id", "string"),
            ("limit", "?integer"),
            ("cursor", "?string|null"),
        ],
    },
    Shape {
        name: "ProbationPage",
        fields: &[("items", "[NoteRecord]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "ProfilePage",
        fields: &[("items", "[ProfileRecord]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "ProfileRecord",
        fields: &[
            ("profile_id", "string"),
            ("model_id", "string"),
            ("model_version", "string"),
            ("status", "string"),
            ("settings", "any"),
            ("evidence_run_id", "string|null"),
            ("updated_at", "string"),
        ],
    },
    Shape {
        name: "ProfileRef",
        fields: &[("profile_id", "string")],
    },
    Shape {
        name: "ProfileStage",
        fields: &[
            ("profile_id", "string"),
            ("model_id", "string"),
            ("model_version", "string"),
            ("settings", "any"),
        ],
    },
    Shape {
        name: "ProjectRef",
        fields: &[("project_id", "string")],
    },
    Shape {
        name: "Protocol",
        fields: &[("major", "integer"), ("minor", "integer")],
    },
    Shape {
        name: "PruneReport",
        fields: &[("frames_pruned", "integer"), ("spans", "RollUpReport")],
    },
    Shape {
        name: "ReceiptReply",
        fields: &[("run_id", "string"), ("receipt", "ResultReceipt|null")],
    },
    Shape {
        name: "ReconcileRequest",
        fields: &[("run_id", "string"), ("effect_id", "string")],
    },
    Shape {
        name: "Recorded",
        fields: &[("recorded", "boolean")],
    },
    Shape {
        name: "Registered",
        fields: &[("registered", "boolean")],
    },
    Shape {
        name: "ReplayRequest",
        fields: &[
            ("run_id", "string"),
            ("after_seq", "integer"),
            ("limit", "integer"),
        ],
    },
    Shape {
        name: "ResetReply",
        fields: &[("cursor", "integer"), ("snapshot", "Run")],
    },
    Shape {
        name: "ResourceStatus",
        fields: &[
            ("clients", "integer"),
            ("max_clients", "integer"),
            ("free_bytes", "integer|null"),
        ],
    },
    Shape {
        name: "ResumeRequest",
        fields: &[("command_id", "string"), ("run_id", "string")],
    },
    Shape {
        name: "ReviewReply",
        fields: &[("run", "Run"), ("effects", "[EffectRecord]")],
    },
    Shape {
        name: "RollUpReport",
        fields: &[("spans_moved", "integer"), ("day_rows_written", "integer")],
    },
    Shape {
        name: "RunRef",
        fields: &[("run_id", "string")],
    },
    Shape {
        name: "RunReply",
        fields: &[("run", "Run")],
    },
    Shape {
        name: "RunSubmit",
        fields: &[("command_id", "string"), ("contract", "TaskContract")],
    },
    Shape {
        name: "RunWithToken",
        fields: &[("run", "Run"), ("run_token", "string")],
    },
    Shape {
        name: "Saved",
        fields: &[("saved", "boolean")],
    },
    Shape {
        name: "SessionList",
        fields: &[("project_id", "?string"), ("limit", "?integer")],
    },
    Shape {
        name: "SessionPage",
        fields: &[("sessions", "[SessionRecord]")],
    },
    Shape {
        name: "SessionRecord",
        fields: &[
            ("session_id", "string"),
            ("parent_session_id", "string|null"),
            ("forked_from_turn", "integer|null"),
            ("project_id", "string|null"),
            ("repo_root", "string|null"),
            ("worktree_path", "string|null"),
            ("git_branch", "string|null"),
            ("surface", "string"),
            ("mode", "string"),
            ("model_profile", "string"),
            ("status", "string"),
            ("created_at", "string"),
            ("updated_at", "string"),
        ],
    },
    Shape {
        name: "SessionRef",
        fields: &[("session_id", "string")],
    },
    Shape {
        name: "SessionUpdate",
        fields: &[("session_id", "string"), ("status", "string")],
    },
    Shape {
        name: "SinceRequest",
        fields: &[("since_utc", "string")],
    },
    Shape {
        name: "SnapshotRecord",
        fields: &[
            ("snapshot_id", "string"),
            ("session_id", "string"),
            ("turn_index", "integer"),
            ("parent_snapshot_id", "string|null"),
            ("model_id", "string"),
            ("context_budget", "any"),
            ("messages_manifest", "any"),
            ("hooks_executed", "any"),
            ("compaction_diff", "any|null"),
            ("pinned_state", "any"),
        ],
    },
    Shape {
        name: "SnapshotRequest",
        fields: &[("session_id", "string"), ("turn_index", "integer")],
    },
    Shape {
        name: "SnapshotSaved",
        fields: &[("snapshot", "SnapshotRecord"), ("created", "boolean")],
    },
    Shape {
        name: "SpanRecord",
        fields: &[
            ("span_id", "string"),
            ("trace_id", "string"),
            ("parent_span_id", "string|null"),
            ("name", "string"),
            ("start_ns", "integer"),
            ("end_ns", "integer"),
            ("status", "string"),
            ("attributes", "any"),
        ],
    },
    Shape {
        name: "StageCandidate",
        fields: &[("candidate", "string"), ("manifest", "ArtifactManifest")],
    },
    Shape {
        name: "StagedVersion",
        fields: &[("artifact_id", "string"), ("sha256", "string")],
    },
    Shape {
        name: "Started",
        fields: &[("started", "boolean")],
    },
    Shape {
        name: "Stopping",
        fields: &[("stopping", "boolean")],
    },
    Shape {
        name: "TelemetryQuery",
        fields: &[
            ("kind", "?string|null"),
            ("since_utc", "string"),
            ("limit", "integer"),
        ],
    },
    Shape {
        name: "TelemetryRecord",
        fields: &[
            ("event_id", "string"),
            ("ts_utc", "string"),
            ("model_id", "string"),
            ("kind", "string"),
            ("failure_class", "string|null"),
            ("gap_signature", "string|null"),
            ("completion_tokens", "integer"),
            ("wall_ms", "integer"),
        ],
    },
    Shape {
        name: "TraceRequest",
        fields: &[("trace_id", "string")],
    },
    Shape {
        name: "Version",
        fields: &[("server_version", "string"), ("protocol", "Protocol")],
    },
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
