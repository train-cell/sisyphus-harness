import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import type { KernelError } from "../../src/client/errors.ts";
import type { Hook } from "./support/fake-kernel.ts";
import { fakeHome } from "./support/fixtures.ts";
import { removeHomes } from "./support/real-kernel.ts";

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await removeHomes();
});

describe("a reply too large", () => {
  it("is read back in ranges of at most 1 MiB, and the bytes are checked against the digest", async () => {
    // The hook only records the ranges asked for and returns false, so the scripted fake still answers.
    const ranges: number[] = [];
    const { home, fake } = await fakeHome("reply_too_large", (hook: Hook) => {
      if (hook.request.method === "store.get_blob") {
        const length = (hook.request.params as { length?: number }).length;
        ranges.push(length ?? -1);
      }
      return false;
    });
    closers.push(() => fake.close());
    const client = await KernelClient.connect({ appHome: home, as: "owner" });
    closers.push(() => client.close());
    const result = await client.call(
      "run.events",
      { run_id: "run-big", after_seq: 0 },
      {
        resolveLargeAnswer: { projectId: "proj-alpha" },
      },
    );
    expect(result.run_id).toBe("run-big");
    expect(result.events[0]?.payload).toEqual({ text: "x".repeat(5 << 20) });
    expect(ranges.length).toBe(Math.ceil(((5 << 20) + 300) / (1 << 20)));
    for (const length of ranges) expect(length).toBeGreaterThan(0);
    for (const length of ranges) expect(length).toBeLessThanOrEqual(1 << 20);
    expect(fake.seen.get("store.get_blob")).toBe(Math.ceil(((5 << 20) + 300) / (1 << 20)));
  });

  it("refuses a range whose bytes do not match the digest named by the failure", async () => {
    const digest = "a".repeat(64);
    const { home, fake } = await fakeHome("plain", (hook: Hook) => {
      if (hook.request.method === "run.events") {
        hook.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: hook.request.id,
            error: {
              code: -32004,
              message: "too large",
              data: {
                code: "ERR_REPLY_TOO_LARGE",
                retry: "never",
                details: { sha256: digest, size: 4 },
              },
            },
          })}\n`,
        );
        return true;
      }
      if (hook.request.method === "store.get_blob") {
        const { project_id } = hook.request.params as { project_id: string };
        hook.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: hook.request.id, result: { sha256: digest, project_id, total: 4, offset: 0, length: 4, data_hex: "00000000" } })}\n`,
        );
        return true;
      }
      return false;
    });
    closers.push(() => fake.close());
    const client = await KernelClient.connect({ appHome: home, as: "owner" });
    closers.push(() => client.close());
    const error = await client
      .call(
        "run.events",
        { run_id: "run-big", after_seq: 0 },
        { resolveLargeAnswer: { projectId: "proj-alpha" } },
      )
      .catch((caught: unknown) => caught);
    expect((error as KernelError).code).toBe("ERR_BLOB_CORRUPT");
    expect((error as KernelError).outcome).toBe("answered");
  });
});
