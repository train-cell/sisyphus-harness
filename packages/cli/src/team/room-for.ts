/** How many requests a model gets at once, and how many agents are worth beginning (plan §8.3, Appendix J2). */
import { MOST_WORKERS, Room } from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { Line } from "@harness/runtime";
import type { KnownModel } from "../work/provider.ts";
import { HomeLine, type OnWait, serverOf } from "./home-line.ts";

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

/** One line for each model, whoever asks it. Before a server of this computer every run of this home stands in it (`HomeLine`). */
export class Rooms {
  readonly #system: System;
  readonly #known = new Map<string, Promise<{ readonly room: Room; readonly places: number }>>();

  constructor(system: System) {
    this.#system = system;
  }

  /** `onWait` is for the one who asks: it hears when somebody outside of this task is before it. */
  async at(model: KnownModel, onWait?: OnWait): Promise<Line> {
    let known = this.#known.get(model.name);
    if (known === undefined) {
      known = placesAt(this.#system, model).then((places) => ({ room: new Room(places), places }));
      this.#known.set(model.name, known);
    }
    const { room, places } = await known;
    if (!model.isLocal) return room;
    const home = new HomeLine({
      ...{ system: this.#system, server: serverOf(model.provider.base_url), places },
      ...(onWait === undefined ? {} : { onWait }),
    });
    return { enter: (signal) => throughBoth(room, home, signal) };
  }
}

/** First among those of this program, who hear at once when a place is free, and then among all the others of the home. */
async function throughBoth(room: Room, home: HomeLine, signal: AbortSignal): Promise<() => void> {
  const out = await room.enter(signal);
  try {
    const leave = await home.enter(signal);
    return () => {
      leave();
      out();
    };
  } catch (error) {
    out();
    throw error;
  }
}
