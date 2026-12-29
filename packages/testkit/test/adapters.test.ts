/**
 * One cassette must mean the same in both front ends (plan §11.3). Each case is played by the in-process
 * stream and, through the replay server, by Pi's real adapters for the three streamed APIs. Pi's adapters
 * are the reference: a harness that works with the stream must work with a real provider too.
 */
import type {
  AssistantMessage,
  AssistantMessageEvent,
  SimpleStreamOptions,
  Usage,
} from "@earendil-works/pi-ai";
import { stream as anthropicMessages } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as openaiCompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { stream as openaiResponses } from "@earendil-works/pi-ai/api/openai-responses";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { describe, expect, it } from "vitest";
import type { ReplayPlayer } from "../src/replay/player.ts";
import { startReplayServer } from "../src/replay/server.ts";
import { createReplayStream } from "../src/replay/stream.ts";
import {
  anthropicModel,
  cassetteOf,
  collect,
  lastOf,
  responsesModel,
  testModel,
  userContext,
} from "./support.ts";

interface Played {
  /** Event types, with a run of equal ones shown once: adapters cut the pieces in their own way. */
  types: string[];
  message: AssistantMessage;
}

function playedOf(events: AssistantMessageEvent[]): Played {
  const last = lastOf(events);
  if (last.type !== "done" && last.type !== "error") throw new Error(`ended with ${last.type}`);
  return {
    types: events.map((event) => event.type).filter((type, index, all) => type !== all[index - 1]),
    message: last.type === "done" ? last.message : last.error,
  };
}

const FRONT_ENDS = ["stream", "openai", "openai-responses", "anthropic"] as const;
type FrontEnd = (typeof FRONT_ENDS)[number];

interface Session {
  player: ReplayPlayer;
  ask(options?: SimpleStreamOptions): Promise<Played>;
}

/** Opens the cassette behind one front end, runs the body, and closes it again. */
async function withFrontEnd<T>(
  front: FrontEnd,
  turns: unknown[],
  body: (session: Session) => Promise<T>,
): Promise<T> {
  const cassette = cassetteOf(turns);
  const context = userContext("Γεια");
  if (front === "stream") {
    const replay = createReplayStream(cassette);
    return body({
      player: replay.player,
      ask: async (options) => playedOf(await collect(replay(testModel, context, options))),
    });
  }
  const server = await startReplayServer(cassette);
  const openai = { ...testModel, baseUrl: `${server.url}/v1` };
  const responses = { ...responsesModel, baseUrl: `${server.url}/v1` };
  const anthropic = { ...anthropicModel, baseUrl: server.url };
  try {
    return await body({
      player: server.player,
      ask: async (extra) => {
        const options = { apiKey: "not-a-key", ...extra };
        return playedOf(
          await collect(
            front === "openai"
              ? openaiCompletions(openai, context, options)
              : front === "openai-responses"
                ? openaiResponses(responses, context, options)
                : anthropicMessages(anthropic, context, options),
          ),
        );
      },
    });
  } finally {
    await server.close();
  }
}

function play(front: FrontEnd, turn: unknown): Promise<Played> {
  return withFrontEnd(front, [turn], (session) => session.ask({ maxRetries: 0 }));
}

const text = (value: string) => ({ type: "text", text: value });
const call = (id: string, name: string) => ({ type: "tool_call", id, name });
const args = (value: string) => ({ type: "tool_args", text: value });
const onEach = (names: readonly FrontEnd[] = FRONT_ENDS) => names.map((front) => ({ front }));

describe.each(onEach())("usage through $front", ({ front }) => {
  const usageOf = async (usage: Record<string, unknown>): Promise<Usage> =>
    (await play(front, { chunks: [text("ok")], finish: "stop", usage })).message.usage;

  // A known total must never become 0, whether the provider says what came from the cache or not.
  it.each([
    [
      "a local server",
      { dialect: "local", prompt_tokens: 640, completion_tokens: 12 },
      { input: 640, output: 12, cacheRead: 0, cacheWrite: 0, totalTokens: 652 },
    ],
    [
      "OpenAI without cache fields",
      { dialect: "openai", prompt_tokens: 900, completion_tokens: 12 },
      { input: 900, output: 12, cacheRead: 0, cacheWrite: 0, totalTokens: 912 },
    ],
    [
      "OpenAI with a cache",
      { dialect: "openai", prompt_tokens: 900, completion_tokens: 12, cached_tokens: 700 },
      { input: 200, output: 12, cacheRead: 700, cacheWrite: 0, totalTokens: 912 },
    ],
    [
      "Anthropic without cache fields",
      { dialect: "anthropic", input_tokens: 900, output_tokens: 12 },
      { input: 900, output: 12, cacheRead: 0, cacheWrite: 0, totalTokens: 912 },
    ],
    [
      "Anthropic with cache reads only",
      {
        dialect: "anthropic",
        input_tokens: 200,
        output_tokens: 12,
        cache_read_input_tokens: 1000,
      },
      { input: 200, output: 12, cacheRead: 1000, cacheWrite: 0, totalTokens: 1212 },
    ],
    [
      "Gemini with a cache and thoughts",
      {
        dialect: "gemini",
        promptTokenCount: 900,
        cachedContentTokenCount: 700,
        candidatesTokenCount: 12,
        thoughtsTokenCount: 5,
      },
      { input: 200, output: 17, cacheRead: 700, cacheWrite: 0, totalTokens: 917 },
    ],
  ])("keeps the tokens of %s", async (_title, usage, expected) => {
    expect(await usageOf(usage)).toMatchObject(expected);
  });

  it("keeps every token of Anthropic with cache reads and writes", async () => {
    const usage = await usageOf({
      dialect: "anthropic",
      input_tokens: 200,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 50,
      output_tokens: 12,
    });
    // The OpenAI answer has no field for cache writes, so they count as fresh input there.
    const split = front === "openai" ? [250, 0] : [200, 50];
    expect([usage.input, usage.cacheWrite]).toEqual(split);
    expect(usage).toMatchObject({ cacheRead: 1000, output: 12, totalTokens: 1262 });
  });
});

describe("reasoning tokens", () => {
  it.each(onEach(["stream", "openai", "openai-responses"]))(
    "are reported by $front",
    async ({ front }) => {
      const usage = {
        dialect: "openai",
        prompt_tokens: 9,
        completion_tokens: 12,
        reasoning_tokens: 5,
      };
      const played = await play(front, { chunks: [text("ok")], finish: "stop", usage });
      expect(played.message.usage).toMatchObject({ output: 12, reasoning: 5 });
    },
  );
});

describe.each(onEach())("a cut connection through $front", ({ front }) => {
  it.each([
    ["inside a text", [text("Το σφά")], ["start", "text_start", "text_delta", "error"]],
    [
      "inside a thought",
      [{ type: "thinking", text: "σκέ" }],
      ["start", "thinking_start", "thinking_delta", "error"],
    ],
    [
      "inside tool arguments",
      [call("c1", "edit"), args('{"path":"a')],
      ["start", "toolcall_start", "toolcall_delta", "error"],
    ],
    [
      "after tool arguments that look complete",
      [call("c1", "edit"), args('{"path":"a"}')],
      ["start", "toolcall_start", "toolcall_delta", "error"],
    ],
    ["before anything arrived", [], ["start", "error"]],
  ])("%s never ends the open block, and may be tried again", async (_title, chunks, types) => {
    const usage = { dialect: "openai", prompt_tokens: 9, completion_tokens: 12 };
    const played = await play(front, { chunks, finish: "cut", usage });
    expect(played.types).toEqual(types);
    expect(played.message.stopReason).toBe("error");
    expect(isRetryableAssistantError(played.message)).toBe(true);
    // The output count comes at the end of a response, and this one had no end.
    expect(played.message.usage.output).toBe(0);
  });

  it("ends the blocks that arrived whole", async () => {
    const chunks = [text("Διαβάζω."), call("c1", "edit"), args('{"path":"a')];
    const played = await play(front, { chunks, finish: "cut" });
    expect(played.types.includes("toolcall_end")).toBe(false);
    expect(played.message.content[0]).toMatchObject({ type: "text", text: "Διαβάζω." });
  });
});

describe.each(onEach())("a complete answer through $front", ({ front }) => {
  it.each([
    ["no argument text", []],
    ["only spaces", [args("  ")]],
    ["an empty object", [args("{}")]],
  ])("reads a tool call with %s as {}", async (_title, chunks) => {
    const played = await play(front, {
      chunks: [call("c1", "status"), ...chunks],
      finish: "tool_use",
    });
    expect(played.message.stopReason).toBe("toolUse");
    // In this form a call has two IDs, and Pi keeps both of them in one.
    const id = front === "openai-responses" ? "c1|fc_replay_1_0" : "c1";
    expect(played.message.content).toEqual([
      { type: "toolCall", id, name: "status", arguments: {} },
    ]);
  });

  it("keeps arguments that were cut by the length limit as an error", async () => {
    const chunks = [call("c1", "edit"), args('{"path":"a')];
    const played = await play(front, { chunks, finish: "length" });
    expect(played.message.stopReason).toBe("length");
    expect(played.message.content[0]).toMatchObject({
      arguments: {},
      argumentsError: expect.any(String),
    });
  });
});

describe.each(onEach())("an HTTP error through $front", ({ front }) => {
  it.each([
    [400, false],
    [401, false],
    [403, false],
    [404, false],
    [429, true],
    [500, true],
    [503, true],
  ])("%i may be tried again: %s", async (status, retryable) => {
    const played = await play(front, { chunks: [], finish: { error: { status } } });
    expect(played.message.stopReason).toBe("error");
    expect(played.message.errorMessage).toContain(String(status));
    expect(isRetryableAssistantError(played.message)).toBe(retryable);
  });
});

describe.each(onEach())("requests through $front", ({ front }) => {
  const answer = { chunks: [text("ok")], finish: "stop" };

  it("get an error that is not worth a retry when the cassette has no turn left", async () => {
    await withFrontEnd(front, [answer], async ({ ask, player }) => {
      await ask();
      const { message } = await ask({ maxRetries: 2 });
      expect(message.errorMessage).toContain("no turn left");
      expect(isRetryableAssistantError(message)).toBe(false);
      // The adapter did not try again by itself either.
      expect(player.requests).toHaveLength(2);
    });
  });

  it("are recorded with their options", async () => {
    await withFrontEnd(front, [answer], async ({ ask, player }) => {
      await ask({ maxTokens: 77, temperature: 0.5 });
      expect(player.requests[0]?.request.options).toEqual({ maxTokens: 77, temperature: 0.5 });
    });
  });
});
