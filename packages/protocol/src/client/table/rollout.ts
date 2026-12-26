/**
 * The way of an accepted change into use and back: `promotion.approve` to `promotion.settle_drift`, and the last good state of the
 * `store.*` methods (plan §10.4, Appendix J4). A change that waits, was taken back or is in use has the same answer: its story.
 */
import type { ContractTypes } from "../../contracts.generated.ts";
import type { JsonValue } from "../../reader.ts";
import {
  anyJson,
  bool,
  type Check,
  contract,
  int,
  list,
  nullable,
  num,
  object,
  oneOf,
  optional,
  str,
} from "../checks.ts";
import {
  type NoParams,
  OWNER,
  OWNER_SYSTEM,
  OWNER_SYSTEM_DEVICE,
  type Specs,
  SYSTEM,
} from "./shape.ts";
import { type ApprovalQuestion, approvalQuestion } from "./trust.ts";

/** What the sessions with one version have shown. */
export interface CanaryArm {
  readonly sessions: number;
  readonly unsolved: number;
  readonly refused: number;
  readonly with_more_errors: number;
  readonly dearer: number;
}

/** A number that speaks against the change. */
export interface CanaryTrigger {
  readonly code: string;
  readonly old_share: number;
  readonly new_share: number;
  /** How often such a difference would come by chance alone. */
  readonly chance: number;
}

export interface CanaryLook {
  readonly old: CanaryArm;
  readonly new: CanaryArm;
  readonly usual_errors: number | null;
  readonly usual_tokens: number | null;
  readonly new_tokens: number | null;
  readonly safety: string[];
  readonly triggers: CanaryTrigger[];
  readonly verdict: "keep" | "roll_back" | "undecided";
}

export interface RolloutWay {
  readonly candidate_id: string;
  readonly decided_by: "owner" | "automatic";
  readonly decision_sha256: string | null;
  /** The lowest level of the models that wrote it. */
  readonly level: number;
  readonly pilot_project_id: string | null;
  readonly approved_at: string | null;
  readonly shadow_at: string | null;
  readonly canary_at: string | null;
  readonly promoted_at: string | null;
  readonly undo_reason: string | null;
  readonly look: CanaryLook | null;
}

/** What a shadow has shown up to now. */
export interface ShadowSeen {
  readonly sessions: number;
  readonly choices: number;
  readonly different: number;
  readonly errors: number;
}

export interface RolloutStory {
  readonly candidate_id: string;
  readonly artifact_id: string;
  readonly artifact_type: string;
  readonly status: ContractTypes["CandidateStatus"];
  readonly reason: string | null;
  /** Null when its way has not begun, and when the record of its way does not read. */
  readonly way: RolloutWay | null;
  readonly watched: ShadowSeen;
  /** The version that was live before it. Null when it is not in use, and when the part was not there. */
  readonly before_sha256: string | null;
  /** The changes of the same part that came after it. They stand on it, so an undo takes them along. */
  readonly later: string[];
  /** A part of its record does not read. It goes on nowhere, and it can be taken back. */
  readonly is_damaged: boolean;
  readonly waits_for: "owner" | "choices" | "sessions" | null;
}

export interface UndoRequest {
  readonly candidate_id: string;
  readonly reason: string;
  /** The caller knows that later changes of the same part go with it. */
  readonly with_later?: boolean;
  /**
   * The `live` of `store.check_drift`: the edited files that the owner has seen and lets go, or null when they were deleted. The store keeps a
   * copy of them. Only the owner may say this.
   */
  readonly edited_sha256?: string | null;
}

/** What the old and the new version would have chosen in the same place. `error` when a version could not choose. */
export interface ShadowChoice {
  readonly what: string;
  readonly old_choice: string;
  readonly new_choice: string;
}

/**
 * The version of a part with which a run works, when it is not simply the live one. `kept`: the session is older than a change that has come
 * into use, and goes on with what it had.
 */
export interface ServedVersion {
  readonly artifact_id: string;
  readonly candidate_id: string;
  /** Null when the run works without the part. */
  readonly sha256: string | null;
  readonly arm: "old" | "new" | "kept" | "shadow";
}

export interface GoodState {
  readonly state_id: string;
  readonly why: "first" | "drift_check" | "owner";
  /** Each part with the digest of its version. */
  readonly items: JsonValue;
  readonly through: number;
  readonly experiment_id: string | null;
  readonly made_at: string;
}

/** What came into use after a good state and still is. */
export interface SinceGood {
  /** The newest first. */
  readonly changes: string[];
  readonly automatic: number;
  /** The measured differences in success of all of them together. Below zero is worse. */
  readonly success: number;
}

export type DriftDue = "promotions" | "days" | "losses";

/** How the live parts together compared with a good state. The same two states are compared once. */
export interface Compared {
  readonly experiment_id: string;
  /** After `undecided` no change goes on by itself until the owner has said something or other versions are live. */
  readonly verdict: "fine" | "worse" | "undecided";
  readonly code: string;
  readonly reason: string;
  /** The difference in success. Below zero is worse. */
  readonly difference: number | null;
}

export interface DriftStanding {
  readonly state: GoodState | null;
  readonly since: SinceGood | null;
  readonly due: DriftDue | null;
  /** Of the live versions with this state, when it is known. */
  readonly compared: Compared | null;
  readonly live: JsonValue;
  readonly live_sha256: string;
}

export interface RestoredPart {
  readonly artifact_id: string;
  readonly from_sha256: string | null;
  readonly to_sha256: string | null;
}

/** A part that stays as it is, for example because a person has edited it. */
export interface LeftPart {
  readonly artifact_id: string;
  readonly code: string;
  readonly detail: string;
}

export interface WayBack {
  readonly parts: RestoredPart[];
  readonly left: LeftPart[];
}

export interface RestoreDone extends WayBack {
  readonly restore_id: string;
  readonly state_id: string;
  readonly why: "owner" | "drift_check";
}

export interface LastGood {
  readonly state: GoodState | null;
  readonly since: SinceGood | null;
  readonly due: DriftDue | null;
  readonly compared: Compared | null;
  /** What `store.restore_good` would move now. */
  readonly back: WayBack | null;
  readonly live_sha256: string;
}

type CandidateRef = { readonly candidate_id: string };
type StateRef = { readonly state_id: string };

export interface RolloutMethods {
  /**
   * The question to the owner about a change that waits for them. The owner, or a device that acts for the owner, answers it with
   * `trust.approval_resolve`, and the change goes on or ends with the answer. A change that asks for new rights is refused here
   * (`ERR_ASKS_FOR_RIGHTS`): the owner decides it at the computer.
   */
  "promotion.ask_owner": { params: CandidateRef; result: ApprovalQuestion };
  /** The digest is that of the version which the owner has read. */
  "promotion.approve": {
    params: { readonly candidate_id: string; readonly candidate_sha256: string };
    result: RolloutStory;
  };
  "promotion.start_shadow": {
    params: { readonly candidate_id: string; readonly pilot_project_id: string };
    result: RolloutStory;
  };
  "promotion.start_canary": { params: CandidateRef; result: RolloutStory };
  "promotion.promote": { params: CandidateRef; result: RolloutStory };
  "promotion.roll_back": { params: UndoRequest; result: RolloutStory };
  "promotion.rollout": { params: CandidateRef; result: RolloutStory };
  "promotion.versions": {
    params: { readonly run_id: string };
    result: { readonly versions: ServedVersion[] };
  };
  "promotion.note_shadow": {
    params: {
      readonly candidate_id: string;
      readonly run_id: string;
      readonly choices: readonly ShadowChoice[];
    };
    result: ShadowSeen;
  };
  "promotion.drift_check": { params: NoParams; result: DriftStanding };
  "promotion.settle_drift": {
    params: {
      readonly experiment_id: string;
      readonly state_id: string;
      readonly live_sha256: string;
    };
    result: {
      readonly compared: Compared;
      readonly state: GoodState;
      readonly restore: RestoreDone | null;
    };
  };
  "store.last_good": { params: NoParams; result: LastGood };
  "store.restore_good": { params: StateRef; result: RestoreDone };
  "store.keep_good": { params: { readonly live_sha256: string }; result: GoodState };
}

/** The gate reads every attempt of the comparison and draws from them some thousand times. */
const GATE_MS = 630_000;

const arm = object<CanaryArm>({
  sessions: int,
  unsolved: int,
  refused: int,
  with_more_errors: int,
  dearer: int,
});

const seen = object<ShadowSeen>({ sessions: int, choices: int, different: int, errors: int });

const look = object<CanaryLook>({
  old: arm,
  new: arm,
  usual_errors: nullable(num),
  usual_tokens: nullable(num),
  new_tokens: nullable(num),
  safety: list(str),
  triggers: list(object<CanaryTrigger>({ code: str, old_share: num, new_share: num, chance: num })),
  verdict: oneOf("keep", "roll_back", "undecided"),
});

export const rolloutStory: Check<RolloutStory> = object<RolloutStory>({
  candidate_id: str,
  artifact_id: str,
  artifact_type: str,
  status: contract("CandidateStatus"),
  reason: nullable(str),
  way: nullable(
    object<RolloutWay>({
      candidate_id: str,
      decided_by: oneOf("owner", "automatic"),
      decision_sha256: nullable(str),
      level: int,
      pilot_project_id: nullable(str),
      approved_at: nullable(str),
      shadow_at: nullable(str),
      canary_at: nullable(str),
      promoted_at: nullable(str),
      undo_reason: nullable(str),
      look: nullable(look),
    }),
  ),
  watched: seen,
  before_sha256: nullable(str),
  later: list(str),
  is_damaged: bool,
  waits_for: nullable(oneOf("owner", "choices", "sessions")),
});

const state = object<GoodState>({
  state_id: str,
  why: oneOf("first", "drift_check", "owner"),
  items: anyJson,
  through: int,
  experiment_id: nullable(str),
  made_at: str,
});

const since = object<SinceGood>({ changes: list(str), automatic: int, success: num });
const due = oneOf<DriftDue>("promotions", "days", "losses");

const compared = object<Compared>({
  experiment_id: str,
  verdict: oneOf("fine", "worse", "undecided"),
  code: str,
  reason: str,
  difference: nullable(num),
});

const wayBack = {
  parts: list(
    object<RestoredPart>({
      artifact_id: str,
      from_sha256: nullable(str),
      to_sha256: nullable(str),
    }),
  ),
  left: list(object<LeftPart>({ artifact_id: str, code: str, detail: str })),
};

const restored = object<RestoreDone>({
  restore_id: str,
  state_id: str,
  why: oneOf("owner", "drift_check"),
  ...wayBack,
});

const candidateRef = object<CandidateRef>({ candidate_id: str });

const step = {
  principals: SYSTEM,
  writes: true,
  repeat: "command_id",
  types: { params: "CandidateRef", result: "RolloutStory" },
  params: candidateRef,
  result: rolloutStory,
} as const;

export const rolloutSpecs: Specs<RolloutMethods> = {
  "promotion.ask_owner": {
    ...step,
    types: { params: "CandidateRef", result: "ApprovalQuestion" },
    result: approvalQuestion,
  },
  "promotion.approve": {
    ...step,
    principals: OWNER,
    types: { params: "ChangeApproval", result: "RolloutStory" },
    params: object<RolloutMethods["promotion.approve"]["params"]>({
      candidate_id: str,
      candidate_sha256: str,
    }),
  },
  "promotion.start_shadow": {
    ...step,
    types: { params: "ShadowRequest", result: "RolloutStory" },
    params: object<RolloutMethods["promotion.start_shadow"]["params"]>({
      candidate_id: str,
      pilot_project_id: str,
    }),
  },
  "promotion.start_canary": step,
  "promotion.promote": step,
  "promotion.roll_back": {
    ...step,
    principals: OWNER_SYSTEM_DEVICE,
    types: { params: "UndoRequest", result: "RolloutStory" },
    params: object<UndoRequest>({
      candidate_id: str,
      reason: str,
      with_later: optional(bool),
      edited_sha256: optional(nullable(str)),
    }),
  },
  "promotion.rollout": { ...step, principals: OWNER_SYSTEM, writes: false, repeat: "none" },
  "promotion.versions": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "RunRef", result: "ServedVersions" },
    params: object<RolloutMethods["promotion.versions"]["params"]>({ run_id: str }),
    result: object<RolloutMethods["promotion.versions"]["result"]>({
      versions: list(
        object<ServedVersion>({
          artifact_id: str,
          candidate_id: str,
          sha256: nullable(str),
          arm: oneOf("old", "new", "kept", "shadow"),
        }),
      ),
    }),
  },
  "promotion.note_shadow": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ShadowNote", result: "ShadowSeen" },
    params: object<RolloutMethods["promotion.note_shadow"]["params"]>({
      candidate_id: str,
      run_id: str,
      choices: list(object<ShadowChoice>({ what: str, old_choice: str, new_choice: str })),
    }),
    result: seen,
  },
  "promotion.drift_check": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "DriftStanding" },
    params: object<NoParams>({}),
    result: object<DriftStanding>({
      state: nullable(state),
      since: nullable(since),
      due: nullable(due),
      compared: nullable(compared),
      live: anyJson,
      live_sha256: str,
    }),
  },
  "promotion.settle_drift": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "DriftSettlement", result: "DriftSettled" },
    params: object<RolloutMethods["promotion.settle_drift"]["params"]>({
      experiment_id: str,
      state_id: str,
      live_sha256: str,
    }),
    result: object<RolloutMethods["promotion.settle_drift"]["result"]>({
      compared,
      state,
      restore: nullable(restored),
    }),
    deadlineMs: GATE_MS,
  },
  "store.last_good": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "LastGood" },
    params: object<NoParams>({}),
    result: object<LastGood>({
      state: nullable(state),
      since: nullable(since),
      due: nullable(due),
      compared: nullable(compared),
      back: nullable(object<WayBack>(wayBack)),
      live_sha256: str,
    }),
  },
  "store.restore_good": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "StateRef", result: "RestoreDone" },
    params: object<StateRef>({ state_id: str }),
    result: restored,
  },
  "store.keep_good": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "LiveRef", result: "GoodState" },
    params: object<{ readonly live_sha256: string }>({ live_sha256: str }),
    result: state,
  },
};
