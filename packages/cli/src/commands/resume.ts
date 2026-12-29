/** `resume RUN`: goes on with a run whose worker is gone, from its record (plan H1, H12). No call is made twice to find out. */
import { BRAND, type ContractTypes } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { textOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import type { ExitCode } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { findRun, shortId } from "../runs.ts";
import { JUST_LEFT_MS, placeAfter, takeAgain, whenGone, whyOpen } from "../work/again.ts";
import { goOn, patienceOf, WORKING_HELP, WORKING_NUMBERS, WORKING_OPTIONS } from "../work/go-on.ts";
import { limitWaitIn } from "../work/limit-wait.ts";
import { chooseModel, meet, mustBeUsable } from "../work/provider.ts";
import { announced, chooseForRun, modelIn, recordOfChoice } from "../work/route.ts";
import { sameModel } from "../work/same-model.ts";
import { keepsHome, type Story, storyOf } from "../work/story.ts";

export const resume: Command = {
  name: "resume",
  places: ["RUN"],
  options: { model: { type: "string" }, ...WORKING_OPTIONS },
  numberOr: WORKING_NUMBERS,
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
  const waitForLimitMs = limitWaitIn(given);
  const system = await kernel.system();
  const run_id = await findRun(system, given.places[0] ?? "");
  const openRun = async () => {
    const found = await system.call("run.get", { run_id });
    if (found.receipt === undefined) return found;
    throw new UsageError(
      `this run has ended (${found.state.replaceAll("_", " ")}). To go on with its conversation: ${BRAND.command} run --session ${found.session_id} "…"`,
    );
  };
  const run = await openRun();
  const atFirst = await storyOf(system, run_id);
  // Only the folder of the trial can give its parts again, and no path of it is kept: resume cannot go on with the stored parts instead.
  if (atFirst.setup?.parts_trial === true)
    throw new UsageError(
      `this run was begun with --parts, and its trial parts are in a folder that the record does not name. Cancel it, and begin the task again`,
    );
  const { model_profile } = await system.call("ledger.session_get", {
    session_id: run.session_id,
  });
  const { items } = await system.call("route.list", { run_id });
  const decisions = items.map(({ decision }) => decision);
  const named = textOf(given, "model");
  // The newest decision says who does it, also when nobody has begun yet. The session says it only for its first run.
  const usual = modelIn(decisions[0]) ?? atFirst.setup?.model ?? model_profile;
  const chosen = chooseModel(await readModels(kernel.appHome), named ?? usual);
  const model = await meet(chosen, invocation.io.interrupted);
  const { allowed_providers, local_only } = run.contract.privacy;
  if (!allowed_providers.includes(model.provider.id) || (local_only && !model.isLocal))
    throw new UsageError(
      `this run may only use ${allowed_providers.join(", ")}${local_only ? " on this computer" : ""}, and ${model.name} is another place`,
    );
  mustBeUsable(model);
  if (named === undefined) await sameModel(invocation, atFirst.setup, model);
  const change =
    named === undefined || model.name === usual
      ? null
      : await anotherModel(invocation, run.contract, atFirst, decisions, model.name);
  const { output, look } = invocation;
  const note = (text: string) => output.note(look.quiet(`· ${text}`));
  let isTold = false;
  const take = async () => {
    // While this waits, the run can come to its end, or another terminal can go on with it.
    const now = await openRun();
    return takeAgain(system, now, note).catch((error: unknown) => {
      if (codeOf(error) === "ERR_WORKER_ALIVE" && !isTold) {
        isTold = true;
        note("somebody works on this run, or has just left it. A few seconds show which");
      }
      throw error;
    });
  };
  const { interrupted } = invocation.io;
  const passing = ["ERR_WORKER_ALIVE", "ERR_INVALID_TRANSITION"];
  const grant = await whenGone(passing, take, interrupted, JUST_LEFT_MS).catch((error: unknown) => {
    if (!passing.includes(codeOf(error))) throw error;
    throw new UsageError(
      `somebody works on this run already. Follow it with: ${BRAND.command} watch ${shortId({ run_id })}`,
    );
  });
  // Its program may have written until a moment ago, for example with which options the run was begun.
  const story = isTold ? await storyOf(system, run_id) : atFirst;
  const after = await placeAfter(system, run, story);
  if (change !== null) await system.call("route.record", change);
  if (story.setup === null)
    note(
      "nothing says with which options this run was begun, so it goes on without them. Was it --all-off, --parts or --no-snapshots? Then cancel it, and begin the task again",
    );
  const preference = decisions[0]?.preference;
  const effort = story.setup?.effort;
  const job = {
    ...{ grant, model: model.name, after, patienceMs },
    ...(story.follows !== null && after === null ? { isAnew: true } : {}),
    ...(waitForLimitMs === undefined ? {} : { waitForLimitMs }),
    hasServers: run.contract.tool_classes.includes("mcp"),
    ...(preference === undefined ? {} : { preference }),
    ...(effort === undefined || effort === "none" ? {} : { effort }),
    ...(story.setup?.planner === undefined ? {} : { planner: story.setup.planner }),
    ...(story.setup?.reviewer === undefined ? {} : { reviewer: story.setup.reviewer }),
    ...(story.setup?.advisor === undefined ? {} : { advisor: story.setup.advisor }),
    ...(story.setup?.as_helper === undefined
      ? {}
      : // The helper does this one task, and the conversation keeps its own model after it.
        {
          asHelper: story.setup.as_helper,
          talkModel: model_profile.includes("/") ? model_profile : null,
        }),
    ...(story.setup?.asks_away === true ? { asksAway: true as const } : {}),
    ...(story.setup?.all_off === true ? { allOff: true as const } : {}),
    ...(story.setup?.web_now === true ? { webNow: true as const } : {}),
    ...(story.setup?.no_attachments === true ? { attachments: false } : {}),
    ...(story.setup?.no_snapshots === true ? { snapshots: false } : {}),
    ...(story.setup?.without_servers === undefined
      ? {}
      : { withoutServers: story.setup.without_servers }),
    ...(story.setup?.set_once === undefined ? {} : { setOnce: story.setup.set_once }),
    ...(story.setup?.answer_schema === undefined
      ? {}
      : { answerSchema: story.setup.answer_schema }),
    ...(keepsHome(run.contract, story, model) ? { staysHome: true as const } : {}),
    ...(story.way === null ? {} : { team: null }),
  };
  return goOn(invocation, job, isDetached).catch(async (error: unknown) => {
    throw await whyOpen(system, run, error);
  });
}

type Decision = ContractTypes["RouteDecision"];

/** The person has named another model on the way. That is one more decision in the record, with its reason and its costs. */
async function anotherModel(
  { io, kernel, output, look }: Invocation,
  contract: TaskContract,
  story: Story,
  decisions: readonly Decision[],
  named: string,
): Promise<Decision> {
  const { goal, mode, caps, privacy, project, run_id } = contract;
  const system = await kernel.system();
  const usage = story.turns.findLast((turn) => turn.usage !== null)?.usage;
  const tokens = (usage?.input_uncached_tokens ?? 0) + (usage?.input_cached_tokens ?? 0);
  const chosen = await chooseForRun({
    ...{ system, appHome: kernel.appHome, file: await readModels(kernel.appHome) },
    ...{ root: project.root, goal, caps, named, places: [], wordBytes: 0 },
    changes: mode !== "plan",
    preference: decisions[0]?.preference ?? "balanced",
    localOnly: privacy.local_only,
    allOff: story.setup?.all_off,
    before: { model: named, tokens },
    note: (text) => output.note(look.quiet(`· ${text}`)),
    signal: io.interrupted,
  });
  output.note(look.quiet(`· ${announced(chosen, caps)}`));
  const steps = decisions.map(({ step }) => step);
  return recordOfChoice(chosen, run_id, Math.max(-1, ...steps) + 1);
}
