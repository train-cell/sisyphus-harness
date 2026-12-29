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
    /// A paired device, with the token that it got once. It answers the questions that wait for it.
    Device,
}

impl Who {
    /// In the order of the protocol.
    pub const ALL: [Self; 5] = [
        Self::Anonymous,
        Self::Owner,
        Self::System,
        Self::Worker,
        Self::Device,
    ];

    /// The name as a caller claims it and as the catalog prints it.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Anonymous => "anonymous",
            Self::Owner => "owner",
            Self::System => "system",
            Self::Worker => "worker",
            Self::Device => "device",
        }
    }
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

/// The type of an answer (decision 0002, "Contracts"). A type is a contract type, a shape of `SHAPES`, or a list
/// `[T]`. Inside a shape a member's type is a primitive (`boolean`, `integer`, `number`, `string`, `any`), `T|null`,
/// `?T` (the member may be absent), `[T]`, or another type name. Every answer is checked against its type before it
/// is sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    /// No type given. Only a row of a method that is not registered may stay like this; the table test refuses it.
    Unset,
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

const ANY: &[Who] = &[
    Who::Anonymous,
    Who::Owner,
    Who::System,
    Who::Worker,
    Who::Device,
];
const OWNER: &[Who] = &[Who::Owner];
/// Whoever speaks for a person. A program can ask a question and cannot answer it.
const PERSON: &[Who] = &[Who::Owner, Who::Device];
const OWNER_SYSTEM: &[Who] = &[Who::Owner, Who::System];
/// The same, and a device that acts for the owner. The method looks whether it does.
const OWNER_SYSTEM_DEVICE: &[Who] = &[Who::Owner, Who::System, Who::Device];
const SYSTEM: &[Who] = &[Who::System];
const WORKER: &[Who] = &[Who::Worker];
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
use State::Registered;

/// The notifications that the kernel sends, with the contract type of each one (`None` when it has none yet).
pub const NOTIFICATIONS: &[(&str, Option<&str>)] = &[
    ("run.event", Some("RunEvent")),
    ("run.reset", None),
    ("kernel.keepalive", None),
];

pub const METHODS: &[Spec] = &[
    row("kernel.ping", ANY, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("Pong")),
    row("kernel.health", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("Health")),
    row("kernel.version", ANY, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("Version")),
    row("kernel.shutdown", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("Stopping"))
        .repeats(Repeat::NotSafe(
            "it stops the kernel, so a repeat has nothing to answer after the first stop",
        )),
    row(
        "kernel.resource_status",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Nothing)
    .answers(Answer::Shape("ResourceStatus")),
    row(
        "kernel.away_mode_set",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("AwayRequest"))
    .answers(Answer::Shape("AwayMode"))
    .repeats(Repeat::CommandId),
    row(
        "kernel.away_mode_status",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Nothing)
    .answers(Answer::Shape("AwayMode")),
    row(
        "ability.record_hardware",
        SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("HardwareProfile"))
    .answers(Answer::Shape("HardwareRecorded"))
    .repeats(Repeat::CommandId),
    row("ability.hardware", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("HardwareAnswer")),
    row("ability.exam_plan", SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("ExamPlan")),
    row("ability.begin_exam", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("AbilityModel"))
        .answers(Answer::Shape("ExamBegun"))
        .repeats(Repeat::NotSafe(
            "it begins another measurement, and the model has no level until that one has its result",
        )),
    row("ability.next_exercise", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("ExerciseRequest"))
        .answers(Answer::Shape("ExerciseAnswer")),
    row("ability.judge", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("JudgeRequest"))
        .answers(Answer::Shape("ExerciseVerdict"))
        .repeats(Repeat::NotSafe(
            "the exercise has its verdict, so the same run is refused for the next one",
        )),
    row("ability.end_exam", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ExamEnd"))
        .answers(Answer::Shape("ExamResult"))
        .repeats(Repeat::NotSafe(
            "the measurement has its result, and its name is not known any more",
        )),
    row("ability.level", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("ModelRequest"))
        .answers(Answer::Shape("ModelLevel")),
    row("ability.lower", OWNER, Global, true, Registered)
        .takes(Params::Shape("LevelRequest"))
        .answers(Answer::Shape("ModelLevel"))
        .repeats(Repeat::CommandId),
    row("ability.brake", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("BrakeNow")),
    row("ability.release_brake", OWNER, Global, true, Registered)
        .takes(Params::Shape("BrakeRelease"))
        .answers(Answer::Shape("BrakeReleased"))
        .repeats(Repeat::CommandId),
    row(
        "trust.check_permission",
        OWNER_SYSTEM,
        Run,
        false,
        Registered,
    )
    .takes(Params::Shape("PermissionAsk"))
    .answers(Answer::Shape("PermissionAnswer")),
    row(
        "trust.check_ring0_path",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("PathRef"))
    .answers(Answer::Shape("Ring0Answer")),
    row("trust.run_sandboxed", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("SandboxRun"))
        .answers(Answer::Shape("SandboxEnd"))
        .repeats(Repeat::CommandId),
    // Added to Appendix B by M8.2: a command in a container or on another computer, and the places of the owner for both (D71).
    row("trust.run_place", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("PlaceRun"))
        .answers(Answer::Shape("SandboxEnd"))
        .repeats(Repeat::CommandId),
    row("trust.place_add", OWNER, Global, true, Registered)
        .takes(Params::Shape("NewPlace"))
        .answers(Answer::Shape("StoredPlace"))
        .repeats(Repeat::NotSafe(
            "the name is taken after the first time; a command would leave a digest of the key in the log",
        )),
    row("trust.place_list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("StoredPlaces")),
    row("trust.place_remove", OWNER, Global, true, Registered)
        .takes(Params::Shape("PlaceRef"))
        .answers(Answer::Shape("PlaceRemoved"))
        .repeats(Repeat::NotSafe(
            "after the first time there is no place with this name, and the answer says so",
        )),
    // Added to Appendix B by M5.1: a tool that the harness has grown answers in a run (plan §12).
    row("trust.run_part", SYSTEM, Run, false, Registered)
        .takes(Params::Shape("PartQuestion"))
        .answers(Answer::Shape("PartAnswer")),
    row("trust.kill_sandbox", OWNER_SYSTEM, Run, true, Registered)
        .takes(Params::Shape("SandboxStop"))
        .answers(Answer::Shape("SandboxStopped"))
        .repeats(Repeat::CommandId),
    row("jobs.start", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("JobStart"))
        .answers(Answer::Shape("JobRecord"))
        .repeats(Repeat::CommandId),
    row("jobs.list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("JobQuery"))
        .answers(Answer::Shape("[JobRecord]")),
    row("jobs.read", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("JobRead"))
        .answers(Answer::Shape("JobOutput")),
    row("jobs.stop", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("JobStop"))
        .answers(Answer::Shape("JobStopped"))
        .repeats(Repeat::CommandId),
    row(
        "trust.secret_status",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("SecretRef"))
    .answers(Answer::Shape("SecretState")),
    row("trust.secret_set", OWNER, Global, true, Registered)
        .takes(Params::Shape("SecretValue"))
        .answers(Answer::Shape("SecretState"))
        .repeats(Repeat::NotSafe(
            "it stores the value again; a command would leave a digest of the value in the log",
        )),
    // Added to Appendix B by M2.1: the owner names a program that prints the key, and the kernel runs it when a request needs the key.
    row("trust.secret_command", OWNER, Global, true, Registered)
        .takes(Params::Shape("SecretCommand"))
        .answers(Answer::Shape("SecretState"))
        .repeats(Repeat::CommandId),
    row(
        "trust.secret_delete",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("SecretDrop"))
    .answers(Answer::Shape("SecretDropped"))
    .repeats(Repeat::CommandId),
    // Added to Appendix B by M6.2: whoever receives webhooks learns whether one is signed, and never with what.
    row("trust.webhook_verify", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("SignedWebhook"))
        .answers(Answer::Shape("WebhookAnswer")),
    // Added to Appendix B by M7.1: everything that one answer or one part of a stream shows to a page.
    row(
        "trust.redact_many",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("ManyTexts"))
    .answers(Answer::Shape("ManyTextsShown")),
    // Added to Appendix B by M6.2: a text goes through here before it is cut into parts for a channel.
    row("trust.redact", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("PlainText"))
        .answers(Answer::Shape("PlainText")),
    row("trust.approval_create", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("ApprovalAsk"))
        .answers(Answer::Shape("ApprovalQuestion"))
        .repeats(Repeat::CommandId),
    // Added to Appendix B by M2.4: the yes of the automatic review, which the kernel judges again.
    row("trust.review_allow", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("ReviewYes"))
        .answers(Answer::Shape("GivenAnswer"))
        .repeats(Repeat::CommandId),
    row("trust.approval_list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("OpenQuestions")),
    row("trust.approval_resolve", PERSON, Global, true, Registered)
        .takes(Params::Shape("ApprovalDecision"))
        .answers(Answer::Shape("ApprovalAnswer"))
        .repeats(Repeat::CommandId),
    // Added to Appendix B (D240): a tool changes files outside of the sandbox, so it uses the yes to them here, right before it writes.
    row("trust.approval_use", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("ApprovalUse"))
        .answers(Answer::Shape("ApprovalUsed"))
        .repeats(Repeat::CommandId),
    row("trust.device_pair", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("DevicePairing"))
        .answers(Answer::Shape("DevicePaired"))
        .repeats(Repeat::NotSafe(
            "it makes a new invitation or a new token, which is shown once and kept nowhere",
        )),
    row(
        "trust.device_verify",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("DeviceProof"))
    .answers(Answer::Shape("PairedDevice")),
    // Added to Appendix B by M6.2: nobody can take a device back whose number is nowhere to be seen.
    row("trust.device_list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("PairedDevices")),
    row(
        "trust.device_revoke",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("DeviceDrop"))
    .answers(Answer::Shape("DeviceDropped"))
    .repeats(Repeat::CommandId),
    // Added to Appendix B by M2.2: the choice of a model is kept with its reason, and what became of it is counted.
    row("route.record", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("RouteDecision"))
        .answers(Answer::Shape("RouteRecord"))
        .repeats(Repeat::CommandId),
    row("route.list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("RouteQuery"))
        .answers(Answer::Shape("RoutePage")),
    row("route.outcomes", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("RouteOutcomes")),
    row("guards.acquire_lock", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("LockRequest"))
        .answers(Answer::Shape("LockReply"))
        .repeats(Repeat::CommandId),
    row("guards.release_lock", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("LockRelease"))
        .answers(Answer::Shape("LockReleased"))
        .repeats(Repeat::CommandId),
    row("guards.lock_holder", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("LockName"))
        .answers(Answer::Shape("LockHolder")),
    row("guards.check_budget", SYSTEM, Run, false, Registered)
        .takes(Params::Shape("BudgetWish"))
        .answers(Answer::Shape("BudgetCheck")),
    row("guards.owner_budget", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("OwnerBudgetWish"))
        .answers(Answer::Shape("OwnerBudget")),
    row("guards.reserve", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("BudgetReserve"))
        .answers(Answer::Shape("BudgetEntry"))
        .repeats(Repeat::CommandId),
    row("guards.settle", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("BudgetSettle"))
        .answers(Answer::Shape("BudgetEntry"))
        .repeats(Repeat::CommandId),
    row(
        "guards.killswitch_status",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Nothing)
    .answers(Answer::Shape("Switches")),
    row(
        "guards.set_killswitch",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("SwitchChange"))
    .answers(Answer::Shape("Switches"))
    .repeats(Repeat::CommandId),
    row(
        "guards.set_autopromote",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("AutoPromoteChange"))
    .answers(Answer::Shape("Switches"))
    .repeats(Repeat::CommandId),
    row("run.submit", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("RunSubmit"))
        .answers(Answer::Shape("RunWithToken"))
        .repeats(Repeat::CommandId),
    row("run.get", WORKER_READ, Run, false, Registered)
        .takes(Params::Shape("RunRef"))
        .answers(Answer::Shape("Run")),
    row("run.renew_token", WORKER, Run, false, Registered)
        .takes(Params::Shape("RunRenew"))
        .answers(Answer::Shape("RunToken")),
    row("run.events", WORKER_READ, Run, false, Registered)
        .takes(Params::Shape("EventsRequest"))
        .answers(Answer::Shape("EventsReply")),
    row("run.cancel", OWNER_SYSTEM, Run, true, Registered)
        .takes(Params::Shape("CancelRequest"))
        .answers(Answer::Shape("RunReply"))
        .repeats(Repeat::CommandId),
    row("run.resume", OWNER_SYSTEM, Run, true, Registered)
        .takes(Params::Shape("ResumeRequest"))
        .answers(Answer::Shape("RunWithToken"))
        .repeats(Repeat::CommandId),
    row("run.review", OWNER_SYSTEM, Run, false, Registered)
        .takes(Params::Shape("RunRef"))
        .answers(Answer::Shape("ReviewReply")),
    // Added to Appendix B by M1.9: a person looks for a run or a question without its ID.
    row("run.list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("RunQuery"))
        .answers(Answer::Shape("RunPage")),
    row("run.receipt", WORKER_READ, Run, false, Registered)
        .takes(Params::Shape("RunRef"))
        .answers(Answer::Shape("ReceiptReply")),
    row("run.reconcile", OWNER_SYSTEM, Run, true, Registered)
        .takes(Params::Shape("ReconcileRequest"))
        .answers(Answer::Shape("EffectRecord"))
        .repeats(Repeat::CommandId),
    // Added to Appendix B by M1.3 (decision 0002, "What a worker writes" and "A lost worker").
    row("run.append_event", WORKER, Run, true, Registered)
        .takes(Params::Shape("WorkerEvent"))
        .answers(Answer::Shape("EventReceipt"))
        .repeats(Repeat::CommandId),
    row("run.dispatch_effect", WORKER, Run, true, Registered)
        .takes(Params::Shape("DispatchRequest"))
        .answers(Answer::Shape("EffectRecord"))
        .repeats(Repeat::CommandId),
    row("run.settle_effect", WORKER, Run, true, Registered)
        .takes(Params::Shape("SettleRequest"))
        .answers(Answer::Shape("EffectRecord"))
        .repeats(Repeat::CommandId),
    row("run.finish", WORKER, Run, true, Registered)
        .takes(Params::Shape("FinishRequest"))
        .answers(Answer::Shape("RunReply"))
        .repeats(Repeat::CommandId),
    row("run.take_over", OWNER_SYSTEM, Run, true, Registered)
        .takes(Params::Shape("RunRef"))
        .answers(Answer::Shape("RunWithToken"))
        .repeats(Repeat::CommandId),
    row("run.close", OWNER_SYSTEM, Run, true, Registered)
        .takes(Params::Shape("RunRef"))
        .answers(Answer::Shape("RunReply"))
        .repeats(Repeat::CommandId),
    row(
        "store.list_artifacts",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("Listing"))
    .answers(Answer::Shape("ArtifactPage")),
    row("store.list_organs", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("Listing"))
        .answers(Answer::Shape("OrganPage")),
    row(
        "store.get_manifest",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("ArtifactRef"))
    .answers(Answer::Shape("ArtifactManifest")),
    row("store.get_blob", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("BlobRange"))
        .answers(Answer::Shape("BlobBytes")),
    row("store.put_blob", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("BlobPut"))
        .answers(Answer::Shape("BlobStored"))
        .repeats(Repeat::SameKey(&["data_hex"])),
    row("store.stage_candidate", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("StageCandidate"))
        .answers(Answer::Shape("StagedVersion"))
        .repeats(Repeat::CommandId),
    row(
        "store.approve_and_promote",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("ArtifactRef"))
    .answers(Answer::Shape("RolloutStory"))
    .repeats(Repeat::CommandId),
    row("store.last_good", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("LastGood")),
    row("store.restore_good", OWNER, Global, true, Registered)
        .takes(Params::Shape("StateRef"))
        .answers(Answer::Shape("RestoreDone"))
        .repeats(Repeat::CommandId),
    row("store.keep_good", OWNER, Global, true, Registered)
        .takes(Params::Shape("LiveRef"))
        .answers(Answer::Shape("GoodState"))
        .repeats(Repeat::CommandId),
    row("store.rollback", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ArtifactRef"))
        .answers(Answer::Shape("RollbackReceipt"))
        .repeats(Repeat::CommandId),
    row("store.check_drift", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("ArtifactId"))
        .answers(Answer::Shape("DriftReport")),
    row(
        "store.archive_organ",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("ArtifactId"))
    .answers(Answer::Shape("OrganArchived"))
    .repeats(Repeat::CommandId),
    row(
        "store.restore_organ",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("ArtifactId"))
    .answers(Answer::Shape("OrganRestored"))
    .repeats(Repeat::CommandId),
    row("store.disable_organ", OWNER, Global, true, Registered)
        .takes(Params::Shape("ArtifactId"))
        .answers(Answer::Shape("OrganArchived"))
        .repeats(Repeat::CommandId),
    row("store.enable_organ", OWNER, Global, true, Registered)
        .takes(Params::Shape("ArtifactId"))
        .answers(Answer::Shape("OrganRestored"))
        .repeats(Repeat::CommandId),
    row("ledger.session_create", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("NewSession"))
        .answers(Answer::Shape("SessionRecord"))
        .repeats(Repeat::CommandId),
    row("ledger.session_list", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("SessionList"))
        .answers(Answer::Shape("SessionPage")),
    row("ledger.session_get", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("SessionRef"))
        .answers(Answer::Shape("SessionRecord")),
    row("ledger.session_update", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("SessionUpdate"))
        .answers(Answer::Shape("SessionRecord"))
        .repeats(Repeat::CommandId),
    row("ledger.record_telemetry", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("NewTelemetry"))
        .answers(Answer::Shape("string|null"))
        .repeats(Repeat::CommandId),
    row("ledger.query_telemetry", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("TelemetryQuery"))
        .answers(Answer::Shape("[TelemetryRecord]")),
    row("ledger.observe", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("ObserveRequest"))
        .answers(Answer::Shape("UnreadRuns")),
    row("ledger.keep_findings", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("Findings"))
        .answers(Answer::Shape("FindingsKept"))
        .repeats(Repeat::CommandId),
    row("ledger.query_gaps", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("SinceRequest"))
        .answers(Answer::Shape("[GapCount]")),
    row("ledger.write_span", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("NewSpan"))
        .answers(Answer::Shape("string|null"))
        .repeats(Repeat::CommandId),
    row("ledger.query_trace", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("TraceRequest"))
        .answers(Answer::Shape("[SpanRecord]")),
    row("ledger.list_traces", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("TraceList"))
        .answers(Answer::Shape("TracePage")),
    row("ledger.session_turns", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("TurnList"))
        .answers(Answer::Shape("TurnPage")),
    row(
        "ledger.save_turn_snapshot",
        SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("NewSnapshot"))
    .answers(Answer::Shape("SnapshotSaved"))
    .repeats(Repeat::CommandId),
    row(
        "ledger.get_turn_snapshots",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("SnapshotRequest"))
    .answers(Answer::Shape("SnapshotRecord")),
    row("ledger.fork_session", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ForkRequest"))
        .answers(Answer::Shape("SessionRecord"))
        .repeats(Repeat::CommandId),
    row(
        "ledger.append_stream_event",
        SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("AppendText"))
    .answers(Answer::Shape("AppendReply"))
    .repeats(Repeat::CommandId),
    row(
        "ledger.replay_stream_events",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("ReplayRequest"))
    .answers(Answer::Shape("[RunEvent]")),
    row("ledger.outbox_enqueue", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("OutboxRequest"))
        .answers(Answer::Shape("OutboxEnqueued"))
        .repeats(Repeat::CommandId),
    row("ledger.outbox_pending", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("OutboxPending"))
        .answers(Answer::Shape("[OutboxRecord]")),
    row("ledger.outbox_ack", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("OutboxAck"))
        .answers(Answer::Shape("OutboxRecord"))
        .repeats(Repeat::CommandId),
    row("ledger.save_handoff", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("NewHandoff"))
        .answers(Answer::Shape("HandoffSaved"))
        .repeats(Repeat::CommandId),
    row(
        "ledger.get_latest_handoff",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("LatestHandoff"))
    .answers(Answer::Shape("HandoffRecord|null")),
    row("ledger.prune_expired", SYSTEM, Global, true, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("PruneReport"))
        .repeats(Repeat::CommandId),
    row("ledger.append_entry", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("NewEntry"))
        .answers(Answer::Shape("EntryRecord"))
        .repeats(Repeat::CommandId),
    row("ledger.get_branch", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("BranchRequest"))
        .answers(Answer::Shape("[EntryRecord]")),
    row("ledger.session_entries", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("SessionEntries"))
        .answers(Answer::Shape("EntryNodes")),
    row("ledger.get_entry", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("EntryRequest"))
        .answers(Answer::Shape("EntryPlace")),
    row(
        "ledger.session_search",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("EntrySearch"))
    .answers(Answer::Shape("EntryPage")),
    row("ledger.record_organ", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("OrganReport"))
        .answers(Answer::Shape("OrganMetrics"))
        .repeats(Repeat::CommandId),
    row(
        "ledger.organ_accounts",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("Listing"))
    .answers(Answer::Shape("OrganAccounts")),
    row("ledger.pin_organ", OWNER, Global, true, Registered)
        .takes(Params::Shape("OrganPin"))
        .answers(Answer::Shape("OrganMetrics"))
        .repeats(Repeat::CommandId),
    row(
        "ledger.organ_usage",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("OrganUsageSince"))
    .answers(Answer::Shape("[OrganUse]")),
    row("cron.list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("Listing"))
        .answers(Answer::Shape("CronPage")),
    row("cron.register", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("NewJob"))
        .answers(Answer::Shape("CronJob"))
        .repeats(Repeat::CommandId),
    row("cron.propose", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("JobProposal"))
        .answers(Answer::Shape("ApprovalQuestion"))
        .repeats(Repeat::CommandId),
    row("cron.trigger_now", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("JobTrigger"))
        .answers(Answer::Shape("CronJob"))
        .repeats(Repeat::CommandId),
    row("cron.pause", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("JobPause"))
        .answers(Answer::Shape("CronJob|null"))
        .repeats(Repeat::CommandId),
    row("cron.resume", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("JobResume"))
        .answers(Answer::Shape("CronJob"))
        .repeats(Repeat::CommandId),
    row("cron.record_execution", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ExecutionReport"))
        .answers(Answer::Shape("CronExecution"))
        .repeats(Repeat::CommandId),
    row("cron.history", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("HistoryRequest"))
        .answers(Answer::Shape("[CronExecution]")),
    row("memory.index_sync", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("SyncRequest"))
        .answers(Answer::Shape("IndexSync"))
        .repeats(Repeat::CommandId),
    row("memory.fts_search", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("NoteSearch"))
        .answers(Answer::Shape("[MemoryHit]")),
    row("memory.get_note", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("NoteRef"))
        .answers(Answer::Shape("NoteHeader")),
    row("memory.graph", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("GraphRequest"))
        .answers(Answer::Shape("NoteGraph")),
    row(
        "memory.list_probation",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("ProbationList"))
    .answers(Answer::Shape("ProbationPage")),
    row(
        "memory.approve_probation",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("NoteApproval"))
    .answers(Answer::Shape("ApprovedNote"))
    .repeats(Repeat::CommandId),
    row(
        "memory.reject_probation",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("NoteRejection"))
    .answers(Answer::Shape("NoteHeader"))
    .repeats(Repeat::CommandId),
    // The index lives in the code program and an edit is only a proposal, so these keep nothing and are reads.
    row("codeidx.build_graph", SYSTEM, Run, false, Registered)
        .takes(Params::Shape("CodeRun"))
        .answers(Answer::Shape("CodeGraph")),
    row("codeidx.changes", SYSTEM, Run, false, Registered)
        .takes(Params::Shape("ChangesRequest"))
        .answers(Answer::Shape("CodeChanges")),
    row("codeidx.impact", SYSTEM, Run, false, Registered)
        .takes(Params::Shape("ImpactRequest"))
        .answers(Answer::Shape("CodeImpact")),
    row("codeidx.search", SYSTEM, Run, false, Registered)
        .takes(Params::Shape("CodeSearch"))
        .answers(Answer::Shape("CodeFound")),
    row("codeidx.read", SYSTEM, Run, false, Registered)
        .takes(Params::Shape("LinesRequest"))
        .answers(Answer::Shape("AnchoredLines")),
    row("codeidx.propose_patch", SYSTEM, Run, false, Registered)
        .takes(Params::Shape("PatchRequest"))
        .answers(Answer::Shape("PatchProposal")),
    row("codeidx.open_server", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("ServerRequest"))
        .answers(Answer::Shape("ServerOpened"))
        .repeats(Repeat::NotSafe(
            "it ends the language server that runs and starts another one, which knows nothing of the first",
        )),
    row("codeidx.talk_server", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("ServerTalk"))
        .answers(Answer::Shape("ServerSaid"))
        .repeats(Repeat::NotSafe(
            "it says the same again to the language server, and what it had answered is gone",
        )),
    row("provider.has_begun", WORKER, Run, false, Registered)
        .takes(Params::Shape("RequestBegun"))
        .answers(Answer::Shape("RequestKnown")),
    row("provider.now", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("ProvidersNow")),
    row("provider.open_request", WORKER, Run, true, Registered)
        .takes(Params::Shape("ProviderAsk"))
        .answers(Answer::Shape("ProviderAsked"))
        .repeats(Repeat::NotSafe(
            "it asks the provider a second time, which can cost money a second time",
        )),
    row("provider.read_answer", WORKER, Run, true, Registered)
        .takes(Params::Shape("ProviderRead"))
        .answers(Answer::Shape("ProviderPiece"))
        .repeats(Repeat::NotSafe(
            "the part of the answer that was taken once is gone",
        )),
    // Added to Appendix B by M8.2: the owner signs in at a server of tools, and a run speaks with it through the kernel, which has the token.
    row("mcp.sign_in", OWNER, Global, true, Registered)
        .takes(Params::Shape("NewSignIn"))
        .answers(Answer::Shape("SignedIn"))
        .repeats(Repeat::NotSafe(
            "it stores the tokens again; a command would leave a digest of them in the log",
        )),
    row("mcp.sign_out", OWNER, Global, true, Registered)
        .takes(Params::Shape("SignOut"))
        .answers(Answer::Shape("SignedOut"))
        .repeats(Repeat::CommandId),
    row("mcp.sign_ins", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("SignIns")),
    row("mcp.open_request", WORKER, Run, true, Registered)
        .takes(Params::Shape("ServerMessage"))
        .answers(Answer::Shape("ProviderAsked"))
        .repeats(Repeat::NotSafe(
            "it gives the server the same message a second time, and the server can do the same thing twice",
        )),
    row("mcp.open_program", SYSTEM, Run, true, Registered)
        .takes(Params::Shape("ProgramStart"))
        .answers(Answer::Shape("ProgramStarted"))
        .repeats(Repeat::NotSafe(
            "it ends the program that runs and wants another yes for the next one",
        )),
    row("mcp.read_answer", WORKER, Run, true, Registered)
        .takes(Params::Shape("ProviderRead"))
        .answers(Answer::Shape("ServerPiece"))
        .repeats(Repeat::NotSafe(
            "the part of the answer that was taken once is gone",
        )),
    row("tokenizer.count", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("CountRequest"))
        .answers(Answer::Shape("TokenCount")),
    row(
        "tokenizer.discover_local",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("DiscoverRequest"))
    .answers(Answer::Shape("TokenizerDiscovery")),
    row(
        "tokenizer.calibrate_drift",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("ModelName"))
    .answers(Answer::Shape("TokenizerDrift")),
    row(
        "tokenizer.tokenize_search",
        SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("SearchTexts"))
    .answers(Answer::Shape("SearchWords")),
    row(
        "tokenizer.compress_tool_output",
        SYSTEM,
        Run,
        false,
        Registered,
    )
    .takes(Params::Shape("OutputRequest"))
    .answers(Answer::Shape("ShortOutput")),
    row("tokenizer.weigh_request", WORKER, Run, false, Registered)
        .takes(Params::Shape("RequestSent"))
        .answers(Answer::Shape("RequestWeighed")),
    row("tokenizer.list_profiles", SYSTEM, Global, false, Registered)
        .takes(Params::Shape("ProfilesOfModel"))
        .answers(Answer::Shape("TokenizerProfileList")),
    row("flags.list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("Listing"))
        .answers(Answer::Shape("FlagPage")),
    row("flags.get", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("FlagRef"))
        .answers(Answer::Shape("FeatureFlag")),
    row("flags.set", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("FlagSetting"))
        .answers(Answer::Shape("FeatureFlag"))
        .repeats(Repeat::CommandId),
    row("profiles.list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("Listing"))
        .answers(Answer::Shape("ProfilePage")),
    row("profiles.get", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("ProfileRef"))
        .answers(Answer::Shape("ModelProfile")),
    row("profiles.stage", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ProfileStage"))
        .answers(Answer::Shape("ModelProfile"))
        .repeats(Repeat::CommandId),
    row("profiles.verify", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ProfileProof"))
        .answers(Answer::Shape("ModelProfile"))
        .repeats(Repeat::CommandId),
    row("promotion.propose", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ProposeRequest"))
        .answers(Answer::Shape("Proposed"))
        .repeats(Repeat::CommandId),
    row(
        "promotion.candidates",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("CandidatesRequest"))
    .answers(Answer::Shape("ProposalPage")),
    row(
        "promotion.accounts",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("AccountsRequest"))
    .answers(Answer::Shape("EvolutionAccounts")),
    row("promotion.go_on", OWNER, Global, true, Registered)
        .takes(Params::Shape("GoOnRequest"))
        .answers(Answer::Shape("WentOn"))
        .repeats(Repeat::CommandId),
    row(
        "promotion.reject",
        OWNER_SYSTEM_DEVICE,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("CandidateRejection"))
    .answers(Answer::Shape("EndedCandidate"))
    .repeats(Repeat::CommandId),
    row(
        "promotion.check_part",
        OWNER_SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("CandidateRef"))
    .answers(Answer::Shape("ConformanceReceipt"))
    .repeats(Repeat::CommandId),
    row("promotion.evaluate", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("EvaluateRequest"))
        .answers(Answer::Shape("Evaluated"))
        .repeats(Repeat::CommandId),
    row(
        "promotion.decision",
        OWNER_SYSTEM,
        Global,
        false,
        Registered,
    )
    .takes(Params::Shape("CandidateRef"))
    .answers(Answer::Shape("GateDecision|null")),
    row("promotion.ask_critic", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("TrialRef"))
        .answers(Answer::Shape("CriticQuestion"))
        .repeats(Repeat::CommandId),
    // Added to Appendix B by D67: the question that a device of the owner may answer.
    row("promotion.ask_owner", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("CandidateRef"))
        .answers(Answer::Shape("ApprovalQuestion"))
        .repeats(Repeat::CommandId),
    row("promotion.approve", OWNER, Global, true, Registered)
        .takes(Params::Shape("ChangeApproval"))
        .answers(Answer::Shape("RolloutStory"))
        .repeats(Repeat::CommandId),
    row("promotion.start_shadow", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ShadowRequest"))
        .answers(Answer::Shape("RolloutStory"))
        .repeats(Repeat::CommandId),
    row("promotion.start_canary", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("CandidateRef"))
        .answers(Answer::Shape("RolloutStory"))
        .repeats(Repeat::CommandId),
    row("promotion.promote", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("CandidateRef"))
        .answers(Answer::Shape("RolloutStory"))
        .repeats(Repeat::CommandId),
    row(
        "promotion.roll_back",
        OWNER_SYSTEM_DEVICE,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("UndoRequest"))
    .answers(Answer::Shape("RolloutStory"))
    .repeats(Repeat::CommandId),
    row("promotion.rollout", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("CandidateRef"))
        .answers(Answer::Shape("RolloutStory")),
    row("promotion.versions", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("RunRef"))
        .answers(Answer::Shape("ServedVersions"))
        .repeats(Repeat::CommandId),
    row("promotion.note_shadow", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ShadowNote"))
        .answers(Answer::Shape("ShadowSeen"))
        .repeats(Repeat::CommandId),
    row("promotion.drift_check", SYSTEM, Global, false, Registered)
        .takes(Params::Nothing)
        .answers(Answer::Shape("DriftStanding")),
    row("promotion.settle_drift", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("DriftSettlement"))
        .answers(Answer::Shape("DriftSettled"))
        .repeats(Repeat::CommandId),
    row(
        "arena.register_experiment",
        SYSTEM,
        Global,
        true,
        Registered,
    )
    .takes(Params::Shape("ExperimentRegistration"))
    .answers(Answer::Shape("ExperimentRegistration"))
    .repeats(Repeat::CommandId),
    row("arena.record_run", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ArenaRun"))
        .answers(Answer::Shape("ArenaRun"))
        .repeats(Repeat::CommandId),
    row("arena.record_result", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("ArenaResultRequest"))
        .answers(Answer::Shape("ArenaAttempt"))
        .repeats(Repeat::CommandId),
    row("arena.finish_run", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("EndOfRun"))
        .answers(Answer::Shape("EndOfRun"))
        .repeats(Repeat::CommandId),
    row("arena.look", SYSTEM, Global, true, Registered)
        .takes(Params::Shape("LookRequest"))
        .answers(Answer::Shape("Look"))
        .repeats(Repeat::CommandId),
    row("arena.report", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("ExperimentRef"))
        .answers(Answer::Shape("ArmCounts")),
    row("arena.list_runs", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("Listing"))
        .answers(Answer::Shape("ArenaRunPage")),
    row("arena.get_run", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("ArenaRunRef"))
        .answers(Answer::Shape("ArenaRunReport")),
    row("ideas.add", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("IdeaAdd"))
        .answers(Answer::Shape("IdeaCard"))
        .repeats(Repeat::CommandId),
    row("ideas.list", OWNER_SYSTEM, Global, false, Registered)
        .takes(Params::Shape("Listing"))
        .answers(Answer::Shape("IdeaPage")),
    row("ideas.resolve", OWNER_SYSTEM, Global, true, Registered)
        .takes(Params::Shape("IdeaMove"))
        .answers(Answer::Shape("IdeaCard"))
        .repeats(Repeat::CommandId),
    // Only the owner's own connection: nothing sends a trace by itself (decision D72).
    row("trace.export_preview", OWNER, Global, false, Registered)
        .takes(Params::Shape("TraceLook"))
        .answers(Answer::Shape("TraceParcel")),
    row("trace.export_run", OWNER, Global, true, Registered)
        .takes(Params::Shape("TraceExport"))
        .answers(Answer::Shape("TraceExported"))
        .repeats(Repeat::CommandId),
];

/// The types that are objects and have no contract type, with their exact members. A member whose type starts
/// with `?` may be absent; `|null` allows null; `[T]` is a list of `T`. Other names are contract types.
pub const SHAPES: &[Shape] = &[
    Shape {
        name: "AbilityRules",
        fields: &[
            ("suite", "ExerciseSuite"),
            ("min_attempts", "integer"),
            ("least_bound", "number"),
            ("unreported_version_days", "integer"),
            ("counted_days", "integer"),
            ("small", "[string]"),
            ("large", "[string]"),
            ("small_size", "ChangeSize"),
            ("in_a_row", "InARow"),
            ("daily", "DailyLimit"),
        ],
    },
    Shape {
        name: "AccountsRequest",
        fields: &[("limit", "integer")],
    },
    Shape {
        name: "ActionRequest",
        fields: &[
            ("permission", "string"),
            ("tool_class", "string"),
            ("paths", "?[string]"),
            ("command", "?CommandText"),
            ("folder", "?string"),
            ("target", "?string"),
            ("tool", "?ServerCall"),
        ],
    },
    Shape {
        name: "ServerCall",
        fields: &[
            ("server", "string"),
            ("name", "string"),
            ("is_own", "?boolean"),
            ("values", "?any"),
        ],
    },
    Shape {
        name: "AnchoredLine",
        fields: &[
            ("line", "integer"),
            ("anchor", "string"),
            ("text", "string"),
        ],
    },
    Shape {
        name: "AnchoredLines",
        fields: &[
            ("sha256", "string"),
            ("count", "integer"),
            ("lines", "[AnchoredLine]"),
            ("is_utf8", "boolean"),
        ],
    },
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
        name: "Answerer",
        fields: &[("kind", "string"), ("id", "string")],
    },
    Shape {
        name: "ApprovalAnswer",
        fields: &[
            ("approval_id", "string"),
            ("status", "string"),
            ("decision_revision", "integer"),
            ("answered_by", "Answerer"),
        ],
    },
    Shape {
        name: "ApprovalAsk",
        fields: &[
            ("command_id", "?string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("request", "ActionRequest"),
            ("wall_ms", "?integer"),
            ("background", "?boolean"),
            ("change", "?FilesChange"),
            ("life_ms", "?integer"),
            ("device_id", "?string"),
        ],
    },
    Shape {
        name: "ApprovalQuestion",
        fields: &[
            ("approval", "ApprovalRecord"),
            ("short_code", "string"),
            ("owner_devices", "[string]"),
        ],
    },
    Shape {
        name: "ApprovalUse",
        fields: &[
            ("command_id", "?string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("request", "ActionRequest"),
            ("change", "?FilesChange"),
            ("approval_id", "string"),
        ],
    },
    Shape {
        name: "ApprovalUsed",
        fields: &[("approval_id", "string")],
    },
    Shape {
        name: "ApprovedNote",
        fields: &[("note", "NoteHeader"), ("still_in_force", "[string]")],
    },
    Shape {
        name: "ArenaResultRequest",
        fields: &[("arena_run_id", "string"), ("result", "ArenaAttempt")],
    },
    Shape {
        name: "ArenaRunPage",
        fields: &[("items", "[ArenaRunRow]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "ArenaRunRef",
        fields: &[("arena_run_id", "string")],
    },
    Shape {
        name: "ArenaRunReport",
        fields: &[("run", "ArenaRunRow"), ("report", "any")],
    },
    Shape {
        name: "ArenaRunRow",
        fields: &[
            ("arena_run_id", "string"),
            ("experiment_id", "string|null"),
            ("candidate_id", "string|null"),
            ("verdict", "string|null"),
            ("purpose", "string"),
            ("arm", "string"),
            ("model_id", "string"),
            ("suite_id", "string"),
            ("started_utc", "string"),
            ("finished_utc", "string|null"),
            ("attempts", "integer"),
            ("solved", "integer"),
        ],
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
        name: "AtOnce",
        fields: &[
            ("basis", "string"),
            ("runs", "integer"),
            ("sandboxes", "integer"),
            ("test_jobs", "integer"),
            ("cron_jobs", "integer"),
        ],
    },
    Shape {
        name: "AutoPromoteChange",
        fields: &[("enabled", "boolean")],
    },
    Shape {
        name: "AutoPromoteState",
        fields: &[
            ("switched_on", "boolean"),
            ("may_promote", "boolean"),
            ("unsealed", "string|null"),
            ("fault", "string|null"),
        ],
    },
    Shape {
        name: "AwayMode",
        fields: &[
            ("is_on", "boolean"),
            ("since_utc", "string|null"),
            ("until_utc", "string|null"),
            ("may_run", "[string]"),
            ("max_tokens", "integer|null"),
            ("max_cost_usd", "number|null"),
            ("reason", "string|null"),
            ("keeps_awake", "boolean"),
            ("ended", "string|null"),
            // An answer that a kernel from before 2026-12-28 has kept for a repeat does not have it.
            ("ended_utc", "?string|null"),
        ],
    },
    Shape {
        name: "AwayRequest",
        fields: &[
            ("command_id", "?string"),
            ("until_utc", "string|null"),
            ("may_run", "?[string]"),
            ("max_tokens", "?integer"),
            ("max_cost_usd", "?number"),
            ("reason", "?string|null"),
        ],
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
            ("redacted", "?boolean"),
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
            ("redacted", "?boolean"),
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
        name: "BudgetCheck",
        fields: &[
            ("fits", "boolean"),
            ("refusal", "BudgetRefusal|null"),
            ("run", "BudgetTotals"),
            ("provider_day", "BudgetTotals"),
            ("day", "BudgetTotals"),
            ("month", "BudgetTotals"),
            ("turn", "BudgetTotals"),
            ("later_day", "string|null"),
            ("later_month", "string|null"),
            ("limits", "[LimitShown]"),
        ],
    },
    Shape {
        name: "BudgetRefusal",
        fields: &[("code", "string"), ("message", "string")],
    },
    Shape {
        name: "BudgetReserve",
        fields: &[
            ("command_id", "?string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("attempt", "integer"),
            ("provider_id", "string"),
            ("tokens_high", "integer"),
            ("cost_usd_high", "?number|null"),
            ("turn", "?integer"),
            ("model_id", "?string"),
        ],
    },
    Shape {
        name: "BudgetSettle",
        fields: &[
            ("command_id", "?string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("entry_id", "string"),
            ("outcome", "string"),
            ("tokens", "?integer"),
            ("cost_usd", "?number"),
            ("input_tokens", "?integer"),
            ("at_most_tokens", "?integer"),
            ("at_most_cost_usd", "?number"),
        ],
    },
    Shape {
        name: "BudgetTotals",
        fields: &[
            ("reserved_tokens", "integer"),
            ("settled_tokens", "integer"),
            ("uncertain_tokens", "integer"),
            ("cost_known_usd", "number"),
            ("unknown_cost_entries", "integer"),
            ("refunded_entries", "integer"),
        ],
    },
    Shape {
        name: "CalibratedModel",
        fields: &[
            ("provider_id", "string"),
            ("model_id", "string"),
            ("model_version", "string"),
            ("quantization", "string|null"),
        ],
    },
    Shape {
        name: "CandidateRef",
        fields: &[("candidate_id", "string")],
    },
    Shape {
        name: "BrakeNow",
        fields: &[("everybody", "BrakeRow"), ("models", "[BrakeOfModel]")],
    },
    Shape {
        name: "BrakeOfModel",
        fields: &[
            ("provider_id", "string"),
            ("model_id", "string"),
            ("row", "BrakeRow"),
        ],
    },
    Shape {
        name: "BrakeRelease",
        fields: &[("model", "?ModelName|null")],
    },
    Shape {
        name: "BrakeReleased",
        fields: &[("released", "boolean")],
    },
    Shape {
        name: "BrakeRow",
        fields: &[
            ("failed", "integer"),
            ("candidates", "[string]"),
            ("holds", "boolean"),
        ],
    },
    Shape {
        name: "CanaryArm",
        fields: &[
            ("sessions", "integer"),
            ("unsolved", "integer"),
            ("refused", "integer"),
            ("with_more_errors", "integer"),
            ("dearer", "integer"),
        ],
    },
    Shape {
        name: "CanaryLook",
        fields: &[
            ("old", "CanaryArm"),
            ("new", "CanaryArm"),
            ("usual_errors", "number|null"),
            ("usual_tokens", "number|null"),
            ("new_tokens", "number|null"),
            ("safety", "[string]"),
            ("triggers", "[CanaryTrigger]"),
            ("verdict", "string"),
        ],
    },
    Shape {
        name: "CanaryTrigger",
        fields: &[
            ("code", "string"),
            ("old_share", "number"),
            ("new_share", "number"),
            ("chance", "number"),
        ],
    },
    Shape {
        name: "ChangeApproval",
        fields: &[("candidate_id", "string"), ("candidate_sha256", "string")],
    },
    Shape {
        name: "DailyLimit",
        fields: &[("level_1", "integer"), ("level_2", "integer")],
    },
    Shape {
        name: "Compared",
        fields: &[
            ("experiment_id", "string"),
            ("verdict", "string"),
            ("code", "string"),
            ("reason", "string"),
            ("difference", "number|null"),
        ],
    },
    Shape {
        name: "DriftSettled",
        fields: &[
            ("compared", "Compared"),
            ("state", "GoodState"),
            ("restore", "RestoreDone|null"),
        ],
    },
    Shape {
        name: "DriftSettlement",
        fields: &[
            ("experiment_id", "string"),
            ("state_id", "string"),
            ("live_sha256", "string"),
        ],
    },
    Shape {
        name: "DriftStanding",
        fields: &[
            ("state", "GoodState|null"),
            ("since", "SinceGood|null"),
            ("due", "string|null"),
            ("compared", "Compared|null"),
            ("live", "object"),
            ("live_sha256", "string"),
        ],
    },
    Shape {
        name: "EconomyPause",
        fields: &[("began_at", "string|null"), ("month", "MonthResult|null")],
    },
    Shape {
        name: "EvolutionAccounts",
        fields: &[
            ("accounts", "[TrialAccount]"),
            ("last_30_days", "MonthResult"),
            ("since_last_costs", "MonthResult|null"),
            ("judged_from", "string|null"),
            ("pause", "EconomyPause|null"),
            ("lessons", "LessonCosts"),
        ],
    },
    Shape {
        name: "LessonCosts",
        fields: &[("last_30_days", "Spent"), ("set_aside_tokens", "integer")],
    },
    Shape {
        name: "GoOnRequest",
        fields: &[("cluster_id", "?string|null")],
    },
    Shape {
        name: "GoodState",
        fields: &[
            ("state_id", "string"),
            ("why", "string"),
            ("items", "object"),
            ("through", "integer"),
            ("experiment_id", "string|null"),
            ("made_at", "string"),
        ],
    },
    Shape {
        name: "GraphEdge",
        fields: &[("from", "string"), ("to", "string"), ("kind", "string")],
    },
    Shape {
        name: "GraphNode",
        fields: &[
            ("note_id", "string"),
            ("rel_path", "string"),
            ("title", "string"),
            ("layer", "string"),
            ("about", "string|null"),
            ("tags", "[string]"),
            ("pinned", "boolean"),
            ("ai_visible", "boolean"),
            ("probation", "boolean"),
            ("valid_to", "string|null"),
            ("updated_at", "string"),
        ],
    },
    Shape {
        name: "GraphRequest",
        fields: &[("project_id", "string"), ("limit", "?integer")],
    },
    Shape {
        name: "InARow",
        fields: &[("model", "integer"), ("all", "integer")],
    },
    Shape {
        name: "LastGood",
        fields: &[
            ("state", "GoodState|null"),
            ("since", "SinceGood|null"),
            ("due", "string|null"),
            ("compared", "Compared|null"),
            ("back", "WayBack|null"),
            ("live_sha256", "string"),
        ],
    },
    Shape {
        name: "LeftPart",
        fields: &[
            ("artifact_id", "string"),
            ("code", "string"),
            ("detail", "string"),
        ],
    },
    Shape {
        name: "LiveRef",
        fields: &[("live_sha256", "string")],
    },
    Shape {
        name: "MeasuredSaving",
        fields: &[
            ("each", "SavedEachTask"),
            ("tasks", "integer"),
            ("saved", "Spent"),
        ],
    },
    Shape {
        name: "ModelName",
        fields: &[("provider_id", "string"), ("model_id", "string")],
    },
    Shape {
        name: "MonthResult",
        fields: &[
            ("from_utc", "string"),
            ("to_utc", "string"),
            ("spent", "Spent"),
            ("saved", "Spent"),
            ("measure", "string"),
            ("result", "number"),
        ],
    },
    Shape {
        name: "NewPlace",
        fields: &[("place", "Place"), ("key", "?string")],
    },
    Shape {
        name: "NoteGraph",
        fields: &[
            ("nodes", "[GraphNode]"),
            ("edges", "[GraphEdge]"),
            ("left_out", "integer"),
            ("edges_left_out", "integer"),
        ],
    },
    Shape {
        name: "PlaceRef",
        fields: &[("name", "string")],
    },
    Shape {
        name: "PlaceRemoved",
        fields: &[("name", "string")],
    },
    Shape {
        name: "PlaceRun",
        fields: &[
            ("command_id", "string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("place", "string"),
            ("argv", "[string]"),
            ("folder", "?string"),
            ("wall_ms", "?integer"),
            ("approval_id", "?string"),
        ],
    },
    Shape {
        name: "RestoreDone",
        fields: &[
            ("restore_id", "string"),
            ("state_id", "string"),
            ("why", "string"),
            ("parts", "[RestoredPart]"),
            ("left", "[LeftPart]"),
        ],
    },
    Shape {
        name: "RestoredPart",
        fields: &[
            ("artifact_id", "string"),
            ("from_sha256", "string|null"),
            ("to_sha256", "string|null"),
        ],
    },
    Shape {
        name: "RolloutStory",
        fields: &[
            ("candidate_id", "string"),
            ("artifact_id", "string"),
            ("artifact_type", "string"),
            ("status", "CandidateStatus"),
            ("reason", "string|null"),
            ("way", "RolloutWay|null"),
            ("watched", "ShadowSeen"),
            ("before_sha256", "string|null"),
            ("later", "[string]"),
            ("is_damaged", "boolean"),
            ("waits_for", "string|null"),
        ],
    },
    Shape {
        name: "RolloutWay",
        fields: &[
            ("candidate_id", "string"),
            ("decided_by", "string"),
            ("decision_sha256", "string|null"),
            ("level", "integer"),
            ("pilot_project_id", "string|null"),
            ("approved_at", "string|null"),
            ("shadow_at", "string|null"),
            ("canary_at", "string|null"),
            ("promoted_at", "string|null"),
            ("undo_reason", "string|null"),
            ("look", "CanaryLook|null"),
        ],
    },
    Shape {
        name: "SavedEachTask",
        fields: &[
            ("tokens", "number"),
            ("cost_usd", "number|null"),
            ("sessions_old", "integer"),
            ("sessions_new", "integer"),
        ],
    },
    Shape {
        name: "ServedVersion",
        fields: &[
            ("artifact_id", "string"),
            ("candidate_id", "string"),
            ("sha256", "string|null"),
            ("arm", "string"),
        ],
    },
    Shape {
        name: "ServedVersions",
        fields: &[("versions", "[ServedVersion]")],
    },
    Shape {
        name: "ShadowChoice",
        fields: &[
            ("what", "string"),
            ("old_choice", "string"),
            ("new_choice", "string"),
        ],
    },
    Shape {
        name: "ShadowNote",
        fields: &[
            ("candidate_id", "string"),
            ("run_id", "string"),
            ("choices", "[ShadowChoice]"),
        ],
    },
    Shape {
        name: "ShadowRequest",
        fields: &[("candidate_id", "string"), ("pilot_project_id", "string")],
    },
    Shape {
        name: "ShadowSeen",
        fields: &[
            ("sessions", "integer"),
            ("choices", "integer"),
            ("different", "integer"),
            ("errors", "integer"),
        ],
    },
    Shape {
        name: "SinceGood",
        fields: &[
            ("changes", "[string]"),
            ("automatic", "integer"),
            ("success", "number"),
        ],
    },
    Shape {
        name: "Spent",
        fields: &[
            ("tokens", "integer"),
            ("cost_usd", "number"),
            ("is_cost_known", "boolean"),
        ],
    },
    Shape {
        name: "StateRef",
        fields: &[("state_id", "string")],
    },
    Shape {
        name: "StoredPlace",
        fields: &[("place", "Place"), ("public_key", "string|null")],
    },
    Shape {
        name: "StoredPlaces",
        fields: &[("places", "[StoredPlace]")],
    },
    Shape {
        name: "TraceExport",
        fields: &[("run_id", "string"), ("agreed_sha256", "string")],
    },
    Shape {
        name: "TraceExported",
        fields: &[
            ("run_id", "string"),
            ("host", "string"),
            ("spans", "integer"),
            ("taken", "integer"),
            ("outcome", "string"),
            ("http_status", "integer|null"),
            ("reason", "string|null"),
            ("rejected", "integer"),
        ],
    },
    Shape {
        name: "TraceList",
        fields: &[
            ("project_id", "?string|null"),
            ("limit", "?integer"),
            ("cursor", "?string|null"),
        ],
    },
    Shape {
        name: "TraceLook",
        fields: &[("run_id", "string")],
    },
    Shape {
        name: "TracePage",
        fields: &[("items", "[TraceSummary]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "TraceParcel",
        fields: &[
            ("run_id", "string"),
            ("host", "string"),
            ("path", "string"),
            ("key_name", "string|null"),
            ("key_header", "string|null"),
            ("spans", "integer"),
            ("attributes", "[string]"),
            ("spans_left_out", "integer"),
            ("attributes_left_out", "integer"),
            ("events_left_out", "integer"),
            ("bodies", "[string]"),
            ("sha256", "string"),
        ],
    },
    Shape {
        name: "TraceSummary",
        fields: &[
            ("trace_id", "string"),
            ("session_id", "string|null"),
            ("project_id", "string|null"),
            ("turn_index", "integer|null"),
            ("name", "string"),
            ("spans", "integer"),
            ("errors", "integer"),
            ("wall_ms", "integer"),
            ("ended_utc", "string"),
        ],
    },
    Shape {
        name: "TrialAccount",
        fields: &[
            ("trial_id", "string"),
            ("cluster_id", "string"),
            ("artifact_id", "string"),
            ("begun_at", "string"),
            ("candidate_id", "string|null"),
            ("status", "CandidateStatus|null"),
            ("exempt_reason", "string|null"),
            ("cost", "Spent"),
            ("set_aside_tokens", "integer"),
            ("reading_minutes", "number"),
            ("saving", "MeasuredSaving|null"),
        ],
    },
    Shape {
        name: "TurnList",
        fields: &[
            ("session_id", "string"),
            ("limit", "?integer"),
            ("cursor", "?string|null"),
        ],
    },
    Shape {
        name: "TurnPage",
        fields: &[("items", "[TurnSummary]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "TurnSummary",
        fields: &[
            ("snapshot_id", "string"),
            ("turn_index", "integer"),
            ("parent_snapshot_id", "string|null"),
            ("created_utc", "string"),
            ("model_id", "string"),
            ("git_branch", "string|null"),
            ("git_head_sha", "string|null"),
            ("context_budget", "any"),
            ("hooks", "integer"),
            ("is_compacted", "boolean"),
        ],
    },
    Shape {
        name: "UndoRequest",
        fields: &[
            ("candidate_id", "string"),
            ("reason", "string"),
            ("with_later", "?boolean"),
            ("edited_sha256", "?string|null"),
        ],
    },
    Shape {
        name: "WayBack",
        fields: &[("parts", "[RestoredPart]"), ("left", "[LeftPart]")],
    },
    Shape {
        name: "CriticQuestion",
        fields: &[("goal", "string")],
    },
    Shape {
        name: "EndOfRun",
        fields: &[
            ("arena_run_id", "string"),
            ("finished_utc", "string"),
            ("journal_sha256", "string"),
            ("report", "?any"),
        ],
    },
    Shape {
        name: "EvaluateRequest",
        fields: &[
            ("candidate_id", "string"),
            ("experiment_id", "string"),
            ("is_last", "?boolean"),
        ],
    },
    Shape {
        name: "Evaluated",
        fields: &[("decision", "GateDecision"), ("proposal", "Proposal")],
    },
    Shape {
        name: "JudgeRequest",
        fields: &[("exam_id", "string"), ("run_id", "string")],
    },
    Shape {
        name: "Look",
        fields: &[
            ("experiment_id", "string"),
            ("split", "string"),
            ("candidate_sha256", "string"),
            ("suite_sha256", "string"),
        ],
    },
    Shape {
        name: "LookRequest",
        fields: &[
            ("candidate_id", "string"),
            ("experiment_id", "string"),
            ("split", "string"),
            ("suite_sha256", "string"),
        ],
    },
    Shape {
        name: "OwnerBudget",
        fields: &[
            ("fits", "boolean"),
            ("refusal", "BudgetRefusal|null"),
            ("provider_day", "BudgetTotals"),
            ("day", "BudgetTotals"),
            ("month", "BudgetTotals"),
            ("later_day", "string|null"),
            ("later_month", "string|null"),
            ("limits", "[LimitShown]"),
            ("keys", "[KeyUse]"),
        ],
    },
    Shape {
        name: "KeyUse",
        fields: &[
            ("provider_id", "string"),
            ("key", "string"),
            ("requests", "integer"),
        ],
    },
    Shape {
        name: "OwnerBudgetWish",
        fields: &[
            ("provider_id", "string"),
            ("tokens_high", "integer"),
            ("cost_usd_high", "?number|null"),
        ],
    },
    Shape {
        name: "BudgetWish",
        fields: &[
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("attempt", "integer"),
            ("provider_id", "string"),
            ("tokens_high", "integer"),
            ("cost_usd_high", "?number|null"),
            ("turn", "?integer"),
            ("model_id", "?string"),
        ],
    },
    Shape {
        name: "CandidateRejection",
        fields: &[
            ("candidate_id", "string"),
            ("reason", "string"),
            ("is_untried", "?boolean"),
        ],
    },
    Shape {
        name: "CandidatesRequest",
        fields: &[
            ("limit", "integer"),
            ("cursor", "?string|null"),
            ("artifact_id", "?string|null"),
            ("cluster_id", "?string|null"),
            ("status", "?CandidateStatus|null"),
        ],
    },
    Shape {
        name: "ChangeAuthor",
        fields: &[
            ("provider_id", "string"),
            ("model_id", "string"),
            ("version", "string"),
            ("quantization", "?string|null"),
        ],
    },
    Shape {
        name: "ChangeSize",
        fields: &[("files", "integer"), ("lines", "integer")],
    },
    Shape {
        name: "ChangesRequest",
        fields: &[("run_id", "string"), ("since", "?string")],
    },
    Shape {
        name: "CodeChanges",
        fields: &[
            ("mark", "string"),
            ("is_known", "boolean"),
            ("files", "[MovedFile]"),
        ],
    },
    Shape {
        name: "CodeFound",
        fields: &[("found", "[CodeSymbol]"), ("reads", "[string]")],
    },
    Shape {
        name: "CodeGap",
        fields: &[("path", "string"), ("kind", "string"), ("line", "integer")],
    },
    Shape {
        name: "CodeGraph",
        fields: &[
            ("files", "integer"),
            ("read", "integer"),
            ("removed", "integer"),
            ("is_complete", "boolean"),
            ("gap_count", "integer"),
            ("gaps", "[CodeGap]"),
            ("duration_ms", "integer"),
        ],
    },
    Shape {
        name: "CodeImpact",
        fields: &[
            ("asked", "[SymbolPlace]"),
            ("callers", "[CodeUse]"),
            ("tests", "[CodeUse]"),
            ("more_test_files", "[string]"),
            ("is_complete", "boolean"),
            ("gaps", "[CodeGap]"),
            ("gap_count", "integer"),
            ("is_cut", "boolean"),
        ],
    },
    Shape {
        name: "CodeRun",
        fields: &[("run_id", "string")],
    },
    Shape {
        name: "CodeSearch",
        fields: &[
            ("run_id", "string"),
            ("text", "string"),
            ("limit", "integer"),
        ],
    },
    Shape {
        name: "CodeSymbol",
        fields: &[
            ("path", "string"),
            ("symbol", "string"),
            ("kind", "string"),
            ("line", "integer"),
        ],
    },
    Shape {
        name: "CodeUse",
        fields: &[
            ("path", "string"),
            ("symbol", "string"),
            ("kind", "string|null"),
            ("line", "integer"),
            ("hop", "integer"),
            ("is_sure", "boolean"),
        ],
    },
    Shape {
        name: "CommandText",
        fields: &[("argv", "?[string]"), ("shell", "?string")],
    },
    Shape {
        name: "CountedCode",
        fields: &[("code", "string"), ("times", "integer")],
    },
    Shape {
        name: "CountRequest",
        fields: &[
            ("profile_id", "?string|null"),
            ("text", "string"),
            ("serialized", "?boolean"),
            ("text_class", "?string|null"),
            ("calibrated", "?CalibratedModel|null"),
        ],
    },
    Shape {
        name: "CronPage",
        fields: &[
            ("items", "[CronJob]"),
            ("unreadable", "[UnreadableJob]"),
            ("next_cursor", "string|null"),
        ],
    },
    Shape {
        name: "DecidedChecks",
        fields: &[
            ("kind", "string"),
            ("is_required", "boolean"),
            ("outcome", "string"),
            ("times", "integer"),
        ],
    },
    Shape {
        name: "DeviceDrop",
        fields: &[("command_id", "?string"), ("device_id", "string")],
    },
    Shape {
        name: "DeviceDropped",
        fields: &[("device_id", "string"), ("ended_approvals", "integer")],
    },
    Shape {
        name: "DeviceInvitation",
        fields: &[("code", "string"), ("expires_at", "string")],
    },
    Shape {
        name: "DevicePaired",
        fields: &[
            ("invitation", "DeviceInvitation|null"),
            ("device", "PairedDevice|null"),
            ("device_token", "string|null"),
        ],
    },
    Shape {
        name: "DevicePairing",
        fields: &[
            ("invitation", "?string"),
            ("name", "?string"),
            ("device_id", "?string"),
            ("acts_for_owner", "?boolean"),
        ],
    },
    Shape {
        name: "DeviceProof",
        fields: &[("device_token", "string")],
    },
    Shape {
        name: "DiscoverRequest",
        fields: &[
            ("root", "string"),
            ("model_id", "?string|null"),
            ("samples", "?[ParitySample]"),
        ],
    },
    Shape {
        name: "DispatchRequest",
        fields: &[("run_id", "string"), ("effect_id", "string")],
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
        name: "FileEdit",
        fields: &[("at", "integer"), ("gone", "integer"), ("text", "string")],
    },
    Shape {
        name: "FileToChange",
        fields: &[
            ("before_sha256", "string|null"),
            ("after_sha256", "string"),
            ("edit", "?FileEdit"),
            ("why", "?string"),
        ],
    },
    Shape {
        name: "FilesChange",
        fields: &[("tool", "string"), ("files", "[FileToChange]")],
    },
    Shape {
        name: "EarlierText",
        fields: &[("path", "string"), ("text", "string")],
    },
    Shape {
        name: "EffectIntent",
        fields: &[
            ("kind", "string"),
            ("target", "string"),
            ("before_sha256", "?string|null"),
            ("after_sha256", "?string|null"),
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
        name: "EndedCandidate",
        fields: &[
            ("candidate_id", "string"),
            ("status", "CandidateStatus"),
            ("reason", "string"),
        ],
    },
    Shape {
        name: "EntryCopy",
        fields: &[("entry_id", "string"), ("session_id", "string")],
    },
    Shape {
        name: "EntryHit",
        fields: &[
            ("entry_id", "string"),
            ("session_id", "string"),
            ("project_id", "string"),
            ("git_branch", "string|null"),
            ("surface", "Surface"),
            ("turn_index", "integer"),
            ("role", "SessionRole"),
            ("created_at", "string"),
            ("passage", "string"),
            ("start", "integer"),
            ("end", "integer"),
            ("score", "ScoreParts"),
            ("also_in", "[EntryCopy]"),
        ],
    },
    Shape {
        name: "EntryPage",
        fields: &[("items", "[EntryHit]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "EntryPlace",
        fields: &[
            ("entry_id", "string"),
            ("session_id", "string"),
            ("project_id", "string"),
            ("surface", "Surface"),
            ("turn_index", "integer"),
            ("role", "SessionRole"),
            ("content_sha256", "string"),
            ("created_at", "string"),
        ],
    },
    Shape {
        name: "EntryNode",
        fields: &[
            ("seq", "integer"),
            ("entry", "EntryRecord"),
            ("run_id", "string|null"),
            ("message", "[string]|null"),
        ],
    },
    Shape {
        name: "EntryNodes",
        fields: &[("nodes", "[EntryNode]"), ("open_runs", "[string]")],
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
        name: "EntryRequest",
        fields: &[
            ("entry_id", "string"),
            ("project_id", "?string|null"),
            ("all_projects", "?boolean"),
            ("may_leave", "?boolean"),
        ],
    },
    Shape {
        name: "EntrySearch",
        fields: &[
            ("project_id", "?string|null"),
            ("all_projects", "?boolean"),
            ("query", "string"),
            ("limit", "integer"),
            ("session_id", "?string|null"),
            ("except_session_id", "?string|null"),
            ("may_leave", "?boolean"),
            ("roles", "?[SessionRole]|null"),
            ("git_branch", "?string|null"),
            ("since", "?string|null"),
            ("until", "?string|null"),
            ("outcome", "?TerminalState|null"),
            ("cursor", "?string|null"),
            ("rules", "?SearchRules|null"),
        ],
    },
    Shape {
        name: "EventReceipt",
        fields: &[
            ("run_id", "string"),
            ("run_seq", "integer"),
            ("state", "string"),
            ("effect_ids", "[string]"),
            ("message", "?string"),
            ("entry_id", "?string"),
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
        name: "ExamBegun",
        fields: &[("exam_id", "string"), ("began_at", "string")],
    },
    Shape {
        name: "ExamEnd",
        fields: &[("exam_id", "string"), ("speed", "AbilitySpeed")],
    },
    Shape {
        name: "ExamFamily",
        fields: &[
            ("name", "AbilityFamily"),
            ("time_limit_s", "integer"),
            ("token_limit", "integer"),
            ("attempts", "integer"),
            ("decides", "integer|null"),
        ],
    },
    Shape {
        name: "ExamPlan",
        fields: &[("suite", "ExerciseSuite"), ("families", "[ExamFamily]")],
    },
    Shape {
        name: "ExamResult",
        fields: &[
            ("receipt", "AbilityReceipt"),
            ("receipt_sha256", "string"),
            ("recorded_at", "string"),
            ("kept", "integer"),
        ],
    },
    Shape {
        name: "ExecutionReport",
        fields: &[
            ("job_id", "string"),
            ("scheduled_utc", "string"),
            ("status", "CronStatus"),
            ("at_utc", "string"),
            ("lease_epoch", "?integer|null"),
            ("next_run_utc", "?string|null"),
            ("answers_utc", "?string"),
            ("tokens_used", "?integer|null"),
            ("delivery_status", "?string|null"),
            ("summary", "?any"),
        ],
    },
    Shape {
        name: "Exercise",
        fields: &[
            ("task_family", "AbilityFamily"),
            ("exercise", "integer"),
            ("counts", "boolean"),
            ("prompt", "string"),
            ("files", "[ExerciseFile]"),
            ("language", "string"),
            ("time_limit_s", "integer"),
            ("token_limit", "integer"),
        ],
    },
    Shape {
        name: "ExerciseAgain",
        fields: &[("task_family", "AbilityFamily"), ("exercise", "integer")],
    },
    Shape {
        name: "ExerciseAnswer",
        fields: &[("exercise", "Exercise|null")],
    },
    Shape {
        name: "ExerciseFile",
        fields: &[("path", "string"), ("text", "string")],
    },
    Shape {
        name: "ExerciseRequest",
        fields: &[("exam_id", "string"), ("again", "?ExerciseAgain")],
    },
    Shape {
        name: "ExerciseSuite",
        fields: &[("version", "string"), ("sha256", "string")],
    },
    Shape {
        name: "ExerciseVerdict",
        fields: &[
            ("task_family", "AbilityFamily"),
            ("exercise", "integer"),
            ("counts", "boolean"),
            ("passed", "boolean"),
            ("why", "string|null"),
        ],
    },
    Shape {
        name: "ExperimentRef",
        fields: &[("experiment_id", "string")],
    },
    Shape {
        name: "FinishRequest",
        fields: &[
            ("run_id", "string"),
            ("receipt", "ResultReceipt"),
            ("used", "?UsedInRun"),
        ],
    },
    Shape {
        name: "FlagPage",
        fields: &[("items", "[FeatureFlag]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "FlagRef",
        fields: &[("flag_id", "string"), ("model_id", "string")],
    },
    Shape {
        name: "FlagSetting",
        fields: &[
            ("flag_id", "string"),
            ("model_id", "string"),
            ("value", "FlagValue"),
            ("default_value", "FlagValue"),
            ("proven_benefit", "boolean"),
            ("evidence_run_id", "?string"),
            ("expected", "?string"),
        ],
    },
    Shape {
        name: "Findings",
        fields: &[
            ("after", "integer"),
            ("through", "integer"),
            ("events", "[NewTelemetry]"),
        ],
    },
    Shape {
        name: "FindingsKept",
        fields: &[("is_kept", "boolean")],
    },
    Shape {
        name: "ForkRequest",
        fields: &[
            ("source_id", "string"),
            ("at_turn", "integer"),
            ("at_entry", "?string|null"),
            ("new_id", "?string|null"),
        ],
    },
    Shape {
        name: "GapCount",
        fields: &[("gap_signature", "string"), ("count", "integer")],
    },
    Shape {
        name: "GivenAnswer",
        fields: &[
            ("approval_id", "string"),
            ("summary", "string"),
            ("status", "string"),
            ("answered_by", "Answerer|null"),
            ("surface", "string|null"),
            ("used_at", "string|null"),
            ("review", "ReviewNote|null"),
        ],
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
        name: "HardwareAnswer",
        fields: &[
            ("newest", "HardwareNewest|null"),
            ("is_damaged", "boolean"),
            ("limits", "AtOnce"),
            ("at_once", "AtOnce"),
        ],
    },
    Shape {
        name: "HardwareNewest",
        fields: &[
            ("profile", "HardwareProfile"),
            ("recorded_at", "string"),
            ("age_seconds", "integer|null"),
            ("changed", "[string]"),
        ],
    },
    Shape {
        name: "HardwareRecorded",
        fields: &[
            ("profile_sha256", "string"),
            ("recorded_at", "string"),
            ("kept", "integer"),
        ],
    },
    Shape {
        name: "Health",
        fields: &[
            ("status", "string"),
            ("instance_id", "string"),
            ("server_version", "string"),
            ("clients", "integer"),
            ("troubles", "[Trouble]"),
        ],
    },
    Shape {
        name: "Trouble",
        fields: &[
            ("code", "string"),
            ("artifact_id", "string|null"),
            ("candidate_id", "string|null"),
            ("detail", "string"),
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
            ("expected", "?string|null"),
        ],
    },
    Shape {
        name: "IdeaPage",
        fields: &[("items", "[IdeaCard]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "HistoryRequest",
        fields: &[
            ("job_id", "string"),
            ("status", "?CronStatus"),
            ("before_utc", "?string"),
            ("limit", "?integer"),
        ],
    },
    Shape {
        name: "ImpactRequest",
        fields: &[
            ("run_id", "string"),
            ("paths", "?[string]"),
            ("symbols", "?[string]"),
            ("hops", "integer"),
            ("before", "?[EarlierText]"),
        ],
    },
    Shape {
        name: "IndexSync",
        fields: &[
            ("indexed", "integer"),
            ("removed", "integer"),
            ("wanted", "[string]"),
            ("refused", "[RefusedNote]"),
            ("projects", "[string]"),
        ],
    },
    Shape {
        name: "JobPause",
        fields: &[("job_id", "string"), ("expected", "?boolean")],
    },
    Shape {
        name: "JobResume",
        fields: &[
            ("job_id", "string"),
            ("expected", "?boolean"),
            ("next_run_utc", "?string"),
            ("replaces_utc", "?string"),
        ],
    },
    Shape {
        name: "JobTrigger",
        fields: &[("job_id", "string"), ("event", "?string")],
    },
    Shape {
        name: "JudgedFile",
        fields: &[
            ("name", "string"),
            ("content", "string"),
            ("runs", "boolean"),
        ],
    },
    Shape {
        name: "LatestHandoff",
        fields: &[("session_id", "string")],
    },
    Shape {
        name: "LeftOut",
        fields: &[("what", "string"), ("count", "integer")],
    },
    Shape {
        name: "CountedExercises",
        fields: &[
            ("task_family", "AbilityFamily"),
            ("attempts", "integer"),
            ("passed", "integer"),
            ("lower_bound", "number"),
        ],
    },
    Shape {
        name: "LevelEvidence",
        fields: &[
            ("measurements", "integer"),
            ("broken_off", "integer"),
            ("exercises", "[CountedExercises]"),
        ],
    },
    Shape {
        name: "LevelLowered",
        fields: &[
            ("level", "integer"),
            ("reason", "string"),
            ("lowered_at", "string"),
        ],
    },
    Shape {
        name: "LevelRequest",
        fields: &[
            ("provider_id", "string"),
            ("model_id", "string"),
            ("version", "string"),
            ("quantization", "?string|null"),
            ("level", "integer"),
            ("reason", "string"),
        ],
    },
    Shape {
        name: "LimitShown",
        fields: &[("path", "string"), ("value", "any"), ("set_by", "string")],
    },
    Shape {
        name: "LinesRequest",
        fields: &[
            ("run_id", "string"),
            ("path", "string"),
            ("from", "integer"),
            ("count", "integer"),
        ],
    },
    Shape {
        name: "Listing",
        fields: &[("limit", "?integer"), ("cursor", "?string|null")],
    },
    Shape {
        name: "MessageEntry",
        fields: &[
            ("parent_entry_id", "?string|null"),
            ("turn_index", "integer"),
            ("role", "string"),
            ("body", "string"),
        ],
    },
    Shape {
        name: "MessageIntent",
        fields: &[
            ("content", "?string|null"),
            ("entry", "?MessageEntry|null"),
            ("delivers", "?string|null"),
        ],
    },
    Shape {
        name: "LockHolder",
        fields: &[("holder", "Holder|null")],
    },
    Shape {
        name: "Holder",
        fields: &[("owner", "string"), ("since_utc", "string")],
    },
    Shape {
        name: "LockName",
        fields: &[("kind", "string"), ("name", "string")],
    },
    Shape {
        name: "LockRelease",
        fields: &[
            ("command_id", "?string"),
            ("locks", "[LockName]"),
            ("owner", "string"),
        ],
    },
    Shape {
        name: "LockReleased",
        fields: &[("released", "boolean")],
    },
    Shape {
        name: "LockReply",
        fields: &[
            ("locks", "[LockName]"),
            ("is_new", "boolean"),
            ("trial", "Trial|null"),
        ],
    },
    Shape {
        name: "LockRequest",
        fields: &[
            ("command_id", "?string"),
            ("locks", "[LockName]"),
            ("owner", "string"),
            ("wait_ms", "?integer"),
            ("trial", "?TrialRequest"),
        ],
    },
    Shape {
        name: "Machine",
        fields: &[
            ("memory", "string|null"),
            ("memory_free_percent", "integer|null"),
            ("memory_total_bytes", "integer|null"),
            ("load_per_core", "number|null"),
            ("gpu_busy_percent", "integer|null"),
            ("power", "string"),
            ("battery_percent", "integer|null"),
            ("heat", "string|null"),
            ("foreground_runs", "integer"),
            ("background_waits_for", "[string]"),
            ("away", "AwayMode"),
        ],
    },
    Shape {
        name: "ModelLevel",
        fields: &[
            ("level", "integer"),
            ("reason", "string"),
            ("text", "string"),
            ("held_by", "[string]"),
            ("evidence", "LevelEvidence|null"),
            ("failed_in_a_row", "[string]"),
            ("newest", "ModelNewest|null"),
            ("rules", "AbilityRules|null"),
        ],
    },
    Shape {
        name: "ModelNewest",
        fields: &[
            ("receipt", "AbilityReceipt"),
            ("recorded_at", "string"),
            ("age_seconds", "integer|null"),
            ("lowered", "LevelLowered|null"),
        ],
    },
    Shape {
        name: "ModelRequest",
        fields: &[
            ("provider_id", "string"),
            ("model_id", "string"),
            ("version", "string"),
            ("quantization", "?string|null"),
        ],
    },
    Shape {
        name: "MovedFile",
        fields: &[("path", "string"), ("fate", "string")],
    },
    Shape {
        name: "NamedFile",
        fields: &[("name", "string"), ("content", "string")],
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
            ("trigger", "CronTrigger"),
            ("timezone", "string"),
            ("origin_kind", "CronOriginKind"),
            ("blueprint_sha256", "string"),
            ("delivery_channel", "?string|null"),
            ("quiet_hours", "?QuietHours|null"),
            ("missed_run_policy", "string"),
            ("permissions", "[PermissionGrant]"),
            ("next_run_utc", "?string|null"),
        ],
    },
    Shape {
        name: "JobProposal",
        fields: &[
            ("command_id", "?string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("job", "ProposedJob"),
        ],
    },
    Shape {
        name: "ProposedJob",
        fields: &[
            ("name", "string"),
            ("trigger", "CronTrigger"),
            ("timezone", "string"),
            ("blueprint_sha256", "string"),
            ("delivery_channel", "?string|null"),
            ("quiet_hours", "?QuietHours|null"),
            ("missed_run_policy", "string"),
            ("permissions", "[PermissionGrant]"),
            ("next_run_utc", "?string|null"),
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
            ("prompt_tokens", "?integer|null"),
            ("cached_tokens", "?integer|null"),
            ("completion_tokens", "?integer|null"),
            ("predicted_tokens", "?integer|null"),
            ("wall_ms", "?integer|null"),
            ("ttft_ms", "?integer|null"),
            ("decode_tps", "?number|null"),
            ("metadata", "any"),
        ],
    },
    Shape {
        name: "NoteApproval",
        fields: &[
            ("note_id", "string"),
            ("content_sha256", "string"),
            ("sessions", "?[string]|null"),
        ],
    },
    Shape {
        name: "NoteDraft",
        fields: &[
            ("note_id", "string"),
            ("rel_path", "string"),
            ("source_sha256", "string"),
            ("project_id", "string"),
            ("layer", "MemoryLayer"),
            ("title", "string"),
            ("about", "?string|null"),
            ("body", "string"),
            ("tags", "[string]"),
            ("valid_from", "string"),
            ("valid_to", "?string|null"),
            ("expired_reason", "?string|null"),
            ("replaces", "[string]"),
            ("derived_from", "[string]"),
            ("pinned", "boolean"),
            ("ai_visible", "boolean"),
            ("probation", "boolean"),
            ("origin_id", "string"),
            ("evidence", "[EvidenceHandle]"),
            ("confidence", "number"),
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
            ("among", "?[string]|null"),
            ("rules", "?SearchRules|null"),
        ],
    },
    Shape {
        name: "ObserveRequest",
        fields: &[("limit", "integer")],
    },
    Shape {
        name: "ObservedRun",
        fields: &[
            ("seq", "integer"),
            ("run_id", "string"),
            ("task_id", "string"),
            ("went_on_as", "string|null"),
            ("is_helper", "boolean"),
            ("conversation_id", "string"),
            ("project_id", "string|null"),
            ("mode", "string"),
            ("came_from", "[string]"),
            ("state", "string"),
            ("state_reason", "string|null"),
            ("ended_utc", "string"),
            ("wall_ms", "integer|null"),
            ("provider_id", "string|null"),
            ("model_id", "string|null"),
            ("task_class", "string|null"),
            ("language", "string|null"),
            ("project_type", "string|null"),
            ("policy", "string|null"),
            ("prompt_tokens", "integer|null"),
            ("cached_tokens", "integer|null"),
            ("completion_tokens", "integer|null"),
            ("cost_usd", "number|null"),
            ("turns", "integer"),
            ("compactions", "integer"),
            ("repairs", "integer"),
            ("checks", "[DecidedChecks]"),
            ("retries", "[CountedCode]"),
            ("refused_answers", "[CountedCode]"),
            ("asked_filters", "[CountedCode]"),
            ("steps", "[ObservedStep]"),
            ("used", "UsedParts|null"),
            ("same_request_as", "string|null"),
            ("same_work_as", "string|null"),
        ],
    },
    Shape {
        name: "ObservedStep",
        fields: &[
            ("tool", "string"),
            ("code", "string|null"),
            ("times", "integer"),
            ("is_last", "boolean"),
            ("total_ms", "integer"),
            ("longest_ms", "integer"),
        ],
    },
    Shape {
        name: "OpenQuestions",
        fields: &[
            ("questions", "[ApprovalQuestion]"),
            ("tampered", "[string]"),
            ("fault", "string|null"),
        ],
    },
    Shape {
        name: "NoteRejection",
        fields: &[
            ("note_id", "string"),
            ("content_sha256", "string"),
            ("reason", "string"),
        ],
    },
    Shape {
        name: "NoteStamp",
        fields: &[("note_id", "string"), ("source_sha256", "string")],
    },
    Shape {
        name: "OrganArchived",
        fields: &[("artifact_id", "string"), ("archived_sha256", "string")],
    },
    Shape {
        name: "OrganAccounts",
        fields: &[("items", "[OrganMetrics]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "OrganPage",
        fields: &[
            ("items", "[string]"),
            ("disabled", "[string]"),
            ("next_cursor", "string|null"),
        ],
    },
    Shape {
        name: "OrganPin",
        fields: &[
            ("command_id", "?string"),
            ("organ_id", "string"),
            ("pinned", "boolean"),
        ],
    },
    Shape {
        name: "OrganReport",
        fields: &[
            ("command_id", "?string"),
            ("organ_id", "string"),
            ("organ_kind", "string"),
            ("provenance", "string"),
            ("state", "string"),
            ("state_since_utc", "string"),
            ("invocations_30d", "integer"),
            ("errors_30d", "integer"),
            ("avg_prompt_tokens", "integer"),
            ("avg_wall_ms", "integer"),
            ("last_used_utc", "?string|null"),
            ("installed_sha256", "string"),
        ],
    },
    Shape {
        name: "OrganRestored",
        fields: &[("artifact_id", "string"), ("restored", "boolean")],
    },
    Shape {
        name: "OrganUsageSince",
        fields: &[("since_utc", "string")],
    },
    Shape {
        name: "OrganUse",
        fields: &[
            ("organ_id", "string"),
            ("uses", "integer"),
            ("errors", "integer"),
            ("wrong", "integer"),
            ("missed", "integer"),
            ("offered", "integer"),
            ("avg_prompt_tokens", "integer|null"),
            ("avg_wall_ms", "integer|null"),
            ("last_used_utc", "string|null"),
            ("last_used_by_cron_utc", "string|null"),
        ],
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
        name: "OutboxPending",
        fields: &[
            ("target", "string"),
            ("limit", "integer"),
            ("after", "?string"),
        ],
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
        name: "OutputRequest",
        fields: &[
            ("run_id", "string"),
            ("sha256", "string"),
            ("room", "integer"),
        ],
    },
    Shape {
        name: "PairedDevice",
        fields: &[
            ("device_id", "string"),
            ("name", "string"),
            ("paired_at", "string"),
            ("acts_for_owner", "boolean"),
        ],
    },
    Shape {
        name: "PairedDevices",
        fields: &[("devices", "[PairedDevice]")],
    },
    Shape {
        name: "ParitySample",
        fields: &[
            ("text_class", "string"),
            ("input", "string"),
            ("tokens", "integer"),
        ],
    },
    Shape {
        name: "PartAnswer",
        fields: &[
            ("end", "string"),
            ("answer", "any"),
            ("refusal", "PartRefusal|null"),
            ("duration_ms", "integer"),
        ],
    },
    Shape {
        name: "PartQuestion",
        fields: &[
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("artifact_id", "string"),
            ("sha256", "string"),
            ("input", "any"),
            ("wall_ms", "?integer"),
        ],
    },
    Shape {
        name: "PartRefusal",
        fields: &[("code", "string"), ("message", "string")],
    },
    Shape {
        name: "PatchProposal",
        fields: &[
            ("before_sha256", "string"),
            ("after_sha256", "string"),
            ("at", "integer"),
            ("remove", "integer"),
            ("insert_hex", "string"),
            ("diff", "string"),
            ("added", "integer"),
            ("removed", "integer"),
            ("near", "[AnchoredLine]"),
            ("remarks", "[string]"),
        ],
    },
    Shape {
        name: "PatchRequest",
        fields: &[
            ("run_id", "string"),
            ("path", "string"),
            ("base_sha256", "string"),
            ("edits", "[any]"),
        ],
    },
    Shape {
        name: "PathRef",
        fields: &[("path", "string")],
    },
    Shape {
        name: "PermissionAnswer",
        fields: &[
            ("verdict", "string"),
            ("reason", "string"),
            ("rule_id", "string"),
            ("ring", "string|null"),
            ("answered_by", "string|null"),
            ("policy_version", "string"),
            ("files", "?[JudgedFile]"),
            ("only_reads", "?boolean"),
        ],
    },
    Shape {
        name: "PermissionAsk",
        fields: &[
            ("run_id", "string"),
            ("request", "ActionRequest"),
            ("files", "?boolean"),
        ],
    },
    Shape {
        name: "ManyTexts",
        fields: &[("texts", "[string]"), ("pieces", "[TextPiece]")],
    },
    Shape {
        name: "ManyTextsShown",
        fields: &[
            ("changed", "[TextShown]"),
            ("pieces", "[TextPieceShown]"),
            ("settled", "integer"),
        ],
    },
    Shape {
        name: "TextPiece",
        fields: &[("text", "string"), ("is_awaited", "boolean")],
    },
    Shape {
        name: "TextPieceShown",
        fields: &[("text", "string"), ("is_holding", "boolean")],
    },
    Shape {
        name: "TextShown",
        fields: &[("at", "integer"), ("text", "string")],
    },
    Shape {
        name: "PlainText",
        fields: &[("text", "string")],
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
        fields: &[("items", "[NoteHeader]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "ProfilePage",
        fields: &[("items", "[ModelProfile]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "ProfileProof",
        fields: &[("profile_id", "string"), ("candidate_id", "string")],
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
            ("settings", "ProfileSettings"),
            ("expected", "?string"),
        ],
    },
    Shape {
        name: "ProfilesOfModel",
        fields: &[("model_id", "?string|null")],
    },
    Shape {
        name: "ProjectRef",
        fields: &[("project_id", "string")],
    },
    Shape {
        name: "Proposal",
        fields: &[
            ("candidate", "EvolutionCandidate"),
            ("contract", "ChangeContract"),
            ("economics", "EvolutionEconomics"),
            ("trial_id", "string"),
            ("change_key", "string"),
            ("authors", "[ChangeAuthor]"),
            ("reason", "string|null"),
            ("is_untried", "boolean"),
        ],
    },
    Shape {
        name: "ProposalPage",
        fields: &[
            ("items", "[Proposal]"),
            ("unreadable", "[UnreadableProposal]"),
            ("next_cursor", "string|null"),
        ],
    },
    Shape {
        name: "ProposeRequest",
        fields: &[
            ("trial_id", "string"),
            ("cluster_id", "string"),
            ("artifact_id", "string"),
            ("sha256", "string"),
            ("baseline_sha256", "string|null"),
            ("authors", "[ChangeAuthor]"),
            ("contract", "ChangeContract"),
            ("economics", "EvolutionEconomics"),
        ],
    },
    Shape {
        name: "Proposed",
        fields: &[
            ("candidate", "EvolutionCandidate"),
            ("contract", "ChangeContract"),
            ("economics", "EvolutionEconomics"),
            ("trial_id", "string"),
            ("change_key", "string"),
            ("authors", "[ChangeAuthor]"),
            ("reason", "string|null"),
            ("is_untried", "boolean"),
            ("no_exemption", "string|null"),
        ],
    },
    Shape {
        name: "Protocol",
        fields: &[("major", "integer"), ("minor", "integer")],
    },
    Shape {
        name: "ProviderAsk",
        fields: &[
            ("run_id", "string"),
            ("entry_id", "string"),
            ("provider", "string"),
            ("path", "string"),
            ("body", "?any"),
            ("key_name", "?string"),
        ],
    },
    Shape {
        name: "RequestBegun",
        fields: &[("run_id", "string"), ("entry_id", "string")],
    },
    Shape {
        name: "RequestKnown",
        fields: &[("is_known", "boolean")],
    },
    Shape {
        name: "ProvidersNow",
        fields: &[("providers", "[ProviderLoad]")],
    },
    Shape {
        name: "ProviderLoad",
        fields: &[
            ("provider", "string"),
            ("open", "integer"),
            ("waiting", "integer"),
        ],
    },
    Shape {
        name: "ProviderAsked",
        fields: &[("request_id", "string")],
    },
    Shape {
        name: "ProviderFailed",
        fields: &[("code", "string"), ("message", "string")],
    },
    Shape {
        name: "ProviderHeader",
        fields: &[("name", "string"), ("value", "string")],
    },
    Shape {
        name: "ProviderPiece",
        fields: &[
            ("status", "integer|null"),
            ("headers", "[ProviderHeader]"),
            ("data_base64", "string"),
            ("has_ended", "boolean"),
            ("failed", "ProviderFailed|null"),
            ("most_micro_usd", "integer|null"),
        ],
    },
    Shape {
        name: "ProviderRead",
        fields: &[
            ("run_id", "string"),
            ("request_id", "string"),
            ("wait_ms", "?integer"),
            ("stop", "?boolean"),
        ],
    },
    Shape {
        name: "NewSignIn",
        fields: &[
            ("server", "string"),
            ("resource", "string"),
            ("issuer", "string"),
            ("token_endpoint", "string"),
            ("client_id", "string"),
            ("client_secret", "?string"),
            ("secret_in_header", "?boolean"),
            ("access_token", "string"),
            ("refresh_token", "?string"),
            ("expires_in", "?integer"),
            ("scope", "?string"),
            ("audience", "?string"),
        ],
    },
    Shape {
        name: "SignedIn",
        fields: &[
            ("server", "string"),
            ("resource", "string"),
            ("issuer", "string"),
            ("scope", "string|null"),
        ],
    },
    Shape {
        name: "SignIns",
        fields: &[("servers", "[SignedIn]")],
    },
    Shape {
        name: "SignOut",
        fields: &[
            ("command_id", "?string"),
            ("server", "string"),
            ("resource", "string"),
        ],
    },
    Shape {
        name: "SignedOut",
        fields: &[("server", "string"), ("was_signed_in", "boolean")],
    },
    Shape {
        name: "ServerMessage",
        fields: &[
            ("run_id", "string"),
            ("server", "string"),
            ("resource", "string"),
            ("way", "string"),
            ("headers", "?[ProviderHeader]"),
            ("body", "?string"),
            ("key", "?NamedKey"),
        ],
    },
    Shape {
        name: "NamedKey",
        fields: &[("name", "string"), ("header", "?string")],
    },
    Shape {
        name: "ProgramStart",
        fields: &[
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("request", "ActionRequest"),
            ("approval_id", "?string"),
        ],
    },
    Shape {
        name: "ProgramStarted",
        fields: &[("server_id", "string")],
    },
    Shape {
        name: "ServerPiece",
        fields: &[
            ("status", "integer|null"),
            ("headers", "[ProviderHeader]"),
            ("data_base64", "string"),
            ("has_ended", "boolean"),
            ("failed", "ProviderFailed|null"),
        ],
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
        name: "RefusedNote",
        fields: &[
            ("note_id", "string"),
            ("rel_path", "string"),
            ("code", "string"),
            ("message", "string"),
        ],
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
        name: "RequestSent",
        fields: &[
            ("run_id", "string"),
            ("entry_id", "string"),
            ("provider", "string"),
            ("model_id", "string"),
            ("body", "string"),
            ("refusal", "?string|null"),
        ],
    },
    Shape {
        name: "RequestWeighed",
        fields: &[("is_weighed", "boolean")],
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
            ("machine", "Machine"),
        ],
    },
    Shape {
        name: "ResumeRequest",
        fields: &[("command_id", "string"), ("run_id", "string")],
    },
    Shape {
        name: "ReviewNote",
        fields: &[("model", "string"), ("reason", "string")],
    },
    Shape {
        name: "ReviewYes",
        fields: &[
            ("command_id", "?string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("request", "ActionRequest"),
            ("wall_ms", "?integer"),
            ("files", "[NamedFile]"),
            ("model", "string"),
            ("reason", "string"),
        ],
    },
    Shape {
        name: "ReviewReply",
        fields: &[
            ("run", "Run"),
            ("is_lost", "boolean"),
            ("effects", "[EffectRecord]"),
            ("approvals", "WaitingApprovals"),
        ],
    },
    Shape {
        name: "Ring0Answer",
        fields: &[
            ("is_ring0", "boolean"),
            ("checkout", "string|null"),
            ("unclear", "string|null"),
        ],
    },
    Shape {
        name: "RollUpReport",
        fields: &[("spans_moved", "integer"), ("day_rows_written", "integer")],
    },
    Shape {
        name: "RouteCharged",
        fields: &[
            ("attempts", "integer"),
            ("uncertain", "integer"),
            ("tokens", "integer"),
            ("uncertain_tokens", "integer"),
            ("cost_usd", "number|null"),
            ("cost_usd_at_most", "number|null"),
        ],
    },
    Shape {
        name: "RouteOutcome",
        fields: &[
            ("provider_id", "string"),
            ("model_id", "string"),
            ("model_revision", "string"),
            ("policy", "string"),
            ("task_class", "string"),
            ("language", "string"),
            ("project_type", "string"),
            ("tries", "integer"),
            ("verified", "integer"),
            ("cost_usd", "number|null"),
            ("wall_ms", "integer|null"),
        ],
    },
    Shape {
        name: "RouteOutcomes",
        fields: &[
            ("outcomes", "[RouteOutcome]"),
            ("looked_at_most", "integer"),
        ],
    },
    Shape {
        name: "RoutePage",
        fields: &[("items", "[RouteRecord]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "RouteQuery",
        fields: &[
            ("run_id", "?string|null"),
            ("limit", "?integer"),
            ("cursor", "?string|null"),
        ],
    },
    Shape {
        name: "RouteRecord",
        fields: &[
            ("decision", "RouteDecision"),
            ("decided_utc", "string"),
            ("state", "string"),
            ("state_reason", "string|null"),
            ("is_verified", "boolean"),
            ("wall_ms", "integer|null"),
            ("charged", "RouteCharged"),
        ],
    },
    Shape {
        name: "RunPage",
        fields: &[("runs", "[RunSummary]"), ("next_cursor", "string|null")],
    },
    Shape {
        name: "RunQuery",
        fields: &[
            ("project_id", "?string"),
            ("session_id", "?string"),
            ("open", "?boolean"),
            ("origin_id", "?string"),
            ("outcome", "?string"),
            ("git_branch", "?string"),
            ("since", "?string"),
            ("until", "?string"),
            ("cursor", "?string"),
            ("limit", "?integer"),
        ],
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
        fields: &[
            ("command_id", "string"),
            ("contract", "TaskContract"),
            ("parent_run_id", "?string"),
            ("origin_id", "?string"),
        ],
    },
    Shape {
        name: "RunSummary",
        fields: &[
            ("run_id", "string"),
            ("session_id", "string"),
            ("parent_run_id", "string|null"),
            ("project_id", "string"),
            ("goal", "string"),
            ("mode", "string"),
            ("origin_id", "string"),
            ("state", "string"),
            ("state_reason", "string|null"),
            ("created_at", "string"),
            ("updated_at", "string"),
            ("is_lost", "boolean"),
        ],
    },
    Shape {
        name: "RunWithToken",
        fields: &[("run", "Run"), ("run_token", "string")],
    },
    Shape {
        name: "SearchTexts",
        fields: &[("texts", "[string]"), ("rules", "?SearchRules|null")],
    },
    Shape {
        name: "SearchWord",
        fields: &[
            ("word", "string"),
            ("others", "[string]"),
            ("is_filler", "boolean"),
        ],
    },
    Shape {
        name: "SearchWords",
        fields: &[("texts", "[[SearchWord]]")],
    },
    Shape {
        name: "SandboxEnd",
        fields: &[
            ("end", "string"),
            ("code", "integer|null"),
            ("stdout", "SandboxOutput"),
            ("stderr", "SandboxOutput"),
            ("left_behind", "integer"),
            ("has_begun", "boolean"),
            ("duration_ms", "integer"),
            ("effect_id", "string|null"),
        ],
    },
    Shape {
        name: "SandboxOutput",
        fields: &[
            ("sha256", "string"),
            ("bytes", "integer"),
            ("is_redacted", "boolean"),
        ],
    },
    Shape {
        name: "JobStart",
        fields: &[
            ("command_id", "string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("request", "ActionRequest"),
            ("wall_ms", "?integer"),
            ("approval_id", "?string"),
        ],
    },
    Shape {
        name: "JobRecord",
        fields: &[
            ("job_id", "string"),
            ("run_id", "string"),
            ("session_id", "string"),
            ("project_id", "string"),
            ("title", "string"),
            ("state", "string"),
            ("end", "JobEnd|null"),
            ("log", "[LogPiece]"),
            ("effect_id", "string"),
            ("started_at", "string"),
            ("ended_at", "string|null"),
        ],
    },
    Shape {
        name: "JobEnd",
        fields: &[
            ("end", "string"),
            ("code", "integer|null"),
            ("duration_ms", "integer"),
        ],
    },
    Shape {
        name: "LogPiece",
        fields: &[("sha256", "string"), ("bytes", "integer")],
    },
    Shape {
        name: "JobQuery",
        fields: &[("session_id", "?string"), ("limit", "integer")],
    },
    Shape {
        name: "JobRead",
        fields: &[
            ("job_id", "string"),
            ("offset", "?integer"),
            ("limit", "integer"),
        ],
    },
    Shape {
        name: "JobOutput",
        fields: &[
            ("job", "JobRecord"),
            ("offset", "integer"),
            ("total", "integer"),
            ("data_hex", "string"),
        ],
    },
    Shape {
        name: "JobStop",
        fields: &[("command_id", "?string"), ("job_id", "string")],
    },
    Shape {
        name: "JobStopped",
        fields: &[("job_id", "string"), ("stopped", "boolean")],
    },
    Shape {
        name: "RunRenew",
        fields: &[("run_id", "string"), ("lease_epoch", "integer")],
    },
    Shape {
        name: "RunToken",
        fields: &[("run_token", "string"), ("expires_at", "string")],
    },
    Shape {
        name: "SandboxRun",
        fields: &[
            ("command_id", "string"),
            ("run_id", "string"),
            ("lease_epoch", "integer"),
            ("request", "ActionRequest"),
            ("wall_ms", "?integer"),
            ("approval_id", "?string"),
        ],
    },
    Shape {
        name: "SandboxStop",
        fields: &[
            ("command_id", "?string"),
            ("run_id", "string"),
            ("call_id", "?string"),
        ],
    },
    Shape {
        name: "SandboxStopped",
        fields: &[("run_id", "string"), ("stopped", "integer")],
    },
    Shape {
        name: "Saved",
        fields: &[("saved", "boolean")],
    },
    Shape {
        name: "SecretCommand",
        fields: &[
            ("command_id", "?string"),
            ("name", "string"),
            ("command", "[string]"),
        ],
    },
    Shape {
        name: "SecretDrop",
        fields: &[("command_id", "?string"), ("name", "string")],
    },
    Shape {
        name: "SecretDropped",
        fields: &[("name", "string"), ("deleted", "boolean")],
    },
    Shape {
        name: "SecretRef",
        fields: &[("name", "string")],
    },
    Shape {
        name: "SecretState",
        fields: &[
            ("name", "string"),
            ("is_set", "boolean"),
            ("from_command", "?boolean"),
        ],
    },
    Shape {
        name: "SecretValue",
        fields: &[("name", "string"), ("value", "string")],
    },
    Shape {
        name: "ServerOpened",
        fields: &[
            ("server_id", "string"),
            ("language", "string"),
            ("root", "string"),
        ],
    },
    Shape {
        name: "ServerRequest",
        fields: &[("run_id", "string"), ("language", "string")],
    },
    Shape {
        name: "ServerSaid",
        fields: &[
            ("data_hex", "string"),
            ("has_ended", "boolean"),
            ("why", "string|null"),
        ],
    },
    Shape {
        name: "ServerTalk",
        fields: &[
            ("run_id", "string"),
            ("server_id", "string"),
            ("send_hex", "?string"),
            ("wait_ms", "?integer"),
            ("stop", "?boolean"),
        ],
    },
    Shape {
        name: "SessionEntries",
        fields: &[
            ("session_id", "string"),
            ("after", "integer"),
            ("limit", "integer"),
        ],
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
        fields: &[
            ("session_id", "string"),
            ("status", "string"),
            ("expected", "?string|null"),
        ],
    },
    Shape {
        name: "SettleRequest",
        fields: &[
            ("run_id", "string"),
            ("effect_id", "string"),
            ("outcome", "string"),
        ],
    },
    Shape {
        name: "ShortOutput",
        fields: &[
            ("format", "string"),
            ("text", "string"),
            ("is_whole", "boolean"),
            ("lines", "integer"),
            ("shown", "integer"),
            ("left_out", "[LeftOut]"),
        ],
    },
    Shape {
        name: "SinceRequest",
        fields: &[("since_utc", "string")],
    },
    Shape {
        name: "SignedWebhook",
        fields: &[
            ("name", "string"),
            ("id", "string"),
            ("timestamp", "string"),
            ("body_base64", "string"),
            ("signatures", "string"),
        ],
    },
    Shape {
        name: "SkippedModel",
        fields: &[("path", "string"), ("reason", "string")],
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
        name: "SwitchChange",
        fields: &[
            ("command_id", "?string"),
            ("evolution_enabled", "?boolean"),
            ("growth_enabled", "?boolean"),
        ],
    },
    Shape {
        name: "Switches",
        fields: &[
            ("evolution_enabled", "boolean"),
            ("growth_enabled", "boolean"),
            ("fault", "string|null"),
            ("autopromote", "AutoPromoteState"),
        ],
    },
    Shape {
        name: "SyncRequest",
        fields: &[
            ("project_id", "string"),
            ("present", "?[NoteStamp]|null"),
            ("notes", "?[NoteDraft]|null"),
            ("forget", "?[string]|null"),
        ],
    },
    Shape {
        name: "SymbolPlace",
        fields: &[("path", "string"), ("symbol", "string")],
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
            ("origin_id", "string"),
            ("session_hash", "string"),
            ("project_id", "string|null"),
            ("model_id", "string"),
            ("kind", "string"),
            ("failure_class", "string|null"),
            ("gap_signature", "string|null"),
            ("completion_tokens", "integer|null"),
            ("wall_ms", "integer|null"),
            ("provider_id", "string"),
            ("metadata", "any"),
        ],
    },
    Shape {
        name: "TokenizerDiscovery",
        fields: &[
            ("profiles", "[TokenizerReport]"),
            ("skipped", "[SkippedModel]"),
        ],
    },
    Shape {
        name: "TokenizerDrift",
        fields: &[
            ("provider_id", "string"),
            ("model_id", "string"),
            ("model_version", "string|null"),
            ("quantization", "string|null"),
            ("pairs", "integer"),
            ("error_before_pct", "number|null"),
            ("error_after_pct", "number|null"),
            ("margin_pct", "number|null"),
            ("is_ready", "boolean"),
            ("is_switched_on", "boolean"),
            ("in_use", "boolean"),
            ("why", "string|null"),
            ("worth_it", "integer"),
            ("worth", "TokenizerWorth"),
        ],
    },
    Shape {
        name: "TokenizerProfileList",
        fields: &[("profiles", "[TokenizerReport]")],
    },
    Shape {
        name: "TokenizerReport",
        fields: &[
            ("profile", "TokenizerProfile"),
            ("parity", "string"),
            ("needs_diagnosis", "boolean"),
        ],
    },
    Shape {
        name: "TokenizerWorth",
        fields: &[
            ("near_full", "integer"),
            ("refused", "integer"),
            ("too_early", "integer"),
        ],
    },
    Shape {
        name: "TraceRequest",
        fields: &[("trace_id", "string")],
    },
    Shape {
        name: "Trial",
        fields: &[
            ("trial_id", "string"),
            ("cluster_id", "string"),
            ("artifact_id", "string"),
            ("begun_at_ms", "integer"),
        ],
    },
    Shape {
        name: "TrialRef",
        fields: &[("candidate_id", "string"), ("experiment_id", "string")],
    },
    Shape {
        name: "TrialRequest",
        fields: &[
            ("cluster_id", "string"),
            ("artifact_id", "string"),
            ("part", "string"),
            ("run_id", "string"),
        ],
    },
    Shape {
        name: "UnreadRuns",
        fields: &[
            ("after", "integer"),
            ("runs", "[ObservedRun]"),
            ("through", "integer"),
        ],
    },
    Shape {
        name: "UnreadableJob",
        fields: &[
            ("job_id", "string"),
            ("name", "string"),
            ("enabled", "boolean"),
            ("delivery_channel", "string|null"),
            ("problem", "string"),
        ],
    },
    Shape {
        name: "UnreadableProposal",
        fields: &[
            ("candidate_id", "string"),
            ("artifact_id", "string"),
            ("cluster_id", "string"),
            ("candidate_sha256", "string"),
            ("status", "string"),
            ("problem", "string"),
        ],
    },
    Shape {
        name: "UsedFlag",
        fields: &[("flag_id", "string"), ("times", "integer")],
    },
    Shape {
        name: "UsedInRun",
        fields: &[
            ("model_id", "string"),
            ("flags", "[UsedFlag]"),
            ("parts", "[UsedPart]"),
            ("offered", "[string]"),
        ],
    },
    Shape {
        name: "UsedPart",
        fields: &[("part_id", "string"), ("tokens", "integer|null")],
    },
    Shape {
        name: "UsedParts",
        fields: &[
            ("flags", "[UsedFlag]"),
            ("parts", "[UsedPart]"),
            ("offered", "[string]"),
        ],
    },
    Shape {
        name: "Version",
        fields: &[("server_version", "string"), ("protocol", "Protocol")],
    },
    Shape {
        name: "WaitingApprovals",
        fields: &[
            ("questions", "[ApprovalQuestion]"),
            ("answers", "[GivenAnswer]"),
            ("tampered", "[string]"),
            ("fault", "string|null"),
        ],
    },
    Shape {
        name: "WebhookAnswer",
        fields: &[("is_valid", "boolean")],
    },
    Shape {
        name: "WentOn",
        fields: &[("ended", "EconomyPause|null")],
    },
    Shape {
        name: "WorkerEvent",
        fields: &[
            ("run_id", "string"),
            ("event_type", "string"),
            ("payload", "object"),
            ("handle", "?string|null"),
            ("correlation_id", "?string|null"),
            ("next_state", "?string|null"),
            ("state_reason", "?string|null"),
            ("effects", "?[EffectIntent]|null"),
            ("message", "?MessageIntent|null"),
        ],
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
