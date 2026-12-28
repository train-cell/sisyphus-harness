/** The form of the last answer (plan H12): one that does not fit goes back to the model, twice at most, and then the run has failed. */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { AnswerForm } from "../../src/loop/answer-form.ts";
import { dieAfter, killWorkers } from "../support/deaths.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, payloads } from "../support/task.ts";
import { aNumber } from "../support/worker-extras.ts";

afterEach(closeReplays);
afterEach(killWorkers);
afterEach(closePlaces);
afterAll(closeTasks);

/** The seen answers are what the run has given to the form. */
function seeing() {
  const seen: string[] = [];
  // stands in: the schema of a file, which the command line reads.
  const answerForm: AnswerForm = {
    problemIn: (answer) => {
      seen.push(answer);
      return aNumber.problemIn(answer);
    },
  };
  return { seen, answerForm };
}

describe("an answer that has to have a form", () => {
  it("is asked for again with the reason, and the work is measured once, when it fits", async () => {
    const turns = [
      calls(call("r", "read"), args({ path: "note.md" })),
      says(text("Είναι επτά.")),
      says(text("7")),
    ];
    const { adapter, bodies } = await replay("openai", turns);
    const at = await Place.make();
    const { seen, answerForm } = seeing();
    const { receipt, answer, events } = await at.run(adapter, { answerForm });
    expect([receipt.terminal_state, answer]).toEqual(["succeeded", "7"]);
    // Words before a call are no last answer.
    expect(seen).toEqual(["Είναι επτά.", "7"]);
    expect(payloads(events, "answer_form")).toEqual([
      { phase: "answer_form", round: 1, most: 2, problem: "the answer: is no number" },
    ]);
    expect(payloads(events, "verifying")).toHaveLength(1);
    expect(bodies[2]).toContain("does not have the form that was asked for");
  });

  it("fails after two more tries, and says why in the receipt", async () => {
    const { adapter, bodies } = await replay("openai", [
      says(text("ένα")),
      says(text("δύο")),
      says(text("τρία")),
      says(text("4")),
    ]);
    const at = await Place.make();
    const { receipt, answer } = await at.run(adapter, { answerForm: aNumber });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "answer_misfit" });
    expect([answer, bodies.length]).toEqual(["τρία", 3]);
  });

  it("counts the tries of a worker that was lost", async () => {
    const { at } = await dieAfter(
      { turns: () => [says(text("ένα")), says(text("δύο"))], extra: "number" },
      { phase: "answer_form" },
    );
    const { adapter, bodies } = await replay("openai", [
      says(text("δύο")),
      says(text("τρία")),
      says(text("4")),
    ]);
    const { receipt } = await at.run(adapter, { answerForm: aNumber });
    // The try that was written down is counted, although the model never heard of it: rather one less than one more.
    expect([receipt.state_reason, bodies.length]).toEqual(["answer_misfit", 1]);
  });
});
