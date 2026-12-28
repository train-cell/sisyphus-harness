/**
 * How the lasting program ends when the system or the person asks it to (coordinator, M6.5 §13). A Ctrl-C or a SIGTERM (a restart) ends
 * `daemon serve` at once, also in the pause between two looks, with the code of an interrupted command (130), and the lease is free
 * afterwards. A SIGHUP (a terminal that is closed) ends it the way the system ends a program without a handler for it. `nohup` does not
 * change that: Node resets an ignored SIGHUP when it starts, so a `nohup` program ends the same way. A channel program that the lasting
 * program started is gone after any of them. A stop and a signal at the same moment end the program once. Real programs in temporary homes:
 * each signal goes to the pid of a program that this test started, never to a process group, and every program and kernel of the file is
 * ended in the teardown even when a test fails. Stands in: nothing.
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

/** Every home of this file: each is closed and removed in the teardown. */
const homes: KernelHome[] = [];
/** Every `daemon serve` of this file, registered as soon as it is spawned, so that the teardown ends it even if a test fails before it returns. */
const started: ChildProcess[] = [];

interface Ended {
  readonly code: number | null;
  readonly signal: string | null;
}

/** Rejects with `still not: <what>` when the promise has not settled in time; the timer does not keep the test alive. */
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

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // intentionally ignored: process.kill with signal 0 throws when no process has that pid, which is the answer "not alive".
    return false;
  }
};

/** The environment of the channel tests: the same keys as `daemon-channel.test.ts`. */
const envOf = (home: KernelHome): Record<string, string> => ({
  APP_HOME: home.home,
  HARNESS_KERNEL_BIN: kernelBinary(),
  APP_GATEWAY_MODE: "mock",
});

/** A `daemon serve` of this test, with a look a minute away unless asked otherwise, so that a signal comes in the pause. */
async function serveOf(
  home: KernelHome,
  options: { lookMs?: number; channel?: boolean } = {},
): Promise<{ child: ChildProcess; exited: Promise<Ended> }> {
  // The switch is on before the program starts, so that its first look starts the channel program.
  if (options.channel === true) {
    const set = await within(
      cli(["flags", "set", "gateway.whatsapp", "on"], { env: envOf(home) }),
      30_000,
      "the switch is set",
    );
    expect(set.exit).toBe(0);
  }
  const words = [
    PROGRAM,
    "daemon",
    "serve",
    "--look-ms",
    String(options.lookMs ?? 60_000),
    "--project",
    home.home,
  ];
  const stdio: ["ignore", number, "inherit"] = [
    "ignore",
    openSync(join(home.home, "serve-signal.log"), "w"),
    "inherit",
  ];
  const child = spawn(process.execPath, words, { env: envOf(home), stdio });
  started.push(child);
  const exited = new Promise<Ended>((done) =>
    child.once("exit", (code, signal) => done({ code, signal })),
  );
  await until(() => readState(home.home)?.pid === child.pid, "the program has written its state");
  if (options.channel === true) {
    await until(
      () => (readState(home.home)?.channels?.whatsapp?.pid ?? null) !== null,
      "the channel program is running",
    );
  }
  return { child, exited };
}

async function freshHome(): Promise<KernelHome> {
  const home = await kernelHome();
  homes.push(home);
  return home;
}

/** Ends the program of one test with SIGKILL, by its own pid, when the test has not ended it. */
function endOwn(child: ChildProcess): void {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

afterAll(async () => {
  // First the programs that this file started, each by its own pid; then every home, whatever the outcome for the others.
  for (const child of started) endOwn(child);
  const problems: string[] = [];
  for (const home of homes) {
    try {
      await programEnded(home.home, 10_000);
    } catch (error) {
      problems.push(String(error));
    }
    home.system.close();
    home.owner.close();
    await killKernel(home.kernel);
    removeOwnHome(home.home);
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
}, 90_000);

describe("a signal that asks the lasting program to end", () => {
  const cases: ReadonlyArray<readonly [NodeJS.Signals, string, Ended]> = [
    ["SIGTERM", "a restart of the system", { code: 130, signal: null }],
    ["SIGINT", "a Ctrl-C of the person", { code: 130, signal: null }],
    // A program without a handler for SIGHUP ends by the signal, as the system ends it when a terminal is closed.
    ["SIGHUP", "a terminal that is closed", { code: null, signal: "SIGHUP" }],
  ];
  for (const [signal, what, expected] of cases) {
    it(`ends daemon serve at once, in its pause, on ${signal} (${what}), and the lease and the channel program are gone`, async () => {
      const home = await freshHome();
      const { child, exited } = await serveOf(home, { channel: true });
      try {
        const channelPid = readState(home.home)?.channels?.whatsapp?.pid;
        expect(typeof channelPid).toBe("number");
        child.kill(signal);
        const end = await within(exited, 15_000, `daemon serve ends on ${signal}`);
        expect(end).toEqual(expected);
        // The channel program that it started is gone too: it ends when its input pipe closes, or with the program that started it.
        await until(() => !alive(channelPid as number), "the channel program is gone", 15_000);
        // The lease is free: a status finds no program of this home.
        const status = await within(
          cli(["daemon", "status", "--json"], { env: envOf(home) }),
          30_000,
          "daemon status answers",
        );
        expect(status.exit).toBe(0);
        expect((status.json() as { running: boolean }).running).toBe(false);
      } finally {
        endOwn(child);
      }
    }, 60_000);
  }

  it("a stop and a signal at the same moment end the program once, and the stop says so", async () => {
    const home = await freshHome();
    const { child, exited } = await serveOf(home);
    try {
      const stopping = cli(["daemon", "stop"], { env: envOf(home) });
      child.kill("SIGTERM");
      const end = await within(exited, 15_000, "daemon serve ends once");
      expect(end).toEqual({ code: 130, signal: null });
      const stop = await within(stopping, 30_000, "daemon stop returns");
      expect(stop.exit).toBe(0);
      const status = await within(
        cli(["daemon", "status", "--json"], { env: envOf(home) }),
        30_000,
        "daemon status answers",
      );
      expect((status.json() as { running: boolean }).running).toBe(false);
    } finally {
      endOwn(child);
    }
  }, 60_000);
});
