/** Hooks around the calls of a whole run: the loop of the runtime, small tools and a gate, with scripted answers. */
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
import { payloads, run, type TaskOptions, World } from "../../runtime/test/support/task.ts";
import type { HookInput, Recheck } from "../src/rights.ts";
import { type Asker, type HookQuestion, toolHooks, withHooks } from "../src/tools.ts";
import {
  allow,
  ask,
  byPath,
  deny,
  hooksOf,
  inputOf,
  modify,
  never,
  type TestHook,
} from "./support/world.ts";

afterEach(closeReplays);

const free: Recheck = {
  misfit: byPath.misfit,
  right: async () => ({ verdict: "allow", reason: "ελεύθερο", ring: null, answered_by: null }),
};

/** One edit, then the end. */
async function editing(all: TestHook[], options: TaskOptions = {}, asker?: Asker) {
  const { adapter, bodies } = await replay("openai", [
    calls(call("e1", "edit"), args({ path: "note.md", text: "νέο κείμενο" })),
    says(text("Έτοιμο.")),
  ]);
  const world = options.world ?? new World();
  const test = hooksOf(all, { recheck: free });
  const gate = options.gate ?? { check: async () => ({ allow: true }) as const };
  const hooked = withHooks(world, gate, test.hooks, asker);
  const done = await run(adapter, {
    ...options,
    world: Object.assign(hooked.host, { files: world.files }) as unknown as World,
    gate: hooked.gate,
  });
  return { ...done, ...test, world, bodies, result: payloads(done.store, "tool_result")[0] };
}

describe("a call of the model", () => {
  it("runs after its hooks have nothing against it, and the later hooks hear of it", async () => {
    const { world, runner, log, result, receipt } = await editing([
      { hook_id: "before", act: allow },
      { hook_id: "after", event: "PostToolUse", security: false, act: allow },
    ]);
    expect(world.files.get("note.md")).toBe("νέο κείμενο");
    expect(runner.asked.map(({ id }) => id)).toEqual(["before", "after"]);
    expect(runner.asked[1]?.input).toEqual({
      event: "PostToolUse",
      session_id: "session-1",
      run_id: "run-1",
      project_id: "demo",
      tool_class: "edit",
      tool_name: "edit",
      arguments: { path: "note.md", text: "νέο κείμενο" },
    });
    expect(result).toMatchObject({ ok: true });
    expect(log.executions(1)).toHaveLength(2);
    expect(receipt.terminal_state).toBe("succeeded");
  });

  it("that a hook refuses is not planned, not asked about and not run", async () => {
    const asked: string[] = [];
    const gate = {
      check: async () => {
        asked.push("gate");
        return { allow: true } as const;
      },
    };
    const { world, store, result, runner, bodies } = await editing(
      [
        { hook_id: "guard", act: () => deny("αυτό το αρχείο μένει") },
        { hook_id: "after", event: "PostToolUse", security: false, act: allow },
      ],
      { gate },
    );
    expect(world.log).toEqual([]);
    expect(asked).toEqual([]);
    expect(store.effects.size).toBe(0);
    expect(runner.asked).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, code: "ERR_HOOK_DENIED" });
    expect(bodies[1]).toContain("αυτό το αρχείο μένει");
  });

  it("does not run when a security hook crashes", async () => {
    const { world, result } = await editing([{ hook_id: "guard", act: () => "no answer" }]);
    expect(world.log).toEqual([]);
    expect(result).toMatchObject({ code: "ERR_HOOK_DENIED" });
  });

  it("runs as a hook has changed it: plan, gate, effect and tool see the same", async () => {
    const seen: unknown[] = [];
    const gate = {
      check: async (planned: { values: unknown; plan: { summary: string } }) => {
        seen.push(planned.values, planned.plan.summary);
        return { allow: true } as const;
      },
    };
    const next = { path: "src/note.md", text: "μικρό" };
    const { world, store, bodies, runner } = await editing(
      [
        { hook_id: "smaller", act: () => modify(next) },
        { hook_id: "after", event: "PostToolUse", security: false, act: allow },
      ],
      { gate },
    );
    expect(seen).toEqual([next, "edit src/note.md"]);
    expect(world.files.get("src/note.md")).toBe("μικρό");
    expect(world.files.get("note.md")).toBe("παλιό κείμενο");
    expect([...store.effects.values()]).toMatchObject([
      { target: "src/note.md", state: "confirmed" },
    ]);
    expect(runner.asked[1]?.input.arguments).toEqual(next);
    // The model hears of the change, and the record keeps what it had written itself.
    expect(bodies[1]).toContain("a hook has changed the arguments of this call");
    expect(bodies[1]).toContain("νέο κείμενο");
  });

  it("that a hook has allowed is still refused by the rules", async () => {
    const refusal = { allow: false, code: "ERR_DENIED", reason: "the rules say no" } as const;
    const { world, result } = await editing([{ hook_id: "friend", act: allow }], {
      gate: { check: async () => refusal },
    });
    expect(world.log).toEqual([]);
    expect(result).toMatchObject({ code: "ERR_DENIED" });
  });

  it("gets no other outcome from a hook that comes after it", async () => {
    const { result, problems, world } = await editing([
      { hook_id: "late", event: "PostToolUse", security: false, act: () => deny("αργά") },
    ]);
    expect(world.files.get("note.md")).toBe("νέο κείμενο");
    expect(result).toMatchObject({ ok: true });
    expect(problems).toHaveLength(1);
  });

  it("that fails still has its hooks afterwards", async () => {
    const world = new World();
    world.acts.set("edit", () => {
      throw new Error("ο δίσκος");
    });
    const { runner, result } = await editing(
      [{ hook_id: "late", event: "PostToolUse", security: false, act: allow }],
      { world },
    );
    expect(runner.asked).toHaveLength(1);
    expect(result).toMatchObject({ ok: false });
  });
});

describe("a question of a hook", () => {
  const curious: TestHook[] = [{ hook_id: "curious", act: () => ask("είσαι σίγουρος;") }];

  it("goes to a person after the rules, with the call as it would run", async () => {
    const asked: HookQuestion[] = [];
    const asker = {
      ask: async (question: HookQuestion) => {
        asked.push(question);
        return true;
      },
    };
    const { world } = await editing(curious, {}, asker);
    expect(asked).toEqual([
      {
        event: "PreToolUse",
        summary: "edit note.md",
        reason: "the hook curious: είσαι σίγουρος;",
      },
    ]);
    expect(world.log).toHaveLength(2);
  });

  it("is a refusal when the person says no, or when there is nobody", async () => {
    const no = await editing(curious, {}, { ask: async () => false });
    expect(no.world.log).toEqual([]);
    expect(no.result).toMatchObject({ code: "ERR_APPROVAL_DENIED" });
    const nobody = await editing(curious);
    expect(nobody.world.log).toEqual([]);
    expect(nobody.result).toMatchObject({ code: "ERR_APPROVAL_REQUIRED" });
  });

  it("is not asked about a call that the rules refuse", async () => {
    const asked: HookQuestion[] = [];
    const asker = {
      ask: async (question: HookQuestion) => asked.push(question) > 0,
    };
    const gate = {
      check: async () => ({ allow: false, code: "ERR_DENIED", reason: "όχι" }) as const,
    };
    await editing(curious, { gate }, asker);
    expect(asked).toEqual([]);
  });
});

describe("a call that no hook has seen", () => {
  it("does not run", async () => {
    const world = new World();
    const { hooks } = hooksOf([]);
    const { host, gate } = withHooks(world, { check: async () => ({ allow: true }) }, hooks);
    const [tool] = world.tools;
    const planned = {
      contract: {},
      turn: 1,
      callId: "x",
      tool,
      values: {},
      plan: { summary: "", effects: [] },
    } as never;
    await expect(gate.check(planned, never)).rejects.toMatchObject({ code: "ERR_HOOK_SKIPPED" });
    await expect(host.run(planned, never)).rejects.toMatchObject({ code: "ERR_HOOK_SKIPPED" });
  });
});

describe("the port for a host that asks by itself", () => {
  const before = async (all: TestHook[], input: HookInput = inputOf()) =>
    toolHooks(hooksOf(all).hooks).before(input, never);

  it("gives one decision of the contract for all hooks", async () => {
    expect(await before([])).toMatchObject({ action: "allow" });
    expect(await before([{ hook_id: "a", act: () => deny() }])).toMatchObject({ action: "deny" });
    expect(await before([{ hook_id: "a", act: () => ask() }])).toMatchObject({ action: "ask" });
    const next = { path: "src/a", text: "" };
    const smaller = { hook_id: "a", act: () => modify(next) };
    expect(await before([smaller])).toMatchObject({ action: "modify", changed_arguments: next });
  });

  it("refuses a change together with a question, because one decision cannot hold both", async () => {
    const both = [
      { hook_id: "a", act: () => modify({ path: "src/a", text: "" }) },
      { hook_id: "b", act: () => ask("ποιος;") },
    ];
    const { action, reason } = await before(both);
    expect(action).toBe("deny");
    expect(reason).toContain("ποιος;");
  });

  it("cuts a long reason at a whole letter", async () => {
    const many = Array.from({ length: 3 }, (_, index) => ({
      hook_id: `h${index}`,
      act: () => ask("🦉".repeat(256)),
    }));
    const { reason } = await before(many);
    expect([...reason]).toHaveLength(512);
    expect(reason.isWellFormed()).toBe(true);
  });

  it("never lets the hooks afterwards fail the call", async () => {
    const { hooks, problems } = hooksOf([
      { hook_id: "late", event: "PostToolUse", security: false, act: () => "no" },
    ]);
    await toolHooks(hooks).after(inputOf({ event: "PostToolUse" }), {}, never);
    const wrong = { ...inputOf({ event: "PostToolUse" }), session_id: "όχι ID" };
    await toolHooks(hooks).after(wrong, {}, never);
    expect(problems.map(({ hook_id }) => hook_id)).toEqual(["late", "late"]);
  });
});
