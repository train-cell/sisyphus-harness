/** Repeats of model requests: when, how often, and what they never do (plan H8, 7.1). */
import { afterEach, describe, expect, it } from "vitest";
import { SharedRetries } from "../../src/retry/policy.ts";
import { closeRawServers, openaiSse, rawServer } from "../support/raw-server.ts";
import {
  adapterFor,
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../support/replay.ts";
import { lines, payloads, run, TestClock, World } from "../support/task.ts";

afterEach(async () => {
  await closeReplays();
  await closeRawServers();
});

const fails = (status: number, extra = {}, chunks: unknown[] = []) => ({
  chunks,
  finish: { error: { status, ...extra } },
});
const done = {
  ...says(text("Έτοιμο")),
  usage: { dialect: "openai", prompt_tokens: 10, completion_tokens: 5, cached_tokens: 0 },
};
const rule = (max_attempts: number, retry_on: string[] = ["rate_limit", "overloaded", "cut"]) => ({
  settings: { retry: { max_attempts, backoff_base_ms: 100, retry_on } },
});

describe.each(DIALECTS)("through %s", (dialect) => {
  it("a refused request is sent again after the time that the provider asks for", async () => {
    const { adapter, server, bodies } = await replay(dialect, [
      fails(429, { retry_after_ms: 3_000 }),
      fails(529),
      done,
    ]);
    const { receipt, clock, store } = await run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(server.player.requests).toHaveLength(3);
    expect(clock.slept).toEqual([3_000, 750]);
    // The same request, letter by letter.
    expect(new Set(bodies).size).toBe(1);
    expect(payloads(store, "retry")).toMatchObject([
      { reason: "provider_rate_limit", status: 429, wait_ms: 3_000, drop_text: true },
      { reason: "provider_overloaded", status: 529, wait_ms: 750 },
    ]);
  });

  it("a stream that was cut after a tool call is asked again, and the tool runs once", async () => {
    const edit = [call("e", "edit"), args({ path: "note.md", text: "νέο" })];
    const { adapter, server } = await replay(dialect, [
      { chunks: [text("Γράφω"), ...edit], finish: "cut" },
      calls(text("Γράφω"), ...edit),
      { chunks: [text("Έτ")], finish: "cut" },
      says(text("Έτοιμο")),
    ]);
    const { receipt, answer, world, store } = await run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έτοιμο");
    expect(world.writes.get("note.md")).toBe(1);
    expect(server.player.requests).toHaveLength(4);
    expect(payloads(store, "retry").map((event) => event.reason)).toEqual([
      "answer_cut",
      "answer_cut",
    ]);
    // The cut attempts used tokens, and nobody knows how many.
    expect(receipt.usage.output_tokens).toBeNull();
  });

  it("a request that cannot succeed is not sent again", async () => {
    for (const [status, extra, reason] of [
      [400, {}, "provider_refused"],
      [401, {}, "provider_refused"],
      [404, {}, "provider_refused"],
      [429, { message: "insufficient_quota" }, "provider_quota"],
      [429, { retry_after_ms: 600_000 }, "provider_rate_limit"],
    ] as const) {
      const { adapter, server } = await replay(dialect, [fails(status, extra), done]);
      const { receipt } = await run(adapter);
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: reason });
      expect(server.player.requests).toHaveLength(1);
      // The provider did no work for it, so this is known.
      expect(receipt.usage).toMatchObject({ output_tokens: 0 });
    }
  });
});

describe("how often", () => {
  it("as the rule says, and only for its classes", async () => {
    const three = await replay("openai", [fails(429), fails(429), fails(429), done]);
    expect((await run(three.adapter, rule(2))).receipt.state_reason).toBe("provider_rate_limit");
    expect(three.server.player.requests).toHaveLength(3);
    const none = await replay("openai", [fails(429), done]);
    expect((await run(none.adapter, rule(0))).receipt.terminal_state).toBe("failed");
    const other = await replay("openai", [fails(500), done]);
    expect((await run(other.adapter, rule(5))).receipt.state_reason).toBe("provider_error");
    expect(other.server.player.requests).toHaveLength(1);
  });

  it("all requests of a run share one ceiling", async () => {
    const read = (id: string) => calls(call(id, "read"), args({ path: "note.md" }));
    const { adapter, server } = await replay("openai", [
      fails(429),
      read("a"),
      fails(429),
      read("b"),
      fails(429),
      done,
    ]);
    const { receipt } = await run(adapter, {
      settings: { ...rule(5).settings, sharedRetries: 2 },
    });
    expect(receipt.state_reason).toBe("provider_rate_limit");
    expect(server.player.requests).toHaveLength(5);
    expect([new SharedRetries(0).take(), new SharedRetries(1).take()]).toEqual([false, true]);
  });

  it("the wait doubles, is spread by chance and has an end", async () => {
    const waits = async (random: number) => {
      const turns = [...Array.from({ length: 5 }, () => fails(429)), done];
      const { adapter } = await replay("openai", turns);
      const settings = {
        retry: { max_attempts: 5, backoff_base_ms: 10_000, retry_on: ["rate_limit"] },
      };
      return (await run(adapter, { settings, random: () => random })).clock.slept;
    };
    expect(await waits(1)).toEqual([10_000, 20_000, 30_000, 30_000, 30_000]);
    expect(await waits(0)).toEqual([5_000, 10_000, 15_000, 15_000, 15_000]);
  });
});

describe("a provider that is silent", () => {
  it("is given up after the time for a first sign, and asked again", async () => {
    const clock = new TestClock();
    let asked = 0;
    const server = await rawServer({ body: openaiSse([{ content: "Έτοιμο" }], "stop") });
    const adapter = adapterFor("openai", server.url, {
      fetch: async (input, init) => {
        asked += 1;
        if (asked > 1) return fetch(input, init);
        setImmediate(() => clock.pass(600_000));
        return new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        });
      },
    });
    const { receipt, store } = await run(adapter, { clock });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(payloads(store, "retry")[0]?.reason).toBe("provider_timeout");
  });

  it("a cancel in the wait before a repeat ends the run at once", async () => {
    const { adapter, server } = await replay("openai", [fails(429), done]);
    const stop = new AbortController();
    const { store } = await run(adapter, {
      signal: stop.signal,
      observe: (written) => {
        if (written.kind === "event" && written.event.payload.phase === "retry") stop.abort();
      },
    });
    expect(lines(store).at(-1)).toBe("error cancelled");
    expect(server.player.requests).toHaveLength(1);
  });
});

describe("the use of a run", () => {
  it("has every attempt: a refused one used nothing, a cut one is unknown", async () => {
    const refused = await replay("openai", [fails(429), done]);
    const { receipt } = await run(refused.adapter);
    expect(receipt.usage).toMatchObject({ input_uncached_tokens: 10, output_tokens: 5 });
    const cut = await replay("openai", [{ chunks: [text("Έ")], finish: "cut" }, done]);
    const world = new World();
    const { receipt: unknown, store } = await run(cut.adapter, { world });
    expect(unknown.usage).toMatchObject({ input_uncached_tokens: null, output_tokens: null });
    expect(payloads(store, "answer")[0]?.use).toMatchObject({ usage: { output_tokens: 5 } });
  });

  it("an answer that the provider stopped itself is not asked for again", async () => {
    const body = openaiSse([{ content: "Δεν" }], "content_filter");
    const server = await rawServer({ body });
    const { receipt } = await run(adapterFor("openai", server.url));
    expect(receipt.state_reason).toBe("provider_stopped");
    expect(server.seen).toHaveLength(1);
  });
});
