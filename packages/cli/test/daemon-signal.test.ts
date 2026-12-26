/**
 * How the lasting program ends when the system or the person asks it to (coordinator, M6.5 §13). A Ctrl-C, a SIGTERM (a restart) or a SIGHUP
 * (a terminal that is closed) ends `daemon serve` at once, also in the pause between two looks, with the code of an interrupted command
 * (130), and the lease is free afterwards. A stop and a signal at the same moment end it once. Real programs in temporary homes: the
 * program is the one that this test starts, and only that one gets a signal. Stands in: nothing.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { openSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { PROGRAM } from "../src/daemon/spawn.ts";
import { readState } from "../src/daemon/state.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";
import { cli } from "./support/terminal.ts";

/** Ctrl-C, SIGTERM and SIGHUP each end it; the homes of the tests are kept apart, so that no state of one is read by another. */
const homes: KernelHome[] = [];

const within = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`still not: ${what}`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until(condition: () => boolean, what: string, withinMs = 30_000): Promise<void> {
  for (const deadline = Date.now() + withinMs; !condition(); ) {
    if (Date.now() > deadline) throw new Error(`still not: ${what}`);
    await sleep(50);
  }
}

/** A `daemon serve` in the foreground of this test, with a look that is a minute away: the signal comes in the pause. */
async function serveOf(home: KernelHome): Promise<{
  child: ChildProcess;
  exited: Promise<{ code: number | null; signal: string | null }>;
}> {
  const child = spawn(
    process.execPath,
    [PROGRAM, "daemon", "serve", "--look-ms", "60000", "--project", home.home],
    {
      env: { APP_HOME: home.home, HARNESS_KERNEL_BIN: kernelBinary() },
      stdio: ["ignore", openSync(join(home.home, "serve-signal.log"), "w"), "inherit"],
    },
  );
  const exited = new Promise<{ code: number | null; signal: string | null }>((done) =>
    child.once("exit", (code, signal) => done({ code, signal })),
  );
  await until(() => readState(home.home)?.pid === child.pid, "the program has written its state");
  return { child, exited };
}

const envOf = (home: KernelHome) => ({ APP_HOME: home.home, HARNESS_KERNEL_BIN: kernelBinary() });

async function freshHome(): Promise<KernelHome> {
  const home = await kernelHome();
  homes.push(home);
  return home;
}

/** The program that the test started is ended with SIGKILL if a failing test leaves it there: nothing else is signalled. */
async function endOwn(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

afterAll(async () => {
  for (const home of homes) {
    home.system.close();
    home.owner.close();
    await programEnded(home.home);
    await killKernel(home.kernel);
    removeOwnHome(home.home);
  }
});

describe("a signal that asks the lasting program to end", () => {
  for (const [signal, what] of [
    ["SIGTERM", "a restart of the system"],
    ["SIGINT", "a Ctrl-C of the person"],
    ["SIGHUP", "a terminal that is closed"],
  ] as const) {
    it(`ends daemon serve at once, in its pause, with the code of an interrupted command, on ${signal} (${what})`, async () => {
      const home = await freshHome();
      const { child, exited } = await serveOf(home);
      try {
        child.kill(signal);
        const end = await within(exited, 8_000, `daemon serve ends on ${signal}`);
        expect(end).toEqual({ code: 130, signal: null });
        // The lease is free: a status finds no program of this home.
        const status = await cli(["daemon", "status", "--json"], { env: envOf(home) });
        expect(status.exit).toBe(0);
        expect((status.json() as { running: boolean }).running).toBe(false);
      } finally {
        await endOwn(child);
      }
    }, 60_000);
  }

  it("a stop and a signal at the same moment end the program once, and the stop says so", async () => {
    const home = await freshHome();
    const { child, exited } = await serveOf(home);
    try {
      const stopping = cli(["daemon", "stop"], { env: envOf(home) });
      child.kill("SIGTERM");
      const end = await within(exited, 8_000, "daemon serve ends once");
      expect(end).toEqual({ code: 130, signal: null });
      const stop = await within(stopping, 30_000, "daemon stop returns");
      expect(stop.exit).toBe(0);
      const status = await cli(["daemon", "status", "--json"], { env: envOf(home) });
      expect((status.json() as { running: boolean }).running).toBe(false);
    } finally {
      await endOwn(child);
    }
  }, 60_000);
});
