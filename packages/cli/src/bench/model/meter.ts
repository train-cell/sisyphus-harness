/** How fast a model answers, seen from the run that waits for it (plan Appendix J2, "Speed"). It changes nothing on the way. */
import { performance } from "node:perf_hooks";
import type { ContractTypes } from "@harness/protocol";
import type { ProviderAdapter } from "@harness/runtime";
import { middle } from "../hardware/numbers.ts";

export type Speed = Pick<ContractTypes["AbilitySpeed"], "ttft_ms" | "tokens_per_second">;

/** With fewer tokens the first piece is most of the answer, and then the number would say nothing. */
const LEAST_TOKENS = 20;
/** A server that sends the whole answer at once says nothing about how fast it was written either. */
const LEAST_MS = 50;

interface Look {
  readonly ttftMs: number;
  readonly tokensPerSecond: number | null;
}

export class Meter {
  readonly #looks: Look[] = [];

  readonly around = (provider: ProviderAdapter): ProviderAdapter => ({
    id: provider.id,
    dialects: provider.dialects,
    local: provider.local,
    toolCallSignal: provider.toolCallSignal,
    usageDialect: provider.usageDialect,
    ...(provider.keys === undefined ? {} : { keys: provider.keys }),
    model: (id) => provider.model(id),
    listModels: (signal, chargeId) => provider.listModels(signal, chargeId),
    stream: (request) => {
      let began = performance.now();
      const attempt = provider.stream({
        ...request,
        // The budget is taken first, and that is no part of what the model needs.
        admit: async (weight) => {
          const admitted = await request.admit(weight);
          began = performance.now();
          return admitted;
        },
      });
      let first: number | null = null;
      const see = (type: string) => {
        if (first === null && type.endsWith("_delta")) first = performance.now();
        if (type !== "done" || first === null) return;
        const ms = performance.now() - first;
        const tokens = attempt.wire().usage?.output ?? null;
        const isTold = tokens !== null && tokens >= LEAST_TOKENS && ms >= LEAST_MS;
        this.#looks.push({
          ttftMs: first - began,
          tokensPerSecond: isTold ? (tokens / ms) * 1_000 : null,
        });
      };
      return {
        events: watched(attempt.events, see),
        wire: () => attempt.wire(),
        http: () => attempt.http(),
        refused: () => attempt.refused(),
        stoodBefore: () => attempt.stoodBefore(),
      };
    },
  });

  /** The middle one of everything seen so far. */
  speed(): Speed {
    const rates = this.#looks.flatMap(({ tokensPerSecond }) => tokensPerSecond ?? []);
    const waits = this.#looks.map(({ ttftMs }) => ttftMs);
    return { ttft_ms: middleOf(waits), tokens_per_second: middleOf(rates) };
  }
}

const middleOf = (values: readonly number[]): number | null =>
  values.length === 0 ? null : Math.round(middle(values) * 10) / 10;

type Events = ReturnType<ProviderAdapter["stream"]>["events"];

/** The same stream, and `see` hears the kind of each event when the run takes it. */
function watched(events: Events, see: (type: string) => void): Events {
  async function* seen() {
    for await (const event of events) {
      see(event.type);
      yield event;
    }
  }
  return new Proxy(events, {
    get(target, name) {
      if (name === Symbol.asyncIterator) return seen;
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
