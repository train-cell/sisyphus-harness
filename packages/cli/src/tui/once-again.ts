/** `/rewind` and `/retry`: the files as they were before a task, and the same words once more (extras 3). */
import { SessionTrees } from "@harness/runtime";
import { readArguments } from "../arguments.ts";
import { rewind } from "../commands/rewind.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { firstOf } from "../runs.ts";
import type { Desk } from "./desk.ts";

/** Brings the files of the task on the screen back. Without `--yes` it names them and changes nothing. */
export async function rewindHere(desk: Desk, words: readonly string[]): Promise<void> {
  const { run_id } = await taskHere(desk);
  if (!(await broughtBack(desk, [run_id, ...words])))
    desk.say("nothing was changed yet. /rewind --yes brings these files back");
}

/** The same words from before the task on the screen. The first try stays in its own conversation, and the model does not hear of it. */
export async function retry(desk: Desk, words: readonly string[]): Promise<void> {
  const [word, ...more] = words;
  if (more.length > 0 || (word !== undefined && word !== "--yes" && word !== "--keep"))
    throw new UsageError(`/retry takes --yes or --keep, not "${words.join(" ")}"`);
  const first = await taskHere(desk);
  const { run_id, session_id, contract } = first;
  if (word !== "--keep" && !(await broughtBack(desk, [run_id, ...words])))
    return desk.say(
      "nothing was changed yet. /retry --yes brings these files back and sends the same words again, /retry --keep sends them with the files as they are",
    );
  const trees = new SessionTrees(await desk.kernel.system());
  const tree = await trees.read(session_id);
  const before = tree.nodes.find((node) => node.run_id === run_id)?.entry.parent_entry_id ?? null;
  if (before === null) await desk.leaveConversation();
  else await desk.goTo((await trees.fork(tree, before)).sessionId);
  desk.view.note(
    `once more from before that task. The first try stays: /session ${session_id.slice(0, 20)}`,
  );
  await desk.begin(contract.goal);
}

/** The run with which the newest task on the screen began, also when another model has taken it over. */
async function taskHere(desk: Desk) {
  if (desk.task !== null) throw new UsageError("a task works here. /stop ends it");
  const { runId } = desk.view;
  if (runId === null) throw new UsageError("there is no task on the screen yet");
  const system = await desk.kernel.system();
  return firstOf(system, await system.call("run.get", { run_id: runId }));
}

/** False when files would change and nobody has said yes. Their names stand on the screen then. */
async function broughtBack(desk: Desk, words: readonly string[]): Promise<boolean> {
  const given = readArguments(rewind, words);
  return desk.command(async (stop) => {
    const paper = desk.paper("human", stop);
    try {
      await rewind.run(paper.invocation(given));
      if (paper.text.trim() !== "") desk.view.page("rewind", paper.text);
      return true;
    } catch (error) {
      if (error instanceof PersonNeeded) return false;
      throw error;
    }
  });
}
