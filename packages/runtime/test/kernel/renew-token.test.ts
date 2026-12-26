/**
 * A run that outlives the token it was given goes on: its worker renews the token in time (plan §7.6, M1.8). The real kernel is a debug
 * build whose clock is moved with `HARNESS_CLOCK`, so a day passes in a moment; the token that the run was given ends after that day.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import { type KernelHome, kernelHome, submit } from "../support/kernel-run.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

let at: KernelHome;
let clock: string;
const stores: KernelRunStore[] = [];

/** Moves the clock of the kernel by this many milliseconds from the time of the machine. */
function moveClock(offsetMs: number): void {
  writeFileSync(clock, String(offsetMs));
}

beforeEach(async () => {
  clock = join(mkdtempSync(join(tmpdir(), "renew-")), "clock");
  moveClock(0);
  vi.stubEnv("HARNESS_CLOCK", clock);
  at = await kernelHome();
});

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  vi.unstubAllEnvs();
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

afterAll(async () => {
  await removeHomes();
});

describe("a run", () => {
  it("renews its token before it expires", async () => {
    const { grant } = await submit(at.system, "run-renew");
    const store = await KernelRunStore.connect({
      appHome: at.home,
      grant,
      renewEveryMs: 200,
    });
    stores.push(store);
    // The first token has half a minute left. The renewals of the next moments give the run a token for a day from now.
    moveClock(DAY_MS - 30_000);
    await sleep(800);
    // The first token has ended by now. The run goes on on a token that was renewed.
    moveClock(DAY_MS + 30_000);
    const opened = await store.open();
    expect(opened.run.run_id).toBe(grant.run.run_id);
  });

  it("without a renewal, the run is refused once its token has ended", async () => {
    const { grant } = await submit(at.system, "run-plain");
    const store = await KernelRunStore.connect({
      appHome: at.home,
      grant,
      renewEveryMs: 0,
    });
    stores.push(store);
    moveClock(DAY_MS + 30_000);
    await expect(store.open()).rejects.toMatchObject({ code: "ERR_UNAUTHENTICATED" });
  });
});
