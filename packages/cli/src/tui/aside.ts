/** `/aside`: a question beside the task (extras 3). It reads the conversation as it is now, has no tool, and leaves nothing in it. */
import { randomUUID } from "node:crypto";
import { ASIDE, SessionTrees } from "@harness/runtime";
import { readArguments } from "../arguments.ts";
import { run } from "../commands/run.ts";
import { UsageError } from "../errors.ts";
import type { Desk } from "./desk.ts";
import type { Paper } from "./paper.ts";

interface Answered {
  readonly answer?: string;
  readonly state_reason?: string | null;
}

export async function aside(desk: Desk, words: string): Promise<void> {
  if (words === "") throw new UsageError("/aside WORDS asks something beside the task");
  await askBeside(desk, words, { title: `aside: ${words}` });
}

/** The words that `/recap` asks: the same beside-question, with a fixed question and a shorter answer. */
export const RECAP_WORDS =
  "Recap in at most 10 lines what has happened in this conversation so far: what was asked, what was done, and what is still open. Answer in the language in which the person writes here. Change nothing.";
const RECAP_LINES = 10;

/** `/recap`: the answer is cut to its first ten lines. The words ask for ten, and the cut keeps the page short if they are not heeded. */
export async function recap(desk: Desk): Promise<void> {
  await askBeside(desk, RECAP_WORDS, { title: "recap", lines: RECAP_LINES });
}

/** Asks beside the conversation, and gives what the run has written on the paper. The command that asked says how it ends early. */
export async function answerBeside(desk: Desk, words: string, paper: Paper): Promise<Answered> {
  const { sessionId } = desk;
  if (sessionId === null) throw new UsageError("there is no conversation yet to ask about");
  const system = await desk.kernel.system();
  const { last } = await new SessionTrees(system).read(sessionId);
  if (last === null) throw new UsageError("there is no conversation yet to ask about");
  // A conversation that nobody lists. Its run has a record like every other one, so its cost is counted.
  const { session_id } = await system.call("ledger.fork_session", {
    source_id: sessionId,
    at_turn: last.entry.turn_index,
    at_entry: last.entry.entry_id,
    new_id: `${ASIDE}${randomUUID().replaceAll("-", "")}`,
  });
  const place = ["--session", session_id, "--mode", "plan", "--tools", "none"];
  const given = readArguments(run, [...place, "--no-check", "--", words]);
  await run.run(paper.invocation(given));
  return JSON.parse(paper.text) as Answered;
}

async function askBeside(
  desk: Desk,
  words: string,
  { title, lines }: { readonly title: string; readonly lines?: number },
): Promise<void> {
  // Without a conversation there is nothing to stop.
  if (desk.sessionId === null) throw new UsageError("there is no conversation yet to ask about");
  await desk.command(async (stop) => {
    // Who answers, and with which limits, is said for a task. Here it would stand between the lines of the task.
    const paper = desk.paper("json", stop, "warn");
    const { answer = "", state_reason } = await answerBeside(desk, words, paper);
    if (answer.trim() !== "") {
      const kept = lines === undefined ? answer : answer.split("\n").slice(0, lines).join("\n");
      return desk.view.page(title, kept);
    }
    desk.say(`there is no answer${state_reason == null ? "" : ` (${state_reason})`}`);
  });
}
