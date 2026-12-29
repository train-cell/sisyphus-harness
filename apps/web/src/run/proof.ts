/**
 * What stands behind the end of a run. A run without a check that a program can decide ends well as soon as the model says that it is done,
 * so the page may not say of such a run that its checks have passed.
 */
import type { PhoneRun } from "@harness/bff/wire";
import type { Sign } from "../ui/icons.tsx";
import type { Tone } from "../ui/parts.tsx";
import type { Words } from "../words/en.ts";
import { nowOf, STATES } from "./states.ts";

/** The parts of a run that say what proves it. The page of the phone is given these and no other, so both pages count the same way. */
type Checked = Pick<PhoneRun, "contract"> & { readonly receipt?: PhoneRun["receipt"] | undefined };

/** The checks that nobody but the person can decide. No program runs them, so they have neither passed nor failed. */
export const yoursOf = ({ contract }: Pick<Checked, "contract">): ReadonlySet<string> =>
  new Set(
    contract.acceptance_checks.flatMap(({ check_id, kind }) =>
      kind === "person" ? [check_id] : [],
    ),
  );

/** How many checks somebody else than the person has decided, and how many of them have passed. */
export function proofOf(run: Checked): { readonly passed: number; readonly all: number } {
  const yours = yoursOf(run);
  const checks = (run.receipt?.checks ?? []).filter(({ check_id }) => !yours.has(check_id));
  return {
    passed: checks.filter(({ outcome }) => outcome === "passed").length,
    all: checks.length,
  };
}

export interface End {
  readonly text: string;
  readonly sign: Sign;
  readonly tone: Tone;
}

/** The state of a run in words, when nothing else of the run is known (a line of a list, for example). It claims no check. */
export function endOfState(state: string, words: Words): End {
  const [sign, tone] = STATES[state] ?? (["dot", "quiet"] as const);
  return { text: words.states[state] ?? state, sign, tone };
}

/** The state of a run in words. Of one that has ended well it also says what proves it. */
export function endOf(
  run: Checked & { readonly state: string; readonly state_reason?: string | undefined },
  words: Words,
): End {
  const state = nowOf({ ...run, is_lost: false });
  const [sign, tone] = STATES[state] ?? (["dot", "quiet"] as const);
  if (state !== "succeeded" || run.receipt === undefined) return endOfState(state, words);
  const { passed, all } = proofOf(run);
  if (all === 0) return { text: words.proof.none, sign, tone: "quiet" };
  if (passed < all) return { text: words.proof.partly(passed, all), sign: "warn", tone: "warn" };
  return { text: words.proof.passed, sign, tone };
}
