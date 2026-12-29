/**
 * The checks at the end (plan H4 step 6). Only a passed check counts. A check that nobody could decide is `missing`, and
 * no word of the model changes that.
 */
import { decode } from "@harness/protocol";
import { type Grace, withGrace } from "./grace.ts";
import type { Journal } from "./journal.ts";
import type { AcceptanceCheck, CheckAnswer, CheckResult, CheckRunner } from "./ports.ts";

const MAX_DETAIL = 512;

export function missing(check: AcceptanceCheck, detail: string): CheckResult {
  return { check_id: check.check_id, outcome: "missing", detail: clip(detail) };
}

/** Runs every check, one after the other, because two of them may use the same files. */
export async function runChecks(
  checks: readonly AcceptanceCheck[],
  runner: CheckRunner | undefined,
  journal: Journal,
  signal: AbortSignal,
  grace: Grace,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    if (signal.aborted) break;
    const { errors, ...result } = await decide(check, runner, signal, grace);
    results.push(result);
    const also = errors === undefined ? {} : { errors };
    await journal.event({
      type: "status",
      payload: { phase: "check", required: check.required, ...result, ...also },
    });
  }
  return results;
}

async function decide(
  check: AcceptanceCheck,
  runner: CheckRunner | undefined,
  signal: AbortSignal,
  grace: Grace,
): Promise<CheckAnswer> {
  if (runner === undefined) return missing(check, "Nothing here can decide this check.");
  try {
    const { errors, ...result } = await withGrace((stop) => runner.run(check, stop), signal, grace);
    if (result.check_id !== check.check_id) {
      return missing(check, "The answer was about another check.");
    }
    const known = decode("CheckResult", { ...result, detail: clip(result.detail) });
    return errors === undefined ? known : { ...known, errors };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return missing(check, `The check could not be run: ${why}`);
  }
}

/**
 * Null when the run may succeed. A check that is not required may be left out, for example when the run has changed nothing. When it was needed
 * and could not run, or is red, the run has not succeeded either: nobody may read "succeeded" above a red test (D219). Only what a person
 * alone can say keeps no run from its end.
 */
export function verdict(
  checks: readonly AcceptanceCheck[],
  results: readonly CheckResult[],
): "check_failed" | "check_missing" | null {
  let worst: "check_failed" | "check_missing" | null = null;
  for (const check of checks) {
    const outcome = results.find((result) => result.check_id === check.check_id)?.outcome;
    if (outcome === "passed") continue;
    if (!check.required && (check.kind === "person" || outcome === "skipped")) continue;
    if (outcome === "failed") return "check_failed";
    worst = "check_missing";
  }
  return worst;
}

/** For the model: what did not pass, in the words of the check. */
export function repairText(
  checks: readonly AcceptanceCheck[],
  results: readonly CheckResult[],
): string {
  const lines = checks.flatMap((check) => {
    const result = results.find((item) => item.check_id === check.check_id);
    if (result?.outcome !== "failed") return [];
    return [`- ${check.description} (${check.target}): ${result.detail}`];
  });
  return `The work is not done yet. These checks failed:\n${lines.join("\n")}\nFind the cause, correct it, and answer again.`;
}

function clip(text: string): string {
  const letters = [...text.toWellFormed()];
  if (letters.length <= MAX_DETAIL) return text === "" ? "No detail was given." : letters.join("");
  return `${letters.slice(0, MAX_DETAIL - 1).join("")}…`;
}
