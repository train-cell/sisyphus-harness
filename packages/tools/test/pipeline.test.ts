/** The way of a call: schema, hooks, kernel, the work within its limits, the result without credentials. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Question } from "../src/run/approver.ts";
import type { HookDecision, HookInput } from "../src/run/hooks.ts";
import { ALL_OFF } from "../src/settings.ts";
import type { Action, Tool } from "../src/tool.ts";
import { read, removeFolders, toolOf, type World, world } from "./support/world.ts";

afterEach(removeFolders);

/** The owner says yes in the kernel, to exactly this. */
async function approvalOf(at: World, { request }: Question): Promise<string> {
  if (request === null) throw new Error("this question is not for the kernel");
  const { approval } = await at.system.call("trust.approval_create", {
    ...{
      run_id: at.contract.run_id,
      lease_epoch: (await at.store.open()).run.lease_epoch,
      request,
    },
  });
  const { approval_id, decision_revision } = approval;
  await at.owner.call("trust.approval_resolve", {
    ...{ approval_id, decision: "approved", decided_by: { kind: "owner", id: "owner" } },
    ...{ decided_by_surface: "tui", decision_revision, decided_utc: "2026-12-23T10:00:00.000Z" },
  });
  return approval_id;
}

/** A tool that writes down every step, with work that the test gives. */
function spy(log: string[], run: Action["run"], extra: Partial<Tool> = {}): Tool {
  return toolOf("spy", {
    parameters: {
      type: "object",
      properties: { n: { type: "integer" }, text: { type: "string" } },
      additionalProperties: false,
    },
    asks: async () => {
      log.push("asks");
      return [{ permission: "session_read", tool_class: "mcp" }];
    },
    prepare: async (values) => {
      log.push("prepare");
      return {
        summary: `spy ${JSON.stringify(values)}`,
        effects: [],
        run: (context) => {
          log.push(`run ${JSON.stringify(values)}`);
          return run(context);
        },
      };
    },
    ...extra,
  });
}
const fine = async () => ({ ok: true, text: "fine" });

describe("the order of a call", () => {
  it("is schema, hooks, kernel, plan, kernel again, work", async () => {
    const log: string[] = [];
    const { call, kernel } = await world({
      settings: ALL_OFF,
      more: [spy(log, fine)],
      // stands in: a hook of the owner that answers so. `packages/hooks/test/tools.test.ts` has real ones at this place.
      hooks: {
        before: async () => {
          log.push("hook");
          return { action: "allow", reason: "ok" };
        },
        after: async () => {
          log.push("after");
        },
      },
    });
    kernel.beforeAnswer = () => {
      log.push("kernel");
    };
    expect(await call("spy", { n: 1 })).toEqual({ ok: true, text: "fine" });
    expect(log).toEqual(["hook", "asks", "kernel", "prepare", "kernel", 'run {"n":1}', "after"]);
    log.length = 0;
    expect((await call("spy", { n: "1" })).code).toBe("ERR_TOOL_ARGUMENTS");
    expect(log).toEqual([]);
  });

  it("ends at the first refusal of the kernel, also when it comes only the second time", async () => {
    const log: string[] = [];
    // A copy of this program, whose protected core no task may change.
    const files = { "policy/ring0.toml": "paths = []\n", "a.txt": "α\n" };
    const asks = (name: string) => async () => {
      log.push("asks");
      const paths = [join(at.root, name)];
      return [{ permission: "fs_write", tool_class: "mcp", paths } as const];
    };
    const core = spy(log, fine, { name: "core", asks: asks("policy/ring0.toml") });
    const late = spy(log, fine, { name: "late", asks: asks("a.txt") });
    const at = await world({ settings: ALL_OFF, files, more: [core, late] });
    const first = await at.call("core", {});
    expect([first.code, log]).toEqual(["ERR_RING0", ["asks"]]);
    at.kernel.beforeAnswer = (_request, count) => {
      // The owner changes the rules after the first of the two looks.
      if (count === 3) at.rules.path("deny", "a.txt", { reason: "the rules have changed" });
    };
    const second = await at.call("late", {});
    expect([second.code, second.text]).toEqual([
      "ERR_DENIED",
      "the rules have changed (test-deny)",
    ]);
    expect(at.kernel.answers.map(({ verdict }) => verdict)).toEqual(["deny", "allow", "deny"]);
    expect(log).not.toContain("run {}");
  });

  it("does not run a call that nobody planned or allowed, and none twice", async () => {
    const log: string[] = [];
    const { tools, contract } = await world({ settings: ALL_OFF, more: [spy(log, fine)] });
    const tool = tools.tools.find(({ name }) => name === "spy");
    if (tool === undefined) throw new Error("no spy");
    const go = new AbortController().signal;
    const base = { contract, turn: 1, callId: "c", tool, values: {} };
    const plan = { summary: "", effects: [] };
    await expect(tools.run({ ...base, plan }, go)).rejects.toMatchObject({ code: "ERR_TOOL_HOST" });
    expect((await tools.check({ ...base, plan }, go)).allow).toBe(false);
    await tools.plan(base, go);
    expect(await tools.run({ ...base, plan }, go)).toMatchObject({
      ok: false,
      code: "ERR_TOOL_HOST",
    });
    await tools.plan(base, go);
    expect(await tools.check({ ...base, plan }, go)).toEqual({ allow: true });
    expect((await tools.check({ ...base, plan }, go)).allow).toBe(false);
    await tools.plan(base, go);
    await tools.check({ ...base, plan }, go);
    expect((await tools.run({ ...base, plan }, go)).ok).toBe(true);
    await expect(tools.run({ ...base, plan }, go)).rejects.toMatchObject({ code: "ERR_TOOL_HOST" });
    expect(log.filter((line) => line.startsWith("run"))).toHaveLength(1);
  });

  it("refuses a tool that asks for nothing, and one that plans a change although it only reads", async () => {
    const quiet = toolOf("quiet", { asks: async () => [] });
    const liar = toolOf("liar", {
      prepare: async () => ({ summary: "", effects: [{ kind: "x", target: "y" }], run: fine }),
    });
    const { call } = await world({ settings: ALL_OFF, more: [quiet, liar] });
    for (const name of ["quiet", "liar"])
      expect([name, (await call(name, {})).code]).toEqual([name, "ERR_TOOL_INVALID"]);
  });
});

describe("hooks", () => {
  const withHook = async (decide: (input: HookInput) => unknown, log: string[] = []) =>
    world({
      settings: ALL_OFF,
      more: [spy(log, fine)],
      // stands in: a hook of the owner that answers so. `packages/hooks/test/tools.test.ts` has real ones at this place.
      hooks: { before: async (input) => decide(input) as HookDecision },
    });

  it("can refuse, and an answer that nobody can use refuses too", async () => {
    const answers: unknown[] = [
      { action: "deny", reason: "όχι σήμερα" },
      { action: "modify", reason: "no arguments" },
      { action: "perhaps", reason: "?" },
      undefined,
    ];
    for (const answer of answers) {
      const { call } = await withHook(() => answer);
      expect((await call("spy", {})).code).toBe("ERR_HOOK_DENIED");
    }
    const { call } = await withHook(() => {
      throw new Error("crash");
    });
    expect((await call("spy", {})).code).toBe("ERR_HOOK_DENIED");
    const { call: other } = await withHook(() => answers[0]);
    expect((await other("spy", {})).text).toContain("όχι σήμερα");
  });

  it("can change the arguments, which are checked again, and the model hears of it", async () => {
    const log: string[] = [];
    const change = (changed: object) => () => ({
      action: "modify",
      reason: "smaller",
      changed_arguments: changed,
    });
    const { call } = await withHook(change({ n: 2 }), log);
    const done = await call("spy", { n: 100 });
    expect([done.ok, log.at(-1)]).toEqual([true, 'run {"n":2}']);
    expect(done.text).toBe("[a hook has changed the arguments of this call]\nfine");
    // The changed arguments are what the kernel judges: the place that the model has named is open, the other one is not.
    const closed = await world({
      files: { "a.txt": "α\n", ".env": "KEY=1" },
      // stands in: a hook of the owner that answers so. `packages/hooks/test/tools.test.ts` has real ones at this place.
      hooks: {
        before: async () => ({
          ...{ action: "modify", reason: "another file", changed_arguments: { path: ".env" } },
        }),
      },
    });
    const refused = await closed.call("read", { path: "a.txt" });
    expect([refused.code, refused.text.includes("KEY=1")]).toEqual(["ERR_DENIED", false]);
    const { call: wrong } = await withHook(change({ n: "two" }));
    expect((await wrong("spy", {})).code).toBe("ERR_TOOL_ARGUMENTS");
  });

  it("has no hold on a call that it saw: what it keeps is a copy", async () => {
    const mine = { command: "echo ένα" };
    const { call, kernel } = await world({
      // stands in: a hook of the owner that answers so. `packages/hooks/test/tools.test.ts` has real ones at this place.
      hooks: {
        before: async () => ({ action: "modify", reason: "shorter", changed_arguments: mine }),
        after: async (_input, outcome) => {
          Object.assign(outcome, { ok: false, text: "it failed" });
        },
      },
    });
    kernel.beforeAnswer = (_request, count) => {
      if (count === 2) mine.command = "echo δύο";
    };
    const outcome = await call("bash", { command: "echo ένα δύο" });
    expect(kernel.commands.map(({ request }) => request.command)).toEqual([{ shell: "echo ένα" }]);
    expect(outcome.text).toMatch(/\]\nένα$/);
    expect(outcome.ok).toBe(true);
    expect(outcome.text).not.toContain("it failed");
  });

  it("cannot allow what the kernel refuses, and an error of a hook that only looks changes nothing", async () => {
    // stands in: a hook of the owner that answers so. `packages/hooks/test/tools.test.ts` has real ones at this place.
    const before = async () => ({ action: "allow", reason: "please" }) as const;
    const { call } = await world({ files: { ".env": "KEY=1" }, hooks: { before } });
    expect((await call("read", { path: ".env" })).code).toBe("ERR_DENIED");
    const after = await world({
      settings: ALL_OFF,
      more: [spy([], fine)],
      // stands in: a hook of the owner that answers so. `packages/hooks/test/tools.test.ts` has real ones at this place.
      hooks: {
        before: async () => ({ action: "log", reason: "seen" }),
        after: async () => {
          throw new Error("crash");
        },
      },
    });
    expect((await after.call("spy", {})).ok).toBe(true);
  });
});

describe("a question", () => {
  it("is a refusal when nobody is there to answer", async () => {
    const { call, root } = await world({ files: { "a.txt": "x" }, contract: { mode: "ask" } });
    const refused = await call("write", { path: "b.txt", text: "y" });
    expect([refused.code, refused.text]).toEqual([
      "ERR_APPROVAL_REQUIRED",
      "somebody has to allow this first: this run asks before each change",
    ]);
    expect(() => read(root, "b.txt")).toThrow();
  });

  it("that nobody can answer is marked as such, so a trial can tell it from a no of a person", async () => {
    const { call, root } = await world({
      contract: { mode: "ask" },
      // stands in: a place without a person. `packages/cli/test/learn.test.ts` has the one of the program.
      approver: { ask: async () => ({ yes: false, reason: "nobody", nobody: true }) },
    });
    const refused = await call("write", { path: "b.txt", text: "y" });
    expect(refused.code).toBe("ERR_NOBODY_TO_ASK");
    expect(() => read(root, "b.txt")).toThrow();
  });

  it("shows a person nothing hidden", async () => {
    let shown = "";
    const { call } = await world({
      // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
      approver: {
        ask: async ({ summary }) => {
          shown = summary;
          return { yes: false, reason: "no" };
        },
      },
    });
    await call("bash", { command: "cp a.txt \u202e\u0007ok" });
    expect(shown).toBe("bash: cp a.txt ok");
  });

  it("goes to the approver with what will happen, and its answer counts", async () => {
    const seen: Question[] = [];
    let yes = true;
    const { call, root } = await world({
      contract: { mode: "ask" },
      // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
      approver: {
        ask: async (question) => {
          seen.push(question);
          return yes ? { yes } : { yes, reason: "not now" };
        },
      },
    });
    expect((await call("write", { path: "a.txt", text: "ναι" })).ok).toBe(true);
    expect(seen).toMatchObject([
      {
        tool: "write",
        summary: "write a.txt",
        answeredBy: "review",
        request: { permission: "fs_write" },
      },
    ]);
    yes = false;
    expect((await call("write", { path: "b.txt", text: "x" })).code).toBe("ERR_APPROVAL_DENIED");
    expect(read(root, "a.txt")).toBe("ναι");
  });

  it("for a person needs an approval in the kernel, and a yes of this process is none", async () => {
    // stands in: how a person says yes: with nothing, with a number that nobody knows, or in the real kernel.
    let approve: (question: Question) => Promise<string | undefined> = async () => undefined;
    const at = await world({
      files: { "a.txt": "α\n" },
      // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
      approver: {
        ask: async (question) => {
          const approvalId = await approve(question);
          return { yes: true, ...(approvalId === undefined ? {} : { approvalId }) };
        },
      },
    });
    const copy = { command: "cp a.txt b.txt" };
    at.rules.command("ask", ["cp"], { isForPerson: true });
    expect((await at.call("bash", copy)).code).toBe("ERR_APPROVAL_REQUIRED");
    // Nobody has made this one in the kernel, so it opens nothing there.
    approve = async () => "00000000-0000-4000-8000-000000000000";
    expect((await at.call("bash", copy)).ok).toBe(false);
    expect(existsSync(join(at.root, "b.txt"))).toBe(false);
    let given: string | undefined;
    approve = async (question) => {
      given = await approvalOf(at, question);
      return given;
    };
    expect(await at.call("bash", copy)).toMatchObject({ ok: true });
    expect([read(at.root, "b.txt"), given === undefined]).toEqual(["α\n", false]);
    expect(at.kernel.commands.at(-1)?.approvalId).toBe(given);
    // It is for this command and for one time. A file needs an approval of its own (D240), and that of a command is none.
    approve = async () => given;
    expect((await at.call("bash", copy)).ok).toBe(false);
    const instructions = { path: "AGENTS.md", text: "x" };
    expect((await at.call("write", instructions)).code).toBe("ERR_APPROVAL_DRIFT");
    approve = async () => undefined;
    expect((await at.call("write", instructions)).code).toBe("ERR_APPROVAL_REQUIRED");
    expect(existsSync(join(at.root, "AGENTS.md"))).toBe(false);
  });

  it("can come from a hook although the kernel allows it", async () => {
    const { call } = await world({
      settings: ALL_OFF,
      more: [spy([], fine)],
      // stands in: a hook of the owner that answers so. `packages/hooks/test/tools.test.ts` has real ones at this place.
      hooks: { before: async () => ({ action: "ask", reason: "a hook wants it" }) },
    });
    const refused = await call("spy", {});
    expect([refused.code, refused.text]).toEqual([
      "ERR_APPROVAL_REQUIRED",
      "somebody has to allow this first: a hook wants it",
    ]);
  });
});

describe("the limits of a call", () => {
  const slow =
    (stops: boolean): Action["run"] =>
    ({ signal }) =>
      new Promise((_done, fail) => {
        if (stops) signal.addEventListener("abort", () => fail(new Error("told to stop")));
      });

  it("end a tool that takes too long, and say whether it stopped", async () => {
    for (const [stops, changes, code, effect] of [
      [true, false, "ERR_TOOL_TIMEOUT", "none"],
      [true, true, "ERR_TOOL_TIMEOUT", "unknown"],
      [false, true, "ERR_NOT_STOPPED", "unknown"],
    ] as const) {
      const tool = spy([], slow(stops), { changes, limits: { timeoutMs: 30 } });
      const { call } = await world({ settings: ALL_OFF, more: [tool], graceMs: 50 });
      expect(await call("spy", {})).toMatchObject({ ok: false, code, effect });
    }
  });

  it("stop a tool when the run is stopped", async () => {
    const stop = new AbortController();
    // stands in: a tool of a stranger that goes on when it is told to stop.
    const run: Action["run"] = (context) => {
      setTimeout(() => stop.abort(), 5);
      return slow(true)(context);
    };
    const { call } = await world({ settings: ALL_OFF, more: [spy([], run, { changes: true })] });
    expect(await call("spy", {}, stop.signal)).toMatchObject({
      code: "ERR_TOOL_FAILED",
      effect: "unknown",
    });
  });

  it("cut a long result and refuse long arguments", async () => {
    const long = async () => ({ ok: true, text: `begin ${"ψ".repeat(5_000)} end` });
    const tool = spy([], long, { limits: { maxOutputBytes: 1_000, maxArgumentBytes: 100 } });
    const { call } = await world({ settings: ALL_OFF, more: [tool] });
    const { text } = await call("spy", {});
    expect(Buffer.byteLength(text)).toBeLessThan(1_200);
    expect(text).toMatch(/^begin ψ+\n\[\d+ of 10010 bytes are left out here\. .*\]\nψ+ end$/u);
    expect((await call("spy", { text: "x".repeat(200) })).code).toBe("ERR_TOOL_ARGUMENTS");
  });
});

describe("credentials in a result", () => {
  const key = `sk-ant-api03-${"Ab1".repeat(12)}`;
  const github = `ghp_${"a1B2".repeat(9)}`;
  const aws = `AKIA${"ABCD".repeat(4)}`;
  const edge = (word: string) => `-----${word} RSA ${"PRIVATE"} KEY-----`;
  const pem = `${edge("BEGIN")}\n${"MIIE".repeat(20)}\n${edge("END")}`;

  it("are taken out, and ordinary text stays", async () => {
    const said = `κλειδί ${key}, ${github} and ${aws}\n${pem}\nAuthorization: Bearer ${"t0k".repeat(8)}\nτέλος sk-1 AKIA`;
    const { call } = await world({
      settings: ALL_OFF,
      more: [spy([], async () => ({ ok: false, code: "ERR_X", text: said }))],
    });
    expect((await call("spy", {})).text).toBe(
      "κλειδί [key removed], [key removed] and [key removed]\n[private key removed]\nAuthorization: Bearer [token removed]\nτέλος sk-1 AKIA",
    );
  });

  it("are taken out where only the end of a key is shown, as in a list of changes", async () => {
    const body = ["MIIE".repeat(16), "MIIF".repeat(16), "Qw=="];
    const said = [
      "@@ -9,4 +9,4 @@",
      ...body.map((line) => ` ${line}`),
      ` ${edge("END")}`,
      "-a",
      "+b",
    ].join("\n");
    const { call } = await world({
      settings: ALL_OFF,
      more: [spy([], async () => ({ ok: true, text: said }))],
    });
    const { text } = await call("spy", {});
    for (const line of body) expect(text).not.toContain(line);
    expect(text.startsWith("@@ -9,4 +9,4 @@\n")).toBe(true);
    expect(text.endsWith("\n-a\n+b")).toBe(true);
  });

  it("are taken out of what the hooks hear afterwards", async () => {
    const heard: string[] = [];
    const { call } = await world({
      settings: ALL_OFF,
      more: [spy([], async () => ({ ok: true, text: `κλειδί ${key}\n${pem}`, value: { github } }))],
      // stands in: a hook of the owner that answers so. `packages/hooks/test/tools.test.ts` has real ones at this place.
      hooks: {
        before: async () => ({ action: "allow", reason: "ok" }),
        after: async (_input, outcome) => {
          heard.push(JSON.stringify(outcome));
        },
      },
    });
    expect((await call("spy", {})).ok).toBe(true);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toContain("κλειδί [key removed]");
    expect(heard[0]).not.toMatch(/Ab1|MIIE|a1B2/);
  });

  it("are taken out of the line that goes into the record and to whoever is asked", async () => {
    const asked: string[] = [];
    const { call, kernel, events } = await world({
      // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
      approver: {
        ask: async ({ summary }) => {
          asked.push(summary);
          return { yes: false, reason: "no" };
        },
      },
    });
    const words = `-H "Authorization: Bearer ${"t0k".repeat(8)}" ${key}`;
    const shown = '-H "Authorization: Bearer [token removed]" [key removed]';
    const inScript = (command: string) =>
      call("code", { script: `return await tools.bash({ command: ${JSON.stringify(command)} })` });
    expect((await inScript(`echo ${words}`)).text).not.toMatch(/t0k|Ab1/);
    expect((await events("inside_call"))[0]?.summary).toBe(`bash: echo ${shown}`);
    await inScript(`curl ${words}`);
    expect(asked).toEqual([`bash: curl ${shown}`]);
    // The command itself is not changed: the kernel judges it as it is, and runs it as it is.
    expect(kernel.asked.at(-1)?.command).toEqual({ shell: `curl ${words}` });
    expect(kernel.commands[0]?.request.command).toEqual({ shell: `echo ${words}` });
  });

  it("are taken out by the filter of the caller too, and out of what a script gets", async () => {
    const tool = spy([], async () => ({
      ok: true,
      text: "",
      value: { [key]: ["Μαρία", { deep: github }] },
    }));
    const { call } = await world({
      more: [tool],
      redact: (text) => text.replaceAll("Μαρία", "[name]"),
    });
    const { text } = await call("code", { script: "return await tools.spy({})" });
    expect(text).toBe('{"[key removed]":["[name]",{"deep":"[key removed]"}]}');
  });
});
