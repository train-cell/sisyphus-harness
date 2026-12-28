/** Each request says what stood in front of it, so that a cache which read less can be explained (plan 7.3, 8.5). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { askedOf, missesOf } from "../../src/trace/cache-miss.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, payloads, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const usage = (cached: number) => ({
  usage: { dialect: "openai", prompt_tokens: 1_500, completion_tokens: 50, cached_tokens: cached },
});
/** A request event as the record keeps it. */
interface Sent {
  readonly phase: string;
  readonly turn: number;
  readonly front: {
    readonly model: string;
    readonly effort: string | null;
    readonly rules: string;
    readonly tools: string;
    readonly earlier: string[];
  };
}

describe("what stood in front of each request", () => {
  it("is in the record of each request, and a cache that read less is named with no cause it knows of", async () => {
    const { adapter } = await replay("openai", [
      { ...calls(call("r", "read"), args({ path: "note.md" })), ...usage(1_000) },
      { ...says(text("Έτοιμο")), ...usage(0) },
    ]);
    const { receipt, events } = await run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");

    const requests = payloads(events, "request");
    expect(requests).toHaveLength(2);
    const first = requests[0] as unknown as Sent;
    const second = requests[1] as unknown as Sent;
    expect(first).toMatchObject({
      phase: "request",
      turn: 1,
      front: {
        model: "replay-model",
        effort: null,
        rules: expect.any(String),
        tools: expect.any(String),
        earlier: expect.any(Array),
      },
    });
    // Each request sees the earlier ones and the answer to them: the record counts them in order.
    expect(second.front.earlier.length).toBeGreaterThan(first.front.earlier.length);
    // Both requests have the same instructions and the same tools: nothing in front of the second changed.
    expect(second.front.rules).toBe(first.front.rules);
    expect(second.front.tools).toBe(first.front.tools);

    const misses = missesOf(askedOf(events));
    expect(misses).toEqual([
      { turn: 2, fewer: 1_000, causes: [], complete: true, paused_ms: expect.any(Number) },
    ]);
  });
});
