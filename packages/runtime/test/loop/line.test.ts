/** Several runs share one model, and each request waits for its place (plan §8.3). */
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeError } from "../../src/errors.ts";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import { Cancelled } from "../../src/loop/control.ts";
import type { Line } from "../../src/loop/run-task.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { contractOf, passes, run, type TaskOptions } from "../support/task.ts";

afterEach(closeReplays);

const reads = calls(call("r", "read"), args({ path: "note.md" }));
const done = says(text("Έτοιμο"));
const busy = { chunks: [], finish: { error: { status: 529, retry_after_ms: 1 } } };

/** A line with one place, and what happened at it. */
class OnePlace implements Line {
  readonly log: string[];
  inside = 0;
  most = 0;

  constructor(log: string[] = []) {
    this.log = log;
  }

  async enter(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    this.log.push("in");
    this.inside += 1;
    this.most = Math.max(this.most, this.inside);
    return () => {
      if (this.inside === 0) return;
      this.inside -= 1;
      this.log.push("out");
    };
  }
}

class Book extends MemoryRunStore {
  readonly log: string[] = [];
  isEmpty = false;

  override async reserve(wish: Parameters<MemoryRunStore["reserve"]>[0]): Promise<string> {
    this.log.push("budget");
    if (this.isEmpty) throw new RuntimeError("ERR_BUDGET_EXHAUSTED", "nothing is left today");
    return super.reserve(wish);
  }
}

async function ran(turns: unknown[], options: TaskOptions = {}, book = new Book(contractOf())) {
  const { adapter, server } = await replay("openai", turns);
  const line = new OnePlace(book.log);
  const result = await run(adapter, { line, ...options, store: book });
  return { ...result, line, log: book.log, sent: server.player.requests.length };
}

describe("the line at a model", () => {
  it("is asked for a place before the budget, once for each attempt, and gets it back when the answer is there", async () => {
    const { receipt, line, log } = await ran([reads, busy, done]);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(log).toEqual(["in", "budget", "out", "in", "budget", "out", "in", "budget", "out"]);
    expect(line.most).toBe(1);
  });

  it("has its place back while tools and checks work", async () => {
    const seen: number[] = [];
    const line = new OnePlace();
    const { adapter } = await replay("openai", [reads, done]);
    const gate = {
      check: async () => {
        seen.push(line.inside);
        return { allow: true } as const;
      },
    };
    const checks = {
      run: async (...given: Parameters<typeof passes.run>) => {
        seen.push(line.inside);
        return passes.run(...given);
      },
    };
    expect((await run(adapter, { line, gate, checks })).receipt.terminal_state).toBe("succeeded");
    expect(seen).toEqual([0, 0]);
  });

  it("gets the place back when the budget says no, and nothing is sent", async () => {
    const book = new Book(contractOf());
    book.isEmpty = true;
    const { receipt, line, sent } = await ran([done], {}, book);
    expect([receipt.terminal_state, line.inside, sent]).toEqual(["budget_exhausted", 0, 0]);
    expect(book.log).toEqual(["in", "budget", "out"]);
  });

  it("lets a run go that is cancelled while it waits, and nothing is sent or paid", async () => {
    const stop = new AbortController();
    const waits: Line = {
      enter: (signal) =>
        new Promise((_done, fail) => {
          signal.addEventListener("abort", () => fail(signal.reason), { once: true });
          stop.abort(new Cancelled("lead_stopped"));
        }),
    };
    const { receipt, log, sent } = await ran([done], { line: waits, signal: stop.signal });
    expect([receipt.terminal_state, receipt.state_reason]).toEqual(["cancelled", "lead_stopped"]);
    expect([log, sent]).toEqual([[], 0]);
  });

  it("does not hide what is wrong with it", async () => {
    const broken: Line = { enter: () => Promise.reject(new Error("η σειρά χάλασε")) };
    const { adapter } = await replay("openai", [done]);
    await expect(run(adapter, { line: broken })).rejects.toThrow("η σειρά χάλασε");
  });
});
