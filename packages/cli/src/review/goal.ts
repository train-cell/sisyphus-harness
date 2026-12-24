/**
 * The end condition of a run (plan §7.6): the checks that are no command. Fixed checks come first, and a model is asked only when all of them
 * have passed. It cannot make up for one that has failed, and its answer says that it is an opinion.
 */
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import {
  namedIn,
  opinionIn,
  opinionResult,
  opinionStep,
  type Said,
  type Step,
  type TestsBefore,
  testsBefore,
  testsChanged,
} from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { AcceptanceCheck, CheckResult, RunStore, TaskContract } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { changedIn } from "../work/changed.ts";

/** What the end condition needs from the program around the run. */
export interface GoalAround {
  /** How the tests stood when the task began. Absent for whoever goes on with a run: its record says it. */
  readonly before?: TestsBefore;
  /** Somebody who has not done the work, reads the project and changes nothing. */
  readonly ask: (step: Step, signal: AbortSignal) => Promise<Said>;
}

/** So often what is missing goes back to the model. After as many failures a run looks for another way in general (plan H4). */
export const ROUNDS = 3;
const PHASE = "tests_before";
const PAGE = 500;
/** So many files are named to the model. The rest of them it finds with git. */
const MOST_NAMED = 4;

type Checks = Pick<TaskContract, "acceptance_checks">;

export const looksAtTests = ({ acceptance_checks }: Checks): boolean =>
  acceptance_checks.some(({ kind }) => kind === "test");
/** The person has said when the task is done. */
export const isGoal = ({ acceptance_checks }: Checks): boolean =>
  acceptance_checks.some(({ check_id }) => check_id.startsWith("goal-"));
export const asksForOpinion = ({ acceptance_checks }: Checks): boolean =>
  acceptance_checks.some(({ kind }) => kind === "model");

/** How the tests stand now, before the run is there. A project in which nobody could say it later begins no such run. */
export async function lookAtTests(
  root: string,
  base: string | null,
  { acceptance_checks }: Checks,
): Promise<TestsBefore> {
  const measures = acceptance_checks.filter(({ kind }) => kind === "test" || kind === "command");
  try {
    return await testsBefore(
      root,
      base,
      measures.map(({ target }) => target),
    );
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new UsageError(
      `an end condition is measured by the tests, and here nobody can watch over them: ${error.message}`,
    );
  }
}

/**
 * The state of the tests at the beginning, for this run and for whoever goes on with it. It stands in the record, because after a crash the
 * tests may be other ones already.
 */
export async function keptTests(
  store: Pick<RunStore, "append" | "read">,
  system: Pick<KernelClient, "call">,
  contract: TaskContract,
  given: TestsBefore | undefined,
): Promise<TestsBefore | null> {
  if (!looksAtTests(contract)) return null;
  const { run_id, project, base_revision } = contract;
  for (let after_seq = 0; ; ) {
    const page = await system.call("run.events", { run_id, after_seq, limit: PAGE });
    for (const { payload } of page.events) {
      const { phase, message } = payload as { phase?: unknown; message?: readonly string[] };
      if (phase === PHASE && message !== undefined)
        return JSON.parse(await store.read(message)) as TestsBefore;
    }
    after_seq = page.last_seq;
    if (page.events.length === 0 || after_seq >= page.head_seq) break;
  }
  const before = given ?? (await lookAtTests(project.root, base_revision ?? null, contract));
  await store.append({
    type: "status",
    payload: { phase: PHASE },
    message: { content: JSON.stringify(before) },
  });
  return before;
}

export interface GoalParts {
  readonly contract: TaskContract;
  /** Null when the record does not say how the tests stood. */
  readonly before: TestsBefore | null;
  readonly ask: GoalAround["ask"];
}

export class GoalChecks {
  readonly #parts: GoalParts;

  constructor(parts: GoalParts) {
    this.#parts = parts;
  }

  /** What is wrong with the tests themselves, or null when they are the ones of the beginning. */
  async tests({ check_id }: AcceptanceCheck): Promise<CheckResult | null> {
    const { contract, before } = this.#parts;
    if (before === null)
      return { check_id, outcome: "missing", detail: "Nobody knows how the tests stood before." };
    const { project, editable_scope } = contract;
    const changed = await testsChanged(project.root, before, namedIn(editable_scope));
    if (changed.length === 0) return null;
    const more = changed.length - MOST_NAMED;
    const named = changed.slice(0, MOST_NAMED).map((one) => oneLine(one, 80));
    return {
      ...{ check_id, outcome: "failed" },
      detail: `The tests are not the ones that were there. Put them back, and write new ones into new files: ${named.join("; ")}${more > 0 ? `; and ${more} more` : ""}. Only the person can open such a file, with --scope and its name.`,
    };
  }

  async opinion({ check_id, target }: AcceptanceCheck, signal: AbortSignal): Promise<CheckResult> {
    const { contract, ask } = this.#parts;
    const said = await ask(opinionStep(contract, target, await changedIn(contract)), signal);
    return "problem" in said
      ? { check_id, outcome: "missing", detail: `No model could say it: ${said.problem}` }
      : opinionResult(check_id, opinionIn(said.text), said.model);
  }
}

/** Null when the contract has nothing that needs it. */
export async function goalFor(
  store: Pick<RunStore, "append" | "read">,
  system: Pick<KernelClient, "call">,
  contract: TaskContract,
  around: GoalAround | undefined,
): Promise<GoalChecks | null> {
  if (around === undefined || !(looksAtTests(contract) || asksForOpinion(contract))) return null;
  const before = await keptTests(store, system, contract, around.before);
  return new GoalChecks({ contract, before, ask: around.ask });
}

/** A file or, with a stroke at the end, a folder of the project. */
export async function fileCheck(
  root: string,
  { check_id, target }: AcceptanceCheck,
): Promise<CheckResult> {
  const failed = (detail: string): CheckResult => ({ check_id, outcome: "failed", detail });
  const place = resolve(root, target);
  const way = relative(root, place);
  if (isAbsolute(way) || way === ".." || way.startsWith("../"))
    return { check_id, outcome: "missing", detail: "It is no place of this project." };
  try {
    const found = await stat(place);
    if (target.endsWith("/") !== found.isDirectory())
      return failed(found.isDirectory() ? "It is a folder." : "It is no folder.");
    const detail = found.isDirectory() ? "The folder is there." : `It has ${found.size} bytes.`;
    return { check_id, outcome: "passed", detail };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return failed("It is not there.");
    throw error;
  }
}
