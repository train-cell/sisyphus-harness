/** Where a run is worked on: at this terminal, or in the background. `run` and `resume` share it. */
import { randomUUID } from "node:crypto";
import { readOwn, readProject } from "@harness/importers";
import { BRAND } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { type Given, numberOf } from "../arguments.ts";
import { messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { Interrupted, NotBegun, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { shortId } from "../runs.ts";
import { planText } from "../show/plan.ts";
import { digestsOf, readsAnew } from "./anew.ts";
import type { Job } from "./begin.ts";
import { giveAway } from "./detach.ts";
import { LIMIT_WAIT_HELP, USUAL_WAIT_HOURS } from "./limit-wait.ts";
import { attendHere } from "./not-begun.ts";
import { rulesMustCount } from "./own-rules.ts";
import { type PlanFacts, planFacts } from "./plan.ts";

const MINUTE = 60_000;
/** A detached run waits this long for an answer from another terminal. */
const DETACHED_MINUTES = 60;
const MOST_MINUTES = 7 * 24 * 60;

export const WORKING_OPTIONS = {
  detach: { type: "boolean", short: "d" },
  "wait-minutes": { type: "string" },
  "wait-for-limit": { type: "string" },
} as const;

/** For `numberOr` of a command with these options. */
export const WORKING_NUMBERS = { "wait-for-limit": USUAL_WAIT_HOURS } as const;

export const WORKING_HELP = `  -d, --detach        work in the background. Come back with: ${BRAND.command} watch RUN
  --wait-minutes N    how long a question waits for ${BRAND.command} approve when nobody is at this terminal (0, with --detach ${DETACHED_MINUTES})
${LIMIT_WAIT_HELP}`;

export function patienceOf(given: Given, isDetached: boolean): number {
  const minutes = numberOf(given, "wait-minutes") ?? (isDetached ? DETACHED_MINUTES : 0);
  if (minutes > MOST_MINUTES) throw new UsageError(`--wait-minutes is at most ${MOST_MINUTES}`);
  return minutes * MINUTE;
}

/** An estimate and what is missing are good to know. The plan itself does not need them, so no error of theirs stops it. */
async function besidePlan(
  { kernel, output, look }: Invocation,
  contract: TaskContract,
): Promise<PlanFacts | null> {
  try {
    const plan = await planFacts(await kernel.system(), contract);
    // With --json it is a part of the one result.
    if (output.form !== "json") output.note(look.quiet(planText(plan, contract.caps)));
    return plan;
  } catch (error) {
    output.note(look.quiet(`· nobody knows what this plan may use: ${messageOf(error)}`));
    return null;
  }
}

export async function goOn(
  invocation: Invocation,
  job: Job,
  isDetached: boolean,
): Promise<ExitCode> {
  const { io, output, kernel, look } = invocation;
  const { run_id, session_id, contract } = job.grant.run;
  const plan = contract.mode === "plan" ? await besidePlan(invocation, contract) : null;
  const more = plan === null ? {} : { plan };
  if (!isDetached) return attendHere({ ...invocation, more }, job);
  const id = shortId({ run_id });
  const { interrupted } = io;
  const cancel = async (): Promise<void> => {
    const owner = await kernel.owner();
    await owner.call("run.cancel", { command_id: randomUUID(), run_id });
  };
  let started: Awaited<ReturnType<typeof giveAway>> | null = null;
  try {
    const { appHome } = kernel;
    // In the background nobody would read it.
    await rulesMustCount(await kernel.system(), { appHome, run_id, language: look.language });
    // What the other program says of it goes into its log, and nobody reads that before it costs.
    const project = await readProject(contract.project.root);
    const rules = digestsOf(await readOwn(appHome), project);
    for (const text of await readsAnew(await kernel.system(), job, rules, look.language))
      output.note(look.quiet(`· ${text}`));
    if (!interrupted.aborted) started = await giveAway(job, kernel.appHome, { ...io.env });
  } catch (error) {
    // Nobody works on it, for example because the disk is full. Without this it would wait for ever.
    const left = await cancel().then(
      () => "The run is cancelled",
      (one: unknown) =>
        `The run is still open (${messageOf(one)}). Cancel it: ${BRAND.command} cancel ${id}`,
    );
    const why = `the program that works on the run ${id} could not begin: ${messageOf(error)}`;
    throw new NotBegun(`${why}. ${left}`);
  }
  if (started === null || interrupted.aborted) {
    // Nobody at this terminal would see what it does, so it does nothing.
    await cancel();
    throw new Interrupted(`the run ${id} is cancelled, and nobody works on it`);
  }
  output.result({ run_id, session_id, log: started.log, ...more }, () =>
    [
      look.good(`✓ ${id} works in the background`),
      look.quiet(`  watch it: ${BRAND.command} watch ${id}`),
      look.quiet(`  stop it:  ${BRAND.command} cancel ${id}`),
    ].join("\n"),
  );
  return EXIT.success;
}
