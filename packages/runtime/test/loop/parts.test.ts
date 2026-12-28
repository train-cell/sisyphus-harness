/** The small parts of the loop on their own: order, output, spend, waits, the record in memory. */
import type { Message } from "@earendil-works/pi-ai";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { systemClock } from "../../src/clock.ts";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import { PIECE_BYTES, type ResultReceipt, type RunStore } from "../../src/kernel/run-store.ts";
import { Journal } from "../../src/loop/journal.ts";
import { CallOrder } from "../../src/loop/order.ts";
import { shorten } from "../../src/loop/output.ts";
import { DEFAULT_SETTINGS, settingsOf } from "../../src/loop/settings.ts";
import { bytesOf, NO_USE, Spend } from "../../src/loop/spend.ts";
import { retryAfterMs } from "../../src/retry/retry-after.ts";
import { contractOf, START } from "../support/contract.ts";
import { testModel } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, payloads, sharedKernel } from "../support/task.ts";

afterEach(closePlaces);
afterAll(closeTasks);

describe("the order of calls", () => {
  it("a failed call does not hold the ones after it", async () => {
    const order = new CallOrder([true, true, false], 4);
    const failed = order.run(0, async () => {
      throw new Error("no");
    });
    await expect(failed).rejects.toThrow("no");
    expect(await Promise.all([order.run(1, async () => 1), order.run(2, async () => 2)])).toEqual([
      1, 2,
    ]);
  });
});

describe("a long output", () => {
  it("is cut at whole letters and never grows", () => {
    for (const unit of ["ά", "🙂", "a", "ώ\n"]) {
      const whole = unit.repeat(2_000);
      for (let limit = 90; limit < 110; limit += 1) {
        const { text, cut } = shorten(whole, limit, ["evidence://x"]);
        expect(cut).toBe(true);
        expect(text).not.toContain("\ufffd");
        expect(Buffer.byteLength(text)).toBeLessThan(limit + 120);
      }
    }
    expect(shorten("μικρό", 10, [])).toEqual({ text: "μικρό", cut: false });
    expect(shorten("μικρό", 9, ["h"]).cut).toBe(true);
  });

  it("says how much is missing and where all of it is", () => {
    const { text } = shorten("a".repeat(1_000), 100, ["evidence://one", "evidence://two"]);
    expect(text).toContain("[900 of 1000 bytes are left out here. All of it: evidence://one and 1");
  });
});

/** A request whose letters are its tokens. */
const weighing = (tokens: number) => ({ tokens, mostInputTokens: tokens });

describe("what a run has used", () => {
  const counts = {
    inputTotal: 100,
    inputCached: 40,
    inputFresh: 60,
    cacheWrite: 10,
    output: 20,
    reasoning: 5,
  };
  const price = {
    inputPerMtok: 10,
    cachedInputPerMtok: 1,
    cacheWritePerMtok: 12.5,
    outputPerMtok: 100,
    asOf: "2026-03-01",
  };

  it("adds what is known, with the cache writes, and one unknown part makes the sum unknown", () => {
    const spend = new Spend({}, { ...testModel, price }, false);
    expect(spend.usage).toEqual(NO_USE);
    spend.add(spend.measure(counts, true, 0, 0));
    spend.add(spend.measure(null, false, 0, 0));
    spend.add(spend.measure(counts, true, 0, 0));
    const once = (50 * 10 + 10 * 12.5 + 40 * 1 + 20 * 100) / 1e6;
    expect(spend.usage).toMatchObject({
      input_uncached_tokens: 120,
      input_cached_tokens: 80,
      cache_write_tokens: 20,
      output_tokens: 40,
      reasoning_tokens: 10,
      cost_source: "dated_price_table",
    });
    expect(spend.usage.cost_usd).toBeCloseTo(2 * once, 12);
    spend.add(spend.measure({ ...counts, cacheWrite: null, output: null }, true, 0, 10));
    expect(spend.usage).toMatchObject({ output_tokens: null, cost_usd: null });
    expect(spend.usage).not.toHaveProperty("cache_write_tokens");
    expect(spend.attempts).toBe(4);
  });

  it("counts an unknown use against the limits with an estimate that is rather high", () => {
    const spend = new Spend({ max_tokens: 100 }, testModel, true);
    spend.add(spend.measure(null, true, 60, 40));
    expect(spend.reached()).toBe("token_limit");
    const other = new Spend({ max_cost_usd: 0.01 }, { ...testModel, price }, false);
    other.add(other.measure(null, true, 1_000, 0));
    expect(other.reached()).toBe("cost_limit");
  });

  it.each([
    [{ max_tokens: 1_100 }, "token_limit"],
    [{ max_cost_usd: 0.02 }, "cost_limit"],
    [{ max_turns: 1 }, "turn_limit"],
  ])("is at the limit %j when it has used exactly that much, and not before", (caps, reason) => {
    const plain = {
      inputPerMtok: 10,
      cachedInputPerMtok: 1,
      outputPerMtok: 100,
      asOf: "2026-03-01",
    };
    const spend = new Spend(caps, { ...testModel, price: plain }, false);
    const use = (output: number) => ({
      usage: { ...NO_USE, output_tokens: output },
      tokens: 1_000 + output,
      cost: (1_000 * 10 + output * 100) / 1_000_000,
    });
    expect(spend.reached()).toBeNull();
    spend.beginTurn();
    spend.add(use(100));
    expect(spend.reached()).toBe(reason);
    const below = new Spend(caps, { ...testModel, price: plain }, false);
    below.add(use(99));
    expect(below.reached()).toBeNull();
  });

  it("measures a message by what is sent, not by what pi keeps with it", () => {
    const result = (words: string, extra = {}): Message => ({
      role: "toolResult",
      toolCallId: "r1",
      toolName: "read",
      content: [{ type: "text", text: words }],
      isError: false,
      timestamp: 1,
      ...extra,
    });
    const kept = { timestamp: 1_772_445_600_000, durationMs: 12_345, details: { a: 1 } };
    expect(bytesOf(result("καλά", kept))).toBe(bytesOf(result("καλά")));
    expect(bytesOf(result("καλάα"))).toBe(bytesOf(result("καλά")) + 2);
  });

  it("leaves room for an answer only up to the limit", () => {
    const spend = new Spend({ max_tokens: 1_000 }, testModel, true);
    expect([
      spend.room(weighing(100), 5_000),
      spend.room(weighing(100), 50),
      spend.room(weighing(1_000), 50),
    ]).toEqual([900, 50, "token_limit"]);
    const cost = new Spend({ max_cost_usd: 0.01 }, { ...testModel, price }, false);
    expect([cost.room(weighing(0), 5_000), cost.room(weighing(1_000), 5_000)]).toEqual([
      100,
      "cost_limit",
    ]);
  });

  // The form of /v1/responses asks for at least 16 tokens of an answer, so the budget counts those 16 too, or ends the run.
  it("leaves room for the least answer of a form that needs one, or ends for lack of room", () => {
    const spend = new Spend({ max_tokens: 1_000 }, testModel, true);
    expect([
      spend.room(weighing(100), 5, 16),
      spend.room(weighing(100), 50, 16),
      spend.room(weighing(985), 5, 16),
      spend.room(weighing(984), 5, 16),
    ]).toEqual([16, 50, "token_limit", 16]);
    expect(spend.room(weighing(985), 5)).toBe(5);
  });

  it("limits the cost of a model on this computer only when its owner has written down a price", () => {
    const paid = new Spend({ max_cost_usd: 0.01 }, { ...testModel, price }, true);
    expect(paid.room(weighing(0), 5_000)).toBe(100);
    paid.add(paid.measure(null, true, 1_000, 0));
    expect(paid.reached()).toBe("cost_limit");
    const free = new Spend({ max_cost_usd: 0 }, testModel, true);
    free.add(free.measure(null, true, 1_000, 0));
    expect([free.costCanBeLimited, free.reached(), free.room(weighing(0), 50)]).toEqual([
      true,
      null,
      50,
    ]);
  });
});

describe("the time that a provider asks for", () => {
  it.each([
    [{ "retry-after-ms": "1500.2" }, 1_501],
    [{ "Retry-After": "2" }, 2_000],
    [{ "retry-after": "1.5" }, 1_500],
    [{ "retry-after": new Date(START + 3_000).toUTCString() }, 3_000],
    [{ "retry-after": new Date(START - 3_000).toUTCString() }, 0],
    [{ "retry-after-ms": "10", "retry-after": "9" }, 10],
    [{ "retry-after": "9999999999999" }, 9_999_999_999_999_000],
    [{ "retry-after": "9".repeat(400) }, Number.POSITIVE_INFINITY],
    [{ "retry-after-ms": "1.123456789" }, 2],
    [{ "retry-after": "" }, null],
    [{ "retry-after": "0x10" }, null],
    [{ "retry-after": "-5" }, null],
    [{ "retry-after": "αύριο" }, null],
    [{}, null],
  ])("%o", (headers, expected) => {
    expect(retryAfterMs(headers as Record<string, string>, START)).toBe(expected);
  });
});

describe("the system clock", () => {
  it("waits, stops at once when it is told, and calls nothing that was taken back", async () => {
    await systemClock.sleep(1, new AbortController().signal);
    const stop = new AbortController();
    const long = systemClock.sleep(2 ** 40, stop.signal);
    stop.abort(new Error("αρκετά"));
    await expect(long).rejects.toThrow("αρκετά");
    await expect(systemClock.sleep(0, stop.signal)).rejects.toThrow("αρκετά");
    const called: string[] = [];
    systemClock.after(1, () => called.push("late"))();
    await new Promise<void>((done) => {
      systemClock.after(2, () => {
        called.push("due");
        done();
      });
    });
    expect(called).toEqual(["due"]);
    // Far away is not at once, as it would be with a plain timer of Node.
    const cancel = systemClock.after(2 ** 40, () => called.push("far"));
    await new Promise((done) => setTimeout(done, 5));
    cancel();
    expect(called).toEqual(["due"]);
  });
});

describe("the settings of a profile", () => {
  it("replace the numbers that hold without one", () => {
    const retry = { max_attempts: 1, backoff_base_ms: 5, retry_on: ["cut"] };
    const settings = settingsOf({
      output_limits: { max_output_tokens: 7, max_tool_output_bytes: 8 },
      parallelism: 2,
      retry,
    } as never);
    expect({ ...DEFAULT_SETTINGS, ...settings }).toMatchObject({
      maxOutputTokens: 7,
      maxToolOutputBytes: 8,
      parallelism: 2,
      retry,
      graceMs: DEFAULT_SETTINGS.graceMs,
    });
  });
});

describe("the journal", () => {
  it("writes text before the event that follows it, and gathers what comes meanwhile", async () => {
    const at = await Place.make();
    const seen: string[] = [];
    const journal = new Journal(at.store, (written) => {
      seen.push(written.kind === "text" ? written.text : String(written.event.payload.phase));
    });
    for (const letter of "Καλημέρα") journal.text(letter);
    await journal.event({ type: "status", payload: { phase: "x" } });
    expect(seen.join("|")).toBe("Κ|αλημέρα|x");
    const types = (await at.events()).map((event) => event.event_type);
    expect(types).toEqual(["token_delta", "token_delta", "status"]);
  });

  it("does not go on when text could not be written", async () => {
    const at = await Place.make();
    // Words that the kernel does not take: the run has another worker by now.
    const second = await at.takeOver();
    const old = await KernelRunStore.connect({
      appHome: (await sharedKernel()).home,
      grant: at.grant,
    });
    const journal = new Journal(old);
    journal.text("α");
    await new Promise((next) => setTimeout(next, 100));
    const next = journal.event({ type: "status", payload: { phase: "x" } });
    await expect(next).rejects.toMatchObject({ code: "ERR_STALE_LEASE" });
    await old.close();
    expect(payloads(await second.events(), "x")).toEqual([]);
  });
});

describe("the record in memory", () => {
  it("keeps content of any length, also when a letter lies on the edge of a piece", async () => {
    const store = new MemoryRunStore(contractOf());
    const content = `a${"ώ".repeat(PIECE_BYTES)}`;
    const handles = await store.keep(content);
    expect(handles).toHaveLength(3);
    expect(await store.read(handles)).toBe(content);
    expect(await store.read(await store.keep(""))).toBe("");
  });

  it("refuses what the kernel refuses", async () => {
    const effects = [{ kind: "file_write", target: "a.md" }];
    /** What each step of a worker that breaks every rule once is answered. */
    const answersOf = async (store: RunStore): Promise<unknown[]> => {
      const seen: unknown[] = [];
      const tries = async (act: Promise<unknown>) =>
        seen.push(await act.then(() => "ok").catch((error: { code?: unknown }) => error.code));
      const status = { type: "status", payload: {} } as const;
      await tries(store.append({ ...status, nextState: "running" }));
      const { effectIds } = await store.append({ type: "tool_start", payload: {}, effects });
      const id = effectIds[0] ?? "";
      await tries(store.settle(id, "confirmed"));
      await tries(store.dispatch(id));
      await tries(store.settle(id, "unknown"));
      await tries(store.append({ type: "tool_start", payload: {}, effects }));
      await tries(store.append({ ...status, nextState: "running" }));
      await tries(store.reconcile(id));
      await tries(store.append({ ...status, nextState: "running" }));
      await tries(store.append({ ...status, nextState: "succeeded" }));
      return seen;
    };
    const at = await Place.make();
    const real = await answersOf(at.store);
    expect(real).toEqual([
      ...["ok", "ERR_INVALID_TRANSITION", "ok", "ok"],
      ...["ERR_RECONCILE_REQUIRED", "ERR_RECONCILE_REQUIRED", "ok", "ok"],
      expect.stringMatching(/^ERR_/),
    ]);
    const memory = new MemoryRunStore(contractOf());
    expect((await answersOf(memory)).slice(0, -1)).toEqual(real.slice(0, -1));
    // A run that has ended takes nothing more, in both.
    const receipt = {
      ...{ terminal_state: "failed", state_reason: "x", checks: [], evidence: [], approvals: [] },
      ...{ base_revision: null, outstanding_effects: [], corrections: [] },
      ...{ usage: NO_USE, rollback_available: false },
      ...{ started_utc: "2026-03-02T10:00:00.000Z", finished_utc: "2026-03-02T10:00:01.000Z" },
    } as const;
    for (const store of [at.store, memory]) {
      const { runId: run_id } = store;
      await store.finish({ ...receipt, run_id } as unknown as ResultReceipt);
      const late = store.append({ type: "status", payload: {} });
      await expect(late).rejects.toMatchObject({ code: "ERR_INVALID_TRANSITION" });
    }
  });
});
