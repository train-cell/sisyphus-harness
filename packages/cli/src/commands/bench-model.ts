/** `bench model`: what a model can do in this harness, and which changes of the harness it may propose with that (plan Appendix J2, J3). */
import { randomUUID } from "node:crypto";
import { type ModelFacts, mostCost, proposedProfile, readFacts } from "@harness/router";
import { Person } from "../ask.ts";
import { waitForRoom } from "../bench/hardware/wait.ts";
import { Workshop } from "../bench/hardware/workshop.ts";
import { Exam } from "../bench/model/exam.ts";
import { measureModel, mostOf } from "../bench/model/measure.ts";
import { dollars, mostTime, receiptText } from "../bench/model/words.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { levelOf } from "../models/levels.ts";
import { MODELS_FILE, readModels } from "../models/settings.ts";
import { count } from "../show/look.ts";
import { dollarsIn } from "../work/budget.ts";
import { runProfile } from "../work/profile.ts";
import { chooseModel, type KnownModel, meet, mustBeUsable } from "../work/provider.ts";
import { alone } from "./bench.ts";

/** Requests at the same time that are tried, as far as the computer has room. More of them would show nothing new. */
const AT_ONCE = [1, 2, 4];

export const benchModel: Command = {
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

The most that it can cost is shown first. A result counts for exactly this version of the model. A measurement that has begun and has no
result, for example after Ctrl-C, is level 0 until the next one: nobody can drop one that goes badly. All exercises of 30 days count
together, so another measurement adds to the first and does not replace it. No model is loaded, stopped or changed by this.`,
  run: bench,
};

async function bench(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const signal = io.interrupted;
  const say = (text: string) => output.note(text);
  const mostDollars = dollarsIn(given) ?? null;
  const chosen = chooseModel(await readModels(kernel.appHome), given.places[0]);
  mustBeUsable(chosen);
  const model = await meet(chosen, signal);
  const system = await kernel.system();
  await alone(system);
  const workshop = Workshop.open(io.env, "mbench");
  try {
    // Before anybody may have to pay: whether work can be judged here at all.
    const { families } = await system.call("ability.exam_plan", {});
    const { at_once } = await system.call("ability.hardware", {});
    const atOnce = AT_ONCE.filter((one) => one <= Math.max(1, at_once.runs));
    await consent(invocation, model, { ...mostOf(families, atOnce), mostDollars });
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
    const { version, revision, quantization } = model.facts;
    const named = { provider_id: model.provider.id, model_id: model.info.id };
    const exam = await Exam.begin(system, { ...named, version, revision, quantization }, signal);
    const { receipt, trials } = await measureModel({
      appHome: kernel.appHome,
      system,
      model,
      workshop,
      signal,
      look,
      exam,
      families,
      editFormat: profile.settings.edit_format,
      atOnce,
      mostDollars,
      say,
      factsNow: () => factsOf(model, signal),
    });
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
  { name, info, isLocal, notes, hint }: KnownModel,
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
    ...(hint === null ? [] : [hint]),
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
