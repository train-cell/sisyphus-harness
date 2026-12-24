/** `resume RUN`: goes on with a run whose worker is gone, from its record (plan H1, H12). No call is made twice to find out. */
import { randomUUID } from "node:crypto";
import { BRAND, type KernelClient } from "@harness/protocol";
import { type RunGrant, SessionTrees } from "@harness/runtime";
import { textOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import type { ExitCode } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { findRun, shortId } from "../runs.ts";
import { decisionOn } from "../work/decision.ts";
import { goOn, patienceOf, WORKING_HELP, WORKING_OPTIONS } from "../work/go-on.ts";
import { chooseModel, meet, mustBeUsable } from "../work/provider.ts";
import { sameModel } from "../work/same-model.ts";
import { storyOf } from "../work/story.ts";

/** States of a run that has let go of its worker by itself. In every other one the worker is lost. */
const WAITING = new Set(["waiting_input", "waiting_approval", "paused"]);

export const resume: Command = {
  name: "resume",
  places: ["RUN"],
  options: { model: { type: "string" }, ...WORKING_OPTIONS },
  summary: "go on with a run that was cut off",
  help: `RUN is an ID, the beginning of one, or "last".
It goes on from its record, within the same limits. What a cut-off call has changed is looked at first, and no call is made twice.
  --model NAME        PROVIDER/MODEL. It has to be of a provider that the run may use
${WORKING_HELP}`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, kernel } = invocation;
  const isDetached = given.options.detach === true;
  const patienceMs = patienceOf(given, isDetached);
  const system = await kernel.system();
  const run_id = await findRun(system, given.places[0] ?? "");
  const run = await system.call("run.get", { run_id });
  if (run.receipt !== undefined) {
    throw new UsageError(
      `this run has ended (${run.state.replaceAll("_", " ")}). To go on with its conversation: ${BRAND.command} run --session ${run.session_id} "…"`,
    );
  }
  const story = await storyOf(system, run_id);
  const { model_profile } = await system.call("ledger.session_get", {
    session_id: run.session_id,
  });
  const named = textOf(given, "model");
  const chosen = chooseModel(
    await readModels(kernel.appHome),
    named ?? story.setup?.model ?? model_profile,
  );
  const model = await meet(chosen, invocation.io.interrupted);
  const { allowed_providers, local_only } = run.contract.privacy;
  if (!allowed_providers.includes(model.provider.id) || (local_only && !model.isLocal))
    throw new UsageError(
      `this run may only use ${allowed_providers.join(", ")}${local_only ? " on this computer" : ""}, and ${model.name} is another place`,
    );
  mustBeUsable(model);
  if (named === undefined) await sameModel(invocation, story.setup, model);
  const hasBegun = story.turns.length > 0 || story.follows !== null;
  const after = hasBegun
    ? (story.follows?.entry ?? null)
    : await lastBefore(system, run.session_id, run_id);
  const grant = await takeOver(system, run_id, WAITING.has(run.state));
  await withdrawQuestions(invocation, run_id);
  const hasServers = run.contract.tool_classes.includes("mcp");
  return goOn(invocation, { grant, model: model.name, after, hasServers, patienceMs }, isDetached);
}

/**
 * What the lost worker has asked waits for an answer that nobody would hear, and a run with an open question cannot succeed. It is
 * answered with a no, which allows nothing. The run asks again if it still wants the same.
 */
async function withdrawQuestions(
  { kernel, output, look }: Invocation,
  run_id: string,
): Promise<void> {
  const owner = await kernel.owner();
  const { approvals } = await owner.call("run.review", { run_id });
  for (const { approval } of approvals.questions) {
    await owner.call("trust.approval_resolve", decisionOn(approval, false));
    output.note(look.quiet(`· an old question is closed with a no: ${approval.summary}`));
  }
}

/** Where the session was before a run that has written nothing yet. */
async function lastBefore(
  system: KernelClient,
  session_id: string,
  run_id: string,
): Promise<string | null> {
  const { nodes } = await new SessionTrees(system).read(session_id);
  return nodes.findLast((node) => node.run_id !== run_id)?.entry.entry_id ?? null;
}

async function takeOver(
  system: KernelClient,
  run_id: string,
  isWaiting: boolean,
): Promise<RunGrant> {
  const given = { run_id, command_id: randomUUID() };
  try {
    return await system.call(isWaiting ? "run.resume" : "run.take_over", given);
  } catch (error) {
    if (codeOf(error) !== "ERR_WORKER_ALIVE") throw error;
    throw new UsageError(
      `somebody works on this run already. Follow it with: ${BRAND.command} watch ${shortId({ run_id })}`,
    );
  }
}
