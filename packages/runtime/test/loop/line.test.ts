/** Several runs share one model, and each request waits for its place (plan §8.3). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Room } from "../../../orchestrator/src/crew/room.ts";
import { Cancelled } from "../../src/loop/control.ts";
import type { CheckRunner } from "../../src/loop/ports.ts";
import type { Line } from "../../src/loop/run-task.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, run, type TaskDeps } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const reads = calls(call("r", "read"), args({ path: "note.md" }));
const done = says(text("Έτοιμο"));
const busy = { chunks: [], finish: { error: { status: 529, retry_after_ms: 1 } } };

/** watches: the real line of a model that takes one request at a time, and what happened at it. */
class OnePlace implements Line {
  readonly #room = new Room(1);
  readonly log: string[];
  inside = 0;
  most = 0;

  constructor(log: string[] = []) {
    this.log = log;
  }

  async enter(signal: AbortSignal): Promise<() => void> {
    const leave = await this.#room.enter(signal);
    this.log.push("in");
    this.inside += 1;
    this.most = Math.max(this.most, this.inside);
    let isOut = false;
    return () => {
      leave();
      if (isOut) return;
      isOut = true;
      this.inside -= 1;
      this.log.push("out");
    };
  }
}

/** `limits` are those of the owner, who may have nothing left for this day. */
async function ran(turns: unknown[], deps: TaskDeps = {}, limits: unknown = null) {
  const { adapter, server } = await replay("openai", turns);
  const at = await Place.make();
  at.limits(limits);
  const line = new OnePlace();
  const { store } = at;
  const reserve = store.reserve.bind(store);
  // watches: the real budget of the kernel. The log says when it was asked.
  store.reserve = (wish) => {
    line.log.push("budget");
    return reserve(wish);
  };
  const result = await at.run(adapter, { line, ...deps });
  return { ...result, line, log: line.log, sent: server.player.requests.length };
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
    const at = await Place.make();
    at.before.set("read", () => void seen.push(line.inside));
    // watches: whether the line is free while the real checks run.
    const checks: CheckRunner = {
      run: async (...given) => {
        seen.push(line.inside);
        return at.checks.run(...given);
      },
    };
    expect((await at.run(adapter, { line, checks })).receipt.terminal_state).toBe("succeeded");
    expect(seen).toEqual([0, 0]);
  });

  it("gets the place back when the budget says no, and nothing is sent", async () => {
    const { receipt, line, log, sent } = await ran([done], {}, { day: { max_tokens: 0 } });
    expect([receipt.terminal_state, line.inside, sent]).toEqual(["budget_exhausted", 0, 0]);
    expect(log).toEqual(["in", "budget", "out"]);
  });

  it("lets a run go that is cancelled while it waits, and nothing is sent or paid", async () => {
    const stop = new AbortController();
    const room = new Room(1);
    const leave = await room.enter(new AbortController().signal);
    // watches: the real line, in which somebody else has the only place. The run is cancelled as soon as it waits there.
    const waits: Line = {
      enter: (signal) => {
        const place = room.enter(signal);
        stop.abort(new Cancelled("lead_stopped"));
        return place;
      },
    };
    const { receipt, log, sent } = await ran([done], { line: waits, signal: stop.signal });
    expect([receipt.terminal_state, receipt.state_reason]).toEqual(["cancelled", "lead_stopped"]);
    expect([log, sent]).toEqual([[], 0]);
    // It is not in the line any more: the next one gets the place at once.
    leave();
    (await room.enter(new AbortController().signal))();
  });

  it("does not hide what is wrong with it", async () => {
    // stands in: a line with a fault, which ours does not have.
    const broken: Line = { enter: () => Promise.reject(new Error("η σειρά χάλασε")) };
    const { adapter } = await replay("openai", [done]);
    await expect(run(adapter, { line: broken })).rejects.toThrow("η σειρά χάλασε");
  });
});
