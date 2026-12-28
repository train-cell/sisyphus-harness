/** The model that a run may ask for advice (`routing.advisor` in `config/models.json`, plan §8.3). It is known before the run begins, because its provider gets words of the task. */
import { NotAvailable, UsageError } from "../errors.ts";
import type { ModelsFile } from "../models/settings.ts";
import type { Caps } from "../work/budget.ts";
import { chooseModel, type KnownModel, meet, mustBeUsable } from "../work/provider.ts";
import type { Chosen } from "../work/route.ts";

export interface AdvisorWanted {
  readonly chosen: Chosen;
  readonly file: ModelsFile;
  /** Nothing of the task may leave this computer. */
  readonly localOnly: boolean;
  readonly caps: Caps;
  readonly note: (text: string) => void;
  readonly signal: AbortSignal;
}

/** Without one, or when it may not be asked, the run works as always and has no tool for it. */
export async function withAdvisor(
  wanted: AdvisorWanted,
): Promise<{ readonly chosen: Chosen; readonly advisor: string | null }> {
  const { chosen, file, localOnly, caps, note } = wanted;
  const { routing } = file;
  const name = routing?.advisor ?? null;
  const none = { chosen, advisor: null };
  if (routing === null || name === null || name === chosen.model.name) return none;
  const model = await known(wanted, name);
  if (typeof model === "string") {
    note(`${name} gives no advice in this run: ${model}`);
    return none;
  }
  if (!model.isLocal && (localOnly || routing.local_only)) {
    note(`${name} gives no advice in this run, because the work stays on this computer`);
    return none;
  }
  for (const text of model.notes) note(text);
  if (model.info.price !== null && caps.max_cost_usd !== undefined)
    note(
      `the model may ask ${name} for advice. It costs money: the whole task takes at most $${caps.max_cost_usd.toFixed(2)}`,
    );
  const { local_only, allowed_providers } = chosen.privacy;
  const privacy = {
    local_only: local_only && model.isLocal,
    allowed_providers: [...new Set([...allowed_providers, model.provider.id])],
  };
  return { chosen: { ...chosen, privacy }, advisor: name };
}

/** Advice is something more, so a model whose price nobody knows stops no task. */
async function known(
  { file, signal }: Pick<AdvisorWanted, "file" | "signal">,
  name: string,
): Promise<KnownModel | string> {
  try {
    const model = await meet(chooseModel(file, name), signal);
    mustBeUsable(model);
    return model;
  } catch (error) {
    if (error instanceof NotAvailable || error instanceof UsageError) return error.message;
    throw error;
  }
}
