/** The adapters against the replay server: streams, end signals, usage, model lists and limits (plan 5.4, H4, H8). */
import { afterEach, describe, expect, it } from "vitest";
import { anthropicCompatible, openAiCompatible } from "../../src/providers/adapter.ts";
import { classify, mayHaveWorked, TOO_LARGE_REASON } from "../../src/retry/policy.ts";
import {
  anthropicSse,
  closeRawServers,
  openaiSse,
  piece,
  rawServer,
} from "../support/raw-server.ts";
import {
  adapterFor,
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  read,
  replay,
  request,
  says,
  testModel,
  text,
} from "../support/replay.ts";

afterEach(async () => {
  await closeReplays();
  await closeRawServers();
});

describe.each(DIALECTS)("an answer through %s", (dialect) => {
  it("streams text in Greek and English, and reports the end", async () => {
    const { adapter, server } = await replay(dialect, [says(text("Καλημέρα, "), text("world."))]);
    const attempt = adapter.stream(request("Πες γεια"));
    const { events, message } = await read(attempt);
    expect(events.filter((event) => event.type === "text_delta")).toHaveLength(2);
    // One form gives each text an ID, and wants it back with the text.
    const own =
      dialect === "openai-responses" ? { textSignature: '{"v":1,"id":"msg_replay_1_0"}' } : {};
    expect(message.content).toEqual([{ type: "text", text: "Καλημέρα, world.", ...own }]);
    expect(attempt.wire()).toMatchObject({ calls: [], ended: true, cutByLength: false });
    expect(attempt.http()).toEqual({ status: 200, retryAfterMs: null });
    expect(server.player.requests[0]?.request.messages.at(-1)?.text).toBe("Πες γεια");
  });

  // Each word of it is a call of the kernel, and an answer can have thousands of pieces.
  it("says once for each request that its answer has begun, and with what paid for it", async () => {
    const begun: string[] = [];
    const onBegun = async (chargeId: string) => void begun.push(chargeId);
    const many = Array.from({ length: 20 }, (_, index) => text(`${index} `));
    const { adapter } = await replay(dialect, [says(...many), says(...many)], { onBegun });
    for (const chargeId of ["first", "second"])
      await read(
        adapter.stream(
          request("x", { admit: async () => ({ chargeId, maxOutputTokens: 100, inputTokens: 1 }) }),
        ),
      );
    expect(begun).toEqual(["first", "second"]);
  });

  it("keeps the argument text as the model wrote it", async () => {
    const raw = '{ "path" : "σημείωση.md",\n "n": 1.50 }';
    const { adapter } = await replay(dialect, [
      calls(call("c1", "read"), args(raw.slice(0, 9)), args(raw.slice(9)), call("c2", "list")),
    ]);
    const attempt = adapter.stream(request("διάβασε"));
    await read(attempt);
    expect(attempt.wire().calls).toEqual([
      { id: "c1", name: "read", args: raw, complete: true, mixed: false },
      { id: "c2", name: "list", args: "", complete: true, mixed: false },
    ]);
  });

  it("calls no tool call complete when the stream was cut", async () => {
    const { adapter } = await replay(dialect, [
      { chunks: [call("c1", "read"), args('{"path":"a"}')], finish: "cut" },
    ]);
    const attempt = adapter.stream(request("x"));
    const { message } = await read(attempt);
    expect(message.stopReason).toBe("error");
    expect(attempt.wire()).toMatchObject({ ended: false, finish: null });
    expect(attempt.wire().calls[0]?.complete).toBe(false);
  });

  it("says when the output limit cut the answer", async () => {
    const { adapter } = await replay(dialect, [
      { chunks: [call("c1", "read"), args('{"path":')], finish: "length" },
    ]);
    const attempt = adapter.stream(request("x"));
    await read(attempt);
    expect(attempt.wire()).toMatchObject({ ended: true, cutByLength: true });
    expect(attempt.wire().calls[0]?.complete).toBe(false);
  });

  it("reports the status of an error and how long to wait, and tries once", async () => {
    const { adapter, server } = await replay(dialect, [
      { chunks: [], finish: { error: { status: 429, retry_after_ms: 1500 } } },
      says(text("never asked for")),
    ]);
    const attempt = adapter.stream(request("x"));
    const { message } = await read(attempt);
    expect(message.stopReason).toBe("error");
    expect(attempt.http()?.status).toBe(429);
    expect(attempt.http()?.retryAfterMs).toBeGreaterThanOrEqual(1500);
    expect(server.player.requests).toHaveLength(1);
  });

  it("stops at once when it is cancelled in the stream", async () => {
    const { adapter } = await replay(dialect, [says(text("ένα"), text("δύο"))], {}, {});
    const stop = new AbortController();
    const attempt = adapter.stream(request("x", { signal: stop.signal }));
    for await (const event of attempt.events) if (event.type === "text_delta") stop.abort();
    expect((await attempt.events.result()).stopReason).toBe("aborted");
  });

  it("sends nothing when the conversation leaves no room for an answer, and says so in its type", async () => {
    const model = { ...testModel, contextWindow: 8_192, maxOutputTokens: 1_000 };
    let taken = 0;
    const admit = async () => {
      taken += 1;
      return { chargeId: "charge-of-the-test", maxOutputTokens: 1_000 };
    };
    const { adapter, server } = await replay(dialect, [says(text("α")), says(text("β"))]);
    const full = adapter.stream(request("word ".repeat(6_000), { model, admit }));
    const { message } = await read(full);
    expect(message.stopReason).toBe("error");
    const failure = classify(full, message.errorMessage ?? "", false);
    expect(failure).toMatchObject({ kind: null, reason: TOO_LARGE_REASON });
    expect(failure.said).toContain("8192 tokens");
    expect([server.player.requests.length, taken, mayHaveWorked(full)]).toEqual([0, 0, false]);
    // A short answer that somebody has asked for is no full window.
    const short = adapter.stream(request("x", { model, maxOutputTokens: 20, admit }));
    expect((await read(short)).message.stopReason).toBe("stop");
  });

  it("asks a model with a small window for a whole answer, and lowers it only when the window fills up", async () => {
    const model = { ...testModel, contextWindow: 6_000, maxOutputTokens: 1_000 };
    const { adapter, server } = await replay(dialect, [says(text("α")), says(text("β"))]);
    // The second one counts as about 4,400 tokens. With the margin of 750 there is room for less than what was asked for.
    for (const words of [1, 3_100])
      await read(adapter.stream(request("word ".repeat(words), { model })));
    const [whole, lowered] = server.player.requests.map(({ request: { options } }) =>
      Number(options.maxTokens),
    );
    expect(whole).toBe(1_000);
    expect(lowered).toBeGreaterThanOrEqual(256);
    expect(lowered).toBeLessThan(1_000);
  });

  it("lists the models that the server offers", async () => {
    const { adapter } = await replay(dialect, [says(text("unused"))]);
    expect(await adapter.listModels(new AbortController().signal)).toEqual(["replay-model"]);
    expect(adapter.model("replay-model")).toEqual(testModel);
    expect(adapter.model("another")).toBeNull();
  });

  it("stops reading a response that grows over the limit", async () => {
    const { adapter } = await replay(dialect, [says(text("α".repeat(50_000)))], {
      maxResponseBytes: 10_000,
    });
    const attempt = adapter.stream(request("x"));
    const { message } = await read(attempt);
    expect(message.stopReason).toBe("error");
    expect(attempt.wire()).toMatchObject({ tooLarge: true, ended: false });
  });

  it("says what it is", () => {
    const adapter = adapterFor(dialect, "http://127.0.0.1:1");
    expect(adapter).toMatchObject({ id: "local-replay", local: true, usageDialect: dialect });
    expect(adapter.dialects).toHaveLength(1);
    expect(adapter.toolCallSignal).not.toBe("");
  });
});

describe("the OpenAI wire", () => {
  const wireOf = async (body: string) => {
    const server = await rawServer({ body });
    const attempt = adapterFor("openai", server.url).stream(request("x"));
    await read(attempt);
    return attempt.wire();
  };

  it("marks a call whose position carries two IDs, which the vendor adapter joins into one", async () => {
    const wire = await wireOf(
      openaiSse([piece(0, "a", "read", '{"path":'), piece(0, "b", "read", '"x"}')], "tool_calls"),
    );
    expect(wire.calls).toEqual([
      { id: "a", name: "read", args: '{"path":"x"}', complete: true, mixed: true },
    ]);
  });

  it("marks a piece that comes after the end, and a second name at the same position", async () => {
    const late = openaiSse([piece(0, "a", "read", "{}")], "tool_calls").replace(
      "data: [DONE]\n\n",
      openaiSse([piece(0, undefined, undefined, "{}")], null),
    );
    expect((await wireOf(late)).calls[0]?.mixed).toBe(true);
    const renamed = openaiSse([piece(0, "a", "read"), piece(0, "a", "write", "{}")], "tool_calls");
    expect((await wireOf(renamed)).calls[0]?.mixed).toBe(true);
  });

  it("reads pieces without a position by their ID, and `stop` as an end like `tool_calls`", async () => {
    const loose = (id: string) => ({
      tool_calls: [{ id, function: { name: "read", arguments: "{}" } }],
    });
    const wire = await wireOf(openaiSse([loose("a"), loose("b")], "stop"));
    expect(wire.calls.map((c) => [c.id, c.complete])).toEqual([
      ["a", true],
      ["b", true],
    ]);
  });

  it("knows that a stream which ended properly has no end signal", async () => {
    const wire = await wireOf(openaiSse([piece(0, "a", "read", "{}")], null));
    expect(wire).toMatchObject({ ended: false, finish: null });
    expect(wire.calls[0]?.complete).toBe(false);
  });
});

describe("the Anthropic wire", () => {
  const start = (index: number, id: string, input: unknown = {}) => ({
    type: "content_block_start",
    index,
    content_block: { type: "tool_use", id, name: "read", input },
  });
  const delta = (index: number, partial_json: string) => ({
    type: "content_block_delta",
    index,
    delta: { type: "input_json_delta", partial_json },
  });
  const stop = (index: number) => ({ type: "content_block_stop", index });
  const begin = {
    type: "message_start",
    message: { id: "m", model: "replay-model", usage: { input_tokens: 5 } },
  };
  const end = (reason: string) => [
    { type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ];
  const wireOf = async (events: { type: string }[]) => {
    const server = await rawServer({ body: anthropicSse([begin, ...events]) });
    const attempt = adapterFor("anthropic", server.url).stream(request("x"));
    await read(attempt);
    return attempt.wire();
  };

  it("calls a call complete only when its own block was stopped", async () => {
    const wire = await wireOf([
      start(0, "a"),
      delta(0, "{}"),
      start(1, "b"),
      stop(1),
      ...end("tool_use"),
    ]);
    expect(wire.calls.map((c) => [c.id, c.complete])).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });

  it("has not ended without message_stop, also after a stop reason", async () => {
    const wire = await wireOf([start(0, "a"), stop(0), end("tool_use")[0] as { type: string }]);
    expect(wire).toMatchObject({ ended: false, finish: "tool_use" });
    expect(wire.calls[0]?.complete).toBe(false);
  });

  it("marks a second block at the same position and a piece after the stop", async () => {
    const twice = await wireOf([start(0, "a"), start(0, "b"), stop(0), ...end("tool_use")]);
    expect(twice.calls[0]?.mixed).toBe(true);
    const late = await wireOf([start(0, "a"), stop(0), delta(0, "{}"), ...end("tool_use")]);
    expect(late.calls[0]?.mixed).toBe(true);
  });

  it("reads arguments that came at once with the start of the block", async () => {
    const wire = await wireOf([start(0, "a", { path: "ά.md" }), stop(0), ...end("tool_use")]);
    expect(wire.calls[0]?.args).toBe('{"path":"ά.md"}');
  });
});

/** Built here, because a URL with a password in the source looks like a real secret to the scanner. */
function withPassword(): string {
  const url = new URL("https://example.com/v1");
  url.username = "user";
  url.password = "word";
  return url.href;
}

describe("an endpoint", () => {
  it.each([
    ["not a URL", "nowhere"],
    ["plain HTTP outside this computer", "http://example.com/v1"],
    ["an address that only looks local", "http://127.0.0.1.example.com/v1"],
    ["a password in the URL", withPassword()],
    ["a query", "https://example.com/v1?key=1"],
    ["a file", "file:///Users/example/x"],
  ])("is refused when it is %s", (_title, baseUrl) => {
    for (const make of [openAiCompatible, anthropicCompatible]) {
      expect(() => make({ id: "p", baseUrl, models: [] })).toThrow(
        expect.objectContaining({ code: "ERR_ENDPOINT" }),
      );
    }
  });

  it.each(["http://localhost:1/v1", "http://127.0.0.1:1", "http://[::1]:1/v1"])(
    "is local at %s",
    (baseUrl) => {
      expect(openAiCompatible({ id: "p", baseUrl, models: [] }).local).toBe(true);
    },
  );
});
