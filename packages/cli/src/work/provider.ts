/**
 * The model of a run, from `config/models.json`. It is the one that the person has chosen, and nothing changes it on the way: when it
 * cannot be used, the run does not begin (plan §1.4, D21).
 */
import type { ContractTypes } from "@harness/protocol";
import { type ModelFacts, readFacts } from "@harness/router";
import {
  anthropicCompatible,
  type ModelInfo,
  openAiCompatible,
  type ProviderAdapter,
} from "@harness/runtime";
import { NotAvailable, UsageError } from "../errors.ts";
import {
  findModel,
  isLoopback,
  type ModelSettings,
  type ModelsFile,
  type ProviderSettings,
} from "../models/settings.ts";

/** What a model gets of which nobody has said how much it can read. Most local servers cut a longer request without a word. */
const CAREFUL_WINDOW = 32_768;
const CAREFUL_OUTPUT = 4_096;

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
}

export function chooseModel(file: ModelsFile, wanted: string | undefined): ChosenModel {
  const name = wanted ?? file.default;
  if (name === null) {
    throw new UsageError(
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
  const facts = await readFacts(place, signal);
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
  if (said === null && real === null)
    notes.push(`nobody has said how much ${name} can read at once, so it gets ${window} tokens`);
  if (said !== null && window < said)
    notes.push(`the server gives ${name} ${window} tokens and not ${said}, so it gets ${window}`);
  if (!isLocal)
    notes.push(`${name} is not on this computer: what the run reads is sent to ${place}`);
  if (!isLocal && model.price === null)
    notes.push(`no price is known for ${name}, so its cost cannot be limited, only its tokens`);
  const privacy = { local_only: isLocal, allowed_providers: [provider.id] };
  return { name, provider, info: infoOf(model, window), isLocal, privacy, notes };
}

function infoOf(model: ModelSettings, contextWindow: number): ModelInfo {
  const { price } = model;
  return {
    id: model.id,
    contextWindow,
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
            outputPerMtok: price.output_per_mtok,
            asOf: price.as_of,
          },
  };
}

export function adapterOf({ provider, info }: ChosenModel): ProviderAdapter {
  if (provider.secret !== null) {
    // The key stays in the kernel. A request with it goes through the broker there, never through this process.
    throw new NotAvailable(
      `${provider.id} needs the key "${provider.secret}", and requests with a key are not connected in this build`,
    );
  }
  const options = { id: provider.id, baseUrl: provider.base_url, models: [info] };
  return provider.dialect === "openai" ? openAiCompatible(options) : anthropicCompatible(options);
}
