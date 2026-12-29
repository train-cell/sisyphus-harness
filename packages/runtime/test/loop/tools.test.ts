/** The path of a call: order, gate, effects, output (plan 7.1 steps 4 and 5, H1). */
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { shortDigest } from "../../../tools/src/files/edit-format.ts";
import { sha256Of } from "../../../tools/src/files/text-file.ts";
import { toolOf } from "../../../tools/test/support/parts.ts";
import { RuntimeError } from "../../src/errors.ts";
import type { TaskContract, ToolGate, ToolHost } from "../../src/loop/ports.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import {
  closePlaces,
  closeTasks,
  lines,
  Place,
  payloads,
  run,
  type TaskOptions,
} from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const read = (id: string, path: string) => [call(id, "read"), args({ path })];
const digest = (old: string) => shortDigest(sha256Of(old));
/** `old`: the text that is there now, for a file that is there. */
const write = (id: string, path: string, value = "νέο", old?: string) => [
  call(id, "write"),
  args({ path, text: value, ...(old === undefined ? {} : { digest: digest(old) }) }),
];
const done = says(text("Έτοιμο"));
/** The steps of the calls, in the order of the record. */
const steps = (events: Parameters<typeof lines>[0]) =>
  events
    .filter(({ event_type }) => event_type.startsWith("tool_"))
    .map(({ event_type, payload }) => `${event_type.slice(5)} ${payload.call_id}`);

describe("the order of the calls of one answer", () => {
  it("reads run side by side, changes alone and in order, and a read sees the change before it", async () => {
    const { adapter, server } = await replay("openai", [
      calls(
        ...read("r1", "a.md"),
        ...read("r2", "b.md"),
        ...write("w1", "a.md", "πρώτο", "το α"),
        ...write("w2", "a.md", "δεύτερο", "πρώτο"),
        ...read("r3", "a.md"),
        ...read("r4", "c.md"),
      ),
      done,
    ]);
    const files = { "note.md": "", "a.md": "το α", "b.md": "το β", "c.md": "το γ" };
    const at = await Place.make({ files });
    // Each read waits for the one beside it. If they came one after the other, both would wait for ever.
    let inside = 0;
    let pair = Promise.withResolvers<void>();
    at.before.set("read", async () => {
      inside += 1;
      const { promise } = pair;
      if (inside % 2 === 0) {
        pair.resolve();
        pair = Promise.withResolvers();
      }
      await promise;
    });
    const { events } = await at.run(adapter);
    const all = steps(events);
    expect(all.slice(0, 2).sort()).toEqual(["start r1", "start r2"]);
    expect(all.slice(2, 4).sort()).toEqual(["result r1", "result r2"]);
    expect(all.slice(4, 8)).toEqual(["start w1", "result w1", "start w2", "result w2"]);
    expect(all.slice(8, 10).sort()).toEqual(["start r3", "start r4"]);
    const results = server.player.requests[1]?.request.messages.slice(-6) ?? [];
    for (const [n, words] of ["το α", "το β", "a.md", "a.md", "δεύτερο", "το γ"].entries())
      expect(results[n]?.text).toContain(words);
  });

  it("no more calls run at once than the settings allow", async () => {
    const many = ["a.md", "b.md", "c.md", "note.md"].flatMap((path, n) => read(`r${n}`, path));
    const { adapter } = await replay("openai", [calls(...many), done]);
    const at = await Place.make({ files: { "a.md": "", "b.md": "", "c.md": "", "note.md": "" } });
    let now = 0;
    let most = 0;
    at.before.set("read", async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((next) => setTimeout(next, 30));
    });
    at.after.set("read", () => {
      now -= 1;
    });
    const { events } = await at.run(adapter, { settings: { parallelism: 2 } });
    expect(payloads(events, "tool_result")).toHaveLength(4);
    expect(most).toBe(2);
  });
});

describe("the gate", () => {
  it("is asked about every call with its plan, right before the call", async () => {
    const { adapter } = await replay("openai", [
      calls(...write("w1", "a.md"), ...write("w2", "b.md")),
      done,
    ]);
    const at = await Place.make();
    const seen: unknown[] = [];
    // watches: which files are there when the real gate is asked.
    const gate: ToolGate = {
      check: async (planned, signal) => {
        const isThere = ["a.md", "b.md"].filter((name) => at.text(name) !== null);
        seen.push([planned.values.path, planned.plan.effects[0]?.target, isThere]);
        return at.tools.check(planned, signal);
      },
    };
    await at.run(adapter, { gate });
    expect(seen).toEqual([
      ["a.md", "a.md", []],
      ["b.md", "b.md", ["a.md"]],
    ]);
  });

  it("hears with each call which ones of the same answer stand behind it, in their order", async () => {
    const { adapter } = await replay("openai", [
      calls(...write("w1", "a.md"), ...write("w2", "b.md"), ...write("w3", "c.md")),
      calls(...write("w4", "d.md")),
      done,
    ]);
    const at = await Place.make();
    const seen: unknown[] = [];
    // watches: what comes with a call when the real gate is asked.
    const gate: ToolGate = {
      check: async (planned, signal) => {
        const later = planned.later?.map(({ callId, values }) => [callId, values.path]);
        seen.push([planned.callId, later]);
        return at.tools.check(planned, signal);
      },
    };
    await at.run(adapter, { gate });
    const [second, third] = [
      ["w2", "b.md"],
      ["w3", "c.md"],
    ];
    expect(seen).toEqual([
      ["w1", [second, third]],
      ["w2", [third]],
      ["w3", []],
      ["w4", []],
    ]);
  });

  it("a call that it refuses does not run and leaves no effect, and the model hears why", async () => {
    for (const [when, words] of [
      ["before it is planned", /^ERR_DENIED: Το αρχείο είναι κλειδωμένο\./],
      ["between the plan and the gate", /^ERR_DENIED: Not run\. Το αρχείο είναι κλειδωμένο\./],
    ] as const) {
      const { adapter, server } = await replay("openai", [calls(...write("w1", "a.md")), done]);
      const at = await Place.make();
      const forbid = () => at.rules.path("deny", "a.md", { reason: "Το αρχείο είναι κλειδωμένο." });
      if (when === "before it is planned") forbid();
      const { host } = at;
      // watches: the real plan, and the owner closes the file right after it.
      const plan: ToolHost["plan"] = async (...given) => {
        const planned = await host.plan(...given);
        forbid();
        return planned;
      };
      const { events, effects } = await at.run(adapter, { host: { ...host, plan } });
      expect(at.text("a.md")).toBeNull();
      expect(effects).toEqual([]);
      expect(payloads(events, "tool_start")).toEqual([]);
      expect(server.player.requests[1]?.request.messages.at(-1)?.text).toMatch(words);
      at.rules.clear();
    }
  });

  it("a gate that fails allows nothing", async () => {
    const { adapter } = await replay("openai", [calls(...write("w1", "a.md")), done]);
    const at = await Place.make();
    // stands in: a gate with a fault. The real one answers with a refusal when it cannot ask the kernel.
    const gate: ToolGate = {
      check: async () => {
        throw new Error("the rules cannot be read");
      },
    };
    const { events } = await at.run(adapter, { gate });
    expect(at.text("a.md")).toBeNull();
    expect(payloads(events, "tool_result")[0]?.code).toBe("ERR_GATE");
  });

  it("a gate that has lost the kernel allows nothing", async () => {
    const { adapter } = await replay("openai", [calls(...write("w1", "a.md")), done]);
    const at = await Place.make();
    const { host } = at;
    // watches: the real plan, and the connection to the kernel ends right after it.
    const plan: ToolHost["plan"] = async (...given) => {
      const planned = await host.plan(...given);
      at.asked.close();
      return planned;
    };
    const { events, effects } = await at.run(adapter, { host: { ...host, plan } });
    expect([at.text("a.md"), effects]).toEqual([null, []]);
    expect(payloads(events, "tool_result")[0]?.code).toBe("ERR_CLOSED");
  });
});

/** stands in: a tool whose answer gets lost, before or after its work. */
const LOST = () => {
  throw new RuntimeError("ERR_TIMEOUT", "no answer in time");
};
const never = () => new Promise<never>(() => {});

describe("a change", () => {
  it("is prepared and dispatched before it runs, and confirmed after it", async () => {
    const { adapter } = await replay("openai", [calls(...write("w1", "a.md")), done]);
    const at = await Place.make();
    const seen: unknown[] = [];
    at.before.set("write", async () => {
      seen.push(...(await at.effects()), at.text("a.md"));
    });
    const { receipt, effects } = await at.run(adapter);
    expect(seen).toMatchObject([{ kind: "file_write", target: "a.md", state: "dispatched" }, null]);
    expect(effects.map(({ state }) => state)).toEqual(["confirmed"]);
    expect(at.text("a.md")).toBe("νέο");
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("that failed is unknown until the runtime has looked, and it is not done again", async () => {
    for (const written of [true, false]) {
      const { adapter, server } = await replay("openai", [calls(...write("w1", "a.md")), done]);
      const at = await Place.make();
      let times = 0;
      at.before.set("write", () => {
        times += 1;
      });
      at[written ? "after" : "before"].set("write", LOST);
      const { receipt, events, effects } = await at.run(adapter);
      expect(effects.map(({ state }) => state)).toEqual(["reconciled"]);
      expect(lines(events).slice(5, 9)).toEqual([
        "tool_start write",
        "status reconciling",
        "status reconciled running",
        "tool_result write false ERR_TIMEOUT",
      ]);
      expect([at.text("a.md"), times]).toEqual(written ? ["νέο", 1] : [null, 0]);
      const told = server.player.requests[1]?.request.messages.at(-1)?.text;
      expect(told).toContain(written ? "a.md: it happened" : "a.md: it did not happen");
      expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
    }
  });

  it("whose outcome nobody can see ends the run, and the receipt names it", async () => {
    // stands in: only in the last one, tools that cannot look. The others are the real ones.
    const ways: ((at: Place) => ToolHost)[] = [
      // Another program wrote there too.
      (at) => {
        at.after.set("write", () => {
          writeFileSync(join(at.root, "a.md"), "κάποιου άλλου");
          LOST();
        });
        return at.host;
      },
      // The folder cannot be read any more.
      (at) => {
        at.after.set("write", () => {
          chmodSync(at.root, 0o000);
          LOST();
        });
        return at.host;
      },
      // stands in: tools that cannot look, as those of somebody else may be
      (at) => {
        at.after.set("write", LOST);
        const { tools, plan, run: act } = at.host;
        return { tools, plan, run: act };
      },
    ];
    for (const hostOf of ways) {
      const { adapter, server } = await replay("openai", [
        calls(...write("w1", "a.md"), ...write("w2", "b.md")),
        done,
      ]);
      const at = await Place.make();
      try {
        const { receipt, effects } = await at.run(adapter, { host: hostOf(at) });
        expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
        expect(receipt.outstanding_effects).toMatchObject([{ target: "a.md", state: "unknown" }]);
        // The second change of the same answer never began.
        expect(effects).toHaveLength(1);
        expect(server.player.requests).toHaveLength(1);
      } finally {
        chmodSync(at.root, 0o755);
      }
      expect(at.text("b.md")).toBeNull();
    }
  });

  it("is not known when the look takes too long", async () => {
    const { adapter } = await replay("openai", [calls(...write("w1", "a.md")), done]);
    const at = await Place.make();
    let told = false;
    // stands in: a disk that does not answer
    const probe: ToolHost["probe"] = (_effect, signal) => {
      signal.addEventListener("abort", () => {
        told = true;
      });
      setImmediate(() => at.clock.pass(5_000));
      return never();
    };
    at.before.set("write", LOST);
    const { receipt } = await at.run(adapter, { host: { ...at.host, probe } });
    expect(receipt.state_reason).toBe("effect_unknown");
    expect(told).toBe(true);
  });

  it("with many parts is looked at in the time of one look", async () => {
    const { adapter } = await replay("openai", [
      calls(call("m", "many"), args({ text: "x" })),
      done,
    ]);
    const effects = ["a.md", "b.md", "c.md"].map((target) => ({ kind: "file_write", target }));
    const run = async () => ({ ok: false, text: "?", effect: "unknown" }) as const;
    const many = toolOf("many", {
      changes: true,
      prepare: async () => ({ summary: "many", effects, run }),
    });
    const at = await Place.make({ more: [many], contract: { tool_classes: ["mcp", "shell"] } });
    const begun = at.clock.now();
    let looks = 0;
    // stands in: a disk that does not answer
    const probe = () => {
      looks += 1;
      if (looks === effects.length) setImmediate(() => at.clock.pass(5_000));
      return never();
    };
    const { receipt } = await at.run(adapter, { host: { ...at.host, probe } });
    expect(receipt.state_reason).toBe("effect_unknown");
    expect(receipt.outstanding_effects).toHaveLength(3);
    expect(at.clock.now()).toBe(begun + 5_000);
  });

  it("that the tool refused by itself needs no look", async () => {
    const { adapter } = await replay("openai", [
      calls(...write("w1", "note.md", "νέο", "παλιό κείμενο")),
      done,
    ]);
    const at = await Place.make();
    let looks = 0;
    // watches: how often the real look at an effect is taken.
    const probe: ToolHost["probe"] = async (...given) => {
      looks += 1;
      return at.tools.probe(...given);
    };
    // Somebody else was faster, between the permission and the write.
    at.before.set("write", () => writeFileSync(join(at.root, "note.md"), "κάποιου άλλου"));
    const { events, effects, receipt } = await at.run(adapter, { host: { ...at.host, probe } });
    expect(looks).toBe(0);
    expect(at.text("note.md")).toBe("κάποιου άλλου");
    // "confirmed" would say that the file was written.
    expect(effects.map(({ state }) => state)).toEqual(["reconciled"]);
    expect(payloads(events, "reconciled")).toMatchObject([
      { effects: [{ effect_id: effects[0]?.effect_id, seen: "not_applied" }] },
    ]);
    expect(receipt.terminal_state).toBe("succeeded");
    // So nobody is told either that something is not known: the run stays at work.
    const all = lines(events);
    expect(all.filter((line) => line.includes("reconciling"))).toEqual([]);
    expect(all).toContain("status reconciled");
  });

  const stranger = (extra: Parameters<typeof toolOf>[1]): TaskOptions => ({
    more: [toolOf("stranger", extra)],
    contract: { tool_classes: ["mcp", "shell"] },
  });
  const asks = () => calls(call("s", "stranger"), args({ text: "x" }));

  it("that names no effect still leaves one in the record", async () => {
    const { adapter } = await replay("openai", [asks(), done]);
    const { effects } = await run(adapter, stranger({ changes: true }));
    expect(effects).toMatchObject([{ kind: "tool_call", target: "stranger", state: "confirmed" }]);
  });

  it("puts the reason of a failure into the event when only a person can change it, and else only its code", async () => {
    const text = "Docker is not running.\n  Start Docker.";
    const own = "Type it in your own terminal.";
    for (const [more, why] of [
      [{ tellsPerson: true }, "Docker is not running. Start Docker."],
      // Of a long output only this is for the person.
      [{ tellsPerson: own }, own],
      [{}, undefined],
    ] as const) {
      const { adapter } = await replay("openai", [asks(), done]);
      const end = async () => ({
        ok: false,
        code: "ERR_X",
        effect: "none" as const,
        text,
        ...more,
      });
      const prepare = async () => ({ summary: "", effects: [], run: end });
      const { events } = await run(adapter, stranger({ changes: true, prepare }));
      const [result] = payloads(events, "tool_result");
      expect(result?.code).toBe("ERR_X");
      expect(result?.why).toBe(why);
    }
  });

  it("planned by a tool that only reads is not run", async () => {
    const { adapter } = await replay("openai", [asks(), done]);
    let times = 0;
    const act = async () => {
      times += 1;
      return { ok: true, text: "" };
    };
    const effects = [{ kind: "file_write", target: "x" }];
    const prepare = async () => ({ summary: "", effects, run: act });
    const { events } = await run(adapter, stranger({ prepare }));
    expect(times).toBe(0);
    expect(payloads(events, "tool_start")).toEqual([]);
    expect(payloads(events, "tool_result")[0]?.code).toBe("ERR_TOOL_INVALID");
  });

  it("planned by a tool that only reads is not run, also when the tools do not see it themselves", async () => {
    const { adapter } = await replay("openai", [calls(...read("r1", "note.md")), done]);
    const at = await Place.make();
    const effects = [{ kind: "file_write", target: "x" }];
    // stands in: tools with a fault, because ours refuse such a plan themselves
    const plan: ToolHost["plan"] = async (...given) => ({
      ...(await at.host.plan(...given)),
      effects,
    });
    const { events } = await at.run(adapter, { host: { ...at.host, plan } });
    expect(payloads(events, "tool_start")).toEqual([]);
    expect(payloads(events, "tool_result")[0]?.code).toBe("ERR_TOOL_HOST");
  });
});

describe("the result of a tool", () => {
  it("that is long is cut for the model in the middle, and all of it is kept", async () => {
    const { adapter, server } = await replay("openai", [
      calls(call("b", "bash"), args({ command: "cat note.md" })),
      done,
    ]);
    const whole = Array.from({ length: 300 }, (_, n) => `γραμμή ${n}`).join("\n");
    const { events, at } = await run(adapter, {
      files: { "note.md": whole },
      settings: { maxToolOutputBytes: 1_000 },
    });
    const told = server.player.requests[1]?.request.messages.at(-1)?.text ?? "";
    expect(Buffer.byteLength(told)).toBeLessThan(1_300);
    expect(told).toContain("γραμμή 0\n");
    expect(told).not.toContain("γραμμή 150");
    expect(told).toContain("γραμμή 299");
    const handles = payloads(events, "tool_result")[0]?.output as string[];
    expect(told).toContain(handles[0]);
    expect(await at.store.read(handles)).toContain(whole);
  });

  it("that failed says its code first, and a broken letter does not reach the provider", async () => {
    const { adapter, server } = await replay("openai", [
      calls(...read("r1", "missing.md"), call("s", "stranger"), args({ text: "x" })),
      done,
    ]);
    const act = async () => ({ ok: true, text: "a\ud83d b" });
    const prepare = async () => ({ summary: "", effects: [], run: act });
    await run(adapter, {
      more: [toolOf("stranger", { prepare })],
      contract: { tool_classes: ["read", "mcp", "shell"] },
    });
    const told = server.player.requests[1]?.request.messages.slice(-2).map((m) => m.text);
    expect(told?.[0]).toMatch(/^ERR_FILE_MISSING: .*missing\.md/);
    expect(told?.[1]).toBe("a\ufffd b");
  });
});

describe("half a letter", () => {
  const half = "μισό \ud83e";
  const strange = (prepare: Parameters<typeof toolOf>[1]): TaskOptions => ({
    more: [toolOf("write", { changes: true, ...prepare })],
  });
  it.each<[string, () => TaskOptions]>([
    [
      "what the user says",
      () => {
        const said = [half];
        return { steering: async () => said.splice(0) };
      },
    ],
    [
      "the plan of a tool",
      () =>
        strange({
          prepare: async () => ({
            summary: half,
            effects: [{ kind: "file_write", target: half }],
            run: async () => ({ ok: true, text: "έγινε" }),
          }),
        }),
    ],
    [
      "the error of a tool",
      () =>
        strange({
          prepare: async () => ({
            summary: "write",
            effects: [],
            run: async () => ({ ok: false, code: half, text: half, effect: "none" }),
          }),
        }),
    ],
    [
      "the gate",
      // stands in: a gate with a fault. The words of the real one come from the kernel, which knows no half letters.
      () => ({ gate: { check: async () => ({ allow: false, code: half, reason: half }) } }),
    ],
    [
      "a check",
      () => ({
        // stands in: a check with a fault. What the real one says comes from the kernel.
        checks: { run: async ({ check_id }) => ({ check_id, outcome: "passed", detail: half }) },
      }),
    ],
    ["the system prompt", () => ({ systemPrompt: half })],
  ])("in %s ends no run without a receipt, and no provider gets it", async (_name, options) => {
    const { more, ...given } = options();
    const { adapter, bodies } = await replay("openai", [
      calls(
        call("w1", more === undefined ? "write" : "strange"),
        args({ path: "a.md", text: "ν" }),
      ),
      done,
    ]);
    const { receipt } = await run(adapter, {
      ...given,
      ...(more === undefined ? {} : { more: more.map((tool) => ({ ...tool, name: "strange" })) }),
      contract: { tool_classes: ["read", "write", "shell", "mcp"] },
    });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(bodies).toHaveLength(2);
    expect(bodies.join("")).not.toMatch(/\\ud83e/);
  });
});

describe("the tools of a contract", () => {
  const offered = async (contract: Partial<TaskContract>) => {
    const { adapter, server } = await replay("openai", [done]);
    const checks = [
      { check_id: "p", kind: "person", description: "-", target: "-", required: false },
    ];
    await run(adapter, { contract: { acceptance_checks: checks as never, ...contract } });
    return server.player.requests[0]?.request.tools.map((tool) => tool.name);
  };

  it("are those of its classes, none without a class, and none that changes in a plan", async () => {
    // The job tool is of the shell class, and it changes no file: a plan lists and reads the jobs of the session.
    expect(await offered({})).toEqual(["read", "write", "bash", "job"]);
    expect(await offered({ tool_classes: ["read"] })).toEqual(["read"]);
    expect(await offered({ tool_classes: [] })).toEqual([]);
    expect(await offered({ mode: "plan" })).toEqual(["read", "bash", "job"]);
  });

  it("that were not offered cannot be called", async () => {
    const { adapter } = await replay("openai", [calls(...write("w1", "a.md")), done]);
    const { events, at } = await run(adapter, { contract: { mode: "plan" } });
    expect(at.text("a.md")).toBeNull();
    expect(payloads(events, "tool_start")).toEqual([]);
    expect(payloads(events, "tool_result")[0]?.code).toBe("ERR_TOOL_UNKNOWN");
  });

  it("have names of their own that a provider takes, or the run does not even begin", async () => {
    const { adapter } = await replay("openai", [done]);
    const at = await Place.make();
    const [first] = at.host.tools;
    if (first === undefined) throw new Error("this run has no tool");
    for (const tools of [
      [first, first],
      [first, { ...first, name: "διάβασε" }],
    ]) {
      const begun = at.run(adapter, { host: { ...at.host, tools } });
      await expect(begun).rejects.toMatchObject({ code: "ERR_TOOL_HOST" });
      expect(payloads(await at.events(), "started")).toEqual([]);
    }
  });
});
