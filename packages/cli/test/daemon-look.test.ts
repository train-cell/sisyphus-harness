/**
 * A look at the lasting program must never take the program's place (plan §6.1 line 253, M6.5 part H point 2). A look holds the home's
 * lease for a moment, so a second look on another connection must not read that moment as a running program. Also: a refusal of a second
 * `daemon serve` has its own exit code, and a child that crashes with code 1 is a failed start, not "already running". Real kernel, real
 * processes; the first look is paused while it holds the lease, as a slow look would be.
 */
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { HOME_LOCK, isHeld } from "../src/daemon/lock.ts";
import { startOutcome } from "../src/daemon/spawn.ts";
import { EXIT } from "../src/exit.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";
import { cli } from "./support/terminal.ts";

let at: KernelHome;
let env: Record<string, string>;
const run = (words: string[], more: Record<string, string> = {}) =>
  cli(words, { env: { ...env, ...more } });

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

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
  it("does not read another look's moment as a running program: two looks at once both say that nothing runs", async () => {
    const first = await KernelClient.connect({ appHome: at.home, as: "system" });
    const second = await KernelClient.connect({ appHome: at.home, as: "system" });
    let holding!: () => void;
    const holds = new Promise<void>((done) => {
      holding = done;
    });
    let letGo!: () => void;
    const gate = new Promise<void>((done) => {
      letGo = done;
    });
    // The first look is paused once it holds the home's lease, as a slow look would be.
    // stands in: the kernel client of the first look, whose call is paused once it holds the home lock; every other call goes to the real client.
    const paused = {
      async call(method: string, params: unknown) {
        const answer = await first.call(method as never, params as never);
        const locks = (params as { locks?: { name: string }[] }).locks ?? [];
        if (method === "guards.acquire_lock" && locks.some(({ name }) => name === HOME_LOCK)) {
          holding();
          await gate;
        }
        return answer;
      },
    } as unknown as KernelClient;

    const firstLook = isHeld(paused, HOME_LOCK);
    await holds;
    const secondLook = isHeld(second, HOME_LOCK);
    await Promise.race([secondLook, sleep(400)]);
    letGo();
    const answers = await Promise.all([firstLook, secondLook]);
    expect(answers).toEqual([false, false]);
    expect(await isHeld(second, HOME_LOCK)).toBe(false);
    first.close();
    second.close();
  });

  it("still sees a real holder while another look is in the middle of its own look", async () => {
    const started = await run(["daemon", "start", "--json"]);
    expect(started.exit).toBe(EXIT.success);
    // Two looks at once, each on its own connection: the kernel takes locks only in order, so one connection cannot take two.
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
