import { describe, expect, it } from "vitest";
import { createReplayStream } from "../src/replay/stream.ts";
import { cassetteOf, collect, lastOf, testModel, userContext } from "./support.ts";

const openai = {
  dialect: "openai",
  prompt_tokens: 1200,
  completion_tokens: 85,
  cached_tokens: 1000,
};

describe("replay stream: text and usage", () => {
  it("plays Greek text as start, deltas and done, with the usage of the dialect", async () => {
    const replay = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "text", text: "Γεια " },
            { type: "text", text: "σου" },
          ],
          finish: "stop",
          usage: openai,
        },
      ]),
    );
    const events = await collect(replay(testModel, userContext("Γεια")));
    expect(events.map((event) => event.type)).toEqual([
      "start",
      "text_start",
      "text_delta",
      "text_delta",
      "text_end",
      "done",
    ]);
    const done = lastOf(events);
    if (done.type !== "done") throw new Error("expected done");
    expect(done.reason).toBe("stop");
    expect(done.message.content).toEqual([{ type: "text", text: "Γεια σου" }]);
    expect(done.message.usage).toMatchObject({
      input: 200,
      cacheRead: 1000,
      output: 85,
      totalTokens: 1285,
    });
  });

  it("plays thinking as its own block", async () => {
    const replay = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "thinking", text: "σκέψη" },
            { type: "text", text: "ok" },
          ],
          finish: "stop",
        },
      ]),
    );
    const events = await collect(replay(testModel, userContext("x")));
    expect(events.map((event) => event.type)).toContain("thinking_end");
    const done = lastOf(events);
    if (done.type !== "done") throw new Error("expected done");
    expect(done.message.content[0]).toEqual({ type: "thinking", thinking: "σκέψη" });
  });

  it("maps tool_use and length to the Pi stop reasons", async () => {
    const tool = createReplayStream(cassetteOf([{ chunks: [], finish: "tool_use" }]));
    expect(lastOf(await collect(tool(testModel, userContext("x")))).type).toBe("done");
    const reason = await collect(tool(testModel, userContext("x")));
    expect(lastOf(reason)).toMatchObject({ type: "error" });
    const length = createReplayStream(
      cassetteOf([{ chunks: [{ type: "text", text: "a" }], finish: "length" }]),
    );
    const done = lastOf(await collect(length(testModel, userContext("x"))));
    expect(done).toMatchObject({ type: "done", reason: "length" });
  });
});

describe("replay stream: tool calls", () => {
  it("parses two tool calls with arguments that arrive in pieces", async () => {
    const replay = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "call_1", name: "read_file" },
            { type: "tool_args", text: '{"path":' },
            { type: "tool_args", text: '"src/a.js"}' },
            { type: "tool_call", id: "call_2", name: "run_tests" },
            { type: "tool_args", text: "{}" },
          ],
          finish: "tool_use",
        },
      ]),
    );
    const done = lastOf(await collect(replay(testModel, userContext("x"))));
    if (done.type !== "done") throw new Error("expected done");
    expect(done.reason).toBe("toolUse");
    expect(done.message.content).toEqual([
      { type: "toolCall", id: "call_1", name: "read_file", arguments: { path: "src/a.js" } },
      { type: "toolCall", id: "call_2", name: "run_tests", arguments: {} },
    ]);
  });

  it("keeps bad JSON as argumentsError and never as a silent object", async () => {
    const replay = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "c", name: "t" },
            { type: "tool_args", text: '{"path": "a",' },
          ],
          finish: "tool_use",
        },
      ]),
    );
    const done = lastOf(await collect(replay(testModel, userContext("x"))));
    if (done.type !== "done") throw new Error("expected done");
    const call = done.message.content[0];
    expect(call).toMatchObject({ type: "toolCall", arguments: {} });
    expect(String((call as { argumentsError?: string }).argumentsError)).toMatch(
      /^ERR_JSON_SYNTAX/,
    );
  });

  it("refuses duplicate JSON keys and NaN in the arguments", async () => {
    const dup = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "c", name: "t" },
            { type: "tool_args", text: '{"a":1,"a":2}' },
          ],
          finish: "tool_use",
        },
      ]),
    );
    const nan = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "c", name: "t" },
            { type: "tool_args", text: '{"n":NaN}' },
          ],
          finish: "tool_use",
        },
      ]),
    );
    const dupDone = lastOf(await collect(dup(testModel, userContext("x"))));
    const nanDone = lastOf(await collect(nan(testModel, userContext("x"))));
    if (dupDone.type !== "done" || nanDone.type !== "done") throw new Error("expected done");
    expect(dupDone.message.content[0]).toMatchObject({
      argumentsError: expect.stringMatching(/^ERR_JSON_DUPLICATE_KEY/),
    });
    expect(nanDone.message.content[0]).toMatchObject({
      argumentsError: expect.stringMatching(/^ERR_JSON_NUMBER/),
    });
  });

  it("emits two calls with the same ID as the model sent them, so the caller can refuse them", async () => {
    const replay = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "same", name: "a" },
            { type: "tool_args", text: "{}" },
            { type: "tool_call", id: "same", name: "b" },
            { type: "tool_args", text: "{}" },
          ],
          finish: "tool_use",
        },
      ]),
    );
    const done = lastOf(await collect(replay(testModel, userContext("x"))));
    if (done.type !== "done") throw new Error("expected done");
    const ids = done.message.content.map((part) => (part.type === "toolCall" ? part.id : ""));
    expect(ids).toEqual(["same", "same"]);
  });
});

describe("replay stream: failures", () => {
  it("ends a cut text with ERR_PROVIDER_CUT and keeps the text that arrived", async () => {
    const replay = createReplayStream(
      cassetteOf([{ chunks: [{ type: "text", text: "Το σφά" }], finish: "cut" }]),
    );
    const events = await collect(replay(testModel, userContext("x")));
    const last = lastOf(events);
    if (last.type !== "error") throw new Error("expected error");
    expect(last.reason).toBe("error");
    expect(last.error.errorMessage).toMatch(/^ERR_PROVIDER_CUT/);
    expect(last.error.content).toEqual([{ type: "text", text: "Το σφά" }]);
  });

  it("marks a whole tool call too when the answer breaks off after it", async () => {
    const replay = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "c1", name: "edit_file" },
            { type: "tool_args", text: '{"path":"a"}' },
            { type: "text", text: "και μετά" },
          ],
          finish: "cut",
        },
      ]),
    );
    const last = lastOf(await collect(replay(testModel, userContext("x"))));
    if (last.type !== "error") throw new Error("expected error");
    expect(last.error.content[0]).toMatchObject({
      type: "toolCall",
      arguments: { path: "a" },
      argumentsError: expect.stringContaining("ERR_PROVIDER_CUT"),
    });
  });

  it("marks a tool call cut inside its arguments as not complete", async () => {
    const replay = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "tool_call", id: "c", name: "edit_file" },
            { type: "tool_args", text: '{"path":"a' },
          ],
          finish: "cut",
        },
      ]),
    );
    const last = lastOf(await collect(replay(testModel, userContext("x"))));
    if (last.type !== "error") throw new Error("expected error");
    expect(last.error.content[0]).toMatchObject({
      type: "toolCall",
      argumentsError: expect.stringMatching(/^ERR_PROVIDER_CUT/),
    });
  });

  it("answers 429 with the retry delay and no start event", async () => {
    const replay = createReplayStream(
      cassetteOf([{ chunks: [], finish: { error: { status: 429, retry_after_ms: 2000 } } }]),
    );
    const events = await collect(replay(testModel, userContext("x")));
    expect(events.map((event) => event.type)).toEqual(["error"]);
    const last = lastOf(events);
    if (last.type !== "error") throw new Error("expected error");
    expect(last.error.errorMessage).toBe(
      "ERR_PROVIDER_RATE_LIMITED: HTTP 429: the provider returned an error; retry after 2000 ms",
    );
  });

  it("answers 500 with ERR_PROVIDER_SERVER", async () => {
    const replay = createReplayStream(
      cassetteOf([{ chunks: [], finish: { error: { status: 500, message: "boom" } } }]),
    );
    const last = lastOf(await collect(replay(testModel, userContext("x"))));
    expect(last).toMatchObject({
      type: "error",
      error: { errorMessage: "ERR_PROVIDER_SERVER: HTTP 500: boom" },
    });
  });

  it("never throws: an exhausted cassette ends with ERR_REPLAY_EXHAUSTED", async () => {
    const replay = createReplayStream(
      cassetteOf([{ chunks: [{ type: "text", text: "a" }], finish: "stop" }]),
    );
    await collect(replay(testModel, userContext("x")));
    const second = lastOf(await collect(replay(testModel, userContext("x"))));
    expect(second).toMatchObject({
      type: "error",
      error: { errorMessage: expect.stringMatching(/^ERR_REPLAY_EXHAUSTED/) },
    });
  });
});

describe("replay stream: time and abort", () => {
  it("waits for each delay through the injected sleep, not the clock", async () => {
    const waits: number[] = [];
    const replay = createReplayStream(
      cassetteOf([
        {
          chunks: [
            { type: "text", text: "a", delay_ms: 250 },
            { type: "text", text: "b", delay_ms: 500 },
          ],
          finish: "stop",
        },
      ]),
      { sleep: async (ms) => void waits.push(ms) },
    );
    await collect(replay(testModel, userContext("x")));
    expect(waits).toEqual([250, 500]);
  });

  it("stops at an abort signal with reason aborted", async () => {
    const controller = new AbortController();
    const replay = createReplayStream(
      cassetteOf([{ chunks: [{ type: "text", text: "a", delay_ms: 10_000 }], finish: "stop" }]),
      { sleep: async () => controller.abort() },
    );
    const events = await collect(
      replay(testModel, userContext("x"), { signal: controller.signal }),
    );
    const last = lastOf(events);
    expect(last).toMatchObject({ type: "error", reason: "aborted" });
  });

  it("reports no usage for an aborted answer: the count comes at its end", async () => {
    const controller = new AbortController();
    const replay = createReplayStream(
      cassetteOf([
        { chunks: [{ type: "text", text: "a", delay_ms: 5 }], finish: "stop", usage: openai },
      ]),
      { sleep: async () => controller.abort() },
    );
    const last = lastOf(
      await collect(replay(testModel, userContext("x"), { signal: controller.signal })),
    );
    expect(last).toMatchObject({ type: "error", error: { usage: { totalTokens: 0 } } });
  });

  it.each([
    ["with content", { chunks: [{ type: "text", text: "a" }], finish: "stop" }],
    ["without content", { chunks: [], finish: "stop" }],
    ["that is an HTTP error", { chunks: [], finish: { error: { status: 429 } } }],
  ])(
    "sends nothing when the signal was aborted before: a turn %s stays unused",
    async (_t, turn) => {
      const replay = createReplayStream(cassetteOf([turn]));
      const events = await collect(
        replay(testModel, userContext("x"), { signal: AbortSignal.abort() }),
      );
      expect(lastOf(events)).toMatchObject({ type: "error", reason: "aborted" });
      expect(replay.player.requests).toEqual([]);
      expect(replay.player.remaining()).toBe(1);
    },
  );
});

describe("replay stream: choosing turns and recording requests", () => {
  it("finds Greek text of a when in both Unicode forms", async () => {
    for (const form of ["NFC", "NFD"]) {
      const replay = createReplayStream(
        cassetteOf([
          { when: { contains: "άλλο" }, chunks: [], finish: "stop" },
          { when: { contains: "Σύνοψη".normalize("NFC") }, chunks: [], finish: "stop" },
          { when: { contains: "Σύνοψη".normalize("NFD") }, chunks: [], finish: "stop" },
        ]),
      );
      await collect(replay(testModel, userContext("Σύνοψη τώρα".normalize(form))));
      await collect(replay(testModel, userContext("Σύνοψη τώρα".normalize(form))));
      const turns = replay.player.requests.map((entry) => [entry.matched, entry.turnIndex]);
      expect(turns, form).toEqual([
        [true, 1],
        [true, 2],
      ]);
    }
  });

  it("plays the first unused turn whose when fits, else the next unused one, and records the request", async () => {
    const replay = createReplayStream(
      cassetteOf([
        {
          when: { last_role: "tool" },
          chunks: [{ type: "text", text: "after tool" }],
          finish: "stop",
        },
        {
          when: { contains: "Σύνοψη" },
          chunks: [{ type: "text", text: "summary" }],
          finish: "stop",
        },
      ]),
    );
    const first = lastOf(await collect(replay(testModel, userContext("Σύνοψη τώρα"))));
    if (first.type !== "done") throw new Error("expected done");
    expect(first.message.content).toEqual([{ type: "text", text: "summary" }]);
    const second = lastOf(await collect(replay(testModel, userContext("άλλο"))));
    if (second.type !== "done") throw new Error("expected done");
    expect(second.message.content).toEqual([{ type: "text", text: "after tool" }]);
    expect(replay.player.requests.map((entry) => [entry.matched, entry.turnIndex])).toEqual([
      [true, 1],
      [false, 0],
    ]);
    expect(replay.player.requests[0]?.request.messages.at(-1)?.text).toBe("Σύνοψη τώρα");
    expect(replay.player.requests[0]?.request.messages[0]).toMatchObject({ role: "system" });
  });

  it("tells the words of the system prompt apart from the words of the conversation", async () => {
    const says = (text: string) => ({ chunks: [{ type: "text", text }], finish: "stop" });
    const replay = createReplayStream(
      cassetteOf([
        { when: { contains: "κανόνας" }, ...says("said") },
        { when: { system_contains: "κανόνας".normalize("NFD") }, ...says("learned") },
        says("neither"),
      ]),
    );
    const asked = async (systemPrompt: string, text: string) => {
      await collect(replay(testModel, userContext(text, systemPrompt)));
      return replay.player.requests.at(-1)?.turnIndex;
    };
    expect(await asked("Ένας κανόνας.", "άλλο")).toBe(1);
    expect(await asked("τίποτα", "Ποιος κανόνας;")).toBe(0);
    expect(await asked("Ένας κανόνας.", "άλλο")).toBe(2);
  });
});
