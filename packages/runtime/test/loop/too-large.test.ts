/**
 * A request that the provider says is too large (HTTP 413, or a 400 about the context window): the older tool results are cut
 * once and the request is sent again; a second refusal ends the run as too large (plan H8, 7.1).
 */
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
import { closePlaces, closeTasks, payloads, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const done = says(text("Έτοιμο"));
const tooLarge = { chunks: [], finish: { error: { status: 413, message: "request too large" } } };
const window400 = {
  chunks: [],
  finish: {
    error: {
      status: 400,
      message: "This model's maximum context length is 8192 tokens. context_length_exceeded",
    },
  },
};
const long = Array.from(
  { length: 400 },
  (_, n) => `γραμμή ${n} ${"κείμενο του αρχείου ".repeat(12)}`,
).join("\n");
/** What the provider was sent with its n-th request, as the bytes of the messages. */
const sizeOf = (
  server: { player: { requests: { request: { messages: unknown } }[] } },
  n: number,
) => Buffer.byteLength(JSON.stringify(server.player.requests[n]?.request.messages ?? []));

describe.each(DIALECTS)("a request that is too large, through %s", (dialect) => {
  it("is sent again once with the older results cut, and the run goes on", async () => {
    const { adapter, server } = await replay(dialect, [
      calls(call("r1", "read"), args({ path: "note.md" })),
      tooLarge,
      done,
    ]);
    const ran = await run(adapter, { files: { "note.md": long } });
    expect(ran.receipt.terminal_state).toBe("succeeded");
    expect(server.player.requests).toHaveLength(3);
    // The refused request and the one sent again have the same messages, except that the older result is cut.
    expect(sizeOf(server, 2)).toBeLessThan(sizeOf(server, 1));
    expect(JSON.stringify(server.player.requests[2]?.request.messages)).toContain("[shortened");
    expect(payloads(ran.events, "retry")).toMatchObject([
      { reason: "request_too_large", status: 413, wait_ms: 0 },
    ]);
  });

  it("a second refusal ends the run as too large, and nothing is sent a third time", async () => {
    const { adapter, server } = await replay(dialect, [
      calls(call("r1", "read"), args({ path: "note.md" })),
      tooLarge,
      tooLarge,
      done,
    ]);
    const ran = await run(adapter, { files: { "note.md": long } });
    expect(ran.receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "request_too_large",
    });
    expect(server.player.requests).toHaveLength(3);
    expect(payloads(ran.events, "tool_start")).toHaveLength(1);
  });

  it("a 400 that says the window is too small is the same case", async () => {
    const { adapter, server } = await replay(dialect, [
      calls(call("r1", "read"), args({ path: "note.md" })),
      window400,
      done,
    ]);
    const ran = await run(adapter, { files: { "note.md": long } });
    expect(ran.receipt.terminal_state).toBe("succeeded");
    expect(server.player.requests).toHaveLength(3);
    expect(payloads(ran.events, "retry")).toMatchObject([{ reason: "request_too_large" }]);
  });

  it("a request with nothing to cut is refused at once, with the same reason", async () => {
    const { adapter, server } = await replay(dialect, [tooLarge, done]);
    const ran = await run(adapter);
    expect(ran.receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "request_too_large",
    });
    expect(server.player.requests).toHaveLength(1);
    expect(payloads(ran.events, "retry")).toEqual([]);
  });
});
