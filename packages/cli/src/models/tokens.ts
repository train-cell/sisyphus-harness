/** What was learned about how a model counts its tokens, and whether a run counts with it (plan H3, H6). The kernel has worked it out. */
import type { TokenizerDrift } from "@harness/protocol";
import type { KernelDoor } from "../kernel.ts";
import type { ModelsFile } from "./settings.ts";

export interface ModelTokens extends TokenizerDrift {
  /** As the person writes it. */
  readonly name: string;
}

/** The models of these providers, in their order. Before the first use of the app nothing was learned, and nothing is started for it. */
export async function tokensOf(
  { providers }: Pick<ModelsFile, "providers">,
  kernel: KernelDoor,
): Promise<readonly ModelTokens[]> {
  if (!kernel.hasHome || providers.length === 0) return [];
  const system = await kernel.system();
  const found: ModelTokens[] = [];
  for (const { id: provider_id, models } of providers)
    for (const { id: model_id } of models) {
      const told = await system.call("tokenizer.calibrate_drift", { provider_id, model_id });
      found.push({ ...told, name: `${provider_id}/${model_id}` });
    }
  return found;
}
