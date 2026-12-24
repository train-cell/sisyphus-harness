/**
 * The model of a run, from `config/models.json`. It is the one that the person has chosen, and nothing changes it on the way: when it
 * cannot be used, the run does not begin (plan §1.4, D21).
 */
import type { ContractTypes } from "@harness/protocol";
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
  /** It answers on this computer, so nothing leaves it. */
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
  const { provider, model } = found;
  const isLocal = isLoopback(new URL(provider.base_url));
  return {
    name,
    provider,
    info: infoOf(model),
    isLocal,
    privacy: { local_only: isLocal, allowed_providers: [provider.id] },
    notes: [
      ...(model.context_window === null
        ? [`nobody has said how much ${name} can read at once, so it gets ${CAREFUL_WINDOW} tokens`]
        : []),
      ...(isLocal
        ? []
        : [
            `${name} is not on this computer: what the run reads is sent to ${new URL(provider.base_url).host}`,
          ]),
      ...(!isLocal && model.price === null
        ? [`no price is known for ${name}, so its cost cannot be limited, only its tokens`]
        : []),
    ],
  };
}

function infoOf(model: ModelSettings): ModelInfo {
  const contextWindow = model.context_window ?? CAREFUL_WINDOW;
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
