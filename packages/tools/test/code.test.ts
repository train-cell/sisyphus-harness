/** Code Mode: only the given tools, every call checked, and limits for time, memory, output and calls (plan §7.4). */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { read, removeFolders, toolOf, world } from "./support/world.ts";

afterEach(removeFolders);
const script = (text: string) => ({ script: text });
/** A command that says who it is and then only waits. */
const SLEEPS =
  "open(F, '>', 'began.new'); print F $$; close F; rename 'began.new', 'began'; sleep 60;";

async function comes(root: string, name: string): Promise<void> {
  while (!existsSync(join(root, name))) await new Promise((done) => setTimeout(done, 10));
}

/** The program of the command has really ended. */
async function isGone(root: string): Promise<void> {
  const pid = Number(read(root, "began"));
  expect(pid).toBeGreaterThan(1);
  // The signal 0 only asks.
  expect(() => process.kill(pid, 0)).toThrow("ESRCH");
}

/** What the trace of a script says: it has worked in the sandbox. */
const BOXED = { sandboxed: true };

describe("a script", () => {
  it("calls tools, filters, and only what it returns comes back", async () => {
    const files = { "a.md": "ένα\nδύο ΣΗΜΑΔΙ\n", "b.md": "ΣΗΜΑΔΙ τρία\n", "c.md": "τίποτα\n" };
    const { call, events } = await world({ files });
    const done = await call(
      "code",
      script(`
        console.log("printed"); text("also printed");
        const names = ["a.md", "b.md", "c.md"];
        const all = await Promise.all(names.map((path) => tools.read({ path })));
        return names.filter((_, i) => all[i].text.includes("ΣΗΜΑΔΙ"));
      `),
    );
    expect(done).toEqual({ ok: true, text: '["a.md","b.md"]', effect: "done", facts: BOXED });
    expect((await events("inside_result")).map(({ tool, ok }) => [tool, ok])).toEqual([
      ["read", true],
      ["read", true],
      ["read", true],
    ]);
  });

  it("changes files through the same tools, one after the other, and each change is in the record", async () => {
    const { call, root, effects, events } = await world({ files: { "a.txt": "1\n" } });
    const done = await call(
      "code",
      script(`
        const { digest } = await tools.read({ path: "a.txt" });
        const made = await Promise.all([1, 2, 3].map((n) => tools.write({ path: "νέο" + n, text: "x" + n })));
        const after = await tools.edit({ path: "a.txt", digest, edits: [{ from: 1, text: "δύο" }] });
        return { made: made.length, digest: after.digest };
      `),
    );
    expect(done.ok).toBe(true);
    expect([read(root, "a.txt"), read(root, "νέο2")]).toEqual(["δύο\n", "x2"]);
    expect((await effects()).map(({ kind, target, state }) => [kind, target, state])).toEqual([
      ["file_write", "νέο1", "confirmed"],
      ["file_write", "νέο2", "confirmed"],
      ["file_write", "νέο3", "confirmed"],
      ["file_write", "a.txt", "confirmed"],
    ]);
    expect((await events("inside_call"))[0]).toMatchObject({
      parent: "call-1",
      inside: 2,
      tool: "write",
      tool_class: "write",
      summary: "write νέο1",
    });
  });

  it("gets the result of a command as data, also when the command failed", async () => {
    const { call } = await world();
    const done = await call(
      "code",
      script(
        'const r = await tools.bash({command: "echo a; echo b; printf όχι >&2; false"}); return [r.code, r.stdout.length, r.stderr, r.end]',
      ),
    );
    expect(done.text).toBe('[1,4,"όχι","exited"]');
  });

  it("hears a refusal as an error with a code, and can go on", async () => {
    const contract = { editable_scope: ["src"] };
    const { call, events, root } = await world({ files: { "a.txt": "x" }, contract });
    const done = await call(
      "code",
      script(`
        const said = [];
        for (const go of [
          () => tools.write({ path: "b.txt", text: "y" }),
          () => tools.read({ path: "../secret" }),
          () => tools.read({ paht: "a.txt" }),
          () => tools.read("a.txt"),
        ]) await go().catch((error) => said.push(error.message.split(":")[0]));
        said.push((await tools.read({ path: "a.txt" })).text);
        return said;
      `),
    );
    expect(JSON.parse(done.text)).toEqual([
      "ERR_DENIED",
      "ERR_PATH_OUTSIDE",
      "ERR_TOOL_ARGUMENTS",
      "ERR_TOOL_ARGUMENTS",
      "x",
    ]);
    expect((await events("inside_result")).map(({ code }) => code)).toEqual([
      "ERR_DENIED",
      "ERR_PATH_OUTSIDE",
      "ERR_TOOL_ARGUMENTS",
      "ERR_TOOL_ARGUMENTS",
      undefined,
    ]);
    expect(() => read(root, "b.txt")).toThrow();
  });
});

describe("what a script does not have", () => {
  it.each([
    ["process", "typeof process"],
    ["require", "typeof require"],
    ["fetch", "typeof fetch"],
    ["timers", "typeof setTimeout"],
    ["WebAssembly", "typeof WebAssembly"],
    ["XMLHttpRequest", "typeof XMLHttpRequest"],
    ["Deno", "typeof Deno"],
    ["std", "typeof std"],
    ["os", "typeof os"],
    ["the bridge to this program", "typeof bridge"],
  ])("%s", async (_what, expression) => {
    const { call } = await world();
    expect((await call("code", script(`return ${expression}`))).text).toBe("undefined");
  });

  it.each([
    ["a module", 'return Object.keys(await import("node:fs"))'],
    ["a module through eval", "return await (0, eval)(\"import('node:child_process')\")"],
    ["an import line", 'import fs from "node:fs"; return 1'],
    ["the program through a constructor", 'return Array.constructor("return process")().pid'],
    ["the tool code itself", 'return await tools.code({ script: "return 1" })'],
    ["the tool tool_search", 'return await tools.tool_search({ query: "x" })'],
  ])("%s", async (_what, text) => {
    const { call, events } = await world();
    const done = await call("code", script(text));
    expect([done.ok, done.effect]).toEqual([false, "done"]);
    expect(await events("inside_result")).toEqual([]);
  });

  it("keeps nothing from one script to the next", async () => {
    const { call } = await world();
    await call("code", script('globalThis.kept = 1; store("k", 1); return 1'));
    const next = await call("code", script('return [typeof kept, load("k") ?? null]'));
    expect(next.text).toBe('["undefined",null]');
  });
});

describe("the limits of a script", () => {
  it("end one that never ends", async () => {
    const { call } = await world({ scriptLimits: { timeoutMs: 200 } });
    for (const text of ["while (true) {}", "while (true) await null"]) {
      const done = await call("code", script(text));
      expect([done.ok, done.code, done.effect]).toEqual([false, "ERR_TOOL_TIMEOUT", "done"]);
    }
  });

  it("end one that takes all the memory", async () => {
    const { call } = await world({ scriptLimits: { memoryBytes: 8 << 20 } });
    const done = await call(
      "code",
      script('const a = []; while (true) a.push("x".repeat(1 << 16) + a.length)'),
    );
    expect([done.ok, done.code]).toEqual([false, "ERR_SCRIPT_MEMORY"]);
  });

  it("allow only so many calls", async () => {
    const { call, events } = await world({ files: { a: "x" }, insideLimits: { calls: 5 } });
    const done = await call("code", script('for (;;) await tools.read({ path: "a" })'));
    expect([done.ok, done.code]).toEqual([false, "ERR_CALLS_TOO_MANY"]);
    expect((await events("inside_result")).filter(({ ok }) => ok)).toHaveLength(5);
  });

  it.each([
    ["does not wait for them", 'for (;;) tools.read({ path: "a" })'],
    ["does not care for their errors", 'for (;;) await tools.read({ path: "a" }).catch(() => 0)'],
  ])("end one that goes on calling and %s", async (_what, text) => {
    // Its time limit is two minutes, so only the number of its calls can end it here.
    const { call, events } = await world({ files: { a: "x" }, insideLimits: { calls: 5 } });
    const done = await call("code", script(text));
    expect(done).toMatchObject({ ok: false, code: "ERR_CALLS_TOO_MANY", effect: "done" });
    expect((await events("inside_result")).filter(({ ok }) => ok).length).toBeLessThanOrEqual(5);
  });

  it("let it give back what it has when it hears that there are no more calls", async () => {
    const { call } = await world({ files: { a: "x" }, insideLimits: { calls: 3 } });
    const text = `const all = [];
      try { for (;;) all.push((await tools.read({ path: "a" })).text); } catch { return all.join() }`;
    expect(await call("code", script(text))).toMatchObject({ ok: true, text: "x,x,x" });
  });

  it("cut what it returns", async () => {
    const { call } = await world();
    const done = await call("code", script('return "λ".repeat(2_000_000)'));
    expect(done.ok).toBe(true);
    expect(Buffer.byteLength(done.text)).toBeLessThan((1 << 20) + 200);
  });

  it("stop it when the run is stopped, and the command that it waits for", async () => {
    const at = await world({ files: { "say.pl": SLEEPS } });
    at.rules.command("allow", ["perl", "say.pl"]);
    const stop = new AbortController();
    const work = at.call(
      "code",
      script('return await tools.bash({ command: "perl say.pl" })'),
      stop.signal,
    );
    await comes(at.root, "began");
    stop.abort();
    expect(await work).toMatchObject({ code: "ERR_TOOL_STOPPED", effect: "done" });
    await isGone(at.root);
  });
});

describe("the answer of a script", () => {
  it.each([
    ["nothing", "1 + 1", "The script returned nothing. Return what you need."],
    [
      "nothing after printing",
      'console.log("x")',
      "The script returned nothing. What it printed is not shown. Return what you need.",
    ],
    ["a text", 'return "γεια"', "γεια"],
    ["data", "return { a: [1, null] }", '{"a":[1,null]}'],
  ])("%s", async (_what, text, answer) => {
    const { call } = await world();
    expect(await call("code", script(text))).toEqual({
      ...{ ok: true, text: answer, effect: "done", facts: BOXED },
    });
  });

  it("names the line of an error, and a wrong word as such", async () => {
    const { call } = await world();
    const thrown = await call("code", script("const a = 1;\nthrow new Error('λάθος')"));
    expect([thrown.code, thrown.text]).toEqual([
      "ERR_SCRIPT",
      expect.stringMatching(/Error: λάθος\n.*codemode\.js:2/),
    ]);
    expect(await call("code", script("return ("))).toMatchObject({ ok: false, code: "ERR_SCRIPT" });
  });

  it("gives its own error no code of the harness, because the code is counted and the words of a script are not", async () => {
    const { call } = await world();
    const own = await call("code", script(`throw new Error("ERR_THE_WORD_OF_A_FILE: x")`));
    expect(own).toMatchObject({ ok: false, code: "ERR_SCRIPT" });
    expect(own.text).toContain("ERR_THE_WORD_OF_A_FILE");
    // The code of a call that failed inside is one of ours.
    const inside = await call("code", script(`return tools.read({ path: "nothing.txt" })`));
    expect(inside).toMatchObject({ ok: false, code: "ERR_FILE_MISSING" });
  });

  it("names the tools that are close to a wrong name", async () => {
    const { call } = await world({ more: [toolOf("web_fetch")] });
    const done = await call("code", script("return await tools.web_fetsh({})"));
    expect(done).toMatchObject({ ok: false, code: "ERR_TOOL_UNKNOWN" });
    expect(done.text).toContain('there is no tool "web_fetsh". Did you mean web_fetch?');
  });

  it("shows how far a long call of it is, beside the script that made it", async () => {
    const slow = toolOf("export", {
      prepare: async () => ({
        summary: "export",
        effects: [],
        run: async ({ far }) => {
          far?.({ done: 1, of: 4, text: "first page" });
          await new Promise((done) => setTimeout(done, 2_200));
          return { ok: true, text: "exported" };
        },
      }),
    });
    const { call, events } = await world({ more: [slow] });
    const done = await call("code", script("return await tools.export({})"));
    expect(done).toMatchObject({ ok: true });
    expect(done.text).not.toContain("first page");
    expect(await events("call_progress")).toMatchObject([
      { parent: "call-1", inside: 1, tool: "export", done: 1, of: 4, text: "first page" },
    ]);
  });

  it("does not get lost when it did not wait for calls that only ask", async () => {
    // They are at the kernel with their questions when the script is over.
    const { call } = await world({ files: { a: "x" } });
    for (let round = 0; round < 5; round += 1) {
      const many = 'for (let n = 0; n < 6; n += 1) tools.read({ path: "a" }); return "όλα καλά"';
      const done = await call("code", script(many));
      expect([done.ok, done.effect, done.text.split("\n")[0]]).toEqual([true, "done", "όλα καλά"]);
    }
  });

  it("says that a call was not awaited, and that call has ended", async () => {
    const at = await world({ files: { "say.pl": SLEEPS } });
    at.rules.command("allow", ["perl", "say.pl"]);
    // The script waits for a while, so that the command has begun when it ends.
    const text = `const begin = Date.now(); tools.bash({ command: "perl say.pl" });
      while (Date.now() - begin < 1500) await null; return 1;`;
    const done = await at.call("code", script(text));
    expect(done.text).toBe("1\n[1 calls were not awaited and were stopped]");
    await isGone(at.root);
  });
});

describe("a change inside a script whose outcome nobody knows", () => {
  it("ends the script there, and the runtime is told to look", { timeout: 60_000 }, async () => {
    const at = await world({ files: { "say.pl": SLEEPS }, hasWay: true });
    at.rules.command("allow", ["perl", "say.pl"]);
    const work = at.call(
      "code",
      script(
        'await tools.bash({ command: "perl say.pl" }).catch(() => 0); await tools.write({ path: "after", text: "x" }); return 1',
      ),
    );
    await comes(at.root, "began");
    // The way to the kernel is gone for a moment, while the command runs on.
    await at.way?.cut();
    await at.way?.mend();
    expect(await work).toMatchObject({ ok: false, effect: "unknown" });
    const { openEffects } = await at.store.account();
    const open = openEffects.filter(({ target }) => target === "bash");
    expect(open.map(({ state }) => state)).toEqual(["unknown"]);
    expect(existsSync(join(at.root, "after"))).toBe(false);
    const [effect] = open;
    if (effect === undefined) throw new Error("no effect");
    expect(await at.tools.probe(effect, new AbortController().signal)).toBe("unknown");
    // The kernel still has the command, and ends it when it is told to.
    await at.system.call("trust.kill_sandbox", { run_id: at.contract.run_id });
  });

  it("is another one than a change that was certainly never begun: the script goes on after it", async () => {
    const { call, effects, root, system, contract } = await world();
    // The kernel does not begin in a folder that is not there.
    const done = await call(
      "code",
      script(
        'const no = await tools.bash({ command: "echo x", folder: "nowhere" }).catch((e) => e.message); await tools.write({ path: "after", text: "x" }); return no',
      ),
    );
    expect([done.ok, done.effect]).toEqual([true, "done"]);
    expect(done.text).toContain("ERR_SANDBOX_SPEC");
    expect(existsSync(join(root, "after"))).toBe(true);
    const states = (await effects()).map(({ target, state }) => [target, state]);
    expect(states).toContainEqual(["bash", "reconciled"]);
    expect(states).toContainEqual(["after", "confirmed"]);
    const { run } = await system.call("run.review", { run_id: contract.run_id });
    expect(run.state).toBe("running");
  });
});
