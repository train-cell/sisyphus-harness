/** Two rewinds of one run, started together, over the real kernel and sandbox (plan H12, §7.6): a rewind writes only while no other run of
 * the project is open, so two that overlap never both write, and no run is left open after them. Twenty times. */
import { existsSync, readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const ROUNDS = 20;

describe("two rewinds at once", () => {
  it("never both write when they overlap, and no run stays open afterwards", async () => {
    let overlapped = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const file = `k${round}.txt`;
      await shop.scene([bash(`printf r${round} > ${file}`, `c${round}`), says(text("Έγινε."))]);
      const made = await shop.cli(["run", `Γράψε το ${file}`, "-m", "accept-edits", "--json"]);
      expect(made.exit).toBe(0);
      const { run_id } = made.json() as { run_id: string };
      expect(existsSync(shop.inProject(file))).toBe(true);

      const [one, other] = await Promise.all([
        shop.cli(["rewind", run_id, "--yes", "--json"]),
        shop.cli(["rewind", run_id, "--yes", "--json"]),
      ]);
      const exits = [one.exit, other.exit].sort();
      // Every outcome that is not a write is a refusal (4) or a rewind of nothing left (0 with no change).
      expect(exits.every((exit) => exit === 0 || exit === 4)).toBe(true);

      // The runs of the two rewinds, from the kernel: they overlap when neither ended before the other began.
      const session = (await shop.at.system.call("run.get", { run_id })).contract
        .session_id as string;
      const listed = (await shop.at.owner.call("run.list", { session_id: session, limit: 50 }))
        .runs;
      const rewinds = listed.filter((run) => run.goal.startsWith("Rewind of run"));
      const spans = rewinds.map((run) => ({
        from: Date.parse(run.created_at),
        to: Date.parse(run.updated_at),
        run,
      }));
      const writers = [];
      for (const span of spans) {
        const { events } = await shop.at.system.call("run.events", {
          run_id: span.run.run_id,
          after_seq: 0,
          limit: 500,
        });
        if (
          events.some(
            (event: { payload: { phase?: string } }) => event.payload.phase === "files_begin",
          )
        ) {
          writers.push(span);
        }
      }
      const overlap =
        spans.length === 2 &&
        spans[0] !== undefined &&
        spans[1] !== undefined &&
        spans[0].from <= spans[1].to &&
        spans[1].from <= spans[0].to;
      if (overlap) {
        overlapped++;
        expect(writers.length).toBeLessThanOrEqual(1);
      }
      // Nothing of the project stays open after the round.
      const open = (
        await shop.at.owner.call("run.list", { open: true, limit: 5, session_id: session })
      ).runs;
      expect(open.map((run) => run.run_id)).toEqual([]);
      // The file is brought back once, by whichever rewind wrote.
      if (writers.length > 0) expect(existsSync(shop.inProject(file))).toBe(false);
      else expect(readFileSync(shop.inProject(file), "utf8")).toBe(`r${round}`);
    }
    // The race was exercised: at least one round had the two rewinds overlap.
    expect(overlapped).toBeGreaterThan(0);
  }, 900_000);
});
