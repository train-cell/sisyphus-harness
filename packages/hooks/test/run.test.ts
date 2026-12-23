/** The hooks around a whole run: its begin, the words of the user, its end (plan §12, H5). */
import { Cancelled, MemoryRunStore, type RunDeps, type TaskContract } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import {
  allowAll,
  contractOf,
  lines,
  passes,
  payloads,
  START,
  TestClock,
  World,
} from "../../runtime/test/support/task.ts";
import { compactionSteps } from "../src/compaction.ts";
import type { RunHooksOptions } from "../src/hooks.ts";
import { MemoryHookLog } from "../src/log.ts";
import type { HookInput } from "../src/rights.ts";
import { type HookedRunOptions, runWithHooks } from "../src/run.ts";
import {
  type Act,
  allow,
  ask,
  byPath,
  deny,
  ended,
  hooksOf,
  modify,
  never,
  type TestHook,
} from "./support/world.ts";

afterEach(closeReplays);

const END = says(text("Έτοιμο."));

interface Given {
  readonly turns?: unknown[];
  readonly contract?: Partial<TaskContract>;
  readonly store?: MemoryRunStore;
  readonly deps?: Partial<RunDeps>;
  readonly options?: Partial<HookedRunOptions>;
  readonly hooks?: Partial<RunHooksOptions>;
}

async function hooked(all: TestHook[], given: Given = {}) {
  const { adapter, bodies } = await replay("openai", given.turns ?? [END]);
  const clock = new TestClock();
  const contract = contractOf(given.contract);
  const store = given.store ?? new MemoryRunStore(contract, () => clock.now());
  const world = new World();
  const test = hooksOf(all, given.hooks);
  const result = await runWithHooks(
    contract,
    {
      provider: adapter,
      modelId: "replay-model",
      systemPrompt: "Είσαι βοηθός.",
      host: world,
      gate: allowAll,
      checks: passes,
      random: () => 0.5,
      projectExists: async () => true,
      clock,
      store,
      ...given.deps,
    },
    { hooks: test.hooks, ...given.options },
  );
  const events = test.runner.asked.map(({ input }) => input.event);
  return { ...test, result, store, world, bodies, events, clock };
}

const everywhere = (act: Act = allow): TestHook[] =>
  (
    ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "OnError"] as const
  ).map((event) => ({ hook_id: `on-${event}`, event, security: false, act }));

describe("a run", () => {
  it("asks its hooks at the begin, for the task, around each call and at the end", async () => {
    const edit = calls(call("e1", "edit"), args({ path: "src/a.md", text: "α" }));
    const { events, result, runner, log } = await hooked(everywhere(), { turns: [edit, END] });
    expect(events).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "Stop",
    ]);
    const [session, prompt, , , stop] = runner.asked.map(({ input }) => input);
    expect(session?.arguments).toEqual({ source: "start", mode: "accept_edits" });
    expect(prompt).toMatchObject({
      prompt: "Διόρθωσε τη σημείωση και τρέξε τα tests.",
      arguments: { source: "goal" },
    });
    expect(stop?.arguments).toEqual({ state: "succeeded" });
    expect(result).toMatchObject({ refused: null, receipt: { terminal_state: "succeeded" } });
    expect(log.records.map(({ turn }) => turn)).toEqual([0, 0, 1, 1, 2]);
    expect(result.flagsFired).toEqual({});
  });

  it("without hooks is the same as without this package", async () => {
    const plain = await hooked([]);
    expect(plain.result.receipt.terminal_state).toBe("succeeded");
    expect(lines(plain.store)).toEqual([
      "status started running",
      "status input",
      "status input",
      "status request",
      "status answer",
      "status verifying verifying",
      "status check",
      "done succeeded",
    ]);
  });

  it("that failed asks OnError and then Stop, before the receipt", async () => {
    const checks = {
      run: async ({ check_id }: { check_id: string }) =>
        ({ check_id, outcome: "failed", detail: "λάθος" }) as const,
    };
    const { runner, store } = await hooked(everywhere(), { deps: { checks } });
    const last = runner.asked.slice(-2).map(({ input }) => [input.event, input.arguments]);
    const facts = { state: "failed", reason: "check_failed" };
    expect(last).toEqual([
      ["OnError", facts],
      ["Stop", facts],
    ]);
    expect(store.run.receipt?.state_reason).toBe("check_failed");
  });

  it("asks around the tools only once when the host asks by itself", async () => {
    const read = calls(call("r1", "read"), args({ path: "note.md" }));
    const { events } = await hooked(everywhere(), {
      turns: [read, END],
      options: { aroundTools: false },
    });
    expect(events).toEqual(["SessionStart", "UserPromptSubmit", "Stop"]);
  });
});

describe("a refusal at the begin", () => {
  const cases: [string, TestHook][] = [
    ["of the session", { hook_id: "no", event: "SessionStart", act: () => deny("όχι τώρα") }],
    ["of the task", { hook_id: "no", event: "UserPromptSubmit", act: () => deny("όχι τώρα") }],
    [
      "by a question without a person",
      { hook_id: "no", event: "UserPromptSubmit", act: () => ask("όχι τώρα") },
    ],
  ];
  it.each(cases)("%s ends the run, and no model sees a word", async (_name, hook) => {
    const { result, bodies, store, events } = await hooked([hook, ...everywhere()]);
    expect(bodies).toEqual([]);
    expect(result.refused).toContain("όχι τώρα");
    expect(result.receipt).toMatchObject({
      terminal_state: "cancelled",
      state_reason: "hook_denied",
    });
    expect(payloads(store, "run_refused")).toEqual([
      { phase: "run_refused", reason: result.refused },
    ]);
    expect(events.at(-1)).toBe("Stop");
    expect(result.flagsFired).toEqual({ "hooks.enabled": 1 });
  });

  it("comes also from a security hook that crashed, and not from another one", async () => {
    const event = "UserPromptSubmit";
    const guard = await hooked([{ hook_id: "guard", event, act: () => ended("", { code: 1 }) }]);
    expect(guard.bodies).toEqual([]);
    expect(guard.result.receipt.state_reason).toBe("hook_denied");
    const helper = await hooked([{ hook_id: "helper", event, security: false, act: () => "no" }]);
    expect(helper.result.receipt.terminal_state).toBe("succeeded");
    expect(helper.problems).toHaveLength(1);
  });

  it("does not happen when the person says yes", async () => {
    const hook: TestHook = { hook_id: "ask", event: "UserPromptSubmit", act: () => ask() };
    const { result } = await hooked([hook], { options: { asker: { ask: async () => true } } });
    expect(result).toMatchObject({ refused: null, receipt: { terminal_state: "succeeded" } });
  });

  it("happens when the record of the hooks cannot be written", async () => {
    const log = new MemoryHookLog();
    log.add = async () => Promise.reject(new Error("the disk is full"));
    const { result, bodies } = await hooked(everywhere(), { hooks: { log } });
    expect(bodies).toEqual([]);
    expect(result.refused).toContain("could not be asked");
    expect(result.receipt.state_reason).toBe("hook_denied");
  });
});

describe("new words of the user", () => {
  const noSecrets: TestHook = {
    hook_id: "words",
    event: "UserPromptSubmit",
    act: ({ prompt }: HookInput) => (prompt?.includes("κωδικός") ? deny("ένας κωδικός") : allow()),
  };
  const read = calls(call("r1", "read"), args({ path: "note.md" }));

  it("pass the hooks before the model gets them, and a refused one is left out", async () => {
    const texts = [["πιο σύντομα", "ο κωδικός είναι 1234", ""]];
    const { bodies, store, runner } = await hooked([noSecrets], {
      turns: [read, END],
      deps: { steering: async () => texts.shift() ?? [] },
    });
    const all = bodies.join("\n");
    expect(all).toContain("πιο σύντομα");
    expect(all).not.toContain("1234");
    expect(payloads(store, "prompt_refused")).toEqual([
      { phase: "prompt_refused", reason: "the hook words: ένας κωδικός" },
    ]);
    const sources = runner.asked.map(({ input }) => input.arguments);
    expect(sources).toEqual([{ source: "goal" }, { source: "steering" }, { source: "steering" }]);
  });
});

describe("a run that another worker left", () => {
  it("asks for the session again, and for the task only when no model has seen it", async () => {
    const clock = new TestClock();
    const contract = contractOf();
    const first = new MemoryRunStore(contract, () => clock.now());
    await first.append({ type: "status", payload: { phase: "started" }, nextState: "running" });
    const early = await hooked(everywhere(), { store: first.takeOver() });
    expect(early.events.slice(0, 2)).toEqual(["SessionStart", "UserPromptSubmit"]);
    expect(early.runner.asked[0]?.input.arguments).toMatchObject({ source: "start" });

    const other = new MemoryRunStore(contract, () => clock.now());
    await other.append({ type: "status", payload: { phase: "started" }, nextState: "running" });
    const said = (role: "system" | "user", content: string) =>
      other.append({
        type: "status",
        payload: { phase: "input", turn: 0, role },
        message: { content: JSON.stringify({ role, content, timestamp: START }) },
      });
    await said("system", "Είσαι βοηθός.");
    await said("user", contract.goal);
    const late = await hooked(everywhere(), { store: other.takeOver() });
    expect(late.events).toEqual(["SessionStart", "Stop"]);
    expect(late.runner.asked[0]?.input.arguments).toMatchObject({ source: "resume" });
  });

  it("has its hooks after the open effects of the other worker are known", async () => {
    const clock = new TestClock();
    const first = new MemoryRunStore(contractOf(), () => clock.now());
    await first.append({ type: "status", payload: { phase: "started" }, nextState: "running" });
    const effects = [{ kind: "file_write", target: "note.md" }];
    const { effectIds } = await first.append({ type: "status", payload: {}, effects });
    await first.dispatch(effectIds[0] ?? "");
    const states: string[] = [];
    const store = first.takeOver();
    const act = () => {
      states.push(store.run.state);
      return allow();
    };
    const event = "SessionStart";
    const { result } = await hooked([{ hook_id: "a", event, act }], { store });
    expect(states).toEqual(["running"]);
    expect(result.receipt.terminal_state).toBe("succeeded");
  });
});

/** A hook whose sandbox gives no answer. The kernel then has an effect of the run that nobody knows the end of. */
function lost(): { readonly store: MemoryRunStore; readonly act: Act } {
  const clock = new TestClock();
  const store = new MemoryRunStore(contractOf(), () => clock.now());
  const act = async () => {
    const effects = [{ kind: "process_exec", target: "/Users/example/demo" }];
    const { effectIds } = await store.append({ type: "status", payload: {}, effects });
    await store.dispatch(effectIds[0] ?? "");
    await store.settle(effectIds[0] ?? "", "unknown");
    throw new Error("the sandbox did not end");
  };
  return { store, act };
}

describe("the end of a run", () => {
  it("has its hooks also after a cancel, and keeps the reason of the user", async () => {
    const signal = AbortSignal.abort(new Cancelled("user_pressed_stop"));
    const { events, result } = await hooked(everywhere(), { deps: { signal } });
    expect(events).toEqual(["Stop"]);
    expect(result.refused).toBeNull();
    expect(result.receipt.state_reason).toBe("user_pressed_stop");
  });

  it("leaves its hooks out when the deadline is too near, and says so", async () => {
    const deadline_utc = new Date(START + 8_400).toISOString();
    const { events, problems, result } = await hooked(everywhere(), { contract: { deadline_utc } });
    expect(events).not.toContain("Stop");
    expect(problems.at(-1)?.text).toContain("deadline");
    expect(result.receipt.state_reason).toBe("deadline");
  });

  it("stops its hooks after ten seconds and still has a receipt", async () => {
    const clock = new TestClock();
    const { result, problems } = await hooked(
      [
        {
          hook_id: "slow",
          event: "Stop",
          security: false,
          act: () => {
            clock.pass(10_000);
            return allow();
          },
        },
        { hook_id: "slow-too", event: "Stop", security: false, act: allow },
      ],
      { deps: { clock } },
    );
    expect(result.receipt.terminal_state).toBe("succeeded");
    expect(problems.at(-1)?.text).toContain("ERR_HOOK_STOPPED");
  });

  it.each([
    ["a success is none any more", undefined, "failed", "effect_unknown"],
    [
      "another end keeps its reason",
      new Cancelled("user_pressed_stop"),
      "cancelled",
      "user_pressed_stop",
    ],
  ])(
    "names the effect of a last hook whose end nobody knows: %s",
    async (_name, why, state, reason) => {
      const { store, act } = lost();
      const hook: TestHook = { hook_id: "lost", event: "Stop", security: false, act };
      const deps = why === undefined ? {} : { signal: AbortSignal.abort(why) };
      const { result } = await hooked([hook], { store, deps });
      expect(result.receipt).toMatchObject({
        terminal_state: state,
        state_reason: reason,
        outstanding_effects: [{ kind: "process_exec", state: "unknown" }],
      });
    },
  );

  it.each(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"] as const)(
    "comes with a receipt also when nobody knows how a hook of %s ended",
    async (event) => {
      const { store, act } = lost();
      const edit = calls(call("e1", "edit"), args({ path: "src/a.md", text: "α" }));
      const { result, log } = await hooked([{ hook_id: "lost", event, security: false, act }], {
        store,
        turns: [edit, END],
      });
      expect(result.receipt).toMatchObject({
        terminal_state: "failed",
        state_reason: "effect_unknown",
        outstanding_effects: [{ kind: "process_exec", state: "unknown" }],
      });
      expect(log.records).toMatchObject([{ execution: { hook_id: "lost", status: "crash" } }]);
    },
  );

  it("comes with a receipt also when the tool before a lost hook did nothing", async () => {
    const { store, act } = lost();
    const world = new World();
    world.acts.set("edit", async () => ({ ok: false, text: "τίποτα", effect: "none" }));
    const edit = calls(call("e1", "edit"), args({ path: "src/a.md", text: "α" }));
    const hook: TestHook = { hook_id: "lost", event: "PostToolUse", security: false, act };
    const { result } = await hooked([hook], { store, turns: [edit, END], deps: { host: world } });
    expect(result.receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "effect_unknown",
      outstanding_effects: [{ kind: "process_exec", state: "unknown" }],
    });
  });

  it("goes on after a hook that crashed and left nothing open", async () => {
    const act = () => {
      throw new Error("no sandbox");
    };
    const edit = calls(call("e1", "edit"), args({ path: "src/a.md", text: "α" }));
    const hook: TestHook = { hook_id: "broken", event: "PostToolUse", security: false, act };
    const { result, log } = await hooked([hook], { turns: [edit, END] });
    expect(result.receipt.terminal_state).toBe("succeeded");
    expect(log.records).toMatchObject([{ execution: { hook_id: "broken", status: "crash" } }]);
  });

  it("asks no hook when somebody else has ended the run", async () => {
    const clock = new TestClock();
    const store = new MemoryRunStore(contractOf(), () => clock.now());
    const { events, result } = await hooked(
      [
        {
          hook_id: "a",
          event: "SessionStart",
          security: false,
          act: () => {
            store.cancelFromOutside("closed_by_owner");
            return allow();
          },
        },
        ...everywhere(),
      ],
      { store },
    );
    expect(events).toEqual(["SessionStart"]);
    expect(result.receipt.state_reason).toBe("closed_by_owner");
  });
});

describe("a compaction", () => {
  const steps = async (all: TestHook[]) => {
    const test = hooksOf(all);
    const step = compactionSteps(test.hooks, contractOf(), 12, never);
    for (const name of ["started", "summarized", "handoff-saved", "compared", "recorded"]) {
      await step(name);
    }
    return test;
  };

  it("has one hook before anything is stored and one after everything is", async () => {
    const { runner, log } = await steps([
      { hook_id: "pre", event: "PreCompact", security: false, act: allow },
      { hook_id: "post", event: "PostCompact", security: false, act: allow },
    ]);
    expect(runner.asked.map(({ input }) => [input.event, input.arguments])).toEqual([
      ["PreCompact", { turn: 12 }],
      ["PostCompact", { turn: 12 }],
    ]);
    expect(log.executions(12)).toHaveLength(2);
  });

  it("does not happen when a hook refuses, asks or is a guard that fails", async () => {
    const event = "PreCompact";
    for (const act of [() => deny(), () => ask(), () => "no", () => modify({ turn: 1 })]) {
      await expect(steps([{ hook_id: "pre", event, act }])).rejects.toMatchObject({
        code: "ERR_HOOK_DENIED",
      });
    }
    await steps([{ hook_id: "pre", event, security: false, act: () => "no" }]);
    await steps([{ hook_id: "post", event: "PostCompact", security: false, act: () => "no" }]);
  });
});

it("the rules of the table are the ones that the tests mean", async () => {
  const of = async (path: string) =>
    (await byPath.right({ arguments: { path } } as never, never)).verdict;
  expect([await of("src/a"), await of("docs/a"), await of("x")]).toEqual(["allow", "ask", "deny"]);
});
