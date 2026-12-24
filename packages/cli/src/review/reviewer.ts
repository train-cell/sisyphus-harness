/** Who judges in the place of a person: commands (plan §6.2) and what no test says about a goal (§7.6). It is known before a run begins. */
import type { TaskContract } from "@harness/runtime";
import type { ModelsFile } from "../models/settings.ts";
import type { Caps } from "../work/budget.ts";
import type { FeatureFlag } from "../work/flags.ts";
import { chooseModel, meet, mustBeUsable } from "../work/provider.ts";
import type { Chosen } from "../work/route.ts";
import { reviewIsOn } from "./desk.ts";
import { asksForOpinion } from "./goal.ts";

/** Whether a model may have to judge in this task: about its commands, or about its end. */
export const needsJudge = (
  { mode, acceptance_checks }: Pick<TaskContract, "mode" | "acceptance_checks">,
  rows: readonly FeatureFlag[],
): boolean =>
  asksForOpinion({ acceptance_checks }) ||
  (reviewIsOn(rows) && (mode === "worktree" || mode === "accept_edits"));

export interface ReviewerWanted {
  readonly chosen: Chosen;
  readonly file: ModelsFile;
  /** Nothing of the task may leave this computer. */
  readonly localOnly: boolean;
  readonly caps: Caps;
  readonly note: (text: string) => void;
  readonly signal: AbortSignal;
}

/**
 * The run may send its words to the reviewer of the owner too. Without one, or when it may not be asked, `reviewer` is null and the model of
 * the run judges in a conversation of its own.
 */
export async function withReviewer(
  wanted: ReviewerWanted,
): Promise<{ readonly chosen: Chosen; readonly reviewer: string | null }> {
  const { chosen, file, localOnly, caps, note, signal } = wanted;
  const { routing } = file;
  const name = routing?.reviewer ?? null;
  if (routing === null || name === null || name === chosen.model.name)
    return { chosen, reviewer: null };
  const model = await meet(chooseModel(file, name), signal);
  mustBeUsable(model);
  if (!model.isLocal && (localOnly || routing.local_only)) {
    note(`${name} does not judge this, because the work stays on this computer`);
    return { chosen, reviewer: null };
  }
  for (const text of model.notes) note(text);
  if (model.info.price !== null && caps.max_cost_usd !== undefined)
    note(`${name} costs money: the whole task takes at most $${caps.max_cost_usd.toFixed(2)}`);
  const { local_only, allowed_providers } = chosen.privacy;
  const privacy = {
    local_only: local_only && model.isLocal,
    allowed_providers: [...new Set([...allowed_providers, model.provider.id])],
  };
  return { chosen: { ...chosen, privacy }, reviewer: name };
}
