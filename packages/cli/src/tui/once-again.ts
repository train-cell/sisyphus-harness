/** `/rewind` and `/retry`: the files as they were before a task, and the same words once more (extras 3). */
import { SessionTrees } from "@harness/runtime";
import { readArguments } from "../arguments.ts";
import { earlierChange, NOTHING, rewind } from "../commands/rewind.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { firstOf, shortId } from "../runs.ts";
import { fit } from "../show/look.ts";
import { everySignInALine } from "../show/signs.ts";
import { carryAim, readAim } from "../work/aim.ts";
import { carryStyle, chosenStyle } from "../work/style.ts";
import type { Desk } from "./desk.ts";

/**
 * Brings the files of the task on the screen back, or of the run that is named. Without `--yes` it names them and changes nothing.
 * When the task on the screen changed no file, the newest earlier one that did is named: a question after a change hides the change otherwise.
 */
export async function rewindHere(desk: Desk, words: readonly string[]): Promise<void> {
  if (desk.task !== null) throw new UsageError(WORKS);
  const isNamed = words[0] !== undefined && !words[0].startsWith("-");
  const run_id = isNamed ? null : (await taskHere(desk)).run_id;
  const said = await broughtBack(desk, run_id === null ? words : [run_id, ...words]);
  if (said === null)
    return desk.say(
      `nothing was changed yet. /rewind ${[...words, "--yes"].join(" ")} brings these files back`,
    );
  if (run_id === null || !said.startsWith(NOTHING)) return;
  const [owner, system] = [await desk.kernel.owner(), await desk.kernel.system()];
  const earlier = await earlierChange(owner, system, run_id);
  if (earlier === null) return;
  desk.say(
    `the task on the screen changed no file that can come back. An earlier one did: "${fit(everySignInALine(earlier.goal), 60)}". /rewind ${shortId(earlier)} names its files`,
  );
}

/** The same words from before the task on the screen. The first try stays in its own conversation, and the model does not hear of it. */
export async function retry(desk: Desk, words: readonly string[]): Promise<void> {
  const [word, ...more] = words;
  if (more.length > 0 || (word !== undefined && word !== "--yes" && word !== "--keep"))
    throw new UsageError(`/retry takes --yes or --keep, not "${words.join(" ")}"`);
  const first = await taskHere(desk);
  const { run_id, session_id, contract } = first;
  const { appHome } = desk.kernel;
  const aim = await readAim(appHome, session_id);
  const style = await chosenStyle(appHome, session_id);
  const said = word === "--keep" ? "" : await broughtBack(desk, [run_id, ...words]);
  if (said === null)
    return desk.say(
      "nothing was changed yet. /retry --yes brings these files back and sends the same words again, /retry --keep sends them with the files as they are",
    );
  const trees = new SessionTrees(await desk.kernel.system());
  const tree = await trees.read(session_id);
  const before = tree.nodes.find((node) => node.run_id === run_id)?.entry.parent_entry_id ?? null;
  if (before === null) {
    await desk.leaveConversation();
    // Its first task begins the other conversation, and the goal with it.
    desk.choices.aim = aim?.text ?? desk.choices.aim;
    if (style.isOwn) desk.choices.style = style.name;
  } else {
    const { sessionId } = await trees.fork(tree, before);
    await carryAim(appHome, session_id, sessionId);
    await carryStyle(appHome, session_id, sessionId);
    await desk.goTo(sessionId);
  }
  desk.view.note(
    `once more from before that task. The first try stays: /session ${session_id.slice(0, 20)}`,
  );
  // The page went with the old conversation, and it names what stays because the person has changed it.
  if (said !== "" && said !== NOTHING) desk.view.page("rewind", said);
  await desk.begin(contract.goal);
}

const WORKS = "a task works here. /stop ends it";

/** The run with which the newest task on the screen began, also when another model has taken it over. */
async function taskHere(desk: Desk) {
  if (desk.task !== null) throw new UsageError(WORKS);
  const { runId } = desk.view;
  if (runId === null) throw new UsageError("there is no task on the screen yet");
  const system = await desk.kernel.system();
  return firstOf(system, await system.call("run.get", { run_id: runId }));
}

/** What the command has said, or null when files would change and nobody has said yes. Their names stand on the screen then. */
async function broughtBack(desk: Desk, words: readonly string[]): Promise<string | null> {
  const given = readArguments(rewind, words);
  return desk.command(async (stop) => {
    const paper = desk.paper("human", stop);
    try {
      await rewind.run(paper.invocation(given));
      if (paper.text.trim() !== "") desk.view.page("rewind", paper.text);
      return paper.text.trim();
    } catch (error) {
      if (error instanceof PersonNeeded) return null;
      throw error;
    }
  });
}
