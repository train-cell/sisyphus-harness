/** The tools over the real kernel, with its rules, its path guard and its sandbox. */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runTask } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import {
  args,
  call as callPart,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { shortDigest } from "../src/files/edit-format.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { systemPrompt } from "../src/prompt/system.ts";
import { checksOf, commandCheck } from "./support/checks.ts";
import { closeKernelWorlds, kernelWorld } from "./support/kernel-world.ts";
import { read } from "./support/world.ts";

afterEach(async () => {
  await closeReplays();
  await closeKernelWorlds();
});
const digest = (content: string) => shortDigest(sha256Of(content));

describe("a call inside a script and the same call of the model", () => {
  it("get the same answer of the kernel", { timeout: 60_000 }, async () => {
    const { call, root, system, contract } = await kernelWorld(
      { "src/a.ts": "one\n", "docs/b.md": "δύο\n", ".env": "KEY=1", "src/.git/config": "x" },
      { editable_scope: ["src"] },
    );
    const tries: [string, object, string | undefined][] = [
      ["write", { path: "src/new.ts", text: "x" }, undefined],
      ["write", { path: "docs/new.md", text: "x" }, "ERR_DENIED"],
      [
        "edit",
        { path: "docs/b.md", digest: digest("δύο\n"), edits: [{ from: 1, text: "x" }] },
        "ERR_DENIED",
      ],
      ["read", { path: "docs/b.md" }, undefined],
      ["read", { path: ".env" }, "ERR_DENIED"],
      ["read", { path: "src/.git/config" }, "ERR_DENIED"],
      ["read", { path: "/etc/hosts" }, "ERR_PATH_OUTSIDE"],
      ["bash", { command: "cat docs/b.md" }, undefined],
      ["bash", { command: "cat .env" }, "ERR_DENIED"],
      ["bash", { command: "osascript -e x" }, "ERR_DENIED"],
      ["bash", { command: "rm -rf ." }, "ERR_DENIED"],
      ["bash", { command: "cp src/a.ts src/c.ts" }, "ERR_APPROVAL_REQUIRED"],
      ["bash", { command: "git push" }, "ERR_APPROVAL_REQUIRED"],
    ];
    const direct = [];
    for (const [name, values] of tries) direct.push((await call(name, values)).code);
    expect(direct).toEqual(tries.map(([, , code]) => code));
    const script = `
      const said = [];
      for (const [name, values] of ${JSON.stringify(tries.map(([name, values]) => [name, name === "write" ? { ...values, path: (values as { path: string }).path.replace("new", "inside") } : values]))})
        await tools[name](values).then(() => said.push(null), (error) => said.push(error.message.split(":")[0]));
      return said;`;
    const inside = await call("code", { script });
    expect(JSON.parse(inside.text)).toEqual(tries.map(([, , code]) => code ?? null));
    expect([
      existsSync(join(root, "docs/new.md")),
      existsSync(join(root, "docs/inside.md")),
    ]).toEqual([false, false]);
    expect([read(root, "src/inside.ts"), read(root, "docs/b.md")]).toEqual(["x", "δύο\n"]);
    // Every one of them stands in the record of the run, the refused ones too.
    const { events } = await system.call("run.events", { run_id: contract.run_id, limit: 500 });
    const results = events
      .map((event) => event.payload as Record<string, unknown>)
      .filter(({ phase }) => phase === "inside_result");
    expect(results.map(({ code }) => code)).toEqual(tries.map(([, , code]) => code));
  });
});

describe("a command", () => {
  it("runs in the sandbox, with its output, its exit code and its time", async () => {
    const { call, root } = await kernelWorld({ "a.txt": "καλημέρα\n" });
    const shown = await call("bash", { command: "cat a.txt; ls nothing" });
    expect(shown).toMatchObject({ ok: false, code: "ERR_EXIT_CODE", effect: "done" });
    expect(shown.text).toMatch(/^\[exit 1, \d+\.\d s\]\nκαλημέρα\n\[stderr\]\nls: nothing: /);
    const long = await call("bash", { command: "cat a.txt", folder: "." });
    expect(long.ok).toBe(true);
    const net = await call("code", {
      script:
        'const r = await tools.bash({ command: "cat a.txt a.txt | wc -l" }); return r.stdout.trim()',
    });
    expect([net.text, read(root, "a.txt")]).toEqual(["2", "καλημέρα\n"]);
  });

  it("leaves its long output behind a handle that the tool read opens", async () => {
    const lines = `${Array.from({ length: 5_000 }, (_, index) => `γραμμή ${index}`).join("\n")}\n`;
    const { call } = await kernelWorld({ "long.txt": lines });
    const { text: shown } = await call("bash", { command: "cat long.txt" });
    const handle = /read (evidence:\/\/[0-9a-f]{64})\]/.exec(shown)?.[1];
    expect(Buffer.byteLength(shown)).toBeLessThanOrEqual(16_384);
    const part = await call("read", { path: handle, from: 2_501, lines: 2 });
    expect(part.text).toContain("lines 2501-2502 of 5000\n2501|γραμμή 2500\n2502|γραμμή 2501");
  });

  it("ends when the run is stopped, and when its own time is over", async () => {
    const { call, system, contract } = await kernelWorld({
      "package.json": JSON.stringify({ scripts: { test: "sleep 30" } }),
    });
    const stop = new AbortController();
    const began = Date.now();
    let isOver = false;
    const work = call("bash", { command: "npm test" }, stop.signal).finally(() => {
      isOver = true;
    });
    // The kernel writes this down right before a command begins that can change something, as tests can. One that is over already says
    // below why.
    while (!isOver) {
      const { effects } = await system.call("run.review", { run_id: contract.run_id });
      if (effects.some(({ state }) => state === "dispatched")) break;
      await new Promise((done) => setTimeout(done, 20));
    }
    stop.abort();
    expect(await work).toMatchObject({ ok: false, code: "ERR_TOOL_STOPPED", effect: "done" });
    expect(Date.now() - began).toBeLessThan(25_000);
    const late = await call("bash", { command: "sleep 30", seconds: 1 });
    expect(late).toMatchObject({ ok: false, code: "ERR_TOOL_TIMEOUT", effect: "done" });
  });

  it("says the same about a stop at every moment before the command begins", {
    timeout: 60_000,
  }, async () => {
    const { call } = await kernelWorld({ "a.txt": "x" });
    // The kernel looks at the command, waits for room and makes the sandbox meanwhile. Each of them has words of its own for a stop.
    for (const wait of [0, 5, 20, 50, 100, 200]) {
      const stop = new AbortController();
      const work = call("bash", { command: "sleep 30" }, stop.signal);
      setTimeout(() => stop.abort(), wait);
      expect([wait, await work]).toMatchObject([wait, { ok: false, code: "ERR_TOOL_STOPPED" }]);
    }
  });

  it("that a person has allowed runs once, for exactly this command", async () => {
    const at: { world?: Awaited<ReturnType<typeof kernelWorld>> } = {};
    const world = await kernelWorld(
      { "a.txt": "ναι\n" },
      {},
      {
        // stands in: the person at the screen. Their yes is written into the real kernel, as the screen does it.
        approver: {
          ask: async ({ request, contract }) => {
            if (at.world === undefined || request === null) throw new Error("not ready");
            const { system, owner, store } = at.world;
            const { approval } = await system.call("trust.approval_create", {
              run_id: contract.run_id,
              lease_epoch: (await store.open()).run.lease_epoch,
              request,
            });
            const { approval_id, decision_revision } = approval;
            await owner.call("trust.approval_resolve", {
              approval_id,
              decision: "approved",
              decided_by: { kind: "owner", id: "owner" },
              decided_by_surface: "tui",
              decision_revision,
              decided_utc: "2026-12-23T10:00:00.000Z",
            });
            return { yes: true, approvalId: approval_id };
          },
        },
      },
    );
    at.world = world;
    const { call, root, store } = world;
    expect((await call("bash", { command: "cp a.txt b.txt" })).ok).toBe(true);
    expect(read(root, "b.txt")).toBe("ναι\n");
    expect((await store.account()).approvals).toHaveLength(1);
  });
});

describe("a whole task", () => {
  it("reads, edits, runs a script and ends with a receipt", { timeout: 60_000 }, async () => {
    const before = "export const sum = (a, b) => a - b;\n";
    const check = commandCheck('grep -q "a + b" src/sum.js');
    const files = { "src/sum.js": before, "σημείωση.md": "παλιό\n" };
    const at = await kernelWorld(files, { acceptance_checks: [check] });
    const { contract, store, tools } = at;
    const { adapter } = await replay("openai", [
      calls(text("Κοιτάζω. "), callPart("r", "read"), args({ path: "src/sum.js" })),
      calls(
        callPart("e", "edit"),
        args({
          path: "src/sum.js",
          digest: digest(before),
          edits: [{ from: 1, text: "export const sum = (a, b) => a + b;" }],
        }),
      ),
      calls(
        callPart("c", "code"),
        args({
          script:
            'const n = await tools.read({ path: "σημείωση.md" }); await tools.write({ path: "σημείωση.md", digest: n.digest, text: "νέο\\n" }); return (await tools.bash({ command: "cat src/sum.js" })).stdout',
        }),
      ),
      calls(callPart("s", "tool_search"), args({ load: ["run_status"] })),
      calls(callPart("t", "tool_search"), args({ call: "run_status" })),
      says(text("Έτοιμο.")),
    ]);
    const { receipt, answer } = await runTask(contract, {
      provider: adapter,
      modelId: "replay-model",
      systemPrompt: systemPrompt({ contract, deferred: tools.shelf.deferred() }),
      host: tools,
      gate: tools,
      checks: checksOf(contract, at.kernel),
      store,
    });
    expect([receipt.terminal_state, answer]).toEqual(["succeeded", "Έτοιμο."]);
    expect(receipt.outstanding_effects).toEqual([]);
    expect([read(at.root, "src/sum.js"), read(at.root, "σημείωση.md")]).toEqual([
      "export const sum = (a, b) => a + b;\n",
      "νέο\n",
    ]);
    const { events } = await at.system.call("run.events", { run_id: contract.run_id, limit: 500 });
    const results = events.filter((event) => event.event_type === "tool_result");
    expect(results.map((event) => (event.payload as { ok: boolean }).ok)).toEqual(
      Array(5).fill(true),
    );
    const { effects } = await at.system.call("run.review", { run_id: contract.run_id });
    expect(effects.map(({ kind, target, state }) => [kind, target, state])).toEqual(
      expect.arrayContaining([
        ["file_write", "src/sum.js", "confirmed"],
        ["file_write", "σημείωση.md", "confirmed"],
        ["tool_call", "code, as far as the script came", "confirmed"],
      ]),
    );
  });

  it("a script goes on after a change of it that did not happen, and the file of the other one stays (D281)", {
    timeout: 60_000,
  }, async () => {
    const at = await kernelWorld(
      { "a.txt": "old\n" },
      { acceptance_checks: [commandCheck('grep -q "somebody else" a.txt')] },
      {
        // Somebody else changes the file after the call was planned and written down, right before the write.
        // watches: the real record, and lets somebody else change the file at that moment.
        record: (store) => ({
          append: async (event) => {
            const written = await store.append(event);
            if (event.payload.phase === "inside_call")
              writeFileSync(join(at.root, "a.txt"), "of somebody else\n");
            return written;
          },
          dispatch: (id) => store.dispatch(id),
          settle: (id, outcome) => store.settle(id, outcome),
          withoutKeys: (asked) => store.withoutKeys(asked),
        }),
      },
    );
    const { contract, store, tools } = at;
    const { adapter, bodies } = await replay("openai", [
      calls(
        callPart("c", "code"),
        args({
          script: `await tools.write({ path: "a.txt", digest: "${digest("old\n")}", text: "mine" }).catch(() => 0); await tools.write({ path: "b.txt", text: "x" }); return 1`,
        }),
      ),
      says(text("Κατάλαβα.")),
    ]);
    const { receipt } = await runTask(contract, {
      provider: adapter,
      modelId: "replay-model",
      systemPrompt: "-",
      host: tools,
      gate: tools,
      checks: checksOf(contract, at.kernel),
      store,
    });
    expect([receipt.terminal_state, receipt.checks]).toMatchObject([
      "succeeded",
      [{ outcome: "passed" }],
    ]);
    expect(read(at.root, "a.txt")).toBe("of somebody else\n");
    expect(read(at.root, "b.txt")).toBe("x");
    // The record says what became of each change, and nobody has to look at the world for it.
    const states = (await at.effects()).map(({ target, state }) => [target, state]);
    expect(states.slice(0, 2)).toEqual([
      ["a.txt", "reconciled"],
      ["b.txt", "confirmed"],
    ]);
    expect(bodies[1]).not.toContain("happen");
  });
});
