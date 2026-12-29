/** Questions that go through the real kernel, in each dialect: the same answers as without it, and a key that only the provider sees (plan §5.4). */
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { kernelCarrier } from "../../src/kernel/kernel-carrier.ts";
import type { RunGrant } from "../../src/kernel/kernel-store.ts";
import type { ModelInfo, ModelRequest, Price, ProviderAdapter } from "../../src/providers/types.ts";
import { highestCost } from "../../src/providers/weight.ts";
import { classify } from "../../src/retry/policy.ts";
import { proxyTo } from "../support/kernel-proxy.ts";
import { type KernelHome, kernelHome, submit } from "../support/kernel-run.ts";
import { anthropicSse, closeRawServers, openaiSse, rawServer } from "../support/raw-server.ts";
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
  type TestDialect,
  testModel,
  text,
} from "../support/replay.ts";
import { begun, over, responsesSse, words } from "../support/responses-server.ts";

const KEY = ["sk", "example", "z5".repeat(12)].join("-");
/** One word and the end, as each dialect says it. */
const ANSWER = {
  openai: openaiSse([{ role: "assistant", content: "Ναι." }], "stop"),
  "openai-responses": responsesSse([
    begun,
    ...words(0, "Ναι.", "output_text", { id: "msg_1" }),
    over("completed"),
  ]),
  anthropic: anthropicSse([
    {
      type: "message_start",
      message: {
        ...{ id: "m1", type: "message", role: "assistant", model: "replay-model", content: [] },
        ...{ stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Ναι." } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ] as { type: string }[]),
} as const;

let at: KernelHome;
let grant: RunGrant;
let count = 0;

beforeAll(async () => {
  at = await kernelHome();
  await mkdir(join(at.home, "config"), { recursive: true, mode: 0o700 });
  await at.owner.call("trust.secret_set", { name: "cloud-key", value: KEY });
});
afterEach(async () => {
  await closeReplays();
  await closeRawServers();
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

/** An adapter for a server at this address that asks through the kernel. */
async function through(
  dialect: TestDialect,
  url: string,
  price?: typeof PRICE,
  appHome = at.home,
  picture?: number,
): Promise<ProviderAdapter> {
  count += 1;
  const provider = {
    ...{ id: "cloud", dialect, secret: "cloud-key" },
    base_url: dialect === "anthropic" ? url : `${url}/v1`,
    models: [
      {
        ...{ id: "replay-model", max_output_tokens: 4_096 },
        ...(price === undefined ? {} : { price }),
        ...(picture === undefined ? {} : { most_tokens_per_picture: picture }),
      },
    ],
  };
  const path = join(at.home, "config", "models.json");
  await writeFile(path, JSON.stringify({ providers: [provider] }), { mode: 0o600 });
  const privacy = { local_only: true, allowed_providers: ["cloud"] };
  ({ grant } = await submit(at.system, `run-${dialect}-${count}`, { privacy }));
  const carrier = kernelCarrier({ appHome, grant, providerId: "cloud" });
  return adapterFor(dialect, url, { id: "cloud", carrier });
}

/** As the owner writes it. The numbers are not whole millionths for a token. */
const PRICE = {
  input_per_mtok: 3.7,
  cached_input_per_mtok: 0.37,
  output_per_mtok: 15.3,
  as_of: "2026-12-01",
};
const INFO: Price = {
  inputPerMtok: PRICE.input_per_mtok,
  cachedInputPerMtok: PRICE.cached_input_per_mtok,
  outputPerMtok: PRICE.output_per_mtok,
  asOf: PRICE.as_of,
};
const TOOLS = ["read", "διάβασε"].map((description, index) => ({
  name: `tool_${index}`,
  description,
  parameters: { type: "object", properties: { path: { type: "string" } } } as never,
}));

const NOTHING = { tokens: 0, micro: 0 };
let attempts = 0;

/** Takes the budget for one request of the run at work. */
async function reserve(more: {
  readonly tokens_high: number;
  readonly cost_usd_high?: number;
}): Promise<string> {
  attempts += 1;
  const { run_id, lease_epoch } = grant.run;
  const { entry_id } = await at.system.call("guards.reserve", {
    ...{ run_id, lease_epoch, attempt: attempts, provider_id: "cloud", model_id: "replay-model" },
    ...{ cost_usd_high: 0, ...more },
  });
  return entry_id;
}

/** A question with a budget of its own, taken as the run does it. */
const paid = (content: string, extra: Partial<ModelRequest> = {}): ModelRequest =>
  request(content, {
    admit: async ({ tokens }) => ({
      chargeId: await reserve({ tokens_high: tokens + 1_000 }),
      maxOutputTokens: 1_000,
    }),
    ...extra,
  });

describe.each(DIALECTS)("a question through the kernel in %s", (dialect) => {
  it("brings the same answer as without it", async () => {
    const turn = calls(text("Κοιτάζω. "), call("c1", "read"), args({ path: "σημείωση.md" }));
    const direct = await replay(dialect, [turn]);
    const wanted = await read(direct.adapter.stream(request("διάβασε")));
    const { server } = await replay(dialect, [turn]);
    const attempt = (await through(dialect, server.url)).stream(paid("διάβασε"));
    const got = await read(attempt);
    expect(got.events.map(({ type }) => type)).toEqual(wanted.events.map(({ type }) => type));
    expect(got.message.content).toEqual(wanted.message.content);
    expect(attempt.wire()).toMatchObject({ ended: true, calls: [{ name: "read" }] });
    expect(attempt.http()).toEqual({ status: 200, retryAfterMs: null });
    const [asked] = server.player.requests;
    expect(asked?.request).toEqual(direct.server.player.requests[0]?.request);
  });

  it("may use the cache of the provider, and the session is named only there", async () => {
    const { server } = await replay(dialect, [says(text("Ναι."))]);
    const adapter = await through(dialect, server.url);
    const attempt = adapter.stream(paid("μία φορά", { cache: true, sessionId: "sess-1" }));
    expect((await read(attempt)).message.stopReason).toBe("stop");
    expect(attempt.refused()).toBeNull();
  });

  it("gives the key to the provider in the header of its dialect and says who asks", async () => {
    const server = await rawServer({ body: ANSWER[dialect] });
    const adapter = await through(dialect, server.url);
    expect((await read(adapter.stream(paid("ποιος;")))).message.stopReason).toBe("stop");
    const headers = server.seen[0]?.headers;
    if (dialect !== "anthropic") expect(headers?.authorization).toBe(`Bearer ${KEY}`);
    else {
      expect(headers?.["x-api-key"]).toBe(KEY);
      expect(headers?.authorization).toBeUndefined();
      expect(headers?.["anthropic-version"]).toBe("2023-06-01");
    }
    const names = Object.keys(headers ?? {}).filter((name) => /stainless|sdk|session/.test(name));
    expect(names).toEqual([]);
  });

  it("reports a refusal of the provider with its status and its wait", async () => {
    const { server } = await replay(dialect, [
      { chunks: [], finish: { error: { status: 429, retry_after_ms: 1500 } } },
    ]);
    const attempt = (await through(dialect, server.url)).stream(paid("x"));
    const { message } = await read(attempt);
    expect(message.stopReason).toBe("error");
    expect(attempt.http()?.status).toBe(429);
    expect(attempt.http()?.retryAfterMs).toBeGreaterThanOrEqual(1500);
    expect(classify(attempt, message.errorMessage ?? "", false).kind).toBe("rate_limit");
  });

  it("brings what the provider says about asking again, to the millisecond and to the end", async () => {
    const body = JSON.stringify({ error: { type: "api_error", message: "An error of our own." } });
    const json = { "content-type": "application/json" };
    const [exact, no] = [{ "retry-after-ms": "1234" }, { "x-should-retry": "false" }];
    const server = await rawServer(
      { status: 429, headers: { ...json, ...exact }, body },
      { status: 500, headers: { ...json, ...no }, body },
      { status: 500, headers: json, body },
    );
    const adapter = await through(dialect, server.url);
    const madeOf = async () => {
      const attempt = adapter.stream(paid("x"));
      const { message } = await read(attempt);
      return classify(attempt, message.errorMessage ?? "", false);
    };
    expect(await madeOf()).toMatchObject({ kind: "rate_limit", retryAfterMs: 1_234 });
    expect((await madeOf()).kind).toBeNull();
    expect((await madeOf()).kind).toBe("server_error");
    expect(server.seen).toHaveLength(3);
  });

  it("calls an answer that broke off cut, and a server that is gone unreachable", async () => {
    const { server } = await replay(dialect, [{ chunks: [text("μισή απ")], finish: "cut" }]);
    const adapter = await through(dialect, server.url);
    const cut = adapter.stream(paid("x"));
    await read(cut);
    expect(classify(cut, "", false).kind).toBe("cut");
    await closeReplays();
    const gone = adapter.stream(paid("x"));
    await read(gone);
    expect(gone.refused()).toBeNull();
    expect(classify(gone, "", false).kind).toBe("connection");
  });

  it("keeps what came before the break, also when all of it is there at the first look", async () => {
    const { server } = await replay(dialect, [{ chunks: [text("μισή απ")], finish: "cut" }]);
    const way = await proxyTo(at.home);
    // A computer that has much to do: the answer has come and broken off before anybody asks for its first piece.
    way.delays("provider.read_answer", 500);
    const adapter = await through(dialect, server.url, undefined, way.home);
    const cut = adapter.stream(paid("x"));
    const { events } = await read(cut);
    expect(way.asked).toContain("provider.read_answer");
    expect(classify(cut, "", false).kind).toBe("cut");
    expect(JSON.stringify(events)).toContain("μισή απ");
    await way.cut();
  });

  it("does not repeat what the kernel refuses", async () => {
    const { server } = await replay(dialect, [says(text("Κανείς δεν ρωτά."))]);
    const adapter = await through(dialect, server.url);
    const attempt = adapter.stream(paid(`το κλειδί μου είναι ${KEY}`));
    const { message } = await read(attempt);
    expect(attempt.refused()).toMatchObject({ code: "ERR_DENIED" });
    expect(classify(attempt, "", false)).toMatchObject({
      kind: null,
      reason: "provider_not_allowed",
    });
    expect(JSON.stringify([attempt.refused(), message.errorMessage])).not.toContain(KEY);
    expect(server.player.requests).toHaveLength(0);
  });

  it("weighs a request as the kernel does: one token or one millionth less, and nothing is sent", async () => {
    await writeFile(
      join(at.home, "config", "limits.json"),
      JSON.stringify({ day: { max_cost_usd: null } }),
      { mode: 0o600 },
    );
    const server = await rawServer({ body: ANSWER[dialect] });
    const adapter = await through(dialect, server.url, PRICE);
    const asked = async (words: string, tools: typeof TOOLS, less: Partial<typeof NOTHING>) => {
      const messages: Message[] = [{ role: "user", content: words, timestamp: 1 }];
      const { tokens: fewer, micro } = { ...NOTHING, ...less };
      const attempt = adapter.stream({
        ...request("", { maxOutputTokens: 300 }),
        context: normalizeContext({ systemPrompt: "Είσαι βοηθός.", messages, tools }),
        admit: async ({ tokens, mostInputTokens }) => ({
          chargeId: await reserve({
            tokens_high: tokens + 300 - fewer,
            cost_usd_high: highestCost(INFO, mostInputTokens, 300) - micro / 1e6,
          }),
          maxOutputTokens: 300,
        }),
      });
      await read(attempt);
      return attempt.refused();
    };
    const texts = ["hello", "Καλημέρα κόσμε", 'half μισό ﬃ ㌀ ½ 🙂 "\u0001\n\\"'];
    for (const words of texts)
      for (const tools of [[], TOOLS]) {
        expect(await asked(words, tools, {})).toBeNull();
        const byMoney = await asked(words, tools, { micro: 1 });
        const byTokens = await asked(words, tools, { tokens: 1 });
        expect(byMoney).toMatchObject({ code: "ERR_DENIED" });
        expect(byMoney?.message).toContain("millionths of a dollar");
        expect(byTokens).toMatchObject({ code: "ERR_DENIED" });
        expect(byTokens?.message).toContain("tokens");
      }
    expect(server.seen).toHaveLength(2 * texts.length);
  });

  it("weighs a picture as the kernel does, and sends none to a model of which nobody has said what one costs", async () => {
    await writeFile(
      join(at.home, "config", "limits.json"),
      JSON.stringify({ day: { max_cost_usd: null } }),
      { mode: 0o600 },
    );
    const data = "QUJD".repeat(5_000);
    const picture = { type: "image" as const, mimeType: "image/png", data };
    const words = { type: "text" as const, text: "Τι δείχνει;" };
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
    const asks: Message = {
      ...{ role: "assistant", api: "openai-completions", provider: "cloud", model: "replay-model" },
      content: [{ type: "toolCall", id: "c1", name: "tool_0", arguments: { path: "a.png" } }],
      usage: { ...usage, cost: { ...usage, total: 0 } as never },
      ...{ stopReason: "toolUse", timestamp: 2 },
    };
    const talks: Message[][] = [
      [{ role: "user", content: [words, picture, picture], timestamp: 1 }],
      [
        { role: "user", content: "Δες το.", timestamp: 1 },
        asks,
        {
          ...{ role: "toolResult", toolCallId: "c1", toolName: "tool_0", isError: false },
          ...{ content: [words, picture, picture], timestamp: 3 },
        },
      ],
    ];
    const server = await rawServer({ body: ANSWER[dialect] });
    const asked = async (
      adapter: ProviderAdapter,
      messages: Message[],
      model: ModelInfo,
      less: Partial<typeof NOTHING> = {},
    ) => {
      const { tokens: fewer, micro } = { ...NOTHING, ...less };
      const attempt = adapter.stream({
        ...request("", { maxOutputTokens: 300, model }),
        context: normalizeContext({ systemPrompt: "Είσαι βοηθός.", messages, tools: TOOLS }),
        admit: async ({ tokens, mostInputTokens }) => ({
          chargeId: await reserve({
            tokens_high: tokens + 300 - fewer,
            cost_usd_high: highestCost(INFO, mostInputTokens, 300) - micro / 1e6,
          }),
          maxOutputTokens: 300,
        }),
      });
      await read(attempt);
      return attempt.refused();
    };
    const last = () => server.seen.at(-1)?.body ?? "";
    const times = (text: string) => last().split(text).length - 1;

    const sees = { ...testModel, mostTokensPerPicture: 1_600 };
    const adapter = await through(dialect, server.url, PRICE, at.home, 1_600);
    for (const messages of talks) {
      expect(await asked(adapter, messages, sees)).toBeNull();
      expect(times(data)).toBe(2);
      for (const less of [{ micro: 1 }, { tokens: 1 }])
        expect(await asked(adapter, messages, sees, less)).toMatchObject({ code: "ERR_DENIED" });
    }
    expect(server.seen).toHaveLength(talks.length);

    const blind = await through(dialect, server.url, PRICE);
    for (const messages of talks) {
      expect(await asked(blind, messages, testModel)).toBeNull();
      expect(times(data)).toBe(0);
      // The kernel reads the file itself. A runtime that says something else about the model gets nothing out.
      expect(await asked(blind, messages, sees)).toMatchObject({ code: "ERR_DENIED" });
    }
    expect(server.seen).toHaveLength(2 * talks.length);
  });

  it("sends nothing without a reservation, and a used one pays for no second request", async () => {
    const server = await rawServer({ body: ANSWER[dialect] });
    const adapter = await through(dialect, server.url);
    const chargeId = await reserve({ tokens_high: 10_000 });
    const admit = async () => ({ chargeId, maxOutputTokens: 1_000 });
    expect((await read(adapter.stream(paid("α", { admit })))).message.stopReason).toBe("stop");
    for (const extra of [{ admit }, { admit: async () => null }]) {
      const attempt = adapter.stream(paid("α", extra));
      expect((await read(attempt)).message.stopReason).toBe("error");
      expect(attempt.http()).toBeNull();
    }
    const list = adapter.listModels(new AbortController().signal);
    await expect(list).rejects.toMatchObject({ code: "ERR_NOT_RESERVED" });
    expect(server.seen).toHaveLength(1);
  });

  it("lists the models", async () => {
    const server = await rawServer({
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: [{ id: "a" }, { id: "β" }] }),
    });
    const adapter = await through(dialect, server.url);
    const chargeId = await reserve({ tokens_high: 0 });
    expect(await adapter.listModels(new AbortController().signal, chargeId)).toEqual(["a", "β"]);
    expect(server.seen[0]).toMatchObject({ method: "GET", url: "/v1/models", body: "" });
  });
});

describe("a question that nobody waits for", () => {
  it("ends at the provider at once, before the first word and in the middle", async () => {
    for (const isInTheMiddle of [false, true]) {
      const left = Promise.withResolvers<void>();
      const came = Promise.withResolvers<void>();
      const server = createServer((_, response) => {
        response.on("close", left.resolve);
        if (isInTheMiddle) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.write(openaiSse([{ content: "αρχή" }], null).split("data: [DONE]")[0]);
        }
        came.resolve();
      });
      await new Promise<void>((done, fail) => {
        server.once("error", fail);
        server.listen(0, "127.0.0.1", done);
      });
      const { port } = server.address() as AddressInfo;
      const adapter = await through("openai", `http://127.0.0.1:${port}`);
      const stop = new AbortController();
      const attempt = adapter.stream(paid("x", { signal: stop.signal }));
      const reading = read(attempt);
      await came.promise;
      const pressed = performance.now();
      stop.abort();
      expect((await reading).message.stopReason).toBe("aborted");
      expect(performance.now() - pressed).toBeLessThan(1_000);
      await left.promise;
      expect(performance.now() - pressed).toBeLessThan(3_000);
      await new Promise((done) => server.close(done));
    }
  });
});

describe("a kernel that is gone", () => {
  it("is a broken connection for the run and not a refusal", async () => {
    const own = await kernelHome();
    const { server } = await replay("openai", [says(text("Κανείς."))]);
    const run = await submit(own.system, "run-lost", {
      privacy: { local_only: true, allowed_providers: ["cloud"] },
    });
    own.system.close();
    own.owner.close();
    await killKernel(own.kernel);
    const carrier = kernelCarrier({ appHome: own.home, grant: run.grant, providerId: "cloud" });
    const attempt = adapterFor("openai", server.url, { id: "cloud", carrier }).stream(request("x"));
    await read(attempt);
    expect(attempt.refused()).toBeNull();
    expect(classify(attempt, "", false).kind).toBe("connection");
  });
});
