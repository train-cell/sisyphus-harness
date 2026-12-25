/**
 * A worker that dies in the middle of a turn, with the real kernel, the real tools and a real program (plan H1; left to M1.3 by M1.1):
 * kill -9 of the first worker, a second one takes the run over, the first one is refused if it still lives, and no effect
 * runs twice. The kernel gives a run away 5 seconds after the last sign of life, so these tests take a while.
 */
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KernelClient } from "@harness/protocol";
import { afterAll, describe, expect, it } from "vitest";
import {
  killKernel,
  makeHome,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import { killWorkers, startWorker, type Worker } from "../support/deaths.ts";
import { proxyTo } from "../support/kernel-proxy.ts";
import { kernelHome, submit, takeOver } from "../support/kernel-run.ts";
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
import { closeTasks, Place, payloads, told, until } from "../support/task.ts";
import type { Hold } from "../support/worker-program.ts";

const SLOW = 90_000;

// Not after each test: some of these run side by side.
afterAll(async () => {
  killWorkers();
  await closeReplays();
  await closeTasks();
});

const write = (id: string, path: string, value: string) =>
  calls(call(id, "write"), args({ path, text: value }));
const done = says(text("Έτοιμο"));

/** A run whose worker is a program of its own. `log` has the points at which it stands still. */
async function lone() {
  const { home, grant } = await Place.submit();
  const { root } = grant.run.contract.project;
  const log = `${root}.log`;
  writeFileSync(log, "");
  const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  const { run_id } = grant.run;
  return {
    ...{ home, root, run: run_id, grant, lines },
    /** Starts a worker that holds still at this point, and waits until it is there. */
    async holds(
      point: Hold,
      turns: unknown[],
      more: { by?: typeof grant; leavesChild?: true } = {},
    ) {
      const { by = grant, ...rest } = more;
      const { server } = await replay("openai", turns);
      const worker = startWorker({
        ...{ appHome: home.home, grant: by, dialect: "openai", modelUrl: server.url },
        ...{ extra: "nothing", holdAt: { point, log }, ...rest },
      });
      await until(() => lines().includes(`holds ${point}`), `the hold ${point}`);
      return worker;
    },
    effects: async () => (await home.system.call("run.review", { run_id })).effects,
    async next(turns: unknown[]) {
      const at = await Place.hold(home, await takeOver(home.system, run_id));
      const { adapter, server } = await replay("openai", turns);
      return { ...(await at.run(adapter)), server };
    },
  };
}

async function kill({ program, end }: Worker): Promise<void> {
  program.kill("SIGKILL");
  expect((await end).signal).toBe("SIGKILL");
}

/** Another write of the same words would make another file, or at least another time. */
const fileIs = (path: string) => {
  const { ino, mtimeNs } = statSync(path, { bigint: true });
  return [ino, mtimeNs];
};

describe.concurrent("kill -9", () => {
  it.each([
    ["before", 1, "it did not happen"],
    ["after", 1, "it happened"],
  ] as const)(
    "%s the write of a tool: the second worker looks, and never repeats the call",
    async (point, _writes, seen) => {
      const one = await lone();
      const { home, root, run } = one;
      const worker = await one.holds(point, [write("e1", "α.md", "πρώτο")]);
      expect((await one.effects()).map(({ state }) => state)).toEqual(["dispatched"]);
      // As long as it lives, nobody gets its run.
      await expect(home.system.call("run.take_over", { run_id: run })).rejects.toMatchObject({
        code: "ERR_WORKER_ALIVE",
      });
      await kill(worker);
      const file = join(root, "α.md");
      const before = point === "after" ? fileIs(file) : null;

      const next = await one.next([write("e2", "β.md", "δεύτερο"), done]);
      const { receipt, server, events, effects, at } = next;
      expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
      const said = server.player.requests[0]?.request.messages.at(-1)?.text;
      expect(said).toContain(`α.md: ${seen}`);
      if (before === null) expect(at.text("α.md")).toBeNull();
      else expect(fileIs(file)).toEqual(before);
      expect(at.text("β.md")).toBe("δεύτερο");
      expect(effects.map(({ target, state }) => [target, state])).toEqual([
        ["α.md", "reconciled"],
        ["β.md", "confirmed"],
      ]);
      // Both workers wrote one conversation.
      const entries = events.flatMap(({ payload }) => (payload.entry_id ?? []) as string[]);
      const branch = await home.system.call("ledger.get_branch", {
        leaf_entry_id: entries.at(-1) ?? "",
      });
      expect(branch.map((entry) => entry.entry_id)).toEqual(entries);
    },
    SLOW,
  );

  it(
    "while the model answers: the second worker asks again, and the half text is taken back",
    async () => {
      const { home, grant } = await Place.submit();
      const { run_id } = grant.run;
      const slow = says(text("Μισή απάντ"), text("ηση", 600_000));
      const { server } = await replay("openai", [slow], {}, {});
      const worker = startWorker({
        ...{ appHome: home.home, grant, dialect: "openai", modelUrl: server.url },
        extra: "nothing",
      });
      const types = async () => {
        const { events } = await home.system.call("run.events", { run_id, limit: 500 });
        return events.map((event) => event.event_type);
      };
      let isThere = false;
      while (!isThere) {
        isThere = (await types()).includes("token_delta");
        await new Promise((next) => setTimeout(next, 20));
      }
      await kill(worker);
      const at = await Place.hold(home, await takeOver(home.system, run_id));
      const { adapter } = await replay("openai", [says(text("Ολόκληρη"))]);
      const { receipt, answer, events } = await at.run(adapter);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(answer).toBe("Ολόκληρη");
      // Nobody knows what the lost request used.
      expect(receipt.usage.output_tokens).toBeNull();
      expect(payloads(events, "resumed")).toMatchObject([{ drop_text: true }]);
    },
    SLOW,
  );
});

describe.concurrent("somebody else dies", () => {
  it(
    "a second worker, while it looks: a third one looks, and the change is not made again",
    async () => {
      const one = await lone();
      const turns = [write("e1", "α.md", "πρώτο")];
      await kill(await one.holds("after", turns));
      const before = fileIs(join(one.root, "α.md"));
      const again = await takeOver(one.home.system, one.run);
      expect(again.run.state).toBe("reconciling");
      await kill(await one.holds("look", turns, { by: again }));

      const { receipt, server, effects } = await one.next([done]);
      expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
      const said = server.player.requests[0]?.request.messages.at(-1)?.text;
      expect(said).toContain("α.md: it happened");
      expect(fileIs(join(one.root, "α.md"))).toEqual(before);
      expect(effects.map(({ state }) => state)).toEqual(["reconciled"]);
    },
    SLOW,
  );

  it(
    "the kernel, while a tool works: a worker of the next kernel looks, and nobody has to help",
    async () => {
      const own = await kernelHome();
      const root = join(realpathSync(await makeHome()), "work");
      mkdirSync(root);
      writeFileSync(join(root, "note.md"), "παλιό κείμενο");
      const { grant } = await submit(own.system, "kernel-killed", {
        project: { project_id: "demo", root, display_name: "Δοκιμή" },
      });
      const { adapter } = await replay("openai", [write("e1", "α.md", "πρώτο")]);
      const at = await Place.hold(own, grant);
      at.after.set("write", async (_call, signal) => {
        await killKernel(own.kernel);
        await told(signal);
      });
      await expect(at.run(adapter)).rejects.toMatchObject({ code: expect.stringMatching(/^ERR_/) });
      const before = fileIs(join(root, "α.md"));
      await at.close();
      own.system.close();
      own.owner.close();

      const kernel = await startKernel(own.home);
      const system = await KernelClient.connect({ appHome: own.home, as: "system" });
      const owner = await KernelClient.connect({ appHome: own.home, as: "owner" });
      const next = { home: own.home, system, owner };
      const second = await Place.hold(next, await takeOver(system, "kernel-killed"));
      const { adapter: other, server } = await replay("openai", [done]);
      const { receipt } = await second.run(other);
      expect(receipt).toMatchObject({ terminal_state: "succeeded", outstanding_effects: [] });
      const said = server.player.requests[0]?.request.messages.at(-1)?.text;
      expect(said).toContain("α.md: it happened");
      expect(fileIs(join(root, "α.md"))).toEqual(before);
      await second.close();
      system.close();
      owner.close();
      await killKernel(kernel);
    },
    SLOW,
  );

  it(
    "a worker whose child lives on: the child is no sign of life",
    async () => {
      const one = await lone();
      const worker = await one.holds("before", [write("e1", "α.md", "πρώτο")], {
        leavesChild: true,
      });
      const child = Number(
        one
          .lines()
          .find((line) => line.startsWith("child"))
          ?.split(" ")[1],
      );
      try {
        await kill(worker);
        const died = Date.now();
        const taken = await takeOver(one.home.system, one.run);
        expect(taken.run.lease_epoch).toBe(one.grant.run.lease_epoch + 1);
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
      const { home, grant } = await Place.submit();
      const { run_id } = grant.run;
      const way = await proxyTo(home.home);
      const { server } = await replay("openai", [write("e1", "α.md", "του πρώτου")]);
      const at = await Place.hold({ ...home, home: way.home }, grant);
      let stoppedAt = 0;
      at.before.set("write", async (_call, signal) => {
        await way.cut();
        await told(signal);
        stoppedAt = Date.now();
      });
      const first = at.run(adapterFor("openai", server.url)).then(
        () => null,
        (error: { code?: string }) => error.code,
      );
      let over = false;
      first.then(() => {
        over = true;
      });
      await until(() => stoppedAt > 0, "the first worker has stopped");
      expect(at.text("α.md")).toBeNull();

      const later = await takeOver(home.system, run_id);
      const second = await Place.hold(home, later);
      const { adapter } = await replay("openai", [write("e2", "α.md", "του δεύτερου"), done]);
      const { receipt } = await second.run(adapter);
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
      expect((await second.effects()).filter(({ state }) => state === "confirmed")).toHaveLength(1);
      expect(second.text("α.md")).toBe("του δεύτερου");
    },
    SLOW,
  );
});
