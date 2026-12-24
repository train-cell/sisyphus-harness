/** `bench model`: what a model can do in this harness, and which changes of the harness it may propose with that (plan Appendix J2, J3). */
import { randomBytes, randomUUID } from "node:crypto";
import { validate } from "@harness/protocol";
import { type ModelFacts, mostCost, proposedProfile, readFacts, stepsOf } from "@harness/router";
import { Person } from "../ask.ts";
import { waitForRoom } from "../bench/hardware/wait.ts";
import { Workshop } from "../bench/hardware/workshop.ts";
import { Examiner } from "../bench/model/examiner.ts";
import { measureModel, mostOf } from "../bench/model/measure.ts";
import { dollars, mostTime, receiptText } from "../bench/model/words.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { levelOf } from "../models/levels.ts";
import { MODELS_FILE, readModels } from "../models/settings.ts";
import { count } from "../show/look.ts";
import { dollarsIn } from "../work/budget.ts";
import { runProfile } from "../work/profile.ts";
import { chooseModel, type KnownModel, meet, mustBeUsable } from "../work/provider.ts";
import { alone } from "./bench.ts";

/** With more of them a local model shows how it gets slower, and nothing new. */
const MOST_AT_ONCE = [1, 2, 4];

/** What a test makes smaller or knows before. */
export interface Pace {
  readonly seed: () => string;
  /** Requests at the same time that are tried, as far as the computer has room. */
  readonly atOnce: readonly number[];
}

export const modelBench = (pace: Pace): Command => ({
  name: "bench model",
  places: ["PROVIDER/MODEL"],
  options: {
    yes: { type: "boolean" },
    "max-cost": { type: "string" },
    now: { type: "boolean" },
  },
  summary: "measure what a model can do here, and which changes of the harness it may propose",
  help: `Gives the model new exercises as real runs in small projects that go away, and programs judge its work, never another model:
calls of tools, exact edits, instructions in English and Greek, a repair, changes of a harness like this one, and tasks of which half
have no solution. Then the kernel says its level: 0 changes nothing here, 1 small things such as a skill, 2 also the code. A level never
limits the work on your own projects.

  --yes            begin without a question. A model that is paid or not on this computer needs a yes, here or at the question
  --max-cost USD   stop when so much is used up. Then there is no result
  --now            do not wait until the computer has room

The most that it can cost is shown first. A result counts for exactly this version of the model. Ctrl-C stops it, and then nothing is
kept. No model is loaded, stopped or changed by this.`,
  run: (invocation) => bench(invocation, pace),
});

export const benchModel: Command = modelBench({
  seed: () => randomBytes(32).toString("hex"),
  atOnce: MOST_AT_ONCE,
});

async function bench(invocation: Invocation, pace: Pace): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const signal = io.interrupted;
  const say = (text: string) => output.note(text);
  const mostDollars = dollarsIn(given) ?? null;
  const chosen = chooseModel(await readModels(kernel.appHome), given.places[0]);
  mustBeUsable(chosen);
  const model = await meet(chosen, signal);
  const system = await kernel.system();
  const { rules } = await levelOf(system, model.facts);
  if (rules === null) throw new NotAvailable("the rules for the levels are damaged in this build");
  await alone(system);
  const workshop = Workshop.open(io.env, "mbench");
  try {
    const seed = pace.seed();
    const examiner = await Examiner.open(workshop, seed);
    if (examiner.suite.sha256 !== rules.suite.sha256)
      throw new NotAvailable(
        "the exercises are not the ones that the kernel knows. Build it again",
      );
    const steps = stepsOf(examiner.suite.families, rules);
    const { at_once } = await system.call("ability.hardware", {});
    const atOnce = pace.atOnce.filter((one) => one <= Math.max(1, at_once.runs));
    await consent(invocation, model, { ...mostOf(steps, atOnce), mostDollars });
    if (model.isLocal && given.options.now !== true) {
      const ask = async () =>
        (await system.call("kernel.resource_status", {})).machine.background_waits_for;
      await waitForRoom({ ask, say, signal, command: "bench model" });
    }
    const profile = await runProfile({
      system,
      appHome: kernel.appHome,
      root: workshop.folder,
      facts: model.facts,
      note: say,
    });
    const { receipt, trials } = await measureModel({
      appHome: kernel.appHome,
      system,
      model,
      workshop,
      signal,
      look,
      examiner,
      seed,
      steps,
      rules,
      editFormat: profile.settings.edit_format,
      atOnce,
      mostDollars,
      say,
      factsNow: () => factsOf(model, signal),
    });
    const wrong = validate("AbilityReceipt", receipt);
    if (wrong !== null) throw wrong;
    await system.call("ability.record_model", { ...receipt, command_id: randomUUID() });
    const level = await levelOf(system, model.facts);
    const now = new Date().toISOString();
    const proposal = proposedProfile(model.facts, receipt.results, trials, now);
    const { profile_id, model_id, model_version, settings } = proposal;
    await system.call("profiles.stage", {
      profile_id,
      model_id,
      model_version,
      settings,
      command_id: randomUUID(),
    });
    output.result({ receipt, level, profile: proposal }, () =>
      receiptText(model.name, receipt, level, look),
    );
    return EXIT.success;
  } finally {
    await workshop.close();
  }
}

const factsOf = ({ provider, info }: KnownModel, signal: AbortSignal): Promise<ModelFacts> =>
  readFacts({ provider: provider.id, baseUrl: provider.base_url, modelId: info.id }, signal);

interface Most {
  readonly tokens: number;
  readonly seconds: number;
  readonly exercises: number;
  readonly mostDollars: number | null;
}

/** Says the most that it can use. A model that is paid, or that works on another computer, begins only after a yes. */
async function consent(
  { given, io, output, look }: Invocation,
  { name, info, isLocal, notes }: KnownModel,
  { tokens, seconds, exercises, mostDollars }: Most,
): Promise<void> {
  const cost = info.price === null ? null : mostCost(tokens, info.price);
  const limit = cost === null ? null : Math.min(cost, mostDollars ?? cost);
  if (mostDollars !== null && cost === null)
    throw new UsageError(
      `nobody has said what ${name} costs, so --max-cost cannot hold. Write its price into ${MODELS_FILE}`,
    );
  const lines = [
    `${name} gets up to ${exercises} exercises.`,
    `At most ${count(tokens, "token")} and ${mostTime(seconds)}. A good model needs far less.`,
    ...(limit === null ? [] : [`At most ${dollars(limit)}, by the price of ${info.price?.asOf}.`]),
    ...notes,
  ];
  output.note(lines.join("\n"));
  if (isLocal && info.price === null) return;
  if (given.options.yes === true) return;
  if (!hasPerson(io))
    throw new PersonNeeded(
      "nothing was sent. Say yes to this with --yes, and to less with --max-cost",
    );
  const person = new Person(io);
  try {
    if ((await person.yesToThis(look.strong("Begin?"), io.interrupted)) === true) return;
  } finally {
    person.close();
  }
  throw new PersonNeeded("nothing was sent");
}
