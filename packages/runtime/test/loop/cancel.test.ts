/** Cancel at every point, with a typed reason (plan H1, H4). A cancelled run has a receipt and leaves nothing unnamed. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import type { NewEvent } from "../../src/kernel/run-store.ts";
import { Cancelled } from "../../src/loop/control.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../support/replay.ts";
import {
  contractOf,
  lines,
  payloads,
  run,
  type TaskOptions,
  TestClock,
  World,
} from "../support/task.ts";

afterEach(closeReplays);

const turns = () => [
  calls(text("Κοιτάζω"), call("r", "read"), args({ path: "note.md" })),
  calls(call("e", "edit"), args({ path: "note.md", text: "νέο" })),
  says(text("Έτοιμο")),
];

/** Aborts when an event of the run fits. */
function cancelAt(fits: (event: NewEvent) => boolean, reason?: unknown) {
  const stop = new AbortController();
  const observe: TaskOptions["observe"] = (written) => {
    if (written.kind === "event" && fits(written.event)) stop.abort(reason);
  };
  return { signal: stop.signal, observe: observe ?? (() => {}) };
}
const phase = (name: string, turn?: number) => (event: NewEvent) =>
  event.payload.phase === name && (turn === undefined || event.payload.turn === turn);

function expectClean(store: MemoryRunStore, reason = "user_cancelled") {
  expect(store.run.receipt).toMatchObject({ terminal_state: "cancelled", state_reason: reason });
  expect(lines(store).at(-1)).toBe("error cancelled");
}

describe.each(DIALECTS)("through %s", (dialect) => {
  it.each<[string, (event: NewEvent) => boolean, number]>([
    ["before the first request", phase("started"), 0],
    ["right before a request is sent", phase("request", 1), 0],
    ["between the answer and its calls", phase("answer", 1), 1],
    ["when a tool begins", (event) => event.type === "tool_start", 1],
    ["between two turns", (event) => event.type === "tool_result", 1],
    ["before the checks", phase("verifying"), 3],
    ["after the checks, before the receipt", phase("check"), 3],
  ])("%s", async (_name, fits, requests) => {
    const { adapter, server } = await replay(dialect, turns());
    const { store, receipt } = await run(adapter, cancelAt(fits));
    expectClean(store);
    expect(server.player.requests).toHaveLength(requests);
    expect(receipt.outstanding_effects).toEqual([]);
    // What was not sent used nothing, and that is known.
    if (requests === 0) expect(receipt.usage.output_tokens).toBe(0);
  });

  it("in the stream: what came so far is in the record, and no call of it runs", async () => {
    const { adapter, server } = await replay(dialect, turns());
    const stop = new AbortController();
    const { store, world, receipt } = await run(adapter, {
      signal: stop.signal,
      observe: (written) => {
        if (written.kind === "text") stop.abort();
      },
    });
    expectClean(store);
    expect(world.log).toEqual([]);
    expect(server.player.requests).toHaveLength(1);
    // The provider worked on it, and nobody knows how much.
    expect(receipt.usage.output_tokens).toBeNull();
    expect(payloads(store, "answer")).toEqual([]);
    // A cancel is no failure of the provider, so nothing says that the request will be repeated.
    expect(payloads(store, "retry")).toEqual([]);
  });
});

describe("the reason", () => {
  it("is the one that the caller gives, when it is a state reason", async () => {
    for (const [given, reason] of [
      [new Cancelled("surface_closed"), "surface_closed"],
      [new Cancelled("Όχι έτσι!"), "user_cancelled"],
      ["whatever", "user_cancelled"],
    ] as const) {
      const { adapter } = await replay("openai", turns());
      const { store } = await run(adapter, cancelAt(phase("started"), given));
      expectClean(store, reason);
    }
  });

  it("is the first one, when several come", async () => {
    const { adapter } = await replay("openai", turns());
    const stop = new AbortController();
    const clock = new TestClock();
    const world = new World();
    world.acts.set("read", () => {
      stop.abort();
      clock.pass(10_000);
      return { ok: true, text: "" };
    });
    const { store } = await run(adapter, {
      signal: stop.signal,
      clock,
      world,
      contract: { caps: { max_wall_ms: 5_000 } },
    });
    expectClean(store);
  });
});

describe("in a tool", () => {
  it("a tool that hears it ends, and the calls after it do not begin", async () => {
    const { adapter } = await replay("openai", [
      calls(
        call("r", "read"),
        args({ path: "note.md" }),
        call("e", "edit"),
        args({ path: "note.md", text: "νέο" }),
      ),
    ]);
    const stop = new AbortController();
    const world = new World();
    world.acts.set("read", async (_call, signal) => {
      stop.abort();
      signal.throwIfAborted();
      return { ok: true, text: "" };
    });
    const planned: string[] = [];
    const plan = world.plan.bind(world);
    world.plan = async (call) => {
      planned.push(call.callId);
      return plan(call);
    };
    const { store } = await run(adapter, { signal: stop.signal, world });
    expectClean(store);
    expect(world.writes.size).toBe(0);
    expect(store.effects.size).toBe(0);
    expect(planned).toEqual(["r"]);
  });

  it("a change that the gate allows after the cancel does not begin", async () => {
    const { adapter } = await replay("openai", turns().slice(1));
    const stop = new AbortController();
    const check = async () => {
      stop.abort();
      return { allow: true } as const;
    };
    const { store, world } = await run(adapter, { signal: stop.signal, gate: { check } });
    expectClean(store);
    expect(world.log).toEqual([]);
    expect(lines(store).filter((line) => line.startsWith("tool_start"))).toEqual([]);
  });

  it.each(["prepared", "dispatched"])(
    "a change that was only %s when the cancel came does not begin, and the record says so",
    async (point) => {
      const { adapter } = await replay("openai", turns().slice(1));
      const stop = new AbortController();
      const store = new MemoryRunStore(contractOf());
      const dispatch = store.dispatch.bind(store);
      store.dispatch = async (id) => {
        await dispatch(id);
        if (point === "dispatched") stop.abort();
      };
      const observe: TaskOptions["observe"] = (written) => {
        if (point !== "prepared" || written.kind !== "event") return;
        if (written.event.type === "tool_start") stop.abort();
      };
      const world = new World();
      const probe = vi.spyOn(world, "probe");
      const { receipt } = await run(adapter, { signal: stop.signal, store, world, observe });
      expectClean(store);
      expect(world.log).toEqual([]);
      // Nobody had to look: it is known that the tool was never called.
      expect(probe).not.toHaveBeenCalled();
      expect(receipt.outstanding_effects).toEqual([]);
      expect([...store.effects.values()].map((effect) => effect.state)).toEqual(["reconciled"]);
      expect(payloads(store, "reconciled")).toMatchObject([
        { effects: [{ effect_id: "effect-1", seen: "not_applied" }] },
      ]);
      expect(payloads(store, "tool_result")[0]?.code).toBe("ERR_RUN_STOPPED");
    },
  );

  it("a change that was cut off is looked at, and the receipt is right about it", async () => {
    for (const seen of ["applied", "unknown"] as const) {
      const { adapter } = await replay("openai", turns().slice(1));
      const stop = new AbortController();
      const world = new World();
      world.probe = async () => seen;
      world.acts.set("edit", async (_call, signal) => {
        stop.abort();
        signal.throwIfAborted();
        return { ok: true, text: "" };
      });
      const { store, receipt } = await run(adapter, { signal: stop.signal, world });
      expectClean(store);
      expect(receipt.outstanding_effects).toHaveLength(seen === "applied" ? 0 : 1);
    }
  });

  it("a tool that does not listen is left behind after a short time", async () => {
    const { adapter } = await replay("openai", turns().slice(1));
    const stop = new AbortController();
    const world = new World();
    const clock = new TestClock();
    world.probe = async () => "unknown";
    world.acts.set("edit", () => {
      stop.abort();
      // The time passes only after the runtime has begun to wait.
      setImmediate(() => clock.pass(5_000));
      return new Promise(() => {});
    });
    const { store, receipt } = await run(adapter, { signal: stop.signal, world, clock });
    expectClean(store);
    expect(payloads(store, "tool_result")[0]?.code).toBe("ERR_NOT_STOPPED");
    expect(receipt.outstanding_effects).toMatchObject([{ target: "note.md", state: "unknown" }]);
  });

  it("a change that was left behind stays unknown, because it may still happen after the look", async () => {
    const { adapter } = await replay("openai", turns().slice(1));
    const stop = new AbortController();
    const world = new World();
    const clock = new TestClock();
    const late = Promise.withResolvers<void>();
    world.acts.set("edit", async (planned) => {
      stop.abort();
      setImmediate(() => clock.pass(5_000));
      await late.promise;
      return world.act(planned);
    });
    // At the time of the look the file is still the old one.
    const { store, receipt } = await run(adapter, { signal: stop.signal, world, clock });
    expect(world.writes.size).toBe(0);
    late.resolve();
    await new Promise((next) => setImmediate(next));
    expect(world.writes.get("note.md")).toBe(1);
    expectClean(store);
    expect(receipt.outstanding_effects).toMatchObject([{ target: "note.md", state: "unknown" }]);
  });

  it("and then the record breaks: there is no receipt, because nothing could write it", async () => {
    const { adapter } = await replay("openai", turns());
    const stop = new AbortController();
    const store = new MemoryRunStore(contractOf());
    const append = store.append.bind(store);
    store.append = async (event) => {
      if (event.type === "tool_result") throw new Error("the disk is gone");
      return append(event);
    };
    const world = new World();
    world.acts.set("read", () => {
      stop.abort();
      return { ok: true, text: "" };
    });
    const ended = run(adapter, { signal: stop.signal, store, world });
    await expect(ended).rejects.toThrow("the disk is gone");
    expect(store.run.receipt).toBeUndefined();
  });

  it.each(["plan", "gate", "check"])(
    "a %s that does not listen does not hold the run",
    async (who) => {
      const { adapter } = await replay("openai", who === "check" ? [says(text("ok"))] : turns());
      const stop = new AbortController();
      const world = new World();
      const clock = new TestClock();
      const hang = () => {
        stop.abort();
        setImmediate(() => clock.pass(5_000));
        return new Promise<never>(() => {});
      };
      if (who === "plan") world.plan = hang;
      const { store } = await run(adapter, {
        signal: stop.signal,
        world,
        clock,
        ...(who === "gate" ? { gate: { check: hang } } : {}),
        ...(who === "check" ? { checks: { run: hang } } : {}),
      });
      expectClean(store);
    },
  );
});

describe("from outside", () => {
  it("while the model answers: the receipt of the one who cancelled stands", async () => {
    const { adapter } = await replay("openai", turns());
    const store = new MemoryRunStore(contractOf());
    const { receipt } = await run(adapter, {
      store,
      observe: (written) => {
        if (written.kind === "text") store.cancelFromOutside("system_cancelled");
      },
    });
    expect(receipt).toEqual(store.run.receipt);
    expect(receipt.state_reason).toBe("system_cancelled");
    expect(lines(store).at(-1)).toBe("error cancelled");
  });

  it("in a change: the outcome is still recorded, and nothing else", async () => {
    const { adapter } = await replay("openai", turns().slice(1));
    const store = new MemoryRunStore(contractOf());
    const world = new World();
    world.acts.set("edit", (planned) => {
      store.cancelFromOutside();
      return world.act(planned);
    });
    const { receipt } = await run(adapter, { store, world });
    expect(receipt.outstanding_effects).toMatchObject([{ state: "dispatched" }]);
    expect([...store.effects.values()].map((effect) => effect.state)).toEqual(["confirmed"]);
    expect(lines(store).at(-1)).toBe("error cancelled");
  });
});
