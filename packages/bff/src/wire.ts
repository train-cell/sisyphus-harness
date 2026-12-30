/**
 * What the server and the page say to each other (plan Appendix C). The page imports this file, so nothing of Node may stand here. The
 * types of the kernel are the ones of `@harness/protocol`.
 */
import type {
  ContractTypes,
  EffectRecord,
  MethodResults,
  Proposal,
  ProposalPage,
  UnreadableProposal,
} from "@harness/protocol";
import type { MadeFile } from "@harness/tools";
import type { ModelsNow } from "./models-now.ts";
import type { PhoneStanding } from "./phone-wire.ts";
import type {
  SiteAlias,
  SiteBundle,
  SiteMemoryProblem,
  SiteModelView,
  SiteProviderView,
} from "./ports.ts";

export * from "./channel-wire.ts";
export * from "./grow-wire.ts";
export * from "./phone-wire.ts";
export * from "./picture-wire.ts";

export const API_VERSION = 1;
export const DEFAULT_PORT = 7420;
export const API = "/api/v1";
export const STREAM_PATH = "/ws/v1/stream";
/** The page names both when it opens the WebSocket. A ticket in the address would end up in logs, and this header does not. */
export const STREAM_PROTOCOL = "stream.v1";
export const TICKET_PREFIX = "ticket.";
export const CSRF_HEADER = "x-csrf-token";

export type Run = ContractTypes["Run"];
export type RunEvent = ContractTypes["RunEvent"];
export type Receipt = ContractTypes["ResultReceipt"];
type Approval = ContractTypes["ApprovalRecord"];
export type GivenAnswer = MethodResults["run.review"]["approvals"]["answers"][number];

/** `never`: the same request fails again. `safe`: it can be sent again as it is. `after_reconcile`: look first at how things stand. */
export type Retry = "never" | "safe" | "after_reconcile";

export interface ApiFailure {
  readonly code: string;
  /** Safe to show. It names no secret and no content of another project. */
  readonly message: string;
  readonly retry: Retry;
}

export type Envelope<T> =
  | {
      readonly v: typeof API_VERSION;
      readonly ok: true;
      readonly data: T;
      /** The revision that a change of this answer has to name, or null. */
      readonly revision: number | null;
    }
  | { readonly v: typeof API_VERSION; readonly ok: false; readonly error: ApiFailure };

/**
 * What the computer can do, as it was measured, and how it is at this moment, with the owner's models: which are in memory and how fast
 * each one was last. `models` is null where the program cannot read them (no port of the models).
 */
export type HardwareStatus = MethodResults["ability.hardware"] &
  Pick<MethodResults["kernel.resource_status"], "machine" | "free_bytes"> & {
    readonly models: ModelsNow | null;
  };

/** The owner's limits as the kernel reads them from `config/limits.json`, and what is used and held of each one now. Unknown is null. */
export interface BudgetView {
  readonly file: "config/limits.json";
  /** `unreadable` when the kernel refuses the file: then nothing may cost money until it is written again. */
  readonly state: "read" | "unreadable";
  readonly reason: string | null;
  readonly rows: readonly BudgetRow[];
  readonly trials: readonly { readonly name: string; readonly value: number }[];
  readonly wrong_days: readonly string[];
}

export interface BudgetRow {
  readonly scope: "turn" | "day" | "month" | "provider" | "every_other_provider";
  /** The provider's ID as the file names it; null for the rows of all providers together. */
  readonly name: string | null;
  readonly set_by: "owner" | "default";
  readonly limit_tokens: number | null;
  readonly limit_usd: number | null;
  /** Settled and uncertain tokens. Null where the kernel counts nothing for the row (a turn is counted when it runs). */
  readonly used_tokens: number | null;
  readonly held_tokens: number | null;
  readonly left_tokens: number | null;
  readonly used_usd: number | null;
  readonly left_usd: number | null;
  /** Calls whose price is not known: their money is not in `used_usd`. */
  readonly unknown_price_calls: number | null;
}

export interface SessionView {
  readonly expires_at: string;
  /** The project in which this page can begin a run, or null. */
  readonly project: {
    readonly id: string;
    readonly name: string;
    readonly branch: string | null;
  } | null;
  readonly command: string;
  /** For the session of a paired phone: whether its owner lets it answer for them now. Null for the person at this computer. */
  readonly phone: { readonly acts: boolean } | null;
}

/**
 * What signing in gives, and only that one time. A cookie knows no ports: this browser also shows it to another program on this computer
 * that listens on 127.0.0.1 and that a person opens. The token never goes there, so the cookie alone reads nothing and changes nothing.
 */
export interface NewSession extends SessionView {
  readonly csrf_token: string;
}

/** For opening one WebSocket, soon and once. */
export interface NewTicket {
  readonly ticket: string;
}

/** Everything that a yes covers. The one-use number and the seal of the record stay on the server: nobody decides by them. */
export type Question = Omit<Approval, "nonce" | "receipt_mac"> & {
  readonly short_code: string;
  /** The change of the harness that it is about, or null. Such a question belongs to no run (D67). */
  readonly change_id: string | null;
  /** The files of the project that a yes would let it change (D240). Their lines come with `FilesCard`. */
  readonly files?: readonly string[];
  /**
   * Its command lives from the network, which no command of a run has, also after a yes. `no_server`: a command of git, and nobody can read in it
   * whether it means a folder of this computer. `code`: what it fetches could run at once, so nobody names another place for it. Without it there is
   * nothing to say.
   */
  readonly network?: "none" | "no_server" | "code";
  /**
   * Questions with one mark came with one answer of the model, and one yes says the same about them (D291). The run goes on when each has an answer.
   * Null for one that stands alone.
   */
  readonly together: string | null;
};

export interface OpenApprovals {
  readonly questions: readonly Question[];
  /** Questions that were changed after they were asked. They cannot be answered. */
  readonly tampered: readonly string[];
  readonly fault: string | null;
  /** The clock of the server, because the one of the browser can be wrong. */
  readonly now: string;
}

/** The same list with what a paired phone has to know of itself. Null for the person at this computer. */
export interface QuestionList extends OpenApprovals {
  readonly phone: PhoneStanding | null;
}

export interface RunView {
  readonly run: Run;
  /** Its program should be at work and is gone. */
  readonly is_lost: boolean;
  /** The branch on which the run works, or null when nobody has written it down. */
  readonly branch: string | null;
  readonly effects: readonly EffectRecord[];
  readonly approvals: OpenApprovals & {
    readonly answers: readonly GivenAnswer[];
    /**
     * Questions were changed, and this session is not told which: the changed record cannot say to which project it belongs. One of this
     * run may be among them.
     */
    readonly hasHidden: boolean;
    /** The kinds of commands that the person at this computer can allow for good, in words, by the IDs of the questions. */
    readonly always: Readonly<Record<string, string>>;
  };
}

/** Words of a person for a run that had ended before it read them. */
export interface UnreadWords {
  readonly message_id: string;
  readonly text: string;
}

/**
 * A run in a list. An account of the harness holds the money of a trial. No program was ever at work there, so none is gone (`is_lost`), and nobody
 * waits for it.
 */
export type ListedRun = MethodResults["run.list"]["runs"][number] & {
  readonly is_account: boolean;
  /** The name that the person gave its conversation (null when none). */
  readonly conversation: string | null;
};

/** A place in a conversation where the words were found, with the name of the conversation. */
export type NamedHit = MethodResults["ledger.session_search"]["items"][number] & {
  readonly conversation: string | null;
};

/** Runs, the newest first. The goal of each is its beginning. With `has_more` there are older ones that are not here. */
export interface RunList {
  readonly runs: readonly ListedRun[];
  /** The names of the projects of these runs, by their IDs. */
  readonly projects: Readonly<Record<string, string>>;
  readonly has_more: boolean;
  /** The place where the next page begins, when the page was one question of the kernel; null when none can go on from here. */
  readonly next_cursor: string | null;
}

/** A conversation as the list and the head show it: its record, and the name that the person gave it (null when none). */
export type NamedSession = MethodResults["ledger.session_list"]["sessions"][number] & {
  readonly name: string | null;
};

/** Sessions, the last changed first. */
export interface SessionList {
  readonly sessions: readonly NamedSession[];
  readonly has_more: boolean;
}

export interface NewRun {
  readonly command_id: string;
  readonly goal: string;
  readonly mode: RunMode;
  /** Only models on this computer may work on it. */
  readonly local_only?: boolean;
}
export const RUN_MODES = ["ask", "plan", "worktree", "accept_edits"] as const;
export type RunMode = (typeof RUN_MODES)[number];
/** What a message to a conversation may ask for. Neither changes the project itself. */
export const MESSAGE_MODES = ["plan", "worktree"] as const;
export type MessageMode = (typeof MESSAGE_MODES)[number];

/** What the engine has written about a change of the program itself, and whether it still fits. */
export type ChangeBundle = Omit<Extract<SiteBundle, { kind: "answered" }>, "kind"> & {
  readonly candidate_id: string;
};

export interface Begun {
  readonly run_id: string;
  readonly session_id: string;
}

export interface CancelBody {
  readonly command_id: string;
  /** The `lease_epoch` of the run that the person saw. After a resume it is another one. */
  readonly expected_revision: number;
  readonly reason?: string;
}

export interface DecisionBody {
  readonly command_id: string;
  /** The `decision_revision` and the digest of the question that the person saw. */
  readonly expected_revision: number;
  readonly payload_sha256: string;
}

/** The same with the digest of the rule that the person has read. */
export interface AlwaysBody extends DecisionBody {
  readonly rule_sha256: string;
}

export interface Decided {
  readonly approval_id: string;
  readonly status: Approval["status"];
  readonly decision_revision: number;
}

export interface DiffLine {
  /** `~`: some equal lines are left out here. */
  readonly sign: " " | "+" | "-" | "~";
  readonly old: number | null;
  readonly now: number | null;
  readonly text: string;
}

/** One file that a question would change (D240). The kernel has made the lines, and the yes is for exactly these. */
export interface AskedFile {
  readonly path: string;
  readonly how: "new" | "changed";
  /** Null when its lines are not shown. */
  readonly added: number | null;
  readonly removed: number | null;
  readonly lines: readonly DiffLine[];
  /** So many lines had no room, and so many of the shown ones have a covered key in them or are too long. */
  readonly missing: number;
  readonly partial: number;
  readonly why: "too_large" | "private" | null;
}

export interface FilesCard {
  readonly files: readonly AskedFile[];
  /** Every line is here, and whole. A phone says yes only then. */
  readonly is_whole: boolean;
  /** Only for a phone: there are more lines than it shows, so it gets none of them. */
  readonly is_too_long: boolean;
}

export interface FileChange {
  readonly path: string;
  readonly how: "new" | "changed" | "deleted";
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly DiffLine[];
  /** Why there are no lines, or not all of them. */
  readonly why: string | null;
}

export interface DiffView {
  readonly run_id: string;
  /** The commit that the files are compared with. What an earlier task of the conversation had left there is no change of this run. */
  readonly base_revision: string | null;
  /** `by_run`: the record of the run names this file. The others were changed by a command, by somebody else, or before it began. */
  readonly files: readonly (FileChange & { readonly by_run: boolean })[];
  /** Another diff has another digest. */
  readonly revision: string;
  /** The last event of the run when the files were read. */
  readonly seq: number;
}

/** In which order a person reads the changes of a run: what other files use comes first, and what a program has written comes last. */
export interface OrderView {
  readonly files: readonly {
    readonly path: string;
    readonly place: "used" | "alone" | "made";
    /** So many other files use it, or used it before the change. Null when nobody could say. */
    readonly users: number | null;
  }[];
  /** Why the index of the code did not say it of all of them, or null. */
  readonly unknown: string | null;
}

/** The files that a run itself wrote, as its record names them: what a command wrote is not among them. */
export interface MadeView {
  readonly run_id: string;
  /** `hidden`: it holds secrets by its name, so the page does not open it. */
  readonly files: readonly (MadeFile & { readonly hidden: boolean })[];
  /** So many more were written, and nobody looked at them. */
  readonly more: number;
}

/** One folder of a project. A link is named and never followed, and a file that holds secrets by its name is `hidden`: nobody reads it. */
export interface FileTree {
  readonly path: string;
  readonly items: readonly {
    readonly path: string;
    readonly kind: "dir" | "file" | "link" | "other";
    readonly hidden: boolean;
  }[];
  readonly truncated: boolean;
}

/** The text of a file. `sha256` is the digest of its real bytes; `redacted` says that secrets were taken out of the text. */
export interface FileText {
  readonly path: string;
  readonly text: string;
  readonly sha256: string;
  readonly line_end: "\r\n" | "\n" | null;
  readonly redacted: boolean;
}

/** What the page can show in a frame of its own. */
export const PREVIEW_KINDS = ["html", "svg", "markdown", "mermaid"] as const;
export type PreviewKind = (typeof PREVIEW_KINDS)[number];
/** A longer text is read as text. */
export const PREVIEW_LETTERS = 200_000;

interface PreviewLook {
  readonly theme: "dark" | "light";
  readonly language: "en" | "el";
}
export interface PreviewWish extends PreviewLook {
  readonly kind: PreviewKind;
  readonly text: string;
}
/** A picture of the project, or of the folder in which a run works, or one that a run has kept in its record, such as that of a web page. */
export type PictureOf =
  | { readonly kind: "picture"; readonly path: string; readonly run?: string }
  | { readonly kind: "picture"; readonly sha256: string; readonly run: string };
/** The server reads it, and its bytes never come into the page itself. */
export type PictureWish = PreviewLook & PictureOf;
/** What stands in the document of the frame. The text of a picture is the whole of it, as an address that loads nothing. */
export type FrameWish = PreviewWish | (PreviewLook & Picture);
interface Picture {
  readonly kind: "picture";
  readonly text: string;
  /** The path of its file. Null: a run has kept it of a web page. */
  readonly name: string | null;
}

/** The address for the frame. It can be opened once, by the same browser, in the next seconds. */
export interface NewPreview {
  readonly path: string;
}

export interface BlobPart {
  readonly sha256: string;
  readonly offset: number;
  readonly total: number;
  readonly next_offset: number | null;
  readonly data_base64: string;
  /** Whether a stored secret is hidden in this part. Each byte of it is a `*` then, so the places of all others stay. */
  readonly redacted: boolean;
}

export interface Health {
  readonly status: "ok";
  readonly api: typeof API_VERSION;
}
/** Only a session is told more than that the server lives. */
export interface HealthInside extends Health {
  readonly kernel:
    | { readonly status: "ok"; readonly version: string }
    | { readonly status: "unavailable"; readonly code: string };
  /** Routes of the plan that this build does not have. */
  readonly unavailable: readonly string[];
}

/** One route of the table as the page sees it. `via` names the kernel methods that answer it. */
export interface CapabilityLine {
  readonly method: string;
  readonly path: string;
  readonly group: string;
  readonly who: string;
  readonly mobile: boolean;
  readonly via: readonly string[];
}

/** One command of the terminal, as its list of commands shows it. */
export interface CommandLine {
  /** One word, or two like `eval compare`. */
  readonly name: string;
  /** What comes after the name, for example `["RUN"]`. A `?` at the end says that it may be missing. */
  readonly places: readonly string[];
  readonly summary: string;
}

/** What the server has now, and what is missing with the reason (plan Appendix C). */
export interface Capabilities {
  readonly api: typeof API_VERSION;
  readonly available: readonly CapabilityLine[];
  readonly unavailable: readonly (CapabilityLine & { readonly reason: string })[];
  /** The commands of the terminal. The page finds things by the same list (plan H13 "Desktop layout"). */
  readonly commands: readonly CommandLine[];
}

/**
 * One message of a stream. `live`: everything up to the committed mark was given, and what follows happens now. `lost`: the kernel does
 * not answer, and the server tries again. `reset`: the events up to `cursor` are not given, and `run` is how things stood at it.
 */
export type StreamMessage =
  | { readonly type: "event"; readonly event: RunEvent }
  | {
      readonly type: "reset";
      readonly why: ResetReason;
      readonly cursor: number;
      readonly run: Run;
    }
  | { readonly type: "live"; readonly cursor: number }
  | { readonly type: "lost" }
  | { readonly type: "ended"; readonly cursor: number }
  | { readonly type: "failure"; readonly error: ApiFailure };

/** `expired`: the events are gone. `overflow`: this reader was too slow for them, and they can be read again. */
export type ResetReason = "expired" | "overflow";

/** What a WebSocket carries: the same messages, each with its run. `alive`: nothing has happened, and the server is there. */
export type SocketMessage =
  | (StreamMessage & { readonly run_id: string | null })
  | { readonly type: "alive"; readonly run_id: null };
export type SocketRequest =
  | { readonly type: "follow"; readonly run_id: string; readonly after: number }
  | { readonly type: "leave"; readonly run_id: string };

export type ChangeStatus = ContractTypes["CandidateStatus"];
/** A change of the harness itself. Of a damaged one only the names and the state read; it goes on nowhere, and a person can end it. */
export type AnyChange = Proposal | UnreadableProposal;

/** The changes of one question. With `has_more` there are others, which the cursor gives when there is one. */
export interface ChangeQueue extends ProposalPage {
  readonly has_more: boolean;
  /** For a question about one part: whether its files were edited by hand, and the digest of those edits. */
  readonly drift: { readonly drifted: boolean; readonly live_sha256: string | null } | null;
}

/** A candidate as the page reads it: the newest word of the gate (null until it has said one), the story of the change, and where it
 * stands for a person (`standingOf`: a correction that the person has taught waits for the yes whatever the kernel calls it). */
export interface CandidateView {
  readonly candidate_id: string;
  readonly decision: MethodResults["promotion.decision"];
  readonly story: MethodResults["promotion.rollout"];
  readonly standing: ChangeStatus;
}

/** What this computer may carry, and the measured level of one model when the page names it (`GET /api/v1/ability`). */
export interface AbilityView {
  readonly hardware: MethodResults["ability.hardware"];
  readonly model: MethodResults["ability.level"] | null;
}

export const isDamaged = (one: AnyChange): one is UnreadableProposal => "problem" in one;

/** A correction that the person has taught. They read its lines and decide, and no gate looks at it. The kernel has the same rule. */
export const isLesson = (one: AnyChange): boolean =>
  !isDamaged(one) &&
  one.candidate.cluster_id.startsWith("lesson-") &&
  one.candidate.artifact_type === "prompt_module" &&
  one.candidate.trust_ring === "ring_2a";

/** Where a change stands for a person. A correction waits for the yes from the beginning, whatever the kernel calls that. */
export const standingOf = (one: AnyChange): ChangeStatus => {
  if (isDamaged(one)) return one.status as ChangeStatus;
  const { status } = one.candidate;
  const isWaiting = isLesson(one) && (status === "staged" || status === "evaluating");
  return isWaiting ? "awaiting_approval" : status;
};

export type { RunAgent, RunAgents } from "./agents.ts";
export type { RunCosts, Share, Tokens } from "./costs.ts";
export type { ForkedFiles, Gap, LeftFile, Look, Pins, Way } from "./fork.ts";
/** What the program says of a note that a person forgot: the note, and where its words may still be. */
export interface Forgotten {
  readonly note_id: string;
  readonly backups: readonly string[];
  readonly made_from_it: readonly string[];
  readonly kept_ended: readonly string[];
}

/** A correction as the server keeps it: the corrected note, whether it is new, and why it waits (empty when it is in force). */
export interface Remembered {
  readonly note: Readonly<Record<string, unknown>>;
  readonly is_new: boolean;
  readonly waits: string;
  readonly still_in_force: readonly string[];
}

/** The index made again: the files it could not take in, each with its path, its code and the reason in English. */
export interface RebuildAnswer {
  readonly items: readonly SiteMemoryProblem[];
}

/** One model of a provider as the page reads it (GET /api/v1/providers). Only whether a price is set, never the price. */
export type ModelView = SiteModelView;

/** The name of a stored key and whether it is set. Its value is never given. */
export interface KeyView {
  readonly name: string;
  readonly is_set: boolean;
}

/** One provider as the page reads it. */
export interface ProviderView extends Omit<SiteProviderView, "secret" | "more_keys"> {
  readonly key: KeyView | null;
  /** The keys behind the first one, in the order in which they are used. */
  readonly more_keys: readonly KeyView[];
}

/** The models of the person, the default and the providers (GET /api/v1/providers). The revision is what the next change names. */
export interface ModelsView {
  readonly revision: string | null;
  readonly default: string | null;
  readonly providers: readonly ProviderView[];
  readonly routing: unknown;
  readonly ask_ports: readonly number[];
  /** The second names of the models. They are given in the terminal. */
  readonly aliases: readonly SiteAlias[];
  readonly aliases_problem: string | null;
}

export type {
  CodeFileWhy,
  DoctorFine,
  DoctorLacks,
  DoctorWords,
  NetworkWhy,
} from "./doctor-values.ts";
export { evolutionPausesOf, type MonthMoney } from "./evolution-pause.ts";
export type { LoadedModel, ModelNow, ModelsNow, ProviderNow } from "./models-now.ts";
export type {
  AlwaysRule,
  SiteChangeFile,
  SiteDaemon,
  SiteDaemonJob,
  SiteDoctor,
  SiteFinding,
  SiteFolder,
  SiteFolderAsk,
  SiteHook,
  SiteHookRun,
  SiteHooks,
  SiteJob,
  SiteJobMoment,
  SiteJobProposal,
  SiteJobRun,
  SiteJobs,
  SiteJobWish,
  SiteModelLevel,
  SiteModelPolicies,
  SiteNetwork,
  SiteNetworkRow,
  SiteNight,
  SiteNightStep,
  SitePartEdits,
  SitePermissions,
  SitePolicies,
  SitePolicy,
  SiteRule,
  SiteSkill,
  SiteSkills,
  SiteSoul,
  SiteSoulCount,
  SiteStorage,
  SiteToolServer,
  SiteToolServers,
  SiteVoice,
  SiteVoiceHearing,
  SiteVoiceSpeech,
} from "./ports.ts";
