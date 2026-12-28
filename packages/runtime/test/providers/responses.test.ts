/** The third form, `/v1/responses` of OpenAI: what leaves in a request, and what its events say (plan §5.4, H4, H8). */
import type { AssistantMessage, Message, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { afterEach, describe, expect, it } from "vitest";
import { openAiCompatible, openAiResponses } from "../../src/providers/adapter.ts";
import type { Carried } from "../../src/providers/transport.ts";
import type { ModelAttempt, ModelInfo, ModelRequest } from "../../src/providers/types.ts";
import { classify } from "../../src/retry/policy.ts";
import { closeRawServers, rawServer } from "../support/raw-server.ts";
import { adapterFor, read, request, testModel } from "../support/replay.ts";
import {
  added,
  begun,
  bodyOf,
  callOf,
  done,
  over,
  piece,
  type ResponseEvent,
  type ResponsesBody,
  responsesSse,
  thought,
  USAGE,
  whole,
  words,
} from "../support/responses-server.ts";

afterEach(closeRawServers);

const TOOLS = [
  { name: "read", description: "Διαβάζει", parameters: { type: "object", properties: {} } },
] as unknown as Tool[];
const EFFORTS = ["none", "low", "high"] as const;

/** What a request of this kind says at this address. */
async function sentTo(
  baseUrl: string,
  info: Partial<ModelInfo> = {},
  asked: Partial<ModelRequest> = {},
  messages: Message[] = [{ role: "user", content: "Γεια", timestamp: 1 }],
): Promise<ResponsesBody> {
  const server = await rawServer({
    body: responsesSse([begun, ...words(0, "ναι"), over("completed")]),
  });
  const model = { ...testModel, id: "m", ...info };
  const paths: string[] = [];
  // stands in: the kernel, which has the key and asks the real address. This one asks the played server in the place of it.
  const carrier = ({ path, body }: Carried) => {
    paths.push(path);
    return fetch(`${server.url}/${path}`, { method: "POST", body: body ?? "" });
  };
  const adapter = openAiResponses({ id: "far", baseUrl, models: [model], carrier });
  const context = normalizeContext({ systemPrompt: "Σύντομα.", messages, tools: TOOLS });
  await read(adapter.stream(request("", { model, context, ...asked })));
  expect(paths).toEqual(["responses"]);
  const [seen] = server.seen;
  if (seen === undefined) throw new Error("nothing was sent");
  return bodyOf(seen);
}
const OPENAI = "https://api.openai.com/v1";

describe("a request at /v1/responses", () => {
  it("has only what the harness means, and asks the provider to keep nothing", async () => {
    const body = await sentTo(
      OPENAI,
      { efforts: EFFORTS },
      { effort: "high", cache: true, sessionId: "s-1" },
    );
    expect(body).toEqual({
      model: "m",
      input: [
        { role: "system", content: "Σύντομα." },
        { role: "user", content: [{ type: "input_text", text: "Γεια" }] },
      ],
      stream: true,
      store: false,
      max_output_tokens: 1_000,
      tools: [
        {
          ...{ type: "function", name: "read", description: "Διαβάζει" },
          ...{ parameters: { type: "object", properties: {} } },
          // Without a word the provider rewrites the parameters for itself.
          strict: false,
        },
      ],
      reasoning: { effort: "high" },
      include: ["reasoning.encrypted_content"],
      prompt_cache_key: "s-1",
    });
  });

  it.each([OPENAI, "https://models.example/v1", "http://127.0.0.1:9/v1"])(
    "says store: false to %s, whatever else it says",
    async (address) => {
      for (const asked of [{}, { cache: true, sessionId: "s" }, { effort: "none" as const }]) {
        const body = await sentTo(address, { efforts: EFFORTS }, asked);
        expect(body.store).toBe(false);
        for (const name of ["previous_response_id", "conversation", "background", "prompt"])
          expect(body).not.toHaveProperty(name);
      }
    },
  );

  it("names the effort only for a model that takes one, and asks for closed thinking only where there is thinking", async () => {
    expect(await sentTo(OPENAI)).not.toHaveProperty("reasoning");
    // A model that does not think refuses a request that asks for its thinking.
    expect(await sentTo(OPENAI)).not.toHaveProperty("include");
    const none = await sentTo(OPENAI, { efforts: EFFORTS }, { effort: "none" });
    expect(none.reasoning).toEqual({ effort: "none" });
    expect(none).not.toHaveProperty("include");
    const low = await sentTo(OPENAI, { efforts: ["low"] }, { effort: "low" });
    expect(low.reasoning).toEqual({ effort: "low" });
    expect(low.include).toEqual(["reasoning.encrypted_content"]);
  });

  it("names the session only where a cache is asked for", async () => {
    expect(await sentTo(OPENAI, {}, { sessionId: "s-1" })).not.toHaveProperty("prompt_cache_key");
  });

  it("carries a picture inline, and only to a model of which somebody has said what one costs", async () => {
    const picture = { type: "image" as const, data: "QUJD", mimeType: "image/png" };
    const talk: Message[] = [{ role: "user", content: [picture], timestamp: 1 }];
    const [, seen] = (await sentTo(OPENAI, { mostTokensPerPicture: 1_600 }, {}, talk)).input;
    expect(seen?.content).toEqual([
      { type: "input_image", detail: "auto", image_url: "data:image/png;base64,QUJD" },
    ]);
    expect(JSON.stringify(await sentTo(OPENAI, {}, {}, talk))).not.toContain("QUJD");
  });

  // OpenAI rejects an answer of less than 16 tokens here, and the vendor client raises the limit to that
  // (node_modules: @earendil-works/pi-ai, dist/api/openai-responses.js, `OPENAI_RESPONSES_MIN_OUTPUT_TOKENS`, pi issue 6265).
  it("asks for no answer of less than 16 tokens: the budget for it is the least that is sent", async () => {
    const body = await sentTo(
      OPENAI,
      {},
      { maxOutputTokens: 5, admit: async () => ({ chargeId: "c", maxOutputTokens: 40 }) },
    );
    expect(body.max_output_tokens).toBe(16);
  });

  it("sends nothing when the budget leaves less than 16 tokens for the answer", async () => {
    const server = await rawServer({
      body: responsesSse([begun, ...words(0, "ναι"), over("completed")]),
    });
    const attempt = adapterFor("openai-responses", server.url).stream(
      request("x", { admit: async () => ({ chargeId: "c", maxOutputTokens: 5 }) }),
    );
    const { message } = await read(attempt);
    expect(message.stopReason).toBe("error");
    expect(attempt.http()).toBeNull();
    expect(server.seen).toHaveLength(0);
  });

  it("is another form than the one that shares its address, and no thinking goes from one to the other", () => {
    const options = { id: "x", baseUrl: OPENAI, models: [] };
    expect(openAiResponses(options).dialects).toEqual(["openai-responses"]);
    expect(openAiCompatible(options).dialects).toEqual(["openai-completions"]);
  });
});

const played = async (
  ...events: ResponseEvent[]
): Promise<ModelAttempt & { said: AssistantMessage }> => {
  const server = await rawServer({ body: responsesSse(events) });
  const attempt = adapterFor("openai-responses", server.url).stream(request("x"));
  const { message } = await read(attempt);
  return { ...attempt, said: message };
};
const textOf = ({ content }: AssistantMessage) =>
  content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

describe("the stream of /v1/responses", () => {
  it("gives several calls of one answer, also when their pieces come mixed", async () => {
    const attempt = await played(
      begun,
      ...thought(0, "rs_1", "gAAAA"),
      added(1, callOf(1)),
      added(2, callOf(2)),
      piece(1, '{"path":'),
      piece(2, '{ "path": "β.md"'),
      piece(1, '"α.md"}'),
      whole(1, '{"path":"α.md"}'),
      piece(2, " }"),
      done(1, callOf(1, '{"path":"α.md"}')),
      whole(2, '{ "path": "β.md" }'),
      done(2, callOf(2, '{ "path": "β.md" }')),
      over("completed"),
    );
    // The arguments stay as the model wrote them, and the ID is the one that the result has to name.
    expect(attempt.wire()).toMatchObject({ ended: true, finish: "completed", cutByLength: false });
    const call = { name: "read", complete: true, mixed: false };
    expect(attempt.wire().calls).toEqual([
      { id: "call_1", args: '{"path":"α.md"}', ...call },
      { id: "call_2", args: '{ "path": "β.md" }', ...call },
    ]);
    expect(attempt.said.stopReason).toBe("toolUse");
  });

  it("takes a call that comes whole, without a piece of it", async () => {
    const attempt = await played(begun, done(0, callOf(1, "{}")), over("completed"));
    expect(attempt.wire().calls).toMatchObject([{ id: "call_1", args: "{}", complete: true }]);
    const early = await played(
      begun,
      added(0, callOf(1, '{"a":1}')),
      done(0, callOf(1, '{"a":1}')),
      over("completed"),
    );
    expect(early.wire().calls).toMatchObject([{ args: '{"a":1}', complete: true, mixed: false }]);
  });

  it.each<[string, ResponseEvent[]]>([
    [
      "a piece after the end of the call",
      [added(0, callOf(1)), piece(0, "{}"), done(0, callOf(1, "{}")), piece(0, "{}")],
    ],
    [
      "a second call at the same place",
      [added(0, callOf(1)), piece(0, "{}"), added(0, callOf(2)), done(0, callOf(1, "{}"))],
    ],
    [
      "another call at the end than at the beginning",
      [added(0, callOf(1)), piece(0, "{}"), done(0, callOf(2, "{}"))],
    ],
    [
      "another tool at the end than at the beginning",
      [added(0, callOf(1)), piece(0, "{}"), done(0, callOf(1, "{}", { name: "write" }))],
    ],
    [
      "other arguments at the end than in the pieces",
      [
        added(0, callOf(1)),
        piece(0, '{"a":1}'),
        whole(0, '{"a":2}'),
        done(0, callOf(1, '{"a":2}')),
      ],
    ],
    [
      "other arguments in the last word alone",
      [added(0, callOf(1)), piece(0, '{"a":1}'), done(0, callOf(1, '{"a":2}'))],
    ],
  ])("marks a call that nobody can take apart: %s", async (_title, events) => {
    const attempt = await played(begun, ...events, over("completed"));
    expect(attempt.wire().calls.map(({ mixed }) => mixed)).toEqual([true]);
  });

  it("counts a call of a kind that nobody has offered, so that an answer with it is not taken as the last word", async () => {
    const strange = { type: "custom_tool_call", id: "ctc_1", call_id: "c", name: "x", input: "ls" };
    const attempt = await played(
      begun,
      ...words(0, "Το κάνω."),
      done(1, strange),
      over("completed"),
    );
    expect(attempt.wire().calls).toMatchObject([{ id: "c", name: "x", args: "ls" }]);
  });

  it("gives the words of a refusal as words of the model", async () => {
    const attempt = await played(begun, ...words(0, "Δεν μπορώ.", "refusal"), over("completed"));
    expect(textOf(attempt.said)).toBe("Δεν μπορώ.");
    expect(attempt.wire()).toMatchObject({ ended: true, calls: [] });
  });

  it("says that the limit has cut an answer, and calls no call of it complete", async () => {
    const attempt = await played(
      begun,
      added(0, callOf(1)),
      piece(0, '{"path":"α"}'),
      done(0, callOf(1, '{"path":"α"}', { status: "incomplete" })),
      over("incomplete", { incomplete_details: { reason: "max_output_tokens" } }),
    );
    const finish = "max_output_tokens";
    expect(attempt.wire()).toMatchObject({ ended: true, cutByLength: true, finish });
    expect(attempt.wire().calls).toMatchObject([{ complete: false }]);
    expect(attempt.said.stopReason).toBe("length");
  });

  it.each(["content_filter", "reasoning_deadline_exceeded", "a_word_of_tomorrow"])(
    "is not asked again when the provider has stopped the answer: %s",
    async (reason) => {
      const stop = over("incomplete", { incomplete_details: { reason } });
      const attempt = await played(begun, ...words(0, "Μισή"), stop);
      expect(attempt.wire()).toMatchObject({ ended: true, cutByLength: false, finish: reason });
      const failure = classify(attempt, attempt.said.errorMessage ?? "", false);
      expect(failure).toMatchObject({ kind: null, reason: "provider_stopped" });
      expect(attempt.said.errorMessage).toContain(reason);
    },
  );

  it.each([
    ["server_error", "cut"],
    ["rate_limit_exceeded", "cut"],
    [null, "cut"],
    ["invalid_prompt", null],
    ["bio_policy", null],
  ])(
    "fails in the middle with %s, and that decides whether it is asked again",
    async (code, kind) => {
      const error = code === null ? null : { code, message: "The model has an error." };
      const failed = over("failed", { error, usage: null });
      const attempt = await played(begun, ...words(0, "Μισή"), failed);
      expect(attempt.said.stopReason).toBe("error");
      expect(attempt.wire().usage).toBeNull();
      expect(classify(attempt, "", false).kind).toBe(kind);
    },
  );

  it("is cut by an error between its events, and by an end without its last event", async () => {
    // The example of the page, word for word.
    const error = {
      type: "error",
      code: "ERR_SOMETHING",
      message: "Something went wrong",
      param: null,
    };
    for (const events of [[error], []]) {
      const attempt = await played(begun, added(0, callOf(1)), piece(0, "{}"), ...events);
      expect(attempt.said.stopReason).toBe("error");
      expect(attempt.wire()).toMatchObject({ ended: false, finish: null, usage: null });
      expect(attempt.wire().calls).toMatchObject([{ complete: false }]);
      expect(classify(attempt, "", false).kind).toBe("cut");
    }
  });

  it("is cut when it ends and one of its calls has not", async () => {
    const open = [added(0, callOf(1)), piece(0, "{}"), whole(0, "{}")];
    const attempt = await played(begun, ...open, over("completed"));
    expect(attempt.wire()).toMatchObject({ ended: false, calls: [{ complete: false }] });
    expect(classify(attempt, "", false).kind).toBe("cut");
  });

  it("counts cached tokens, tokens written to the cache and thinking", async () => {
    const attempt = await played(begun, ...words(0, "ναι"), over("completed"));
    expect(attempt.wire().usage).toEqual({
      inputTotal: USAGE.input_tokens,
      inputCached: 32,
      inputFresh: 43,
      cacheWrite: 8,
      output: 1_186,
      reasoning: 1_024,
    });
    const bare = { input_tokens: 5, output_tokens: 2, total_tokens: 7 };
    const plain = await played(begun, ...words(0, "ναι"), over("completed", { usage: bare }));
    // A server that says nothing about its cache has an unknown one, and not an empty one.
    expect(plain.wire().usage).toMatchObject({ inputTotal: 5, inputCached: null, output: 2 });
    const silent = await played(begun, ...words(0, "ναι"), over("completed", { usage: null }));
    expect(silent.wire().usage).toBeNull();
  });
});
