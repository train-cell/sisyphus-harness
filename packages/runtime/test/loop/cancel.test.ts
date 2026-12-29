/** Cancel at every point, with a typed reason (plan H1, H4). A cancelled run has a receipt and leaves nothing unnamed. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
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
  closePlaces,
  closeTasks,
  lines,
  OLD_NOTE,
  Place,
  payloads,
  type RunEvent,
  type TaskDeps,
} from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const turns = () => [
  calls(text("Κοιτάζω"), call("r", "read"), args({ path: "note.md" })),
  calls(call("e", "write"), args({ ...OLD_NOTE, text: "νέο" })),
  says(text("Έτοιμο")),
];
const change = () => turns().slice(1);

/** Aborts when an event of the run fits. */
function cancelAt(fits: (event: NewEvent) => boolean, reason?: unknown): TaskDeps {
  const stop = new AbortController();
  return {
    signal: stop.signal,
    observe: (written) => {
      if (written.kind === "event" && fits(written.event)) stop.abort(reason);
    },
  };
}
const phase = (name: string, turn?: number) => (event: NewEvent) =>
  event.payload.phase === name && (turn === undefined || event.payload.turn === turn);

async function expectClean(
  { at, events }: { at: Place; events: readonly RunEvent[] },
  reason = "user_cancelled",
) {
  expect(await at.receipt()).toMatchObject({ terminal_state: "cancelled", state_reason: reason });
  expect(lines(events).at(-1)).toBe("error cancelled");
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
    const at = await Place.make();
    const ran = await at.run(adapter, cancelAt(fits));
    await expectClean(ran);
    expect(server.player.requests).toHaveLength(requests);
    expect(ran.receipt.outstanding_effects).toEqual([]);
    // The change of the second turn is made only by a run that came so far.
    expect(at.text("note.md")).toBe(requests === 3 ? "νέο" : "παλιό κείμενο");
    // What was not sent used nothing, and that is known.
    if (requests === 0) expect(ran.receipt.usage.output_tokens).toBe(0);
  });

  it("in the stream: what came so far is in the record, and no call of it runs", async () => {
    // The kernel looks at the words before anybody sees them. So the model says the rest only when its reader has gone, and not in the same moment.
    const read = { ...call("r", "read"), delay_ms: 1 };
    const [, ...later] = turns();
    const { adapter, server } = await replay(
      dialect,
      [calls(text("Κοιτάζω"), read, args({ path: "note.md" })), ...later],
      {},
      {
        sleep: (_ms, gone) =>
          new Promise((done) => gone?.addEventListener("abort", () => done(), { once: true })),
      },
    );
    const stop = new AbortController();
    const at = await Place.make();
    const ran = await at.run(adapter, {
      signal: stop.signal,
      observe: (written) => {
        if (written.kind === "text") stop.abort();
      },
    });
    await expectClean(ran);
    const { events, receipt } = ran;
    expect(payloads(events, "tool_start")).toEqual([]);
    expect(payloads(events, "token_delta")).toMatchObject([{ text: "Κοιτάζω" }]);
    expect(server.player.requests).toHaveLength(1);
    // The provider worked on it, and nobody knows how much.
    expect(receipt.usage.output_tokens).toBeNull();
    expect(payloads(events, "answer")).toEqual([]);
    // A cancel is no failure of the provider, so nothing says that the request will be repeated.
    expect(payloads(events, "retry")).toEqual([]);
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
      const at = await Place.make();
      await expectClean(await at.run(adapter, cancelAt(phase("started"), given)), reason);
    }
  });

  it("is the first one, when several come", async () => {
    const { adapter } = await replay("openai", turns());
    const stop = new AbortController();
    const at = await Place.make({ contract: { caps: { max_wall_ms: 5_000 } } });
    at.before.set("read", () => {
      stop.abort();
      at.clock.pass(10_000);
    });
    await expectClean(await at.run(adapter, { signal: stop.signal }));
  });
});

describe("in a tool", () => {
  it("a command that hears it ends, and the calls after it do not begin", async () => {
    const command = "echo begins; sleep 100";
    const { adapter } = await replay("openai", [
      calls(
        ...[call("c", "bash"), args({ command })],
        ...[call("e", "write"), args({ ...OLD_NOTE, text: "νέο" })],
      ),
    ]);
    const stop = new AbortController();
    const at = await Place.make();
    const planned: string[] = [];
    const host = at.host;
    // watches: which calls are planned
    const watched = {
      ...host,
      plan: (...given: Parameters<typeof host.plan>) => {
        planned.push(given[0].callId);
        return host.plan(...given);
      },
    };
    at.before.set("bash", () => {
      // The command runs in the sandbox of the kernel by then.
      setTimeout(() => stop.abort(), 700);
    });
    const began = Date.now();
    const ran = await at.run(adapter, { signal: stop.signal, host: watched });
    await expectClean(ran);
    expect(Date.now() - began).toBeLessThan(50_000);
    expect(at.text("note.md")).toBe("παλιό κείμενο");
    // The command was in the sandbox and has ended there. That is known, so nothing is left open.
    expect(ran.effects).toMatchObject([{ kind: "tool_call", target: "bash", state: "confirmed" }]);
    expect(payloads(ran.events, "tool_result")).toMatchObject([
      { call_id: "c", code: "ERR_TOOL_STOPPED" },
      { call_id: "e", code: "ERR_RUN_STOPPED" },
    ]);
    expect(planned).toEqual(["c"]);
  });

  it("a change that the gate allows after the cancel does not begin", async () => {
    const { adapter } = await replay("openai", change());
    const stop = new AbortController();
    const at = await Place.make();
    // watches: the moment at which the real gate has said yes
    const gate: TaskDeps["gate"] = {
      check: async (...given) => {
        const decision = await at.tools.check(...given);
        expect(decision).toEqual({ allow: true });
        stop.abort();
        return decision;
      },
    };
    const ran = await at.run(adapter, { signal: stop.signal, gate });
    await expectClean(ran);
    expect(ran.effects).toEqual([]);
    expect(at.text("note.md")).toBe("παλιό κείμενο");
    expect(payloads(ran.events, "tool_start")).toEqual([]);
  });

  it.each(["prepared", "dispatched"])(
    "a change that was only %s when the cancel came does not begin, and the record says so",
    async (point) => {
      const { adapter } = await replay("openai", change());
      const stop = new AbortController();
      const at = await Place.make();
      const dispatch = at.store.dispatch.bind(at.store);
      // watches: the real record of the effect. The person stops the run right after it is written.
      at.store.dispatch = async (id) => {
        await dispatch(id);
        if (point === "dispatched") stop.abort();
      };
      const observe: TaskDeps["observe"] = (written) => {
        if (point !== "prepared" || written.kind !== "event") return;
        if (written.event.type === "tool_start") stop.abort();
      };
      let looks = 0;
      const { host } = at;
      // watches: how often the real look at an effect is taken
      const probe: typeof host.probe = async (...given) => {
        looks += 1;
        return at.tools.probe(...given);
      };
      const ran = await at.run(adapter, {
        ...{ signal: stop.signal, observe, host: { ...host, probe } },
      });
      await expectClean(ran);
      expect(at.text("note.md")).toBe("παλιό κείμενο");
      // Nobody had to look: it is known that the tool was never called.
      expect(looks).toBe(0);
      expect(ran.receipt.outstanding_effects).toEqual([]);
      const [effect] = ran.effects;
      expect(ran.effects).toMatchObject([{ kind: "file_write", state: "reconciled" }]);
      expect(payloads(ran.events, "reconciled")).toMatchObject([
        { effects: [{ effect_id: effect?.effect_id, seen: "not_applied" }] },
      ]);
      expect(payloads(ran.events, "tool_result")[0]?.code).toBe("ERR_RUN_STOPPED");
    },
  );

  it.each([
    ["before its work", "παλιό κείμενο", 0],
    ["after its work", "νέο", 0],
    ["and another program wrote meanwhile", "κάποιου άλλου", 1],
  ])(
    "a change that was cut off %s is looked at, and the receipt is right about it",
    async (when, now, outstanding) => {
      const { adapter } = await replay("openai", change());
      const stop = new AbortController();
      const at = await Place.make();
      at[when === "before its work" ? "before" : "after"].set("write", (_call, signal) => {
        if (outstanding === 1) writeFileSync(join(at.root, "note.md"), now);
        stop.abort();
        signal.throwIfAborted();
      });
      const ran = await at.run(adapter, { signal: stop.signal });
      await expectClean(ran);
      expect(at.text("note.md")).toBe(now);
      expect(ran.receipt.outstanding_effects).toHaveLength(outstanding);
    },
  );

  it("a tool that does not listen is left behind after a short time", async () => {
    const { adapter } = await replay("openai", change());
    const stop = new AbortController();
    const at = await Place.make();
    // stands in: a tool with a fault, because each real one ends when it is told
    at.before.set("write", () => {
      stop.abort();
      // The time passes only after the runtime has begun to wait.
      setImmediate(() => at.clock.pass(5_000));
      return new Promise(() => {});
    });
    const ran = await at.run(adapter, { signal: stop.signal });
    await expectClean(ran);
    expect(payloads(ran.events, "tool_result")[0]?.code).toBe("ERR_NOT_STOPPED");
    const { outstanding_effects } = ran.receipt;
    expect(outstanding_effects).toMatchObject([{ target: "note.md", state: "unknown" }]);
  });

  it("a change that was left behind stays unknown, because it may still happen after the look", async () => {
    const { adapter } = await replay("openai", change());
    const stop = new AbortController();
    const at = await Place.make();
    const late = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    // stands in: a tool with a fault, which does its work long after it was told to stop
    const run: typeof at.host.run = async (planned) => {
      stop.abort();
      setImmediate(() => at.clock.pass(5_000));
      await late.promise;
      const outcome = await at.tools.run(planned, new AbortController().signal);
      written.resolve();
      return outcome;
    };
    const ran = await at.run(adapter, { signal: stop.signal, host: { ...at.host, run } });
    // At the time of the look the file is still the old one.
    expect(at.text("note.md")).toBe("παλιό κείμενο");
    late.resolve();
    await written.promise;
    expect(at.text("note.md")).toBe("νέο");
    await expectClean(ran);
    const { outstanding_effects } = ran.receipt;
    expect(outstanding_effects).toMatchObject([{ target: "note.md", state: "unknown" }]);
  });

  it("and then the record is lost: there is no receipt, because nothing could write it", async () => {
    const { adapter } = await replay("openai", turns());
    const stop = new AbortController();
    const at = await Place.make();
    at.after.set("read", async () => {
      stop.abort();
      await at.store.close();
    });
    const ended = at.run(adapter, { signal: stop.signal });
    await expect(ended).rejects.toMatchObject({ code: "ERR_CLOSED" });
    expect(await at.receipt()).toBeNull();
    expect(payloads(await at.events(), "tool_result")).toEqual([]);
  });

  it.each(["plan", "gate", "check"])(
    "a %s that does not listen does not hold the run",
    async (who) => {
      const { adapter } = await replay("openai", who === "check" ? [says(text("ok"))] : turns());
      const stop = new AbortController();
      const at = await Place.make();
      // stands in: a part of ours with a fault, because each real one ends when it is told
      const hang = () => {
        stop.abort();
        setImmediate(() => at.clock.pass(5_000));
        return new Promise<never>(() => {});
      };
      const ran = await at.run(adapter, {
        signal: stop.signal,
        ...(who === "plan" ? { host: { ...at.host, plan: hang } } : {}),
        ...(who === "gate" ? { gate: { check: hang } } : {}),
        ...(who === "check" ? { checks: { run: hang } } : {}),
      });
      await expectClean(ran);
    },
  );
});

describe("from outside", () => {
  it("while the model answers: the receipt of the one who cancelled stands", async () => {
    // The rest of this answer would come after ten minutes.
    const slow = says(text("Μισή απάντ"), text("ηση", 600_000));
    const { adapter } = await replay("openai", [slow], {}, {});
    const at = await Place.make();
    const cancels: Promise<void>[] = [];
    const ran = await at.run(adapter, {
      observe: (written) => {
        if (written.kind === "text") cancels.push(at.cancel("system"));
      },
    });
    await Promise.all(cancels);
    expect(cancels).toHaveLength(1);
    expect(ran.receipt).toEqual(await at.receipt());
    await expectClean(ran, "system_cancelled");
  });

  it("in a change: the outcome is still recorded, and nothing else", async () => {
    const { adapter } = await replay("openai", change());
    const at = await Place.make();
    at.after.set("write", () => at.cancel());
    const { receipt, effects, events } = await at.run(adapter);
    expect(at.text("note.md")).toBe("νέο");
    expect(receipt.outstanding_effects).toMatchObject([{ state: "dispatched" }]);
    expect(effects.map((effect) => effect.state)).toEqual(["confirmed"]);
    expect(lines(events).at(-1)).toBe("error cancelled");
  });
});
