/** Each request says what stood in front of it, so that a cache which read less can be explained (plan 7.3, 8.5). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { askedOf, type FrontWritten, missesOf } from "../../src/trace/cache-miss.ts";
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
  readonly front: FrontWritten;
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
        same: 0,
      },
    });
    // Each request sees the earlier ones and the answer to them: the record counts them in order, and writes each of them once.
    expect(second.front.same).toBe(first.front.added.length);
    expect(second.front.added).toHaveLength(2);
    // Both requests have the same instructions and the same tools: nothing in front of the second changed.
    expect(second.front.rules).toBe(first.front.rules);
    expect(second.front.tools).toBe(first.front.tools);

    const misses = missesOf(askedOf(events));
    expect(misses).toEqual([
      { turn: 2, fewer: 1_000, causes: [], complete: true, paused_ms: expect.any(Number) },
    ]);
  });

  it("writes each message once, however many requests come after it", async () => {
    const names = Array.from({ length: 12 }, (_, n) => `σημείωση-${n}.md`);
    const reads = names.map((path, n) => calls(call(`r${n}`, "read"), args({ path })));
    const { adapter } = await replay("openai", [...reads, says(text("Έτοιμο"))]);
    const files = Object.fromEntries(names.map((name) => [name, `κείμενο του ${name}`]));
    const { events } = await run(adapter, { files });
    const fronts = askedOf(events).map(({ front }) => front?.earlier ?? []);
    expect(fronts).toHaveLength(13);
    const last = fronts.at(-1) ?? [];
    for (const earlier of fronts) expect(last.slice(0, earlier.length)).toEqual(earlier);
    const written = payloads(events, "request") as unknown as Sent[];
    expect(written.flatMap(({ front }) => front.added)).toEqual(last);
  });

  it("does not say that nothing changed when the request was cut on its way", async () => {
    const tooLarge = { chunks: [], finish: { error: { status: 413, message: "too large" } } };
    const long = "γραμμή του αρχείου\n".repeat(400);
    const { adapter } = await replay("openai", [
      { ...calls(call("r", "read"), args({ path: "note.md" })), ...usage(1_000) },
      tooLarge,
      { ...says(text("Έτοιμο")), ...usage(0) },
    ]);
    const { events } = await run(adapter, { files: { "note.md": long } });
    expect(missesOf(askedOf(events))).toMatchObject([{ turn: 2, causes: [], complete: false }]);
  });
});
