import { afterEach, describe, expect, it } from "vitest";
import { parseCassette, type UsageSpec } from "../src/replay/cassette.ts";
import { type ReplayServer, startReplayServer } from "../src/replay/server.ts";
import { defaultSleep } from "../src/replay/stream.ts";
import { normalizeUsage } from "../src/replay/usage.ts";
import { cassetteOf } from "./support.ts";

let server: ReplayServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

interface SseEvent {
  event: string | null;
  data: string;
}

function parseSse(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      const lines = block.split("\n");
      const event = lines.find((line) => line.startsWith("event: "));
      const data = lines
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6))
        .join("\n");
      return { event: event ? event.slice(7) : null, data };
    });
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${server?.url ?? ""}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const openaiBody = (extra: Record<string, unknown> = {}) => ({
  model: "replay-model",
  stream: true,
  messages: [
    { role: "system", content: "Είσαι βοηθός." },
    { role: "user", content: "Τι κάνει το paginate;" },
  ],
  ...extra,
});

function usageOfOpenAi(events: SseEvent[]): unknown {
  const withUsage = events.filter(
    (event) => event.data.includes('"usage"') && event.data !== "[DONE]",
  );
  const last = withUsage[withUsage.length - 1];
  return last ? (JSON.parse(last.data) as { usage?: unknown }).usage : undefined;
}

describe("replay server: lists and routes", () => {
  it("binds to 127.0.0.1 on a free port and lists the model", async () => {
    server = await startReplayServer(cassetteOf([{ chunks: [], finish: "stop" }]));
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const list = (await (await fetch(`${server.url}/v1/models`)).json()) as {
      data: { id: string }[];
    };
    expect(list.data.map((item) => item.id)).toEqual(["replay-model"]);
  });

  it("goes on at its address with another cassette, and the player before keeps what it was asked", async () => {
    const answerWith = (text: string) =>
      cassetteOf([{ chunks: [{ type: "text", text }], finish: "stop" }]);
    server = await startReplayServer(answerWith("Ένα"));
    expect(await (await post("/v1/chat/completions", openaiBody())).text()).toContain("Ένα");
    const next = server.goOn(answerWith("Δύο"));
    expect(next.url).toBe(server.url);
    expect(await (await post("/v1/chat/completions", openaiBody())).text()).toContain("Δύο");
    expect([server.player.requests.length, next.player.requests.length]).toEqual([1, 1]);
    expect(next.player).not.toBe(server.player);
  });

  it("answers unknown paths with 404 and other methods with 405", async () => {
    server = await startReplayServer(cassetteOf([{ chunks: [], finish: "stop" }]));
    expect((await fetch(`${server.url}/nope`)).status).toBe(404);
    expect((await fetch(`${server.url}/v1/messages`)).status).toBe(405);
  });
});

describe("replay server: OpenAI-compatible stream", () => {
  it("streams Greek text, ends with usage and [DONE], and records the request", async () => {
    server = await startReplayServer(
      cassetteOf([
        {
          chunks: [
            { type: "text", text: "Η συνάρτηση " },
            { type: "text", text: "σελιδοποιεί." },
          ],
          finish: "stop",
          usage: {
            dialect: "openai",
            prompt_tokens: 1200,
            completion_tokens: 85,
            cached_tokens: 1000,
          },
        },
      ]),
    );
    const response = await post(
      "/v1/chat/completions",
      openaiBody({ stream_options: { include_usage: true } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const events = parseSse(await response.text());
    const text = events
      .filter((event) => event.data !== "[DONE]")
      .map(
        (event) =>
          (JSON.parse(event.data) as { choices: { delta: { content?: string } }[] }).choices[0]
            ?.delta.content ?? "",
      )
      .join("");
    expect(text).toBe("Η συνάρτηση σελιδοποιεί.");
    expect(events[events.length - 1]?.data).toBe("[DONE]");
    expect(events.some((event) => event.data.includes('"finish_reason":"stop"'))).toBe(true);
    const seen = server.player.requests[0]?.request;
    expect(seen?.source).toBe("openai");
    expect(seen?.messages.map((item) => [item.role, item.text])).toEqual([
      ["system", "Είσαι βοηθός."],
      ["user", "Τι κάνει το paginate;"],
    ]);
  });

  it("sends the cached-token usage in the OpenAI shape and reads it back to the same numbers", async () => {
    const spec: UsageSpec = {
      dialect: "openai",
      counts: { prompt_tokens: 1200, completion_tokens: 85, cached_tokens: 1000 },
    };
    server = await startReplayServer(
      cassetteOf([
        {
          chunks: [{ type: "text", text: "ok" }],
          finish: "stop",
          usage: {
            dialect: "openai",
            prompt_tokens: 1200,
            completion_tokens: 85,
            cached_tokens: 1000,
          },
        },
      ]),
    );
    const events = parseSse(await (await post("/v1/chat/completions", openaiBody())).text());
    const usage = usageOfOpenAi(events);
    expect(usage).toEqual({
      prompt_tokens: 1200,
      completion_tokens: 85,
      total_tokens: 1285,
      prompt_tokens_details: { cached_tokens: 1000 },
    });
    expect(normalizeUsage(spec).inputFresh).toBe(200);
  });

  it("leaves cache numbers out for a local server that reports none", async () => {
    server = await startReplayServer(
      cassetteOf([
        {
          chunks: [{ type: "text", text: "ok" }],
          finish: "stop",
          usage: { dialect: "local", prompt_tokens: 640, completion_tokens: 12 },
        },
      ]),
    );
    const usage = usageOfOpenAi(
      parseSse(await (await post("/v1/chat/completions", openaiBody())).text()),
    );
    expect(usage).toEqual({ prompt_tokens: 640, completion_tokens: 12, total_tokens: 652 });
  });

  it("passes tool arguments as the model sent them: pieces, bad JSON, duplicate keys, NaN and one call ID twice", async () => {
    server = await startReplayServer(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "call_1", name: "read_file" },
            { type: "tool_args", text: '{"path":' },
            { type: "tool_args", text: '"src/a.js"}' },
            { type: "tool_call", id: "same", name: "edit_file" },
            { type: "tool_args", text: '{"a":1,"a":2}' },
            { type: "tool_call", id: "same", name: "run_tests" },
            { type: "tool_args", text: '{"n":NaN' },
          ],
          finish: "tool_use",
        },
      ]),
    );
    const events = parseSse(
      await (await post("/v1/chat/completions", openaiBody({ tools: [] }))).text(),
    );
    const calls = new Map<number, { id?: string; arguments: string }>();
    for (const event of events) {
      if (event.data === "[DONE]") continue;
      const parsed = JSON.parse(event.data) as {
        choices: {
          delta: {
            tool_calls?: { index: number; id?: string; function?: { arguments?: string } }[];
          };
        }[];
      };
      for (const call of parsed.choices[0]?.delta.tool_calls ?? []) {
        const entry = calls.get(call.index) ?? { arguments: "" };
        if (call.id !== undefined) entry.id = call.id;
        entry.arguments += call.function?.arguments ?? "";
        calls.set(call.index, entry);
      }
    }
    expect([...calls.values()]).toEqual([
      { id: "call_1", arguments: '{"path":"src/a.js"}' },
      { id: "same", arguments: '{"a":1,"a":2}' },
      { id: "same", arguments: '{"n":NaN' },
    ]);
    expect(events.some((event) => event.data.includes('"finish_reason":"tool_calls"'))).toBe(true);
  });

  it("answers 429 with Retry-After in seconds and the delay in milliseconds", async () => {
    server = await startReplayServer(
      cassetteOf([{ chunks: [], finish: { error: { status: 429, retry_after_ms: 1500 } } }]),
    );
    const response = await post("/v1/chat/completions", openaiBody());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(response.headers.get("retry-after-ms")).toBe("1500");
    expect(((await response.json()) as { error: { type: string } }).error.type).toBe(
      "rate_limit_error",
    );
  });

  it("answers 500 as a server error", async () => {
    server = await startReplayServer(
      cassetteOf([{ chunks: [], finish: { error: { status: 500, message: "boom" } } }]),
    );
    const response = await post("/v1/chat/completions", openaiBody());
    expect(response.status).toBe(500);
    expect(((await response.json()) as { error: { message: string } }).error.message).toBe("boom");
  });

  it("drops the connection in the middle of the text: no finish and no end marker", async () => {
    server = await startReplayServer(
      cassetteOf([{ chunks: [{ type: "text", text: "Το σφά" }], finish: "cut" }]),
    );
    const response = await post("/v1/chat/completions", openaiBody());
    expect(response.status).toBe(200);
    // Read piece by piece: the bytes that arrived before the cut must still be there.
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("no body to read");
    const decoder = new TextDecoder();
    let received = "";
    let ended: "closed" | "dropped" = "closed";
    for (;;) {
      try {
        const next = await reader.read();
        if (next.done) break;
        received += decoder.decode(next.value, { stream: true });
      } catch {
        ended = "dropped";
        break;
      }
    }
    expect(ended).toBe("dropped");
    expect(received).toContain("Το σφά");
    expect(received).not.toContain("[DONE]");
    expect(received).not.toMatch(/"finish_reason":"/);
  });

  it("waits through the injected sleep for each delay and not in real time", async () => {
    const waits: number[] = [];
    server = await startReplayServer(
      cassetteOf([
        {
          chunks: [
            { type: "text", text: "a", delay_ms: 3000 },
            { type: "text", text: "b", delay_ms: 7000 },
          ],
          finish: "stop",
        },
      ]),
      { sleep: async (ms) => void waits.push(ms) },
    );
    await (await post("/v1/chat/completions", openaiBody())).text();
    expect(waits).toEqual([3000, 7000]);
  });

  /** Asks for a slow answer and says what the server did with its wait. */
  async function slowAnswer(): Promise<{ waiting: Promise<AbortSignal>; ended: Promise<void> }> {
    const waiting = Promise.withResolvers<AbortSignal>();
    const ended = Promise.withResolvers<void>();
    server = await startReplayServer(
      cassetteOf([{ chunks: [{ type: "text", text: "a", delay_ms: 60_000 }], finish: "stop" }]),
      {
        sleep: async (ms, signal) => {
          if (signal === undefined) throw new Error("the wait cannot be stopped");
          waiting.resolve(signal);
          await defaultSleep(ms, signal);
          ended.resolve();
        },
      },
    );
    return { waiting: waiting.promise, ended: ended.promise };
  }

  it("stops waiting when the client goes away", async () => {
    const { waiting, ended } = await slowAnswer();
    const controller = new AbortController();
    const asked = fetch(`${server?.url}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify(openaiBody()),
      signal: controller.signal,
    }).then((response) => response.text());
    const signal = await waiting;
    controller.abort();
    await expect(asked).rejects.toThrow();
    await ended;
    expect(signal.aborted).toBe(true);
  });

  it("stops waiting when it is closed", async () => {
    const { waiting, ended } = await slowAnswer();
    const asked = post("/v1/chat/completions", openaiBody()).then((response) => response.text());
    const failed = expect(asked).rejects.toThrow();
    await waiting;
    await server?.close();
    server = undefined;
    await ended;
    await failed;
  });

  it("refuses a body that is not a stream request and an exhausted cassette with stable codes", async () => {
    server = await startReplayServer(
      cassetteOf([{ chunks: [{ type: "text", text: "a" }], finish: "stop" }]),
    );
    const plain = await post("/v1/chat/completions", openaiBody({ stream: false }));
    expect(((await plain.json()) as { error: { code: string } }).error.code).toBe(
      "ERR_REPLAY_STREAM_REQUIRED",
    );
    await (await post("/v1/chat/completions", openaiBody())).text();
    const exhausted = await post("/v1/chat/completions", openaiBody());
    // Not 5xx: clients try those again, and no later try can find a turn.
    expect(exhausted.status).toBe(400);
    expect(((await exhausted.json()) as { error: { code: string } }).error.code).toBe(
      "ERR_REPLAY_EXHAUSTED",
    );
  });

  it("refuses a duplicate key in the request body with the reader's code", async () => {
    server = await startReplayServer(cassetteOf([{ chunks: [], finish: "stop" }]));
    const response = await post(
      "/v1/chat/completions",
      '{"model":"a","model":"b","stream":true,"messages":[]}',
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "ERR_JSON_DUPLICATE_KEY",
    );
  });
});

describe("replay server: Anthropic Messages stream", () => {
  it("streams text and usage in the Anthropic shape: input fields first, output at the end", async () => {
    server = await startReplayServer(
      cassetteOf([
        {
          chunks: [
            { type: "text", text: "Τα tests " },
            { type: "text", text: "περνούν." },
          ],
          finish: "stop",
          usage: {
            dialect: "anthropic",
            input_tokens: 200,
            cache_read_input_tokens: 1000,
            cache_creation_input_tokens: 50,
            output_tokens: 90,
          },
        },
      ]),
    );
    const response = await post("/v1/messages", {
      model: "replay-model",
      max_tokens: 100,
      stream: true,
      system: "Είσαι βοηθός.",
      messages: [{ role: "user", content: [{ type: "text", text: "Τρέξε τα tests" }] }],
    });
    const events = parseSse(await response.text());
    expect(events.map((event) => event.event)).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ]);
    const start = JSON.parse(events[0]?.data ?? "{}") as {
      message: { usage: Record<string, number> };
    };
    expect(start.message.usage).toEqual({
      input_tokens: 200,
      cache_creation_input_tokens: 50,
      cache_read_input_tokens: 1000,
    });
    const delta = JSON.parse(events[5]?.data ?? "{}") as {
      usage: Record<string, number>;
      delta: { stop_reason: string };
    };
    expect(delta.usage).toEqual({ output_tokens: 90 });
    expect(delta.delta.stop_reason).toBe("end_turn");
    expect(server.player.requests[0]?.request.source).toBe("anthropic");
    expect(server.player.requests[0]?.request.messages.map((item) => item.role)).toEqual([
      "system",
      "user",
    ]);
  });

  it("streams tool_use blocks with partial JSON and reports tool_use as the stop reason", async () => {
    server = await startReplayServer(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "toolu_1", name: "read_file" },
            { type: "tool_args", text: '{"path":"src/' },
            { type: "tool_args", text: 'a.js"}' },
          ],
          finish: "tool_use",
        },
      ]),
    );
    const events = parseSse(
      await (
        await post("/v1/messages", {
          model: "replay-model",
          stream: true,
          max_tokens: 10,
          messages: [{ role: "user", content: "x" }],
        })
      ).text(),
    );
    const start = events.find((event) => event.event === "content_block_start");
    expect(JSON.parse(start?.data ?? "{}")).toMatchObject({
      content_block: { type: "tool_use", id: "toolu_1", name: "read_file" },
    });
    const partial = events
      .filter((event) => event.event === "content_block_delta")
      .map((event) => JSON.parse(event.data) as { delta: { partial_json?: string } })
      .map((item) => item.delta.partial_json ?? "");
    expect(partial.join("")).toBe('{"path":"src/a.js"}');
    const delta = events.find((event) => event.event === "message_delta");
    expect(JSON.parse(delta?.data ?? "{}")).toMatchObject({ delta: { stop_reason: "tool_use" } });
  });

  it("answers Anthropic 429 with the error type and Retry-After", async () => {
    server = await startReplayServer(
      cassetteOf([{ chunks: [], finish: { error: { status: 429, retry_after_ms: 4000 } } }]),
    );
    const response = await post("/v1/messages", {
      model: "replay-model",
      stream: true,
      max_tokens: 10,
      messages: [],
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("4");
    expect(((await response.json()) as { error: { type: string } }).error.type).toBe(
      "rate_limit_error",
    );
  });
});

describe("replay server: parsed cassette", () => {
  it("loads a cassette value with the same checks as the file loader", () => {
    expect(() =>
      parseCassette({
        cassette_version: 1,
        name: "x",
        model: { id: "m", provider: "p" },
        turns: [],
      }),
    ).toThrow();
  });
});
