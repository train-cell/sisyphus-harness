/**
 * What the tools of the harness do when the memory program is not there, does not answer or answers with something else (plan §7.2, H4 "An
 * unavailable tool returns a typed error"). The kernel, the loop and the client are the real ones.
 */
import { MemoryProgram } from "@harness/runtime";
import { afterAll, afterEach, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { closePlaces, closeTasks, Place, payloads } from "../../runtime/test/support/task.ts";
import type { MemoryDesk } from "../src/own/memory.ts";
import { recallTool } from "../src/own/recall.ts";

const programs: MemoryProgram[] = [];
afterEach(closeReplays);
afterEach(closePlaces);
afterEach(async () => {
  for (const program of programs.splice(0)) await program.close();
});
afterAll(closeTasks);

/** stands in: a memory program that is broken in one way. No order makes the real one do that. */
const broken = (command: string, ...words: string[]): MemoryProgram => {
  const program = new MemoryProgram({ command, args: words, stopMs: 100 });
  programs.push(program);
  return program;
};

const ASKS = calls(call("c1", "recall"), args({ query: "θύρα" }));

async function recalledFrom(desk: MemoryDesk | null, signal?: AbortSignal) {
  const { adapter, server } = await replay("openai", [ASKS, says(text("Εντάξει."))]);
  const at = await Place.make({
    more: [recallTool(desk)],
    contract: { tool_classes: ["read", "memory"] },
  });
  const ran = await at.run(adapter, signal === undefined ? {} : { signal });
  const told = server.player.requests[1]?.request.messages.at(-1)?.text ?? "";
  return { ...ran, told, result: payloads(ran.events, "tool_result")[0] };
}

it("without the program the model hears what is missing, and never that there are no notes", async () => {
  const { told, result } = await recalledFrom(null);
  expect(result).toMatchObject({ ok: false, code: "ERR_UNAVAILABLE" });
  expect(told).toContain("the memory program is not set up");
  expect(told).not.toContain("No note of this project fits");
});

it.each([
  ["cannot be started", "/nowhere/python", "could not be started"],
  ["ends without an answer", "/usr/bin/true", "ended"],
  // It says each question again, so its answer has no result.
  ["answers with something else", "/bin/cat", "answered search in another form"],
])("a program that %s is named", async (_what, command, words) => {
  const { told, result } = await recalledFrom(broken(command));
  expect(result).toMatchObject({ ok: false, code: "ERR_MEMORY_PROGRAM" });
  expect(told).toContain(words);
});

it("a run that is stopped does not wait for the answer", async () => {
  const stop = new AbortController();
  const desk = broken("/bin/sleep", "100");
  // watches: the client itself, and stops the run as soon as the question is on its way.
  const watched: MemoryDesk = {
    ask: (op, members) => {
      const answer = desk.ask(op, members);
      stop.abort();
      return answer;
    },
  };
  const begun = Date.now();
  const { receipt, result } = await recalledFrom(watched, stop.signal);
  expect(receipt.terminal_state).toBe("cancelled");
  expect(result).toMatchObject({ ok: false, code: "ERR_TOOL_STOPPED" });
  expect(Date.now() - begun).toBeLessThan(20_000);
});
