/** Compaction beside the conversation (plan 7.3): nobody waits for it, and nothing that was said meanwhile is lost. */
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { BackgroundCompaction, type TurnBorder } from "../../src/background/compaction.ts";
import { coveredBy, sizesOf } from "../../src/compaction/cut.ts";
import { KernelHandoffs } from "../../src/compaction/handoffs.ts";
import { readStateMessage } from "../../src/compaction/state-message.ts";
import { extractSummary, type SummaryWriter } from "../../src/compaction/summary.ts";
import type { ContextMessage } from "../../src/messages.ts";
import { Room } from "../../src/slots/reserve.ts";
import { pinnedOf } from "../support/contract.ts";
import { type Session, testKernel, until } from "../support/kernel.ts";
import { FAILURE_HANDLE, says, usage, user, work } from "../support/session.ts";

const WINDOW = 32_000;
const POLICY = { trigger_ratio: 0.8, template_id: "handoff-1", procedural_allowance_tokens: 600 };
const kernel = testKernel();

/** The turn borders of one session, with its handoffs and its turns in the kernel. */
async function scene(extra: Parameters<Session["ports"]>[0] = {}) {
  const session = await kernel.session();
  const ports = session.ports(extra);
  /** A turn border at which so many tokens of the window are taken. */
  const border = (
    messages: readonly ContextMessage[],
    { used = 0.85, turn = 1, epoch = 0, history = 6_000, ports: own = ports } = {},
  ): TurnBorder => {
    const tokens = Math.floor(WINDOW * used);
    const room = new Room({
      window: WINDOW,
      budgets: { ...usage, history: tokens },
      usage,
      left: WINDOW - tokens,
      included: [],
      omitted: [],
    });
    const input = {
      conversation: session.talk(messages, epoch),
      turnIndex: turn,
      keepTokens: 100,
      tokenizerProfileId: "estimate-without-tokenizer",
      usage: { ...usage, history },
    };
    return { room, policy: POLICY, input, ports: own };
  };
  return { ...session, border };
}

/**
 * A writer that notes what it was asked and when it has ended. A summary by a model takes long, and this one can wait until it
 * is told to go on. What it writes comes from the real writer by rules, or from the test as the words of a bad model.
 */
function watched(writer: SummaryWriter = extractSummary, isSlow = false) {
  const asked: { signal: AbortSignal; messages: readonly ContextMessage[] }[] = [];
  const gate = Promise.withResolvers<void>();
  if (!isSlow) gate.resolve();
  let ended = 0;
  // watches: the summary that is asked for, and gives it back when the test says so.
  const write: SummaryWriter = async (input, signal) => {
    asked.push({ signal, messages: input.messages });
    try {
      await gate.promise;
      return await writer(input, signal);
    } finally {
      ended += 1;
    }
  };
  const begun = (count = 1) => until(() => asked.length >= count);
  return {
    asked,
    write,
    begun,
    /** So many summaries are there, and the compaction has taken the last one. */
    done: async (count = 1) => {
      gate.resolve();
      await until(() => ended >= count);
      await settle();
    },
  };
}
const slowWriter = () => watched(extractSummary, true);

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
/** Longer than the kernel needs to count the messages. What should not begin would have begun after it. */
const quiet = () => sleep(200);

describe("a compaction beside the conversation", () => {
  it("begins at the point of the policy and lets the turn go on at once", async () => {
    const { border } = await scene();
    const writer = slowWriter();
    const compaction = background({ writer: writer.write });
    expect(await compaction.atBorder(border(work(), { used: 0.79 }))).toBeNull();
    await quiet();
    expect(writer.asked).toHaveLength(0);
    expect(await compaction.atBorder(border(work(), { used: 0.8 }))).toBeNull();
    await writer.begun();
    expect(writer.asked).toHaveLength(1);
    expect(compaction.isWorking).toBe(true);
  });

  it("keeps a message that was typed while it worked, word for word and in its place", async () => {
    const { border, handoffs, restored } = await scene();
    const writer = slowWriter();
    const compaction = background({ writer: writer.write });
    const before = work();
    expect(await compaction.atBorder(border(before))).toBeNull();
    await writer.begun();
    const typed = [user("Στάσου: άλλαξε μόνο το «src/totals.py» 🐑"), says("Εντάξει, μόνο αυτό.")];
    const during = [...before, ...typed];
    // It still works, so the next turn goes on with everything.
    expect(await compaction.atBorder(border(during, { turn: 2 }))).toBeNull();
    expect(writer.asked).toHaveLength(1);
    await writer.done();
    const after = [...during, user("και τρέξε τα τεστ")];
    const result = await compaction.atBorder(border(after, { turn: 3 }));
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
    expect(handoffs()).toEqual([1]);
    expect((await restored(3))?.digest).toBe(result.conversation.digest);
    expect(compaction.isWorking).toBe(false);
  });

  it("stores nothing before the swap", async () => {
    const { border, handoffs, turn } = await scene();
    const writer = watched();
    await background({ writer: writer.write }).atBorder(border(work()));
    await writer.done();
    expect([handoffs(), await turn(1)]).toEqual([[], null]);
  });

  it("is dropped and done again when the conversation is another one by now", async () => {
    const { border, handoffs } = await scene();
    const writer = slowWriter();
    const notes: string[] = [];
    const compaction = background({ writer: writer.write, note: (text) => notes.push(text) });
    await compaction.atBorder(border(work()));
    await writer.done();
    // Somebody went back in the session and took another path.
    const other = [...work().slice(0, -3), user("άσε το, κάνε κάτι άλλο"), says("Ναι.")];
    expect(await compaction.atBorder(border(other, { turn: 2 }))).toBeNull();
    expect(handoffs()).toEqual([]);
    expect(notes).toEqual([expect.stringContaining("another conversation")]);
    await writer.done(2);
    expect(writer.asked).toHaveLength(2);
    const result = await compaction.atBorder(border(other, { turn: 3 }));
    expect(result?.outcome).toBe("compacted");
    expect(result?.conversation.messages.at(-2)).toEqual(other.at(-2));
  });

  it("does not take the summary of another session or of an earlier epoch", async () => {
    for (const epoch of [0, 4]) {
      const mine = await scene();
      const other = epoch === 0 ? await scene() : mine;
      const writer = watched();
      const compaction = background({ writer: writer.write });
      await compaction.atBorder(mine.border(work()));
      await writer.done();
      expect(await compaction.atBorder(other.border(work(), { turn: 2, epoch }))).toBeNull();
      expect([...mine.handoffs(), ...other.handoffs()]).toEqual([]);
    }
  });
});

describe("a compaction beside the conversation that goes wrong", () => {
  const rejects = async (writer: SummaryWriter, code: string, own?: Scene) => {
    const at = own ?? (await scene());
    const seen = watched(writer);
    const compaction = background({ writer: seen.write });
    const given = work();
    expect(await compaction.atBorder(at.border(given))).toBeNull();
    await seen.done();
    const result = await compaction.atBorder(at.border(given, { turn: 2 }));
    expect(result).toMatchObject({ outcome: "rejected", code });
    expect(result?.conversation.messages).toEqual(given);
    return { ...at, compaction, seen };
  };
  type Scene = Awaited<ReturnType<typeof scene>>;

  it("keeps the conversation when the writer fails, and does not ask it again at every turn", async () => {
    // stands in: a model whose server is gone
    const failing: SummaryWriter = async () => {
      throw new Error("the server is gone");
    };
    const { compaction, border, seen } = await rejects(failing, "ERR_COMPACTION_WRITER");
    for (const turn of [3, 4, 5]) await compaction.atBorder(border(work(), { turn }));
    await quiet();
    expect(seen.asked).toHaveLength(1);
    // The window goes on filling up, so another try is worth it.
    await compaction.atBorder(border(work(), { turn: 6, used: 0.95 }));
    await seen.begun(2);
  });

  it("gives up on a writer that takes too long, also when it listens to nobody", async () => {
    const { border } = await scene();
    let seen: AbortSignal | undefined;
    // stands in: a model that never answers and does not hear that nobody waits any more
    const deaf: SummaryWriter = (_input, signal) => {
      seen = signal;
      return new Promise(() => {});
    };
    // Enough for the kernel to count on a busy computer, because a limit before the writer would show nothing about it.
    const compaction = background({ writer: deaf, limitMs: 1_500 });
    expect(await compaction.atBorder(border(work()))).toBeNull();
    await until(() => seen?.aborted === true);
    await settle();
    expect(await compaction.atBorder(border(work(), { turn: 2 }))).toMatchObject({
      outcome: "rejected",
      code: "ERR_COMPACTION_SLOW",
    });
  });

  it.each([
    ["ERR_SUMMARY_EMPTY", " "],
    ["ERR_SUMMARY_LOST", "Όλα καλά."],
    ["ERR_SUMMARY_TOO_LONG", "x".repeat(19_001)],
  ])("keeps the conversation after %s", async (code, summary) => {
    // stands in: a model that writes a bad summary
    const { handoffs } = await rejects(async () => summary, code);
    expect(handoffs()).toEqual([]);
  });

  it("keeps the conversation when a pinned field is another one after the swap", async () => {
    let branch = 0;
    // Every look finds another branch, so the state in the new conversation is never the one of now.
    const readState = async () => ({ ...pinnedOf(), git_branch: `branch-${branch++}` });
    await rejects(extractSummary, "ERR_PINNED_LOST", await scene({ readState }));
  });

  it("keeps the conversation when the record cannot take the handoff", async () => {
    const own = await kernel.connect();
    // The connection ends between the summary and its handoff.
    const at = await scene({
      handoffs: new KernelHandoffs(own),
      onStep: (step) => (step === "summarized" ? own.close() : undefined),
    });
    await rejects(extractSummary, "ERR_CLOSED", at);
    expect(at.handoffs()).toEqual([]);
  });

  it("pins the state of now and not the one from the beginning", async () => {
    let branch = "main";
    const readState = async () => ({ ...pinnedOf(), git_branch: branch });
    const { border } = await scene({ readState });
    const writer = watched();
    const compaction = background({ writer: writer.write });
    await compaction.atBorder(border(work()));
    await writer.done();
    branch = "fix/λεπτά";
    const result = await compaction.atBorder(border(work(), { turn: 2 }));
    expect(result?.outcome).toBe("compacted");
    const state = readStateMessage(result?.conversation.messages[0]);
    expect(JSON.parse(state?.pinnedText ?? "{}")).toMatchObject({ git_branch: "fix/λεπτά" });
  });
});

describe("a window that is full before the summary is there", () => {
  it("waits a moment for the summary", async () => {
    const { border } = await scene();
    const writer = slowWriter();
    const compaction = background({ writer: writer.write, patienceMs: 60_000 });
    await compaction.atBorder(border(work()));
    await writer.begun();
    const turn = compaction.atBorder(border(work(), { used: 1.01, turn: 2 }));
    await settle();
    await writer.done();
    expect((await turn)?.outcome).toBe("compacted");
    expect(writer.asked).toHaveLength(1);
  });

  it("is compacted by the rules when the summary does not come", async () => {
    const { border } = await scene();
    const writer = slowWriter();
    const compaction = background({ writer: writer.write, patienceMs: 20 });
    await compaction.atBorder(border(work()));
    await writer.begun();
    const result = await compaction.atBorder(border(work(), { used: 1.01, turn: 2 }));
    expect(result?.outcome).toBe("compacted");
    expect(writer.asked[0]?.signal.aborted).toBe(true);
  });

  it("is compacted at once when nothing was begun", async () => {
    const { border } = await scene();
    const writer = slowWriter();
    const compaction = background({ writer: writer.write });
    const result = await compaction.atBorder(border(work(), { used: 1.2 }));
    expect(result?.outcome).toBe("compacted");
    expect(writer.asked).toHaveLength(0);
  });

  // stands in: a model that writes a bad summary, and one whose server is gone
  const bad: [string, SummaryWriter][] = [
    ["lost what has to stay", async () => "Όλα καλά."],
    ["was made by nobody", () => Promise.reject(new Error("the server is gone"))],
  ];
  it.each(bad)("is compacted by the rules when the summary %s", async (_name, writes) => {
    const { border, handoffs } = await scene();
    const writer = watched(writes);
    const compaction = background({ writer: writer.write });
    await compaction.atBorder(border(work()));
    await writer.done();
    // With the whole conversation the next request would not fit, so there is nothing to go on with.
    const result = await compaction.atBorder(border(work(), { used: 1.01, turn: 2 }));
    expect(result?.outcome).toBe("compacted");
    expect(handoffs()).toEqual([1]);
    expect(readStateMessage(result?.conversation.messages[0])?.summary).toContain(FAILURE_HANDLE);
  });

  it("does not take a summary beside which the new messages do not fit", async () => {
    const { border } = await scene();
    const writer = watched();
    const compaction = background({ writer: writer.write });
    const given = work();
    await compaction.atBorder(border(given));
    await writer.done();
    // Long results came meanwhile. With them only a new summary leaves enough room.
    const large = [...given, user("λέξη word ".repeat(11_000)), says("Διάβασα."), user("συνέχισε")];
    const tokens = await sizesOf(large.slice(given.length), kernel.counter);
    const came = tokens.reduce((sum, size) => sum + size, 0);
    expect(came).toBeGreaterThan(28_000);
    const at = border(large, { used: 0.3 + came / WINDOW, turn: 2, history: 9_000 + came });
    const result = await compaction.atBorder(at);
    expect(result?.outcome).toBe("compacted");
    expect(result?.outcome === "compacted" && result.afterTokens).toBeLessThan(8_000);
  });
});

describe("more than one", () => {
  it("two workers of one session write one handoff and go on with the same conversation", async () => {
    const { border, ports, handoffs } = await scene();
    const clients = [await kernel.connect(), await kernel.connect()];
    const both = clients.map((client) => {
      const writer = watched();
      const own = ports({ handoffs: new KernelHandoffs(client) });
      return { compaction: background({ writer: writer.write }), writer, own };
    });
    for (const { compaction, writer, own } of both) {
      await compaction.atBorder(border(work(), { ports: own }));
      await writer.done();
    }
    const [one, two] = await Promise.all(
      both.map(({ compaction, own }) =>
        compaction.atBorder(border(work(), { ports: own, turn: 2 })),
      ),
    );
    expect([one?.outcome, two?.outcome]).toEqual(["compacted", "compacted"]);
    expect(handoffs()).toEqual([1]);
    expect(one?.conversation.digest).toBe(two?.conversation.digest);
  });

  it("goes on after the first one: the second summary covers the first", async () => {
    const { border, handoffs } = await scene();
    const writer = watched();
    const compaction = background({ writer: writer.write });
    await compaction.atBorder(border(work()));
    await writer.done();
    const first = await compaction.atBorder(border(work(), { turn: 2 }));
    const more = [...(first?.conversation.messages ?? []), ...work(4)];
    await compaction.atBorder(border(more, { turn: 3, epoch: 1 }));
    await writer.done(2);
    const second = await compaction.atBorder(border(more, { turn: 4, epoch: 1 }));
    expect(second?.outcome).toBe("compacted");
    expect(handoffs()).toEqual([1, 2]);
  });
});

describe("the end of a run", () => {
  it("stops the writer, and nothing begins after it", async () => {
    const { border } = await scene();
    const writer = slowWriter();
    const compaction = background({ writer: writer.write });
    await compaction.atBorder(border(work()));
    await writer.begun();
    compaction.stop();
    expect(writer.asked[0]?.signal.aborted).toBe(true);
    expect(await compaction.atBorder(border(work(), { turn: 2 }))).toBeNull();
    await quiet();
    expect(writer.asked).toHaveLength(1);
  });

  it("throws when the run itself was cancelled in the middle of the swap", async () => {
    const { border, ports, handoffs } = await scene();
    const writer = watched();
    const compaction = background({ writer: writer.write });
    await compaction.atBorder(border(work()));
    await writer.done();
    const own = ports({ signal: AbortSignal.abort(new Error("cancelled")) });
    const swap = compaction.atBorder(border(work(), { ports: own, turn: 2 }));
    await expect(swap).rejects.toThrow("cancelled");
    expect(handoffs()).toEqual([]);
  });
});
