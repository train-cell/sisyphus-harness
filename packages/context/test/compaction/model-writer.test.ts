/** A summary by a model: its literals are protected, and what it changes or loses is found (plan H6). */
import { describe, expect, it } from "vitest";
import { type CompactionInput, compact } from "../../src/compaction/compact.ts";
import { type Complete, modelWriter } from "../../src/compaction/model-writer.ts";
import { readStateMessage } from "../../src/compaction/state-message.ts";
import { pinnedOf } from "../support/contract.ts";
import { testKernel } from "../support/kernel.ts";
import { FAILURE_HANDLE, usage, user } from "../support/session.ts";

const kernel = testKernel();

const mustKeep = (prompt: string) => /MUST KEEP\n([\s\S]*?)\n\nBEGIN/.exec(prompt)?.[1] ?? "";

/** One compaction with the answers of this model. stands in: a model, whose words are what is judged here. */
async function by(complete: Complete) {
  const { talk, ports } = await kernel.session();
  const input: CompactionInput = {
    conversation: talk(),
    turnIndex: 3,
    keepTokens: 0,
    tokenizerProfileId: "estimate-without-tokenizer",
    usage,
  };
  return { input, ...(await compact(input, ports({ writer: modelWriter(complete) }))) };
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

  it("hears which messages are notes of the program and no words of the person", async () => {
    let prompt = "";
    const writer = modelWriter(async ({ user }) => {
      prompt = user;
      return "Τίποτα.";
    });
    const messages = [
      user("Διόρθωσέ το."),
      user("<notice>\nΟ φάκελος έχει κανόνες.\n</notice>"),
      { ...user("The work is not done yet."), by: "program" as const },
    ];
    await writer(
      { messages, pinned: pinnedOf(), failures: [], moreFailures: 0, maxChars: 1_000 },
      new AbortController().signal,
    );
    expect(prompt).toContain("user:\nΔιόρθωσέ το.");
    expect(prompt.match(/^note of the program, not of the user:$/gm)).toHaveLength(2);
    expect(prompt.match(/^user:$/gm)).toHaveLength(1);
  });

  it("may write Markdown, names and what the messages say in plain words", async () => {
    const result = await by(
      async ({ user }) =>
        `# Περίληψη\n\n1. Ο χρήστης **ψάχνει** μια αποτυχία στο API.\n2. Δεν άλλαξε τίποτα.\n- TypeScript\n\n${mustKeep(user)}`,
    );
    expect(result.outcome).toBe("compacted");
  });

  // stands in: a model that writes something wrong, in one way each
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
      expect(result.conversation).toBe(result.input.conversation);
    },
  );
});
