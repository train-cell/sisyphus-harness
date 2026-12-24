/** Gives each errand to whoever is to do it: to our own agents, or to the program of somebody else that the person has named. */
import type { Ended, Errand, Hands, Listening } from "../crew/hands.ts";

export class MixedHands implements Hands {
  readonly #own: Hands;
  readonly #outside: Pick<Hands, "work" | "goOn">;

  constructor(own: Hands, outside: Pick<Hands, "work" | "goOn">) {
    this.#own = own;
    this.#outside = outside;
  }

  newRunId = (): string => this.#own.newRunId();

  work(errand: Errand, listening: Listening, signal: AbortSignal): Promise<Ended> {
    return this.#for(errand).work(errand, listening, signal);
  }

  goOn(errand: Errand, listening: Listening, signal: AbortSignal): Promise<Ended | null> {
    return this.#for(errand).goOn(errand, listening, signal);
  }

  #for = ({ by }: Errand): Pick<Hands, "work" | "goOn"> =>
    by === undefined ? this.#own : this.#outside;
}
