/** Compaction beside the conversation (plan 7.3): nobody waits for it, and nothing that was said meanwhile is lost. */
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { BackgroundCompaction, type TurnBorder } from "../../src/background/compaction.ts";
import { coveredBy } from "../../src/compaction/cut.ts";
import { readStateMessage } from "../../src/compaction/state-message.ts";
import { extractSummary, type SummaryWriter } from "../../src/compaction/summary.ts";
import type { ContextMessage } from "../../src/messages.ts";
import { Room } from "../../src/slots/reserve.ts";
import { pinnedOf } from "../support/contract.ts";
import {
  conversationOf,
  FAILURE_HANDLE,
  MemoryHandoffs,
  portsOf,
  says,
  type TestPorts,
  usage,
  user,
  work,
} from "../support/session.ts";

const WINDOW = 32_000;
const POLICY = { trigger_ratio: 0.8, template_id: "handoff-1", procedural_allowance_tokens: 600 };

/** A turn border at which so many tokens of the window are taken. */
function border(
  messages: readonly ContextMessage[],
  { used = 0.85, turn = 1, ports = portsOf(), sessionId = "session-1", epoch = 0 } = {},
): TurnBorder {
  const tokens = Math.floor(WINDOW * used);
  const room = new Room({
    window: WINDOW,
    budgets: { ...usage, history: tokens },
    usage,
    left: WINDOW - tokens,
    included: [],
    omitted: [],
  });
  const conversation = conversationOf([...messages], { sessionId, epoch });
  const input = {
    conversation,
    turnIndex: turn,
    keepTokens: 100,
    tokenizerProfileId: "letters",
    usage: { ...usage, history: 6_000 },
  };
  return { room, policy: POLICY, input, ports };
}

/** A writer that writes when it is told to. */
function slowWriter(writer: SummaryWriter = extractSummary) {
  const asked: { signal: AbortSignal; messages: readonly ContextMessage[] }[] = [];
  let go: () => void = () => {};
  let gate = new Promise<void>((resolve) => {
    go = resolve;
  });
  return {
    asked,
    finish: () => go(),
    again: () => {
      gate = new Promise<void>((resolve) => {
        go = resolve;
      });
    },
    write: (async (input, signal) => {
      asked.push({ signal, messages: input.messages });
      await gate;
      return writer(input, signal);
    }) satisfies SummaryWriter,
  };
}

const opened: BackgroundCompaction[] = [];
const background = (options: ConstructorParameters<typeof BackgroundCompaction>[0]) => {
  const one = new BackgroundCompaction(options);
  opened.push(one);
  return one;
};
afterEach(() => {
  for (const one of opened.splice(0)) one.stop();
});
/** Lets everything run that waits for nothing outside. */
const settle = () => sleep(5);

describe("a compaction beside the conversation", () => {
  it("begins at the point of the policy and lets the turn go on at once", async () => {
    const writer = slowWriter();
    const compaction = background({ writer: writer.write });
    expect(await compaction.atBorder(border(work(), { used: 0.79 }))).toBeNull();
    await settle();
    expect(writer.asked).toHaveLength(0);
    expect(await compaction.atBorder(border(work(), { used: 0.8 }))).toBeNull();
    await settle();
    expect(writer.asked).toHaveLength(1);
    expect(compaction.isWorking).toBe(true);
  });

  it("keeps a message that was typed while it worked, word for word and in its place", async () => {
    const ports = portsOf();
    const writer = slowWriter();
    const compaction = background({ writer: writer.write });
    const before = work();
    expect(await compaction.atBorder(border(before, { ports }))).toBeNull();
    await settle();
    const typed = [user("Στάσου: άλλαξε μόνο το «src/totals.py» 🐑"), says("Εντάξει, μόνο αυτό.")];
    const during = [...before, ...typed];
    // It still works, so the next turn goes on with everything.
    expect(await compaction.atBorder(border(during, { ports, turn: 2 }))).toBeNull();
    expect(writer.asked).toHaveLength(1);
    writer.finish();
    await settle();
    const after = [...during, user("και τρέξε τα τεστ")];
    const result = await compaction.atBorder(border(after, { ports, turn: 3 }));
    if (result?.outcome !== "compacted") throw new Error(JSON.stringify(result));
    const { messages } = result.conversation;
    expect(messages.slice(-3)).toEqual(after.slice(-3));
    const state = readStateMessage(messages[0]);
    const covered = coveredBy(state?.summary ?? "", after) ?? 0;
    // The summary covers exactly what the writer read, and everything after it stands there as it was.
    expect(after.slice(0, covered)).toEqual(writer.asked[0]?.messages);
    expect(messages.slice(1)).toEqual(after.slice(covered));
    expect(state?.summary).toContain(FAILURE_HANDLE);
    expect(result.diff.all_pinned_match).toBe(true);
    expect(result.afterTokens).toBeLessThan(result.beforeTokens);
    expect(ports.handoffs.all).toHaveLength(1);
    expect(ports.snapshots.all.get(3)?.conversation).toBe(result.conversation);
    expect(compaction.isWorking).toBe(false);
  });

  it("stores nothing before the swap", async () => {
    const ports = portsOf();
    const compaction = background({ writer: extractSummary });
    await compaction.atBorder(border(work(), { ports }));
    await settle();
    expect([ports.handoffs.all, ports.snapshots.all.size]).toEqual([[], 0]);
  });

  it("is dropped and done again when the conversation is another one by now", async () => {
    const ports = portsOf();
    const writer = slowWriter();
    const notes: string[] = [];
    const compaction = background({ writer: writer.write, note: (text) => notes.push(text) });
    await compaction.atBorder(border(work(), { ports }));
    await settle();
    writer.finish();
    await settle();
    // Somebody went back in the session and took another path.
    const other = [...work().slice(0, -3), user("άσε το, κάνε κάτι άλλο"), says("Ναι.")];
    expect(await compaction.atBorder(border(other, { ports, turn: 2 }))).toBeNull();
    expect(ports.handoffs.all).toEqual([]);
    expect(notes).toEqual([expect.stringContaining("another conversation")]);
    await settle();
    expect(writer.asked).toHaveLength(2);
    const result = await compaction.atBorder(border(other, { ports, turn: 3 }));
    expect(result?.outcome).toBe("compacted");
    expect(result?.conversation.messages.at(-2)).toEqual(other.at(-2));
  });

  it("does not take the summary of another session or of an earlier epoch", async () => {
    for (const other of [{ sessionId: "session-2" }, { epoch: 4 }]) {
      const ports = portsOf();
      const compaction = background({ writer: extractSummary });
      await compaction.atBorder(border(work(), { ports }));
      await settle();
      expect(await compaction.atBorder(border(work(), { ports, turn: 2, ...other }))).toBeNull();
      expect(ports.handoffs.all).toEqual([]);
    }
  });
});

describe("a compaction beside the conversation that goes wrong", () => {
  const rejects = async (writer: SummaryWriter, code: string, ports: TestPorts = portsOf()) => {
    const compaction = background({ writer, limitMs: 30 });
    const given = work();
    expect(await compaction.atBorder(border(given, { ports }))).toBeNull();
    await sleep(60);
    const result = await compaction.atBorder(border(given, { ports, turn: 2 }));
    expect(result).toMatchObject({ outcome: "rejected", code });
    expect(result?.conversation.messages).toEqual(given);
    return compaction;
  };

  it("keeps the conversation when the writer fails, and does not ask it again at every turn", async () => {
    let asked = 0;
    const failing: SummaryWriter = async () => {
      asked += 1;
      throw new Error("the server is gone");
    };
    const compaction = await rejects(failing, "ERR_COMPACTION_WRITER");
    for (const turn of [3, 4, 5]) await compaction.atBorder(border(work(), { turn }));
    await settle();
    expect(asked).toBe(1);
    // The window goes on filling up, so another try is worth it.
    await compaction.atBorder(border(work(), { turn: 6, used: 0.95 }));
    await settle();
    expect(asked).toBe(2);
  });

  it("gives up on a writer that takes too long, also when it listens to nobody", async () => {
    let seen: AbortSignal | null = null;
    const deaf: SummaryWriter = (_input, signal) => {
      seen = signal;
      return new Promise(() => {});
    };
    await rejects(deaf, "ERR_COMPACTION_SLOW");
    expect((seen as AbortSignal | null)?.aborted).toBe(true);
  });

  it.each([
    ["ERR_SUMMARY_EMPTY", " "],
    ["ERR_SUMMARY_LOST", "Όλα καλά."],
    ["ERR_SUMMARY_TOO_LONG", "x".repeat(19_001)],
  ])("keeps the conversation after %s", async (code, summary) => {
    const ports = portsOf();
    await rejects(async () => summary, code, ports);
    expect(ports.handoffs.all).toEqual([]);
  });

  it("keeps the conversation when a pinned field is another one after the swap", async () => {
    let branch = 0;
    // Every look finds another branch, so the state in the new conversation is never the one of now.
    const readState = async () => ({ ...pinnedOf(), git_branch: `branch-${branch++}` });
    await rejects(extractSummary, "ERR_PINNED_LOST", portsOf({ readState }));
  });

  it("keeps the conversation when the record cannot take the handoff", async () => {
    const handoffs = new MemoryHandoffs();
    handoffs.save = async () => {
      throw Object.assign(new Error("the kernel is gone"), { code: "ERR_CLOSED" });
    };
    await rejects(extractSummary, "ERR_CLOSED", portsOf({ handoffs }));
  });

  it("pins the state of now and not the one from the beginning", async () => {
    let branch = "main";
    const readState = async () => ({ ...pinnedOf(), git_branch: branch });
    const ports = portsOf({ readState });
    const compaction = background({ writer: extractSummary });
    await compaction.atBorder(border(work(), { ports }));
    await settle();
    branch = "fix/λεπτά";
    const result = await compaction.atBorder(border(work(), { ports, turn: 2 }));
    expect(result?.outcome).toBe("compacted");
    const state = readStateMessage(result?.conversation.messages[0]);
    expect(JSON.parse(state?.pinnedText ?? "{}")).toMatchObject({ git_branch: "fix/λεπτά" });
  });
});

describe("a window that is full before the summary is there", () => {
  it("waits a moment for the summary", async () => {
    const writer = slowWriter();
    const compaction = background({ writer: writer.write, patienceMs: 5_000 });
    await compaction.atBorder(border(work()));
    await settle();
    const turn = compaction.atBorder(border(work(), { used: 1.01, turn: 2 }));
    await settle();
    writer.finish();
    expect((await turn)?.outcome).toBe("compacted");
    expect(writer.asked).toHaveLength(1);
  });

  it("is compacted by the rules when the summary does not come", async () => {
    const writer = slowWriter();
    const compaction = background({ writer: writer.write, patienceMs: 20 });
    await compaction.atBorder(border(work()));
    await settle();
    const result = await compaction.atBorder(border(work(), { used: 1.01, turn: 2 }));
    expect(result?.outcome).toBe("compacted");
    expect(writer.asked[0]?.signal.aborted).toBe(true);
  });

  it("is compacted at once when nothing was begun", async () => {
    const writer = slowWriter();
    const compaction = background({ writer: writer.write });
    const result = await compaction.atBorder(border(work(), { used: 1.2 }));
    expect(result?.outcome).toBe("compacted");
    expect(writer.asked).toHaveLength(0);
  });

  it.each([
    ["lost what has to stay", async () => "Όλα καλά."],
    ["was made by nobody", () => Promise.reject(new Error("the server is gone"))],
  ])("is compacted by the rules when the summary %s", async (_name, writer: SummaryWriter) => {
    const ports = portsOf();
    const compaction = background({ writer });
    await compaction.atBorder(border(work(), { ports }));
    await settle();
    // With the whole conversation the next request would not fit, so there is nothing to go on with.
    const result = await compaction.atBorder(border(work(), { ports, used: 1.01, turn: 2 }));
    expect(result?.outcome).toBe("compacted");
    expect(ports.handoffs.all).toHaveLength(1);
    expect(readStateMessage(result?.conversation.messages[0])?.summary).toContain(FAILURE_HANDLE);
  });

  it("does not take a summary beside which the new messages do not fit", async () => {
    const compaction = background({ writer: extractSummary });
    const given = work();
    await compaction.atBorder(border(given));
    await settle();
    // Results of 28,000 tokens came meanwhile. With them only a new summary leaves enough room.
    const large = [...given, user("x".repeat(110_000)), says("Διάβασα."), user("συνέχισε")];
    const ports = portsOf();
    const at = border(large, { used: 1.3, turn: 2, ports });
    const result = await compaction.atBorder({
      ...at,
      input: { ...at.input, usage: { ...usage, history: 37_000 } },
    });
    expect(result?.outcome).toBe("compacted");
    expect(result?.outcome === "compacted" && result.afterTokens).toBeLessThan(8_000);
  });
});

describe("more than one", () => {
  it("two workers of one session write one handoff and go on with the same conversation", async () => {
    const handoffs = new MemoryHandoffs();
    const both = [1, 2].map(() => ({
      compaction: background({ writer: extractSummary }),
      ports: portsOf({ handoffs }),
    }));
    for (const { compaction, ports } of both) await compaction.atBorder(border(work(), { ports }));
    await settle();
    const [one, two] = await Promise.all(
      both.map(({ compaction, ports }) => compaction.atBorder(border(work(), { ports, turn: 2 }))),
    );
    expect([one?.outcome, two?.outcome]).toEqual(["compacted", "compacted"]);
    expect(handoffs.all).toHaveLength(1);
    expect(one?.conversation.digest).toBe(two?.conversation.digest);
  });

  it("goes on after the first one: the second summary covers the first", async () => {
    const ports = portsOf();
    const compaction = background({ writer: extractSummary });
    await compaction.atBorder(border(work(), { ports }));
    await settle();
    const first = await compaction.atBorder(border(work(), { ports, turn: 2 }));
    const more = [...(first?.conversation.messages ?? []), ...work(4)];
    await compaction.atBorder(border(more, { ports, turn: 3, epoch: 1 }));
    await settle();
    const second = await compaction.atBorder(border(more, { ports, turn: 4, epoch: 1 }));
    expect(second?.outcome).toBe("compacted");
    expect(ports.handoffs.all.map(({ epoch }) => epoch)).toEqual([1, 2]);
  });
});

describe("the end of a run", () => {
  it("stops the writer, and nothing begins after it", async () => {
    const writer = slowWriter();
    const compaction = background({ writer: writer.write });
    await compaction.atBorder(border(work()));
    await settle();
    compaction.stop();
    expect(writer.asked[0]?.signal.aborted).toBe(true);
    expect(await compaction.atBorder(border(work(), { turn: 2 }))).toBeNull();
    await settle();
    expect(writer.asked).toHaveLength(1);
  });

  it("throws when the run itself was cancelled in the middle of the swap", async () => {
    const compaction = background({ writer: extractSummary });
    await compaction.atBorder(border(work()));
    await settle();
    const ports = portsOf({ signal: AbortSignal.abort(new Error("cancelled")) });
    await expect(compaction.atBorder(border(work(), { ports, turn: 2 }))).rejects.toThrow(
      "cancelled",
    );
  });
});
