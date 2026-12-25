/**
 * The critic of the pilot when somebody else measures a model on this computer. Only one does it at a time, whoever starts it, and in the
 * first whole run a critic that did not wait for its turn cost the one story that had to be accepted. The kernel, the command line and the
 * lock are the real ones, and this test holds the lock as the command itself would.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { inItsTurn } from "../../../../evals/experiments/e6/turn.ts";
import { runCommand } from "../../../../evals/experiments/lib/product.ts";
import { Workshop as Measurement } from "../../src/bench/hardware/workshop.ts";
import { HANGS } from "../support/exams.ts";
import { strong, student, tasksOf } from "../support/student.ts";
import { Workshop } from "../support/workshop.ts";

const CRITIC = resolve(
  fileURLToPath(import.meta.url),
  "../../../../../evals/experiments/e6/critic.ts",
);
const SEED = "e6".repeat(32);
const TAKEN = "another measurement of this computer works already";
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

const around = () => ({
  ...{ ...shop.env, TMPDIR: temporary, PATH: process.env.PATH },
  ...{ APP_HOME: shop.at.home, PILOT_EXAM_SEED: SEED },
});
const until = async (is: () => boolean | Promise<boolean>) => {
  while (!(await is())) await sleep(50);
};

it("waits until the other measurement has ended, says so once, and goes on", {
  timeout: HANGS,
}, async () => {
  const other = Measurement.open({ TMPDIR: temporary }, "mbench");
  const words = [CRITIC, shop.at.home, "cand-none", "plan-none"];
  const critic = spawn(process.execPath, words, {
    env: around(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ended = new Promise<number | null>((done) => critic.once("close", done));
  let notes = "";
  critic.stderr.setEncoding("utf8").on("data", (piece: string) => {
    notes += piece;
  });
  const exams = async () => (await shop.at.system.call("run.list", {})).runs.length;
  try {
    await until(() => notes.includes("waits") || critic.exitCode !== null);
    // Long enough for a second question that is refused, too.
    await sleep(8_000);
    expect([critic.exitCode, await exams(), notes.split("waits").length - 1]).toEqual([null, 0, 1]);
    await other.close();
    // The first exercise of the exam runs in the kernel now.
    await until(async () => critic.exitCode !== null || (await exams()) > 0);
    expect(critic.exitCode, notes).toBeNull();
  } finally {
    await other.close();
    critic.kill("SIGTERM");
  }
  expect(await ended).toBe(143);
  expect(readdirSync(temporary)).toEqual([]);
});

it("gives up after its time with the reason, and waits for nothing else", {
  timeout: HANGS,
}, async () => {
  const model = await student(tasksOf(SEED), strong, "turn:1b");
  const models = [{ id: "turn:1b", context_window: 128_000 }];
  const provider = { id: "here", dialect: "openai", base_url: `${model.url}/v1`, models };
  shop.models({ default: "here/turn:1b", providers: [provider] });
  const { signal } = new AbortController();
  const asked = { goal: "", env: around(), cwd: temporary, signal };
  const tries = async (name: string) => {
    let count = 0;
    const said: string[] = [];
    const ask = () => {
      count += 1;
      return runCommand(["bench", "model", name, "--now", "--json"], asked);
    };
    const until = performance.now() + 6_000;
    const { exit, notes } = await inItsTurn(ask, {
      ...{ until, pauseMs: 200, signal },
      say: (text) => said.push(text),
    });
    return { exit, count, waits: said.length, isTaken: notes.includes(TAKEN) };
  };
  const other = Measurement.open({ TMPDIR: temporary }, "mbench");
  try {
    const taken = await tries("here/turn:1b");
    expect(taken).toMatchObject({ exit: 6, waits: 1, isTaken: true });
    expect(taken.count).toBeGreaterThan(1);
    // A model that nobody knows is another reason, and to wait does not help.
    const unknown = await tries("here/nobody:1b");
    expect(unknown).toMatchObject({ count: 1, waits: 0, isTaken: false });
    expect(unknown.exit).not.toBe(0);
  } finally {
    await other.close();
    await model.close();
  }
});
