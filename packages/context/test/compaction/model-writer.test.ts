/** A summary by a model: its literals are protected, and what it changes or loses is found (plan H6). */
import { describe, expect, it } from "vitest";
import { type CompactionInput, compact } from "../../src/compaction/compact.ts";
import { type Complete, modelWriter } from "../../src/compaction/model-writer.ts";
import { readStateMessage } from "../../src/compaction/state-message.ts";
import { conversationOf, FAILURE_HANDLE, portsOf, usage } from "../support/session.ts";

const input: CompactionInput = {
  conversation: conversationOf(),
  turnIndex: 3,
  keepTokens: 0,
  tokenizerProfileId: "letters",
  usage,
};

const mustKeep = (prompt: string) => /MUST KEEP\n([\s\S]*?)\n\nBEGIN/.exec(prompt)?.[1] ?? "";

async function by(complete: Complete) {
  return compact(input, portsOf({ writer: modelWriter(complete) }));
}

describe("a model that writes the summary", () => {
  it("sees marks and no paths, and the paths are right in the end", async () => {
    let prompt = "";
    const result = await by(async ({ system, user }) => {
      prompt = user;
      expect(system).toContain("Greek");
      return `Ο χρήστης ψάχνει μια αποτυχία.\n${mustKeep(user)}`;
    });
    expect(prompt).toContain("Δες γιατί σπάει το τεστ");
    expect(prompt).not.toContain("src/totals.py");
    expect(prompt).not.toContain(FAILURE_HANDLE);
    expect(result.outcome).toBe("compacted");
    const summary = readStateMessage(result.conversation.messages[0])?.summary ?? "";
    expect(summary).toContain("src/totals.py:42");
    expect(summary).toContain(FAILURE_HANDLE);
    expect(summary).not.toContain("@@LIT_");
  });

  it("may write Markdown, names and what the messages say in plain words", async () => {
    const result = await by(
      async ({ user }) =>
        `# Περίληψη\n\n1. Ο χρήστης **ψάχνει** μια αποτυχία στο API.\n2. Δεν άλλαξε τίποτα.\n- TypeScript\n\n${mustKeep(user)}`,
    );
    expect(result.outcome).toBe("compacted");
  });

  it.each([
    ["loses the open failure", async () => "Όλα καλά, τα τεστ πέρασαν.", "ERR_SUMMARY_LOST"],
    ["changes a mark", async ({ user }) => mustKeep(user).toLowerCase(), "ERR_LITERAL_DAMAGED"],
    [
      "makes a mark up",
      async ({ user }) => `${mustKeep(user)} ${mustKeep(user).match(/@@LIT_[a-z0-9]+_/)?.[0]}999@@`,
      "ERR_LITERAL_UNKNOWN",
    ],
    ["says nothing", async () => "", "ERR_SUMMARY_EMPTY"],
    ...[
      "Το λάθος είναι στο src/other.py.",
      "Το σύνολο ήταν 1251.",
      "The limit is 71 requests.",
      "Ο χρήστης είπε «άλλαξε τα πάντα».",
      "Τρέξε το `rm -r build`.",
      "Use --force next time.",
      "See https://example.com/fix for it.",
      "Κάλεσε το delete_all στο τέλος.",
    ].map(
      (lie) =>
        [
          `makes something up: ${lie}`,
          async ({ user }: { user: string }) => `${lie}\n${mustKeep(user)}`,
          "ERR_SUMMARY_INVENTED",
        ] as [string, Complete, string],
    ),
  ] satisfies [string, Complete, string][])(
    "that %s is rejected",
    async (_what, complete, code) => {
      const result = await by(complete);
      expect(result).toMatchObject({ outcome: "rejected", code });
      expect(result.conversation).toBe(input.conversation);
    },
  );
});
