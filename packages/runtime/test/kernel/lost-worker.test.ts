/**
 * A worker that dies in the middle of a turn, with the real kernel and a real program (plan H1; left to M1.3 by M1.1):
 * kill -9 of the first worker, a second one takes the run over, the first one is refused if it still lives, and no effect
 * runs twice. The kernel gives a run away 5 seconds after the last sign of life, so these tests take a while.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  killKernel,
  makeHome,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import type { TaskContract } from "../../src/loop/ports.ts";
import { type RunDeps, runTask } from "../../src/loop/run-task.ts";
import { FolderHost } from "../support/folder-host.ts";
import { proxyTo } from "../support/kernel-proxy.ts";
import { type KernelHome, kernelHome, submit, takeOver } from "../support/kernel-run.ts";
import {
  adapterFor,
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../support/replay.ts";
import { allowAll, passes, told } from "../support/task.ts";
import type { WorkerOrder } from "../support/worker-program.ts";

const PROGRAM = fileURLToPath(new URL("../support/worker-program.ts", import.meta.url));
const SLOW = 90_000;

let at: KernelHome;
const programs: ChildProcess[] = [];

beforeAll(async () => {
  at = await kernelHome();
});
// Not after each test: some of these run side by side.
afterAll(async () => {
  for (const program of programs.splice(0)) program.kill("SIGKILL");
  await closeReplays();
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

const edit = (id: string, path: string, value: string) =>
  calls(call(id, "edit"), args({ path, text: value }));

async function until(true_: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 60_000;
  while (!(await true_())) {
    if (Date.now() > end) throw new Error(`never came: ${what}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

async function place() {
  const base = await makeHome();
  const folder = join(base, "work");
  mkdirSync(folder);
  const log = join(base, "log.txt");
  writeFileSync(log, "");
  return { folder, log, lines: () => readFileSync(log, "utf8").split("\n").filter(Boolean) };
}

/** Starts the program and gives it its order. */
function startWorker(order: WorkerOrder): { program: ChildProcess; dead: Promise<unknown> } {
  const program = spawn(process.execPath, [PROGRAM], { stdio: ["pipe", "ignore", "inherit"] });
  programs.push(program);
  const dead = new Promise((done) => program.once("exit", (_code, signal) => done(signal)));
  program.stdin?.end(JSON.stringify(order));
  return { program, dead };
}

/** The second worker, in this process. It gets the turns that the first one has not used up. */
async function goOn(
  contract: TaskContract,
  folder: string,
  log: string,
  turns: unknown[],
  { home, system }: Pick<KernelHome, "home" | "system"> = at,
) {
  const grant = await takeOver(system, contract.run_id);
  const store = await KernelRunStore.connect({ appHome: home, grant });
  const { adapter, server } = await replay("openai", turns);
  const result = await runTask(contract, {
    provider: adapter,
    modelId: "replay-model",
    systemPrompt: "Είσαι βοηθός.",
    host: new FolderHost(folder, log),
    gate: allowAll,
    checks: passes,
    store,
    projectExists: async () => true,
  });
  await store.close();
  return { ...result, server, grant };
}

const effectsOf = async (runId: string) =>
  (await at.system.call("run.review", { run_id: runId })).effects.map((effect) => effect.state);

describe.concurrent("kill -9", () => {
  it.each([
    ["before", 1, "it did not happen"],
    ["after", 1, "it happened"],
  ] as const)(
    "%s the write of a tool: the second worker looks, and never repeats the call",
    async (point, _writes, seen) => {
      const { folder, log, lines } = await place();
      const run = `killed-${point}`;
      const { contract, grant } = await submit(at.system, run);
      const { server } = await replay("openai", [edit("e1", "α.md", "πρώτο")]);
      const { program, dead } = startWorker({
        appHome: at.home,
        grant,
        contract,
        modelUrl: server.url,
        folder,
        log,
        holdAt: point,
      });
      await until(() => lines().includes(`holds ${point}`), "the hold");
      expect(await effectsOf(run)).toEqual(["dispatched"]);
      // As long as it lives, nobody gets its run.
      await expect(at.system.call("run.take_over", { run_id: run })).rejects.toMatchObject({
        code: "ERR_WORKER_ALIVE",
      });
      program.kill("SIGKILL");
      expect(await dead).toBe("SIGKILL");

      const next = [edit("e2", "β.md", "δεύτερο"), says(text("Έτοιμο"))];
      const { receipt, server: second } = await goOn(contract, folder, log, next);
      expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
      const told = second.player.requests[0]?.request.messages.at(-1)?.text;
      expect(told).toContain(`α.md: ${seen}`);
      expect(existsSync(join(folder, "α.md"))).toBe(point === "after");
      const writes = lines().filter((line) => line.startsWith("write"));
      expect(writes.map((line) => line.split(" ")[1])).toEqual(
        point === "after" ? ["α.md", "β.md"] : ["β.md"],
      );
      expect(await effectsOf(run)).toEqual(["reconciled", "confirmed"]);
      // Both workers wrote one conversation.
      const { events } = await at.system.call("run.events", { run_id: run, limit: 500 });
      const entries = events.flatMap((event) => {
        const { entry_id } = event.payload as { entry_id?: string };
        return entry_id === undefined ? [] : [entry_id];
      });
      const branch = await at.system.call("ledger.get_branch", {
        leaf_entry_id: entries.at(-1) ?? "",
      });
      expect(branch.map((entry) => entry.entry_id)).toEqual(entries);
    },
    SLOW,
  );

  it(
    "while the model answers: the second worker asks again, and the half text is taken back",
    async () => {
      const { folder, log } = await place();
      const { contract, grant } = await submit(at.system, "killed-stream");
      const slow = says(text("Μισή απάντ"), text("ηση", 600_000));
      const { server } = await replay("openai", [slow], {}, {});
      const { program, dead } = startWorker({
        appHome: at.home,
        grant,
        contract,
        modelUrl: server.url,
        folder,
        log,
        holdAt: null,
      });
      const events = async () =>
        (await at.system.call("run.events", { run_id: "killed-stream", limit: 500 })).events;
      await until(
        async () => (await events()).some((event) => event.event_type === "token_delta"),
        "the first text",
      );
      program.kill("SIGKILL");
      await dead;
      const { receipt, answer } = await goOn(contract, folder, log, [says(text("Ολόκληρη"))]);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(answer).toBe("Ολόκληρη");
      // Nobody knows what the lost request used.
      expect(receipt.usage.output_tokens).toBeNull();
      const all = await events();
      const resumed = all.find(
        (event) => (event.payload as { phase?: string }).phase === "resumed",
      );
      expect(resumed?.payload).toMatchObject({ drop_text: true });
    },
    SLOW,
  );
});

describe.concurrent("somebody else dies", () => {
  it(
    "a second worker, while it looks: a third one looks, and the change is not made again",
    async () => {
      const { folder, log, lines } = await place();
      const run = "killed-twice";
      const { contract, grant } = await submit(at.system, run);
      const { server } = await replay("openai", [edit("e1", "α.md", "πρώτο")]);
      const order = { appHome: at.home, contract, modelUrl: server.url, folder, log };
      const first = startWorker({ ...order, grant, holdAt: "after" });
      await until(() => lines().includes("holds after"), "the first hold");
      first.program.kill("SIGKILL");
      await first.dead;
      const again = await takeOver(at.system, run);
      expect(again.run.state).toBe("reconciling");
      const second = startWorker({ ...order, grant: again, holdAt: "look" });
      await until(() => lines().includes("holds look"), "the second hold");
      second.program.kill("SIGKILL");
      await second.dead;

      const { receipt, server: third } = await goOn(contract, folder, log, [says(text("Έτοιμο"))]);
      expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
      expect(third.player.requests[0]?.request.messages.at(-1)?.text).toContain(
        "α.md: it happened",
      );
      expect(lines().filter((line) => line.startsWith("write"))).toHaveLength(1);
      expect(await effectsOf(run)).toEqual(["reconciled"]);
    },
    SLOW,
  );

  it(
    "the kernel, while a tool works: a worker of the next kernel looks, and nobody has to help",
    async () => {
      const own = await kernelHome();
      const { folder, log, lines } = await place();
      const { contract, grant } = await submit(own.system, "kernel-killed");
      const { adapter } = await replay("openai", [edit("e1", "α.md", "πρώτο")]);
      const store = await KernelRunStore.connect({ appHome: own.home, grant });
      const host = new FolderHost(folder, log, async (point, signal) => {
        if (point !== "after") return;
        await killKernel(own.kernel);
        await told(signal);
      });
      const first = runTask(contract, {
        provider: adapter,
        modelId: "replay-model",
        systemPrompt: "Είσαι βοηθός.",
        host,
        gate: allowAll,
        checks: passes,
        store,
        projectExists: async () => true,
      });
      await expect(first).rejects.toMatchObject({ code: expect.stringMatching(/^ERR_/) });
      await store.close();
      own.system.close();
      own.owner.close();

      const next = await startKernel(own.home);
      const system = await KernelClient.connect({ appHome: own.home, as: "system" });
      const turns = [says(text("Έτοιμο"))];
      const { receipt, server } = await goOn(contract, folder, log, turns, {
        home: own.home,
        system,
      });
      expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
      expect(server.player.requests[0]?.request.messages.at(-1)?.text).toContain(
        "α.md: it happened",
      );
      expect(lines().filter((line) => line.startsWith("write"))).toHaveLength(1);
      system.close();
      await killKernel(next);
    },
    SLOW,
  );

  it(
    "a worker whose child lives on: the child is no sign of life",
    async () => {
      const { folder, log, lines } = await place();
      const run = "left-child";
      const { contract, grant } = await submit(at.system, run);
      const { server } = await replay("openai", [edit("e1", "α.md", "πρώτο")]);
      const { program, dead } = startWorker({
        appHome: at.home,
        grant,
        contract,
        modelUrl: server.url,
        folder,
        log,
        holdAt: "before",
        leavesChild: true,
      });
      await until(() => lines().includes("holds before"), "the hold");
      const child = Number(
        lines()
          .find((line) => line.startsWith("child"))
          ?.split(" ")[1],
      );
      try {
        program.kill("SIGKILL");
        await dead;
        const died = Date.now();
        const taken = await takeOver(at.system, run);
        expect(taken.run.lease_epoch).toBe(grant.run.lease_epoch + 1);
        expect(Date.now() - died).toBeGreaterThan(3_000);
        // Signal 0 only asks whether it is there. A child that had ended would prove nothing.
        expect(process.kill(child, 0)).toBe(true);
      } finally {
        process.kill(child, "SIGKILL");
      }
    },
    SLOW,
  );
});

describe("a first worker that still lives", () => {
  it(
    "stops before the run is given away, does not do its change, and is refused afterwards",
    async () => {
      const { folder, log, lines } = await place();
      const way = await proxyTo(at.home);
      const { contract, grant } = await submit(at.system, "cut-off");
      const { server } = await replay("openai", [edit("e1", "α.md", "του πρώτου")]);
      const store = await KernelRunStore.connect({ appHome: way.home, grant });
      let stoppedAt = 0;
      const host = new FolderHost(folder, log, async (point, signal) => {
        if (point !== "before") return;
        await way.cut();
        await told(signal);
        stoppedAt = Date.now();
      });
      const deps: RunDeps = {
        provider: adapterFor("openai", server.url),
        modelId: "replay-model",
        systemPrompt: "Είσαι βοηθός.",
        host,
        gate: allowAll,
        checks: passes,
        store,
        projectExists: async () => true,
      };
      const first = runTask(contract, deps).then(
        () => null,
        (error: { code?: string }) => error.code,
      );
      let over = false;
      first.then(() => {
        over = true;
      });
      await until(() => stoppedAt > 0, "the first worker has stopped");
      expect(lines()).toEqual([]);

      const next = [edit("e2", "α.md", "του δεύτερου"), says(text("Έτοιμο"))];
      const { receipt, grant: later } = await goOn(contract, folder, log, next);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(Date.parse(later.run.updated_at)).toBeGreaterThan(stoppedAt);
      expect(later.run.lease_epoch).toBe(grant.run.lease_epoch + 1);

      // It did not wait for the kernel to come back.
      expect(over).toBe(true);
      expect(await first).toMatch(/^ERR_/);
      // It finds its way back to the kernel, and its old lease is worth nothing.
      await way.mend();
      const again = await KernelRunStore.connect({ appHome: way.home, grant });
      const late = { type: "status", payload: { phase: "late" } } as const;
      await expect(again.append(late)).rejects.toMatchObject({ code: "ERR_STALE_LEASE" });
      await again.close();
      expect(lines().map((line) => line.split(" ").slice(0, 2))).toEqual([["write", "α.md"]]);
      expect(readFileSync(join(folder, "α.md"), "utf8")).toBe("του δεύτερου");
      await store.close();
    },
    SLOW,
  );
});
