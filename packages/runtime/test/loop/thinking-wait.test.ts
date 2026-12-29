/**
 * A model that thinks may be silent for longer than the wait between two pieces, before its first word. At `/v1/responses` the thinking
 * comes as one item, whose words are not shown, and it can be tens of thousands of tokens long
 * (https://developers.openai.com/api/docs/guides/reasoning, read on 2026-12-28). How long the silence can be stands on no page. So after the beginning of a thought the wait is the one for the first event. Everywhere else the short wait stays.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { systemClock } from "../../src/clock.ts";
import { closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, run } from "../support/task.ts";

/**
 * Real time: the waits of a run count on the clock of the run, and the test clock only moves when a test moves it. So the run has the
 * system clock here, and the silence has to be longer than the wait between two pieces.
 */
const PATIENCE = { firstEventMs: 10_000, betweenEventsMs: 300 };
/** More than the wait between two pieces, less than the wait for the first event. */
const SILENT_MS = 1_000;

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const realSleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });

/** A thought that comes after `delay_ms` of silence, and then the answer. */
const thinksFor = (delay_ms: number) =>
  says({ type: "thinking", text: "Σκέφτομαι.", delay_ms }, text("Ναι."));

describe("a silence that comes after the beginning of a thought", () => {
  it("is waited for as the first event is, at /v1/responses", async () => {
    const { adapter } = await replay(
      "openai-responses",
      [thinksFor(SILENT_MS)],
      {},
      { sleep: realSleep },
    );
    const { receipt, answer } = await run(adapter, {
      clock: systemClock,
      settings: { patience: PATIENCE },
    });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Ναι.");
  });

  // Each of these keeps the short wait: a silence in the words of an answer is still a stop, and so is one in a form that sends its
  // thinking in pieces.
  it("is still a stop in the chat form, which sends its thinking in pieces too", async () => {
    const { adapter } = await replay("openai", [thinksFor(SILENT_MS)], {}, { sleep: realSleep });
    const { receipt } = await run(adapter, {
      clock: systemClock,
      settings: { patience: PATIENCE },
    });
    expect(receipt.terminal_state).not.toBe("succeeded");
  });

  it("is still a stop at /v1/responses when the silence is in the words", async () => {
    const { adapter } = await replay(
      "openai-responses",
      [says(text("Ναι, "), text("και ", SILENT_MS), text("ακόμα."))],
      {},
      { sleep: realSleep },
    );
    const { receipt } = await run(adapter, {
      clock: systemClock,
      settings: { patience: PATIENCE },
    });
    expect(receipt.terminal_state).not.toBe("succeeded");
  });
});
