/** What stands beside a plan before it begins (plan H12): what it may use, by the runs of before, and what is missing. Nothing is guessed. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { main } from "../src/main.ts";
import { planText } from "../src/show/plan.ts";
import type { Receipt } from "../src/show/receipt.ts";
import { estimateOf, type PlanFacts } from "../src/work/plan.ts";
import { Workshop } from "./support/workshop.ts";
import { receipt, usage } from "./tui/support/events.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const planOf = async (goal: string, ...more: string[]): Promise<PlanFacts> => {
  const done = await shop.cli(["run", goal, "-m", "plan", "--json", ...more]);
  expect(done.exit).toBe(0);
  return (done.json() as { plan: PlanFacts }).plan;
};

describe("a plan", () => {
  it("says that nobody can estimate the first one, and what is missing", async () => {
    await shop.scene([says(text("Το σχέδιο."))]);
    const goal =
      "Σχεδίασε το `a.txt`, το src/νέο.ts και το lib/, όπως στο https://example.com/x.ts με Node.js";
    const done = await shop.cli(["run", goal, "-m", "plan"]);
    expect(done.exit).toBe(0);
    expect(done.err).toContain("no estimate: no plan has succeeded in this project yet");
    expect(done.err).toContain("60 turns");
    expect(done.err).toContain("src/νέο.ts, lib/");
    expect(done.err).toContain("no file of the project says how it is tested");
    for (const known of ["a.txt", "example.com", "Node.js"]) expect(done.err).not.toContain(known);
    expect(shop.git("status", "--short")).toBe("");
  });

  it("is estimated by the plans and the tasks that succeeded in this project, and by no others", async () => {
    await shop.scene(["Ένα.", "Δύο.", "Τρία.", "Τέσσερα."].map((words) => says(text(words))));
    writeFileSync(shop.inProject("package.json"), JSON.stringify({ scripts: { test: "true" } }));
    expect((await planOf("Πρώτο")).estimate).toEqual({ plan: null, work: null });
    await planOf("Δεύτερο");
    expect((await shop.cli(["run", "Κάνε το", "-m", "accept-edits", "--check", "true"])).exit).toBe(
      0,
    );
    const { estimate, missing } = await planOf("Τρίτο");
    expect(estimate).toMatchObject({ plan: { runs: 2 }, work: { runs: 1 } });
    // The recorded server says nothing about tokens, so nobody knows them.
    expect(estimate.plan?.tokens).toBeNull();
    expect(missing).toEqual([]);
  });

  it("is told only for a plan", async () => {
    await shop.scene([says(text("Ναι."))]);
    const done = await shop.cli(["run", "Κοίτα το src/νέο.ts", "--json"]);
    expect(done.json()).not.toHaveProperty("plan");
    expect(done.err).not.toContain("estimate");
  });

  it("does not take places that it could not keep", async () => {
    await shop.scene([says(text("Κανείς δεν ρωτά."))]);
    const done = await shop.cli(["run", "Σχεδίασε", "-m", "plan", "--scope", "src"]);
    expect([done.exit, done.err]).toEqual([2, expect.stringContaining("a plan changes nothing")]);
  });
});

describe("an estimate", () => {
  const after = (seconds: number, use: object) =>
    receipt({
      finished_utc: new Date(Date.UTC(2026, 0, 1, 12, 0, seconds)).toISOString(),
      usage: { ...usage(0, 0).usage, ...use } as unknown as Receipt["usage"],
    });
  const known = (read: number | null, written: number | null, cost: number | null) => ({
    input_uncached_tokens: read,
    output_tokens: written,
    cost_usd: cost,
    cost_source: "configured",
  });

  it("is the middle of what was, with the least and the most", () => {
    const found = estimateOf([
      after(60, known(1_000, 100, 0.1)),
      after(10, known(9_000, 900, 0.9)),
      after(20, known(2_000, 200, 0.2)),
    ]);
    expect(found).toEqual({
      runs: 3,
      ms: { least: 10_000, middle: 20_000, most: 60_000 },
      tokens: { least: 1_100, middle: 2_200, most: 9_900 },
      cost_usd: { least: 0.1, middle: 0.2, most: 0.9 },
    });
  });

  it("leaves out what one of the runs does not know, and a price where there is none", () => {
    const found = estimateOf([after(60, known(null, 100, null)), after(10, known(9_000, 900, 1))]);
    expect(found).toMatchObject({ runs: 2, tokens: null, cost_usd: null });
    expect(estimateOf([after(60, usage(10, 1).usage)])?.cost_usd).toBeNull();
    expect(estimateOf([])).toBeNull();
  });

  it("is called one, and says from how many runs it is", () => {
    const one = estimateOf([after(60, known(1_000, 100, 0.1))]);
    const three = estimateOf([1, 2, 4].map((n) => after(10 * n, known(1_000 * n, 0, 0.1 * n))));
    const facts = { estimate: { plan: three, work: one }, missing: ["a check"] };
    const lines = planText(facts, { max_turns: 60 }).split("\n");
    expect(lines).toEqual([
      "· estimate for this plan: 2,000 tokens, 20 s, $0.20, the middle of 3 plans that succeeded in this project (1,000 to 4,000 tokens, 10 s to 40 s, $0.10 to $0.40)",
      "· estimate for the work after it: 1,100 tokens, 1 min 0 s, $0.10, as in the only task that succeeded in this project",
      "· missing: a check",
      "· what else is missing, the plan itself has to say",
    ]);
  });
});

describe("Ctrl-C while a run is given to the background", () => {
  it("takes the run back, and nobody works on it", async () => {
    await shop.scene([says(text("Δεν το ακούει κανείς."))]);
    mkdirSync(shop.inProject("src"));
    const keys = new AbortController();
    let err = "";
    const stream = (heard: (text: string) => void) =>
      new Writable({
        write: (piece, _encoding, done) => {
          heard(String(piece));
          done();
        },
      });
    const stderr = stream((piece) => {
      err += piece;
      // The run is there now, and its worker is not.
      if (piece.includes("on the branch")) keys.abort();
    });
    const exit = await main(["run", "Κάνε το", "-m", "worktree", "--detach"], {
      stdin: new PassThrough(),
      stdout: stream(() => undefined),
      stderr,
      env: shop.env,
      cwd: shop.root,
      interrupted: keys.signal,
    } as unknown as Parameters<typeof main>[1]);
    expect(exit).toBe(130);
    expect(err).toContain("is cancelled");
    const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    expect(run).toMatchObject({ goal: "Κάνε το", state: "cancelled" });
    expect(existsSync(join(shop.at.home, "logs", `${run?.run_id}.log`))).toBe(false);
  });
});
