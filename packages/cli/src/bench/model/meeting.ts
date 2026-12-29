/**
 * Requests of several runs that go out together. The runs of a measurement begin one after the other, and a short answer can be over
 * before the next run asks. Then nobody has measured several requests at once.
 */
import type { ProviderAdapter } from "@harness/runtime";

const LONGEST_WAIT_MS = 60_000;

export class Meeting {
  readonly #together = Promise.withResolvers<void>();
  readonly #longestWaitMs: number;
  #missing: number;

  constructor(size: number, longestWaitMs = LONGEST_WAIT_MS) {
    this.#missing = size;
    this.#longestWaitMs = longestWaitMs;
  }

  /** Everybody came, so the requests really went out at the same time. */
  get isComplete(): boolean {
    return this.#missing <= 0;
  }

  /** Waits for the others, but not for ever, and not when the person has stopped the measurement. */
  async #arrive(signal: AbortSignal): Promise<void> {
    this.#missing -= 1;
    if (this.isComplete) return this.#together.resolve();
    const over = AbortSignal.any([signal, AbortSignal.timeout(this.#longestWaitMs)]);
    const left = Promise.withResolvers<void>();
    const leave = () => left.resolve();
    if (over.aborted) return;
    over.addEventListener("abort", leave, { once: true });
    await Promise.race([this.#together.promise, left.promise]);
    over.removeEventListener("abort", leave);
  }

  /** The first request of each run waits here. The later ones go out as they come. */
  readonly around = (provider: ProviderAdapter): ProviderAdapter => {
    let isFirst = true;
    return {
      id: provider.id,
      dialects: provider.dialects,
      local: provider.local,
      toolCallSignal: provider.toolCallSignal,
      usageDialect: provider.usageDialect,
      ...(provider.keys === undefined ? {} : { keys: provider.keys }),
      model: (id) => provider.model(id),
      listModels: (signal, chargeId) => provider.listModels(signal, chargeId),
      stream: (request) => {
        if (!isFirst) return provider.stream(request);
        isFirst = false;
        return later(this.#arrive(request.signal).then(() => provider.stream(request)));
      },
    };
  };
}

type Attempt = ReturnType<ProviderAdapter["stream"]>;

/** An attempt that begins later. The run asks how it went only after its last event. */
function later(coming: Promise<Attempt>): Attempt {
  let attempt: Attempt | null = null;
  const begun = coming.then((one) => {
    attempt = one;
    return one;
  });
  const now = (): Attempt => {
    if (attempt === null) throw new TypeError("the request has not gone out yet");
    return attempt;
  };
  const events = {
    async *[Symbol.asyncIterator]() {
      yield* (await begun).events;
    },
    result: async () => (await begun).events.result(),
  };
  return {
    events: events as unknown as Attempt["events"],
    wire: () => now().wire(),
    http: () => now().http(),
    refused: () => now().refused(),
    stoodBefore: () => now().stoodBefore(),
  };
}
