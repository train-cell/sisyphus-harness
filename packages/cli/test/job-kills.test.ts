/**
 * A kill of each program that a job needs, at work: its worker, the kernel, and everything at once as in a power cut (plan §13, H9). Whatever
 * dies, the run ends once and with its reason, nobody works on, and the job runs the next time. A kill is a real SIGKILL of a real process.
 * stands in: the replay server, for a real model, which would cost money.
 */
import type { ContractTypes } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  killKernel,
  type RunningKernel,
  startKernel,
} from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { type DaemonProcess, startDaemon, workersOf } from "./support/daemon-process.ts";
import { Workshop } from "./support/workshop.ts";

type Execution = ContractTypes["CronExecution"];

let shop: Workshop;
let kernel: RunningKernel;
let daemon: DaemonProcess;
let isLetGo: () => void = () => undefined;

beforeAll(async () => {
  shop = await Workshop.open();
  kernel = shop.at.kernel;
});
afterEach(async () => {
  isLetGo();
  await daemon.kill();
  await closeReplays();
});
afterAll(() => shop.close());

const rowsOf = (job_id: string): Promise<Execution[]> =>
  shop.at.system.call("cron.history", { job_id, limit: 10 });

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // intentionally ignored: there is no such program any more, and that is the answer
    return false;
  }
}

/** A job whose model is in the middle of its answer, and the process that works on it. */
async function atWork(name: string) {
  const { promise, resolve } = Promise.withResolvers<void>();
  isLetGo = resolve;
  await shop.scene([says(text("Αυτό δεν θα φτάσει ποτέ."))], { sleep: () => promise });
  daemon = await startDaemon(shop.env);
  const words = ["cron", "task", "every day at 5", "Πες κάτι", "--name", name, "--yes", "--json"];
  const { job_id } = (await shop.cli(words)).json() as { job_id: string };
  expect(await shop.cli(["cron", "run", job_id])).toMatchObject({ exit: 0 });
  const running = async () => {
    const [row] = await rowsOf(job_id);
    if (row === undefined) return null;
    const { runs } = await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 50 });
    const run = runs.find(({ run_id }) => run_id === `run-${row.exec_id}`);
    return run?.state ?? null;
  };
  await expect.poll(running).toBe("running");
  const [worker = 0, ...others] = workersOf(daemon);
  expect(others).toEqual([]);
  expect(worker).toBeGreaterThan(0);
  return { job_id, worker };
}

/** How the run ends when the scheduler has seen its worker die, and when only the kernel can say that nobody works on it. */
const SEEN = { state: "cancelled", state_reason: "system_cancelled" };
const LOST = { state: "failed", state_reason: "crashed" };

/** One execution, ended with its reason and told to the person, and the job is as it was: the next time it runs and has its answer. */
async function endsOnceAndRunsAgain(job_id: string, end: typeof SEEN): Promise<void> {
  await expect.poll(async () => (await rowsOf(job_id))[0]?.status).toBe("failed");
  const [row, ...earlier] = await rowsOf(job_id);
  expect(earlier).toEqual([]);
  expect(row?.summary).toMatchObject({ reason: "worker_ended" });
  const run = await shop.at.system.call("run.get", { run_id: `run-${row?.exec_id}` });
  expect(run).toMatchObject(end);

  isLetGo();
  await shop.modelSays([says(text("Τώρα έγινε."))]);
  expect(await shop.cli(["cron", "run", job_id])).toMatchObject({ exit: 0 });
  await expect
    .poll(async () => {
      const rows = await rowsOf(job_id);
      return rows.map(({ status, summary }) => [status, summary.reason ?? summary.text]);
    })
    .toEqual([
      ["succeeded", "Τώρα έγινε."],
      ["failed", "worker_ended"],
    ]);
  expect(await shop.cli(["cron", "pause", job_id])).toMatchObject({ exit: 0 });
}

describe("a job at work", () => {
  it("whose worker is killed ends with its reason, and the next time it runs", async () => {
    const { job_id, worker } = await atWork("σκοτωμένος εργάτης");
    process.kill(worker, "SIGKILL");
    await endsOnceAndRunsAgain(job_id, SEEN);
  });

  it("whose kernel is killed leaves nobody at work, and the next kernel and the next lasting program end it", async () => {
    const { job_id, worker } = await atWork("σκοτωμένος πυρήνας");
    await killKernel(kernel);
    await expect.poll(() => daemon.child.exitCode).not.toBeNull();
    await expect.poll(() => isAlive(worker)).toBe(false);
    kernel = await startKernel(shop.at.home);
    daemon = await startDaemon(shop.env);
    await endsOnceAndRunsAgain(job_id, LOST);
  });

  it("that loses all of its programs at once, as in a power cut, is ended by the next ones", async () => {
    const { job_id, worker } = await atWork("διακοπή ρεύματος");
    process.kill(worker, "SIGKILL");
    await daemon.kill();
    await killKernel(kernel);
    kernel = await startKernel(shop.at.home);
    daemon = await startDaemon(shop.env);
    await endsOnceAndRunsAgain(job_id, LOST);
  });
});
