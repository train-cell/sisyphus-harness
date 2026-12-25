/** The messages of a short piece of work, and the conversation that they make. */
import type { ModelInfo } from "@harness/runtime";
import { Conversation } from "../../src/conversation.ts";
import type { ContextMessage } from "../../src/messages.ts";
import { buildPrefix } from "../../src/prefix/prefix.ts";
import type { ContextUsage } from "../../src/slots/reserve.ts";

export const START = Date.parse("2026-03-02T10:00:00.000Z");

export const model: ModelInfo = {
  id: "replay-model",
  contextWindow: 32_000,
  maxOutputTokens: 4_096,
  price: null,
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

export const flagRow = (flag_id: string, value: boolean, model_id = "*") => ({
  flag_id,
  model_id,
  value: { kind: "switch" as const, value },
  default_value: { kind: "switch" as const, value: false },
  proven_benefit: false,
  times_fired_30d: 0,
  updated_at: "2026-03-01T00:00:00Z",
});
