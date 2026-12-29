/** How many requests a model gets at once, and how many agents are worth beginning (plan §8.3, Appendix J2). */
import { MOST_WORKERS, Room } from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { Line } from "@harness/runtime";
import { HAS_TURN, WAITS_FOR_TURN } from "../show/turn.ts";
import { isInBackground } from "../work/origin.ts";
import type { KnownModel } from "../work/provider.ts";
import { HomeLine, type OnTurn, serverOf } from "./home-line.ts";
import { BeforeRequests } from "./in-memory.ts";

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

/**
 * One line for each model, whoever asks it. Before a server of this computer every run of this home stands in it (`HomeLine`), and work that
 * the harness has begun by itself waits there while another model is in the memory of that server (`BeforeRequests`).
 */
export class Rooms {
  readonly #system: System;
  readonly #known = new Map<string, Promise<{ readonly room: Room; readonly places: number }>>();
  readonly #memory = new BeforeRequests(isInBackground(process.env));

  constructor(system: System) {
    this.#system = system;
  }

  /** `onTurn` is for the one who asks: it hears when somebody outside of this task is before it, and what its model puts out. */
  async at(model: KnownModel, onTurn?: OnTurn): Promise<Line> {
    let known = this.#known.get(model.name);
    if (known === undefined) {
      known = placesAt(this.#system, model).then((places) => ({ room: new Room(places), places }));
      this.#known.set(model.name, known);
    }
    const { room, places } = await known;
    if (!model.isLocal) return room;
    const home = new HomeLine({
      ...{ system: this.#system, server: serverOf(model.provider.base_url), places },
      onWait: (waited_ms) =>
        onTurn?.(waited_ms === null ? { phase: WAITS_FOR_TURN } : { phase: HAS_TURN, waited_ms }),
    });
    return {
      enter: async (signal) => {
        for (;;) {
          // Whoever waits for the memory holds no place meanwhile.
          await this.#memory.waits(model, signal, onTurn);
          const leave = await throughBoth(room, home, signal);
          if (await this.#memory.mayGo(model, onTurn)) return leave;
          leave();
        }
      },
    };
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
