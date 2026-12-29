/**
 * What a fork from a turn has and lacks (plan H13 "fork"), read without changing anything: for the command `fork`, and for the page before
 * the button is pressed. The record says what was there at that turn, and the project says what is there now.
 */
import type { ForkPlace, Gap, Look } from "@harness/bff";
import type { KernelClient } from "@harness/protocol";
import { BEGIN, logOf, planRewind, type RunRecord, SessionTrees } from "@harness/runtime";
import { recordsFrom } from "../commands/rewind.ts";
import type { KernelDoor } from "../kernel.ts";
import { readModels } from "../models/settings.ts";
import { filesGap, othersGap } from "./forking.ts";
import { placeNow } from "./leave-copy.ts";
import { type FoundProject, projectAt } from "./project.ts";
import { type Story, storyOf } from "./story.ts";
import { contextOf, type Told } from "./turns.ts";

interface Here {
  readonly system: KernelClient;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly appHome: string;
}

/** The tools that can change a file. */
const CHANGING: ReadonlySet<string> = new Set(["edit", "write", "bash"]);

/** A turn of a conversation, found in the run that worked on it. */
export interface TurnOfRun {
  readonly told: Told;
  /** The number of the turn in this run. */
  readonly turn: number;
  readonly last: number;
}

/** Null: the conversation has kept nothing of such a turn. */
export async function turnAt(
  system: KernelClient,
  { session_id, turn }: ForkPlace,
): Promise<TurnOfRun | null> {
  const { nodes } = await new SessionTrees(system).read(session_id);
  const run_id = nodes.findLast(
    (node) => node.run_id !== null && node.entry.turn_index === turn,
  )?.run_id;
  if (run_id === undefined || run_id === null) return null;
  const run = await system.call("run.get", { run_id });
  const story = await storyOf(system, run_id);
  const own = turn - (story.follows?.turn ?? 0);
  const last = story.turns.at(-1)?.number;
  if (last === undefined || !story.turns.some(({ number }) => number === own)) return null;
  const told: Told = { run, story, routes: [], next_run_id: null, forked_from: null };
  return { told, turn: own, last };
}

/** What of that turn the fork does not have, by comparing what was kept with what is here now. */
export async function gapsOf(
  { system, env, appHome }: Here,
  told: Told,
  turn: number,
  last: number,
  copied: boolean,
): Promise<Gap[]> {
  const { run, story } = told;
  const root = await placeNow(system, run);
  // intentionally ignored: a project that cannot be found is said in the next line
  const now = await projectAt(root, env).catch(() => null);
  if (now === null) return [{ code: "folder_gone", root }];
  // The context before the next turn is the one after this turn.
  const then = await contextOf(system, told, Math.min(turn + 1, last));
  const model = story.setup?.model ?? null;
  const chosen = (await readModels(appHome)).default;
  return [
    ...filesGap(then, now, turn, last, copied),
    ...(model !== null && chosen !== null && model !== chosen
      ? [{ code: "model_differs", was: model, now: chosen } as const]
      : []),
    ...(partsOf(story) === null ? [{ code: "parts_not_kept" } as const] : []),
  ];
}

/** A run that was told to keep no copies has changed files, and its record has nothing of them. */
export async function notKeptGap(
  system: KernelClient,
  records: readonly RunRecord[],
): Promise<Gap[]> {
  for (const { runId, events } of records) {
    if (events.some(({ payload }) => (payload as { phase?: unknown }).phase === BEGIN)) continue;
    const { turns } = await storyOf(system, runId);
    const hasChanged = turns.some(({ calls }) =>
      calls.some(({ tool, ok }) => ok !== false && CHANGING.has(tool)),
    );
    if (hasChanged) return [{ code: "files_not_kept" }];
  }
  return [];
}

export async function lookAtFork(
  kernel: KernelDoor,
  env: Here["env"],
  at: ForkPlace,
): Promise<Look | null> {
  const system = await kernel.system();
  const found = await turnAt(system, at);
  if (found === null) return null;
  const { told, turn, last } = found;
  const here: Here = { system, env, appHome: kernel.appHome };
  const { story } = told;
  const then = await contextOf(system, told, Math.min(turn + 1, last));
  const words = await gapsOf(here, told, turn, last, false);
  // intentionally ignored: a project that cannot be found has no files, and the gaps say it
  const project = await projectAt(await placeNow(system, told.run), env).catch(() => null);
  return {
    words: { is_partial: words.length > 0, gaps: words },
    files: project === null ? null : await filesOf(kernel, here, found, project),
    pins: {
      commit: then?.commit ?? null,
      changed: then?.changed_files ?? null,
      model: story.setup?.model ?? null,
      tools: story.setup?.tools ?? null,
      parts: partsOf(story),
    },
  };
}

/** What the copy would have: the same plan that the fork carries out in it, read against the files of the project. */
async function filesOf(
  kernel: KernelDoor,
  here: Here,
  { told, turn, last }: TurnOfRun,
  { ref, changed }: FoundProject,
): Promise<NonNullable<Look["files"]>> {
  const { run_id: run, session_id: session } = told.run;
  const { root } = ref;
  // What was done stands under the folder in which it was done, also when that was a copy that is gone.
  const own = { session, root: told.run.contract.project.root };
  const records = await recordsFrom(await kernel.owner(), here.system, own);
  const [first] = records;
  const paths = first === undefined ? [] : logOf(records, { session, run: first.runId }).paths;
  const plan = await planRewind(root, records, { session, run, turn: turn + 1 });
  const gaps = [
    ...(await gapsOf(here, told, turn, last, true)),
    ...(await notKeptGap(here.system, records)),
    ...othersGap(changed.filter((path) => !paths.includes(path))),
  ];
  const left = [...plan.kept, ...plan.unknown];
  return { is_partial: gaps.length + left.length > 0, gaps, back: plan.actions.length, left };
}

const partsOf = ({ setup }: Story): Look["pins"]["parts"] =>
  setup?.parts === undefined ? null : setup.parts.map(({ id, sha256 }) => ({ id, sha256 }));
