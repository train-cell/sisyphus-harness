/** The way of a call: schema, hooks, kernel, the work within its limits, the result without credentials. */
import { afterEach, describe, expect, it } from "vitest";
import type { Question } from "../src/run/approver.ts";
import type { HookDecision, HookInput } from "../src/run/hooks.ts";
import { ALL_OFF } from "../src/settings.ts";
import type { Action, Tool } from "../src/tool.ts";
import { ALLOWS, asks, denies, read, removeFolders, toolOf, world } from "./support/world.ts";

afterEach(removeFolders);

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
      return [{ permission: "network_connect", tool_class: "mcp", target: "example.com" }];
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
    kernel.rule = () => {
      log.push("kernel");
      return ALLOWS;
    };
    expect(await call("spy", { n: 1 })).toEqual({ ok: true, text: "fine" });
    expect(log).toEqual(["hook", "asks", "kernel", "prepare", "kernel", 'run {"n":1}', "after"]);
    log.length = 0;
    expect((await call("spy", { n: "1" })).code).toBe("ERR_TOOL_ARGUMENTS");
    expect(log).toEqual([]);
  });

  it("ends at the first refusal of the kernel, also when it comes only the second time", async () => {
    const log: string[] = [];
    const { call, kernel } = await world({ settings: ALL_OFF, more: [spy(log, fine)] });
    kernel.rule = () => ({ ...denies("the scope"), ring: "ring_0" });
    const first = await call("spy", {});
    expect([first.code, log]).toEqual(["ERR_RING0", ["asks"]]);
    let times = 0;
    kernel.rule = () => {
      times += 1;
      return times === 1 ? ALLOWS : denies("the rules have changed");
    };
    const second = await call("spy", {});
    expect([second.code, second.text]).toEqual([
      "ERR_DENIED",
      "the rules have changed (test:deny)",
    ]);
    expect(log).not.toContain("run {}");
  });

  it("does not run a call that nobody planned or allowed, and none twice", async () => {
    const log: string[] = [];
    const { tools, store } = await world({ settings: ALL_OFF, more: [spy(log, fine)] });
    const tool = tools.tools.find(({ name }) => name === "spy");
    if (tool === undefined) throw new Error("no spy");
    const go = new AbortController().signal;
    const base = { contract: store.run.contract, turn: 1, callId: "c", tool, values: {} };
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
    const { call, kernel } = await withHook(change({ n: 2 }), log);
    const done = await call("spy", { n: 100 });
    expect([done.ok, log.at(-1)]).toEqual([true, 'run {"n":2}']);
    expect(done.text).toBe("[a hook has changed the arguments of this call]\nfine");
    kernel.rule = () => denies();
    expect((await call("spy", { n: 100 })).code).toBe("ERR_DENIED");
    const { call: wrong } = await withHook(change({ n: "two" }));
    expect((await wrong("spy", {})).code).toBe("ERR_TOOL_ARGUMENTS");
  });

  it("has no hold on a call that it saw: what it keeps is a copy", async () => {
    const mine = { command: "ls" };
    const { call, kernel } = await world({
      hooks: {
        before: async () => ({ action: "modify", reason: "shorter", changed_arguments: mine }),
        after: async (_input, outcome) => {
          Object.assign(outcome, { ok: false, text: "it failed" });
        },
      },
    });
    kernel.rule = () => {
      if (kernel.asked.length === 2) mine.command = "rm -rf .";
      return ALLOWS;
    };
    const outcome = await call("bash", { command: "ls -la" });
    expect(kernel.commands.map(({ request }) => request.command)).toEqual([{ shell: "ls" }]);
    expect(outcome.ok).toBe(true);
    expect(outcome.text).not.toContain("it failed");
  });

  it("cannot allow what the kernel refuses, and an error of a hook that only looks changes nothing", async () => {
    const { call, kernel } = await withHook(() => ({ action: "allow", reason: "please" }));
    kernel.rule = () => denies();
    expect((await call("spy", {})).code).toBe("ERR_DENIED");
    const after = await world({
      settings: ALL_OFF,
      more: [spy([], fine)],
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
    const { call, kernel, root } = await world({ files: { "a.txt": "x" } });
    kernel.rule = ({ permission }) => (permission === "fs_write" ? asks() : ALLOWS);
    const refused = await call("write", { path: "b.txt", text: "y" });
    expect([refused.code, refused.text]).toEqual([
      "ERR_APPROVAL_REQUIRED",
      "somebody has to allow this first: somebody decides",
    ]);
    expect(() => read(root, "b.txt")).toThrow();
  });

  it("that nobody can answer is marked as such, so a trial can tell it from a no of a person", async () => {
    const { call, kernel, root } = await world({
      approver: { ask: async () => ({ yes: false, reason: "nobody", nobody: true }) },
    });
    kernel.rule = ({ permission }) => (permission === "fs_write" ? asks() : ALLOWS);
    const refused = await call("write", { path: "b.txt", text: "y" });
    expect(refused.code).toBe("ERR_NOBODY_TO_ASK");
    expect(() => read(root, "b.txt")).toThrow();
  });

  it("shows a person nothing hidden", async () => {
    let shown = "";
    const { call, kernel } = await world({
      approver: {
        ask: async ({ summary }) => {
          shown = summary;
          return { yes: false, reason: "no" };
        },
      },
    });
    kernel.rule = () => asks();
    await call("bash", { command: "echo \u202e\u0007ok" });
    expect(shown).toBe("bash: echo ok");
  });

  it("goes to the approver with what will happen, and its answer counts", async () => {
    const seen: Question[] = [];
    let yes = true;
    const { call, kernel, root } = await world({
      approver: {
        ask: async (question) => {
          seen.push(question);
          return yes ? { yes } : { yes, reason: "not now" };
        },
      },
    });
    kernel.rule = ({ permission }) => (permission === "fs_write" ? asks() : ALLOWS);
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
    let approvalId: string | undefined;
    const { call, kernel } = await world({
      approver: {
        ask: async () => ({ yes: true, ...(approvalId === undefined ? {} : { approvalId }) }),
      },
    });
    kernel.rule = () => asks("person");
    expect((await call("bash", { command: "git push" })).code).toBe("ERR_APPROVAL_REQUIRED");
    approvalId = "approval-1";
    expect((await call("write", { path: "a", text: "" })).code).toBe("ERR_APPROVAL_REQUIRED");
    expect((await call("bash", { command: "git push" })).ok).toBe(true);
    expect(kernel.commands).toMatchObject([{ approvalId: "approval-1" }]);
  });

  it("can come from a hook although the kernel allows it", async () => {
    const { call } = await world({
      settings: ALL_OFF,
      more: [spy([], fine)],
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

  it("are taken out of the line that goes into the record and to whoever is asked", async () => {
    const { call, kernel, events } = await world({
      approver: { ask: async () => ({ yes: true }) },
    });
    const command = `curl -H "Authorization: Bearer ${"t0k".repeat(8)}" ${key}`;
    await call("code", { script: `await tools.bash({ command: ${JSON.stringify(command)} })` });
    expect(events("inside_call")[0]?.summary).toBe(
      'bash: curl -H "Authorization: Bearer [token removed]" [key removed]',
    );
    // The command itself is not changed: the kernel judges it as it is.
    expect(kernel.commands[0]?.request.command).toEqual({ shell: command });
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
