/**
 * What was learned about how a model counts its tokens, and whether a run counts with it (plan H3, H6). The kernel has worked it out. Whether
 * the switch is on is decided as in a run: the word of the person for this model, then a measurement, then the row for every model.
 */
import { CONTEXT_FLAGS } from "@harness/context";
import type { KernelClient, TokenizerDrift } from "@harness/protocol";
import type { KernelDoor } from "../kernel.ts";
import { storedParts } from "../parts/in-use.ts";
import { everyMeasured, withSwitches } from "../parts/switches.ts";
import { type FeatureFlag, isOn, storedFlags } from "../work/flags.ts";
import type { ModelsFile } from "./settings.ts";

export const CALIBRATED = CONTEXT_FLAGS.calibrated_counts.flag_id;

export interface ModelTokens extends TokenizerDrift {
  /** As the person writes it. */
  readonly name: string;
}

/** The models of these providers, in their order. Before the first use of the app nothing was learned, and nothing is started for it. */
export async function tokensOf(
  { providers }: Pick<ModelsFile, "providers">,
  kernel: KernelDoor,
  note: (text: string) => void,
): Promise<readonly ModelTokens[]> {
  if (!kernel.hasHome || providers.length === 0) return [];
  const system = await kernel.system();
  const rows = await storedFlags(system);
  const measured = await everyMeasured(await storedParts(system, kernel.appHome, null), note);
  const found: ModelTokens[] = [];
  for (const { id: provider, models } of providers)
    for (const { id } of models) {
      const switches = measured.find(({ modelId }) => modelId === id);
      const own = switches === undefined ? rows : withSwitches(rows, id, switches);
      found.push(await tokensOfOne(system, provider, id, own));
    }
  return found;
}

async function tokensOfOne(
  system: Pick<KernelClient, "call">,
  provider_id: string,
  model_id: string,
  rows: readonly FeatureFlag[],
): Promise<ModelTokens> {
  const told = await system.call("tokenizer.calibrate_drift", { provider_id, model_id });
  const is_switched_on = isOn(CALIBRATED, model_id, rows);
  const isSwitch = told.why === null || told.why === "switched_off";
  return {
    ...told,
    name: `${provider_id}/${model_id}`,
    is_switched_on,
    in_use: told.is_ready && is_switched_on,
    // The kernel does not know what a measurement has switched on.
    why: isSwitch ? (is_switched_on ? null : "switched_off") : told.why,
  };
}
