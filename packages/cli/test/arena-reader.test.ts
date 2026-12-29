/**
 * What `run --json` says at its end is read by a program of ours in another language: the Arena, which measures every change of the harness with
 * it (plan §11.1, H12). A field that the one says and the other does not know makes each attempt unreadable, so both are the real ones here.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const ROOT = resolve(import.meta.dirname, "../../..");
const READS = `
import sys
from harness_eval.arena.adapters.ours import OursAdapter
report = OursAdapter("m", True, {}).parse(sys.stdin.read(), "", int(sys.argv[1]))
print(report.complete, report.final_text, report.turns, report.notes)
`;

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await shop.close();
  await closeReplays();
});

it("the Arena reads all that a run says at its end", async () => {
  await shop.scene([says(text("Έγινε."))]);
  const ran = await shop.cli(["run", "Κάτι", "--json"]);
  expect(ran.exit, ran.err).toBe(0);
  const read = spawnSync(join(ROOT, ".venv/bin/python"), ["-c", READS, String(ran.exit)], {
    ...{ cwd: ROOT, input: ran.out, encoding: "utf8" },
    env: { PATH: "/usr/bin:/bin", PYTHONPATH: join(ROOT, "python"), PYTHONUTF8: "1" },
  });
  expect(read.stderr).toBe("");
  expect(read.stdout.trim()).toBe("True Έγινε. 1 ()");
});
