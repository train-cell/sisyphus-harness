/**
 * The first request of a run that goes on after a lost worker has a legal order (edge case row 13: a rival's session retried a
 * "unexpected tool_use_id" refusal for ever). Here the record is cut in the ways that a call can be cut: a call without its result, a
 * result that comes twice, a result without a call, and a result that names another call than the one at its place. What goes out
 * after them is read as the played model got it: each call has its result right behind it, and no result is without its call.
 */
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Journal } from "../../src/loop/journal.ts";
import type { AttemptUse } from "../../src/loop/spend.ts";
import { dieAfter, killWorkers } from "../support/deaths.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../support/replay.ts";
import { closePlaces, closeTasks, type Place, payloads } from "../support/task.ts";

const SLOW = 300_000;

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(async () => {
  killWorkers();
  await closeTasks();
});

const turns = () => [
  calls(
    text("Κοιτάζω"),
    call("r1", "read"),
    args({ path: "note.md" }),
    call("w1", "write"),
    args({ path: "a.md", text: "πρώτο" }),
  ),
  says(text("Έτοιμο")),
];

interface Said {
  readonly role: string;
  readonly toolCallId: string | null;
  readonly toolCalls: readonly { readonly id: string }[];
}

/** Null when a provider takes the conversation: each call has its result right behind its answer, and no result is without its call. */
function whyNotWhole(messages: readonly Said[]): string | null {
  let open: string[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      const at = open.indexOf(message.toolCallId ?? "");
      if (at === -1) return `a result for ${message.toolCallId} has no open call`;
      open = open.filter((_, index) => index !== at);
      continue;
    }
    if (open.length > 0) return `calls ${open.join(", ")} have no result before a ${message.role}`;
    open = message.role === "assistant" ? message.toolCalls.map(({ id }) => id) : [];
  }
  return open.length > 0 ? `calls ${open.join(", ")} have no result at the end` : null;
}

/** A result written into the record the way the loop writes one. */
async function resultIn(at: Place, toolCallId: string, index: number, words: string) {
  const message: ToolResultMessage = {
    role: "toolResult",
    toolCallId,
    toolName: "read",
    content: [{ type: "text", text: words }],
    isError: false,
    timestamp: 1,
  };
  await new Journal(at.store).result(message, { turn: 1, index, ok: true, callKey: "k" });
}

describe.each(DIALECTS)("through %s", (dialect) => {
  const work = { dialect, turns };

  /** Lets the second worker go on, and reads the first request it sent. */
  async function goOn(at: Place) {
    const { adapter, server } = await replay(dialect, [says(text("Έτοιμο"))]);
    const { receipt } = await at.run(adapter);
    const sent = server.player.requests[0]?.request.messages ?? [];
    return { receipt, sent, requests: server.player.requests.length };
  }

  it(
    "a call that began and got no result",
    async () => {
      const { at } = await dieAfter(work, { type: "tool_start" });
      const { receipt, sent, requests } = await goOn(at);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(requests).toBe(1);
      expect(whyNotWhole(sent)).toBeNull();
    },
    SLOW,
  );

  it(
    "a call that was answered by nobody, and never began",
    async () => {
      const { at } = await dieAfter(work, { phase: "answer" });
      const { receipt, sent, requests } = await goOn(at);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(requests).toBe(1);
      expect(whyNotWhole(sent)).toBeNull();
    },
    SLOW,
  );

  it(
    "a result that the record has twice",
    async () => {
      const { at } = await dieAfter(work, { type: "tool_result" });
      await resultIn(at, "r1", 0, "δεύτερο");
      const { receipt, sent, requests } = await goOn(at);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(requests).toBe(1);
      expect(whyNotWhole(sent)).toBeNull();
    },
    SLOW,
  );

  it(
    "a result without a call in its answer",
    async () => {
      const { at } = await dieAfter(work, { phase: "answer" });
      await resultIn(at, "ghost", 9, "φάντασμα");
      const { receipt, sent, requests } = await goOn(at);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(requests).toBe(1);
      expect(whyNotWhole(sent)).toBeNull();
    },
    SLOW,
  );

  it(
    "a result that names another call than the one at its place",
    async () => {
      const { at } = await dieAfter(work, { phase: "answer" });
      await resultIn(at, "ghost", 0, "φάντασμα");
      const { receipt, sent, requests } = await goOn(at);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(requests).toBe(1);
      expect(whyNotWhole(sent)).toBeNull();
    },
    SLOW,
  );

  it(
    "an answer that the record has twice, so that its calls have no result, is not sent",
    async () => {
      const { at } = await dieAfter(work, { phase: "answer" });
      const [answered] = payloads(await at.events(), "answer");
      const message = JSON.parse(
        await at.store.read(answered?.message as string[]),
      ) as AssistantMessage;
      await new Journal(at.store).answer(message, 1, answered?.use as AttemptUse, null);
      const { receipt, requests } = await goOn(at);
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "context_failed" });
      expect(requests).toBe(0);
    },
    SLOW,
  );

  it("the check itself names a call without a result, and a result without a call", () => {
    expect(whyNotWhole([{ role: "assistant", toolCallId: null, toolCalls: [{ id: "a" }] }])).toBe(
      "calls a have no result at the end",
    );
    expect(
      whyNotWhole([
        { role: "assistant", toolCallId: null, toolCalls: [{ id: "a" }] },
        { role: "tool", toolCallId: "b", toolCalls: [] },
      ]),
    ).toBe("a result for b has no open call");
  });
});
