/** A session for the tests: a counter without a kernel, stores in memory, and messages of a short piece of work. */
import type { ModelInfo } from "@harness/runtime";
import type { CompactionPorts } from "../../src/compaction/compact.ts";
import type { Handoff, HandoffStore, NewHandoff } from "../../src/compaction/handoffs.ts";
import type { SnapshotInput, SnapshotStore } from "../../src/compaction/snapshots.ts";
import { extractSummary } from "../../src/compaction/summary.ts";
import { Conversation } from "../../src/conversation.ts";
import type { Counted, TokenCounter } from "../../src/counting/counter.ts";
import { ContextError } from "../../src/errors.ts";
import type { ContextMessage } from "../../src/messages.ts";
import { buildPrefix } from "../../src/prefix/prefix.ts";
import type { ContextUsage } from "../../src/slots/reserve.ts";
import type { PinnedState } from "../../src/state.ts";
import { pinnedOf } from "./contract.ts";

export const START = Date.parse("2026-03-02T10:00:00.000Z");

export const model: ModelInfo = {
  id: "replay-model",
  contextWindow: 32_000,
  maxOutputTokens: 4_096,
  price: null,
};

/** One token for four letters, and an eighth more as the bound. */
export const letterCounter: TokenCounter = {
  async count(text: string): Promise<Counted> {
    const tokens = Math.ceil(text.length / 4);
    return {
      available: true,
      count: {
        tokens,
        method: "estimated",
        upper_bound: Math.ceil(tokens * 1.125),
        error_margin_pct: 12.5,
        profile_id: "letters",
      },
    };
  },
};

export const user = (content: string, at = 0): ContextMessage => ({
  role: "user",
  content,
  timestamp: START + at,
});
export const says = (text: string, at = 0): ContextMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  timestamp: START + at,
});
export const calls = (id: string, name: string, args: unknown, at = 0): ContextMessage => ({
  role: "assistant",
  content: [{ type: "toolCall", id, name, arguments: args }],
  timestamp: START + at,
});
export const result = (
  id: string,
  name: string,
  text: string,
  isError = false,
  at = 0,
): ContextMessage => ({
  role: "toolResult",
  toolCallId: id,
  toolName: name,
  content: [{ type: "text", text }],
  isError,
  timestamp: START + at,
});

export const FAILURE_HANDLE = `evidence://${"ab".repeat(32)}`;
export const FAILURE = [
  "FAILED tests/test_totals.py::test_cents - AssertionError: 1249 != 1250",
  "src/totals.py:42: AssertionError",
  `All of it: ${FAILURE_HANDLE}`,
].join("\n");

/** A piece of work in Greek with one failure that is still open and one that was repaired. */
export function work(rounds = 6): ContextMessage[] {
  const filler = "Αυτό το κομμάτι του αρχείου μιλάει για τα σύνολα και τα λεπτά. ".repeat(30);
  const messages: ContextMessage[] = [user("Δες γιατί σπάει το τεστ, χωρίς αλλαγές")];
  for (let round = 0; round < rounds; round += 1) {
    messages.push(
      calls(`r${round}`, "read", { path: `src/part_${round}.py` }),
      result(`r${round}`, "read", filler),
    );
  }
  messages.push(
    calls("bad", "bash", { command: "python -m mypy src" }),
    result("bad", "bash", "src/part_1.py:7: error: TS2322 wrong type", true),
    calls("good", "bash", { command: "python -m mypy src" }),
    result("good", "bash", "Success"),
    calls("test", "bash", { command: "pytest -q" }),
    result("test", "bash", FAILURE, true),
    says("Το τεστ σπάει στη γραμμή 42, επειδή τα λεπτά στρογγυλεύονται."),
    user("συνέχισε"),
    says("Κοιτάζω πού γίνεται η στρογγυλοποίηση."),
  );
  return messages;
}

export function conversationOf(
  messages = work(),
  extra: Partial<{ sessionId: string; epoch: number }> = {},
) {
  return new Conversation({
    sessionId: "session-1",
    model,
    effort: null,
    prefix: buildPrefix({ version: "policy-3.1", system: "Απάντα στη γλώσσα του χρήστη." }),
    messages,
    ...extra,
  });
}

export const usage: ContextUsage = {
  system: 100,
  procedural: 0,
  working: 50,
  skills: 0,
  history: 0,
  output_reserve: 4_000,
};

export class MemoryHandoffs implements HandoffStore {
  readonly all: Handoff[] = [];

  async latest(sessionId: string): Promise<Handoff | null> {
    const mine = this.all.filter((handoff) => handoff.sessionId === sessionId);
    return mine.sort((a, b) => a.epoch - b.epoch).at(-1) ?? null;
  }

  async save(given: NewHandoff): Promise<Handoff | null> {
    const there = this.all.find(
      ({ sessionId, epoch }) => sessionId === given.sessionId && epoch === given.epoch,
    );
    if (there !== undefined) {
      const same =
        JSON.stringify([there.pinned, there.summary]) ===
        JSON.stringify([given.pinned, given.summary]);
      return same ? there : null;
    }
    const createdAt = new Date(START + this.all.length * 1000).toISOString();
    const saved = {
      ...structuredClone(given),
      handoffId: `handoff-${this.all.length + 1}`,
      createdAt,
    };
    this.all.push(saved);
    return saved;
  }
}

export class MemorySnapshots implements SnapshotStore {
  readonly all = new Map<number, SnapshotInput>();

  async save(input: SnapshotInput): Promise<void> {
    const there = this.all.get(input.turnIndex);
    const same = there?.conversation.digest === input.conversation.digest;
    if (there !== undefined && !same) throw new ContextError("ERR_TURN_TAKEN", "another context");
    this.all.set(input.turnIndex, input);
  }

  async restore({ turnIndex }: { turnIndex: number }): Promise<Conversation | null> {
    return this.all.get(turnIndex)?.conversation ?? null;
  }
}

export interface TestPorts extends CompactionPorts {
  readonly handoffs: MemoryHandoffs;
  readonly snapshots: MemorySnapshots;
}

export function portsOf(
  extra: Partial<TestPorts> = {},
  state: PinnedState = pinnedOf(),
): TestPorts {
  return {
    readState: async () => state,
    handoffs: new MemoryHandoffs(),
    snapshots: new MemorySnapshots(),
    counter: letterCounter,
    writer: extractSummary,
    ...extra,
  };
}

export const flagRow = (flag_id: string, value: boolean, model_id = "*") => ({
  flag_id,
  model_id,
  value: { kind: "switch" as const, value },
  default_value: { kind: "switch" as const, value: false },
  proven_benefit: false,
  times_fired_30d: 0,
  updated_at: "2026-03-01T00:00:00Z",
});
