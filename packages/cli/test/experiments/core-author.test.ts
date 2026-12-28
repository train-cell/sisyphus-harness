/**
 * The author of suite B when somebody else measures a model on this computer. Only one does it at a time, whoever starts it, and the three
 * scenarios that need an exam begin at the same moment. The kernel, the command line and the lock are the real ones.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Workshop as Measurement } from "../../src/bench/hardware/workshop.ts";
import { HANGS } from "../support/exams.ts";
import { Workshop } from "../support/workshop.ts";

const AUTHOR = resolve(
  fileURLToPath(import.meta.url),
  "../../../../../evals/experiments/core/author.ts",
);
let shop: Workshop;
let temporary: string;

beforeAll(async () => {
  shop = await Workshop.open();
  temporary = mkdtempSync(join(tmpdir(), "t-"));
});
afterAll(async () => {
  rmSync(temporary, { recursive: true, force: true });
  await shop.close();
});

it("takes its exam when the other measurement has ended, and does not break off", {
  timeout: HANGS,
}, async () => {
  const other = Measurement.open({ TMPDIR: temporary }, "mbench");
  const author = spawn(process.execPath, [AUTHOR, "exam", shop.at.home], {
    env: {
      ...{ ...shop.env, TMPDIR: temporary, PATH: process.env.PATH },
      ...{ APP_HOME: shop.at.home, PILOT_EXAM_SEED: "b1".repeat(32) },
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const ended = new Promise<number | null>((done) => author.once("close", done));
  let notes = "";
  author.stderr.setEncoding("utf8").on("data", (piece: string) => {
    notes += piece;
  });
  const exams = async () => (await shop.at.system.call("run.list", {})).runs.length;
  try {
    while (!notes.includes("another measurement") && author.exitCode === null) await sleep(50);
    // Long enough for a second question that is refused, too.
    await sleep(8_000);
    expect(author.exitCode, notes).toBeNull();
    expect(await exams()).toBe(0);
    await other.close();
    // The first exercise of the exam runs in the kernel now.
    while (author.exitCode === null && (await exams()) === 0) await sleep(50);
    expect(author.exitCode, notes).toBeNull();
  } finally {
    await other.close();
    author.kill("SIGTERM");
  }
  expect(await ended).toBe(143);
  expect(readdirSync(temporary)).toEqual([]);
});
