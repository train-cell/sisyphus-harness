/**
 * The lasting program over the real kernel and real processes (plan §6.1 line 253, M6.5 function 6): `daemon start` leaves one program
 * in the background for the home, and it holds a lease of the kernel, not a file. `status` says whether it runs, `stop` ends it, and a
 * SIGKILL of the program leaves nothing held, so the next start works. Nothing here starts a run: the scheduler waits for its worker.
 */
import { spawn } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { PROGRAM } from "../src/daemon/spawn.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";
import { cli } from "./support/terminal.ts";

let at: KernelHome;
let env: Record<string, string>;
const greek = { LANG: "el_GR.UTF-8" };
const run = (words: string[], more: { env?: Record<string, string> } = {}) =>
  cli(words, { env: { ...env, ...more.env } });
const both = (said: { out: string; err: string }) => `${said.out}${said.err}`;

/** Waits until a condition holds, for a program that needs a look or two to change. */
async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
  for (const deadline = Date.now() + 20_000; !(await condition()); ) {
    if (Date.now() > deadline) throw new Error(`still not: ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const statusOf = async () =>
  (await run(["daemon", "status", "--json"])).json() as {
    running: boolean;
    pid: number | null;
    last_look_at: string | null;
    last_away: { kind: string; ms: number } | null;
  };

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

describe("the lasting program", () => {
  it("starts one program for the home, and a second start is refused, in Greek and in English", async () => {
    const started = await run(["daemon", "start", "--json"]);
    expect({ exit: started.exit, json: started.json() }).toMatchObject({
      exit: 0,
      json: { state: "started", running: true, pid: expect.any(Number) },
    });

    const again = await run(["daemon", "start"], { env: greek });
    expect(again.exit).toBe(1);
    expect(both(again)).toContain("ήδη τρέχει");

    const againInEnglish = await run(["daemon", "start"]);
    expect(againInEnglish.exit).toBe(1);
    expect(both(againInEnglish)).toContain("already runs");
  });

  it("status says that it runs and when it looked last, and stop ends it, so status says it does not run", async () => {
    const status = await statusOf();
    expect(status).toMatchObject({ running: true, pid: expect.any(Number) });
    expect(status.last_look_at).toEqual(expect.any(String));

    expect(both(await run(["daemon", "status"], { env: greek }))).toContain("Τρέχει: ναι");

    expect(await run(["daemon", "stop"])).toMatchObject({ exit: 0 });
    await until(async () => !(await statusOf()).running, "the program has ended");
    expect(both(await run(["daemon", "status"]))).toContain("running: no");

    const stoppedAgain = await run(["daemon", "stop"], { env: greek });
    expect(stoppedAgain.exit).toBe(0);
    expect(both(stoppedAgain)).toContain("δεν τρέχει");
  });

  it("a program that is stopped for longer than its limit is seen as away when it goes on, by the running time that went by", async () => {
    await run(["daemon", "stop"]);
    // The program is ours: this test starts it with a short look and a short limit, and stops it itself at the end.
    const child = spawn(
      process.execPath,
      [PROGRAM, "daemon", "serve", "--look-ms", "200", "--late-ms", "1000"],
      { env, stdio: ["ignore", openSync(join(at.home, "serve-test.log"), "w"), "inherit"] },
    );
    try {
      await until(
        async () => (await statusOf()).running,
        `the test program holds the home (its output: ${readFileSync(join(at.home, "serve-test.log"), "utf8")})`,
      );
      process.kill(child.pid as number, "SIGSTOP");
      await new Promise((done) => setTimeout(done, 3_000));
      process.kill(child.pid as number, "SIGCONT");
      await until(async () => (await statusOf()).last_away !== null, "the program saw the stop");
      const away = (await statusOf()).last_away;
      expect(away).toMatchObject({ kind: "sleep" });
      expect(away?.ms).toBeGreaterThanOrEqual(2_500);
    } finally {
      await run(["daemon", "stop"]);
      child.kill("SIGKILL");
    }
  });

  it("a SIGKILL of the program leaves nothing held: the next start works, with a new program", async () => {
    const first = (await run(["daemon", "start", "--json"])).json() as { pid: number };
    expect(await statusOf()).toMatchObject({ running: true, pid: first.pid });

    process.kill(first.pid, "SIGKILL");
    await until(async () => !(await statusOf()).running, "the killed program no longer holds");

    const next = await run(["daemon", "start", "--json"]);
    expect({ exit: next.exit, json: next.json() }).toMatchObject({
      exit: 0,
      json: { state: "started", running: true },
    });
    expect((next.json() as { pid: number }).pid).not.toBe(first.pid);
  });
});
