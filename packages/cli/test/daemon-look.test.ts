/**
 * A look at the lasting program must never take the program's place (plan §6.1 line 253, M6.5 part H point 2): it asks the kernel who holds the
 * home, and takes nothing. Also: a refusal of a second `daemon serve` has its own exit code, and a child that crashes with code 1 is a failed
 * start, not "already running". Real kernel, real processes.
 */
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { freeLock, HOME_LOCK, holderOf, isHeld, takeLock } from "../src/daemon/lock.ts";
import { startOutcome } from "../src/daemon/spawn.ts";
import { EXIT } from "../src/exit.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";
import { cli } from "./support/terminal.ts";

let at: KernelHome;
let env: Record<string, string>;
const run = (words: string[], more: Record<string, string> = {}) =>
  cli(words, { env: { ...env, ...more } });

beforeAll(async () => {
  at = await kernelHome();
  env = { APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary() };
});

afterAll(async () => {
  await run(["daemon", "stop"]);
  await programEnded(at.home);
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  removeOwnHome(at.home);
});

describe("a look at the lasting program", () => {
  it("takes nothing: a program can take the home while others look at it all the time, and each look is right", async () => {
    const [first, second, program] = [
      await KernelClient.connect({ appHome: at.home, as: "system" }),
      await KernelClient.connect({ appHome: at.home, as: "system" }),
      await KernelClient.connect({ appHome: at.home, as: "system" }),
    ];
    let isLooking = true;
    const looks = [first, second].map(async (connection) => {
      let count = 0;
      for (; isLooking; count += 1) await isHeld(connection, HOME_LOCK);
      return count;
    });
    // The program does not wait for the home, so one look that held it for a moment would be enough to refuse it.
    for (let time = 0; time < 50; time += 1) {
      expect(await holderOf(program, HOME_LOCK)).toBeNull();
      expect(await takeLock(program, HOME_LOCK, "daemon")).toBe(true);
      expect(await holderOf(first, HOME_LOCK)).toMatchObject({
        owner: "daemon",
        since_utc: expect.any(String),
      });
      await freeLock(program, HOME_LOCK, "daemon");
    }
    isLooking = false;
    for (const count of await Promise.all(looks)) expect(count).toBeGreaterThan(10);
    for (const connection of [first, second, program]) connection.close();
  });

  it("still sees a real holder while another look is in the middle of its own look", async () => {
    const started = await run(["daemon", "start", "--json"]);
    expect(started.exit).toBe(EXIT.success);
    const [one, two] = [
      await KernelClient.connect({ appHome: at.home, as: "system" }),
      await KernelClient.connect({ appHome: at.home, as: "system" }),
    ];
    const looks = await Promise.all([isHeld(one, HOME_LOCK), isHeld(two, HOME_LOCK)]);
    expect(looks).toEqual([true, true]);
    one.close();
    two.close();
    await run(["daemon", "stop"]);
  });

  it("refuses a second program of the home with its own exit code, which a crash cannot have", async () => {
    // A program holds the home first; the second one must be refused at once, not run its loop.
    expect((await run(["daemon", "start", "--json"])).exit).toBe(EXIT.success);
    const refused = await run(["daemon", "serve"]);
    expect(refused.exit).toBe(EXIT.denied);
    expect(refused.exit).not.toBe(EXIT.failedCheck);
    await run(["daemon", "stop"]);
  });

  it("reads a child that exits with any code but the refusal as a failed start, not as a program that already runs", () => {
    // A crash of the child ends with code 1, as a refusal did before: only the refusal's own code says "already runs". (A real crash cannot
    // be made here: the environment of the child is the named one of point 2d, which has no way to make it crash on purpose.)
    expect(startOutcome(EXIT.denied)).toBe("refused");
    expect(startOutcome(1)).toBe("failed");
    expect(startOutcome(EXIT.unavailable)).toBe("failed");
    expect(startOutcome(null)).toBeNull();
  });
});
