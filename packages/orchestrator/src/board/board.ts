/**
 * The shared board of a task (plan §8.3). Every change is in the record before anybody hears of it. Whoever has to wait gives a question to
 * `until` and is woken by a change and by nothing else: no timer runs, and no model is asked meanwhile.
 */
import type { ContractTypes } from "@harness/protocol";
import type { NewEvent } from "@harness/runtime";
import { fitting } from "./line.ts";
import { after, type BoardState, type Change, EMPTY } from "./state.ts";

type RunEvent = ContractTypes["RunEvent"];

/** Writes an event into the record of the run that leads the task. */
export type Append = (event: NewEvent) => Promise<unknown>;

const PHASE = "board";

export class Board {
  readonly #append: Append;
  readonly #waiting = new Set<() => void>();
  #state: BoardState = EMPTY;
  /** One change after the other, so each one is judged by the board that the one before it has left. */
  #last: Promise<unknown> = Promise.resolve();

  /** `events` is what earlier workers of the leading run wrote. */
  constructor(append: Append, events: readonly RunEvent[] = []) {
    this.#append = append;
    for (const { payload } of events) {
      const { phase, ...change } = payload as { readonly phase?: unknown };
      if (phase === PHASE) this.#state = after(this.#state, change as unknown as Change);
    }
  }

  get state(): BoardState {
    return this.#state;
  }

  /** `more` goes into the same event, for example the effect that the change begins. */
  write(given: Change, more: Pick<NewEvent, "effects"> = {}): Promise<unknown> {
    // What is on the board is what whoever goes on reads from the record.
    const change = fitting(given);
    const mine = this.#last.then(async () => {
      // A change that cannot be is no line of the record.
      const next = after(this.#state, change);
      const written = await this.#append({
        ...{ type: "status", ...more },
        payload: { phase: PHASE, ...change },
      });
      this.#state = next;
      for (const wake of [...this.#waiting]) wake();
      return written;
    });
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  /** The first answer that is not null. The question is asked now and after each change. The signal ends it with its reason. */
  until<T>(ask: (board: BoardState) => T | null, signal: AbortSignal): Promise<T> {
    return new Promise((done, fail) => {
      const stop = () => {
        this.#waiting.delete(look);
        signal.removeEventListener("abort", ended);
      };
      const ended = () => {
        stop();
        fail(signal.reason);
      };
      const look = () => {
        let answer: T | null;
        try {
          answer = ask(this.#state);
        } catch (error) {
          stop();
          fail(error);
          return;
        }
        if (answer === null) return;
        stop();
        done(answer);
      };
      if (signal.aborted) {
        fail(signal.reason);
        return;
      }
      this.#waiting.add(look);
      signal.addEventListener("abort", ended, { once: true });
      look();
    });
  }
}
