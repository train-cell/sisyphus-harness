/** Two models between which a task can be decided, and answers of a provider that is down. */
import type { ReplayServer } from "@harness/testkit";
import { replay, says, text } from "../../../runtime/test/support/replay.ts";
import type { Workshop } from "./workshop.ts";

export const down = (status = 529) => ({
  chunks: [],
  finish: { error: { status, retry_after_ms: 1 } },
});
export const many = <T>(turn: T, times: number): T[] => Array.from({ length: times }, () => turn);

/** Models that think until the test says so, however long the computer takes for the rest. One word lets one answer go on. */
export class Thinking {
  readonly #waiting: (() => void)[] = [];
  #words = 0;

  readonly sleep = (_ms: number, signal: AbortSignal | undefined): Promise<void> => {
    if (this.#words > 0) {
      this.#words -= 1;
      return Promise.resolve();
    }
    return new Promise((done) => {
      this.#waiting.push(done);
      signal?.addEventListener("abort", () => done(), { once: true });
    });
  };

  goOn(): void {
    const next = this.#waiting.shift();
    if (next === undefined) this.#words += 1;
    else next();
  }
}

/** For a model that nobody should ask. The number of its requests shows whether somebody did. */
export const UNASKED = [says(text("Nobody should have asked me."))];

export interface Choices {
  readonly routing?: object;
  /** Of the second provider. */
  readonly more?: object;
  /** Both take the time that their turns name (`delay_ms`), or as long as the test wants. Else nothing waits. */
  readonly takesTime?: boolean | Thinking;
}

/** A project and two models of this computer, the smaller one first. */
export async function twoModels(
  shop: Workshop,
  first: unknown[],
  second: unknown[],
  { routing = {}, more = {}, takesTime = false }: Choices = {},
): Promise<{ small: ReplayServer; large: ReplayServer }> {
  await shop.scene(UNASKED);
  const begins = async (turns: unknown[]) => {
    const all = turns.length === 0 ? UNASKED : turns;
    if (takesTime === false) return (await replay("openai", all)).server;
    const time = takesTime === true ? {} : { sleep: takesTime.sleep };
    return (await replay("openai", all, {}, time)).server;
  };
  const [small, large] = [await begins(first), await begins(second)];
  const provider = (id: string, { url }: ReplayServer, own: object) => ({
    ...{ id, dialect: "openai", base_url: `${url}/v1`, ...own },
    models: [{ id: "replay-model", context_window: 64_000, max_output_tokens: 4_096 }],
  });
  shop.models({
    default: "small/replay-model",
    providers: [provider("small", small, {}), provider("large", large, more)],
    routing: { models: ["small/replay-model", "large/replay-model"], ...routing },
  });
  return { small, large };
}
