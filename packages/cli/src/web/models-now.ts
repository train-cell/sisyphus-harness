/**
 * The models that the owner has set up, as this computer sees them now (plan §14 "Hardware and model monitor", §15): what a server on this
 * computer has in memory, and the last call of each model of today. Only the servers that the owner has set up are asked, one question for
 * each address, and never a far one. Whoever asks at once shares one reading, and a reading serves for two seconds, as the plan says.
 */
import type { LastCall, ModelsNow, ProviderNow, RecordedNumbers } from "@harness/bff";
import type { MethodResults } from "@harness/protocol";
import { type LoadedOn, loadedOn } from "@harness/router";
import { findModel, readModels } from "../models/settings.ts";
import { memoryFor } from "../team/in-memory.ts";

/** The same answer serves for this long: a page that asks every two seconds, or five pages at once, gets one reading. */
const FRESH_MS = 2_000;
/** Each question has its own wait of a second. This bounds the whole of them, so that one reading never waits for long. */
const WHOLE_MS = 3_000;

/** The requests that this harness has under way, for each provider that has any. */
type Load = MethodResults["provider.now"]["providers"];

export interface ModelsNowSettings {
  readonly appHome: string;
  /** The numbers of the record, which hold the last call of each model of the day. Null while nobody could read them. */
  readonly recorded: () => Promise<RecordedNumbers | null>;
  /** What the kernel says about the requests that are under way. Null while no kernel answers. */
  readonly load: () => Promise<Load | null>;
  readonly now?: () => number;
}

export class ModelsNowReader {
  readonly #appHome: string;
  readonly #recorded: () => Promise<RecordedNumbers | null>;
  readonly #load: () => Promise<Load | null>;
  readonly #now: () => number;
  #last: ModelsNow | null = null;
  #readAt = Number.NEGATIVE_INFINITY;
  #reading: Promise<ModelsNow> | null = null;

  constructor({ appHome, recorded, load, now = Date.now }: ModelsNowSettings) {
    this.#appHome = appHome;
    this.#recorded = recorded;
    this.#load = load;
    this.#now = now;
  }

  /** The reading of the last two seconds, or a new one. Whoever asks while one is on its way shares it. */
  read(): Promise<ModelsNow> {
    if (this.#reading !== null) return this.#reading;
    if (this.#last !== null && Math.abs(this.#now() - this.#readAt) < FRESH_MS) {
      return Promise.resolve(this.#last);
    }
    this.#reading = this.#readNow().finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  async #readNow(): Promise<ModelsNow> {
    const at = this.#now();
    const [file, recorded, load] = await Promise.all([
      readModels(this.#appHome),
      this.#recorded(),
      this.#load(),
    ]);
    const calls = recorded?.last_calls ?? [];
    // One question for each address, also when two providers name the same server.
    const answers = new Map<string, Promise<LoadedOn>>();
    const providers = await Promise.all(
      file.providers.map(async (provider) => {
        const address = provider.base_url;
        if (!answers.has(address)) {
          const place = { provider: provider.id, baseUrl: address, modelId: "" };
          answers.set(address, loadedOn(place, AbortSignal.timeout(WHOLE_MS)));
        }
        const answer = await answers.get(address);
        const own = load?.find((one) => one.provider === provider.id);
        const requests =
          load === null ? null : { open: own?.open ?? 0, waiting: own?.waiting ?? 0 };
        return { ...providerNow(provider.id, provider.models, answer ?? null, calls), requests };
      }),
    );
    const chosen = file.default === null ? null : findModel(file.providers, file.default);
    const answer = chosen && (await answers.get(chosen.provider.base_url));
    const holds_background =
      chosen !== null && !!answer && memoryFor(chosen.model.id, answer).state === "other";
    this.#last = { read_at: at, holds_background, providers };
    this.#readAt = this.#now();
    return this.#last;
  }
}

function providerNow(
  provider_id: string,
  models: readonly { readonly id: string }[],
  answer: LoadedOn | null,
  calls: readonly LastCall[],
): Omit<ProviderNow, "requests"> {
  const server = answer?.state ?? "not_asked";
  return {
    provider_id,
    server: server === "no_answer" ? "does_not_answer" : server,
    loaded: answer?.state === "answers" ? answer.loaded : null,
    models: models.map(({ id }) => ({
      model_id: id,
      last_call:
        calls.find((call) => call.provider_id === provider_id && call.model_id === id) ?? null,
    })),
  };
}
