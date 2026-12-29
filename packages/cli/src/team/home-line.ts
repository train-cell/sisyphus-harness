/**
 * The line before a model server of this computer (plan §7.3 "Local servers … start with one active generation at a time"). Every run of this
 * home stands in the same one: the tasks of two terminals, the agents of a team, a job and a helper. The places are locks of the kernel,
 * so a program that is killed gives its place back, and nobody has to count.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import type { KernelClient } from "@harness/protocol";
import type { Line, NewEvent, RunStore } from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { HAS_TURN, type LOADED_UNKNOWN, type PUTS_OUT, type WAITS_FOR_TURN } from "../show/turn.ts";

/** So often a run that waits looks for a free place. */
const LOOK_MS = 200;
/** A wait that is shorter than this is told to nobody. */
const TOLD_MS = 2_000;

export interface HomeLineOptions {
  readonly system: Pick<KernelClient, "call">;
  /** Where the server listens (`serverOf`). Two models of one server share its places. */
  readonly server: string;
  /** So many requests it gets at once. */
  readonly places: number;
  readonly onWait?: OnWait;
}

/** Hears that a request waits, with null, and once its turn has come how long that took. A short wait is told to nobody. */
export type OnWait = (waited_ms: number | null) => void;

/** What a run hears of its turn at a model. `loaded`: the models that are in the memory of its server (`in-memory.ts`). */
export type Turn =
  | { readonly phase: typeof WAITS_FOR_TURN; readonly loaded?: readonly string[] }
  | { readonly phase: typeof HAS_TURN; readonly waited_ms: number }
  | { readonly phase: typeof PUTS_OUT; readonly model: string; readonly loaded: readonly string[] }
  | { readonly phase: typeof LOADED_UNKNOWN; readonly model: string };
export type OnTurn = (turn: Turn) => void;

/** Writes down what the run hears of its turn. Whoever follows the task above it hears each of it once, and not that the turn has come. */
export function turnTold(
  store: Pick<RunStore, "append">,
  tell: (event: NewEvent) => Promise<unknown>,
): OnTurn {
  const said = new Set<string>();
  return (turn) => {
    const payload: NewEvent["payload"] =
      turn.phase === HAS_TURN ? { ...turn, waited_ms: Math.round(turn.waited_ms) } : { ...turn };
    const kind = `${turn.phase} ${"loaded" in turn}`;
    const isNew = turn.phase !== HAS_TURN && !said.has(kind);
    said.add(kind);
    const told = isNew
      ? tell({ type: "status", payload })
      : store.append({ type: "status", payload });
    // intentionally ignored: a record that takes nothing more ends the run by itself, and its reason says more
    told.catch(() => undefined);
  };
}

/**
 * The port says which server of this computer it is: `localhost` and `127.0.0.1` are the same one, and so are two providers of the settings
 * with one address, for example one for each form of its requests.
 */
export function serverOf(base_url: string): string {
  const { port, protocol } = new URL(base_url);
  return port === "" ? protocol : port;
}

export class HomeLine implements Line {
  readonly #options: HomeLineOptions;

  constructor(options: HomeLineOptions) {
    this.#options = options;
  }

  async enter(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    const { server, places } = this.#options;
    const owner = `model-request-${randomUUID()}`;
    // Whoever is next holds this one, so a run that asks again at once goes behind those that waited. It is the first in the order of the
    // kernel, because whoever holds a lock can ask only for a later one.
    const next = `model-server/${server}/0`;
    const wait = { since: performance.now(), isTold: false };
    await this.#until(signal, wait, () => this.#takes(next, owner));
    let place = "";
    try {
      await this.#until(signal, wait, async () => {
        for (let number = 1; number <= places; number += 1) {
          const name = `model-server/${server}/${number}`;
          if (!(await this.#takes(name, owner))) continue;
          place = name;
          return true;
        }
        return false;
      });
    } finally {
      await this.#gives(next, owner);
    }
    let isOut = false;
    const leave = () => {
      if (isOut) return;
      isOut = true;
      void this.#gives(place, owner);
    };
    if (signal.aborted) {
      leave();
      signal.throwIfAborted();
    }
    if (wait.isTold) this.#options.onWait?.(performance.now() - wait.since);
    return leave;
  }

  async #until(
    signal: AbortSignal,
    wait: { readonly since: number; isTold: boolean },
    isDone: () => Promise<boolean>,
  ): Promise<void> {
    while (!(await isDone())) {
      if (!wait.isTold && performance.now() - wait.since >= TOLD_MS) {
        wait.isTold = true;
        this.#options.onWait?.(null);
      }
      // The reason of the stop goes on, and not that a pause was cut off.
      await pause(LOOK_MS, undefined, { signal }).catch(() => signal.throwIfAborted());
    }
  }

  async #takes(name: string, owner: string): Promise<boolean> {
    try {
      const locks = [{ kind: "resource" as const, name }];
      await this.#options.system.call("guards.acquire_lock", { locks, owner, wait_ms: 0 });
      return true;
    } catch (error) {
      if (codeOf(error) === "ERR_LOCKED") return false;
      throw error;
    }
  }

  async #gives(name: string, owner: string): Promise<void> {
    const locks = [{ kind: "resource" as const, name }];
    // intentionally ignored: a connection that is gone has given its locks back already
    await this.#options.system.call("guards.release_lock", { locks, owner }).catch(() => undefined);
  }
}
