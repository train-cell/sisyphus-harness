/**
 * `resume` waits some seconds, because the kernel cannot know sooner whether a program was killed (plan H1). Much can happen in them: another
 * terminal goes on with the run, its own program asks a question or writes, and the person changes their mind.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { KernelClient } from "@harness/protocol";
import { type JsonRecord, KernelRunStore } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { whenGone } from "../src/work/again.ts";
import { submit } from "../src/work/begin.ts";
import { startRun } from "./support/cut-off.ts";
import { PROGRAM } from "./support/gateway-process.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  vi.useRealTimers();
  await closeReplays();
});
afterAll(() => shop.close());

/** The real program in a terminal of its own, with what it has said at its end. */
async function terminal(words: readonly string[]): Promise<{ exit: number; err: string }> {
  const { PATH = "", TMPDIR = "" } = process.env;
  const env = { PATH, TMPDIR, ...shop.env };
  const child = spawn(process.execPath, [PROGRAM, ...words], {
    ...{ env, cwd: shop.root },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.setEncoding("utf8").on("data", (piece: string) => {
    err += piece;
  });
  const [exit] = await once(child, "close");
  return { exit, err };
}

/** The run with this goal, once a program works on it. */
async function atWork(goal: string): Promise<string> {
  for (const until = Date.now() + 60_000; ; ) {
    const { runs } = await shop.at.system.call("run.list", { open: true, limit: 500 });
    const run = runs.find((one) => one.goal === goal && one.state === "running");
    if (run !== undefined) return run.run_id;
    if (Date.now() > until) throw new Error("the run has not begun to work");
    await new Promise((done) => setTimeout(done, 25));
  }
}

describe("resume, while it waits", () => {
  it("in two terminals at once: one goes on, and the other hears how the run stands", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Συνέχισα."))]);
    const { child, gone } = startRun(shop, "Φτιάξε το x");
    await shop.questionCode();
    child.kill("SIGKILL");
    await gone;
    const both = await Promise.all([terminal(["resume", "last"]), terminal(["resume", "last"])]);
    const [first, second] = both.sort((a, b) => a.exit - b.exit);
    expect([first?.exit, second?.exit], second?.err).toEqual([0, 2]);
    expect(second?.err).toMatch(
      /this run has ended \(succeeded\)|somebody works on this run already/,
    );
    expect(server.player.requests).toHaveLength(2);
  });

  it("of a run that comes to its end meanwhile: it says that, and how the conversation goes on", async () => {
    const thought = Promise.withResolvers<void>();
    await shop.scene([says(text("Τέλος.", 1))], { sleep: () => thought.promise });
    const { child, gone } = startRun(shop, "Σκέψου και πες το");
    try {
      const run_id = await atWork("Σκέψου και πες το");
      const asking = shop.cli(["resume", run_id, "--json"]);
      await new Promise((done) => setTimeout(done, 1_500));
      thought.resolve();
      const said = await asking;
      const ended = expect.stringContaining("this run has ended (succeeded). To go on with");
      expect([said.exit, said.err]).toEqual([2, ended]);
      // One value for a program, and the words for a person beside it.
      expect(said.json()).toEqual({ error: { code: "ERR_USAGE", message: ended, exit_code: 2 } });
    } finally {
      thought.resolve();
      child.kill("SIGKILL");
      await gone;
    }
  });

  it("goes on with what the program wrote before it was gone, and not with what stood there at the first look", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    expect((await shop.cli(["run", "Πρώτο;", "--all-off"])).exit).toBe(0);
    const { system } = shop.at;
    const [{ run_id: before } = { run_id: "" }] = (await system.call("run.list", { limit: 1 }))
      .runs;
    const { contract } = await system.call("run.get", { run_id: before });
    const { items } = await system.call("route.list", { run_id: before });
    const { events } = await system.call("run.events", { run_id: before, after_seq: 0, limit: 20 });
    const setup = events.find(({ payload }) => (payload as { phase?: string }).phase === "setup");
    const [first] = items;
    if (first === undefined || setup === undefined) throw new Error("the first run has no setup");
    const { actual: _, ...decision } = first.decision;
    const run_id = "run-that-is-just-beginning";
    // A program that has asked for the run and has not written yet how it was begun.
    const program = await KernelClient.connect({ appHome: shop.at.home, as: "system" });
    const contractNow = { ...contract, run_id, goal: "Δεύτερο;" };
    const grant = await submit(program, contractNow, { ...decision, run_id });
    const store = await KernelRunStore.connect({ appHome: shop.at.home, grant });
    const asking = shop.cli(["resume", run_id]);
    await new Promise((done) => setTimeout(done, 1_500));
    await store.append({ type: "status", payload: setup.payload as JsonRecord });
    await store.close();
    program.close();
    const said = await asking;
    expect([said.exit, said.err]).toEqual([0, expect.not.stringContaining("nothing says with")]);
    const told = (await shop.cli(["inspect", run_id, "--json"])).json();
    expect(JSON.stringify(told)).toContain('"all_off":true');
  });

  it("ends at once with Ctrl-C, and the run stays as it was", async () => {
    await shop.scene([bash("touch x"), says(text("Συνέχισα."))]);
    const { child, gone } = startRun(shop, "Φτιάξε το x και περίμενε");
    try {
      await shop.questionCode();
      const run_id = await atWork("Φτιάξε το x και περίμενε");
      const stop = new AbortController();
      const asking = shop.cli(["resume", run_id], { interrupted: stop.signal });
      await new Promise((done) => setTimeout(done, 1_500));
      const began = performance.now();
      stop.abort();
      const said = await asking;
      expect(performance.now() - began).toBeLessThan(1_000);
      expect([said.exit, said.err]).toEqual([130, expect.stringContaining("it was stopped")]);
      expect((await shop.at.system.call("run.get", { run_id })).state).toBe("running");
      expect((await shop.cli(["cancel", run_id])).exit).toBe(0);
    } finally {
      child.kill("SIGKILL");
      await gone;
    }
  });

  it.each([-3_600_000, 3_600_000])(
    "waits its seconds also when the clock jumps by %i ms",
    async (by) => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      let asked = 0;
      const ask = async (): Promise<never> => {
        asked += 1;
        if (asked === 1) vi.setSystemTime(Date.now() + by);
        throw Object.assign(new Error("it lives"), { code: "ERR_WORKER_ALIVE" });
      };
      const began = performance.now();
      const waiting = whenGone("ERR_WORKER_ALIVE", ask, AbortSignal.timeout(4_000), 1_200);
      await expect(waiting).rejects.toThrow("it lives");
      expect(performance.now() - began).toBeGreaterThan(1_100);
      expect(asked).toBeGreaterThan(2);
    },
  );
});
