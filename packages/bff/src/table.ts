/**
 * The one table of the local API (plan Appendix C). Routes, their checks, `GET /api/v1/capabilities`, the client types and
 * docs/guides/API.md come out of it, and a test compares it with Appendix C in both directions.
 *
 * `who` says which callers may use a route at all: `public` needs no session, `session` needs a signed-in browser, and `local`
 * needs a session that was started at this computer (a paired device never gets one). The kernel still decides every right.
 * `via` names the kernel methods that answer; `missing` says why a route answers unavailable, and what is missing.
 */

export type Method = "GET" | "POST" | "PUT" | "DELETE" | "WS";
export type Who = "public" | "session" | "local";

export interface Entry {
  readonly method: Method;
  /** The whole path, as Appendix C writes it. */
  readonly path: string;
  readonly group: string;
  readonly who: Who;
  /** Served on the home-network listener too (plan Appendix C, mobile routes). */
  readonly mobile: boolean;
  /** Fields of the body. Any other field is refused. */
  readonly body: readonly string[];
  /** A change that needs a command ID. */
  readonly command: boolean;
  /** A change that needs the expected revision. */
  readonly revision: boolean;
  /** The type of the data of the answer, as the protocol names it. */
  readonly answer: string;
  /** Kernel methods that answer, in the order that they are called. */
  readonly via: readonly string[];
  /** The ports that the route needs from the command that starts the server. Without one the route answers unavailable. */
  readonly needs: readonly Need[];
  /** Why the route answers unavailable, and what is missing. Null when the route is built. */
  readonly missing: string | null;
  /** False for a route that the brief adds beyond Appendix C. */
  readonly inPlan?: boolean;
}

/** A port that the command gives to the server, and that a route cannot do without. */
export type Need = "system" | "continue" | "device";

const NONE: readonly string[] = [];
const NOTHING: readonly Need[] = [];

interface Options {
  readonly mobile?: boolean;
  readonly body?: readonly string[];
  readonly command?: boolean;
  readonly revision?: boolean;
  readonly answer?: string;
  readonly via?: readonly string[];
  readonly needs?: readonly Need[];
  readonly missing?: string | null;
  readonly inPlan?: boolean;
}

const row = (
  method: Method,
  path: string,
  group: string,
  who: Who,
  options: Options = {},
): Entry => ({
  method,
  path,
  group,
  who,
  mobile: options.mobile ?? false,
  body: options.body ?? NONE,
  command: options.command ?? false,
  revision: options.revision ?? false,
  answer: options.answer ?? "none",
  via: options.via ?? NONE,
  needs: options.needs ?? NOTHING,
  missing: options.missing ?? null,
  ...(options.inPlan === undefined ? {} : { inPlan: options.inPlan }),
});

const KERNEL_NO = (what: string): string => `the kernel has no method for ${what}`;

/** Why a port that a route needs is not there. The command that starts the server gives it. */
export const NEEDS: Readonly<Record<Need, string>> = {
  system:
    "this server has no system connection to the kernel; the command that starts it gives one",
  continue: "this server has no way to continue a session; the command that starts it gives one",
  device:
    "this server has no way to reach the kernel as a paired device; the command that starts it gives one",
};

/**
 * Why a route answers unavailable: its static reason, or the first port that it needs and the server does not have. A route
 * that is listed here answers 501 with that reason, and the capability list says the same.
 */
export function missingOf(
  entry: Entry,
  ports: {
    readonly openSystem?: unknown;
    readonly continueRun?: unknown;
    readonly openDevice?: unknown;
  },
): string | null {
  if (entry.missing !== null) return entry.missing;
  for (const need of entry.needs) {
    if (need === "system" && ports.openSystem === undefined) return NEEDS.system;
    if (need === "continue" && ports.continueRun === undefined) return NEEDS.continue;
    if (need === "device" && ports.openDevice === undefined) return NEEDS.device;
  }
  return null;
}

/** The row that a request is for, by its method and by its path: `/api/v1/runs/:id` fits `/api/v1/runs/run-1`. Null when none fits. */
export function rowOf(method: string, path: string): Entry | null {
  return (
    TABLE.find((entry) => entry.method === method && templateOf(entry.path).test(path)) ?? null
  );
}

const templateOf = (path: string): RegExp =>
  new RegExp(
    `^${path
      .split("/")
      .map((part) => (part.startsWith(":") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("/")}$`,
  );

export const TABLE: readonly Entry[] = [
  // Auth, devices and system
  row("GET", "/api/v1/health", "system", "public", {
    answer: "Health",
    via: ["kernel.ping"],
    mobile: true,
  }),
  row("GET", "/api/v1/doctor", "system", "session", {
    answer: "Doctor",
    via: ["kernel.health", "kernel.resource_status"],
    missing: KERNEL_NO("a doctor report"),
  }),
  // The code of the terminal signs in at this computer only: the home-network listener does not serve this route.
  row("POST", "/api/v1/auth/session", "auth", "public", {
    body: ["code"],
    answer: "NewSession",
  }),
  row("POST", "/api/v1/auth/ws-ticket", "auth", "session", {
    answer: "NewTicket",
    mobile: true,
  }),
  row("GET", "/api/v1/auth/session", "auth", "session", {
    answer: "SessionView",
    mobile: true,
    inPlan: false,
  }),
  row("DELETE", "/api/v1/auth/session", "auth", "session", {
    answer: "null",
    mobile: true,
    inPlan: false,
  }),
  row("GET", "/api/v1/devices", "devices", "local", {
    answer: "PairedDevices",
    via: ["trust.device_list"],
  }),
  // The kernel gives an invitation to the owner, and the server keeps it for two minutes with the words that the device types. The
  // invitation is not a change that the kernel keeps, so it needs no command ID.
  row("POST", "/api/v1/devices/pair", "devices", "local", {
    answer: "PairingCode",
    via: ["trust.device_pair"],
  }),
  // The device brings the words, and its name. Its session is its own: the kernel checks the device's grant on each action.
  row("POST", "/api/v1/devices/pair/redeem", "devices", "public", {
    body: ["words", "name"],
    answer: "NewDeviceSession",
    mobile: true,
    inPlan: false,
    needs: ["system", "device"],
    via: ["trust.device_pair"],
  }),
  row("DELETE", "/api/v1/devices/:id", "devices", "local", {
    body: ["command_id"],
    command: true,
    answer: "DeviceDropped",
    via: ["trust.device_revoke"],
  }),
  row("GET", "/api/v1/away", "system", "session", {
    answer: "AwayMode",
    via: ["kernel.away_mode_status"],
  }),
  row("POST", "/api/v1/away", "system", "local", {
    body: ["enabled", "reason"],
    command: true,
    answer: "AwayMode",
    via: ["kernel.away_mode_set"],
    missing:
      "the kernel's away mode takes until_utc, may_run and the limits, and has no reason field; the contract of enabled and reason is not settled yet",
  }),
  row("GET", "/api/v1/killswitch", "system", "session", {
    answer: "Switches",
    via: ["guards.killswitch_status"],
  }),
  row("PUT", "/api/v1/killswitch", "system", "local", {
    body: ["command_id", "evolution_enabled", "growth_enabled"],
    command: true,
    answer: "Switches",
    via: ["guards.set_killswitch"],
  }),

  // Runs
  row("POST", "/api/v1/runs", "runs", "session", {
    body: ["command_id", "goal", "mode"],
    command: true,
    answer: "Begun",
    via: ["run.submit"],
  }),
  row("GET", "/api/v1/runs/:id", "runs", "session", {
    answer: "RunView",
    mobile: true,
    via: ["run.review"],
  }),
  row("GET", "/api/v1/runs/:id/events", "runs", "session", {
    answer: "stream of RunEvent",
    via: ["run.events"],
    mobile: true,
  }),
  row("GET", "/api/v1/runs/:id/receipt", "runs", "session", {
    answer: "ResultReceipt",
    via: ["run.receipt"],
  }),
  row("POST", "/api/v1/runs/:id/cancel", "runs", "session", {
    body: ["command_id", "expected_revision", "reason"],
    command: true,
    revision: true,
    answer: "Run",
    via: ["run.cancel"],
  }),
  row("POST", "/api/v1/runs/:id/resume", "runs", "session", {
    body: ["command_id", "expected_revision"],
    command: true,
    revision: true,
    answer: "Resumed",
    via: ["run.resume"],
  }),
  row("POST", "/api/v1/runs/:id/reconcile", "runs", "session", {
    body: ["command_id", "expected_revision", "effect_id"],
    command: true,
    revision: true,
    answer: "EffectRecord",
    via: ["run.reconcile"],
  }),

  // Sessions, chat and live approvals
  row("GET", "/api/v1/sessions", "sessions", "session", {
    answer: "Page of Session; project_id and limit narrow it",
    mobile: true,
    needs: ["system"],
    via: ["ledger.session_list"],
  }),
  row("POST", "/api/v1/sessions", "sessions", "session", {
    body: ["command_id", "project_id", "mode", "model_profile", "worktree"],
    command: true,
    answer: "Session",
    needs: ["system"],
    via: ["ledger.session_create"],
  }),
  row("GET", "/api/v1/sessions/:id", "sessions", "session", {
    answer: "Session",
    mobile: true,
    needs: ["system"],
    via: ["ledger.session_get"],
  }),
  row("POST", "/api/v1/sessions/:id/messages", "sessions", "session", {
    body: ["command_id", "text"],
    command: true,
    answer: "Begun; the run starts through the port that the command gives",
    needs: ["system", "continue"],
    via: ["ledger.session_get"],
  }),
  row("POST", "/api/v1/sessions/:id/compact", "sessions", "session", {
    command: true,
    answer: "none",
    missing: KERNEL_NO(
      "compacting a session: the runtime compacts it, and the page has no way to ask",
    ),
  }),
  row("POST", "/api/v1/sessions/:id/cancel", "sessions", "session", {
    body: ["command_id", "expected_revision", "reason"],
    command: true,
    revision: true,
    answer: "Run",
    needs: ["system"],
    via: ["ledger.session_get", "run.list", "run.cancel"],
  }),
  row("GET", "/api/v1/sessions/:id/events", "sessions", "session", {
    answer: "stream of RunEvent",
    via: ["ledger.session_get", "run.list", "run.events"],
    needs: ["system"],
    mobile: true,
  }),
  row("GET", "/api/v1/approvals", "approvals", "session", {
    answer: "OpenApprovals",
    via: ["trust.approval_list"],
    mobile: true,
  }),
  row("POST", "/api/v1/approvals/:id/approve", "approvals", "session", {
    body: ["command_id", "expected_revision", "payload_sha256"],
    command: true,
    revision: true,
    answer: "Decided",
    via: ["trust.approval_list", "trust.approval_resolve"],
    mobile: true,
  }),
  row("POST", "/api/v1/approvals/:id/deny", "approvals", "session", {
    body: ["command_id", "expected_revision", "payload_sha256"],
    command: true,
    revision: true,
    answer: "Decided",
    via: ["trust.approval_list", "trust.approval_resolve"],
    mobile: true,
  }),

  // Time travel and blobs
  row("GET", "/api/v1/sessions/:id/snapshots", "snapshots", "session", {
    answer: "Page of TurnSnapshot",
    via: [],
    missing: KERNEL_NO("a list of the turns of a session (the kernel reads one turn at a time)"),
  }),
  row("GET", "/api/v1/sessions/:id/snapshots/:turn", "snapshots", "session", {
    answer: "TurnSnapshot",
    needs: ["system"],
    via: ["ledger.get_turn_snapshots"],
  }),
  row("POST", "/api/v1/sessions/:id/fork", "snapshots", "session", {
    body: ["command_id", "turn"],
    command: true,
    answer: "Session",
    needs: ["system"],
    via: ["ledger.fork_session"],
  }),
  row("GET", "/api/v1/blobs/:sha256", "snapshots", "session", {
    answer: "BlobPart",
    via: ["store.get_blob"],
  }),

  // Evolution and self-growth
  row("GET", "/api/v1/evolve/queue", "evolution", "session", {
    answer: "ProposalPage",
    via: ["promotion.candidates"],
  }),
  row("GET", "/api/v1/evolve/candidates/:id", "evolution", "session", {
    answer: "GateDecision",
    via: ["promotion.decision"],
  }),
  row("POST", "/api/v1/evolve/candidates/:id/approve", "evolution", "local", {
    body: ["command_id", "candidate_sha256"],
    command: true,
    answer: "RolloutStory",
    via: ["promotion.approve"],
  }),
  row("POST", "/api/v1/evolve/candidates/:id/reject", "evolution", "local", {
    body: ["command_id", "reason"],
    command: true,
    answer: "EndedCandidate",
    via: ["promotion.reject"],
  }),
  row("POST", "/api/v1/evolve/rollback/:artifactId", "evolution", "local", {
    body: ["command_id", "force_overwrite_drift"],
    command: true,
    answer: "RolloutStory",
    via: ["promotion.roll_back"],
    missing:
      "rolling back over changed files (force_overwrite_drift) has no kernel method: promotion.roll_back takes a reason and with_later only",
  }),
  row("POST", "/api/v1/evolve/grow", "evolution", "local", {
    body: ["command_id", "capability"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("growth (the growth methods come with M5.2)"),
  }),
  row("GET", "/api/v1/evolve/gaps", "evolution", "session", {
    answer: "{ items: GapCount[] }",
    needs: ["system"],
    via: ["ledger.query_gaps"],
  }),

  // Organs, skills, hooks, soul and tokenizer
  row("GET", "/api/v1/organs", "organs", "session", {
    answer: "Page of organ IDs",
    via: ["store.list_organs"],
  }),
  row("POST", "/api/v1/organs/:id/enable", "organs", "local", {
    command: true,
    answer: "none",
    missing: KERNEL_NO("enabling an organ (archive and restore are there)"),
  }),
  row("POST", "/api/v1/organs/:id/disable", "organs", "local", {
    command: true,
    answer: "none",
    missing: KERNEL_NO("disabling an organ (archive and restore are there)"),
  }),
  row("POST", "/api/v1/organs/:id/archive", "organs", "local", {
    body: ["command_id"],
    command: true,
    answer: "ArchivedOrgan",
    via: ["store.archive_organ"],
  }),
  row("POST", "/api/v1/organs/:id/restore", "organs", "local", {
    body: ["command_id"],
    command: true,
    answer: "RestoredOrgan",
    via: ["store.restore_organ"],
  }),
  row("GET", "/api/v1/skills", "organs", "session", {
    answer: "none",
    missing: KERNEL_NO("the skill catalog (it is the curator's, in Python)"),
  }),
  row("POST", "/api/v1/skills/:id/pin", "organs", "local", {
    command: true,
    answer: "none",
    missing: KERNEL_NO("pinning a skill (the curator keeps skills)"),
  }),
  row("POST", "/api/v1/skills/:id/unpin", "organs", "local", {
    command: true,
    answer: "none",
    missing: KERNEL_NO("unpinning a skill (the curator keeps skills)"),
  }),
  row("POST", "/api/v1/skills/:id/archive", "organs", "local", {
    command: true,
    answer: "none",
    missing: KERNEL_NO("archiving a skill (the curator keeps skills)"),
  }),
  row("POST", "/api/v1/skills/:id/restore", "organs", "local", {
    command: true,
    answer: "none",
    missing: KERNEL_NO("restoring a skill (the curator keeps skills)"),
  }),
  row("GET", "/api/v1/hooks", "organs", "session", {
    answer: "none",
    missing: KERNEL_NO("the list of hooks"),
  }),
  row("GET", "/api/v1/context-policies", "organs", "session", {
    answer: "none",
    missing: KERNEL_NO("the context policies"),
  }),
  row("GET", "/api/v1/soul", "organs", "local", {
    answer: "none",
    missing: KERNEL_NO("the persona file SOUL.md"),
  }),
  row("PUT", "/api/v1/soul", "organs", "local", {
    body: ["command_id", "text"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("the persona file SOUL.md"),
  }),
  row("GET", "/api/v1/tokenizer/status", "tokenizer", "session", {
    answer: "{ items: TokenizerReport[] }",
    needs: ["system"],
    via: ["tokenizer.list_profiles"],
  }),
  row("POST", "/api/v1/tokenizer/calibrate", "tokenizer", "local", {
    body: ["command_id", "model_id"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("calibrating a tokenizer (tokenizer.calibrate_drift is in Appendix B only)"),
  }),

  // Providers, secrets, MCP and webhooks
  row("GET", "/api/v1/providers", "providers", "session", {
    answer: "none",
    missing: KERNEL_NO("the provider configuration"),
  }),
  row("PUT", "/api/v1/providers", "providers", "local", {
    body: ["command_id"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("the provider configuration"),
  }),
  row("GET", "/api/v1/providers/models", "providers", "session", {
    answer: "none",
    missing: KERNEL_NO("the list of provider models"),
  }),
  row("POST", "/api/v1/secrets", "secrets", "local", {
    body: ["command_id", "name", "value"],
    command: true,
    answer: "SecretState",
    via: ["trust.secret_set"],
  }),
  row("DELETE", "/api/v1/secrets/:name", "secrets", "local", {
    body: ["command_id"],
    command: true,
    answer: "SecretDropped",
    via: ["trust.secret_delete"],
  }),
  row("GET", "/api/v1/mcp", "providers", "session", {
    answer: "none",
    missing: KERNEL_NO("the MCP servers"),
  }),
  row("POST", "/api/v1/mcp", "providers", "local", {
    body: ["command_id"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("the MCP servers"),
  }),
  row("DELETE", "/api/v1/mcp", "providers", "local", {
    body: ["command_id"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("the MCP servers"),
  }),
  row("GET", "/api/v1/webhooks", "providers", "session", {
    answer: "none",
    missing: KERNEL_NO("the stored webhooks (the kernel only verifies a signature)"),
  }),
  row("POST", "/api/v1/webhooks", "providers", "local", {
    body: ["command_id"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("the stored webhooks (the kernel only verifies a signature)"),
  }),
  row("DELETE", "/api/v1/webhooks", "providers", "local", {
    body: ["command_id"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("the stored webhooks (the kernel only verifies a signature)"),
  }),

  // Memory and galaxy
  row("GET", "/api/v1/memory/search", "memory", "session", {
    answer: "Page of MemoryHit",
    via: ["memory.fts_search"],
  }),
  row("GET", "/api/v1/memory/galaxy", "memory", "session", {
    answer: "none",
    missing: KERNEL_NO("the galaxy of nodes and edges"),
  }),
  row("GET", "/api/v1/memory/note", "memory", "session", {
    answer: "NoteHeader",
    via: ["memory.get_note"],
  }),
  row("GET", "/api/v1/memory/probation", "memory", "session", {
    answer: "Page of NoteHeader",
    via: ["memory.list_probation"],
  }),
  row("POST", "/api/v1/memory/probation/:id/approve", "memory", "local", {
    body: ["command_id", "content_sha256"],
    command: true,
    answer: "ApprovedNote",
    via: ["memory.approve_probation"],
  }),
  row("POST", "/api/v1/memory/probation/:id/reject", "memory", "local", {
    body: ["command_id", "content_sha256", "reason"],
    command: true,
    answer: "NoteHeader",
    via: ["memory.reject_probation"],
  }),

  // Cron, gateways and voice
  row("GET", "/api/v1/cron", "cron", "session", {
    answer: "CronPage",
    via: ["cron.list"],
    missing:
      "not built in M7.1: a cron job's project is not checked yet, so the server lists and changes none",
  }),
  row("POST", "/api/v1/cron", "cron", "local", {
    body: [
      "command_id",
      "name",
      "trigger",
      "timezone",
      "origin_kind",
      "blueprint_sha256",
      "delivery_channel",
      "quiet_hours",
      "missed_run_policy",
      "permissions",
      "next_run_utc",
    ],
    command: true,
    answer: "CronJob",
    via: ["cron.register"],
    missing:
      "not built in M7.1: a cron job's project is not checked yet, so the server lists and changes none",
  }),
  row("POST", "/api/v1/cron/:id/trigger", "cron", "local", {
    command: true,
    answer: "CronJob",
    via: ["cron.trigger_now"],
    missing:
      "not built in M7.1: a cron job's project is not checked yet, so the server lists and changes none",
  }),
  row("POST", "/api/v1/cron/:id/pause", "cron", "local", {
    command: true,
    answer: "CronJob",
    via: ["cron.pause"],
    missing:
      "not built in M7.1: a cron job's project is not checked yet, so the server lists and changes none",
  }),
  row("POST", "/api/v1/cron/:id/resume", "cron", "local", {
    command: true,
    answer: "CronJob",
    via: ["cron.resume"],
    missing:
      "not built in M7.1: a cron job's project is not checked yet, so the server lists and changes none",
  }),
  row("GET", "/api/v1/gateways/whatsapp/status", "gateways", "session", {
    answer: "none",
    missing: "the WhatsApp gateway is built with M6.4",
  }),
  row("POST", "/api/v1/gateways/whatsapp/pair", "gateways", "local", {
    command: true,
    answer: "none",
    missing: "the WhatsApp gateway is built with M6.4",
  }),
  row("POST", "/api/v1/voice/transcribe", "voice", "session", {
    command: true,
    answer: "none",
    missing: KERNEL_NO("speech to text (the voice part of M6.3 has no kernel method)"),
  }),
  row("POST", "/api/v1/voice/speak", "voice", "session", {
    command: true,
    answer: "none",
    missing: KERNEL_NO("text to speech (the voice part of M6.3 has no kernel method)"),
  }),

  // Telemetry and hardware
  row("GET", "/api/v1/traces", "telemetry", "session", {
    answer: "none",
    missing: KERNEL_NO("a list of traces (only one trace by its ID)"),
  }),
  row("GET", "/api/v1/traces/:traceId", "telemetry", "session", {
    answer: "{ items: SpanRecord[] }",
    needs: ["system"],
    via: ["ledger.query_trace"],
  }),
  // Loopback only: the local listener serves it, and the home-network listener does not. It names no route, run, file or text.
  row("GET", "/metrics", "telemetry", "public", {
    answer: "text of Prometheus",
  }),
  row("GET", "/api/v1/hardware/status", "telemetry", "session", {
    answer: "HardwareAnswer",
    via: ["ability.hardware"],
  }),

  // Arena, flags and profiles
  row("GET", "/api/v1/arena/runs", "arena", "session", {
    answer: "none",
    missing: KERNEL_NO("a list of arena runs (arena.report reads one experiment)"),
  }),
  row("GET", "/api/v1/arena/runs/:id", "arena", "session", {
    answer: "ArmCounts",
    via: ["arena.report"],
  }),
  row("GET", "/api/v1/flags", "arena", "session", {
    answer: "Page of FeatureFlag",
    via: ["flags.list"],
  }),
  row("PUT", "/api/v1/flags", "arena", "local", {
    body: [
      "command_id",
      "flag_id",
      "model_id",
      "value",
      "default_value",
      "proven_benefit",
      "evidence_run_id",
      "expected",
    ],
    command: true,
    answer: "FeatureFlag",
    via: ["flags.set"],
  }),
  row("GET", "/api/v1/profiles", "arena", "session", {
    answer: "Page of ModelProfile",
    via: ["profiles.list"],
  }),
  row("GET", "/api/v1/evolve/economics", "evolution", "session", {
    answer: "EvolutionAccounts",
    via: ["promotion.accounts"],
  }),
  row("GET", "/api/v1/ideas", "evolution", "session", {
    answer: "Page of IdeaCard",
    via: ["ideas.list"],
  }),
  row("GET", "/api/v1/sessions/search", "sessions", "session", {
    answer: "Page of EntryHit",
    via: ["ledger.session_search"],
  }),
  row("POST", "/api/v1/sessions/:id/steer", "sessions", "session", {
    body: ["command_id", "text"],
    command: true,
    answer: "none",
    missing: KERNEL_NO("steering a run while it works"),
  }),
  row("GET", "/api/v1/jobs", "sessions", "session", {
    answer: "none",
    missing: KERNEL_NO("background jobs (M1.8)"),
  }),
  row("GET", "/api/v1/autopromote", "evolution", "local", {
    answer: "AutoPromote",
    via: ["guards.killswitch_status"],
  }),
  row("PUT", "/api/v1/autopromote", "evolution", "local", {
    body: ["command_id", "enabled"],
    command: true,
    answer: "AutoPromote",
    via: ["guards.set_autopromote"],
  }),

  // Files and preview
  row("GET", "/api/v1/files/tree", "files", "session", {
    answer: "FileTree",
    via: ["run.get"],
    missing:
      "not built in M7.1: the server reads no file of a project yet; the reading must stay inside the project root",
  }),
  row("GET", "/api/v1/files/content", "files", "session", {
    answer: "FileContent",
    via: ["run.get"],
    missing:
      "not built in M7.1: the server reads no file of a project yet; the reading must stay inside the project root",
  }),
  row("GET", "/api/v1/files/diff", "files", "session", {
    answer: "DiffView",
    via: ["run.review"],
  }),

  // Outside Appendix C: the page asks what this build has.
  row("GET", "/api/v1/capabilities", "system", "session", {
    answer: "Capabilities",
    mobile: true,
    inPlan: false,
  }),
];

/** The WebSocket of the stream. It is not a row of the table, because it is no route of the table's kind. */
export const STREAM_ROUTE = "WS /ws/v1/stream";

export const keyOf = (entry: Pick<Entry, "method" | "path">): string =>
  `${entry.method} ${entry.path}`;
