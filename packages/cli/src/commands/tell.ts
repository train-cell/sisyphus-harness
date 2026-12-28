/** `tell SESSION WORDS`: words for a task that works, from another terminal (plan §7.6). It is the same as typing them where the task is shown. */
import { BRAND, type KernelClient, type RunSummary } from "@harness/protocol";
import { MAX_MESSAGE_CHARS, SessionMessages } from "@harness/runtime";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { readAll } from "../io.ts";
import { idIn } from "../names.ts";
import { isNoTask, shortId } from "../runs.ts";
import { choiceOf, openAsk } from "../show/asked.ts";
import { hung } from "../show/look.ts";
import { sessionNamed } from "../show/talk.ts";
import { refuseJobTalk } from "../work/begin.ts";
import { spelledIn } from "../work/named.ts";
import { storyOf } from "../work/story.ts";

/** A letter of Greek has two bytes and a rare sign four. */
const MOST_BYTES = 4 * MAX_MESSAGE_CHARS;
/** The run has let go of its program and goes on only when a person goes on with it. */
const WAITS: ReadonlySet<string> = new Set(["waiting_input", "waiting_approval", "paused"]);

export const tell: Command = {
  name: "tell",
  places: ["SESSION", "WORDS..."],
  options: {},
  summary: "words for a task that works, from another terminal",
  help: `SESSION is the beginning of the ID of a conversation, its name, or "last". The model reads WORDS after the call that is at work now, as if you
had typed them where the task is shown. With - they come from a pipe.
/NAME stands for a text of the project or your own, and @FILE for a file, as in the line of the screen.

<<<<<<< HEAD
When the model has asked you something, WORDS are the answer, and the number of a choice means that choice. They are words and no more: they allow
nothing, and no question of the rules is answered by them (approve, deny). When nobody works in the conversation, or several agents do its
task, nothing is sent, and you read how to go on.`,
=======
When the model has asked you something, WORDS are the answer, and the number of a choice means that choice. They are words and no more: they allow nothing, and no question of the rules is answered by them (approve, deny). When nobody works in the
conversation, or several agents do its task, nothing is sent, and you read how to go on.`,
>>>>>>> build/next-10
  async run(invocation) {
    const { given, kernel, output, look } = invocation;
    const [typed = "", ...places] = given.places;
    const text = await wordsOf(invocation, places);
    if (!kernel.hasHome) throw new UsageError("there is no conversation yet");
    const system = await kernel.system();
    const session_id = await sessionNamed(system, await idIn(kernel.appHome, typed));
    refuseJobTalk(await system.call("ledger.session_get", { session_id }));
    const { run_id } = await workingIn(system, session_id);
    const { contract } = await system.call("run.get", { run_id });
    if ((await storyOf(system, run_id)).way !== null)
      throw new UsageError(
        `several agents do this task, and none of them reads words that come while it works. Wait for its end, or stop it: ${BRAND.command} cancel ${shortId({ run_id })}`,
      );
    // The same as the line of the screen does: `/name` and `@file` are spelled out.
    const { goal, from } = await spelledIn(text, contract.project.root, kernel.appHome);
    const said = from === null ? text : goal.slice(text.length).trim();
    // A number means a choice only while a question with choices stands there.
    const open = await openAsk(system, run_id);
    const words = open === null ? said : choiceOf(open, said);
    const message_id = await sendTo(system, { session_id, run_id }, words);
    output.result({ session_id, run_id, message_id }, () =>
      hung(
        `${look.good("✓")} ${shortId({ run_id })} reads this after the call that is at work now. See it with: ${BRAND.command} watch ${shortId({ run_id })}`,
        look.width,
      ),
    );
    return EXIT.success;
  },
};

/** The ID of the message. What a run has left unread would wait for a later task that nobody may want, so it is taken back. */
export async function sendTo(
  system: Pick<KernelClient, "call">,
  { session_id, run_id }: Pick<RunSummary, "session_id" | "run_id">,
  words: string,
): Promise<string> {
  const messages = new SessionMessages(system, session_id);
  const { id, kind } = await messages.steer(run_id, words);
  if (kind === "queue" && (await messages.withdraw(id)))
    throw new UsageError(`the task had ended before it could read this. ${wayOn(session_id)}`);
  return id;
}

const wayOn = (session_id: string): string =>
  `Go on with the conversation: ${BRAND.command} run --session ${session_id} "WORDS"`;

async function wordsOf({ io }: Invocation, places: readonly string[]): Promise<string> {
  const isPiped = places.length === 1 && places[0] === "-";
  if (isPiped && io.stdin.isTTY === true)
    throw new UsageError("- reads the words from a pipe or a file, and here is a keyboard");
  const read = isPiped ? await readAll(io, MOST_BYTES) : Buffer.from(places.join(" "));
  const text = read?.toString("utf8").toWellFormed().trim();
  if (text === "") throw new UsageError("say what the task is to hear: tell SESSION WORDS");
  if (text === undefined || text.length > MAX_MESSAGE_CHARS)
    throw new UsageError(
      `a message has at most ${MAX_MESSAGE_CHARS} letters. Put the rest into a file of the project and name it`,
    );
  return text;
}

/** The run that a person would see at work in this conversation: not its helpers, and no command of a person. */
async function workingIn(
  system: Pick<KernelClient, "call">,
  session_id: string,
): Promise<RunSummary> {
  const { runs } = await system.call("run.list", { session_id, open: true });
  const own = new Set(runs.map(({ run_id }) => run_id));
  const tasks = runs.filter(
    (run) => !isNoTask(run) && !(run.parent_run_id !== null && own.has(run.parent_run_id)),
  );
  const works = tasks.find(({ state, is_lost }) => !is_lost && !WAITS.has(state));
  if (works !== undefined) return works;
  const [open] = tasks;
  if (open === undefined)
    throw new UsageError(`nothing works in this conversation now. ${wayOn(session_id)}`);
  const id = shortId(open);
  throw new UsageError(
    `nobody works in this conversation now, and its task has not ended. Go on with it first: ${BRAND.command} resume ${id}`,
  );
}
