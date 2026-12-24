/** A record in memory whose worker dies at a write that the test names. */
import type { EffectOutcome } from "@harness/protocol";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import type { NewEvent } from "../../src/kernel/run-store.ts";
import { contractOf } from "./task.ts";

/** The worker dies here. Nothing after it reaches the record. */
export class Died extends Error {}

/** A record whose worker dies before or after the write with the given number. */
export class MortalStore extends MemoryRunStore {
  #left: number;
  readonly #after: boolean;
  dead = false;

  constructor(writes: number, after: boolean) {
    super(contractOf());
    this.#left = writes;
    this.#after = after;
  }

  async #write<T>(act: () => Promise<T>): Promise<T> {
    if (this.dead) throw new Died();
    this.#left -= 1;
    if (this.#left < 0 && !this.#after) this.dead = true;
    if (this.dead) throw new Died();
    const result = await act();
    if (this.#left < 0) {
      this.dead = true;
      throw new Died();
    }
    return result;
  }

  override append = (event: NewEvent) => this.#write(() => super.append(event));
  override dispatch = (id: string) => this.#write(() => super.dispatch(id));
  override settle = (id: string, to: EffectOutcome) => this.#write(() => super.settle(id, to));
}
