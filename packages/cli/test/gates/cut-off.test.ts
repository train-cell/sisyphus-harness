/**
 * The kernel is killed at each border of an effect, in a whole run (plan §18 M1, H1, Appendix A "Recovery protocol"): what was finished is
 * still there, and nothing happens twice. The same for the program is in `afterwards.test.ts` and in `packages/tools/test/lost-worker.test.ts`.
 * stands in: the replay server, for a real model, which would cost money and would not say the same twice.
 */
import { existsSync, readFileSync } from "node:fs";
import type { ContractTypes } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  killKernel,
  type RunningKernel,
  removeHomeWithThisProgram,
  startKernel,
  stopKernelAt,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { EXIT } from "../../src/exit.ts";
import { startRun } from "../support/cut-off.ts";
import { flat } from "../support/team.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";

vi.setConfig({ testTimeout: 90_000 });
let shop: Workshop;
let kernel: RunningKernel | null = null;
let guard: ReturnType<typeof removeHomeWithThisProgram>;
beforeAll(async () => {
  shop = await Workshop.open();
  // The program may start a kernel that would go on without it. With this it ends with the test.
  guard = removeHomeWithThisProgram(shop.at.home);
});
afterEach(async () => {
  await closeReplays();
  if (kernel !== null) await killKernel(kernel);
  kernel = null;
});
afterAll(async () => {
  await shop.close();
  guard.stdin?.end();
});

const contentOf = (name: string) =>
  existsSync(shop.inProject(name)) ? readFileSync(shop.inProject(name), "utf8") : null;
const FILES = ["ένα.txt", "count.txt", "τρία.txt"];

/** A run whose kernel dies at this place, and what the project has at that moment. Then there is a new kernel. */
async function dies(fault: string) {
  await stopKernelAt(shop.at.home);
  kernel = await startKernel(shop.at.home, fault);
  const { gone } = startRun(shop, "Κάνε τα τρία", ["-m", "accept-edits"]);
  // It has died by its own signal, so the place was reached.
  expect(await kernel.exited).toBeNull();
  expect(await gone).toBe(EXIT.unavailable);
  const files = FILES.map(contentOf);
  await stopKernelAt(shop.at.home);
  kernel = await startKernel(shop.at.home);
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const run_id = runs[0]?.run_id ?? "";
  const { effects } = await shop.at.system.call("run.review", { run_id });
  const known = effects.map(({ kind, state }) => `${kind} ${state}`);
  return { files, run_id, known };
}

describe("a kernel that dies", () => {
  it("before a file is written: the model hears that it is not there, and nothing else is done again", async () => {
    const server = await shop.scene([
      writes("ένα.txt", "1\n", "c1"),
      writes("ένα.txt", "1\n", "c2"),
      bash("echo μία >> count.txt", "c3"),
      writes("τρία.txt", "3\n", "c4"),
      says(text("Έτοιμο.")),
    ]);
    const { files, run_id, known } = await dies("kernel.effect.after_dispatch:1");
    expect(files).toEqual([null, null, null]);
    expect(known).toEqual(["file_write unknown"]);
    const on = await shop.cli(["resume", run_id, "--json"]);
    expect(on.exit, flat(on)).toBe(0);
    expect(JSON.stringify(server.player.requests[1])).toContain("ένα.txt: it did not happen");
    expect(FILES.map(contentOf)).toEqual(["1\n", "μία\n", "3\n"]);
    expect(server.player.requests).toHaveLength(5);
  });

  it.each([
    ["when a command is only asked for", "kernel.sandbox.after_intent:1", null],
    ["when the effect of a command is written down", "kernel.sandbox.after_effect:1", null],
    ["right before a command begins", "kernel.sandbox.after_dispatch:1", null],
    ["when a command has ended and nobody knows it", "kernel.sandbox.after_run:1", "μία\n"],
  ])(
    "%s: the finished file stays, and the command is named and never begins again",
    async (_when, fault, count) => {
      const server = await shop.scene([
        writes("ένα.txt", "1\n", "c1"),
        bash("echo μία >> count.txt", "c2"),
        writes("τρία.txt", "3\n", "c3"),
        says(text("Έτοιμο.")),
      ]);
      const { files, run_id, known } = await dies(fault);
      expect(files).toEqual(["1\n", count, null]);
      expect([known[0], ...new Set(known.slice(1).map((one) => one.split(" ")[1]))]).toEqual([
        "file_write confirmed",
        "unknown",
      ]);
      const on = await shop.cli(["resume", run_id, "--json"]);
      const { outstanding_effects } = on.json() as ContractTypes["ResultReceipt"];
      expect([on.exit, outstanding_effects.length > 0]).toEqual([EXIT.reconcile, true]);
      expect(FILES.map(contentOf)).toEqual(["1\n", count, null]);
      expect(server.player.requests).toHaveLength(2);
      // It has ended, and a word more does not begin it again.
      const again = await shop.cli(["resume", run_id]);
      expect([again.exit, FILES.map(contentOf)]).toEqual([
        EXIT.invalidRequest,
        ["1\n", count, null],
      ]);
    },
  );
});
