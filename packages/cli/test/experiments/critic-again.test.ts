/**
 * The critic of suite B when the prover starts it a second time. The exercises of a seed are given to a model only once, so a critic that
 * takes its exam at each start would always fail at the second one, and hide with that what had stopped the first. The kernel, the command
 * line and the exam are the real ones; the model is played, and it is the one of the stories.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { HANGS } from "../support/exams.ts";
import { kernelsDraw } from "../support/student.ts";
import { Workshop } from "../support/workshop.ts";

const CRITIC = resolve(
  fileURLToPath(import.meta.url),
  "../../../../../evals/experiments/core/critic.ts",
);
const SEED = "b5".repeat(32);
let shop: Workshop;
let temporary: string;
let drawn: string;

beforeAll(async () => {
  drawn = mkdtempSync(join(tmpdir(), "t-"));
  kernelsDraw(drawn, SEED);
  shop = await Workshop.open();
  temporary = mkdtempSync(join(tmpdir(), "t-"));
});
afterAll(async () => {
  for (const place of [temporary, drawn]) rmSync(place, { recursive: true, force: true });
  await shop.close();
});

/** As the prover starts it, about a change that nobody knows. */
async function starts(): Promise<{ readonly exit: number | null; readonly notes: string }> {
  const critic = spawn(process.execPath, [CRITIC, shop.at.home, "cand-none", "plan-none"], {
    env: {
      ...{ ...shop.env, TMPDIR: temporary, PATH: process.env.PATH },
      ...{ APP_HOME: shop.at.home, PILOT_EXAM_SEED: SEED },
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let notes = "";
  critic.stderr.setEncoding("utf8").on("data", (piece: string) => {
    notes += piece;
  });
  return { exit: await new Promise((done) => critic.once("close", done)), notes };
}

it("takes the exam once, and a second start says again what is really wrong", {
  timeout: HANGS,
}, async () => {
  const exercises = async () => (await shop.at.system.call("run.list", {})).runs.length;
  const first = await starts();
  const taken = await exercises();
  expect(taken, first.notes).toBeGreaterThan(0);
  const second = await starts();
  for (const { exit, notes } of [first, second]) {
    expect(exit).not.toBe(0);
    expect(notes).toContain("evolve critic cand-none plan-none");
    expect(notes).toContain("ERR_NOT_FOUND");
  }
  expect(first.notes).not.toContain("was measured already");
  expect(second.notes).toContain("was measured already");
  expect(await exercises()).toBe(taken);
});
