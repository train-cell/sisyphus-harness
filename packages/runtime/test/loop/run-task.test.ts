/** A whole run over the replay server, in both dialects (plan 7.1, H4). */
import { afterEach, describe, expect, it } from "vitest";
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
import { lines, run } from "../support/task.ts";

afterEach(closeReplays);

describe.each(DIALECTS)("a run through %s", (dialect) => {
  it("reads, edits, answers, checks and ends with a receipt", async () => {
    const { adapter, server } = await replay(dialect, [
      calls(text("Κοιτάζω. "), call("c1", "read"), args({ path: "note.md" })),
      calls(call("c2", "edit"), args({ path: "note.md", text: "νέο κείμενο" })),
      says(text("Έτοιμο: "), text("the note is fixed.")),
    ]);
    const { receipt, answer, store, world } = await run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
    expect(receipt.checks).toEqual([{ check_id: "note", outcome: "passed", detail: "εντάξει" }]);
    expect(answer).toBe("Έτοιμο: the note is fixed.");
    expect(world.files.get("note.md")).toBe("νέο κείμενο");
    expect(lines(store)).toEqual([
      "status started running",
      "status input",
      "status input",
      "status request",
      "status answer",
      "tool_start read",
      "tool_result read true",
      "status request",
      "status answer",
      "tool_start edit",
      "tool_result edit true",
      "status request",
      "status answer",
      "status verifying verifying",
      "status check",
      "done succeeded",
    ]);
    expect(server.player.requests).toHaveLength(3);
    expect(server.player.requests[2]?.request.messages.at(-1)?.text).toBe("wrote note.md");
  });
});
