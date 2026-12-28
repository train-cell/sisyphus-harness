/**
 * `evolve critic`: a model reads the two versions of a change and says of each whether it may be used (plan §10.3, §11.4, H11). The
 * kernel makes the question and does not say which version is the new one. Its answer is read from the record of the run by the gate, and
 * not from here.
 */
import { randomUUID } from "node:crypto";
import { mostReserved } from "@harness/router";
import { Workshop } from "../bench/hardware/workshop.ts";
import { attempt, type Kind } from "../bench/model/attempt.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { dollarsIn } from "../work/budget.ts";
import { chooseModel, meet, mustBeUsable } from "../work/provider.ts";

/** It reads and answers. Everything that it has to know is in the question. */
const CRITIC: Kind = {
  project_id: "change-critic",
  title: "Two versions",
  mode: "ask",
  tools: [],
  // The trial of the change pays for it. It has a folder of its own, so it cannot stand below the run of the trial.
  origin_id: "evolve_trial",
  judged: {
    by: "gate",
    how: "The promotion gate reads the answer",
    question: "May both versions be used?",
  },
};
/** The longest question of the gate fits several times. */
const LIMITS = { time_limit_s: 900, token_limit: 200_000 };

export const evolveCritic: Command = {
  name: "evolve critic",
  isHidden: true,
  places: ["CANDIDATE", "EXPERIMENT"],
  options: {
    model: { type: "string" },
    yes: { type: "boolean" },
    "max-cost": { type: "string" },
  },
  summary: "let a model look for a reason against a change",
  help: `The engine calls this when a change has passed the open tasks. The model hears neither which version is the new one nor who has written
it, and it can only stop a change. What it says is in the record of its run, and the gate reads it there.

  --model NAME     PROVIDER/MODEL. Best one that has written no part of the change
  --yes            a model that is paid or not on this computer needs this
  --max-cost USD   the most that the answer may cost`,
  run: critic,
};

async function critic({ given, io, output, kernel, look }: Invocation): Promise<ExitCode> {
  const [candidate_id, experiment_id] = given.places;
  if (candidate_id === undefined || experiment_id === undefined)
    throw new UsageError("say which candidate and which experiment");
  const signal = io.interrupted;
  const name = typeof given.options.model === "string" ? given.options.model : undefined;
  const chosen = chooseModel(await readModels(kernel.appHome), name);
  mustBeUsable(chosen);
  const model = await meet(chosen, signal);
  const { price } = model.info;
  // A price of zero is what a person writes for a server of their own, and the night and the Arena read it so too.
  const dearest = price === null ? 0 : mostReserved(LIMITS.token_limit, price);
  if (!(model.isLocal && dearest === 0) && given.options.yes !== true)
    throw new PersonNeeded(`nothing was sent to ${model.name}. Say yes to it with --yes`);
  const cost = dearest === 0 ? null : Math.min(dearest, dollarsIn(given) ?? dearest);
  const system = await kernel.system();
  const asked = { candidate_id, experiment_id, command_id: randomUUID() };
  const { goal: prompt } = await system.call("promotion.ask_critic", asked);
  const workshop = Workshop.open(io.env, "critic");
  try {
    const files = [{ path: "README.md", text: "Everything is in the question.\n" }];
    const bench = { appHome: kernel.appHome, system, model, workshop, signal, look };
    const limits = { ...LIMITS, cost };
    const done = await attempt(bench, { prompt, files }, limits, { kind: CRITIC });
    output.result({ run_id: done.runId, usage: done.usage, stopped_by: done.stoppedBy }, () =>
      done.stoppedBy === null ? `${model.name} has answered.` : done.stoppedBy,
    );
    return done.stoppedBy === null ? EXIT.success : EXIT.failedCheck;
  } finally {
    await workshop.close();
  }
}
