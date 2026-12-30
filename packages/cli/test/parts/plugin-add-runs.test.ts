/**
 * The run that `plugin add` needs for its trial (plan §12, D48): it is work of the harness, it is over when the command is over, and no account of
 * real work counts it. After a yes, after a no of the gate, and after a real SIGKILL in the middle, with the program in a terminal of its own.
 * stands in: none in this file.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { askPython } from "../../src/trials/python.ts";
import { changesOf, isInStore, Strangers, TEMPLATE } from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";
import { pause, Terminal } from "../tui/support/pty.ts";

const strangers = new Strangers();
const QUESTION = "with these rights?";
const LONG = 200_000;
let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
  shop.limits({ trials: { max_per_cluster: 100, cooldown_hours: 0, max_per_day: 100 } });
  const on = { evolution_enabled: true, growth_enabled: true };
  await shop.at.owner.call("guards.set_killswitch", on);
  await shop.scene([says(text("Έτοιμο."))]);
  const observes = await shop.cli(["flags", "set", "evolve.observe", "on"]);
  expect(observes.exit, observes.err).toBe(0);
}, 600_000);
afterAll(async () => {
  await closeReplays();
  strangers.close();
  await shop.close();
});

const guest = (id: string) => strangers.folder(TEMPLATE, id);
const add = (folder: string) =>
  shop.cli(["plugin", "add", folder, "--license", "MIT"], {
    isTerminal: true,
    replies: [[QUESTION, "y"]],
  });

const runs = async (open: boolean) =>
  (await shop.at.system.call("run.list", { open, limit: 500 })).runs;

/** What the real engine sees when it looks at every run that has ended since the last time. */
async function observed() {
  const said = await askPython({
    args: ["-m", "harness_evolve", "observe", "--app-home", shop.at.home],
    io: { ...process, env: process.env, cwd: "/", interrupted: new AbortController().signal },
  });
  expect(said.code, said.err).toBe(0);
  return JSON.parse(said.out) as Record<string, unknown>;
}

/** No run is open, none is in the project of the person, and nobody counts one as work that ended well or badly. */
async function leavesNothing(): Promise<void> {
  expect(await runs(true)).toEqual([]);
  for (const run of await runs(false)) {
    expect(run).toMatchObject({ session_id: "plugin-add", project_id: "harness" });
    expect(run).toMatchObject({ state: "cancelled", origin_id: "cron_run" });
  }
  expect(await observed()).toMatchObject({ done: 0, failed: 0 });
  const since_utc = "2020-01-01T00:00:00.000Z";
  const { system } = shop.at;
  for (const kind of ["task_done", "task_fail"] as const)
    expect(await system.call("ledger.query_telemetry", { kind, since_utc, limit: 10 })).toEqual([]);
  expect(await system.call("ledger.organ_usage", { since_utc })).toEqual([]);
}

describe("the run of plugin add", () => {
  it("is over after a yes, and is no work of the person", async () => {
    const done = await add(guest("run-yes"));
    expect(done.exit, done.out + done.err).toBe(0);
    expect(await runs(false)).toHaveLength(1);
    await leavesNothing();
  }, 400_000);

  it("is over after a no of the gate", async () => {
    const [change] = await changesOf(shop, "run-yes");
    const undone = await shop.cli(["undo", change?.candidate_id ?? "", "--yes"]);
    expect(undone.exit, undone.out + undone.err).toBe(0);
    // The owner has taken this very version back, so the gate does not take it a second time.
    const done = await add(guest("run-yes"));
    expect(done.exit, done.out + done.err).toBe(1);
    expect(done.err).toContain("ERR_CHANGE_KNOWN");
    expect(done.out).toBe("");
    expect(await runs(false)).toHaveLength(2);
    await leavesNothing();
  }, 400_000);

  it("is over when a limit of the owner lets no trial begin, and then nothing is in the store", async () => {
    shop.limits({ trials: { max_per_cluster: 100, cooldown_hours: 0, max_per_day: 1 } });
    try {
      const done = await add(guest("run-limit"));
      expect(done.exit, done.out + done.err).toBe(1);
      expect(done.err).toContain("ERR_TRIAL_LIMIT");
      expect(await isInStore(shop, "run-limit")).toBe(false);
      await leavesNothing();
    } finally {
      shop.limits({ trials: { max_per_cluster: 100, cooldown_hours: 0, max_per_day: 100 } });
    }
  }, 400_000);

  it("is over when this computer is busy: that is no fault of the plugin, and the same command works later", async () => {
    const folder = guest("run-busy");
    shop.sensors("busy");
    try {
      const done = await add(folder);
      expect(done.exit, done.out + done.err).toBe(4);
      expect(done.out + done.err).toContain("busy or low on battery");
      expect(done.out + done.err).not.toContain("does not pass the gate");
      expect(await isInStore(shop, "run-busy")).toBe(false);
      await leavesNothing();
    } finally {
      shop.sensors("idle");
    }
    const again = await add(folder);
    expect(again.exit, again.out + again.err).toBe(0);
    await leavesNothing();
  }, 400_000);
});

/** The program in its own process, up to the yes of the person. */
async function typed(folder: string): Promise<Terminal> {
  const words = ["plugin", "add", folder, "--license", "MIT"];
  const terminal = new Terminal(shop, { words, columns: 120, rows: 40 });
  await terminal.sees(QUESTION, LONG);
  terminal.type("y\r");
  return terminal;
}

async function until(is: () => Promise<boolean>): Promise<void> {
  for (const end = Date.now() + LONG; !(await is()); await pause(20))
    if (Date.now() > end) throw new Error("it did not come to that");
}

describe("plugin add, killed in the middle", () => {
  /** Another command holds the part, so this one waits with its run open. Then a SIGKILL ends it. */
  async function killedWhileItWaits(id: string): Promise<{ folder: string; run_id: string }> {
    const lock = { locks: [{ kind: "artifact" as const, name: id }], owner: "another command" };
    await shop.at.system.call("guards.acquire_lock", { ...lock, wait_ms: 0 });
    const folder = guest(id);
    try {
      const terminal = await typed(folder);
      await until(async () => (await runs(true)).length > 0);
      terminal.signal("SIGKILL");
      expect((await terminal.ended).code).toBe(-9);
    } finally {
      await shop.at.system.call("guards.release_lock", lock);
    }
    const [run] = await runs(true);
    expect(run?.goal).toContain(id);
    return { folder, run_id: run?.run_id ?? "" };
  }

  it("the same command goes on with its run, and nothing is counted twice", async () => {
    const before = (await runs(false)).length;
    const { folder, run_id } = await killedWhileItWaits("run-again");
    const done = await add(folder);
    expect(done.exit, done.out + done.err).toBe(0);
    const all = await runs(false);
    expect(all).toHaveLength(before + 1);
    expect(all.map((run) => run.run_id)).toContain(run_id);
    expect(await changesOf(shop, "run-again")).toHaveLength(1);
    await leavesNothing();
  }, 600_000);

  it("the command for another plugin ends what the killed one has left open", async () => {
    await killedWhileItWaits("run-left");
    const done = await add(guest("run-other"));
    expect(done.exit, done.out + done.err).toBe(0);
    expect(await changesOf(shop, "run-left")).toEqual([]);
    await leavesNothing();
  }, 600_000);

  it("while the kit works no run is open any more, and the next command asks for the receipt again", async () => {
    const folder = guest("run-kit");
    const terminal = await typed(folder);
    await until(async () => (await changesOf(shop, "run-kit")).length > 0);
    terminal.signal("SIGKILL");
    expect((await terminal.ended).code).toBe(-9);
    await until(async () => (await runs(true)).length === 0);
    const before = (await runs(false)).length;
    const done = await add(folder);
    expect(done.exit, done.out + done.err).toBe(0);
    const [change, ...others] = await changesOf(shop, "run-kit");
    expect([change?.status, others]).toEqual(["staged", []]);
    expect(await runs(false)).toHaveLength(before);
    await leavesNothing();
  }, 600_000);
});
