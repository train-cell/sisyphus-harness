/**
 * What the stored settings of a model profile change in a run (plan 8.1): its retry rule, its output limit and its parallelism
 * reach the loop through `settingsOf`, and each one shows in what the run does.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { settingsOf } from "../../src/loop/settings.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const done = says(text("Έτοιμο"));
const refused = { chunks: [], finish: { error: { status: 429 } } };
/** The run settings that a stored profile gives, with the other numbers of the profile as they are stored. */
const profile = (given: { retry?: unknown; output_limits?: unknown; parallelism?: number }) =>
  settingsOf({
    output_limits: { max_output_tokens: 4_096, max_tool_output_bytes: 16_384 },
    parallelism: 4,
    retry: { max_attempts: 2, backoff_base_ms: 100, retry_on: ["rate_limit"] },
    ...given,
  } as never);

describe("the settings of a profile in a run", () => {
  it("the retry rule decides whether a refused request is sent again", async () => {
    for (const [max_attempts, outcome] of [
      [0, "failed"],
      [1, "succeeded"],
    ] as const) {
      const { adapter, server } = await replay("openai", [refused, done]);
      const ran = await run(adapter, {
        settings: profile({
          retry: { max_attempts, backoff_base_ms: 100, retry_on: ["rate_limit"] },
        }),
      });
      expect(ran.receipt.terminal_state).toBe(outcome);
      expect(server.player.requests).toHaveLength(max_attempts + 1);
    }
  });

  it("the output limit cuts a long tool result that the model is shown", async () => {
    const whole = Array.from({ length: 300 }, (_, n) => `γραμμή ${n}`).join("\n");
    const { adapter, server } = await replay("openai", [
      calls(call("b", "bash"), args({ command: "cat note.md" })),
      done,
    ]);
    await run(adapter, {
      files: { "note.md": whole },
      settings: profile({
        output_limits: { max_output_tokens: 4_096, max_tool_output_bytes: 1_000 },
      }),
    });
    const told = server.player.requests[1]?.request.messages.at(-1)?.text ?? "";
    expect(Buffer.byteLength(told)).toBeLessThan(1_300);
    expect(told).not.toContain("γραμμή 150");
  });

  it("the parallelism is the most calls of one answer that run at the same time", async () => {
    const many = ["a.md", "b.md", "c.md", "note.md"].flatMap((path, n) => [
      call(`r${n}`, "read"),
      args({ path }),
    ]);
    const { adapter } = await replay("openai", [calls(...many), done]);
    const at = await Place.make({
      files: { "note.md": "", "a.md": "", "b.md": "", "c.md": "" },
    });
    let now = 0;
    let most = 0;
    at.before.set("read", async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((next) => setTimeout(next, 30));
    });
    at.after.set("read", () => {
      now -= 1;
    });
    await at.run(adapter, { settings: profile({ parallelism: 2 }) });
    expect(most).toBe(2);
  });
});
