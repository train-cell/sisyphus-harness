/** `/aside`: a question beside the task (extras 3). It reads the conversation as it is now, has no tool, and leaves nothing in it. */
import { randomUUID } from "node:crypto";
import { ASIDE, SessionTrees } from "@harness/runtime";
import { readArguments } from "../arguments.ts";
import { run } from "../commands/run.ts";
import { UsageError } from "../errors.ts";
import type { Desk } from "./desk.ts";

interface Answered {
  readonly answer?: string;
  readonly state_reason?: string | null;
}

export async function aside(desk: Desk, words: string): Promise<void> {
  if (words === "") throw new UsageError("/aside WORDS asks something beside the task");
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
  await desk.command(async (stop) => {
    // Who answers, and with which limits, is said for a task. Here it would stand between the lines of the task.
    const paper = desk.paper("json", stop, "warn");
    await run.run(paper.invocation(given));
    const { answer = "", state_reason } = JSON.parse(paper.text) as Answered;
    if (answer.trim() !== "") return desk.view.page(`aside: ${words}`, answer);
    desk.say(`there is no answer${state_reason == null ? "" : ` (${state_reason})`}`);
  });
}
