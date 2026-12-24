/** Code Mode: only the given tools, every call checked, and limits for time, memory, output and calls (plan §7.4). */
import { afterEach, describe, expect, it } from "vitest";
import { ToolError } from "../src/errors.ts";
import { ALLOWS, denies, read, removeFolders, toolOf, world } from "./support/world.ts";

afterEach(removeFolders);
const script = (text: string) => ({ script: text });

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
    expect(done).toEqual({ ok: true, text: '["a.md","b.md"]', effect: "done" });
    expect(events("inside_result").map(({ tool, ok }) => [tool, ok])).toEqual([
      ["read", true],
      ["read", true],
      ["read", true],
    ]);
  });

  it("changes files through the same tools, one after the other, and each change is in the record", async () => {
    const { call, root, store, events } = await world({ files: { "a.txt": "1\n" } });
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
    const effects = [...store.effects.values()];
    expect(effects.map(({ kind, target, state }) => [kind, target, state])).toEqual([
      ["file_write", "νέο1", "confirmed"],
      ["file_write", "νέο2", "confirmed"],
      ["file_write", "νέο3", "confirmed"],
      ["file_write", "a.txt", "confirmed"],
    ]);
    expect(events("inside_call")[0]).toMatchObject({
      parent: "call-1",
      inside: 2,
      tool: "write",
      tool_class: "write",
      summary: "write νέο1",
    });
  });

  it("gets the result of a command as data, also when the command failed", async () => {
    const { call, kernel } = await world();
    kernel.onCommand = async () => kernel.end({ out: "a\nb\n", err: "όχι", code: 2 });
    const done = await call(
      "code",
      script(
        'const r = await tools.bash({command: "x"}); return [r.code, r.stdout.length, r.stderr, r.end]',
      ),
    );
    expect(done.text).toBe('[2,4,"όχι","exited"]');
  });

  it("hears a refusal as an error with a code, and can go on", async () => {
    const { call, kernel, events, root } = await world({ files: { "a.txt": "x" } });
    kernel.rule = ({ permission }) => (permission === "fs_write" ? denies() : ALLOWS);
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
    expect(events("inside_result").map(({ code }) => code)).toEqual([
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
    expect(events("inside_result")).toEqual([]);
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
    expect(events("inside_result").filter(({ ok }) => ok)).toHaveLength(5);
  });

  it.each([
    ["does not wait for them", 'for (;;) tools.read({ path: "a" })'],
    ["does not care for their errors", 'for (;;) await tools.read({ path: "a" }).catch(() => 0)'],
  ])("end one that goes on calling and %s", async (_what, text) => {
    // Its time limit is two minutes, so only the number of its calls can end it here.
    const { call, events } = await world({ files: { a: "x" }, insideLimits: { calls: 5 } });
    const done = await call("code", script(text));
    expect([done.ok, done.code, done.effect]).toEqual([false, "ERR_CALLS_TOO_MANY", "done"]);
    expect(events("inside_result").filter(({ ok }) => ok).length).toBeLessThanOrEqual(5);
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
    const { call, kernel } = await world();
    let stopped = false;
    const stop = new AbortController();
    kernel.onCommand = (_ask, signal) =>
      new Promise((done) => {
        setTimeout(() => stop.abort(), 20);
        signal.addEventListener("abort", () => {
          stopped = true;
          done(kernel.end({ end: "stopped", code: null }));
        });
      });
    const done = await call(
      "code",
      script('return await tools.bash({ command: "sleep 100" })'),
      stop.signal,
    );
    expect([done.code, done.effect, stopped]).toEqual(["ERR_TOOL_STOPPED", "done", true]);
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
    expect(await call("code", script(text))).toEqual({ ok: true, text: answer, effect: "done" });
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

  it("says that a call was not awaited, and that call has ended", async () => {
    const { call, kernel } = await world();
    let ended = false;
    kernel.onCommand = (_ask, signal) =>
      new Promise((done) => {
        signal.addEventListener("abort", () =>
          setTimeout(() => {
            ended = true;
            done(kernel.end({ end: "stopped", code: null }));
          }, 50),
        );
      });
    const done = await call("code", script('tools.bash({ command: "x" }); return 1'));
    expect([done.text, ended]).toEqual(["1\n[1 calls were not awaited and were stopped]", true]);
  });
});

describe("a change inside a script whose outcome nobody knows", () => {
  it("ends the script there, and the runtime is told to look", async () => {
    const { call, kernel, store, tools, root } = await world();
    kernel.onCommand = async () => {
      throw new ToolError("ERR_SANDBOX_TEARDOWN", "it may still run", "unknown");
    };
    const done = await call(
      "code",
      script(
        'await tools.bash({ command: "x" }).catch(() => 0); await tools.write({ path: "after", text: "x" }); return 1',
      ),
    );
    expect(done).toMatchObject({ ok: false, code: "ERR_SANDBOX_TEARDOWN", effect: "unknown" });
    expect([...store.effects.values()].map(({ target, state }) => [target, state])).toEqual([
      ["bash", "unknown"],
    ]);
    expect(() => read(root, "after")).toThrow();
    const [effect] = store.effects.values();
    if (effect === undefined) throw new Error("no effect");
    expect(await tools.probe(effect, new AbortController().signal)).toBe("unknown");
  });

  it("knows of a change that certainly did not happen", async () => {
    const { call, kernel, store, tools } = await world();
    kernel.onCommand = async () => {
      throw new ToolError("ERR_SANDBOX_UNAVAILABLE", "it did not start", "none");
    };
    const done = await call("code", script('return await tools.bash({ command: "x" })'));
    expect(done.effect).toBe("unknown");
    const [effect] = store.effects.values();
    if (effect === undefined) throw new Error("no effect");
    expect(await tools.probe(effect, new AbortController().signal)).toBe("not_applied");
  });
});
