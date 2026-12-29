/**
 * A job that the harness offers because its person asks for the same work again and again (plan §11.5 G1). The yes to the change has put it
 * into the list of `cron`, and `cron task --offer NAME` makes a job of it. Its words, its time and its rights are in it. The folder, the model
 * and the checks are chosen here, on this computer, and they never give it more than it brings.
 */
import type { CronService, OfferedTask } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { type Given, textOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import type { Caps } from "./budget.ts";
import type { TaskWords } from "./job-words.ts";
import { projectAt } from "./project.ts";
import type { KnownModel } from "./provider.ts";

/** What an offer has fixed. Whoever wants something else of the job makes one of their own. */
const FIXED = ["mode", "scope", "tools", "deadline", "ready"] as const;

export async function offeredJob(
  calendar: CronService,
  given: Given,
  words: TaskWords,
): Promise<OfferedTask | null> {
  const wanted = textOf(given, "offer");
  if (wanted === undefined) return null;
  const twice = FIXED.find((name) => given.options[name] !== undefined);
  if (twice !== undefined || given.places.length > 1)
    throw new UsageError(words.offerIsFixed(twice === undefined ? "GOAL" : `--${twice}`));
  const offers = await calendar.offeredTasks();
  const offer = offers.get(wanted);
  if (offer !== undefined) return offer;
  throw new UsageError(words.noOffer(oneLine(wanted, 60), [...offers.keys()]));
}

/** The folder in which the person has worked on this project last. A folder that is another project by now is not it. */
export async function folderOf(
  system: Pick<KernelClient, "call">,
  offer: OfferedTask,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const { project_id } = offer;
  const { sessions } = await system.call("ledger.session_list", { project_id, limit: 100 });
  const folders = new Set(
    sessions.flatMap(({ repo_root }) => (repo_root === null ? [] : [repo_root])),
  );
  for (const folder of folders) {
    // intentionally ignored: a folder that is gone is passed over, and without any the person is asked for one
    const found = await projectAt(folder, env).catch(() => null);
    if (found?.ref.project_id === project_id) return folder;
  }
  return null;
}

/** What the runs of this work could not send away, its job does not send away either. */
export function mustFit(offer: OfferedTask, model: KnownModel, words: TaskWords): void {
  const { local_only, allowed_providers } = offer.privacy;
  if (model.isLocal) return;
  if (local_only || !allowed_providers.includes(model.provider.id))
    throw new UsageError(words.modelIsAway(model.name));
}

/** The lower one of each limit. */
export function lowerOf(offered: Caps, chosen: Caps): Caps {
  const names = Object.keys({ ...offered, ...chosen }) as (keyof Caps)[];
  return Object.fromEntries(
    names.map((name) => [name, Math.min(offered[name] ?? Infinity, chosen[name] ?? Infinity)]),
  );
}
