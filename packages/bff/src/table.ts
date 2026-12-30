/**
 * The one table of the local API (plan Appendix C). Routes, their checks, `GET /api/v1/capabilities`, the client types and
 * docs/guides/API.md come out of it, and a test compares it with Appendix C in both directions.
 *
 * `who` says which callers may use a route at all: `public` needs no session, `session` needs a signed-in browser, and `local`
 * needs a session that was started at this computer (a paired device never gets one). The kernel still decides every right.
 * `via` names the kernel methods that answer; `missing` says why a route answers unavailable, and what is missing.
 */

import { MOST_RECORDING_BYTES } from "./phone-wire.ts";
import { MOST_PICTURE_BODY } from "./picture-wire.ts";

export type Method = "GET" | "POST" | "PUT" | "DELETE" | "WS";
export type Who = "public" | "session" | "local";

/**
 * Whom a row is for. "person": the whole person's data or act, which a session for some projects is refused here. "project": the
 * handler itself checks each project of what it gives or changes. "open": needs no project and no data of the person; `why` says so.
 */
export type Scope = "project" | "person" | "open";

export interface Entry {
  readonly method: Method;
  /** The whole path, as Appendix C writes it. */
  readonly path: string;
  readonly group: string;
  readonly who: Who;
  /** Served on the home-network listener too (plan Appendix C, mobile routes). */
  readonly mobile: boolean;
  /** Served on the home-network listener and not on the local one: a device comes in over HTTPS or not at all. */
  readonly homeOnly: boolean;
  /** Fields of the body. Any other field is refused. */
  readonly body: readonly string[];
  /** The most bytes of the body, when it holds more than a session may send otherwise (`limits.ts`): a recording. */
  readonly bodyBytes?: number;
  /** The words behind the question mark, each at most once. Any other word is refused, so a slip of the pen never changes an answer. */
  readonly query: readonly string[];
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
  /** Whom the row is for (see Scope). */
  readonly scope: Scope;
  /** For an open row: why it needs no project. */
  readonly why?: string;
}

/** A port that the command gives to the server, and that a route cannot do without. */
export type Need =
  | "system"
  | "continue"
  | "talk"
  | "device"
  | "home"
  | "project"
  | "site"
  | "forks"
  | "costs"
  | "agents"
  | "review"
  | "names"
  | "order";

const NONE: readonly string[] = [];
const NOTHING: readonly Need[] = [];
/** The words of a list that comes in pages. */
const PAGE: readonly string[] = ["limit", "cursor"];

interface Options {
  readonly mobile?: boolean;
  readonly homeOnly?: boolean;
  readonly body?: readonly string[];
  readonly bodyBytes?: number;
  readonly query?: readonly string[];
  readonly command?: boolean;
  readonly revision?: boolean;
  readonly answer?: string;
  readonly via?: readonly string[];
  readonly needs?: readonly Need[];
  readonly missing?: string | null;
  readonly inPlan?: boolean;
  readonly scope: Scope;
  readonly why?: string;
}

const row = (method: Method, path: string, group: string, who: Who, options: Options): Entry => {
  if (options.scope === "open" && options.why === undefined)
    throw new Error(`${method} ${path} is open, so it has to say why`);
  return {
    method,
    path,
    group,
    who,
    mobile: options.mobile ?? false,
    homeOnly: options.homeOnly ?? false,
    body: options.body ?? NONE,
    ...(options.bodyBytes === undefined ? {} : { bodyBytes: options.bodyBytes }),
    query: options.query ?? NONE,
    command: options.command ?? false,
    revision: options.revision ?? false,
    answer: options.answer ?? "none",
    via: options.via ?? NONE,
    needs: options.needs ?? NOTHING,
    missing: options.missing ?? null,
    ...(options.inPlan === undefined ? {} : { inPlan: options.inPlan }),
    scope: options.scope,
    ...(options.why === undefined ? {} : { why: options.why }),
  };
};

/** Why a port that a route needs is not there. The command that starts the server gives it. */
export const NEEDS: Readonly<Record<Need, string>> = {
  system:
    "this server has no system connection to the kernel; the command that starts it gives one",
  continue: "this server has no way to continue a session; the command that starts it gives one",
  talk: "this server has no way to speak to a session; the command that starts it gives one",
  device:
    "this server has no way to reach the kernel as a paired device; the command that starts it gives one",
  home: "a device comes in over the home network, and this server has no address there: the command that starts it opens one (web --home-lan)",
  project:
    "this server was not started in a project: the command that starts it names the folder of the project (web --project)",
  site: "this server has no reading of the setup of the person: the command that starts it gives the setup",
  costs: "this server cannot add up what a task has used; the command that starts it gives a way",
  agents: "this server cannot say who works for a run; the command that starts it gives a way",
  order: "this server cannot say who uses a file; the command that starts it gives a way",
  review: "this server cannot read the lines of a change; the command that starts it gives a way",
  forks:
    "this server cannot look at the files of a conversation; the command that starts it gives a way",
  names:
    "this server keeps no names of conversations; the command that starts it gives a way to keep them",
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
    readonly talk?: unknown;
    readonly openDevice?: unknown;
    readonly hasHome?: boolean;
    readonly project?: unknown;
    readonly root?: unknown;
    readonly site?: unknown;
    readonly forks?: unknown;
    readonly costsOf?: unknown;
    readonly agentsOf?: unknown;
    readonly review?: unknown;
    readonly order?: unknown;
    readonly names?: unknown;
  },
): string | null {
  if (entry.missing !== null) return entry.missing;
  for (const need of entry.needs) {
    if (need === "system" && ports.openSystem === undefined) return NEEDS.system;
    if (need === "continue" && ports.continueRun === undefined) return NEEDS.continue;
    if (need === "talk" && ports.talk === undefined) return NEEDS.talk;
    if (need === "device" && ports.openDevice === undefined) return NEEDS.device;
    if (need === "home" && ports.hasHome !== true) return NEEDS.home;
    if (need === "project" && (!ports.project || !ports.root)) return NEEDS.project;
    if (need === "site" && ports.site === undefined) return NEEDS.site;
    if (need === "forks" && ports.forks === undefined) return NEEDS.forks;
    if (need === "names" && ports.names === undefined) return NEEDS.names;
    if (need === "costs" && ports.costsOf === undefined) return NEEDS.costs;
    if (need === "agents" && ports.agentsOf === undefined) return NEEDS.agents;
    if (need === "order" && ports.order === undefined) return NEEDS.order;
    if (need === "review" && ports.review === undefined) return NEEDS.review;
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
    scope: "open",
    why: "the server's own state; it names no project and no data of the person",
    answer: "Health",
    via: ["kernel.ping"],
    mobile: true,
  }),
  row("GET", "/api/v1/doctor", "system", "session", {
    scope: "person",
    answer: "SiteDoctor: is_ready and the checks, as the doctor command prints them",
    needs: ["site"],
    via: ["kernel.version"],
  }),
  // The code of the terminal signs in at this computer only: the home-network listener does not serve this route.
  row("POST", "/api/v1/auth/session", "auth", "public", {
    scope: "open",
    why: "the sign-in itself, the way to a session (public)",
    body: ["code"],
    answer: "NewSession",
  }),
  row("POST", "/api/v1/auth/ws-ticket", "auth", "session", {
    scope: "open",
    why: "a ticket for the caller's own session",
    answer: "NewTicket",
    mobile: true,
  }),
  row("GET", "/api/v1/auth/session", "auth", "session", {
    scope: "open",
    why: "the caller's own session",
    answer: "SessionView",
    mobile: true,
    inPlan: false,
  }),
  row("DELETE", "/api/v1/auth/session", "auth", "session", {
    scope: "open",
    why: "ends the caller's own session",
    answer: "null",
    mobile: true,
    inPlan: false,
  }),
  row("GET", "/api/v1/devices", "devices", "local", {
    scope: "person",
    answer: "PairedDevices",
    via: ["trust.device_list"],
  }),
  // The kernel gives an invitation to the owner, and the server keeps it for two minutes with the words that the device types. The
  // invitation is not a change that the kernel keeps, so it needs no command ID. `acts_for_owner`: the device may answer questions for the
  // owner. Without it the device only reads. What nobody could type is not offered, so the row needs all that the redeem needs.
  row("POST", "/api/v1/devices/pair", "devices", "local", {
    scope: "person",
    body: ["acts_for_owner"],
    answer: "PairingCode",
    needs: ["system", "device", "home"],
    via: ["trust.device_pair"],
  }),
  // The device brings the words, and its name. Its session is its own: the kernel checks the device's grant on each action.
  row("POST", "/api/v1/devices/pair/redeem", "devices", "public", {
    scope: "open",
    why: "public: the grant is the one of the session that made the code, not a choice of the device",
    body: ["words", "name"],
    answer: "NewDeviceSession",
    mobile: true,
    homeOnly: true,
    inPlan: false,
    needs: ["system", "device", "home"],
    via: ["trust.device_pair", "trust.device_revoke"],
  }),
  row("DELETE", "/api/v1/devices/:id", "devices", "local", {
    scope: "person",
    body: ["command_id"],
    command: true,
    answer: "DeviceDropped",
    via: ["trust.device_revoke"],
  }),
  // The status of the phone in one answer: away mode, the kill switch, memory and graphics, the models, the next jobs and the channel. The
  // rows of these on their own say more than a phone shows (why the owner is away, what a job does), so they are not mobile.
  row("GET", "/api/v1/mobile/status", "system", "session", {
    scope: "person",
    mobile: true,
    answer: "PhoneStatus: a part that could not be read now is null",
    needs: ["system"],
    inPlan: false,
    via: [
      "kernel.away_mode_status",
      "guards.killswitch_status",
      "kernel.resource_status",
      "cron.list",
      "guards.lock_holder",
    ],
  }),
  // The phone names no time, no limit and no other work, as the chat does not (D80), so it has a row of its own.
  row("POST", "/api/v1/mobile/away", "system", "session", {
    scope: "person",
    mobile: true,
    body: ["command_id", "enabled"],
    command: true,
    answer:
      "PhoneAway: on for ten hours and for the scheduled jobs; a mode that is on already stays as it is",
    needs: ["system"],
    inPlan: false,
    via: ["kernel.away_mode_status", "kernel.away_mode_set", "kernel.resource_status"],
  }),
  row("GET", "/api/v1/away", "system", "session", {
    scope: "person",
    answer: "AwayMode",
    via: ["kernel.away_mode_status"],
  }),
  row("POST", "/api/v1/away", "system", "local", {
    scope: "person",
    body: ["command_id", "enabled", "reason", "until_utc", "may_run", "max_tokens", "max_cost_usd"],
    command: true,
    answer: "AwayMode",
    via: ["kernel.away_mode_set"],
  }),
  row("GET", "/api/v1/record-numbers", "system", "session", {
    scope: "person",
    inPlan: false,
    needs: ["system"],
    why: "the numbers that this computer has recorded of its runs and changes (RecordedNumbers), or null when nothing is read; the page changes nothing",
    answer: "{ recorded: RecordedNumbers | null }",
    via: ["run.list", "run.get", "kernel.resource_status", "promotion.candidates"],
  }),
  row("GET", "/api/v1/daemon", "system", "session", {
    scope: "person",
    inPlan: false,
    why: "what `daemon status` says: the lasting program, the last and the next job, the channels, the nightly work and what waits for the person; the page changes nothing",
    query: ["language"],
    answer: "DaemonView",
    needs: ["site"],
    via: [
      "guards.lock_holder",
      "cron.list",
      "cron.history",
      "trust.approval_list",
      "promotion.candidates",
    ],
  }),
  row("GET", "/api/v1/budget", "system", "session", {
    scope: "person",
    inPlan: false,
    why: "the limits of the owner from config/limits.json, with what is used and held of each, and the trials; the page changes nothing",
    answer: "BudgetView",
    via: ["guards.owner_budget"],
  }),
  row("GET", "/api/v1/killswitch", "system", "session", {
    scope: "open",
    why: "the state of the kill switch, which the page reads at every start; it names nothing",
    answer: "Switches",
    via: ["guards.killswitch_status"],
  }),
  row("PUT", "/api/v1/killswitch", "system", "local", {
    scope: "person",
    body: ["command_id", "evolution_enabled", "growth_enabled"],
    command: true,
    answer: "Switches",
    via: ["guards.set_killswitch"],
  }),

  // Runs
  // The phone lists the runs of one session, to show its whole conversation. The projects that the session may see are the only ones
  // it lists, as for the Studio: a phone sees no run of a project it has not seen before.
  row("GET", "/api/v1/runs", "runs", "session", {
    query: [
      "project_id",
      "session_id",
      "origin_id",
      "open",
      "outcome",
      "branch",
      "since",
      "until",
      "cursor",
      "limit",
    ],
    scope: "project",
    answer:
      "RunList with the names of the projects: the newest first; is_account marks an account of the harness, in which no program ever works; open=true leaves out what has ended, outcome is one way of ending, branch the git branch of the session, since and until a UTC time; has_more says that there are others, and next_cursor is the place to go on from (with project_id, or for a person who sees every project)",
    inPlan: false,
    mobile: true,
    via: ["run.list", "ledger.session_get"],
  }),
  row("POST", "/api/v1/runs", "runs", "session", {
    scope: "project",
    body: ["command_id", "goal", "mode", "local_only", "pictures"],
    command: true,
    answer: "Begun",
    via: ["run.submit"],
  }),
  row("GET", "/api/v1/runs/:id", "runs", "session", {
    scope: "project",
    answer:
      "RunView. A phone gets PhoneRunView: where the run stands and what proves it, and no folder, command or cost",
    mobile: true,
    via: ["run.review", "ledger.session_get"],
  }),
  row("GET", "/api/v1/runs/:id/events", "runs", "session", {
    scope: "project",
    answer: "stream of RunEvent. A phone gets of each event only the parts that its page shows",
    via: ["run.events"],
    mobile: true,
  }),
  row("GET", "/api/v1/runs/:id/receipt", "runs", "session", {
    scope: "project",
    answer: "ResultReceipt",
    via: ["run.receipt"],
  }),
  row("POST", "/api/v1/runs/:id/cancel", "runs", "session", {
    scope: "project",
    body: ["command_id", "expected_revision", "reason"],
    command: true,
    revision: true,
    answer: "Run",
    via: ["run.cancel"],
  }),
  row("POST", "/api/v1/runs/:id/resume", "runs", "session", {
    scope: "project",
    body: ["command_id", "expected_revision"],
    command: true,
    revision: true,
    answer: "Resumed",
    via: ["run.resume"],
  }),
  row("POST", "/api/v1/runs/:id/reconcile", "runs", "session", {
    scope: "project",
    body: ["command_id", "expected_revision", "effect_id"],
    command: true,
    revision: true,
    answer: "EffectRecord",
    via: ["run.reconcile"],
  }),
  row("GET", "/api/v1/runs/:id/costs", "runs", "session", {
    scope: "project",
    answer:
      "RunCosts: what the requests of the run and of every run below it were for (work, planning, retries, checks, learning), what a server read again from its cache, the time to the first word, and the routing decisions. What nobody measured is null",
    inPlan: false,
    needs: ["system", "costs"],
    via: ["run.get", "run.list", "run.events", "ledger.query_trace", "route.list"],
  }),
  row("GET", "/api/v1/runs/:id/agents", "runs", "session", {
    scope: "project",
    answer:
      "RunAgents: who works for the run (its helpers, whoever does a part of it or judges it, and theirs), the oldest first: what each was asked, how it stands, what it has cost so far, and the newest events of one that works, without the words of its model",
    inPlan: false,
    needs: ["system", "agents"],
    via: ["run.get", "run.list", "run.events"],
  }),
  row("GET", "/api/v1/costs", "runs", "session", {
    scope: "person",
    answer:
      "SiteCosts: the costs of this month for each kind of task, as the terminal's `costs` counts them; a cost that nobody measured is unknown, never 0. Read only",
    inPlan: false,
    needs: ["site"],
    via: ["route.list", "run.get", "guards.owner_budget"],
  }),
  row("GET", "/api/v1/runs/:id/unread", "runs", "session", {
    scope: "project",
    answer:
      "{ items: UnreadWords[], redacted }: what a person said to this run and it had ended before it read it. `redacted`: a stored secret is hidden in it",
    inPlan: false,
    needs: ["system", "talk"],
    via: ["run.get", "ledger.outbox_pending"],
  }),
  row("POST", "/api/v1/runs/:id/unread/forget", "runs", "session", {
    scope: "project",
    body: ["command_id", "message_id"],
    command: true,
    answer: "{ forgotten: boolean }: false when the words are not in the line any more",
    inPlan: false,
    needs: ["system", "talk"],
    via: ["run.get", "ledger.outbox_ack"],
  }),

  // Sessions, chat and live approvals
  row("GET", "/api/v1/sessions", "sessions", "session", {
    query: ["project_id", "limit"],
    scope: "project",
    answer:
      "SessionList: the last changed first; has_more says that there are others. What `sessions archive` has taken out of the lists is not in it. A phone gets PhoneSessions: no folder and no model",
    mobile: true,
    needs: ["system"],
    via: ["ledger.session_list"],
  }),
  row("POST", "/api/v1/sessions", "sessions", "session", {
    scope: "project",
    body: ["command_id", "project_id", "mode", "model_profile", "worktree"],
    command: true,
    answer: "Session",
    needs: ["system"],
    via: ["ledger.session_create"],
  }),
  row("GET", "/api/v1/sessions/:id", "sessions", "session", {
    scope: "project",
    answer: "Session with its name",
    needs: ["system"],
    via: ["ledger.session_get"],
  }),
  // The name that the person gives a conversation at the computer, as `sessions name` gives it in the terminal. A phone is refused.
  row("PUT", "/api/v1/sessions/:id/name", "sessions", "session", {
    scope: "project",
    body: ["command_id", "name"],
    answer: "the name as it is kept, or null when it is taken away",
    needs: ["names"],
    inPlan: false,
    why: "the names of conversations are not in the plan; they are kept on this computer, as `sessions name` keeps them",
  }),
  // The chat sends a message from the phone. The kernel checks the right of the device for it, as for every action.
  row("POST", "/api/v1/sessions/:id/messages", "sessions", "session", {
    scope: "project",
    mobile: true,
    body: ["command_id", "text", "mode", "pictures"],
    command: true,
    answer:
      "Begun; the run starts through the port that the command gives. ERR_RUN_OPEN while a run of the conversation has not ended: it is told by `steer`",
    needs: ["system", "continue"],
    via: ["ledger.session_get"],
  }),
  row("POST", "/api/v1/sessions/:id/compact", "sessions", "session", {
    scope: "project",
    body: ["command_id"],
    command: true,
    answer:
      "{ run_id }: the run that works now, or null. It is done before the next request to the model: of this run, or of the next one when this one asks no more",
    needs: ["system", "talk"],
    via: ["ledger.session_get", "run.list", "ledger.outbox_enqueue"],
  }),
  row("POST", "/api/v1/sessions/:id/cancel", "sessions", "session", {
    scope: "project",
    body: ["command_id", "expected_revision", "reason"],
    command: true,
    revision: true,
    answer: "Run",
    needs: ["system"],
    via: ["ledger.session_get", "run.list", "run.cancel"],
  }),
  row("GET", "/api/v1/sessions/:id/events", "sessions", "session", {
    scope: "project",
    answer: "stream of RunEvent",
    via: ["ledger.session_get", "run.list", "run.events"],
    needs: ["system"],
  }),
  row("GET", "/api/v1/approvals", "approvals", "session", {
    scope: "project",
    answer: "OpenApprovals",
    via: ["trust.approval_list"],
    mobile: true,
  }),
  // The change of the harness that a question is about, for a phone: what was measured, the critic, and every line of it or none.
  row("GET", "/api/v1/approvals/:id/change", "approvals", "session", {
    scope: "project",
    mobile: true,
    answer: "ChangeCard: without lines it says why, and the yes is said at the computer",
    inPlan: false,
    needs: ["review"],
    via: ["trust.approval_list"],
  }),
  // The files that a question would change, with the lines that the kernel has made for it (D240).
  row("GET", "/api/v1/approvals/:id/files", "approvals", "session", {
    scope: "project",
    mobile: true,
    answer: "FilesCard: a phone that does not get every line cannot say yes",
    inPlan: false,
    via: ["trust.approval_list", "store.get_blob"],
  }),
  // A yes to all commands like this one is a rule of the person. They read it first, and only at this computer.
  row("GET", "/api/v1/approvals/:id/always", "approvals", "local", {
    scope: "project",
    answer: "AlwaysRule: the rule that it would be, judged by the kernel. Nothing is written",
    inPlan: false,
    via: ["trust.approval_list"],
  }),
  row("POST", "/api/v1/approvals/:id/always", "approvals", "local", {
    scope: "project",
    body: ["command_id", "expected_revision", "payload_sha256", "rule_sha256"],
    command: true,
    revision: true,
    answer: "Decided. The rule counts from here on, and the question has its yes",
    inPlan: false,
    via: ["trust.approval_list", "trust.approval_resolve"],
  }),
  row("POST", "/api/v1/approvals/:id/approve", "approvals", "session", {
    scope: "project",
    // A phone that says yes to a change of the harness also sends the code of its question (D67).
    body: ["command_id", "expected_revision", "payload_sha256", "short_code"],
    command: true,
    revision: true,
    answer: "Decided",
    via: ["trust.approval_list", "trust.approval_resolve"],
    mobile: true,
  }),
  row("POST", "/api/v1/approvals/:id/deny", "approvals", "session", {
    scope: "project",
    body: ["command_id", "expected_revision", "payload_sha256"],
    command: true,
    revision: true,
    answer: "Decided",
    via: ["trust.approval_list", "trust.approval_resolve"],
    mobile: true,
  }),

  // Time travel and blobs
  row("GET", "/api/v1/sessions/:id/snapshots", "snapshots", "session", {
    query: PAGE,
    scope: "project",
    answer: "Page of TurnSummary",
    needs: ["system"],
    via: ["ledger.session_turns"],
  }),
  row("GET", "/api/v1/sessions/:id/snapshots/:turn", "snapshots", "session", {
    scope: "project",
    answer: "TurnSnapshot",
    needs: ["system"],
    via: ["ledger.get_turn_snapshots"],
  }),
  row("GET", "/api/v1/sessions/:id/fork", "snapshots", "session", {
    scope: "project",
    query: ["turn"],
    answer:
      "Look: what a fork from that turn lacks, as codes with their values, once with the words only and once with the files in a copy, and what the record has of the turn (commit, changed files, model, tools, versions of the parts)",
    inPlan: false,
    needs: ["system", "forks"],
    via: ["ledger.session_get", "ledger.get_turn_snapshots", "run.events"],
  }),
  row("POST", "/api/v1/sessions/:id/fork", "snapshots", "session", {
    scope: "project",
    body: ["command_id", "turn", "files"],
    command: true,
    answer:
      "Session with what it lacks (Way). With files: true it is ForkedFiles, and the files of the turn stand in a copy of the project",
    needs: ["system"],
    via: ["ledger.fork_session"],
  }),
  row("GET", "/api/v1/blobs/:sha256", "snapshots", "session", {
    query: ["run", "offset"],
    scope: "project",
    answer: "BlobPart",
    via: ["store.get_blob"],
  }),

  // Evolution and self-growth
  row("GET", "/api/v1/evolve/queue", "evolution", "session", {
    query: ["artifact_id", "cluster_id", "status", ...PAGE],
    scope: "person",
    answer:
      "ChangeQueue; status=awaiting_approval is everything that waits for the person: the changes that the gate has accepted, and the corrections that the person has taught, whose own status is staged or evaluating. That list has no cursor; has_more says that there are others",
    via: ["promotion.candidates", "store.check_drift"],
  }),
  row("GET", "/api/v1/evolve/candidates/:id", "evolution", "session", {
    scope: "person",
    answer:
      "CandidateView: { candidate_id, decision: GateDecision | null, story: RolloutStory, standing }. The decision is null until the gate has said something, and the story is there for a lesson and for a change that is not judged yet; standing is where the change stands for the person (standingOf)",
    via: ["promotion.decision", "promotion.rollout"],
  }),
  row("POST", "/api/v1/evolve/candidates/:id/approve", "evolution", "local", {
    scope: "person",
    body: ["command_id", "candidate_sha256"],
    command: true,
    answer: "RolloutStory; a correction that the person has taught is in use at once",
    via: ["promotion.candidates", "promotion.approve", "store.approve_and_promote"],
  }),
  row("POST", "/api/v1/evolve/candidates/:id/reject", "evolution", "local", {
    scope: "person",
    body: ["command_id", "reason"],
    command: true,
    answer: "EndedCandidate",
    via: ["promotion.reject"],
  }),
  row("POST", "/api/v1/evolve/rollback/:artifactId", "evolution", "local", {
    scope: "person",
    body: [
      "command_id",
      "reason",
      "candidate_id",
      "candidate_sha256",
      "with_later",
      "later",
      "force_overwrite_drift",
      "edited_sha256",
    ],
    command: true,
    answer:
      "RolloutStory and drift_copy. candidate_id names the change, else it is the promoted one of the part. later is the list of later changes that the person has seen: one more is refused with 409 ERR_LATER_CHANGES. A file that a person has edited stays (409), until force_overwrite_drift and edited_sha256 let exactly that edit go",
    via: ["promotion.candidates", "promotion.rollout", "store.check_drift", "promotion.roll_back"],
  }),
  row("GET", "/api/v1/evolve/edits/:artifactId", "evolution", "session", {
    scope: "person",
    inPlan: false,
    answer:
      "SitePartEdits: whether a person has edited the files of the part that is in use, the digest of the files as they lie there now, and the lines of the edit",
    needs: ["site"],
    via: ["store.check_drift", "store.get_manifest"],
  }),
  row("POST", "/api/v1/evolve/grow", "evolution", "local", {
    scope: "person",
    body: ["command_id", "capability", "language", "is_new", "stop"],
    command: true,
    answer:
      "{ growing: Growing | null }: the tool whose making has begun, or the one that is under way already; its steps and its end stand in `GET /evolve/gaps`. An empty `capability` looks for a tool that was missing again and again. With `stop` the work ends. What is made waits for its trial and for a yes",
    needs: ["site"],
    via: ["ability.level", "promotion.propose", "promotion.check_part"],
  }),
  row("GET", "/api/v1/evolve/gaps", "evolution", "session", {
    query: ["since"],
    scope: "person",
    answer:
      "{ items: GapCount[], growing: Growing | null }: the tool that is being made for this page, or the last one",
    needs: ["system"],
    via: ["ledger.query_gaps"],
  }),

  // Organs, skills, hooks, soul and tokenizer
  row("GET", "/api/v1/organs", "organs", "session", {
    query: [...PAGE, "language"],
    scope: "person",
    answer:
      "Page of organ IDs, with the IDs that are off in disabled; and `plugins`: the plugins as the terminal's `plugins` command accounts them, with the eight kinds of organ, the numbers of each plugin, what is on its way into use and waits for its trial (`coming`), what waits for the person, and why a plugin cannot be put away now. It takes about a second: the engine of the terminal is started for each read, so a page reads it once and does not ask again by time or focus",
    via: ["store.list_organs"],
  }),
  row("POST", "/api/v1/organs/:id/enable", "organs", "local", {
    query: ["language"],
    scope: "person",
    body: ["command_id"],
    command: true,
    answer:
      "OrganRestored. The engine of the terminal turns a plugin on again and writes its account anew, so its 30 days begin now. What has no account, for example a skill, the kernel turns on alone",
    via: ["store.list_organs", "store.enable_organ", "ledger.record_organ"],
  }),
  row("POST", "/api/v1/organs/:id/disable", "organs", "local", {
    scope: "person",
    body: ["command_id"],
    command: true,
    answer: "OrganArchived",
    via: ["store.disable_organ"],
  }),
  row("POST", "/api/v1/organs/:id/archive", "organs", "local", {
    query: ["language"],
    scope: "person",
    body: ["command_id"],
    command: true,
    answer:
      "{ organ_id, before, after }, as the terminal's plugins archive says it: the files go into the archive and the account of the plugin says so. A plugin that is pinned or at work is refused (409 ERR_PINNED, ERR_IN_USE), with the words of the terminal. This server knows its commands until it ends: a repeat after that is refused with 409 ERR_ARCHIVED, because the plugin is in the archive already, and nothing is done twice",
    needs: ["site"],
    via: ["store.archive_organ", "ledger.record_organ"],
  }),
  row("POST", "/api/v1/organs/:id/restore", "organs", "local", {
    query: ["language"],
    scope: "person",
    body: ["command_id"],
    command: true,
    answer:
      "{ organ_id, before, after }, as the terminal's plugins restore says it: every byte comes back and the 30 days of the plugin begin anew. The kernel decides what may come back. This server knows its commands until it ends: a repeat after that is refused with 409 ERR_INVALID_TRANSITION, because the plugin is not in the archive any more, and nothing is done twice",
    needs: ["site"],
    via: ["store.restore_organ", "store.enable_organ", "ledger.record_organ"],
  }),
  row("GET", "/api/v1/skills", "organs", "session", {
    scope: "person",
    answer: "the listing of the prompt, the skills and what is wrong with them",
    needs: ["site"],
    via: ["store.list_organs", "ledger.organ_accounts"],
  }),
  row("POST", "/api/v1/skills/:id/pin", "organs", "local", {
    scope: "person",
    body: ["command_id"],
    command: true,
    answer: "OrganAccount, as the curator keeps it",
    needs: ["site"],
    via: ["ledger.pin_organ"],
  }),
  row("POST", "/api/v1/skills/:id/unpin", "organs", "local", {
    scope: "person",
    body: ["command_id"],
    command: true,
    answer: "OrganAccount, as the curator keeps it",
    needs: ["site"],
    via: ["ledger.pin_organ"],
  }),
  row("POST", "/api/v1/skills/:id/archive", "organs", "local", {
    scope: "person",
    body: ["command_id"],
    command: true,
    answer: "OrganAccount, as the curator keeps it",
    needs: ["site"],
    via: ["store.archive_organ", "ledger.record_organ"],
  }),
  row("POST", "/api/v1/skills/:id/restore", "organs", "local", {
    scope: "person",
    body: ["command_id"],
    command: true,
    answer: "OrganAccount, as the curator keeps it",
    needs: ["site"],
    via: ["store.restore_organ", "ledger.record_organ"],
  }),
  row("GET", "/api/v1/hooks", "organs", "session", {
    scope: "person",
    answer: "SiteHooks: is_on and the hooks, each with its state and its newest runs",
    needs: ["site"],
    via: ["flags.list", "run.list", "ledger.query_trace", "store.get_blob"],
  }),
  row("GET", "/api/v1/permissions", "organs", "local", {
    scope: "person",
    answer:
      "SitePermissions: the permission rules of the person, and what they have said about project folders. Taking one back is a command of the terminal",
    inPlan: false,
    needs: ["site"],
    via: [],
  }),
  // What the folder of the project starts by itself. The person reads all of it before the yes, and only at this computer.
  row("GET", "/api/v1/folder", "organs", "local", {
    scope: "person",
    answer:
      "{ asks }: SiteFolderAsk, or null when the folder starts nothing. Nothing is started for it",
    inPlan: false,
    needs: ["site"],
    via: [],
  }),
  row("POST", "/api/v1/folder", "organs", "local", {
    scope: "person",
    body: ["command_id", "sha256", "answer"],
    command: true,
    answer:
      "{ asks }: SiteFolderAsk with the answer of the person. 409 when the folder starts something else by now",
    inPlan: false,
    needs: ["site"],
    via: [],
  }),
  row("GET", "/api/v1/context-policies", "organs", "session", {
    scope: "person",
    answer: "SitePolicies: the default, and what each model has",
    needs: ["site"],
    via: ["profiles.list", "store.list_artifacts"],
  }),
  // The persona file: the page reads and writes it whole. A run reads it once when it starts (`packages/cli/src/work/assemble.ts`), so a
  // change counts from the next run.
  row("GET", "/api/v1/soul", "organs", "local", {
    scope: "person",
    answer: "SoulText (the text, its revision, the version before it)",
    needs: ["site"],
  }),
  row("PUT", "/api/v1/soul", "organs", "local", {
    scope: "person",
    body: ["command_id", "expected_revision", "text"],
    command: true,
    answer: "SoulText",
    needs: ["site"],
  }),
  // The count of a persona in tokens, against the limit of 1,000, as a run counts it. Without a tokenizer it is an estimate that is never
  // too small. It changes nothing.
  row("POST", "/api/v1/soul/count", "organs", "session", {
    scope: "person",
    body: ["text"],
    answer: "{ kind: counted or estimated, tokens, limit }",
    needs: ["site"],
    inPlan: false,
    via: [],
  }),
  row("GET", "/api/v1/tokenizer/status", "tokenizer", "session", {
    scope: "person",
    answer: "{ items: TokenizerReport[] }",
    needs: ["system"],
    via: ["tokenizer.list_profiles"],
  }),
  // Works out again what was learned about a model without a tokenizer file. It changes nothing: a switch is another row.
  row("POST", "/api/v1/tokenizer/calibrate", "tokenizer", "local", {
    scope: "person",
    body: ["provider_id", "model_id"],
    answer:
      "TokenizerDrift: what was learned, whether it is in use, and how often it would have helped",
    needs: ["system"],
    via: ["tokenizer.calibrate_drift"],
  }),

  // Providers, secrets, MCP and webhooks
  row("GET", "/api/v1/providers", "providers", "session", {
    scope: "person",
    answer: "ModelsView",
    needs: ["site"],
    // The key is named in the file; the kernel says only whether it is set.
    via: ["trust.secret_status"],
  }),
  row("PUT", "/api/v1/providers", "providers", "local", {
    scope: "person",
    body: ["command_id", "expected_revision", "default", "providers"],
    command: true,
    answer: "ModelsView",
    needs: ["site"],
  }),
  row("GET", "/api/v1/providers/models", "providers", "session", {
    scope: "person",
    answer: "{ items: ProviderModel[] }",
    needs: ["site"],
  }),
  // The two rows of the first guide and the one about its second step are beyond Appendix C (M7.7).
  row("GET", "/api/v1/providers/answering", "providers", "local", {
    scope: "person",
    answer: "SiteAnswering: the model servers that answer on this computer now",
    needs: ["site"],
    inPlan: false,
  }),
  row("GET", "/api/v1/first-guide", "system", "local", {
    scope: "person",
    answer: "SiteFirstGuide",
    needs: ["site"],
    inPlan: false,
  }),
  row("POST", "/api/v1/first-guide", "system", "local", {
    scope: "person",
    body: ["command_id"],
    command: true,
    answer: "SiteFirstGuide",
    needs: ["site"],
    inPlan: false,
  }),
  row("POST", "/api/v1/secrets", "secrets", "local", {
    scope: "person",
    body: ["command_id", "name", "value"],
    command: true,
    answer: "SecretState",
    via: ["trust.secret_set"],
  }),
  row("DELETE", "/api/v1/secrets/:name", "secrets", "local", {
    scope: "person",
    body: ["command_id"],
    command: true,
    answer: "SecretDropped",
    via: ["trust.secret_delete"],
  }),
  row("GET", "/api/v1/storage", "files", "session", {
    scope: "person",
    inPlan: false,
    answer:
      "SiteStorage: the folders of the home with their sizes and what a person may delete, what has no row, and the newest copy of the ledger",
    needs: ["site"],
  }),
  row("GET", "/api/v1/network", "providers", "session", {
    scope: "person",
    inPlan: false,
    answer:
      "SiteNetwork: the table of what may use the network, and whether each row may connect now",
    needs: ["site"],
  }),
  row("GET", "/api/v1/mcp", "providers", "session", {
    scope: "person",
    answer: "SiteToolServers: the servers of the person and of the project, and what was left out",
    needs: ["site"],
  }),
  row("POST", "/api/v1/mcp", "providers", "local", {
    scope: "person",
    body: ["command_id", "name", "settings", "replaces"],
    command: true,
    answer: "SiteToolServers",
    needs: ["site"],
  }),
  row("DELETE", "/api/v1/mcp", "providers", "local", {
    scope: "person",
    body: ["command_id", "name"],
    command: true,
    answer: "SiteToolServers",
    needs: ["site"],
  }),
  row("GET", "/api/v1/webhooks", "providers", "session", {
    scope: "person",
    answer: "{ items: SiteSender[] }",
    needs: ["site"],
    via: ["trust.secret_status", "ledger.outbox_pending"],
  }),
  row("POST", "/api/v1/webhooks", "providers", "local", {
    scope: "person",
    body: ["command_id", "name", "event", "secret", "replaces"],
    command: true,
    answer: "the sender; value has a secret that was made here, and it is shown this one time",
    needs: ["site"],
    via: ["trust.secret_set"],
  }),
  row("DELETE", "/api/v1/webhooks", "providers", "local", {
    scope: "person",
    body: ["command_id", "name"],
    command: true,
    answer: "{ items: SiteSender[] }",
    needs: ["site"],
    via: ["trust.secret_delete"],
  }),

  // Memory and galaxy
  row("GET", "/api/v1/memory/search", "memory", "session", {
    query: ["project_id", "q", "mode", "limit"],
    scope: "project",
    answer: "MemorySearch: items of MemoryHit (with score and parts), mode, worker",
    via: ["memory.fts_search"],
  }),
  row("GET", "/api/v1/memory/galaxy", "memory", "session", {
    query: ["project_id", "limit"],
    scope: "project",
    answer: "NoteGraph",
    via: ["memory.graph"],
  }),
  row("GET", "/api/v1/memory/note", "memory", "session", {
    query: ["project_id", "path"],
    scope: "project",
    answer: "SiteMemoryNote, by path",
    needs: ["site"],
    via: [],
  }),
  row("GET", "/api/v1/memory/probation", "memory", "session", {
    query: ["project_id", ...PAGE],
    scope: "project",
    answer: "Page of NoteHeader",
    via: ["memory.list_probation"],
  }),
  row("POST", "/api/v1/memory/probation/:id/approve", "memory", "local", {
    scope: "project",
    body: ["command_id", "content_sha256"],
    command: true,
    answer: "ApprovedNote",
    via: ["memory.approve_probation"],
  }),
  row("POST", "/api/v1/memory/probation/:id/reject", "memory", "local", {
    scope: "project",
    body: ["command_id", "content_sha256", "reason"],
    command: true,
    answer: "NoteHeader",
    via: ["memory.reject_probation"],
  }),
  row("POST", "/api/v1/memory/notes/:id/correct", "memory", "local", {
    scope: "project",
    inPlan: false,
    body: ["command_id", "content_sha256", "layer", "title", "body", "tags"],
    command: true,
    answer:
      "Remembered: the corrected note, whether it is new, and why it waits (empty when it does not)",
    needs: ["site"],
    via: ["memory.get_note"],
  }),
  row("POST", "/api/v1/memory/notes/:id/forget", "memory", "local", {
    scope: "project",
    inPlan: false,
    body: ["command_id", "content_sha256"],
    command: true,
    answer:
      "Forgotten: the note, the copies of the database that may still have it, and the notes made from it",
    needs: ["site"],
    via: ["memory.get_note"],
  }),
  row("POST", "/api/v1/memory/rebuild", "memory", "local", {
    scope: "person",
    inPlan: false,
    body: ["command_id"],
    command: true,
    answer: "{ items: MemoryProblem[] }: the files that the index could not take in, and why",
    needs: ["site"],
    via: [],
  }),

  // Cron, gateways and voice
  row("GET", "/api/v1/cron", "cron", "session", {
    query: PAGE,
    scope: "person",
    answer: "CronPage",
    via: ["cron.list"],
  }),
  row("POST", "/api/v1/cron", "cron", "local", {
    scope: "person",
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
  }),
  row("POST", "/api/v1/cron/:id/trigger", "cron", "local", {
    scope: "person",
    body: ["command_id", "event"],
    command: true,
    answer: "CronJob",
    via: ["cron.trigger_now"],
  }),
  row("POST", "/api/v1/cron/:id/pause", "cron", "local", {
    scope: "person",
    body: ["command_id", "expected"],
    command: true,
    answer: "CronJob",
    via: ["cron.pause"],
  }),
  row("POST", "/api/v1/cron/:id/resume", "cron", "local", {
    scope: "person",
    body: ["command_id", "expected", "next_run_utc", "replaces_utc"],
    command: true,
    answer: "CronJob",
    via: ["cron.resume"],
  }),
  row("GET", "/api/v1/cron/view", "cron", "session", {
    inPlan: false,
    query: [...PAGE, "language"],
    scope: "person",
    answer: "JobsPage",
    needs: ["site"],
    via: ["cron.list", "cron.history"],
  }),
  row("POST", "/api/v1/cron/proposals", "cron", "local", {
    inPlan: false,
    scope: "person",
    body: ["name", "when", "text", "timezone"],
    answer: "JobProposal",
    needs: ["site"],
  }),
  row("POST", "/api/v1/cron/new", "cron", "local", {
    inPlan: false,
    scope: "person",
    body: ["command_id", "name", "when", "text", "timezone", "shown"],
    command: true,
    answer: "CronJob",
    needs: ["site"],
    via: ["store.put_blob", "cron.register"],
  }),
  // Neither row sends a message, and only the second one opens a connection: the pairing that the owner begins.
  row("GET", "/api/v1/gateways/whatsapp/status", "gateways", "local", {
    scope: "person",
    answer:
      "WhatsAppStatus: the switch, the numbers (only whether they are given), the library, the paired device, the connection, whether the account answers for the owner, the messages that wait, and the pairing that is under way with its code",
    needs: ["site"],
    via: ["flags.get", "trust.device_list", "ledger.outbox_pending"],
  }),
  row("POST", "/api/v1/gateways/whatsapp/pair", "gateways", "local", {
    scope: "person",
    body: ["command_id", "stop"],
    command: true,
    answer:
      "WhatsAppPairing: the pairing that has begun, or the one that is under way already. With `stop` it ends, and nothing of it is kept. A pairing that cannot begin is refused with the next step (409 ERR_PAIRING)",
    needs: ["site"],
    via: ["flags.get"],
  }),
  // The engines of the voice program that are there and those that are not. Asking starts none of them and gives no sound.
  row("GET", "/api/v1/voice", "voice", "session", {
    scope: "person",
    answer:
      "what the voice program has: the engines that are there and those that are not, what speaks each language, ffmpeg and the sandbox",
    needs: ["site"],
    inPlan: false,
    via: [],
  }),
  // A message then names the picture in `pictures`. It begins nothing by itself.
  row("POST", "/api/v1/pictures", "sessions", "session", {
    inPlan: false,
    scope: "person",
    mobile: true,
    body: ["command_id", "picture", "session_id"],
    bodyBytes: MOST_PICTURE_BODY,
    command: true,
    answer:
      "GivenPicture: the ID by which a message names it, and its size as it was made anew; `picture` is a PNG or JPEG of at most 8 MiB in base64. `session_id` names the conversation, whose own model counts. ERR_PICTURE_UNSEEN when the model gets no pictures",
    needs: ["site"],
  }),
  // The recorder of the phone sends its recording here, and gets the words back. It begins nothing: the person reads the words first.
  row("POST", "/api/v1/voice/transcribe", "voice", "session", {
    scope: "person",
    mobile: true,
    body: ["command_id", "sound"],
    bodyBytes: MOST_RECORDING_BYTES,
    command: true,
    answer:
      "Heard: the words, or the code of why there are none; `sound` is a wav of at most a minute in base64",
    needs: ["site"],
  }),
  row("POST", "/api/v1/voice/speak", "voice", "session", {
    scope: "person",
    mobile: true,
    body: ["command_id", "text", "form"],
    command: true,
    answer:
      "Spoken: the sound in base64 with its form (ogg or wav), or the code of why there is none. With `form` wav it is no Ogg",
    needs: ["site"],
  }),

  // Telemetry and hardware
  row("GET", "/api/v1/traces", "telemetry", "session", {
    query: ["project_id", ...PAGE],
    scope: "project",
    answer: "Page of TraceSummary",
    needs: ["system"],
    via: ["ledger.list_traces"],
  }),
  row("GET", "/api/v1/traces/:traceId", "telemetry", "session", {
    scope: "project",
    answer: "{ items: SpanRecord[] }",
    needs: ["system"],
    via: ["ledger.query_trace"],
  }),
  // Loopback only: the local listener serves it, and the home-network listener does not. It names no route, run, file or text.
  row("GET", "/metrics", "telemetry", "public", {
    scope: "open",
    why: "counts of requests and refusals; it names no route, run, device or text",
    answer: "text of Prometheus",
  }),
  row("GET", "/api/v1/hardware/status", "telemetry", "session", {
    scope: "person",
    answer: "HardwareStatus",
    via: ["ability.hardware", "kernel.resource_status"],
  }),

  // Arena, flags and profiles
  row("GET", "/api/v1/arena/runs", "arena", "session", {
    query: PAGE,
    scope: "person",
    answer: "Page of ArenaRunRow",
    via: ["arena.list_runs"],
  }),
  row("GET", "/api/v1/arena/runs/:id", "arena", "session", {
    scope: "person",
    answer: "ArenaRunReport",
    via: ["arena.get_run"],
  }),
  row("GET", "/api/v1/flags", "arena", "session", {
    query: PAGE,
    scope: "person",
    answer: "Page of FeatureFlag",
    via: ["flags.list"],
  }),
  row("PUT", "/api/v1/flags", "arena", "local", {
    scope: "person",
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
    via: ["flags.get", "flags.set"],
  }),
  row("GET", "/api/v1/profiles", "arena", "session", {
    query: PAGE,
    scope: "person",
    answer: "Page of ModelProfile",
    via: ["profiles.list"],
  }),
  row("GET", "/api/v1/evolve/economics", "evolution", "session", {
    query: ["limit"],
    scope: "person",
    answer: "EvolutionAccounts",
    via: ["promotion.accounts"],
  }),
  row("POST", "/api/v1/evolve/go-on", "evolution", "local", {
    scope: "person",
    inPlan: false,
    body: ["command_id", "began_at"],
    command: true,
    answer:
      "The kernel's answer to promotion.go_on: { ended }, the pause that this has ended. The body names the pause that the page has shown by the moment it began (null when the kernel cannot read it); when that one is over or another one has begun, 409 ERR_STALE_BASE and nothing changes",
    via: ["promotion.accounts", "promotion.go_on"],
  }),
  row("GET", "/api/v1/ability", "evolution", "session", {
    query: ["provider_id", "model_id", "version", "quantization"],
    scope: "person",
    inPlan: false,
    answer:
      "AbilityView: { hardware: HardwareAnswer, model: ModelLevel | null }. The model is answered when the page names it with provider_id, model_id and version together; a model whose level was never measured is level 0, not an error",
    via: ["ability.hardware", "ability.level"],
  }),
  row("GET", "/api/v1/ability/levels", "evolution", "session", {
    scope: "person",
    inPlan: false,
    answer:
      "{ items: SiteModelLevel[] }: each model that is set up, the exact version that its server has now, and its level with the evidence and the reason",
    needs: ["site"],
    via: ["ability.level"],
  }),
  row("GET", "/api/v1/brake", "evolution", "session", {
    scope: "person",
    inPlan: false,
    answer:
      "{ everybody: BrakeRow, models: BrakeOfModel[] }: the changes that failed one after the other, and the brake of each model",
    via: ["ability.brake"],
  }),
  row("POST", "/api/v1/brake/release", "evolution", "local", {
    scope: "person",
    inPlan: false,
    body: ["command_id", "provider_id", "model_id"],
    command: true,
    answer:
      "The kernel's answer to ability.release_brake. With provider_id and model_id together the brake of that model is released; without them, the brake of everybody. The page shows what will change and asks first",
    via: ["ability.release_brake"],
  }),
  row("GET", "/api/v1/restore/preview", "evolution", "session", {
    scope: "person",
    inPlan: false,
    answer:
      "LastGood: the last good state, what a restore would move back now (back), and the edits of a person that stand in the way (compared). live_sha256 is the live version that the next restore must name",
    via: ["store.last_good"],
  }),
  row("POST", "/api/v1/restore", "evolution", "local", {
    scope: "person",
    inPlan: false,
    body: ["command_id", "state_id", "live_sha256"],
    command: true,
    answer:
      "RestoreDone. Refused with 409 ERR_STALE_BASE when the live version is not the one the preview named. A file that a person has edited stays, and is named",
    via: ["store.last_good", "store.restore_good"],
  }),
  row("GET", "/api/v1/evolve/candidates/:id/change", "evolution", "session", {
    query: ["lines"],
    scope: "person",
    inPlan: false,
    answer:
      "The lines of a change, file by file: how each file changes (new, changed or deleted), its lines with a sign, and how many lines are left out. With lines=false the same files and numbers come without any line, for a list of many changes. A file of the store that is not what its manifest says is refused (409 ERR_LEARN_DRIFT)",
    needs: ["site"],
    via: ["promotion.rollout", "promotion.candidates", "store.get_manifest"],
  }),
  row("GET", "/api/v1/evolve/candidates/:id/bundle", "evolution", "session", {
    scope: "person",
    inPlan: false,
    answer:
      "What the engine has written about a change of the program: the REPORT.md of the bundle as text, its folder below the home, and its state (current or outdated, with why). 404 when there is none, and 503 ERR_UNAVAILABLE when the engine cannot compare it, as in an installed program without a checkout",
    needs: ["site"],
    via: ["promotion.candidates", "promotion.decision", "promotion.check_part"],
  }),
  row("GET", "/api/v1/ideas", "evolution", "session", {
    query: PAGE,
    scope: "person",
    answer: "Page of IdeaCard",
    via: ["ideas.list"],
  }),
  row("GET", "/api/v1/sessions/search", "sessions", "session", {
    query: ["q", "project_id", "session_id", "branch", "outcome", "since", "until", ...PAGE],
    scope: "project",
    answer: "Page of EntryHit",
    via: ["ledger.session_search"],
  }),
  // A phone answers a question of the model with it. Like a message, it is for a phone that answers for the owner and for no other.
  row("POST", "/api/v1/sessions/:id/steer", "sessions", "session", {
    scope: "project",
    mobile: true,
    body: ["command_id", "text", "pictures"],
    command: true,
    answer:
      "{ run_id }: the words wait for this run, which reads them after its current call. A run that ends before that leaves them unread",
    needs: ["system", "talk"],
    via: ["ledger.session_get", "run.list", "ledger.outbox_enqueue"],
  }),
  row("GET", "/api/v1/jobs", "sessions", "session", {
    query: ["session", "limit"],
    scope: "person",
    answer:
      "{ jobs: JobView[] }: the commands that run in the background, the newest first, with their session, their state, how they ended and how much they have printed",
    needs: ["system"],
    via: ["jobs.list"],
  }),
  row("GET", "/api/v1/autopromote", "evolution", "local", {
    scope: "person",
    answer: "AutoPromote",
    via: ["guards.killswitch_status"],
  }),
  row("PUT", "/api/v1/autopromote", "evolution", "local", {
    scope: "person",
    body: ["command_id", "enabled"],
    command: true,
    answer: "AutoPromote",
    via: ["guards.set_autopromote"],
  }),

  // Files and preview
  row("GET", "/api/v1/files/tree", "files", "session", {
    query: ["path", "run"],
    scope: "project",
    answer: "FileTree",
    via: ["run.get"],
  }),
  row("GET", "/api/v1/files/content", "files", "session", {
    query: ["path", "run"],
    scope: "project",
    answer: "FileText",
    via: ["run.get"],
  }),
  // A diff of a run, full screen on the phone when the person asks for it. Reading only.
  row("GET", "/api/v1/files/diff", "files", "session", {
    query: ["run"],
    scope: "project",
    mobile: true,
    answer: "DiffView",
    via: ["run.review"],
  }),
  // Outside Appendix C: the files that the run itself wrote, with their size.
  row("GET", "/api/v1/files/made", "files", "session", {
    query: ["run"],
    scope: "project",
    answer: "MadeView",
    via: ["run.review"],
    inPlan: false,
  }),

  // Outside Appendix C: in which order a person reads the changes, asked only when somebody wants it: it can make the index of a project.
  row("GET", "/api/v1/files/order", "files", "session", {
    query: ["run"],
    scope: "project",
    needs: ["order"],
    answer: "OrderView",
    via: ["run.review"],
    inPlan: false,
  }),

  // Outside Appendix C: a frame needs an address of its own, whose answer puts it into a sandbox (plan H13 "Trust in previews").
  row("POST", "/api/v1/files/preview", "files", "session", {
    scope: "open",
    why: "the text comes from the page itself, and it is given back to the same session once and kept nowhere; a picture is read only inside of a project that the session may see",
    body: ["kind", "text", "path", "sha256", "run", "theme", "language"],
    via: ["run.get", "store.get_blob"],
    answer: "NewPreview",
    inPlan: false,
  }),
  row("GET", "/api/v1/files/preview/:id", "files", "public", {
    scope: "open",
    why: "a frame sends no token; the address cannot be guessed, works once, and only with the cookie of the session that has made it",
    answer: "a page that runs in a sandbox, without the origin of this one and without a network",
    inPlan: false,
  }),

  // Outside Appendix C: the page asks what this build has.
  row("GET", "/api/v1/capabilities", "system", "session", {
    scope: "open",
    why: "the rows of this table; it names no project and no data of the person",
    answer: "Capabilities",
    inPlan: false,
  }),
];

/** The WebSocket of the stream. It is not a row of the table, because it is no route of the table's kind. */
export const STREAM_ROUTE = "WS /ws/v1/stream";

export const keyOf = (entry: Pick<Entry, "method" | "path">): string =>
  `${entry.method} ${entry.path}`;
