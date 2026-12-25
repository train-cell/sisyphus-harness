/** A whole run over the replay server, in both dialects (plan 7.1, H4). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../support/replay.ts";
import { closePlaces, closeTasks, lines, OLD_NOTE, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

describe.each(DIALECTS)("a run through %s", (dialect) => {
  it("reads, edits, answers, checks and ends with a receipt", async () => {
    const { adapter, server } = await replay(dialect, [
      calls(text("Κοιτάζω. "), call("c1", "read"), args({ path: "note.md" })),
      calls(call("c2", "write"), args({ ...OLD_NOTE, text: "νέο κείμενο" })),
      says(text("Έτοιμο: "), text("the note is fixed.")),
    ]);
    const { receipt, answer, events, effects, at } = await run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
    expect(receipt.checks).toMatchObject([{ check_id: "note", outcome: "passed" }]);
    // The check has seen the new text, and the receipt of the kernel is the one that the run gives.
    const [seen] = receipt.checks.flatMap(({ evidence }) => evidence ?? []);
    expect(await at.store.read([String(seen)])).toBe("νέο κείμενο");
    expect(await at.receipt()).toEqual(receipt);
    expect(answer).toBe("Έτοιμο: the note is fixed.");
    expect(at.text("note.md")).toBe("νέο κείμενο");
    expect(effects).toMatchObject([{ kind: "file_write", target: "note.md", state: "confirmed" }]);
    expect(lines(events)).toEqual([
      "status started running",
      "status input",
      "status input",
      "status request",
      "status answer",
      "tool_start read",
      "tool_result read true",
      "status request",
      "status answer",
      "tool_start write",
      "tool_result write true",
      "status request",
      "status answer",
      "status verifying verifying",
      "status check",
      "done succeeded",
    ]);
    const told = server.player.requests.map(({ request }) => request.messages.at(-1)?.text);
    expect(told).toHaveLength(3);
    expect(told[1]).toContain("1|παλιό κείμενο");
    expect(told[2]).toMatch(/^note\.md/);
  });
});
