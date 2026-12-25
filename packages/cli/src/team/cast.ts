/** Who does what in a task that several agents do (plan §8.3): the way it is worked on, and which model plans and reviews. */
import { isOn, ORCHESTRATION_FLAGS } from "@harness/orchestrator";
import { EFFORTS, nameOf, type Preference } from "@harness/router";
import { textOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import type { ModelsFile } from "../models/settings.ts";
import type { Caps } from "../work/budget.ts";
import { chooseModel, type KnownModel, meet, mustBeUsable } from "../work/provider.ts";
import { type Chosen, inWay } from "../work/route.ts";
import { type Chosen as ChosenWay, type WayWanted, wayOf } from "./ways.ts";

export interface CastWanted extends Omit<WayWanted, "modelId"> {
  readonly chosen: Chosen;
  readonly file: ModelsFile;
  /** Nothing of the task may leave this computer. */
  readonly localOnly: boolean;
  readonly preference: Preference;
  /** What the whole task may use, whoever works on it. */
  readonly caps: Caps;
  readonly note: (text: string) => void;
  readonly signal: AbortSignal;
}

export interface Cast {
  /** With the rights of everybody who gets to read something of the task. */
  readonly chosen: Chosen;
  readonly way: ChosenWay;
  /** `provider/model`, or null when nobody plans or reviews. */
  readonly planner: string | null;
}

export async function castFor(wanted: CastWanted): Promise<Cast> {
  const { chosen, given, rows, changes } = wanted;
  const { model } = chosen;
  const way = await wayOf({ ...wanted, modelId: model.info.id });
  const inThisWay = inWay(chosen, way.choice.way);
  const isReviewed =
    changes &&
    (EFFORTS[wanted.preference].review || isOn(ORCHESTRATION_FLAGS.critic, model.info.id, rows));
  if (way.plan === null && !isReviewed) {
    if (textOf(given, "planner") !== undefined)
      throw new UsageError(
        "nobody plans or reviews this task, so --planner has no use. It belongs to --plan-first, --split, --script and the flag orchestration.critic",
      );
    return { chosen: inThisWay, way, planner: null };
  }
  const planner = await plannerFor(wanted);
  if (planner.name !== model.name) tellOf(planner, wanted);
  const { local_only, allowed_providers } = chosen.privacy;
  const privacy = {
    local_only: local_only && planner.isLocal,
    allowed_providers: [...new Set([...allowed_providers, planner.provider.id])],
  };
  return { chosen: { ...inThisWay, privacy }, way, planner: planner.name };
}

/** Before anything is sent the person hears where to, and how much money the task can take at most (plan H4). */
function tellOf({ name, notes, info }: KnownModel, { caps, note }: CastWanted): void {
  for (const text of notes) note(text);
  if (info.price !== null && caps.max_cost_usd !== undefined)
    note(`${name} costs money: the whole task takes at most $${caps.max_cost_usd.toFixed(2)}`);
}

/** The one that the person has named, else the one of the owner, else the strongest one that the task may ask anyway. */
async function plannerFor(wanted: CastWanted): Promise<KnownModel> {
  const { chosen, file, given, localOnly, signal, note } = wanted;
  const { routing } = file;
  const named = textOf(given, "planner");
  const known = async (name: string): Promise<KnownModel> => {
    const found = name === chosen.model.name ? chosen.model : null;
    const model = found ?? (await meet(chooseModel(file, name), signal));
    mustBeUsable(model);
    return model;
  };
  if (named !== undefined) {
    const planner = await known(named);
    if (localOnly && !planner.isLocal)
      throw new UsageError(`${named} is not on this computer, and this work stays here`);
    return planner;
  }
  if (routing !== null && routing.planner !== null) {
    const planner = await known(routing.planner);
    if (planner.isLocal || !(localOnly || routing.local_only)) return planner;
    note(`${planner.name} does not plan this, because the work stays on this computer`);
  }
  return known(strongestIn(chosen));
}

/** The list of the owner goes from the smallest to the strongest. What a model of this computer reads goes to no other one by itself. */
function strongestIn({ choice, model }: Chosen): string {
  if (choice.errand.named.routeId !== undefined) return model.name;
  const last = choice.eligible.findLast(({ route }) => route.isLocal || !model.isLocal);
  return last === undefined ? model.name : nameOf(last.route);
}
