/**
 * What makes a model read a whole conversation anew. Its provider keeps what it has read only for this model, and only as long as nothing in front
 * of it is another one (plan §7.3). The person hears of a change before the first request, because it costs.
 */
import type { ProjectSetup } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import type { Language } from "../history/language.ts";
import type { Job } from "./begin.ts";
import { heldIn, type RuleDigests, setupOfRun, storyOf } from "./story.ts";

type System = Pick<KernelClient, "call">;

/** The files with rules that go into every request, each as a digest. */
export const digestsOf = (
  own: Pick<ProjectSetup, "instructions">,
  project: Pick<ProjectSetup, "instructions">,
): RuleDigests => ({
  own: own.instructions.map(({ sha256 }) => sha256),
  project: Object.fromEntries(project.instructions.map(({ path, sha256 }) => [path, sha256])),
});

const WORDS = {
  en: {
    model: (before: string, reads: string) => `another model than before (${before}): it ${reads}`,
    rules: (files: string, reads: string | null) =>
      `the rules have changed since the last task of this conversation: ${files}. They count as they are now${reads === null ? "" : `, and the model ${reads}`}`,
    reads: (tokens: number) =>
      `reads the whole conversation anew${tokens === 0 ? "" : `, about ${tokens.toLocaleString("en-US")} tokens`}`,
    own: "your own for every project",
    isNew: "new",
    isGone: "gone",
  },
  el: {
    model: (before: string, reads: string) => `άλλο μοντέλο από πριν (${before}): ${reads}`,
    rules: (files: string, reads: string | null) =>
      `οι κανόνες άλλαξαν από την προηγούμενη εργασία αυτής της συνομιλίας: ${files}. Ισχύουν όπως είναι τώρα${reads === null ? "" : `, και το μοντέλο ${reads}`}`,
    reads: (tokens: number) =>
      `διαβάζει ολόκληρη τη συνομιλία από την αρχή${tokens === 0 ? "" : `, περίπου ${tokens.toLocaleString("el-GR")} tokens`}`,
    own: "οι δικοί σου για κάθε έργο",
    isNew: "νέο",
    isGone: "δεν υπάρχει πια",
  },
} as const;

/**
 * A line for each such change since somebody worked in this conversation last. Nothing for the first task of a conversation, and nothing where
 * another model takes a task over by itself or several agents do it: that is said in words of its own.
 */
export async function readsAnew(
  system: System,
  { grant, after, model, team, route }: Pick<Job, "grant" | "after" | "model" | "team" | "route">,
  now: RuleDigests,
  language: Language = "en",
): Promise<string[]> {
  if (team !== undefined || route?.from !== undefined) return [];
  const { run_id, session_id } = grant.run;
  const last = await lastRun(system, { run_id, session_id }, after);
  if (last === null) return [];
  const story = await storyOf(system, last);
  if (story.setup === null) return [];
  const { model: before, instructions_sha256: rules } = story.setup;
  const words = WORDS[language];
  const files = rules === undefined ? [] : changedIn(rules, now, words);
  const isOther = before !== model;
  if (!isOther && files.length === 0) return [];
  const reads = words.reads(await heldIn(system, { run_id: last, session_id }, story));
  return [
    ...(isOther ? [words.model(oneLine(before, 200), reads)] : []),
    // Another model has read nothing of it yet, whatever the rules say.
    ...(files.length === 0 ? [] : [words.rules(files.join(", "), isOther ? null : reads)]),
  ];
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

function changedIn(
  before: RuleDigests,
  now: RuleDigests,
  { own, isNew, isGone }: (typeof WORDS)[Language],
): string[] {
  const paths = [...new Set([...Object.keys(before.project), ...Object.keys(now.project)])];
  return [
    ...paths.toSorted().flatMap((path) => {
      const [was, is] = [before.project[path], now.project[path]];
      if (was === is) return [];
      const how = was === undefined ? ` (${isNew})` : is === undefined ? ` (${isGone})` : "";
      return [`${oneLine(path, 200)}${how}`];
    }),
    ...(before.own.join() === now.own.join() ? [] : [own]),
  ];
}
