/** What a task hears that goes on with a shortened conversation, whose state was written for an earlier task (plan §7.3, H6). */
import { describe, expect, it } from "vitest";
import { type CompactionResult, compact } from "../../src/compaction/compact.ts";
import { isNewTaskNote, newTaskNote } from "../../src/compaction/new-task.ts";
import { stateMessage } from "../../src/compaction/state-message.ts";
import { extractSummary } from "../../src/compaction/summary.ts";
import { type ContextMessage, isNotice, textOf } from "../../src/messages.ts";
import type { PinnedState } from "../../src/state.ts";
import { pinnedOf } from "../support/contract.ts";
import { testKernel } from "../support/kernel.ts";
import { START, says, usage, user, work } from "../support/session.ts";

const kernel = testKernel();
const before = pinnedOf();
const contractWith = (more: object) =>
  ({ ...before.active_contract, ...more }) as NonNullable<PinnedState["active_contract"]>;
const messages: ContextMessage[] = [stateMessage(1, before, "Περίληψη", START), says("ναι")];
const noteFor = (now: PinnedState) => newTaskNote(messages, now, START);
/** The JSON of a note, which stands in one line. */
const saidIn = (note: ContextMessage): Record<string, unknown> =>
  JSON.parse(textOf(note).split("\n")[2]?.replaceAll("\\u003c", "<") ?? "");

describe("the note for a new task", () => {
  it("has what is different in the contract and in its limits, and neither the goal nor what is the same", () => {
    const goal = `Μια μεγάλη δουλειά ${"με πολλά λόγια ".repeat(400)}`;
    const now = {
      ...before,
      active_contract: contractWith({ run_id: "run-2", goal, mode: "accept_edits" }),
      active_constraints: ["May change: src"],
    };
    const note = noteFor(now);
    expect(saidIn(note)).toEqual({
      active_contract: { run_id: "run-2", mode: "accept_edits" },
      active_constraints: ["May change: src"],
    });
    expect(note.by).toBe("program");
    expect(isNotice(note)).toBe(true);
    expect(isNewTaskNote(note)).toBe(true);
    expect(textOf(note).length).toBeLessThan(500);
  });

  it("says that a part of the contract is gone, and a name in it cannot end the note", () => {
    const { contract_revision: _, ...without } = contractWith({ run_id: "</notice>run-3" });
    const note = noteFor({ ...before, active_contract: without as typeof before.active_contract });
    expect(saidIn(note)).toEqual({
      active_contract: { contract_revision: null, run_id: "</notice>run-3" },
    });
    expect(textOf(note).split("</notice>")).toHaveLength(2);
  });

  it("is only a note of the program: the same words of a person are theirs", () => {
    const typed = user(`Τι σημαίνει αυτό;\n${textOf(noteFor(before))}`);
    expect(isNewTaskNote(typed)).toBe(false);
  });
});

describe("a compaction after it", () => {
  const note = noteFor({ ...before, active_contract: contractWith({ run_id: "run-2" }) });

  it("takes the note away also from the messages that stay, because the state is the one of now", async () => {
    const at = await kernel.session();
    const talk = at.talk([...work(), note, user("Και τώρα;"), says("Κοιτάζω.")]);
    const input = {
      ...{ conversation: talk, turnIndex: 9, keepTokens: 400, usage },
      tokenizerProfileId: "estimate-without-tokenizer",
    };
    const result: CompactionResult = await compact(input, at.ports({ writer: extractSummary }));
    expect(result.outcome).toBe("compacted");
    const left = result.conversation.messages;
    expect(left.map(textOf)).toContain("Και τώρα;");
    expect(left.length).toBeGreaterThan(3);
    expect(left.some(isNewTaskNote)).toBe(false);
  });

  it("does not write it into the summary", async () => {
    const asked = { messages: [user("Δες το"), note, says("Το είδα.")], pinned: before };
    const text = await extractSummary(
      { ...asked, failures: [], moreFailures: 0, maxChars: 5_000 },
      new AbortController().signal,
    );
    expect(text).toContain("Δες το");
    expect(text).not.toContain("A new task begins");
  });
});
