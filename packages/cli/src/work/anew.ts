/**
 * What makes a model read a whole conversation anew. Its provider keeps what it has read only for this model, and only as long as nothing in front
 * of it is another one (plan §7.3). The person hears of a change before the first request, because it costs.
 */
import type { KernelClient } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import type { Language } from "../history/language.ts";
import type { Job } from "./begin.ts";
import { heldIn, setupOfRun, storyOf } from "./story.ts";

type System = Pick<KernelClient, "call">;

const WORDS = {
  en: {
    model: (before: string, reads: string) => `another model than before (${before}): it ${reads}`,
    reads: (tokens: number) =>
      `reads the whole conversation anew${tokens === 0 ? "" : `, about ${tokens.toLocaleString("en-US")} tokens`}`,
  },
  el: {
    model: (before: string, reads: string) => `άλλο μοντέλο από πριν (${before}): ${reads}`,
    reads: (tokens: number) =>
      `διαβάζει ολόκληρη τη συνομιλία από την αρχή${tokens === 0 ? "" : `, περίπου ${tokens.toLocaleString("el-GR")} tokens`}`,
  },
} as const;

/**
 * A line for each such change since somebody worked in this conversation last. Nothing for the first task of a conversation, and nothing where
 * another model takes a task over by itself or several agents do it: that is said in words of its own.
 */
export async function readsAnew(
  system: System,
  { grant, after, model, team, route }: Pick<Job, "grant" | "after" | "model" | "team" | "route">,
  language: Language = "en",
): Promise<string[]> {
  if (team !== undefined || route?.from !== undefined) return [];
  const { run_id, session_id } = grant.run;
  const last = await lastRun(system, { run_id, session_id }, after);
  if (last === null) return [];
  const story = await storyOf(system, last);
  if (story.setup === null) return [];
  const { model: before } = story.setup;
  if (before === model) return [];
  const words = WORDS[language];
  const reads = words.reads(await heldIn(system, { run_id: last, session_id }, story));
  return [words.model(oneLine(before, 200), reads)];
}

/** The run in which a model worked last on the way to this place: the run itself, when somebody goes on with it. */
async function lastRun(
  system: System,
  { run_id, session_id }: { readonly run_id: string; readonly session_id: string },
  after: string | null,
): Promise<string | null> {
  if ((await setupOfRun(system, run_id)) !== null) return run_id;
  if (after === null) return null;
  const tree = await new SessionTrees(system).read(session_id);
  // What a command of the person has printed belongs to no run, and no model was asked for it.
  return tree.path(after).findLast((node) => node.run_id !== null)?.run_id ?? null;
}
