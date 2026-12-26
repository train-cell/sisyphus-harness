/** What the servers with the OpenAI form want to be told differently, each at its own address (plan H8, §16.4). */
import { randomBytes } from "node:crypto";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { SessionTrees } from "../../src/interaction/tree.ts";
import type { ContextDoor } from "../../src/loop/ports.ts";
import { openAiCompatible } from "../../src/providers/adapter.ts";
import type { Carried } from "../../src/providers/transport.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import {
  closeRawServers,
  openaiSse,
  piece,
  type RawServer,
  rawServer,
} from "../support/raw-server.ts";
import { read, request, testModel } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, sharedKernel } from "../support/task.ts";
import { user } from "../support/worker-extras.ts";

afterEach(async () => {
  await closePlaces();
  await closeRawServers();
});
afterAll(closeTasks);

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";
const OPENROUTER = "https://openrouter.ai/api/v1";

type Sent = {
  readonly messages: readonly {
    readonly role: string;
    readonly content?: unknown;
    readonly tool_calls?: readonly Record<string, unknown>[];
  }[];
  readonly [name: string]: unknown;
};

const sentTo = (server: RawServer, at = 0): Sent => JSON.parse(server.seen[at]?.body ?? "null");

/** An adapter for this address. */
function throughPlayed(baseUrl: string, server: RawServer, id = "gemini-4"): ProviderAdapter {
  // stands in: the kernel, which has the key and asks the real address. This one asks the played server in the place of it.
  const carrier = ({ path, body }: Carried) =>
    fetch(`${server.url}/${path}`, { method: "POST", body: body ?? "" });
  return openAiCompatible({
    id: "far",
    baseUrl,
    models: [{ ...testModel, id, price: PRICE }],
    carrier,
  });
}

const PRICE = { inputPerMtok: 1, cachedInputPerMtok: 1, outputPerMtok: 1, asOf: "2026-03-01" };
/** A run that may use the provider that is played. Its owner has given money for that: without a word of theirs there is none. */
async function placeFor(): Promise<Place> {
  const privacy = { local_only: false, allowed_providers: ["far"] };
  const at = await Place.make({ contract: { privacy } });
  at.limits({ day: { max_cost_usd: 1_000 } });
  return at;
}
const FAR = { modelId: "gemini-4" };

async function askedAt(baseUrl: string, id = "m"): Promise<Sent> {
  const server = await rawServer({ body: openaiSse([{ content: "ναι" }], "stop") });
  const adapter = throughPlayed(baseUrl, server, id);
  const model = { ...testModel, id };
  await read(adapter.stream(request("x", { model, cache: true, sessionId: "s-1" })));
  return sentTo(server);
}

describe("the limit of an answer", () => {
  it.each([
    ["OpenAI", "https://api.openai.com/v1", "max_completion_tokens"],
    ["OpenAI at Azure", "https://mine.openai.azure.com/openai/v1", "max_completion_tokens"],
    ["Gemini", GEMINI, "max_tokens"],
    ["OpenRouter", OPENROUTER, "max_tokens"],
    ["a server that nobody knows", "https://models.example/v1", "max_tokens"],
    ["a server of this computer", "http://127.0.0.1:1234/v1", "max_tokens"],
    ["an address that only looks like OpenAI", "https://api.openai.com.example/v1", "max_tokens"],
  ])("goes to %s under the name that it reads", async (_title, baseUrl, name) => {
    const { max_tokens, max_completion_tokens } = await askedAt(baseUrl);
    expect({ max_tokens, max_completion_tokens }).toEqual({
      max_tokens: undefined,
      max_completion_tokens: undefined,
      [name]: 1_000,
    });
  });
});

describe("what only one server knows", () => {
  it("goes to that one alone", async () => {
    const openAi = await askedAt("https://api.openai.com/v1");
    expect(openAi).toMatchObject({ store: false, prompt_cache_key: "s-1" });
    for (const other of [GEMINI, OPENROUTER, "https://models.example/v1"])
      expect(await askedAt(other)).not.toHaveProperty("store");
    expect(await askedAt(GEMINI)).not.toHaveProperty("prompt_cache_key");
    expect(await askedAt(OPENROUTER)).toHaveProperty("prompt_cache_key", "s-1");
  });

  it("asks OpenRouter to keep the prefix in the cache of an Anthropic model, which does it only when it is told", async () => {
    // An address that only looks like it, and another maker.
    const lookalike = "https://openrouter.ai.example/api/v1";
    expect(JSON.stringify(await askedAt(lookalike, "anthropic/some-model"))).not.toContain(
      "cache_control",
    );
    // With the sign before it OpenRouter means the newest model of a kind.
    for (const id of ["anthropic/some-model", "~anthropic/some-latest"]) {
      const marked = JSON.stringify(await askedAt(OPENROUTER, id));
      expect(marked, id).toContain('"cache_control":{"type":"ephemeral"}');
    }
    expect(JSON.stringify(await askedAt(OPENROUTER, "openai/some-model"))).not.toContain(
      "cache_control",
    );
  });
});

const signed = (index: number, id: string, name: string, text: string, signature?: unknown) => {
  const [plain] = piece(index, id, name, text).tool_calls;
  const extra = { extra_content: { google: { thought_signature: signature } } };
  return { tool_calls: [{ ...plain, ...(signature === undefined ? {} : extra) }] };
};
const READ_A = '{"path":"note.md"}';
/** What stands at each call of a request in the place of the signature. */
const signaturesIn = (server: RawServer, at: number) =>
  sentTo(server, at)
    .messages.flatMap(({ tool_calls = [] }) => tool_calls)
    .map(
      ({ extra_content }) =>
        (extra_content as { google: { thought_signature: string } } | undefined)?.google
          .thought_signature,
    );

describe("Gemini", () => {
  it("gets the signature of a call back with the next request, on the call that had it", async () => {
    const server = await rawServer(
      {
        body: openaiSse(
          [signed(0, "c1", "read", READ_A, "sig-1"), signed(1, "c2", "read", READ_A)],
          "tool_calls",
        ),
      },
      { body: openaiSse([signed(0, "c3", "read", READ_A, "sig-3")], "tool_calls") },
      { body: openaiSse([{ content: "έτοιμο" }], "stop") },
    );
    const ran = await (await placeFor()).run(throughPlayed(GEMINI, server), FAR);
    expect(ran.receipt.terminal_state).toBe("succeeded");
    const calls = sentTo(server, 2).messages.flatMap((message) => message.tool_calls ?? []);
    expect(calls.map(({ id, extra_content }) => [id, extra_content])).toEqual([
      ["c1", { google: { thought_signature: "sig-1" } }],
      ["c2", undefined],
      ["c3", { google: { thought_signature: "sig-3" } }],
    ]);
  });

  it("takes over the work of another model, whose calls nobody has signed", async () => {
    // Two calls of one answer. The first ID is one that the vendor client writes anew for another provider.
    const long = `call_1|${"a+/=".repeat(40)}`;
    const other = await rawServer({
      body: openaiSse([piece(0, long, "read", READ_A), piece(1, "c2", "read", READ_A)], "stop"),
    });
    const { message } = await read(
      throughPlayed("http://127.0.0.1:1/v1", other, "small").stream(
        request("x", { model: { ...testModel, id: "small" } }),
      ),
    );
    const before = request("διάβασε").context.messages;
    const results = ["read", "read"].map((toolName, at) => ({
      role: "toolResult" as const,
      toolCallId: at === 0 ? long : "c2",
      toolName,
      content: [{ type: "text" as const, text: "κείμενο" }],
      isError: false,
      timestamp: 3,
    }));
    const context = normalizeContext({ messages: [...before, message, ...results] });
    const server = await rawServer({ body: openaiSse([{ content: "ναι" }], "stop") });
    const model = { ...testModel, id: "gemini-4" };
    await read(throughPlayed(GEMINI, server).stream(request("x", { model, context })));
    const calls = sentTo(server).messages.flatMap((sent) => sent.tool_calls ?? []);
    expect(calls.map(({ extra_content }) => extra_content)).toEqual([
      { google: { thought_signature: "skip_thought_signature_validator" } },
      undefined,
    ]);
  });

  it("never gets the signature that another of its models has given", async () => {
    const other = await rawServer({
      body: openaiSse([signed(0, "c1", "read", READ_A, "sig-of-3")], "tool_calls"),
    });
    const { message } = await read(
      throughPlayed(GEMINI, other, "gemini-3").stream(
        request("x", { model: { ...testModel, id: "gemini-3" } }),
      ),
    );
    const { content } = message;
    const signedOne = content.map((part) =>
      part.type === "toolCall" ? { ...part, thoughtSignature: "sig-of-3" } : part,
    );
    const result = {
      ...{ role: "toolResult" as const, toolCallId: "c1", toolName: "read", isError: false },
      ...{ content: [{ type: "text" as const, text: "κείμενο" }], timestamp: 3 },
    };
    const before = request("διάβασε").context.messages;
    const messages = [...before, { ...message, content: signedOne }, result];
    const server = await rawServer({ body: openaiSse([{ content: "ναι" }], "stop") });
    const model = { ...testModel, id: "gemini-4" };
    const context = normalizeContext({ messages });
    await read(throughPlayed(GEMINI, server).stream(request("x", { model, context })));
    const [call] = sentTo(server).messages.flatMap((sent) => sent.tool_calls ?? []);
    expect(call?.id).toBe("c1");
    expect(call?.extra_content).toEqual({
      google: { thought_signature: "skip_thought_signature_validator" },
    });
  });

  it("gets each call back with its own signature when it gives every call the same ID", async () => {
    const answers = ["sig-1", "sig-2", undefined].map((signature) => ({
      body: openaiSse([signed(0, "call_0", "read", READ_A, signature)], "tool_calls"),
    }));
    const server = await rawServer(...answers, {
      body: openaiSse([{ content: "έτοιμο" }], "stop"),
    });
    const ran = await (await placeFor()).run(throughPlayed(GEMINI, server), FAR);
    expect(ran.receipt.terminal_state).toBe("succeeded");
    expect(signaturesIn(server, 3)).toEqual(["sig-1", "sig-2", undefined]);
  });

  it("finds each call also beside an answer that broke off and one of another model, all with one ID", async () => {
    const answers = await Promise.all(
      [
        ["gemini-4", "sig-1"],
        ["gemini-4", "sig-of-half-an-answer"],
        ["small", undefined],
        ["gemini-4", "sig-4"],
        ["gemini-4", "sig-of-another-provider"],
      ].map(async ([id = "", signature]) => {
        const body = openaiSse([signed(0, "call_0", "read", READ_A, signature)], "tool_calls");
        const { message } = await read(
          throughPlayed(GEMINI, await rawServer({ body }), id).stream(
            request("x", { model: { ...testModel, id } }),
          ),
        );
        const content = message.content.map((part) =>
          part.type === "toolCall" && signature !== undefined
            ? { ...part, thoughtSignature: signature }
            : part,
        );
        const isHalf = signature === "sig-of-half-an-answer";
        // The same model at another provider signs for itself.
        const provider = signature === "sig-of-another-provider" ? "office" : message.provider;
        const end = isHalf ? { stopReason: "aborted" as const } : {};
        return { ...message, content, provider, ...end };
      }),
    );
    const result = {
      ...{ role: "toolResult" as const, toolCallId: "call_0", toolName: "read", isError: false },
      ...{ content: [{ type: "text" as const, text: "κείμενο" }], timestamp: 3 },
    };
    const before = request("διάβασε").context.messages;
    const messages = [...before, ...answers.flatMap((answer) => [answer, result])];
    const server = await rawServer({ body: openaiSse([{ content: "ναι" }], "stop") });
    const model = { ...testModel, id: "gemini-4" };
    const context = normalizeContext({ messages });
    await read(throughPlayed(GEMINI, server).stream(request("x", { model, context })));
    expect(signaturesIn(server, 0)).toEqual([
      "sig-1",
      "skip_thought_signature_validator",
      "sig-4",
      "skip_thought_signature_validator",
    ]);
  });

  it("gets a call that it has not signed back as it came", async () => {
    const server = await rawServer(
      { body: openaiSse([piece(0, "c1", "read", READ_A)], "tool_calls") },
      { body: openaiSse([{ content: "έτοιμο" }], "stop") },
    );
    await (await placeFor()).run(throughPlayed(GEMINI, server), FAR);
    expect(server.seen[1]?.body).toContain('"c1"');
    expect(server.seen[1]?.body).not.toContain("extra_content");
  });

  it("gets the signature back from the worker that goes on with the run", async () => {
    // As Google sends them: a long text of random bytes, which looks like a secret.
    const signature = randomBytes(1_500).toString("base64");
    const server = await rawServer(
      { body: openaiSse([signed(0, "c1", "read", READ_A, signature)], "tool_calls") },
      { body: openaiSse([{ content: "έτοιμο" }], "stop") },
    );
    const at = await placeFor();
    // watches: the real record, whose connection ends when the tool has given its result.
    at.after.set("read", async () => {
      await at.store.close();
    });
    const adapter = throughPlayed(GEMINI, server);
    await expect(at.run(adapter, FAR)).rejects.toMatchObject({
      code: "ERR_CLOSED",
    });
    const next = await at.takeOver();
    const { receipt } = await next.run(adapter, FAR);
    expect(receipt.terminal_state).toBe("succeeded");
    const [call] = sentTo(server, 1).messages.flatMap((message) => message.tool_calls ?? []);
    expect(call?.extra_content).toEqual({ google: { thought_signature: signature } });
  });

  it("gets each signature back also from a fork, and from a conversation that was made shorter", async () => {
    const signedCall = (signature: string) => ({
      body: openaiSse([signed(0, "call_0", "read", READ_A, signature)], "tool_calls"),
    });
    const end = { body: openaiSse([{ content: "έτοιμο" }], "stop") };
    const first = await rawServer(signedCall("sig-1"), signedCall("sig-2"), end);
    const at = await placeFor();
    await at.run(throughPlayed(GEMINI, first), FAR);
    const { project, privacy, session_id } = at.contract;
    const { system } = await sharedKernel();
    const trees = new SessionTrees(system);
    const tree = await trees.read(session_id);
    const { sessionId, history } = await trees.fork(tree, tree.last?.entry.entry_id ?? "");
    const fork = await Place.make({ contract: { session_id: sessionId, project, privacy } });
    fork.limits({ day: { max_cost_usd: 1_000 } });
    const second = await rawServer(signedCall("sig-3"), end);
    // stands in: the compaction of `packages/context`. It leaves the first call out and keeps what came after it.
    const context: ContextDoor = async ({ messages }) => {
      const [system] = messages;
      const from = messages.findLastIndex(({ role }) => role === "assistant");
      return system === undefined || second.seen.length !== 1
        ? null
        : [system, user("Σύνοψη"), ...messages.slice(from)];
    };
    const { receipt } = await fork.run(throughPlayed(GEMINI, second), { ...FAR, history, context });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(signaturesIn(second, 0)).toEqual(["sig-1", "sig-2"]);
    expect(signaturesIn(second, 1)).toEqual(["sig-3"]);
  });

  it("gets a very long signature back whole, and one that is no text is none", async () => {
    const long = randomBytes(75_000).toString("base64");
    const server = await rawServer(
      { body: openaiSse([signed(0, "c1", "read", READ_A, long)], "tool_calls") },
      { body: openaiSse([signed(0, "c2", "read", READ_A, 42)], "tool_calls") },
      { body: openaiSse([{ content: "έτοιμο" }], "stop") },
    );
    const at = await placeFor();
    const ran = await at.run(throughPlayed(GEMINI, server), FAR);
    expect(ran.receipt.terminal_state).toBe("succeeded");
    expect(signaturesIn(server, 2)).toEqual([long, undefined]);
    // Nobody who follows the run or reads its receipt gets to see it.
    const seen = JSON.stringify([ran.receipt, ran.answer, await at.events()]);
    expect(seen).not.toContain(long.slice(0, 60));
  });

  it("is the only one that hears of a signature", async () => {
    const server = await rawServer(
      { body: openaiSse([signed(0, "c1", "read", READ_A, "sig-1")], "tool_calls") },
      { body: openaiSse([{ content: "έτοιμο" }], "stop") },
    );
    await (await placeFor()).run(throughPlayed("https://models.example/v1", server), FAR);
    expect(server.seen[1]?.body).toContain('"c1"');
    expect(server.seen[1]?.body).not.toContain("extra_content");
  });
});

describe("an error in the middle of a stream", () => {
  it("is no answer: it is asked for again, as OpenRouter means it", async () => {
    // What it sends when the provider behind it is gone after the first words: the answer has begun with 200 already.
    const broken = [
      { id: "g", choices: [{ index: 0, delta: { content: "Μισή" }, finish_reason: null }] },
      {
        id: "g",
        error: { code: 502, message: "Provider disconnected" },
        choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
      },
    ];
    const body = broken.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("");
    const server = await rawServer(
      { body },
      { body: openaiSse([{ content: "ολόκληρη" }], "stop") },
    );
    const at = await placeFor();
    const ran = await at.run(throughPlayed(OPENROUTER, server), FAR);
    expect(ran.receipt.terminal_state).toBe("succeeded");
    expect(ran.answer).toBe("ολόκληρη");
    expect(server.seen).toHaveLength(2);
  });
});

describe("the count of an answer", () => {
  it("has the thinking that a server counts into the whole and into no part of it", async () => {
    const used = async (usage: Record<string, number>) => {
      const server = await rawServer({ body: openaiSse([{ content: "ναι" }], "stop", usage) });
      const attempt = throughPlayed(GEMINI, server).stream(request("x"));
      await read(attempt);
      return attempt.wire().usage?.output;
    };
    const parts = { prompt_tokens: 10, completion_tokens: 5 };
    expect(await used({ ...parts, total_tokens: 415 })).toBe(405);
    expect(await used({ ...parts, total_tokens: 15 })).toBe(5);
    expect(await used({ ...parts, total_tokens: 1 })).toBe(5);
    expect(await used(parts)).toBe(5);
  });
});

describe("several whole calls at one position", () => {
  const wireOf = async (...pieces: unknown[]) => {
    const server = await rawServer({ body: openaiSse(pieces, "tool_calls") });
    const attempt = throughPlayed("http://127.0.0.1:1/v1", server).stream(request("x"));
    await read(attempt);
    return attempt.wire().calls;
  };

  it("are two calls, when the first one was whole and the next one has an ID and a name", async () => {
    const calls = await wireOf(
      signed(0, "c1", "read", READ_A, "sig-1"),
      piece(0, "c2", "list", '{"path":'),
      piece(0, undefined, undefined, '"b"}'),
    );
    expect(calls).toEqual([
      { id: "c1", name: "read", args: READ_A, complete: true, mixed: false, signature: "sig-1" },
      { id: "c2", name: "list", args: '{"path":"b"}', complete: true, mixed: false },
    ]);
  });

  it("stay one mixed call when the first one was not whole, or the next piece has no name", async () => {
    const half = await wireOf(piece(0, "c1", "read", '{"path":'), piece(0, "c2", "read", '"b"}'));
    expect(half.map(({ mixed }) => mixed)).toEqual([true]);
    const nameless = await wireOf(piece(0, "c1", "read", "{}"), piece(0, "c2", undefined, "{}"));
    expect(nameless.map(({ mixed }) => mixed)).toEqual([true]);
    const empty = await wireOf(piece(0, "c1", "read"), piece(0, "c2", "list", "{}"));
    expect(empty.map(({ mixed }) => mixed)).toEqual([true]);
  });

  it("are nothing that may run when a careless server could mean one call with them", async () => {
    // First an empty object as a place for the arguments, and then the arguments under a new ID.
    const filled = await wireOf(
      piece(0, "c1", "list", "{}"),
      piece(0, "c2", "list", '{"path":"b"}'),
    );
    expect(filled.map(({ id, mixed }) => [id, mixed])).toEqual([["c1", true]]);
    const other = await wireOf(piece(0, "c1", "list", "{}"), piece(0, "c2", "read", READ_A));
    expect(other.map(({ mixed }) => mixed)).toEqual([false, false]);
    // A new ID with each piece, also with the last one, which says nothing any more.
    for (const rest of ["", '{"path":']) {
      const trailing = await wireOf(piece(0, "c1", "list", READ_A), piece(0, "c2", "list", rest));
      expect(trailing.map(({ id, mixed }) => [id, mixed])).toEqual([
        ["c1", false],
        ["c2", true],
      ]);
    }
  });

  it("do not let a call run that the model has not made", async () => {
    const text = '{"path":"note.md"}';
    const server = await rawServer(
      { body: openaiSse([piece(0, "a", "read", text), piece(0, "b", "read", "")], "tool_calls") },
      { body: openaiSse([{ content: "Εντάξει" }], "stop") },
    );
    const ran = await (await placeFor()).run(throughPlayed("http://127.0.0.1:1/v1", server), FAR);
    expect(ran.receipt.terminal_state).toBe("succeeded");
    const told = sentTo(server, 1).messages.filter(({ role }) => role === "tool");
    expect(told).toHaveLength(2);
    for (const { content } of told) expect(content).toContain("ERR_CALL_MIXED");
  });

  it("have the signature that came first, also when a later piece says one again", async () => {
    const [call] = await wireOf(
      signed(0, "c1", "read", '{"path":', "sig-1"),
      signed(0, "c1", "read", '"a"}', "sig-1"),
    );
    expect(call).toMatchObject({ args: '{"path":"a"}', signature: "sig-1", mixed: false });
  });

  it("take a piece without a position and an ID as the rest of the call before it", async () => {
    const loose = (more: object, text: string) => ({
      tool_calls: [{ ...more, function: { name: "read", arguments: text } }],
    });
    const calls = await wireOf(
      loose({ id: "c1" }, '{"path":'),
      { tool_calls: [{ function: { arguments: '"a"}' } }] },
      loose({ id: "c2" }, "{}"),
    );
    expect(calls.map(({ id, args, mixed }) => [id, args, mixed])).toEqual([
      ["c1", '{"path":"a"}', false],
      ["c2", "{}", false],
    ]);
  });

  it("both run, and both results go back", async () => {
    const server = await rawServer(
      {
        body: openaiSse([piece(0, "c1", "read", READ_A), piece(0, "c2", "read", READ_A)], "stop"),
      },
      { body: openaiSse([{ content: "έτοιμο" }], "stop") },
    );
    const ran = await (await placeFor()).run(throughPlayed("http://127.0.0.1:1/v1", server), FAR);
    expect(ran.receipt.terminal_state).toBe("succeeded");
    const { messages } = sentTo(server, 1);
    expect(messages.filter(({ role }) => role === "tool")).toHaveLength(2);
  });
});
