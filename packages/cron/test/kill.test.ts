import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Lab, remind } from "./support/lab.ts";

const HOUR = 3_600_000;
const PROGRAM = join(import.meta.dirname, "support", "scheduler-main.ts");
/** More rounds for a longer look: CRON_KILLS=200 */
const ROUNDS = Number(process.env.CRON_KILLS ?? 12);

let lab: Lab;
let child: ChildProcess | undefined;
afterEach(async () => {
  child?.kill("SIGKILL");
  await lab.close();
});

it("a scheduler that is killed again and again gives every moment one run and one message", async () => {
  const start = Date.parse("2026-12-23T09:30:00Z");
  lab = await Lab.open(new Date(start).toISOString());
  const file = join(lab.home, "clock.txt");
  const setClock = (at: number) => writeFileSync(file, new Date(at).toISOString());
  setClock(start);
  const jobs = [];
  for (const name of ["α", "β", "γ"]) {
    jobs.push(
      await lab.job({ name, policy: "run_all", channel: "chat-1", does: remind(`${name}!`) }),
    );
  }
  let random = 7;
  let killedAtWork = 0;
  for (let round = 1; round <= ROUNDS; round += 1) {
    child = spawn(process.execPath, [PROGRAM, lab.home, file], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let said = "";
    child.stdout?.on("data", (text) => {
      said += String(text);
    });
    setClock(start + round * HOUR);
    await vi.waitFor(() => expect(said).toContain("started"), { timeout: 60_000, interval: 1 });
    random = (random * 16_807) % 2_147_483_647;
    await new Promise((resolve) => setTimeout(resolve, random % 12));
    const gone = once(child, "exit");
    child.kill("SIGKILL");
    await gone;
    const begun = said.split("started").length - 1;
    if (begun > said.split("ended").length - 1) killedAtWork += 1;
  }
  child = undefined;
  // It was killed in the middle, not only between two pieces of work.
  expect(killedAtWork).toBeGreaterThan(0);

  lab.clock.set(new Date(start + ROUNDS * HOUR).toISOString());
  const last = lab.scheduler({ catchUp: 500 });
  await vi.waitFor(async () => expect(await last.tick()).toBe("working"), 60_000);
  await last.settled();
  const expected = Array.from({ length: ROUNDS }, (_, hour) =>
    new Date(start + HOUR / 2 + hour * HOUR).toISOString(),
  );
  let drained = 0;
  while (drained < ROUNDS * 3 + 1) {
    const before = drained;
    await last.tick();
    await last.settled();
    drained = 0;
    for (const job of jobs) drained += (await lab.history(job)).length;
    if (drained === before) break;
  }
  for (const job of jobs) {
    const rows = (await lab.history(job)).reverse();
    expect(rows.map((row) => row.scheduled_utc)).toEqual(expected);
    expect(new Set(rows.map((row) => row.status))).toEqual(new Set(["succeeded"]));
  }
  const keys = lab.outbox().map((message) => message.key);
  expect(keys).toHaveLength(ROUNDS * 3);
  expect(new Set(keys).size).toBe(ROUNDS * 3);
}, 600_000);
