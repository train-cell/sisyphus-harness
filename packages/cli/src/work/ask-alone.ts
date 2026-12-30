/**
 * One question of the harness itself to a model that gets no tool: the critic of a change and the writer of one (plan §10.1, §10.3, §10.7).
 * It is a real run with an empty project of its own, so it has a record, limits and a price like every other one.
 */
import type { KernelClient } from "@harness/protocol";
import { mostReserved } from "@harness/router";
import type { Given } from "../arguments.ts";
import { type Kind as Work, Workshop } from "../bench/hardware/workshop.ts";
import { type Attempted, attempt, type Kind } from "../bench/model/attempt.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded } from "../errors.ts";
import { readModels } from "../models/settings.ts";
import { dollarsIn } from "./budget.ts";
import { chooseModel, type KnownModel, meet, mustBeUsable } from "./provider.ts";

/** The options of a command that asks a model by name. */
export const ASKS = {
  model: { type: "string" },
  yes: { type: "boolean" },
  "max-cost": { type: "string" },
} as const;

export interface Chosen {
  readonly model: KnownModel;
  /** The most dollars that the question may cost, or null when nobody is paid for it. */
  readonly cost: number | null;
}

export interface Wanted {
  /** Without a name it is the model that the person works with. */
  readonly name?: string;
  /** The person has said yes to a model that is paid or not on this computer. */
  readonly isAllowed?: boolean;
  readonly most?: number;
}

/** The page has no such option, and says it in its own words. */
export class YesNeeded extends PersonNeeded {
  readonly model: string;
  constructor(model: string) {
    super(`nothing was sent to ${model}. Say yes to it with --yes`);
    this.model = model;
  }
}

/** Nothing has been sent yet when this refuses: a model that costs money, or that is not on this computer, needs a yes. */
export async function chosenModel(
  { name, isAllowed = false, most }: Wanted,
  appHome: string,
  signal: AbortSignal,
  tokens: number,
): Promise<Chosen> {
  const chosen = chooseModel(await readModels(appHome), name);
  mustBeUsable(chosen);
  const model = await meet(chosen, signal);
  const { price } = model.info;
  // A price of zero is what a person writes for a server of their own, and the night and the Arena read it so too.
  const dearest = price === null ? 0 : mostReserved(tokens, price);
  if (!(model.isLocal && dearest === 0) && !isAllowed) throw new YesNeeded(model.name);
  return { model, cost: dearest === 0 ? null : Math.min(dearest, most ?? dearest) };
}

/** What the person has typed about the model. */
export function wantedIn(given: Given): Wanted {
  const { model, yes } = given.options;
  const most = dollarsIn(given);
  return {
    ...(typeof model === "string" ? { name: model } : {}),
    isAllowed: yes === true,
    ...(most === undefined ? {} : { most }),
  };
}

export interface Question {
  readonly work: Work;
  readonly kind: Kind;
  readonly limits: { readonly time_limit_s: number; readonly token_limit: number };
  /** Worked out only when it is certain that the model may be asked. */
  readonly prompt: (system: KernelClient, model: KnownModel) => Promise<string>;
}

export async function askAlone(
  invocation: Pick<Invocation, "given" | "io" | "kernel" | "look">,
  { work, kind, limits, prompt }: Question,
): Promise<{
  readonly model: KnownModel;
  readonly system: KernelClient;
  readonly done: Attempted;
}> {
  const { given, io, kernel, look } = invocation;
  const wanted = wantedIn(given);
  const { appHome } = kernel;
  const { model, cost } = await chosenModel(wanted, appHome, io.interrupted, limits.token_limit);
  const system = await kernel.system();
  const goal = await prompt(system, model);
  const workshop = Workshop.open(io.env, work);
  try {
    const files = [{ path: "README.md", text: "Everything is in the question.\n" }];
    const bench = { appHome, system, model, workshop, look };
    const task = { prompt: goal, files };
    const asked = { ...bench, signal: io.interrupted };
    return { model, system, done: await attempt(asked, task, { ...limits, cost }, { kind }) };
  } finally {
    await workshop.close();
  }
}
