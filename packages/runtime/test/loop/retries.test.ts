/** Repeats of model requests: when, how often, and what they never do (plan H8, 7.1). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { ModelAttempt, ModelRequest, ProviderAdapter } from "../../src/providers/types.ts";
import { SharedRetries } from "../../src/retry/policy.ts";
import { anthropicSse, closeRawServers, openaiSse, rawServer } from "../support/raw-server.ts";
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
import { closePlaces, closeTasks, lines, OLD_NOTE, Place, payloads, run } from "../support/task.ts";

type Sse = { type: string };
const use = { input_tokens: 5, output_tokens: 2 };
const message = { id: "m", type: "message", role: "assistant", model: "replay-model" };

afterEach(async () => {
  await closeReplays();
  await closeRawServers();
});
afterEach(closePlaces);
afterAll(closeTasks);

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
    const { receipt, at, events } = await run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(server.player.requests).toHaveLength(3);
    expect(at.clock.slept).toEqual([3_000, 750]);
    // The same request, letter by letter.
    expect(new Set(bodies).size).toBe(1);
    expect(payloads(events, "retry")).toMatchObject([
      { reason: "provider_rate_limit", status: 429, wait_ms: 3_000, drop_text: true },
      { reason: "provider_overloaded", status: 529, wait_ms: 750 },
    ]);
  });

  it("a stream that was cut after a tool call is asked again, and the tool runs once", async () => {
    const edit = [call("e", "write"), args({ ...OLD_NOTE, text: "νέο" })];
    const { adapter, server } = await replay(dialect, [
      { chunks: [text("Γράφω"), ...edit], finish: "cut" },
      calls(text("Γράφω"), ...edit),
      { chunks: [text("Έτ")], finish: "cut" },
      says(text("Έτοιμο")),
    ]);
    const { receipt, answer, at, events, effects } = await run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έτοιμο");
    expect(at.text("note.md")).toBe("νέο");
    expect(effects.map(({ target, state }) => [target, state])).toEqual([["note.md", "confirmed"]]);
    expect(server.player.requests).toHaveLength(4);
    expect(payloads(events, "retry").map((event) => event.reason)).toEqual([
      "answer_cut",
      "answer_cut",
    ]);
    // What was cut is not part of the conversation.
    const last = server.player.requests.at(-1)?.request.messages.map((message) => message.role);
    expect(last).toEqual(["system", "user", "assistant", "tool"]);
    // The cut attempts used tokens, and nobody knows how many.
    expect(receipt.usage.output_tokens).toBeNull();
  });

  it("a request that is repeated after a cut is the same one, letter by letter", async () => {
    // Larger than the context of the model: if it counted, the repeat could ask for one token only.
    const long = text("Μισή ".repeat(100_000));
    const { adapter, bodies } = await replay(dialect, [{ chunks: [long], finish: "cut" }, done]);
    const { answer } = await run(adapter);
    expect(answer).toBe("Έτοιμο");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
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

describe("an answer whose end never came", () => {
  it("was cut, also when the provider had already said why it would end", async () => {
    const answer = (words: string, ...end: { type: string }[]) => ({
      body: anthropicSse([
        { type: "message_start", message: { ...message, content: [], usage: use } } as Sse,
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } as Sse,
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: words },
        } as Sse,
        { type: "content_block_stop", index: 0 } as Sse,
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: use } as Sse,
        ...end,
      ]),
    });
    const server = await rawServer(answer("Έτοι"), answer("Έτοιμο", { type: "message_stop" }));
    const result = await run(adapterFor("anthropic", server.url));
    expect(result.answer).toBe("Έτοιμο");
    expect(payloads(result.events, "retry")).toMatchObject([{ reason: "answer_cut" }]);
    // What was cut is not sent back, although the vendor library took it as a whole answer.
    expect(server.seen[1]?.body).toBe(server.seen[0]?.body);
  });

  it("is not taken as an answer, also when the vendor library says that it is one", async () => {
    const { adapter, server } = await replay("openai", [says(text("Έτοι")), done]);
    let asked = 0;
    // stands in: a vendor library that takes a stream which was cut for a whole answer. Ours does not do that now.
    const trusting: ProviderAdapter = Object.create(adapter, {
      stream: {
        // stands in: only the first ending of the stream. The rest is the answer of the real adapter.
        value: (request: ModelRequest): ModelAttempt => {
          const attempt = adapter.stream(request);
          asked += 1;
          const ended = asked > 1;
          const wire = () => (ended ? attempt.wire() : { ...attempt.wire(), ended, finish: null });
          return { ...attempt, wire };
        },
      },
      dialects: { value: adapter.dialects },
      id: { value: adapter.id },
      local: { value: adapter.local },
      model: { value: (id: string) => adapter.model(id) },
    });
    const { answer, events } = await run(trusting);
    expect(answer).toBe("Έτοιμο");
    expect(server.player.requests).toHaveLength(2);
    expect(payloads(events, "retry")).toHaveLength(1);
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

  it.each([
    ["13 digits", "9999999999999"],
    ["400 digits", "9".repeat(400)],
    ["a date in the year 9999", "Fri, 31 Dec 9999 23:59:59 GMT"],
  ])("not at all when the provider asks for an absurd wait: %s", async (_name, wait) => {
    const refused = { status: 429, headers: { "retry-after": wait }, body: "{}" };
    const server = await rawServer(refused);
    const { receipt, at } = await run(adapterFor("openai", server.url));
    expect(receipt.state_reason).toBe("provider_rate_limit");
    expect(at.clock.slept).toEqual([]);
    expect(server.seen).toHaveLength(1);
  });

  it("the wait doubles, is spread by chance and has an end", async () => {
    const waits = async (random: number) => {
      const turns = [...Array.from({ length: 5 }, () => fails(429)), done];
      const { adapter } = await replay("openai", turns);
      const settings = {
        retry: { max_attempts: 5, backoff_base_ms: 10_000, retry_on: ["rate_limit"] },
      };
      return (await run(adapter, { settings, random: () => random })).at.clock.slept;
    };
    expect(await waits(1)).toEqual([10_000, 20_000, 30_000, 30_000, 30_000]);
    expect(await waits(0)).toEqual([5_000, 10_000, 15_000, 15_000, 15_000]);
  });
});

describe("a provider that is silent", () => {
  it("is given up after the time for a first sign, and asked again", async () => {
    const at = await Place.make();
    let asked = 0;
    const server = await rawServer({ body: openaiSse([{ content: "Έτοιμο" }], "stop") });
    const adapter = adapterFor("openai", server.url, {
      fetch: async (input, init) => {
        asked += 1;
        if (asked > 1) return fetch(input, init);
        setImmediate(() => at.clock.pass(600_000));
        return new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        });
      },
    });
    const { receipt, events } = await at.run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(payloads(events, "retry")[0]?.reason).toBe("provider_timeout");
  });

  it("is asked again too when the time was over before the request could leave", async () => {
    const at = await Place.make();
    const { adapter, server } = await replay("openai", [done]);
    const reserve = at.store.reserve.bind(at.store);
    let asked = 0;
    // watches: the real budget. The first time it takes so long that nobody waits any more.
    at.store.reserve = async (wish) => {
      const id = await reserve(wish);
      asked += 1;
      if (asked === 1) at.clock.pass(600_000);
      return id;
    };
    const { receipt, events } = await at.run(adapter);
    expect([receipt.terminal_state, asked]).toEqual(["succeeded", 2]);
    expect(payloads(events, "retry")[0]?.reason).toBe("provider_timeout");
    expect(server.player.requests).toHaveLength(1);
    // Nothing of the first one has left, so it has used nothing.
    expect(receipt.usage.output_tokens).toBe(5);
  });

  it("a cancel in the wait before a repeat ends the run at once", async () => {
    const { adapter, server } = await replay("openai", [fails(429), done]);
    const stop = new AbortController();
    const { events } = await run(adapter, {
      signal: stop.signal,
      observe: (written) => {
        if (written.kind === "event" && written.event.payload.phase === "retry") stop.abort();
      },
    });
    expect(lines(events).at(-1)).toBe("error cancelled");
    expect(server.player.requests).toHaveLength(1);
  });
});

describe("a text that was cut", () => {
  const read = calls(text("Διαβάζω"), call("r", "read"), args({ path: "note.md" }));
  const cut = { chunks: [text("Διαβ")], finish: "cut" };

  it("stays in the record also when the run ends with it", async () => {
    const { adapter } = await replay("openai", [cut]);
    const at = await Place.make();
    const write = at.store.text.bind(at.store);
    // watches: the real record, which is written a little later than the end of the answer.
    at.store.text = async (words) => {
      await new Promise((next) => setTimeout(next, 50));
      await write(words);
    };
    const { events } = await at.run(adapter, rule(0));
    expect((await at.receipt())?.state_reason).toBe("answer_cut");
    const last = events.slice(-2).map((event) => event.event_type);
    expect(last).toEqual(["token_delta", "error"]);
  });

  it("does not count in the size of the next request", async () => {
    const sizes: unknown[] = [];
    for (const turns of [
      [read, done],
      [cut, read, done],
    ]) {
      const { adapter } = await replay("openai", [...turns.slice(0, -1), says(text("Έτοιμο"))]);
      const { events } = await run(adapter);
      sizes.push(payloads(events, "answer").at(-1)?.use);
    }
    expect(sizes[0]).toMatchObject({ tokens: expect.any(Number) });
    expect(sizes[0]).toEqual(sizes[1]);
  });
});

describe("the use of a run", () => {
  it.each([
    [400, 0],
    [429, 0],
    [503, 0],
    [529, 0],
    [408, null],
    [500, null],
    [502, null],
    [504, null],
  ])("an attempt that ended with %i has used %s output tokens", async (status, expected) => {
    const { adapter } = await replay("openai", [fails(status), done]);
    const { receipt, at } = await run(adapter, rule(0));
    expect(receipt.terminal_state).toBe("failed");
    // The provider may have worked before it failed, and then nobody knows how much.
    expect(receipt.usage.output_tokens).toBe(expected);
    expect(receipt.usage.input_uncached_tokens).toBe(expected);
    expect((await at.receipt())?.terminal_state).toBe("failed");
  });

  it("has every attempt: a refused one used nothing, a cut one is unknown", async () => {
    const refused = await replay("openai", [fails(429), done]);
    const { receipt } = await run(refused.adapter);
    expect(receipt.usage).toMatchObject({ input_uncached_tokens: 10, output_tokens: 5 });
    const cut = await replay("openai", [{ chunks: [text("Έ")], finish: "cut" }, done]);
    const { receipt: unknown, events } = await run(cut.adapter);
    expect(unknown.usage).toMatchObject({ input_uncached_tokens: null, output_tokens: null });
    expect(payloads(events, "answer")[0]?.use).toMatchObject({ usage: { output_tokens: 5 } });
  });

  it("an answer that the provider stopped itself is not asked for again", async () => {
    const body = openaiSse([{ content: "Δεν" }], "content_filter");
    const server = await rawServer({ body });
    const { receipt } = await run(adapterFor("openai", server.url));
    expect(receipt.state_reason).toBe("provider_stopped");
    expect(server.seen).toHaveLength(1);
  });
});
