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

  it.each([
    ["loses the open failure", async () => "Όλα καλά, τα τεστ πέρασαν.", "ERR_SUMMARY_LOST"],
    ["changes a mark", async ({ user }) => mustKeep(user).toLowerCase(), "ERR_LITERAL_DAMAGED"],
    [
      "makes a mark up",
      async ({ user }) => `${mustKeep(user)} ${mustKeep(user).match(/@@LIT_[a-z0-9]+_/)?.[0]}999@@`,
      "ERR_LITERAL_UNKNOWN",
    ],
    ["says nothing", async () => "", "ERR_SUMMARY_EMPTY"],
  ] satisfies [string, Complete, string][])(
    "that %s is rejected",
    async (_what, complete, code) => {
      const result = await by(complete);
      expect(result).toMatchObject({ outcome: "rejected", code });
      expect(result.conversation).toBe(input.conversation);
    },
  );
});
