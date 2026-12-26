/** A rewind whose process is killed in the middle (SIGKILL, a real process started by the test) over the real kernel (plan H12, §7.6).
 * The kernel gives a lost run away about five seconds after its worker is gone; then the next rewind of its target finishes what it
 * did, and a rewind of the cut run itself undoes what it did. */
import { type ChildProcess, spawn } from "node:child_process";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

const PROGRAM = join(import.meta.dirname, "../src/bin.ts");
/** Many more than a rewind brings back side by side. */
const FILES = Array.from({ length: 32 }, (_, index) => `big${index}.txt`);
const BIG = 1_000_000;
/** The kernel gives a lost run away five seconds after its worker is gone. */
const LOST_MS = 5_500;

function startRewind(runId: string): { child: ChildProcess; gone: Promise<number | null> } {
  const { PATH = "", TMPDIR = "" } = process.env;
  const child = spawn(process.execPath, [PROGRAM, "rewind", runId, "--yes", "--json"], {
    env: { PATH, TMPDIR, ...shop.env },
    cwd: shop.root,
    stdio: "ignore",
  });
  return { child, gone: new Promise((done) => child.once("close", done)) };
}

const restored = (): number =>
  FILES.filter((file) => statSync(shop.inProject(file)).size === BIG).length;

/** What a rewind writes before it gives it the name of the file. */
const parts = (): string[] => readdirSync(shop.root).filter((name) => name.endsWith(".part"));

const isMidway = (): boolean => restored() > 0 && restored() < FILES.length && parts().length > 0;

/** Kills the rewind when the first file is back and another one is half written: the state is part of the rewind, and partly done. It is
 * halted before the last look, because a half written file may get its name between a look and the kill. */
async function killedMidway(runId: string): Promise<void> {
  const { child, gone } = startRewind(runId);
  const deadline = Date.now() + 60_000;
  while (child.exitCode === null && Date.now() < deadline) {
    if (isMidway()) {
      child.kill("SIGSTOP");
      // What it had begun when it was halted is over then.
      await new Promise((done) => setTimeout(done, 50));
      if (isMidway()) break;
      child.kill("SIGCONT");
    }
    await new Promise((done) => setImmediate(done));
  }
  child.kill("SIGKILL");
  await gone;
  expect(restored()).toBeGreaterThan(0);
  expect(restored()).toBeLessThan(FILES.length);
  expect(parts()).not.toEqual([]);
}

/** A run that changes six big files: they are the person's before the run, and the run makes them small. */
async function changedRun(label: string): Promise<string> {
  // The scene makes the project folder (shop.root is set there); the big files are written into it after that.
  await shop.scene([says(text("Έτοιμο."))]);
  for (const file of FILES) writeFileSync(shop.inProject(file), "o".repeat(BIG));
  await shop.modelSays([
    bash(FILES.map((file) => `printf n > ${file}`).join(" && "), `c-${label}`),
    says(text("Έγινε.")),
  ]);
  const made = await shop.cli(["run", `Άλλαξε τα ${label}`, "-m", "accept-edits", "--json"]);
  expect(made.exit).toBe(0);
  return (made.json() as { run_id: string }).run_id;
}

describe("a rewind cut off in the middle", () => {
  it("the next rewind of its target finishes it, and the project has no run left open", async () => {
    const target = await changedRun("a");
    await killedMidway(target);
    await new Promise((done) => setTimeout(done, LOST_MS));

    const back = await shop.cli(["rewind", target, "--yes", "--json"]);
    expect(back.exit).toBe(0);
    for (const file of FILES) expect(statSync(shop.inProject(file)).size).toBe(BIG);
    expect(parts()).toEqual([]);
    const { contract } = await shop.at.system.call("run.get", { run_id: target });
    const open = (
      await shop.at.owner.call("run.list", {
        open: true,
        limit: 5,
        session_id: contract.session_id,
      })
    ).runs;
    expect(open.map((run) => run.run_id)).toEqual([]);
  }, 120_000);

  it("a rewind of the cut run undoes what it did", async () => {
    const target = await changedRun("b");
    await killedMidway(target);
    await new Promise((done) => setTimeout(done, LOST_MS));

    const { contract } = await shop.at.system.call("run.get", { run_id: target });
    const [cut] = (
      await shop.at.owner.call("run.list", {
        open: true,
        limit: 5,
        session_id: contract.session_id,
      })
    ).runs.filter((run) => run.goal.startsWith("Rewind of run "));
    expect(cut).toBeDefined();
    const undone = await shop.cli(["rewind", cut?.run_id ?? "", "--yes", "--json"]);
    expect(undone.exit).toBe(0);
    // Before the cut rewind, the run had changed every file: the rewind of the cut run gives each of them the run's change back.
    for (const file of FILES) expect(statSync(shop.inProject(file)).size).toBe(1);
    closeReplays();
  }, 120_000);
});
