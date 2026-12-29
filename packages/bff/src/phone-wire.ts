/** What only the page of a paired phone is told (plan H13, H15 "Mobile"). The page imports this file, so nothing of Node may stand here. */
import type { ContractTypes, MethodResults } from "@harness/protocol";
import type { OpenApprovals, StreamMessage } from "./wire.ts";

type SessionRecord = MethodResults["ledger.session_list"]["sessions"][number];
type Run = ContractTypes["Run"];
type Receipt = NonNullable<Run["receipt"]>;

/** A conversation as a phone knows it: no folder, and not with which model. */
export interface PhoneSession
  extends Pick<
    SessionRecord,
    "session_id" | "git_branch" | "mode" | "status" | "created_at" | "updated_at"
  > {
  /** The name that the owner knows, so the page needs no other answer for it. Null: the conversation belongs to no project. */
  readonly project_name: string | null;
  /** The name that the person gave the conversation at the computer, or null. */
  readonly name: string | null;
}
export interface PhoneSessions {
  readonly sessions: readonly PhoneSession[];
  readonly has_more: boolean;
}

/** Where a run stands and what proves its result: no folder, no command, no cost. */
export interface PhoneRun
  extends Pick<
    Run,
    "run_id" | "session_id" | "state" | "state_reason" | "created_at" | "updated_at"
  > {
  readonly contract: {
    readonly acceptance_checks: readonly Pick<
      Run["contract"]["acceptance_checks"][number],
      "check_id" | "kind"
    >[];
  };
  readonly receipt?: {
    readonly checks: readonly Pick<Receipt["checks"][number], "check_id" | "outcome">[];
  };
}
export interface PhoneRunView {
  readonly run: PhoneRun;
  /** Its program should be at work and is gone. */
  readonly is_lost: boolean;
  readonly branch: string | null;
  /** The questions of this run that this phone may answer. */
  readonly approvals: OpenApprovals;
}

/** A message of a stream as a phone gets it (`phone-view.ts`). */
export type PhoneMessage =
  | Exclude<StreamMessage, { readonly type: "reset" }>
  | (Omit<Extract<StreamMessage, { readonly type: "reset" }>, "run"> & { readonly run: PhoneRun });

/** How a paired phone stands to the questions of its owner. */
export interface PhoneStanding {
  /** Whether the owner lets this phone answer for them now. A phone that may not only reads. */
  readonly acts: boolean;
  /** How many questions wait that this phone cannot answer. It is told their number and nothing else of them. */
  readonly at_computer: number;
  /** The questions of this phone in which a stored secret is hidden. Nobody says yes here to what they cannot read. */
  readonly hidden: readonly string[];
  /** The questions about a job that works. A yes to it stays when the phone is lost, so it is given at the computer (D76). A no is good here. */
  readonly jobs: readonly string[];
}

/** Why the lines of a change are not all shown on a phone. */
export type ChangeNotShown = "too_big" | "not_text" | "secret" | "hidden" | "program";

/**
 * A change of the harness as a phone shows it before its owner answers (D67): what was measured of it, the word of the critic, and every
 * line. A number that nobody has measured is null.
 */
export interface ChangeCard {
  readonly change_id: string;
  readonly part: string;
  readonly ring: string;
  readonly kind: { readonly en: string; readonly el: string };
  readonly regression: "passed" | "failed" | "open" | "not_needed" | null;
  readonly critic: "approve" | "reject" | null;
  readonly trial_cost_usd: number | null;
  readonly saving_30d_usd: number | null;
  /** All of the lines, or null: a part of them is never shown as if it were everything. */
  readonly lines: readonly string[] | null;
  readonly why: ChangeNotShown | null;
}

/** The most lines of a change, and the most letters in them, that a phone shows. More than this is read at the computer. */
export const MOST_CHANGE_LINES = 400;
export const MOST_CHANGE_LETTERS = 40_000;

/** The channel to the owner's messenger: switched off, on and not paired, paired and not connected, or connected. */
export type ChannelState = "off" | "not_paired" | "waiting" | "connected";

/** Away mode as the kernel says it, without the words, the limits and the hour of its beginning, which are for the page of the computer. */
export type PhoneAwayNow = Pick<
  MethodResults["kernel.away_mode_status"],
  "is_on" | "until_utc" | "keeps_awake" | "may_run"
>;

/** What the status of the phone says. A part that could not be read now is null, and the page says so of that part alone. */
export interface PhoneStatus {
  readonly away: PhoneAwayNow | null;
  readonly switches: {
    readonly evolution_enabled: boolean;
    readonly growth_enabled: boolean;
  } | null;
  /** Each number is null when this computer does not tell it. */
  readonly machine: {
    readonly memory_free_percent: number | null;
    readonly memory_total_bytes: number | null;
    readonly gpu_busy_percent: number | null;
  } | null;
  /** The models that the servers on this computer answer with now. */
  readonly models: readonly string[] | null;
  /** The ones that a server of the owner has in memory now. Null when no server says it. */
  readonly loaded: readonly string[] | null;
  /** The jobs that are on, the next one first: their names and their next moments, and nothing of what they do. */
  readonly jobs: {
    readonly next: readonly { readonly name: string; readonly next_utc: string | null }[];
    readonly more: boolean;
  } | null;
  readonly channel: ChannelState | null;
  /** Whether the lasting program runs on the computer. Without it no job of the calendar begins, also in away mode. */
  readonly program: boolean | null;
}

/** What a press on the switch of away mode has done: the mode as the kernel says it afterwards. */
export interface PhoneAway {
  readonly is_on: boolean;
  readonly until_utc: string | null;
  /** Only when it did not begin because of the battery: what is left in it, or null when nobody can read that. */
  readonly refused: { readonly battery_percent: number | null } | null;
}

/** The longest recording of a phone, in seconds, and the most bytes that it has as the page sends it (base64 in JSON). */
export const RECORDING_SECONDS = 60;
export const MOST_RECORDING_BYTES = 3_900_000;

/** What was heard in a recording. The words are shown to the person first, and nothing is begun with them. */
export type Heard =
  | {
      readonly kind: "heard";
      readonly text: string;
      readonly language: "el" | "en";
      readonly seconds: number;
    }
  /** Nothing was heard, and the person writes instead. The page has its own words for the code. */
  | { readonly kind: "write"; readonly code: string };

/** The most letters of an answer that are read aloud: about five minutes. */
export const MOST_SPOKEN_LETTERS = 4_000;

/** An answer as sound (base64), or the code of why there is none. The text is on the page in both cases. */
export type Spoken =
  | { readonly kind: "sound"; readonly form: "ogg" | "wav"; readonly data: string }
  | { readonly kind: "text"; readonly code: string };
