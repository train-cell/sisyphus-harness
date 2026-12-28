/**
 * Prices and windows out of the public list of models.dev (`api.json`, its form as it was read on 2026-12-28). The person fetches it, and it is
 * the word of a stranger: only numbers are taken from it, only for models that are set up already, and nothing without a yes.
 */
import {
  isLoopback,
  type ModelSettings,
  type ModelsFile,
  type PriceSettings,
  type ProviderSettings,
} from "./settings.ts";

/** Its name for a provider that has another one here. */
const NAMES: Readonly<Record<string, string>> = { gemini: "google" };
/** Dollars for a million tokens. Whatever says more is no price. */
const MOST = 100_000;

type Fields = Readonly<Record<string, unknown>>;
export type PublicList = Readonly<
  Record<string, { readonly api: string | null; readonly models: Fields }>
>;

export interface PriceChange {
  /** `provider/model`. */
  readonly model: string;
  readonly from: ModelSettings;
  readonly to: ModelSettings;
  /** The price counts for requests above so many tokens, because the window of the model reaches them. */
  readonly above: number | null;
}

export interface PriceLook {
  readonly changes: readonly PriceChange[];
  /** What is left as it is although it is not on this computer, and why. */
  readonly left: readonly { readonly model: string; readonly why: string }[];
}

const fieldsOf = (value: unknown): Fields | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : null;

/** Null when the text has another form. */
export function publicListIn(text: string): PublicList | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // intentionally ignored: the caller says which form the file should have
    return null;
  }
  const all = fieldsOf(value);
  if (all === null) return null;
  const list: Record<string, PublicList[string]> = {};
  for (const [id, one] of Object.entries(all)) {
    const { api, models } = fieldsOf(one) ?? {};
    const found = fieldsOf(models);
    if (found === null) return null;
    list[id] = { api: typeof api === "string" ? api : null, models: found };
  }
  return list;
}

/** `day`: when the list was fetched, `YYYY-MM-DD`. */
export function lookAtPrices(file: ModelsFile, list: PublicList, day: string): PriceLook {
  const changes: PriceChange[] = [];
  const left: { model: string; why: string }[] = [];
  for (const provider of file.providers) {
    if (isLoopback(new URL(provider.base_url))) continue;
    const there = ofProvider(list, provider);
    for (const from of provider.models) {
      const model = `${provider.id}/${from.id}`;
      const entry =
        there !== null && Object.hasOwn(there, from.id) ? fieldsOf(there[from.id]) : null;
      if (entry === null) {
        left.push({ model, why: "it is not in the list" });
        continue;
      }
      const limit = fieldsOf(entry.limit) ?? {};
      const context_window = tokensOf(limit.context) ?? from.context_window;
      const max_output_tokens = tokensOf(limit.output) ?? from.max_output_tokens;
      const found = priceOf(fieldsOf(entry.cost), context_window ?? 0, day);
      if (typeof found === "string") {
        left.push({ model, why: found });
        continue;
      }
      const price = isSame(from.price, found.price) ? from.price : found.price;
      const to: ModelSettings = { ...from, context_window, max_output_tokens, price };
      const isOther =
        price !== from.price ||
        context_window !== from.context_window ||
        max_output_tokens !== from.max_output_tokens;
      if (isOther) changes.push({ model, from, to, above: found.above });
    }
  }
  return { changes, left };
}

function ofProvider(list: PublicList, { id, base_url }: ProviderSettings): Fields | null {
  const name = NAMES[id] ?? id;
  const plain = (address: string) => address.replace(/\/+$/u, "");
  // The address first: a name of the person can be the name of somebody else there.
  const byAddress = Object.values(list).find(
    ({ api }) => api !== null && plain(api) === plain(base_url),
  );
  if (byAddress !== undefined) return byAddress.models;
  const byName = Object.hasOwn(list, name) ? list[name] : undefined;
  // One that has an address there, and another one here, is not the same provider.
  return byName === undefined || byName.api !== null ? null : byName.models;
}

const tokensOf = (value: unknown): number | null =>
  Number.isInteger(value) && (value as number) > 0 ? (value as number) : null;

const isAmount = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= MOST;

type Priced = { readonly price: PriceSettings; readonly above: number | null };

/** The price, or why none is taken. */
function priceOf(cost: Fields | null, window: number, day: string): Priced | string {
  if (cost === null) return "the list has no price for it";
  let [taken, above]: [Fields, number | null] = [cost, null];
  for (const tier of Array.isArray(cost.tiers) ? cost.tiers.map(fieldsOf) : []) {
    const size = tokensOf(fieldsOf(tier?.tier)?.size);
    // A long request costs more, and one price stands in the file. Only with the higher one a limit of money holds.
    if (tier !== null && size !== null && size < window && size > (above ?? 0))
      [taken, above] = [tier, size];
  }
  const { input, output: written, cache_read = input, reasoning } = taken;
  // What a model thinks is counted as written. A few providers ask more for it, and one price stands in the file.
  const output = isAmount(written) && isAmount(reasoning) ? Math.max(written, reasoning) : written;
  if (!isAmount(input) || !isAmount(output) || !isAmount(cache_read))
    return "its price in the list is no price";
  if (input + output === 0)
    return "the list says that it costs nothing. If that is so, write it yourself with models add";
  return {
    price: {
      ...{ input_per_mtok: input, cached_input_per_mtok: cache_read, output_per_mtok: output },
      as_of: day,
    },
    above,
  };
}

const isSame = (one: PriceSettings | null, two: PriceSettings): boolean =>
  one !== null &&
  one.input_per_mtok === two.input_per_mtok &&
  one.cached_input_per_mtok === two.cached_input_per_mtok &&
  one.output_per_mtok === two.output_per_mtok;
