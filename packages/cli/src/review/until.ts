/** `run --until CONDITION` (plan §7.6): the words of the person about the end, and the checks that come of them. */
import { type Change, changeText, goalChecks, namedIn, UnknownTests } from "@harness/orchestrator";
import type { AcceptanceCheck, CheckResult } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { type Given, textsOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import { checksFor } from "../work/checks.ts";
import { goalIn, type Mode } from "../work/contract.ts";

const MOST_LETTERS = 4_000;
/** The rest of them git shows. */
const MOST_NAMED = 4;

export const UNTIL_HELP = `  --until CONDITION   when it is done, in your own words: "the tests pass and docs/guide.md exists". Commands, files and tests are
                      measured, and a test that was there may not be changed. What is left is judged by a model that has not
                      done the work, and that is only an opinion. May stand several times: it is done when all of them hold`;

/** When the person finds the task done, or null. */
export function untilIn(given: Given, mode: Mode): string | null {
  const said = textsOf(given, "until").map((one) => one.toWellFormed().trim());
  if (said.length === 0) return null;
  if (said.includes("")) throw new UsageError("--until is empty. Say when the task is done");
  const text = said.join("\n");
  if ([...text].length > MOST_LETTERS)
    throw new UsageError(`--until has at most ${MOST_LETTERS} letters. The goal can say the rest`);
  if (mode === "plan")
    throw new UsageError("a plan changes nothing, so no condition is met by it. Leave --until out");
  return text;
}

/** The model that works on it reads the condition with the goal. */
export function goalUntil(goal: string, until: string | null): string {
  if (until === null) return goal;
  const lines = until.split("\n").filter((line) => line.trim() !== "");
  return goalIn(
    lines.length < 2
      ? `${goal}\n\nIt is done when: ${until}`
      : `${goal}\n\nIt is done when all of this holds:\n${lines.map((line) => `- ${line}`).join("\n")}`,
  );
}

/** What the person has named with --check comes first. A command that stands in both is one check. */
export function untilChecks(
  named: readonly string[],
  until: string,
  tests: string | null,
  /** Why the tests of the project are not there, when that is the wish of the person. */
  whyNone?: string,
): AcceptanceCheck[] {
  const goal = measured(until, tests, whyNone);
  const known = new Set(goal.map(({ target }) => target));
  const first = named.filter((command) => !known.has(command));
  return first.length === 0 ? goal : [...checksFor("ask", first, null), ...goal];
}

function measured(
  until: string,
  tests: string | null,
  whyNone: string | undefined,
): AcceptanceCheck[] {
  try {
    return goalChecks(until, tests);
  } catch (error) {
    if (!(error instanceof UnknownTests)) throw error;
    throw new UsageError(
      whyNone ??
        "the program knows no command for the tests of this project, so nothing could measure that they pass. Name the command in place of these words: --until '`COMMAND` passes'",
    );
  }
}

/** The person sees how the words were understood before anything begins. */
export const untilText = (checks: readonly AcceptanceCheck[]): string =>
  `done when ${checks.map(partText).join("; and ")}`;

function partText({ kind, target }: AcceptanceCheck): string {
  if (kind === "file") return `${target} is there`;
  if (kind === "model")
    return `a model finds this met, which is an opinion: ${target.replaceAll("\n", "; ")}`;
  return kind === "test" ? `the tests pass, unchanged: ${target}` : `this passes: ${target}`;
}

/** What the last look has found, by the check. */
export type Found = ReadonlyMap<string, Pick<CheckResult, "outcome" | "detail">>;

const STATES: Readonly<Record<CheckResult["outcome"], string>> = {
  passed: "holds",
  failed: "does not hold",
  missing: "nobody could say it",
  skipped: "not looked at",
};

/** Each part of the condition with its own state, one after the other. */
export function statesText(checks: readonly AcceptanceCheck[], found: Found): string {
  const lines = checks.map((check, at) => {
    const known = found.get(check.check_id);
    const why = known === undefined || known.outcome === "passed" ? "" : `\n   ${known.detail}`;
    const state = known === undefined ? "not looked at yet" : STATES[known.outcome];
    return `${at + 1}. ${state}: ${oneLine(partText(check), 400)}${why}`;
  });
  const held = checks.filter(({ check_id }) => found.get(check_id)?.outcome === "passed").length;
  return [...lines, `${held} of ${checks.length} hold. The task is done when all of them do.`].join(
    "\n",
  );
}

/** One condition more: `and` stands before it, as in a sentence. Null when the words are a condition of their own. */
export const oneMoreIn = (words: string): string | null =>
  /^(?:and|και|κι)\s+(\S.*)$/isu.exec(words.normalize("NFC"))?.[1] ?? null;

/** Tests that a task before this one has left bent, for the person, who alone can say that they are right. Null when there is none. */
export function bentText(bent: readonly Change[], scope: readonly string[]): string | null {
  const isFree = namedIn(scope);
  const left = bent.filter(({ path }) => !isFree(path));
  const [first] = left;
  if (first === undefined) return null;
  const more = left.length > MOST_NAMED ? `; and ${left.length - MOST_NAMED} more` : "";
  const named = left.slice(0, MOST_NAMED).map((one) => oneLine(changeText(one), 200));
  return `the tests are not as they were when this work began, and that counts as failed until they are back: ${named.join("; ")}${more}. If it is right this way, open the file: --scope ${first.path} --scope .`;
}
