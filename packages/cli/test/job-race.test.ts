/**
 * Two workers of one execution (M6.5 part O, point 2), over the real kernel and real processes. The lasting program is killed after it has
 * started its worker and before that worker has its run. The next one finds no run and starts a second worker. Only one of the two gets the
 * run. The other is told so and ends, and the run of the first one goes on to its end.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { jobFolders } from "../src/daemon/jobs.ts";
import { type DaemonProcess, startDaemon } from "./support/daemon-process.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
let daemon: DaemonProcess | undefined;
/** Workers that a test has stopped in their way. They go on before the test ends, so none is left behind. */
const held = new Set<number>();

beforeEach(async () => {
  shop = await Workshop.open();
});

afterEach(async () => {
  for (const pid of held) goOn(pid);
  await daemon?.kill();
  daemon = undefined;
  await shop.close();
});

/** The worker programs that this lasting program has started and that are still there. */
function workersOf({ child }: DaemonProcess): number[] {
  const table = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
  return table.split("\n").flatMap((line) => {
    const [, pid, ppid, command = ""] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    return Number(ppid) === child.pid && command.includes("daemon worker") ? [Number(pid)] : [];
  });
}

/** Stops the worker of this program as soon as it is there. It has done nothing then: Node.js needs longer than that to load it. */
async function holdWorkerOf(program: DaemonProcess): Promise<number> {
  for (;;) {
    const [pid] = workersOf(program);
    if (pid !== undefined) {
      process.kill(pid, "SIGSTOP");
      held.add(pid);
      const { runs } = await shop.at.system.call("run.list", { limit: 10 });
      expect(runs, "the worker was stopped too late").toEqual([]);
      return pid;
    }
    if (program.child.exitCode !== null) throw new Error(`it ended: ${program.log()}`);
    await new Promise((done) => setTimeout(done, 5));
  }
}

function goOn(pid: number): void {
  held.delete(pid);
  try {
    process.kill(pid, "SIGCONT");
  } catch {
    // intentionally ignored: it has ended already
    return;
  }
}

const runs = async () =>
  (await shop.at.system.call("run.list", { origin_id: "cron_run", limit: 10 })).runs;

async function endOf(job_id: string) {
  for (;;) {
    const [row] = await shop.at.system.call("cron.history", { job_id, limit: 1 });
    if (row !== undefined && row.status !== "running") return row;
    if (daemon?.child.exitCode !== null) throw new Error(`the program ended: ${daemon?.log()}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

describe("a lasting program that dies before its worker has the run", () => {
  it("the second worker is refused and ends, and the run of the first one comes to its end with its changes", async () => {
    let answers = 0;
    const { promise: mayAnswer, resolve: letAnswer } = Promise.withResolvers<void>();
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Το έκανε ο πρώτος.", 1_000))], {
      sleep: () => {
        answers += 1;
        return mayAnswer;
      },
    });
    const words = ["cron", "task", "every day at 5", "Γράψε το b.txt", "--mode", "worktree"];
    const said = await shop.cli([...words, "--yes", "--json"]);
    const { job_id } = said.json() as { job_id: string };
    daemon = await startDaemon(shop.env);
    await shop.cli(["cron", "run", job_id]);
    const first = await holdWorkerOf(daemon);
    await daemon.kill();

    daemon = await startDaemon(shop.env);
    const second = await holdWorkerOf(daemon);
    expect(second).not.toBe(first);
    goOn(first);
    // The first one has the run now, and its model has begun to answer.
    await expect.poll(() => answers).toBe(1);
    goOn(second);
    const program = daemon;
    await expect.poll(() => workersOf(program)).toEqual([]);
    const [run] = await runs();
    expect(await runs()).toHaveLength(1);
    expect(run?.state).toBe("running");
    letAnswer();

    const row = await endOf(job_id);
    expect(row).toMatchObject({ status: "succeeded", summary: { changes: { files: 1 } } });
    expect(row.summary.text).toContain("Το έκανε ο πρώτος.");
    expect((await runs()).map(({ state }) => state)).toEqual(["succeeded"]);
    // Neither copy is left: the one of the run was read out, and the other one had no work.
    expect(shop.git("worktree", "list").trim().split("\n")).toHaveLength(1);
    const folder = jobFolders(shop.at.home);
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
  });

  it("the second worker may be the faster one: then the first is refused, and nothing of its copy is taken for work", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Το έκανε ο δεύτερος."))]);
    const words = ["cron", "task", "every day at 5", "Γράψε το b.txt", "--mode", "worktree"];
    const said = await shop.cli([...words, "--yes", "--json"]);
    const { job_id } = said.json() as { job_id: string };
    daemon = await startDaemon(shop.env);
    await shop.cli(["cron", "run", job_id]);
    const first = await holdWorkerOf(daemon);
    await daemon.kill();
    daemon = await startDaemon(shop.env);

    const row = await endOf(job_id);
    expect(row).toMatchObject({ status: "succeeded", summary: { changes: { files: 1 } } });
    goOn(first);
    await expect
      .poll(() => execFileSync("ps", ["-axo", "pid="], { encoding: "utf8" }).split(/\s+/))
      .not.toContain(String(first));
    expect((await runs()).map(({ state }) => state)).toEqual(["succeeded"]);
  });
});
