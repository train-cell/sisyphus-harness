/** Questions that go through the real kernel, in both dialects: the same answers as without it, and a key that only the provider sees (plan §5.4). */
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { KernelClient } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { kernelCarrier } from "../../src/kernel/kernel-carrier.ts";
import type { RunGrant } from "../../src/kernel/kernel-store.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import { classify } from "../../src/retry/policy.ts";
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
  text,
} from "../support/replay.ts";

const KEY = ["sk", "example", "z5".repeat(12)].join("-");
/** One word and the end, as each dialect says it. */
const ANSWER = {
  openai: openaiSse([{ role: "assistant", content: "Ναι." }], "stop"),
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
async function through(dialect: TestDialect, url: string): Promise<ProviderAdapter> {
  count += 1;
  const provider = {
    ...{ id: "cloud", dialect, secret: "cloud-key" },
    base_url: dialect === "openai" ? `${url}/v1` : url,
    models: [{ id: "replay-model", max_output_tokens: 4_096 }],
  };
  const path = join(at.home, "config", "models.json");
  await writeFile(path, JSON.stringify({ providers: [provider] }), { mode: 0o600 });
  const privacy = { local_only: true, allowed_providers: ["cloud"] };
  ({ grant } = await submit(at.system, `run-${dialect}-${count}`, { privacy }));
  const carrier = kernelCarrier({ appHome: at.home, grant, providerId: "cloud" });
  return adapterFor(dialect, url, { id: "cloud", carrier });
}

describe.each(DIALECTS)("a question through the kernel in %s", (dialect) => {
  it("brings the same answer as without it", async () => {
    const turn = calls(text("Κοιτάζω. "), call("c1", "read"), args({ path: "σημείωση.md" }));
    const direct = await replay(dialect, [turn]);
    const wanted = await read(direct.adapter.stream(request("διάβασε")));
    const { server } = await replay(dialect, [turn]);
    const attempt = (await through(dialect, server.url)).stream(request("διάβασε"));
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
    const attempt = adapter.stream(request("μία φορά", { cache: true, sessionId: "sess-1" }));
    expect((await read(attempt)).message.stopReason).toBe("stop");
    expect(attempt.refused()).toBeNull();
  });

  it("gives the key to the provider in the header of its dialect and says who asks", async () => {
    const server = await rawServer({ body: ANSWER[dialect] });
    const adapter = await through(dialect, server.url);
    expect((await read(adapter.stream(request("ποιος;")))).message.stopReason).toBe("stop");
    const headers = server.seen[0]?.headers;
    if (dialect === "openai") expect(headers?.authorization).toBe(`Bearer ${KEY}`);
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
    const attempt = (await through(dialect, server.url)).stream(request("x"));
    const { message } = await read(attempt);
    expect(message.stopReason).toBe("error");
    expect(attempt.http()?.status).toBe(429);
    expect(attempt.http()?.retryAfterMs).toBeGreaterThanOrEqual(1500);
    expect(classify(attempt, message.errorMessage ?? "", false).kind).toBe("rate_limit");
  });

  it("calls an answer that broke off cut, and a server that is gone unreachable", async () => {
    const { server } = await replay(dialect, [{ chunks: [text("μισή απ")], finish: "cut" }]);
    const adapter = await through(dialect, server.url);
    const cut = adapter.stream(request("x"));
    await read(cut);
    expect(classify(cut, "", false).kind).toBe("cut");
    await closeReplays();
    const gone = adapter.stream(request("x"));
    await read(gone);
    expect(gone.refused()).toBeNull();
    expect(classify(gone, "", false).kind).toBe("connection");
  });

  it("keeps what came before the break, also when all of it is there at the first look", async () => {
    const { server } = await replay(dialect, [{ chunks: [text("μισή απ")], finish: "cut" }]);
    const adapter = await through(dialect, server.url);
    const ask = KernelClient.prototype.call;
    // A computer that has much to do: the answer has come and broken off before anybody asks for its first piece.
    const late = vi.spyOn(KernelClient.prototype, "call").mockImplementation(async function (
      this: KernelClient,
      ...given: Parameters<typeof ask>
    ) {
      if (given[0] === "provider.read_answer") await new Promise((done) => setTimeout(done, 500));
      return ask.apply(this, given);
    } as typeof ask);
    try {
      const cut = adapter.stream(request("x"));
      const { events } = await read(cut);
      expect(classify(cut, "", false).kind).toBe("cut");
      expect(JSON.stringify(events)).toContain("μισή απ");
    } finally {
      late.mockRestore();
    }
  });

  it("does not repeat what the kernel refuses", async () => {
    const { server } = await replay(dialect, [says(text("Κανείς δεν ρωτά."))]);
    const adapter = await through(dialect, server.url);
    const attempt = adapter.stream(request(`το κλειδί μου είναι ${KEY}`));
    const { message } = await read(attempt);
    expect(attempt.refused()).toMatchObject({ code: "ERR_DENIED" });
    expect(classify(attempt, "", false)).toMatchObject({
      kind: null,
      reason: "provider_not_allowed",
    });
    expect(JSON.stringify([attempt.refused(), message.errorMessage])).not.toContain(KEY);
    expect(server.player.requests).toHaveLength(0);
  });

  it("lists the models", async () => {
    const server = await rawServer({
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: [{ id: "a" }, { id: "β" }] }),
    });
    const adapter = await through(dialect, server.url);
    expect(await adapter.listModels(new AbortController().signal)).toEqual(["a", "β"]);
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
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const { port } = server.address() as AddressInfo;
      const adapter = await through("openai", `http://127.0.0.1:${port}`);
      const stop = new AbortController();
      const attempt = adapter.stream(request("x", { signal: stop.signal }));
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
