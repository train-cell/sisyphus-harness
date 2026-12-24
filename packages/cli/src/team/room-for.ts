/** How many requests a model gets at once, and how many agents are worth beginning (plan §8.3, Appendix J2). */
import { MOST_WORKERS, Room } from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { KnownModel } from "../work/provider.ts";

type System = Pick<KernelClient, "call">;

/**
 * A model on this computer gets as many requests at once as were measured to give the most words in a second. Without a measurement it gets
 * one, because many servers become slower together than one after the other. A provider far away has room for all of them.
 */
export async function placesAt(system: System, model: KnownModel): Promise<number> {
  if (!model.isLocal) return MOST_WORKERS;
  const { provider, info, facts } = model;
  const { newest, reason } = await system.call("ability.level", {
    provider_id: provider.id,
    model_id: info.id,
    version: facts.version,
    quantization: facts.quantization,
  });
  if (newest === null || reason === "another_version" || reason === "damaged") return 1;
  return bestOf(newest.receipt.speed);
}

interface Speed {
  readonly tokens_per_second: number | null;
  readonly at_once: readonly {
    readonly requests: number;
    readonly tokens_per_second: number | null;
  }[];
}

export function bestOf({ tokens_per_second, at_once }: Speed): number {
  let best = { requests: 1, all: tokens_per_second ?? 0 };
  for (const { requests, tokens_per_second: each } of at_once) {
    const all = requests * (each ?? 0);
    if (all > best.all) best = { requests, all };
  }
  return Math.min(best.requests, MOST_WORKERS);
}

/** While one agent waits for its model, another one runs its commands. More of them would only wait. */
export const agentsFor = (places: number): number => Math.min(MOST_WORKERS, places * 2);

/** One line for each model, whoever asks it. */
export class Rooms {
  readonly #system: System;
  readonly #known = new Map<string, Promise<Room>>();

  constructor(system: System) {
    this.#system = system;
  }

  at(model: KnownModel): Promise<Room> {
    const known = this.#known.get(model.name);
    if (known !== undefined) return known;
    const room = placesAt(this.#system, model).then((places) => new Room(places));
    this.#known.set(model.name, room);
    return room;
  }
}
