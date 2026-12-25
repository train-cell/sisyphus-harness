import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import { KernelError } from "../../src/client/errors.ts";
import { METHODS } from "../../src/client/methods.ts";
import { type FakeKernel, failure } from "./support/fake-kernel.ts";
import { fakeHome } from "./support/fixtures.ts";
import { removeHomes } from "./support/real-kernel.ts";

const open: Array<{ close(): void }> = [];
const servers: FakeKernel[] = [];

afterEach(async () => {
  for (const item of open.splice(0)) item.close();
  for (const server of servers.splice(0)) await server.close();
  await removeHomes();
});

async function connected(
  script: Parameters<typeof fakeHome>[0] = "plain",
  custom?: Parameters<typeof fakeHome>[1],
) {
  const { home, fake } = await fakeHome(script, custom);
  servers.push(fake);
  const client = await KernelClient.connect({ appHome: home, as: "owner" });
  open.push(client);
  return { client, fake, home };
}

describe("KernelClient calls", () => {
  it("answers a call with its typed result and the server version it handshook", async () => {
    const { client } = await connected();
    expect(client.serverVersion).toBe("0.1.0");
    expect(client.capabilities).toContain("run");
    await expect(client.call("kernel.ping", {})).resolves.toEqual({ pong: true });
  });

  it("matches each answer to its call when the answers come back out of order", async () => {
    const arrivals: string[] = [];
    const { client } = await connected("plain", (hook) => {
      if (hook.request.method !== "kernel.health") return false;
      arrivals.push(hook.request.id);
      const delay = (hook.count * 7) % 13;
      setTimeout(() => {
        hook.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: hook.request.id,
            result: {
              status: "ok",
              instance_id: `r${hook.request.id}`,
              server_version: "0.1.0",
              clients: 1,
              troubles: [],
            },
          })}\n`,
        );
      }, delay);
      return true;
    });
    const answers = await Promise.all(
      Array.from({ length: 200 }, () => client.call("kernel.health", {})),
    );
    expect(answers.map((answer) => answer.instance_id)).toEqual(arrivals.map((id) => `r${id}`));
  });

  it("refuses a request with a field the method does not have, before anything is sent", async () => {
    const { client, fake } = await connected();
    const error = await client
      .call("run.get", { run_id: "run-1", extra: true } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(KernelError);
    expect((error as KernelError).code).toBe("ERR_SCHEMA_UNKNOWN_FIELD");
    expect((error as KernelError).outcome).toBe("not_sent");
    expect(fake.seen.get("run.get") ?? 0).toBe(0);
  });

  it("refuses an answer with a field the table does not have, as it refuses such a parameter", async () => {
    const { client } = await connected("plain", (hook) => {
      if (hook.request.method !== "kernel.ping") return false;
      hook.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: hook.request.id, result: { pong: true, extra: 1 } })}\n`,
      );
      return true;
    });
    await expect(client.call("kernel.ping", {})).rejects.toMatchObject({
      code: "ERR_ANSWER_INVALID",
    });
  });

  it("gives an abort before the call is sent, and sends nothing", async () => {
    const { client, fake } = await connected("silent");
    const controller = new AbortController();
    controller.abort();
    const error = await client
      .call("kernel.ping", {}, { signal: controller.signal })
      .catch((caught: unknown) => caught);
    expect((error as KernelError).code).toBe("ERR_ABORTED");
    expect((error as KernelError).outcome).toBe("not_sent");
    expect(fake.seen.get("kernel.ping") ?? 0).toBe(0);
  });

  it("fails a call that is aborted while it waits, with an unknown outcome", async () => {
    const { client } = await connected("silent");
    const controller = new AbortController();
    const pending = client
      .call("kernel.ping", {}, { signal: controller.signal })
      .catch((caught: unknown) => caught);
    setTimeout(() => controller.abort(), 30);
    const error = await pending;
    expect((error as KernelError).code).toBe("ERR_ABORTED");
    expect((error as KernelError).outcome).toBe("unknown_outcome");
  });

  it("fails a call after its own deadline, with an unknown outcome", async () => {
    const { client } = await connected("silent");
    const error = await client
      .call("kernel.ping", {}, { deadlineMs: 50 })
      .catch((caught: unknown) => caught);
    expect((error as KernelError).code).toBe("ERR_DEADLINE");
    expect((error as KernelError).outcome).toBe("unknown_outcome");
  });

  it("waits longer than the kernel for the end of an old command, when the caller names no deadline", async () => {
    const run = { run_id: "11111111-1111-4111-8111-111111111111" };
    // The kernel waits up to 25 seconds before it answers these four (docs/decisions/guards.md).
    expect(METHODS["run.finish"].deadlineMs).toBe(30_000);
    for (const [method, params, waitsMs] of [
      ["run.take_over", run, 30_000],
      ["run.resume", run, 30_000],
      ["run.close", run, 30_000],
      ["run.review", run, 10_000],
    ] as const) {
      const { client } = await connected("silent");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        let ended: unknown;
        const call = client.call(method, params).catch((caught: unknown) => {
          ended = caught;
        });
        await vi.advanceTimersByTimeAsync(waitsMs - 100);
        expect(ended, method).toBeUndefined();
        await vi.advanceTimersByTimeAsync(200);
        await call;
        expect(ended, method).toMatchObject({ code: "ERR_DEADLINE", outcome: "unknown_outcome" });
      } finally {
        vi.useRealTimers();
      }
    }
  });

  const IDEA = { source_url: "https://example.com/x", summary: "μια ιδέα" };
  /** The first connection is lost at the first write; the kernel then accepts connections and never answers. */
  const goneSilent: Parameters<typeof connected>[1] = (hook) => {
    if (hook.connection > 1) return true;
    if (hook.request.method !== "ideas.add") return false;
    hook.close();
    return true;
  };

  it("keeps the deadline of a call while it connects again", async () => {
    const { client } = await connected("plain", goneSilent);
    const started = Date.now();
    const error = await client
      .call("ideas.add", IDEA, { deadlineMs: 300 })
      .catch((caught: unknown) => caught);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(error).toMatchObject({ code: "ERR_DEADLINE", outcome: "unknown_outcome" });
  });

  it("names the reason, not the deadline, when no kernel ran until the deadline", async () => {
    const { client, fake } = await connected("plain", (hook) => {
      if (hook.request.method !== "ideas.add") return false;
      hook.close();
      void fake.close();
      return true;
    });
    // A busy program: a step of its event loop takes 3 ms, so the last attempt to connect is cut off by the deadline.
    const busy = setInterval(() => {
      const until = Date.now() + 3;
      while (Date.now() < until);
    }, 0);
    // Long enough that a computer with much else to do has tried once before the time is over: until then nobody knows the reason.
    for (const deadlineMs of [1_000, 1_300, 1_700]) {
      const error = await client
        .call("ideas.add", IDEA, { deadlineMs })
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: "ERR_KERNEL_NOT_RUNNING", retry: "safe" });
    }
    clearInterval(busy);
  });

  it("ends a call that is aborted while it connects again", async () => {
    const { client } = await connected("plain", goneSilent);
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 200);
    const error = await client
      .call("ideas.add", IDEA, { signal: controller.signal })
      .catch((caught: unknown) => caught);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(error).toMatchObject({ code: "ERR_ABORTED", outcome: "unknown_outcome" });
  });

  it("fails every open call when the client is closed, and refuses new ones", async () => {
    const { client } = await connected("silent");
    const pending = [client.call("kernel.ping", {}), client.call("kernel.ping", {})].map((call) =>
      call.catch((caught: unknown) => caught),
    );
    await new Promise((done) => setTimeout(done, 20));
    client.close();
    for (const error of await Promise.all(pending)) {
      expect((error as KernelError).code).toBe("ERR_CLOSED");
      expect((error as KernelError).outcome).toBe("unknown_outcome");
    }
    const late = await client.call("kernel.ping", {}).catch((caught: unknown) => caught);
    expect((late as KernelError).code).toBe("ERR_CLOSED");
    expect((late as KernelError).outcome).toBe("not_sent");
  });

  it("hands each notification to the subscribers of its method and ignores other methods", async () => {
    const { client } = await connected("notify");
    const seen: unknown[] = [];
    const stop = client.onNotification("run.event", (params) => seen.push(params));
    await client.call("kernel.ping", {});
    stop();
    expect(seen).toEqual([{ run_id: "run-n", run_seq: 1, event_type: "status" }]);
  });
});

describe("a kernel that starts again while a client connects", () => {
  /** The file has an old token when it is read. `renew` runs when the kernel sees that token, before it refuses it. */
  async function withOldToken(
    renew: (file: string, right: string) => Promise<void> | void,
    code = "ERR_UNAUTHENTICATED",
  ) {
    let refused = 0;
    let file = "";
    let right = "";
    const { home, fake } = await fakeHome("plain", (hook) => {
      const token = hook.request.params.session_token;
      if (hook.request.method !== "kernel.handshake" || token === right) return false;
      refused += 1;
      void Promise.resolve(renew(file, right)).then(() => {
        hook.write(failure(hook.request.id, -32001, code));
        hook.close();
      });
      return true;
    });
    servers.push(fake);
    file = join(home, "run", "owner.token");
    right = (await readFile(file, "utf8")).trim();
    await writeFile(file, "a".repeat(64));
    const connecting = KernelClient.connect({ appHome: home, as: "owner" });
    return { connecting, refused: () => refused };
  }

  it("reads the token again when the file has a new one", async () => {
    const { connecting, refused } = await withOldToken((file, right) => writeFile(file, right));
    const client = await connecting;
    open.push(client);
    await expect(client.call("kernel.ping", {})).resolves.toEqual({ pong: true });
    expect(refused()).toBe(1);
  });

  it("does not try the same token twice", async () => {
    const { connecting, refused } = await withOldToken(() => undefined);
    await expect(connecting).rejects.toMatchObject({ code: "ERR_UNAUTHENTICATED" });
    expect(refused()).toBe(1);
  });

  it("does not take another refusal for an old token", async () => {
    const { connecting, refused } = await withOldToken(
      (file, right) => writeFile(file, right),
      "ERR_DENIED",
    );
    await expect(connecting).rejects.toMatchObject({ code: "ERR_DENIED" });
    expect(refused()).toBe(1);
  });

  it("gives up when every new token is refused", async () => {
    let next = 0;
    const { connecting, refused } = await withOldToken((file) => {
      next += 1;
      return writeFile(file, next.toString(16).padStart(64, "0"));
    });
    await expect(connecting).rejects.toMatchObject({ code: "ERR_UNAUTHENTICATED" });
    expect(refused()).toBe(5);
  });
});
