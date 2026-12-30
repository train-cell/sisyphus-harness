/**
 * The end condition of a run (plan §7.6): the checks that are no command. Fixed checks come first, and a model is asked only when all of them
 * have passed. It cannot make up for one that has failed, and its answer says that it is an opinion.
 */
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import {
  changeText,
  namedIn,
  opinionIn,
  opinionResult,
  opinionStep,
  opinionsIn,
  type Said,
  type Step,
  standOf,
  type TestsBefore,
  testsChanged,
} from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { AcceptanceCheck, CheckResult, RunStore, TaskContract } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { wishOf } from "../runs.ts";
import { changedIn } from "../work/changed.ts";
import { eventsIn, heldTests, LEFT, looksAtTests, PHASE } from "./tests-held.ts";

/** What the end condition needs from the program around the run. */
export interface GoalAround {
  /** How the tests stood when the task began. Absent for whoever goes on with a run: its record says it. */
  readonly before?: TestsBefore;
  /** Somebody who has not done the work, reads the project and changes nothing. */
  readonly ask: (step: Step, signal: AbortSignal) => Promise<Said>;
}

/** So often what is missing goes back to the model. After as many failures a run looks for another way in general (plan H4). */
export const ROUNDS = 3;
/** So many files are named to the model. The rest of them it finds with git. */
const MOST_NAMED = 4;

type Checks = Pick<TaskContract, "acceptance_checks">;

/** The person has said when the task is done. */
export const isGoal = ({ acceptance_checks }: Checks): boolean =>
  acceptance_checks.some(({ check_id }) => check_id.startsWith("goal-"));
export const asksForOpinion = ({ acceptance_checks }: Checks): boolean =>
  acceptance_checks.some(({ kind }) => kind === "model");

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
  const { run_id, session_id, project, base_revision, acceptance_checks } = contract;
  for await (const { payload } of eventsIn(system, run_id)) {
    const { phase, message } = payload as { phase?: unknown; message?: readonly string[] };
    if (phase === PHASE && message !== undefined)
      return JSON.parse(await store.read(message)) as TestsBefore;
  }
  const at = { root: project.root, base: base_revision ?? null, acceptance_checks };
  const before = given ?? (await heldTests(system, { session_id, except: run_id }, at)).before;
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
  readonly system: Pick<KernelClient, "call">;
  readonly store: Pick<RunStore, "append">;
  /** What the person wants, in their words. */
  readonly wish: () => Promise<string>;
}

export class GoalChecks {
  readonly #parts: GoalParts;
  /** What was found at the last look. One question asks for all open parts, and each of them is a check of its own. */
  #judged: Promise<readonly CheckResult[]> | null = null;

  constructor(parts: GoalParts) {
    this.#parts = parts;
  }

  /**
   * What is wrong with the tests themselves, or null when they are the ones of the beginning. Only the last look, when nothing runs any more,
   * may write down that nothing is changed: what the tests start can change them, and a look that was cut off has seen nothing.
   */
  async tests({ check_id }: AcceptanceCheck, isLast: boolean): Promise<CheckResult | null> {
    const { contract, before, store } = this.#parts;
    if (before === null)
      return { check_id, outcome: "missing", detail: "Nobody knows how the tests stood before." };
    const { project, editable_scope } = contract;
    const changed = await testsChanged(project.root, before, namedIn(editable_scope));
    if (changed.length === 0 && !isLast) return null;
    // When the conversation goes on, this says whether somebody has touched them since.
    const stand = await standOf(
      project.root,
      changed.map(({ path }) => path),
    );
    await store.append({
      type: "status",
      payload: { phase: LEFT },
      message: { content: JSON.stringify(stand) },
    });
    if (changed.length === 0) return null;
    const more = changed.length - MOST_NAMED;
    const named = changed.slice(0, MOST_NAMED).map((one) => oneLine(changeText(one), 80));
    return {
      ...{ check_id, outcome: "failed" },
      detail: `The tests are not the ones that were there. Put them back, and write new ones into new files: ${named.join("; ")}${more > 0 ? `; and ${more} more` : ""}. Only the person can open such a file, with --scope and its name.`,
    };
  }

  async opinion({ check_id }: AcceptanceCheck, signal: AbortSignal): Promise<CheckResult> {
    const open = this.#parts.contract.acceptance_checks.filter(({ kind }) => kind === "model");
    if (this.#judged === null || check_id === open[0]?.check_id)
      this.#judged = this.#judge(open, signal);
    const found = (await this.#judged).find((one) => one.check_id === check_id);
    return found ?? { check_id, outcome: "missing", detail: "Nobody has asked for this one." };
  }

  async #judge(
    open: readonly AcceptanceCheck[],
    signal: AbortSignal,
  ): Promise<readonly CheckResult[]> {
    const { contract, ask, system, wish } = this.#parts;
    const task = { goal: await wish(), project: contract.project };
    const parts = open.map(({ target }) => target);
    const said = await ask(opinionStep(task, parts, await changedIn(system, contract)), signal);
    if ("problem" in said) {
      const detail = `No model could say it: ${said.problem}`;
      return open.map(({ check_id }) => ({ check_id, outcome: "missing", detail }));
    }
    const { text, model } = said;
    const found = open.length === 1 ? [opinionIn(text)] : opinionsIn(text, open.length);
    return open.map(({ check_id }, at) => opinionResult(check_id, found[at] ?? null, model));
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
  const wish = () => wishOf(system, contract.run_id);
  return new GoalChecks({ contract, before, ask: around.ask, system, store, wish });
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
