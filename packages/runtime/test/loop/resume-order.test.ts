/**
 * The first request of a run that goes on after a lost worker has a legal order (edge case row 13: a rival's session retried a
 * "unexpected tool_use_id" refusal for ever). Here the record is cut in the ways that a call can be cut: a call without its result, a
 * result that comes twice, a result without a call, and a result that names another call than the one at its place. What goes out
 * after them is read as the played model got it: each call has its result right behind it, and no result is without its call.
 */
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { SessionTrees } from "../../src/interaction/tree.ts";
import { Journal } from "../../src/loop/journal.ts";
import { readRecorded } from "../../src/loop/resume.ts";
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
import { closePlaces, closeTasks, type Place, payloads, run } from "../support/task.ts";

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
  readonly text?: string;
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
      // For the count of calls that fail the same way it is one call too.
      expect((await readRecorded(await at.store.open(), at.store)).results).toHaveLength(1);
      const { receipt, sent, requests } = await goOn(at);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(requests).toBe(1);
      expect(whyNotWhole(sent)).toBeNull();
      // The model has had the first one.
      const [result] = sent.filter(({ role }) => role === "tool");
      expect(result?.text).toContain("παλιό κείμενο");
      expect(result?.text).not.toContain("δεύτερο");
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

/** A new task in a conversation whose last run was cut off and ended by somebody else (`--continue` after `cancel`). */
describe("the next task of the conversation", () => {
  const began = ["a call that began and got no result", { type: "tool_start" }, null] as const;

  it.each([
    ["openai", ...began],
    ["openai-responses", ...began],
    ["anthropic", ...began],
    ["openai", "an answer of which no call began", { phase: "answer" }, null],
    ["openai", "a result that comes twice", { type: "tool_result" }, ["r1", 0]],
    ["openai", "a result without a call", { phase: "answer" }, ["ghost", 9]],
  ] as const)(
    "through %s with %s goes on in a conversation that a provider takes",
    async (dialect, _name, moment, more) => {
      const { at, system } = await dieAfter({ dialect, turns }, moment);
      if (more !== null) {
        // Whoever opens the run knows its last entry, and what it writes comes after that.
        await at.store.open();
        await resultIn(at, more[0], more[1], "φάντασμα");
      }
      // The run is ended from outside, so nobody writes the missing results. The next one goes on from its last entry.
      await at.cancel();
      const { session_id, project } = at.contract;
      const trees = new SessionTrees(system);
      const tree = await trees.read(session_id);
      const history = await trees.goTo(tree, tree.last?.entry.entry_id ?? "");
      const { adapter, server } = await replay(dialect, [says(text("Έτοιμο"))]);
      const { receipt } = await run(adapter, { contract: { session_id, project }, history });
      expect(receipt.terminal_state).toBe("succeeded");
      expect(server.player.requests).toHaveLength(1);
      const sent = server.player.requests[0]?.request.messages ?? [];
      expect(whyNotWhole(sent)).toBeNull();
      expect(JSON.stringify(sent)).not.toContain("φάντασμα");
      // Nobody went back here, and the call may have changed something.
      const lost = sent.find(({ toolCallId }) => toolCallId === "w1");
      expect(lost?.text).toContain("No result of this call");
      expect(lost?.text).not.toContain("went back");
    },
    SLOW,
  );

  it("with a history that no provider takes ends before any request, with its receipt", async () => {
    const first = await run((await replay("openai", turns())).adapter);
    const events = await first.at.events();
    const [answered] = payloads(events, "answer");
    const open = await first.at.store.read(answered?.message as string[]);
    const entry = events.flatMap(({ payload }) => (payload.entry_id ?? []) as string[]).at(-1);
    const { session_id, project } = first.at.contract;
    const history = { entry: entry ?? "", turn: 9, messages: [JSON.parse(open) as Message] };
    const { adapter, server } = await replay("openai", [says(text("Ποτέ"))]);
    const { receipt } = await run(adapter, { contract: { session_id, project }, history });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "context_failed" });
    expect(server.player.requests).toHaveLength(0);
  });
});
