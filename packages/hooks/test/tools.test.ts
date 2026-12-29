/** Hooks around the calls of a whole run: the loop, the tools and the kernel as the program has them, with scripted answers of a model. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolSpec } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { args, call, calls } from "../../runtime/test/support/replay.ts";
import type { Question } from "../../tools/src/run/approver.ts";
import type { OwnerRules } from "../../tools/test/support/rules.ts";
import type { HookInput } from "../src/rights.ts";
import { type Asker, type HookQuestion, toolHooks, withHooks } from "../src/tools.ts";
import { allow, ask, deny, modify, out } from "./support/acts.ts";
import { END, endRuns, type Given, type Hooked, hooked, standing } from "./support/run.ts";
import { hooksOf, inputOf, never, type TestHook } from "./support/world.ts";

afterEach(endRuns, 60_000);

const asksAboutAll = (rules: OwnerRules) => void rules.path("ask", "src/**", { access: "write" });
const refusesAll = (rules: OwnerRules) => void rules.path("deny", "src/**");

const NEW = { path: "src/νέο.md", text: "νέο κείμενο" };

/** One new file, then the end. */
const writing = (all: TestHook[], given: Given = {}): Promise<Hooked> =>
  hooked(all, { turns: [calls(call("e1", "write"), args(NEW)), END], ...given });

const wrote = ({ at }: Hooked, path = NEW.path) => existsSync(join(at.root, path));
const resultOf = async ({ payloads }: Hooked) => (await payloads("tool_result"))[0];

describe("a call of the model", () => {
  it("runs after its hooks have nothing against it, and the later hooks hear of it", async () => {
    const done = await writing([
      { hook_id: "before", act: allow() },
      { hook_id: "after", event: "PostToolUse", security: false, act: allow() },
    ]);
    const { at, runner, log, result } = done;
    expect(readFileSync(join(at.root, NEW.path), "utf8")).toBe("νέο κείμενο");
    expect(runner.asked.map(({ id }) => id)).toEqual(["before", "after"]);
    expect(runner.asked[1]?.input).toEqual({
      event: "PostToolUse",
      session_id: at.contract.session_id,
      run_id: at.contract.run_id,
      project_id: "demo",
      tool_class: "write",
      tool_name: "write",
      arguments: NEW,
      result: { ok: true, text: expect.stringContaining("src/νέο.md") },
    });
    // Before a call nobody knows how it ends.
    expect(runner.asked[0]?.input).not.toHaveProperty("result");
    expect(await resultOf(done)).toMatchObject({ ok: true });
    expect(log.executions(1)).toHaveLength(2);
    expect(result.receipt.terminal_state).toBe("succeeded");
  });

  it("that a hook refuses is not planned, not asked about and not run", async () => {
    const asked: Question[] = [];
    const done = await writing(
      [
        { hook_id: "guard", act: deny("αυτό το αρχείο μένει") },
        { hook_id: "after", event: "PostToolUse", security: false, act: allow() },
      ],
      { tools: { approver: person(asked) }, rules: asksAboutAll },
    );
    expect(wrote(done)).toBe(false);
    expect(asked).toEqual([]);
    const effects = await done.at.effects();
    expect(effects.filter(({ kind }) => kind !== "process_exec")).toEqual([]);
    expect(done.runner.asked).toHaveLength(1);
    expect(await resultOf(done)).toMatchObject({ ok: false, code: "ERR_HOOK_DENIED" });
    expect(done.bodies[1]).toContain("αυτό το αρχείο μένει");
  });

  it("does not run when a security hook crashes", async () => {
    const done = await writing([{ hook_id: "guard", act: out("no answer") }]);
    expect(wrote(done)).toBe(false);
    expect(await resultOf(done)).toMatchObject({ code: "ERR_HOOK_DENIED" });
  });

  it("runs as a hook has changed it: plan, gate, effect and tool see the same", async () => {
    const next = { path: "src/note.md", text: "μικρό" };
    const asked: Question[] = [];
    const done = await writing(
      [
        { hook_id: "smaller", act: modify(next) },
        { hook_id: "after", event: "PostToolUse", security: false, act: allow() },
      ],
      { tools: { approver: person(asked) }, rules: asksAboutAll },
    );
    expect(asked).toMatchObject([
      { request: { paths: [expect.stringMatching(/\/src\/note\.md$/)] } },
    ]);
    expect(asked[0]?.summary).toContain("src/note.md");
    expect(readFileSync(join(done.at.root, "src/note.md"), "utf8")).toBe("μικρό");
    expect(wrote(done)).toBe(false);
    const effects = await done.at.effects();
    expect(effects.filter(({ kind }) => kind !== "process_exec")).toMatchObject([
      { target: "src/note.md", state: "confirmed" },
    ]);
    expect(done.runner.asked[1]?.input.arguments).toEqual(next);
    // The model hears of the change, and the record keeps what it had written itself.
    expect(done.bodies[1]).toContain("a hook has changed the arguments of this call");
    expect(done.bodies[1]).toContain("νέο κείμενο");
  });

  it("that a hook has allowed is still refused by the rules", async () => {
    const done = await writing([{ hook_id: "friend", act: allow() }], {
      rules: refusesAll,
    });
    expect(wrote(done)).toBe(false);
    expect(await resultOf(done)).toMatchObject({ code: "ERR_DENIED" });
  });

  it("gets no other outcome from a hook that comes after it", async () => {
    const done = await writing([
      { hook_id: "late", event: "PostToolUse", security: false, act: deny("αργά") },
    ]);
    expect(wrote(done)).toBe(true);
    expect(await resultOf(done)).toMatchObject({ ok: true });
    expect(done.problems).toHaveLength(1);
  });

  it("that fails still has its hooks afterwards", async () => {
    const hook: TestHook = {
      ...{ hook_id: "late", event: "PostToolUse", security: false, act: allow() },
    };
    const looks = calls(call("b1", "bash"), args({ command: "ls nowhere" }));
    const done = await writing([hook], { turns: [looks, END] });
    expect(done.runner.asked).toHaveLength(1);
    const { code } = (await resultOf(done)) as { code: string };
    expect(done.runner.asked[0]?.input.result).toEqual({
      ...{ ok: false, code },
      text: expect.stringContaining("nowhere"),
    });
  });
});

/** stands in: a person at a surface, who says yes or no to what the tools ask. */
const person = (asked: Question[], yes = true) => ({
  ask: async (question: Question) => {
    asked.push(question);
    return yes ? ({ yes } as const) : ({ yes, reason: "όχι" } as const);
  },
});

describe("a question of a hook", () => {
  const curious: TestHook[] = [{ hook_id: "curious", act: ask("είσαι σίγουρος;") }];

  it("goes to a person after the rules, with the call as it would run", async () => {
    const asked: Question[] = [];
    const done = await writing(curious, { tools: { approver: person(asked) } });
    expect(asked).toMatchObject([
      { tool: "write", request: null, reason: "the hook curious: είσαι σίγουρος;" },
    ]);
    expect(asked[0]?.summary).toContain(NEW.path);
    expect(wrote(done)).toBe(true);
  });

  it("is a refusal when the person says no, or when there is nobody", async () => {
    const no = await writing(curious, { tools: { approver: person([], false) } });
    expect(wrote(no)).toBe(false);
    expect(await resultOf(no)).toMatchObject({ code: "ERR_APPROVAL_DENIED" });
    const nobody = await writing(curious);
    expect(wrote(nobody)).toBe(false);
    expect(await resultOf(nobody)).toMatchObject({ code: "ERR_APPROVAL_REQUIRED" });
  });

  it("is not asked about a call that the rules refuse", async () => {
    const asked: Question[] = [];
    const done = await writing(curious, {
      tools: { approver: person(asked) },
      rules: refusesAll,
    });
    expect(asked).toEqual([]);
    expect(wrote(done)).toBe(false);
  });
});

/** `withHooks` is for a host that knows no hooks. The program does not use it: its tools ask their hooks themselves. */
describe("the hooks around a host that does not ask them", () => {
  const around = (all: TestHook[], given: Given = {}) =>
    writing(all, { way: "withHooks", ...given });

  it("refuse a call before it is planned", async () => {
    const done = await around([{ hook_id: "guard", act: deny("μένει") }]);
    expect(wrote(done)).toBe(false);
    expect(await resultOf(done)).toMatchObject({ ok: false, code: "ERR_HOOK_DENIED" });
  });

  it("change a call for the plan, the tool and the hooks after it, and the model hears of it", async () => {
    const next = { path: "src/note.md", text: "μικρό" };
    const done = await around([
      { hook_id: "smaller", act: modify(next) },
      { hook_id: "after", event: "PostToolUse", security: false, act: allow() },
    ]);
    expect(readFileSync(join(done.at.root, "src/note.md"), "utf8")).toBe("μικρό");
    expect(wrote(done)).toBe(false);
    expect(done.runner.asked[1]?.input.arguments).toEqual(next);
    expect(done.runner.asked[1]?.input.result).toMatchObject({ ok: true });
    expect(done.bodies[1]).toContain("a hook has changed the arguments of this call");
  });

  it("ask a person after the rules, and nobody about a call that the rules refuse", async () => {
    const curious: TestHook[] = [{ hook_id: "curious", act: ask("σίγουρα;") }];
    const asked: HookQuestion[] = [];
    // stands in: a person at a surface
    const says = (yes: boolean): Asker => ({
      ask: async (question) => {
        asked.push(question);
        return yes;
      },
    });
    const yes = await around(curious, { options: { asker: says(true) } });
    expect(wrote(yes)).toBe(true);
    const reason = "the hook curious: σίγουρα;";
    expect(asked).toMatchObject([{ event: "PreToolUse", reason }]);
    expect(asked[0]?.summary).toContain(NEW.path);
    const no = await around(curious, { options: { asker: says(false) } });
    expect(await resultOf(no)).toMatchObject({ code: "ERR_APPROVAL_DENIED" });
    const nobody = await around(curious);
    expect(await resultOf(nobody)).toMatchObject({ code: "ERR_APPROVAL_REQUIRED" });
    const refused = await around(curious, {
      options: { asker: says(true) },
      rules: refusesAll,
    });
    expect(await resultOf(refused)).toMatchObject({ code: "ERR_DENIED" });
    expect(asked).toHaveLength(2);
  });
});

describe("a call that no hook has seen", () => {
  it("does not run", async () => {
    const { at, hooks, tools } = await hooked([]);
    const { host, gate } = withHooks(tools, tools, hooks);
    const tool = tools.tools.find(({ name }) => name === "write") as ToolSpec;
    const planned = {
      ...{ contract: at.contract, turn: 1, callId: "x", tool, values: NEW },
      plan: { summary: "", effects: [] },
    };
    await expect(gate.check(planned, never)).rejects.toMatchObject({ code: "ERR_HOOK_SKIPPED" });
    await expect(host.run(planned, never)).rejects.toMatchObject({ code: "ERR_HOOK_SKIPPED" });
    expect(existsSync(join(at.root, NEW.path))).toBe(false);
  });
});

describe("the port for a host that asks by itself", () => {
  const before = async (all: TestHook[], input: HookInput = inputOf()) => {
    return toolHooks((await hooksOf(await standing(), all)).hooks).before(input, never);
  };

  it("gives one decision of the contract for all hooks", async () => {
    expect(await before([])).toMatchObject({ action: "allow" });
    expect(await before([{ hook_id: "a", act: deny() }])).toMatchObject({ action: "deny" });
    expect(await before([{ hook_id: "a", act: ask() }])).toMatchObject({ action: "ask" });
    const next = { path: "src/a", text: "" };
    const smaller = { hook_id: "a", act: modify(next) };
    expect(await before([smaller])).toMatchObject({ action: "modify", changed_arguments: next });
  });

  it("refuses a change together with a question, because one decision cannot hold both", async () => {
    const both = [
      { hook_id: "a", act: modify({ path: "src/a", text: "" }) },
      { hook_id: "b", act: ask("ποιος;") },
    ];
    const { action, reason } = await before(both);
    expect(action).toBe("deny");
    expect(reason).toContain("ποιος;");
  });

  it("cuts a long reason at a whole letter", async () => {
    const many = Array.from({ length: 3 }, (_, index) => ({
      hook_id: `h${index}`,
      act: ask("🦉".repeat(256)),
    }));
    const { reason } = await before(many);
    expect([...reason]).toHaveLength(512);
    expect(reason.isWellFormed()).toBe(true);
  });

  it("tells the hooks afterwards the beginning and the end of a long result in whole letters, and no code that is none", async () => {
    const { hooks, runner, problems } = await hooksOf(await standing(), [
      { hook_id: "late", event: "PostToolUse", security: false, act: allow() },
    ]);
    const text = `αρχή${"🦉".repeat(4_000)}τέλος`;
    const ended = { ok: false, code: "όχι κωδικός", text };
    await toolHooks(hooks).after(inputOf({ event: "PostToolUse" }), ended, never);
    const half = "🦉".repeat(1_995);
    expect(runner.asked[0]?.input.result).toEqual({
      ok: false,
      text: `αρχή🦉${half}\n[9 letters are left out here]\n${half}τέλος`,
    });
    await toolHooks(hooks).after(
      inputOf({ event: "PostToolUse" }),
      { ok: true, code: "ERR_OF_BEFORE", text: "" },
      never,
    );
    expect(runner.asked[1]?.input.result).toEqual({ ok: true, text: "" });
    expect(problems).toEqual([]);
  });

  it("never lets the hooks afterwards fail the call", async () => {
    const { hooks, problems } = await hooksOf(await standing(), [
      { hook_id: "late", event: "PostToolUse", security: false, act: out("no") },
    ]);
    const went = { ok: true, text: "" };
    await toolHooks(hooks).after(inputOf({ event: "PostToolUse" }), went, never);
    const wrong = { ...inputOf({ event: "PostToolUse" }), session_id: "όχι ID" };
    await toolHooks(hooks).after(wrong, went, never);
    expect(problems.map(({ hook_id }) => hook_id)).toEqual(["late", "late"]);
  });
});
