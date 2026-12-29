import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import type { FollowOptions, RunEvent, RunReset } from "../../src/client/follow.ts";
import { TERMINAL_EVENTS } from "../../src/client/follow.ts";
import { type Custom, failure } from "./support/fake-kernel.ts";
import { fakeHome } from "./support/fixtures.ts";
import { removeHomes } from "./support/real-kernel.ts";
import { CASE_FILE_PATH } from "./support/shared-cases.ts";

const RUN = "run-f";

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await removeHomes();
});

/** An event. One that ends the run names the terminal state, as the ledger writes it. */
function event(
  seq: number,
  type = "status",
  payload: Record<string, unknown> = TERMINAL_EVENTS.has(type)
    ? { terminal_state: type === "done" ? "succeeded" : "failed" }
    : {},
): Record<string, unknown> {
  return {
    schema_version: "1.0.0",
    run_id: RUN,
    session_id: "sess-7",
    run_seq: seq,
    ts_utc: "2026-12-23T10:00:00Z",
    event_type: type,
    payload,
  };
}

/** A valid Run record, the snapshot of a reset. Its contract is the template of the case file. */
function snapshot(lastSeq: number, state = "running"): Record<string, unknown> {
  const file = JSON.parse(readFileSync(CASE_FILE_PATH, "utf8")) as {
    contract_template: Record<string, unknown>;
  };
  return {
    run_id: RUN,
    session_id: "sess-7",
    contract: { ...file.contract_template, run_id: RUN },
    contract_revision: 1,
    state,
    last_seq: lastSeq,
    lease_epoch: 1,
    created_at: "2026-12-23T10:00:00Z",
    updated_at: "2026-12-23T10:00:00Z",
  };
}

/** The answer to `run.events` with `follow: true`: the page of events, the cursor, and a reset when one came. */
function answer(
  id: string,
  events: Array<Record<string, unknown>>,
  lastSeq: number,
  reset?: { cursor: number; snapshot: Record<string, unknown> },
): string {
  const result = {
    run_id: RUN,
    events,
    last_seq: lastSeq,
    head_seq: lastSeq,
    ...(reset === undefined ? {} : { reset }),
  };
  return `${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`;
}

async function clientWith(custom: Custom) {
  const { home, fake } = await fakeHome("plain", custom);
  closers.push(() => fake.close());
  const client = await KernelClient.connect({ appHome: home, as: "owner" });
  closers.push(() => client.close());
  return { client, fake };
}

async function collect(
  client: KernelClient,
  options: FollowOptions = {},
  fromSeq = 0,
): Promise<RunEvent[]> {
  const out: RunEvent[] = [];
  for await (const item of client.follow(RUN, fromSeq, options)) out.push(item);
  return out;
}

const seqs = (events: readonly RunEvent[]): number[] => events.map((item) => item.run_seq);

describe("follow reads the answer, then the live notifications", () => {
  it("yields the answer's events and then the notified ones, in order, and ends by itself after a done event", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1), event(2)], 2));
      setTimeout(() => {
        hook.notify("run.event", event(3));
        hook.notify("run.event", event(4, "done"));
      }, 20);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2, 3, 4]);
  });

  it("gives the answer first, also when live messages come in the same piece as the answer", async () => {
    const live = (seq: number, type?: string) =>
      `${JSON.stringify({ jsonrpc: "2.0", method: "run.event", params: event(seq, type) })}\n`;
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      const first = answer(hook.request.id, [event(1), event(2)], 2);
      hook.write(`${first}${live(3)}${live(4, "done")}`);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2, 3, 4]);

    const resets: RunReset[] = [];
    const { client: behind } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      const reset = { cursor: 9, snapshot: snapshot(9) };
      hook.write(`${answer(hook.request.id, [], 9, reset)}${live(10)}${live(11, "done")}`);
      return true;
    });
    const onReset = (reset: RunReset) => resets.push(reset);
    expect(seqs(await collect(behind, { keepAliveMs: 5000, onReset }))).toEqual([10, 11]);
    expect(resets).toHaveLength(1);
  });

  it.each([...TERMINAL_EVENTS])(
    "ends by itself after the terminal event %s, and reads nothing after it",
    async (type) => {
      const { client } = await clientWith((hook) => {
        if (hook.request.method !== "run.events") return false;
        hook.write(answer(hook.request.id, [event(1)], 1));
        setTimeout(() => {
          hook.notify("run.event", event(2, type));
          hook.notify("run.event", event(3));
        }, 20);
        return true;
      });
      expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2]);
    },
  );

  it("does not end on a status event, which the kernel writes for a cancel note", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => {
        hook.notify("run.event", event(2, "status"));
        hook.notify("run.event", event(3, "done"));
      }, 20);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2, 3]);
  });

  it("drops an event it already had", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1), event(2)], 2));
      setTimeout(() => {
        hook.notify("run.event", event(2));
        hook.notify("run.event", event(3));
        hook.notify("run.event", event(4, "done"));
      }, 20);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2, 3, 4]);
  });

  it("raises FollowResetError when a sequence number is missing", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => hook.notify("run.event", event(3)), 20);
      return true;
    });
    await expect(collect(client, { keepAliveMs: 5000 })).rejects.toMatchObject({
      code: "ERR_FOLLOW_RESET",
      details: { expected_seq: 2, received_seq: 3 },
    });
  });

  it("a run.reset notification moves the cursor, is reported with its snapshot, and the follow goes on", async () => {
    const resets: RunReset[] = [];
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => {
        hook.notify("run.reset", { run_id: RUN, cursor: 9, snapshot: snapshot(9) });
        hook.notify("run.event", event(10));
        hook.notify("run.event", event(11, "done"));
      }, 20);
      return true;
    });
    const seen = await collect(client, {
      keepAliveMs: 5000,
      onReset: (reset) => resets.push(reset),
    });
    expect(seqs(seen)).toEqual([1, 10, 11]);
    expect(resets).toHaveLength(1);
    expect(resets[0]).toMatchObject({ run_id: RUN, cursor: 9, snapshot: { last_seq: 9 } });
  });

  it("a catch-up answer that carries a reset is reported, and the follow continues from its cursor", async () => {
    const resets: RunReset[] = [];
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [], 9, { cursor: 9, snapshot: snapshot(9) }));
      setTimeout(() => {
        hook.notify("run.event", event(10));
        hook.notify("run.event", event(11, "done"));
      }, 20);
      return true;
    });
    const seen = await collect(client, {
      keepAliveMs: 5000,
      onReset: (reset) => resets.push(reset),
    });
    expect(seqs(seen)).toEqual([10, 11]);
    expect(resets.map((reset) => reset.cursor)).toEqual([9]);
  });

  it("whoever draws no snapshot gets the events of a reset from the ledger, page by page and once, and then the live ones", async () => {
    const asked: unknown[] = [];
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      const { after_seq, follow } = hook.request.params as { after_seq: number; follow?: boolean };
      if (follow !== true) {
        asked.push(after_seq);
        hook.write(answer(hook.request.id, [event(after_seq + 1), event(after_seq + 2)], 9));
        return true;
      }
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => {
        hook.notify("run.reset", { run_id: RUN, cursor: 7, snapshot: snapshot(7) });
        hook.notify("run.event", event(8));
        hook.notify("run.event", event(9, "done"));
      }, 20);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(asked).toEqual([1, 3, 5]);
  });

  it("a run that has ended while the reader was behind is read to its end", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      const { follow } = hook.request.params as { follow?: boolean };
      if (follow === true) {
        hook.write(answer(hook.request.id, [event(1)], 1));
        const ended = snapshot(3, "succeeded");
        setTimeout(() => hook.notify("run.reset", { run_id: RUN, cursor: 3, snapshot: ended }), 20);
      } else hook.write(answer(hook.request.id, [event(2), event(3, "done")], 3));
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2, 3]);
  });

  it("a run that ends while its missed events are read ends the follow at once, because the kernel says nothing more", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      const { follow } = hook.request.params as { follow?: boolean };
      if (follow === true) {
        hook.write(answer(hook.request.id, [event(1)], 1));
        const works = { run_id: RUN, cursor: 3, snapshot: snapshot(3) };
        setTimeout(() => hook.notify("run.reset", works), 20);
      } else hook.write(answer(hook.request.id, [event(2), event(3), event(4, "done")], 4));
      return true;
    });
    const began = Date.now();
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2, 3, 4]);
    expect(Date.now() - began).toBeLessThan(4000);
  });

  it("whoever draws the snapshot asks the ledger for nothing", async () => {
    let asked = 0;
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      const { follow } = hook.request.params as { follow?: boolean };
      if (follow !== true) {
        asked += 1;
        hook.write(answer(hook.request.id, [event(2), event(3)], 3));
        return true;
      }
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => {
        hook.notify("run.reset", { run_id: RUN, cursor: 3, snapshot: snapshot(3) });
        hook.notify("run.event", event(4, "done"));
      }, 20);
      return true;
    });
    const drawn: number[] = [];
    const onReset = ({ cursor }: { readonly cursor: number }) => drawn.push(cursor);
    expect(seqs(await collect(client, { keepAliveMs: 5000, onReset }))).toEqual([1, 4]);
    expect([drawn, asked]).toEqual([[3], 0]);
  });

  it("events that the ledger does not have any more are left out, and the follow goes on behind them", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      const { follow } = hook.request.params as { follow?: boolean };
      if (follow !== true) {
        const reset = { cursor: 9, snapshot: snapshot(9) };
        hook.write(answer(hook.request.id, [], 9, reset));
        return true;
      }
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => {
        hook.notify("run.reset", { run_id: RUN, cursor: 9, snapshot: snapshot(9) });
        hook.notify("run.event", event(10, "done"));
      }, 20);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 10]);
  });

  it("an error event ends the follow as well", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => hook.notify("run.event", event(2, "error")), 20);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2]);
  });

  it("an error event of a run that goes on does not end the follow", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => {
        hook.notify("run.event", event(2, "error", { text: "a tool failed" }));
        hook.notify("run.event", event(3));
        hook.notify("run.event", event(4, "done"));
      }, 20);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 5000 }))).toEqual([1, 2, 3, 4]);
  });

  it("ends when the run had ended at or before the sequence number that it starts from", async () => {
    const { client, fake } = await clientWith((hook) => {
      if (hook.request.method === "run.get") {
        hook.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: hook.request.id, result: snapshot(4, "cancelled") })}\n`,
        );
        return true;
      }
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [], 4));
      return true;
    });
    expect(await collect(client, { keepAliveMs: 400, reconnectAttempts: 1 }, 4)).toEqual([]);
    expect(fake.seen.get("run.events")).toBe(1);
  });

  it("ends after a reset whose snapshot is an ended run", async () => {
    const resets: RunReset[] = [];
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [], 9, { cursor: 9, snapshot: snapshot(9, "failed") }));
      return true;
    });
    const seen = await collect(client, {
      keepAliveMs: 400,
      reconnectAttempts: 1,
      onReset: (reset) => resets.push(reset),
    });
    expect(seen).toEqual([]);
    expect(resets.map((reset) => reset.cursor)).toEqual([9]);
  });

  it("ends with ERR_CLOSED when its client is closed", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1)], 1));
      return true;
    });
    setTimeout(() => client.close(), 50);
    await expect(
      collect(client, { keepAliveMs: 1000, reconnectAttempts: 0 }),
    ).rejects.toMatchObject({ code: "ERR_CLOSED" });
  });

  it("ends when its signal ends, even while it waits for the next event", async () => {
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1)], 1));
      return true;
    });
    const controller = new AbortController();
    const seen: RunEvent[] = [];
    // The end comes only after the first event, however slow the machine is.
    for await (const item of client.follow(RUN, 0, {
      keepAliveMs: 60_000,
      signal: controller.signal,
    })) {
      seen.push(item);
      setTimeout(() => controller.abort(), 30);
    }
    expect(seqs(seen)).toEqual([1]);
  });
});

describe("follow keeps the connection alive and reconnects a lost one", () => {
  it("a keep-alive every interval keeps the follow on one connection", async () => {
    const connections: number[] = [];
    const { client, fake } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      connections.push(hook.connection);
      hook.write(answer(hook.request.id, [event(1)], 1));
      let beats = 0;
      const timer = setInterval(() => {
        beats += 1;
        hook.notify("kernel.keepalive", {});
        if (beats === 6) {
          clearInterval(timer);
          hook.notify("run.event", event(2));
          hook.notify("run.event", event(3, "done"));
        }
      }, 40);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 150 }))).toEqual([1, 2, 3]);
    expect(new Set(connections).size).toBe(1);
    expect(fake.seen.get("run.events")).toBe(1);
  });

  it("no keep-alive for keepAliveMs is a lost connection: the follow reconnects after its last sequence number", async () => {
    const afters: unknown[] = [];
    const { client } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      afters.push(hook.request.params.after_seq);
      if (hook.count === 0) {
        hook.write(answer(hook.request.id, [event(1)], 1));
        return true;
      }
      hook.write(answer(hook.request.id, [event(2)], 2));
      setTimeout(() => hook.notify("run.event", event(3, "done")), 20);
      return true;
    });
    expect(seqs(await collect(client, { keepAliveMs: 150 }))).toEqual([1, 2, 3]);
    expect(afters).toEqual([0, 1]);
  });

  it("gives up after reconnectAttempts lost connections in a row", async () => {
    const { client, fake } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [], 0));
      hook.close();
      return true;
    });
    await expect(
      collect(client, { keepAliveMs: 5000, reconnectAttempts: 2 }),
    ).rejects.toMatchObject({ code: "ERR_CONNECTION_LOST" });
    expect(fake.seen.get("run.events")).toBe(3);
  });
});

describe("follow stops at ERR_STALE_LEASE and never tries again by itself", () => {
  it("a stale lease on a live connection ends the follow, and the client stops", async () => {
    const { client, fake } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(answer(hook.request.id, [event(1)], 1));
      setTimeout(() => {
        hook.write(failure(null, -32002, "ERR_STALE_LEASE"));
        hook.close();
      }, 20);
      return true;
    });
    await expect(collect(client, { keepAliveMs: 5000 })).rejects.toMatchObject({
      code: "ERR_STALE_LEASE",
    });
    expect(fake.seen.get("run.events")).toBe(1);
    expect(client.closed).toBe(true);
    await expect(client.call("kernel.ping", {})).rejects.toMatchObject({
      code: "ERR_STALE_LEASE",
      outcome: "not_sent",
    });
    expect(fake.seen.get("kernel.ping")).toBeUndefined();
  });

  it("a stale lease in the answer to the subscription ends the follow without a reconnect", async () => {
    const { client, fake } = await clientWith((hook) => {
      if (hook.request.method !== "run.events") return false;
      hook.write(failure(hook.request.id, -32002, "ERR_STALE_LEASE"));
      return true;
    });
    await expect(collect(client, { keepAliveMs: 5000 })).rejects.toMatchObject({
      code: "ERR_STALE_LEASE",
    });
    expect(fake.seen.get("run.events")).toBe(1);
  });
});
