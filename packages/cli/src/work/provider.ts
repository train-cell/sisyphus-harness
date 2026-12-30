/**
 * The model of a run, from `config/models.json`. It is the one that the person has chosen, and nothing changes it on the way: when it
 * cannot be used, the run does not begin (plan §1.4, D21).
 */
import { BRAND, type ContractTypes, type KernelClient } from "@harness/protocol";
import { type ModelFacts, readFacts } from "@harness/router";
import {
  type AdapterOptions,
  anthropicCompatible,
  kernelBegun,
  kernelCarrier,
  kernelScale,
  type ModelInfo,
  openAiCompatible,
  openAiResponses,
  type ProviderAdapter,
  ProviderKeys,
  type RunGrant,
} from "@harness/runtime";
import { Interrupted, NoModel, NotAvailable, UsageError } from "../errors.ts";
import {
  findModel,
  isLoopback,
  keysOf,
  MODELS_FILE,
  type ModelSettings,
  type ModelsFile,
  namedIn,
  type ProviderSettings,
} from "../models/settings.ts";
import { count } from "../show/look.ts";

/** What a model gets of which nobody has said how much it can read. Most local servers cut a longer request without a word. */
const CAREFUL_WINDOW = 32_768;
const CAREFUL_OUTPUT = 4_096;
/** Requests ask for the short cache, and Anthropic takes a quarter more for what goes into it. A provider that takes nothing reports none. */
const CACHE_WRITE = 1.25;

export interface ChosenModel {
  /** `provider/model`, as the person writes it. */
  readonly name: string;
  readonly provider: ProviderSettings;
  readonly info: ModelInfo;
  /** It works on this computer, so nothing leaves it. */
  readonly isLocal: boolean;
  readonly privacy: ContractTypes["PrivacyRule"];
  /** What the person should know before the run. */
  readonly notes: readonly string[];
  /** What the owner could say about it once. A conversation that goes on has said it already. */
  readonly hint: string | null;
}

export function chooseModel(file: ModelsFile, wanted: string | undefined): ChosenModel {
  // A second name of a model is the model itself: the run keeps the name of the model, not the alias.
  const name = wanted === undefined ? file.default : namedIn(file, wanted);
  if (name === null) {
    throw new NoModel(
      "no model is chosen yet. See which ones answer here with: models find, and choose one with: models use PROVIDER/MODEL",
    );
  }
  const found = findModel(file.providers, name);
  if (found === null) {
    const known = file.providers.flatMap(({ id, models }) =>
      models.map((one) => `${id}/${one.id}`),
    );
    const list = known.length === 0 ? "none is set up" : `there are: ${known.join(", ")}`;
    throw new UsageError(`there is no model "${name}", and ${list}`);
  }
  return modelOf(found, name, null);
}

export interface KnownModel extends ChosenModel {
  readonly facts: ModelFacts;
}

/**
 * Asks the server of the model who it is and how much it reads at once. A server can give a model a smaller window than the owner has
 * written down, and it can hand the words on to another computer. Both hold here.
 */
export async function meet(model: ChosenModel, signal: AbortSignal): Promise<KnownModel> {
  const { provider, info, name } = model;
  const settings = provider.models.find(({ id }) => id === info.id);
  if (settings === undefined) throw new TypeError(`${name} is not one of its provider`);
  const place = { provider: provider.id, baseUrl: provider.base_url, modelId: info.id };
  const facts = await readFacts(place, signal).catch((error: unknown) => {
    // Whoever stops while the server is asked has begun nothing.
    throw signal.aborted ? new Interrupted("nothing was begun") : error;
  });
  return { ...modelOf({ provider, model: settings }, name, facts), facts };
}

function modelOf(
  { provider, model }: { provider: ProviderSettings; model: ModelSettings },
  name: string,
  facts: ModelFacts | null,
): ChosenModel {
  const { host } = new URL(provider.base_url);
  const place = isLoopback(new URL(provider.base_url)) ? (facts?.sent_to ?? null) : host;
  const isLocal = place === null;
  const said = model.context_window;
  const real = facts?.context_window ?? null;
  const window = Math.min(said ?? real ?? CAREFUL_WINDOW, real ?? Number.POSITIVE_INFINITY);
  const notes: string[] = [];
  const hint =
    said === null && real === null
      ? `nobody has said how much ${name} can read at once, so it gets ${count(window, "token")}. Whoever knows it says it once: ${BRAND.command} models add ${provider.id} ${model.id} --window N`
      : null;
  if (said !== null && window < said)
    notes.push(`the server gives ${name} ${window} tokens and not ${said}, so it gets ${window}`);
  if (!isLocal)
    notes.push(`${name} is not on this computer: what the run reads is sent to ${place}`);
  if (isLoopback(new URL(provider.base_url)) && !isLocal && model.price === null)
    notes.push(`no price is known for ${name}, so its cost cannot be limited, only its tokens`);
  const privacy = { local_only: isLocal, allowed_providers: [provider.id] };
  return { name, provider, info: infoOf(model, window), isLocal, privacy, notes, hint };
}

function infoOf(model: ModelSettings, contextWindow: number): ModelInfo {
  const { price, efforts, most_tokens_per_picture: picture } = model;
  return {
    id: model.id,
    contextWindow,
    ...(picture === null ? {} : { mostTokensPerPicture: picture }),
    ...(efforts === null ? {} : { efforts }),
    maxOutputTokens: Math.min(
      model.max_output_tokens ?? CAREFUL_OUTPUT,
      Math.floor(contextWindow / 2),
    ),
    price:
      price === null
        ? null
        : {
            inputPerMtok: price.input_per_mtok,
            cachedInputPerMtok: price.cached_input_per_mtok,
            cacheWritePerMtok: price.input_per_mtok * CACHE_WRITE,
            outputPerMtok: price.output_per_mtok,
            asOf: price.as_of,
          },
  };
}

type Asked = Pick<KernelClient, "call">;

/** What is said before a run of whose keys nobody has stored one, so that every request is refused. */
export async function keyMissing(model: ChosenModel, system: Asked): Promise<string | null> {
  const { provider, name } = model;
  const missing = await missingKeys(provider, system);
  if (missing.length === 0 || missing.length < keysOf(provider).length) return null;
  const none =
    missing.length === 1
      ? `the key of ${name} is not stored yet`
      : `none of the ${missing.length} keys of ${name} is stored yet`;
  return `${none}, so nobody will answer: ${howToSet(missing)}`;
}

/** What is said before a run of its keys. Without some of several ones it works, and passes these over. */
export async function keysNote(model: ChosenModel, system: Asked): Promise<string | null> {
  const none = await keyMissing(model, system);
  if (none !== null) return none;
  const missing = await missingKeys(model.provider, system);
  return missing.length === 0 ? null : passedOver(model.provider, missing);
}

export function passedOver({ id }: ProviderSettings, missing: readonly string[]): string {
  const are = missing.length === 1 ? "is not stored yet and is" : "are not stored yet and are";
  return `${count(missing.length, "key")} of ${id} ${are} passed over: ${howToSet(missing)}`;
}

/** The names of its keys that nobody has stored. */
export async function missingKeys(
  provider: ProviderSettings,
  system: Asked,
): Promise<readonly string[]> {
  const missing: string[] = [];
  for (const name of keysOf(provider))
    if (!(await system.call("trust.secret_status", { name })).is_set) missing.push(name);
  return missing;
}

export const howToSet = (names: readonly string[]): string =>
  names.map((name) => `${BRAND.command} key set ${name}`).join(", ");

/** Refuses a model that cannot be asked, before a run begins with it. */
export function mustBeUsable({ name, provider, info }: ChosenModel): void {
  if (!isLoopback(new URL(provider.base_url)) && info.price === null)
    throw new NotAvailable(
      `nobody has said what ${name} costs, so no limit could hold. Write its price into ${MODELS_FILE}`,
    );
}

/**
 * How a run asks its model. A server on this computer without a key is asked directly. Everything else goes through the kernel: it
 * keeps the key and the limits, and this process never sees them. What went out directly is shown to the kernel, which learns from it how
 * the model counts.
 */
export function adapterOf(
  { provider, info }: ChosenModel,
  run: { readonly appHome: string; readonly grant: RunGrant },
): ProviderAdapter {
  const isDirect = provider.secret === null && isLoopback(new URL(provider.base_url));
  const way = { ...run, providerId: provider.id };
  const { keys } = provider;
  return adapterFor(
    provider,
    info,
    isDirect
      ? { onSent: kernelScale({ ...way, modelId: info.id }), onBegun: kernelBegun(way) }
      : {
          carrier: kernelCarrier(way),
          ...(keys === undefined ? {} : { keys: new ProviderKeys(keys) }),
        },
  );
}

/** For a server on this computer that wants no key, outside of a run. */
export function directAdapterOf(provider: ProviderSettings, info: ModelInfo): ProviderAdapter {
  if (provider.secret !== null || !isLoopback(new URL(provider.base_url)))
    throw new TypeError(`${provider.id} is asked by the kernel alone`);
  return adapterFor(provider, info, {});
}

function adapterFor(
  { id, base_url: baseUrl, dialect }: ProviderSettings,
  info: ModelInfo,
  way: Pick<AdapterOptions, "carrier" | "keys" | "onSent" | "onBegun">,
): ProviderAdapter {
  const options = {
    ...{ id, baseUrl, models: [info] },
    ...way,
  };
  if (dialect === "openai-responses") return openAiResponses(options);
  return dialect === "openai" ? openAiCompatible(options) : anthropicCompatible(options);
}
