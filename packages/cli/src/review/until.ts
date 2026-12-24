/** `run --until CONDITION` (plan §7.6): the words of the person about the end, and the checks that come of them. */
import { goalChecks, UnknownTests } from "@harness/orchestrator";
import type { AcceptanceCheck } from "@harness/runtime";
import { type Given, textOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import { checksFor } from "../work/checks.ts";
import type { Mode } from "../work/contract.ts";

const MOST_LETTERS = 4_000;

export const UNTIL_HELP = `  --until CONDITION   when it is done, in your own words: "the tests pass and docs/guide.md exists". Commands, files and tests are
                      measured, and a test that was there may not be changed. What is left is judged by a model that has not
                      done the work, and that is only an opinion`;

/** When the person finds the task done, or null. */
export function untilIn(given: Given, mode: Mode): string | null {
  const text = textOf(given, "until")?.toWellFormed().trim();
  if (text === undefined) return null;
  if (text === "") throw new UsageError("--until is empty. Say when the task is done");
  if ([...text].length > MOST_LETTERS)
    throw new UsageError(`--until has at most ${MOST_LETTERS} letters. The goal can say the rest`);
  if (mode === "plan")
    throw new UsageError("a plan changes nothing, so no condition is met by it. Leave --until out");
  return text;
}

/** The model that works on it reads the condition with the goal. */
export const goalUntil = (goal: string, until: string | null): string =>
  until === null ? goal : `${goal}\n\nIt is done when: ${until}`;

/** What the person has named with --check comes first. A command that stands in both is one check. */
export function untilChecks(
  named: readonly string[],
  until: string,
  tests: string | null,
): AcceptanceCheck[] {
  const goal = measured(until, tests);
  const known = new Set(goal.map(({ target }) => target));
  const first = named.filter((command) => !known.has(command));
  return first.length === 0 ? goal : [...checksFor("ask", first, null), ...goal];
}

function measured(until: string, tests: string | null): AcceptanceCheck[] {
  try {
    return goalChecks(until, tests);
  } catch (error) {
    if (!(error instanceof UnknownTests)) throw error;
    throw new UsageError(
      "the program knows no command for the tests of this project, so nothing could measure that they pass. Name the command in place of these words: --until '`COMMAND` passes'",
    );
  }
}

/** The person sees how the words were understood before anything begins. */
export function untilText(checks: readonly AcceptanceCheck[]): string {
  const lines = checks.map(({ kind, target }) => {
    if (kind === "file") return `${target} is there`;
    if (kind === "model")
      return `a model finds this met, which is an opinion: ${target.replaceAll("\n", "; ")}`;
    return kind === "test" ? `the tests pass, unchanged: ${target}` : `this passes: ${target}`;
  });
  return `done when ${lines.join("; and ")}`;
}
