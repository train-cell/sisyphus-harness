import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import { KernelError } from "../../src/client/errors.ts";
import type { Hook } from "./support/fake-kernel.ts";
import { fakeHome } from "./support/fixtures.ts";
import { removeHomes } from "./support/real-kernel.ts";

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await removeHomes();
});

/** Answers run.events from a script: the n-th call gets the n-th list, and an empty list after the script. */
function scripted(
  lists: Array<Array<{ run_seq: number }> | "close">,
  requests: Array<{ after: number; connection: number }>,
) {
  return (hook: Hook): boolean => {
    if (hook.request.method !== "run.events") return false;
    const params = hook.request.params as { after_seq: number };
    requests.push({ after: params.after_seq, connection: hook.connection });
    const next = lists[hook.count] ?? [];
    if (next === "close") {
      hook.close();
      return true;
    }
    const events = next.map((event) => ({
      schema_version: "1.0.0",
      run_id: "run-f",
      session_id: "sess-7",
      run_seq: event.run_seq,
      ts_utc: "2026-12-23T10:00:00Z",
      event_type: "status",
      payload: {},
    }));
    const last =
      events.length > 0
        ? (events[events.length - 1]?.run_seq ?? params.after_seq)
        : params.after_seq;
    hook.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: hook.request.id, result: { run_id: "run-f", events, last_seq: last } })}\n`,
    );
    return true;
  };
}

async function clientWith(custom: Parameters<typeof fakeHome>[1]) {
  const { home, fake } = await fakeHome("plain", custom);
  closers.push(() => fake.close());
  const client = await KernelClient.connect({ appHome: home, as: "owner" });
  closers.push(() => client.close());
  return client;
}

describe("follow", () => {
  it("reads the events after its cursor, in order, and drops the ones it has already had", async () => {
    const requests: Array<{ after: number; connection: number }> = [];
    const client = await clientWith(
      scripted(
        [[{ run_seq: 1 }, { run_seq: 2 }], [{ run_seq: 2 }, { run_seq: 3 }], [], [{ run_seq: 4 }]],
        requests,
      ),
    );
    const seen: number[] = [];
    const controller = new AbortController();
    for await (const event of client.follow("run-f", 0, { signal: controller.signal, pollMs: 5 })) {
      seen.push(event.run_seq);
      if (event.run_seq === 4) controller.abort();
    }
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(requests.slice(0, 4).map((request) => request.after)).toEqual([0, 2, 3, 3]);
  });

  it("raises a typed reset when the sequence jumps, and says where it expected the next event", async () => {
    const requests: Array<{ after: number; connection: number }> = [];
    const client = await clientWith(scripted([[{ run_seq: 1 }, { run_seq: 3 }]], requests));
    const seen: number[] = [];
    const error = await (async () => {
      try {
        for await (const event of client.follow("run-f", 0, { pollMs: 5 }))
          seen.push(event.run_seq);
        return null;
      } catch (caught) {
        return caught;
      }
    })();
    expect(seen).toEqual([1]);
    expect(error).toBeInstanceOf(KernelError);
    expect((error as KernelError).code).toBe("ERR_FOLLOW_RESET");
    expect((error as KernelError).details).toEqual({
      run_id: "run-f",
      expected_seq: 2,
      received_seq: 3,
    });
  });

  it("reconnects after a lost connection and goes on after the last sequence number", async () => {
    const requests: Array<{ after: number; connection: number }> = [];
    const client = await clientWith(
      scripted([[{ run_seq: 1 }], "close", [{ run_seq: 2 }]], requests),
    );
    const seen: number[] = [];
    const controller = new AbortController();
    for await (const event of client.follow("run-f", 0, { signal: controller.signal, pollMs: 5 })) {
      seen.push(event.run_seq);
      if (event.run_seq === 2) controller.abort();
    }
    expect(seen).toEqual([1, 2]);
    const afterReconnect = requests.filter((request) => request.connection === 2);
    expect(afterReconnect.length).toBeGreaterThan(0);
    expect(afterReconnect[0]?.after).toBe(1);
  });

  it("ends without an error when its signal is aborted while it waits", async () => {
    const client = await clientWith(scripted([], []));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 60);
    const seen: number[] = [];
    for await (const event of client.follow("run-f", 0, { signal: controller.signal, pollMs: 5 })) {
      seen.push(event.run_seq);
    }
    expect(seen).toEqual([]);
  });
});
