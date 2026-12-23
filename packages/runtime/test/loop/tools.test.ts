/** The path of a call: order, gate, effects, output (plan 7.1 steps 4 and 5, H1). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeError } from "../../src/errors.ts";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import type { TaskContract, ToolCall, ToolGate } from "../../src/loop/ports.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import {
  contractOf,
  lines,
  payloads,
  READ,
  run,
  START,
  type TaskOptions,
  TestClock,
  World,
} from "../support/task.ts";

afterEach(closeReplays);

const read = (id: string, path: string) => [call(id, "read"), args({ path })];
const edit = (id: string, path: string, value = "νέο") => [
  call(id, "edit"),
  args({ path, text: value }),
];
const done = says(text("Έτοιμο"));

/** A world whose tools need a few turns of the event loop, so that calls can overlap. */
function slowWorld(): World {
  const world = new World();
  for (const name of ["a.md", "b.md", "c.md"]) world.files.set(name, name);
  const slowly = async (planned: Parameters<World["act"]>[0]) => {
    for (let n = 0; n < 5; n += 1) await new Promise((next) => setImmediate(next));
    return world.act(planned);
  };
  world.acts.set("read", slowly);
  world.acts.set("edit", slowly);
  return world;
}

describe("the order of the calls of one answer", () => {
  it("reads run side by side, changes alone and in order, and a read sees the change before it", async () => {
    const { adapter, server } = await replay("openai", [
      calls(
        ...read("r1", "a.md"),
        ...read("r2", "b.md"),
        ...edit("e1", "a.md", "πρώτο"),
        ...edit("e2", "a.md", "δεύτερο"),
        ...read("r3", "a.md"),
        ...read("r4", "c.md"),
      ),
      done,
    ]);
    const world = slowWorld();
    await run(adapter, { world });
    expect(world.log.slice(0, 2)).toEqual(["read a.md begins", "read b.md begins"]);
    expect(world.log.slice(4, 8)).toEqual([
      "edit a.md begins",
      "edit a.md ends",
      "edit a.md begins",
      "edit a.md ends",
    ]);
    expect(world.log.slice(8, 10)).toEqual(["read a.md begins", "read c.md begins"]);
    const results = server.player.requests[1]?.request.messages.slice(-6) ?? [];
    expect(results.map((message) => message.text)).toEqual([
      "a.md",
      "b.md",
      "wrote a.md",
      "wrote a.md",
      "δεύτερο",
      "c.md",
    ]);
  });

  it("no more calls run at once than the settings allow", async () => {
    const many = ["a.md", "b.md", "c.md", "note.md"].flatMap((path, n) => read(`r${n}`, path));
    const { adapter } = await replay("openai", [calls(...many), done]);
    const world = slowWorld();
    let now = 0;
    let most = 0;
    world.acts.set("read", async (planned) => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((next) => setImmediate(next));
      now -= 1;
      return world.act(planned);
    });
    await run(adapter, { world, settings: { parallelism: 2 } });
    expect(most).toBe(2);
  });
});

describe("the gate", () => {
  it("is asked about every call with its plan, right before the call", async () => {
    const { adapter } = await replay("openai", [
      calls(...edit("e1", "a.md"), ...edit("e2", "b.md")),
      done,
    ]);
    const world = new World();
    const seen: unknown[] = [];
    const gate: ToolGate = {
      check: async (planned) => {
        seen.push([planned.values.path, planned.plan.effects[0]?.target, world.log.length]);
        return { allow: true };
      },
    };
    await run(adapter, { world, gate });
    expect(seen).toEqual([
      ["a.md", "a.md", 0],
      ["b.md", "b.md", 2],
    ]);
  });

  it("a call that it refuses does not run and leaves no effect, and the model hears why", async () => {
    const { adapter, server } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const gate: ToolGate = {
      check: async () => ({ allow: false, code: "ERR_SCOPE", reason: "Το αρχείο είναι εκτός." }),
    };
    const { store, world } = await run(adapter, { gate });
    expect(world.log).toEqual([]);
    expect(store.effects.size).toBe(0);
    expect(payloads(store, "tool_start")).toEqual([]);
    const told = server.player.requests[1]?.request.messages.at(-1)?.text;
    expect(told).toBe("ERR_SCOPE: Not run. Το αρχείο είναι εκτός.");
  });

  it("a gate that fails allows nothing", async () => {
    const { adapter } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const gate: ToolGate = {
      check: async () => {
        throw new Error("the rules cannot be read");
      },
    };
    const { store, world } = await run(adapter, { gate });
    expect(world.log).toEqual([]);
    expect(payloads(store, "tool_result")[0]?.code).toBe("ERR_GATE");
  });
});

const states = (store: MemoryRunStore) => [...store.effects.values()].map((effect) => effect.state);

describe("a change", () => {
  it("is prepared and dispatched before it runs, and confirmed after it", async () => {
    const { adapter } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const world = new World();
    const store = new MemoryRunStore(contractOf());
    world.acts.set("edit", (planned) => {
      expect(states(store)).toEqual(["dispatched"]);
      expect(store.effects.get("effect-1")).toMatchObject({ kind: "file_write", target: "a.md" });
      return world.act(planned);
    });
    const { receipt } = await run(adapter, { world, store });
    expect(states(store)).toEqual(["confirmed"]);
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("that failed is unknown until the runtime has looked, and it is not done again", async () => {
    for (const written of [true, false]) {
      const { adapter, server } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
      const world = new World();
      world.acts.set("edit", (planned) => {
        if (written) world.act(planned);
        throw new RuntimeError("ERR_TIMEOUT", "no answer in time");
      });
      const { receipt, store } = await run(adapter, { world });
      expect(states(store)).toEqual(["reconciled"]);
      expect(lines(store).slice(5, 9)).toEqual([
        "tool_start edit",
        "status reconciling",
        "status reconciled running",
        "tool_result edit false ERR_TIMEOUT",
      ]);
      expect(world.writes.get("a.md")).toBe(written ? 1 : undefined);
      const told = server.player.requests[1]?.request.messages.at(-1)?.text;
      expect(told).toContain(written ? "a.md: it happened" : "a.md: it did not happen");
      expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
    }
  });

  it("whose outcome nobody can see ends the run, and the receipt names it", async () => {
    const answers: (World["probe"] | undefined)[] = [
      async () => "unknown",
      async () => {
        throw new Error("the disk is gone");
      },
      undefined,
    ];
    for (const probe of answers) {
      const { adapter, server } = await replay("openai", [
        calls(...edit("e1", "a.md"), ...edit("e2", "b.md")),
        done,
      ]);
      const world = new World();
      Object.defineProperty(world, "probe", { value: probe });
      world.acts.set("edit", () => ({ ok: false, text: "?", effect: "unknown" }));
      const { receipt, store } = await run(adapter, { world });
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
      expect(receipt.outstanding_effects).toMatchObject([{ target: "a.md", state: "unknown" }]);
      // The second change of the same answer never began.
      expect(store.effects.size).toBe(1);
      expect(server.player.requests).toHaveLength(1);
    }
  });

  it("is not known when the look takes too long", async () => {
    const { adapter } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const world = new World();
    const clock = new TestClock();
    let told = false;
    const probe = (_effect: unknown, signal: AbortSignal) => {
      signal.addEventListener("abort", () => {
        told = true;
      });
      setImmediate(() => clock.pass(5_000));
      return new Promise<never>(() => {});
    };
    Object.defineProperty(world, "probe", { value: probe });
    world.acts.set("edit", () => ({ ok: false, text: "?", effect: "unknown" }));
    const { receipt } = await run(adapter, { world, clock });
    expect(receipt.state_reason).toBe("effect_unknown");
    expect(told).toBe(true);
  });

  it("with many parts is looked at in the time of one look", async () => {
    const { adapter } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const world = new World();
    const clock = new TestClock();
    const effects = ["a.md", "b.md", "c.md"].map((target) => ({ kind: "file_write", target }));
    world.plan = async () => ({ summary: "edit", effects });
    let looks = 0;
    world.probe = () => {
      looks += 1;
      if (looks === effects.length) setImmediate(() => clock.pass(5_000));
      return new Promise<never>(() => {});
    };
    world.acts.set("edit", () => ({ ok: false, text: "?", effect: "unknown" }));
    const { receipt } = await run(adapter, { world, clock });
    expect(receipt.state_reason).toBe("effect_unknown");
    expect(receipt.outstanding_effects).toHaveLength(3);
    expect(clock.now()).toBe(START + 5_000);
  });

  it("that the tool refused by itself needs no look", async () => {
    const { adapter } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const world = new World();
    const probe = vi.spyOn(world, "probe");
    world.acts.set("edit", () => ({ ok: false, code: "ERR_STALE", text: "παλιό", effect: "none" }));
    const { store, receipt } = await run(adapter, { world });
    expect(probe).not.toHaveBeenCalled();
    // "confirmed" would say that the file was written.
    expect(states(store)).toEqual(["reconciled"]);
    expect(payloads(store, "reconciled")).toMatchObject([
      { effects: [{ effect_id: "effect-1", seen: "not_applied" }] },
    ]);
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("that names no effect still leaves one in the record", async () => {
    const { adapter } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const world = new World();
    world.plan = async () => ({ summary: "edit", effects: [] });
    const { store } = await run(adapter, { world });
    expect([...store.effects.values()]).toMatchObject([{ kind: "tool_call", target: "edit" }]);
  });

  it("planned by a tool that only reads is not run", async () => {
    const { adapter } = await replay("openai", [calls(...read("r1", "note.md")), done]);
    const world = new World();
    world.plan = async () => ({ summary: "", effects: [{ kind: "file_write", target: "x" }] });
    const { store } = await run(adapter, { world });
    expect(world.log).toEqual([]);
    expect(payloads(store, "tool_result")[0]?.code).toBe("ERR_TOOL_HOST");
  });
});

describe("the result of a tool", () => {
  it("that is long is cut for the model in the middle, and all of it is kept", async () => {
    const { adapter, server } = await replay("openai", [calls(...read("r1", "note.md")), done]);
    const world = new World();
    const whole = Array.from({ length: 3_000 }, (_, n) => `γραμμή ${n}`).join("\n");
    world.files.set("note.md", whole);
    const { store } = await run(adapter, { world, settings: { maxToolOutputBytes: 1_000 } });
    const told = server.player.requests[1]?.request.messages.at(-1)?.text ?? "";
    expect(Buffer.byteLength(told)).toBeLessThan(1_300);
    expect(told.startsWith("γραμμή 0\n")).toBe(true);
    expect(told.endsWith("γραμμή 2999")).toBe(true);
    const handles = payloads(store, "tool_result")[0]?.output as string[];
    expect(told).toContain(handles[0]);
    expect(await store.read(handles)).toBe(whole);
  });

  it("that failed says its code first, and a broken letter does not reach the provider", async () => {
    const { adapter, server } = await replay("openai", [
      calls(...read("r1", "missing.md"), ...read("r2", "note.md")),
      done,
    ]);
    const world = new World();
    world.files.set("note.md", "a\ud83d b");
    await run(adapter, { world });
    const told = server.player.requests[1]?.request.messages.slice(-2).map((m) => m.text);
    expect(told).toEqual(["ERR_FILE_MISSING: there is no file missing.md", "a\ufffd b"]);
  });
});

describe("half a letter", () => {
  const half = "μισό \ud83e";
  const world = new World();
  const plan = async (call: ToolCall) => {
    const planned = await World.prototype.plan.call(world, call);
    return { summary: half, effects: planned.effects.map((one) => ({ ...one, target: half })) };
  };
  const failing = new World();
  failing.acts.set("edit", () => ({ ok: false, code: half, text: half, effect: "none" }));
  it.each<[string, () => TaskOptions]>([
    [
      "what the user says",
      () => {
        const said = [half];
        return { steering: async () => said.splice(0) };
      },
    ],
    ["the plan of a tool", () => ({ world: Object.assign(new World(), { plan }) })],
    ["the error of a tool", () => ({ world: failing })],
    [
      "the gate",
      () => ({ gate: { check: async () => ({ allow: false, code: half, reason: half }) } }),
    ],
    [
      "a check",
      () => ({
        checks: { run: async ({ check_id }) => ({ check_id, outcome: "passed", detail: half }) },
      }),
    ],
    ["the system prompt", () => ({ systemPrompt: half })],
  ])("in %s ends no run without a receipt, and no provider gets it", async (_name, options) => {
    const { adapter, bodies } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const { receipt } = await run(adapter, options());
    expect(receipt.terminal_state).toBe("succeeded");
    expect(bodies).toHaveLength(2);
    expect(bodies.join("")).not.toMatch(/\\ud83e/);
  });
});

describe("the tools of a contract", () => {
  const offered = async (contract: Partial<TaskContract>) => {
    const { adapter, server } = await replay("openai", [done]);
    await run(adapter, { contract });
    return server.player.requests[0]?.request.tools.map((tool) => tool.name);
  };

  it("are those of its classes, none without a class, and none that changes in a plan", async () => {
    expect(await offered({})).toEqual(["read", "edit"]);
    expect(await offered({ tool_classes: ["read"] })).toEqual(["read"]);
    expect(await offered({ tool_classes: [] })).toEqual([]);
    expect(await offered({ mode: "plan" })).toEqual(["read"]);
  });

  it("that were not offered cannot be called", async () => {
    const { adapter } = await replay("openai", [calls(...edit("e1", "a.md")), done]);
    const { store, world } = await run(adapter, { contract: { mode: "plan" } });
    expect(world.log).toEqual([]);
    expect(payloads(store, "tool_result")[0]?.code).toBe("ERR_TOOL_UNKNOWN");
  });

  it("have names of their own that a provider takes, or the run does not even begin", async () => {
    const { adapter } = await replay("openai", [done]);
    for (const tools of [
      [READ, READ],
      [READ, { ...READ, name: "διάβασε" }],
    ]) {
      const world = new World();
      Object.defineProperty(world, "tools", { value: tools });
      const store = new MemoryRunStore(contractOf());
      const begun = run(adapter, { world, store });
      await expect(begun).rejects.toMatchObject({ code: "ERR_TOOL_HOST" });
      expect(store.events).toEqual([]);
    }
  });
});
