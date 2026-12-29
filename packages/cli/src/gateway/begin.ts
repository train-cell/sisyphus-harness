/**
 * Begins a run for a surface of this program that asks from outside: the local API and the WhatsApp channel. Both use the options of `run`
 * that the owner chose for the gateway, and the same program that works on the run, so no surface has rights of its own (plan H9, D42).
 */
import { ApiError } from "@harness/gateways";
import { messageOf } from "../cause.ts";
import type { Assigned } from "../command.ts";
import { NotBegun } from "../errors.ts";
import { EXIT, exitOfError } from "../exit.ts";
import type { Io } from "../io.ts";
import { withoutHome } from "../output.ts";
import { askForRun, type BegunRun } from "../work/ask-for-run.ts";

export interface BeginOptions {
  readonly io: Pick<Io, "env" | "interrupted">;
  /** The project in which the run works. */
  readonly root: string;
  /** Options of `run` that the owner has chosen for all of them: mode, limits, and whether anything may leave this computer. */
  readonly words: readonly string[];
  readonly localOnly: boolean;
}

/**
 * Begins one run with the owner's options, then `extra` for this run only. When `signal` or the process ends first, no run is left. A refusal is an
 * `ApiError`, with the sentence that a terminal gives, without the name of the home folder.
 */
export async function beginRun(
  options: BeginOptions,
  extra: readonly string[],
  goal: string,
  signal?: AbortSignal,
  assigned?: Assigned,
): Promise<BegunRun> {
  const { io, root, words, localOnly } = options;
  const interrupted =
    signal === undefined ? io.interrupted : AbortSignal.any([io.interrupted, signal]);
  const all = [...words, ...(localOnly ? ["--local-only"] : []), ...extra];
  try {
    // What the program or the messenger gets is the answer, and a question of the rules. Nobody there would see one of the model.
    const mine: Assigned = { ...assigned, asksNobody: true };
    return await askForRun({ env: io.env, interrupted }, root, all, goal, mine);
  } catch (error) {
    throw refusalOf(error, io.env.HOME);
  }
}

/** Why no run has begun, for a program. It gets the same sentence as somebody at a terminal, without the name of the home folder. */
function refusalOf(error: unknown, home: string | undefined): ApiError {
  const message = withoutHome(messageOf(error), home);
  // There was a run already. Asking again by itself would make one more of them each time.
  if (error instanceof NotBegun)
    return new ApiError({ status: 503, code: "service_unavailable", message, hasBegun: true });
  switch (exitOfError(error)) {
    case EXIT.invalidRequest:
      return new ApiError({ status: 400, code: "invalid_request", message });
    case EXIT.denied:
    case EXIT.personNeeded:
      return new ApiError({ status: 403, code: "not_allowed", message });
    case EXIT.budgetExhausted:
      return new ApiError({ status: 429, code: "insufficient_quota", message, hasBegun: true });
    case EXIT.reconcile:
      // Nobody knows whether it has begun, so nobody may simply ask once more.
      return new ApiError({ status: 503, code: "outcome_unknown", message, hasBegun: true });
    default:
      return new ApiError({ status: 503, code: "service_unavailable", message });
  }
}
