/** What a run teaches (plan 9.4). The program that writes the lesson is another one, in Python, and it reads what the loop has written. */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, expect, it } from "vitest";
import { commandCheck } from "../../../tools/test/support/checks.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  testModel,
  text,
} from "../support/replay.ts";
import { closePlaces, closeTasks, OLD_NOTE, Place, sharedKernel } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const ROOT = join(import.meta.dirname, "../../../..");
const program = promisify(execFile);

/** The draft that the real command makes of a run, or what it says instead. */
async function draftOf(at: Place) {
  const { home } = await sharedKernel();
  const out = join(dirname(home), `${at.runId}.json`);
  const about = ["--app-home", home, "--run", at.runId, "--task", "t-1", "--model", "replay-model"];
  const words = ["-m", "harness_memory.distill", "draft", ...about, "--out", out];
  const python = join(ROOT, ".venv/bin/python");
  await program(python, words, { cwd: join(ROOT, "python"), timeout: 60_000 });
  return JSON.parse(readFileSync(out, "utf8"));
}

it("a finished run gives the steps, the texts that it wrote and the proof, each message whole", async () => {
  // The first text goes with its event. The second answer is too long for that, and even for one piece: the record names two.
  const short = "x = 1\ny = 2\n";
  const long = "γραμμή ένα\n".repeat(49_000);
  // The window holds all of it: a conversation that is larger than its window goes to no model.
  const models = [{ ...testModel, contextWindow: 1_000_000 }];
  const turns = [
    calls(text("Διαβάζω."), call("r1", "read"), args({ path: "note.md" })),
    calls(text("Γράφω."), call("w1", "write"), args({ path: "a.py", text: short })),
    calls(text("Και τώρα; ".repeat(3_000)), call("w2", "write"), args({ ...OLD_NOTE, text: long })),
    says(text("Έτοιμο.")),
  ];
  const { adapter } = await replay("openai", turns, { models });
  const at = await Place.make({
    contract: { goal: "Φτιάξε το a.py", acceptance_checks: [commandCheck("cat a.py")] },
  });
  const { receipt } = await at.run(adapter);
  expect(receipt.terminal_state).toBe("succeeded");
  const draft = await draftOf(at);
  expect(draft).toMatchObject({
    ...{ task_id: "t-1", goal: "Φτιάξε το a.py", answer: "Έτοιμο.", run_id: at.runId },
    ...{ model_id: "replay-model", from_outside: [], checks: receipt.checks },
  });
  const pieces = (await at.events()).flatMap(({ payload }) =>
    "message" in payload && Array.isArray(payload.message) ? [payload.message.length] : [],
  );
  expect(Math.max(...pieces)).toBe(2);
  expect(draft.written[0]).toBe(short);
  // Not compared by the test tool, which would print it.
  expect(draft.written.length === 2 && draft.written[1] === long).toBe(true);
  expect(draft.steps).toHaveLength(3);
  expect(draft.steps[0].saw).toContain("παλιό κείμενο");
  expect(draft.steps[1].did).toMatch(/^write: .*a\.py/);
  expect(draft.checks[0].evidence).toMatch(/^evidence:/);
});

it("a run that did not succeed teaches nothing", async () => {
  const { adapter } = await replay("openai", [says(text("Όλα περνούν!"))]);
  const contract = { acceptance_checks: [commandCheck("cat λείπει.md")] };
  const at = await Place.make({ contract });
  expect((await at.run(adapter)).receipt.terminal_state).toBe("failed");
  await expect(draftOf(at)).rejects.toThrow(/ERR_LESSON_UNPROVEN: the run has not succeeded/);
});
