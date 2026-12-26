/** When git is asked for the news of the next request: beside a call that only reads, and after one that may have changed a file. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GitRunner, gitIn, SharedLook } from "@harness/context";
import type { PlannedCall, ToolHost, ToolSpec } from "@harness/runtime";
import { afterAll, describe, expect, it } from "vitest";
import { withLook } from "../src/work/look.ts";

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const spec = (name: string, changes: boolean): ToolSpec => ({
  name,
  description: name,
  parameters: { type: "object" },
  toolClass: changes ? "write" : "read",
  changes,
});
const READ = spec("read", false);
const WRITE = spec("write", true);

function desk(now?: () => number) {
  const root = mkdtempSync(join(tmpdir(), "cli-look-"));
  folders.push(root);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  const ask = gitIn(root);
  let asked = 0;
  // watches: the real git, and counts who asks for the state.
  const runner: GitRunner = (args) => {
    if (args.includes("status")) asked += 1;
    return ask(args);
  };
  const look = new SharedLook(runner, now);
  /** What each call does and waits for. */
  const works = new Map<PlannedCall, () => Promise<void>>();
  // stands in: the tools of the program. What they do is given by the test, because only the time at which they end counts here.
  const tools: ToolHost = {
    tools: [READ, WRITE],
    plan: async () => ({ summary: "", effects: [] }),
    run: async (call) => {
      await works.get(call)?.();
      return { ok: true, text: "" };
    },
  };
  const host = withLook(look, tools);
  const { signal } = new AbortController();
  const call = (tool: ToolSpec, turn: number) =>
    ({ tool, turn, callId: "c", values: {} }) as unknown as PlannedCall;
  return {
    look,
    tools,
    asked: () => asked,
    change: (name: string) => writeFileSync(join(root, name), name),
    /** One call from its plan to its end. */
    async makes(tool: ToolSpec, turn: number, does: () => Promise<void> = async () => undefined) {
      const planned = call(tool, turn);
      works.set(planned, does);
      await host.plan(planned, signal);
      await host.run(planned, signal);
    },
  };
}

describe("the look at the repository", () => {
  it("begins beside a call that only reads, and is there for the next request", async () => {
    const { look, asked, makes } = desk();
    await makes(READ, 1, () => expect.poll(asked).toBe(1));
    expect((await look.read())?.changed).toEqual([]);
    expect(asked()).toBe(1);
  });

  it("is one for all calls of an answer that only read, and a new one for each answer", async () => {
    const { look, asked, makes, change } = desk();
    await Promise.all([makes(READ, 1), makes(READ, 1)]);
    await look.read();
    await makes(READ, 1);
    expect(asked()).toBe(1);
    // The person works there too, and the next answer comes within the second for which a look is good.
    change("a.md");
    await makes(READ, 2);
    expect((await look.read())?.changed).toEqual(["a.md"]);
    expect(asked()).toBe(2);
  });

  it("is there for the next request too when the call that only read took long", async () => {
    let now = 0;
    const { look, asked, makes, change } = desk(() => now);
    await makes(READ, 1, async () => {
      await look.read();
      change("a.md");
      now += 1_000;
    });
    // Nobody has asked for it yet.
    expect(asked()).toBe(2);
    expect((await look.read())?.changed).toEqual(["a.md"]);
    expect(asked()).toBe(2);
  });

  it("comes after a call that may have changed a file, also beside one that only read", async () => {
    const { look, makes, change } = desk();
    const reads = makes(READ, 1);
    await makes(WRITE, 1, async () => {
      await look.read();
      change("a.md");
    });
    await reads;
    expect((await look.read())?.changed).toEqual(["a.md"]);
    // A call that only reads and begins now does not take the state from before the change either.
    await makes(WRITE, 2, async () => change("b.md"));
    await makes(READ, 2);
    expect((await look.read())?.changed).toEqual(["a.md", "b.md"]);
  });

  it("is one for a call that changes something, and that one comes after it", async () => {
    const { look, asked, makes } = desk();
    await makes(WRITE, 1, async () => {
      // Whoever asked at its plan has begun by now, because the count goes up before git starts.
      expect(asked()).toBe(0);
    });
    await look.read();
    expect(asked()).toBe(1);
  });

  it("leaves the question what became of a change to the tools, when they can answer it", async () => {
    const { look, tools } = desk();
    const effect = { effectId: "e-1" } as unknown as Parameters<NonNullable<ToolHost["probe"]>>[0];
    const { signal } = new AbortController();
    // stands in: the answer of the tools to what became of a change. Only that the question reaches them counts here.
    const probe: ToolHost["probe"] = async (asked) => (asked === effect ? "applied" : "unknown");
    // stands in: the same tools, which can answer it now.
    const answering: ToolHost = { ...tools, probe };
    expect(await withLook(look, answering).probe?.(effect, signal)).toBe("applied");
    expect(withLook(look, tools).probe).toBeUndefined();
  });

  it("comes after a call that has changed something and failed", async () => {
    const { look, makes, change } = desk();
    await look.read();
    const fails = makes(WRITE, 1, async () => {
      change("a.md");
      throw new Error("the tool is gone");
    });
    await expect(fails).rejects.toThrow("the tool is gone");
    expect((await look.read())?.changed).toEqual(["a.md"]);
  });
});
