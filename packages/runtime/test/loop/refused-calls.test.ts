/** Calls that are refused, one after the other, where nobody can allow anything: the run ends with a reason of its own (plan §7.1 step 7, §6.2). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { dieAfter } from "../support/deaths.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, payloads, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

/** A command that needs a yes. Nobody gives one in these tests, and each one is another command. */
const asks = (part: string) =>
  calls(call(`c-${part}`, "bash"), args({ command: `date -u +%${part}` }));
const reads = (path: string, id = "r") => calls(call(id, "read"), args({ path }));
const DONE = says(text("Έτοιμο"));
const settings = { maxRefusedCalls: 4 };

describe("calls that are refused in a row", () => {
  it("end the run at the number that is set, and the model is not asked again", async () => {
    const { adapter, server } = await replay("openai", [
      ...["Y", "m", "d", "H", "M"].map(asks),
      DONE,
    ]);
    const { receipt, events } = await run(adapter, { settings });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "calls_refused" });
    expect(server.player.requests).toHaveLength(4);
    const codes = payloads(events, "tool_result").map(({ code }) => code);
    expect(codes).toEqual(Array.from({ length: 4 }, () => "ERR_APPROVAL_REQUIRED"));
  });

  it("count anew after every other result: one that worked, and one that failed by itself", async () => {
    const { adapter } = await replay("openai", [
      ...["Y", "m", "d"].map(asks),
      reads("note.md"),
      ...["H", "M", "S"].map(asks),
      reads("λείπει.md", "r2"),
      ...["y", "j", "u"].map(asks),
      DONE,
    ]);
    const { receipt } = await run(adapter, { settings });
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("end no run in which somebody can answer", async () => {
    const { adapter } = await replay("openai", [
      ...["Y", "m", "d", "H", "M", "S", "y", "j", "u", "a", "b", "e"].map(asks),
      DONE,
    ]);
    const { receipt } = await run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("end no run whose model has not heard of a refusal yet, however many calls one answer has", async () => {
    const many = ["Y", "m", "d", "H", "M", "S"].flatMap((part) => asks(part).chunks);
    const { adapter, server } = await replay("openai", [calls(...many), DONE]);
    const { receipt } = await run(adapter, { settings });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(server.player.requests).toHaveLength(2);
    // Whoever has heard of them and asks once more has no further try.
    const again = await replay("openai", [calls(...many), asks("y"), DONE]);
    const { receipt: ended } = await run(again.adapter, { settings });
    expect(ended.state_reason).toBe("calls_refused");
    expect(again.server.player.requests).toHaveLength(2);
  });

  it("are counted on by the next worker from what the record says", async () => {
    const work = { turns: () => ["Y", "m", "d"].map(asks), settings };
    const { at } = await dieAfter(work, { phase: "request", turn: 4 });
    const { adapter, server } = await replay("openai", [asks("H"), asks("M"), DONE]);
    const { receipt } = await at.run(adapter, { settings });
    expect(receipt.state_reason).toBe("calls_refused");
    expect(server.player.requests).toHaveLength(1);
  });
});
