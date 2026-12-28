/** The published exit codes (plan H12). Scripts depend on them, so a number never gets another meaning. */
import { KernelError } from "@harness/protocol";
import { UsageError } from "./errors.ts";

export const EXIT = {
  success: 0,
  failedCheck: 1,
  invalidRequest: 2,
  personNeeded: 3,
  denied: 4,
  budgetExhausted: 5,
  unavailable: 6,
  reconcile: 7,
  timedOut: 8,
  interrupted: 130,
} as const;

type Published = (typeof EXIT)[keyof typeof EXIT];
/** Between two programs of the harness only: the worker of a job says that another one has its run (`TAKEN_CODE` of cron). It is not published. */
type RunTaken = 75;

export type ExitCode = Published | RunTaken;

export const EXIT_MEANING: Readonly<Record<Published, string>> = {
  0: "completed",
  1: "a check failed, or the run did not reach its goal",
  2: "the request is not valid",
  3: "input or an approval is needed",
  4: "denied",
  5: "the budget is used up",
  6: "something that is needed is not available",
  7: "a person must look at what happened before it goes on",
  8: "the time of --timeout is over: the run ended, and its receipt is written",
  130: "interrupted",
};

/**
 * A run that `run --timeout` has ended by its time: the budget was that time, and the run says so as its time limit. Only the run
 * of a command that asked for --timeout has this exit code. A limit of another kind stays a budget (5).
 */
export function exitOfTimeout(
  exit: ExitCode,
  run: { readonly state: string; readonly state_reason?: string | null | undefined },
  timeoutMs: number | undefined,
): ExitCode {
  const isTimeLimit =
    timeoutMs !== undefined &&
    run.state === "budget_exhausted" &&
    run.state_reason === "time_limit";
  return isTimeLimit ? EXIT.timedOut : exit;
}

/** What a run says when somebody asks for its outcome. A run that still works has no outcome, and that is no failure. */
export function exitOfRun(run: {
  readonly state: string;
  readonly state_reason?: string | null | undefined;
}): ExitCode {
  switch (run.state) {
    case "failed":
      return exitOfReason(run.state_reason ?? "");
    case "cancelled":
      return EXIT.interrupted;
    case "budget_exhausted":
      return EXIT.budgetExhausted;
    case "waiting_input":
    case "waiting_approval":
      return EXIT.personNeeded;
    case "paused":
      return EXIT.unavailable;
    case "reconciling":
      return EXIT.reconcile;
    default:
      return EXIT.success;
  }
}

const REASONS: Readonly<Record<string, ExitCode>> = {
  provider_not_allowed: EXIT.denied,
  project_missing: EXIT.invalidRequest,
  cost_unknown: EXIT.budgetExhausted,
  effect_unknown: EXIT.reconcile,
  recovery_after_restart: EXIT.reconcile,
  approval_denied: EXIT.denied,
  approval_expired: EXIT.personNeeded,
  approval_required: EXIT.personNeeded,
};
const UNAVAILABLE_REASON = /^(?:provider|model|network|credential|connection)_/;

function exitOfReason(reason: string): ExitCode {
  const known = REASONS[reason];
  if (known !== undefined) return known;
  return UNAVAILABLE_REASON.test(reason) ? EXIT.unavailable : EXIT.failedCheck;
}

/** The first pattern that fits the code of an error counts. */
const CODES: readonly (readonly [RegExp, ExitCode])[] = [
  [/^ERR_(?:UPDATE_RED(?:_[A-Z]+)?|PRIVATE_FOUND)$/, EXIT.failedCheck],
  [/^ERR_(?:RECONCILE|NEEDS_REVIEW|STALE|HUMAN_DRIFT|APPROVAL_DRIFT)/, EXIT.reconcile],
  [
    /^ERR_(?:APPROVAL_REQUIRED|APPROVAL_EXPIRED|INPUT_REQUIRED|CRITIC_NEEDS_OWNER)$/,
    EXIT.personNeeded,
  ],
  [/^ERR_(?:BUDGET|PRICE_UNKNOWN)/, EXIT.budgetExhausted],
  [
    /^ERR_(?:DENIED|RING|AWAY_REFUSED|PAUSED|AUTOPROMOTE_OFF|GROWTH_OFF|EVOLUTION_OFF|COOLDOWN|TRIAL_LIMIT|FOLDER_UNTRUSTED|UNAUTHENTICATED|APPROVAL_TAMPERED|TOO_MANY_TRIES|ABILITY_LEVEL|CHANGE_BRAKE|PINNED|IN_USE|ARCHIVED|ORGAN_DISABLED|PATH_OUTSIDE|PATH_PROTECTED)/,
    EXIT.denied,
  ],
  [
    /^ERR_(?:INVALID|SCHEMA_(?!TOO_NEW)|CONTRACT|JSON|NOT_FOUND|UNKNOWN_METHOD|PATH|SETTINGS|COMMAND_CONFLICT|USAGE|BLOB_TOO_LARGE)/,
    EXIT.invalidRequest,
  ],
];

/** Every other error means that a part of the program is missing or broken: no outcome was reached, and nothing was denied. */
export function exitOfError(error: unknown): ExitCode {
  if (error instanceof UsageError) return EXIT.invalidRequest;
  if (error instanceof KernelError && error.outcome === "unknown_outcome") return EXIT.reconcile;
  const { code } = (error ?? {}) as { code?: unknown };
  if (typeof code !== "string") return EXIT.failedCheck;
  return CODES.find(([pattern]) => pattern.test(code))?.[1] ?? EXIT.unavailable;
}
