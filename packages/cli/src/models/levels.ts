/** What each model may change in this harness (plan Appendix J3). The kernel says it, for exactly the version that its server has now. */
import type { KernelClient, ModelLevel } from "@harness/protocol";
import { type ModelFacts, readFacts } from "@harness/router";
import type { KernelDoor } from "../kernel.ts";
import type { ModelsFile, ProviderSettings } from "./settings.ts";

export const levelOf = (
  system: Pick<KernelClient, "call">,
  { provider, model_id, version, quantization }: ModelFacts,
): Promise<ModelLevel> =>
  system.call("ability.level", { provider_id: provider, model_id, version, quantization });

/**
 * The level of each model that is set up, by its name. Servers of this computer are asked for the version of their models, and nobody
 * else is. Before the first use of the app nothing is known, and then nothing is started for this either.
 */
export async function levelsOf(
  { providers }: ModelsFile,
  kernel: KernelDoor,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, ModelLevel>> {
  if (!kernel.hasHome || providers.length === 0) return new Map();
  const system = await kernel.system();
  const one = async (provider: ProviderSettings, modelId: string) => {
    const place = { provider: provider.id, baseUrl: provider.base_url, modelId };
    const level = await levelOf(system, await readFacts(place, signal));
    return [`${provider.id}/${modelId}`, level] as const;
  };
  const all = providers.flatMap((provider) => provider.models.map(({ id }) => one(provider, id)));
  return new Map(await Promise.all(all));
}
