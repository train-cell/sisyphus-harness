/** The question before a program of somebody else starts (plan §8.6), on a real kernel. A whole task with it: `packages/cli/test/external-yes.test.ts`. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Question } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { closeKernelWorlds, kernelWorld } from "../../../tools/test/support/kernel-world.ts";
import { start } from "../../src/external/start.ts";

afterEach(closeKernelWorlds);

describe("the start of a program of somebody else", () => {
  it("is asked of a person and never of a review by a model, and a no starts nothing", async () => {
    const at = await kernelWorld({ "a.txt": "α\n" });
    await at.begin();
    const asked: Question[] = [];
    const begun: string[] = [];
    const wish = {
      ...{ name: "claude", argv: ["/usr/bin/touch", "ran.txt"], wallMs: 10_000 },
      changed: async () => null,
      begins: async () => begun.push("begins"),
    };
    // stands in: the person at the terminal, who says no.
    const ask = async (question: Question) => {
      asked.push(question);
      return { yes: false as const, reason: "όχι τώρα" };
    };
    const { contract, kernel } = at;
    const ended = await start(
      { contract, kernel, approver: { ask } },
      wish,
      AbortSignal.timeout(60_000),
    );
    expect(asked).toMatchObject([{ tool: "claude", answeredBy: "person" }]);
    expect(ended).toEqual({ refused: "it did not start: όχι τώρα" });
    expect(begun).toEqual([]);
    expect(existsSync(join(at.root, "ran.txt"))).toBe(false);
  });
});
