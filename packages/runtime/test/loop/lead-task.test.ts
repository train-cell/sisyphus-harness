/** A run that a program leads (plan §8.3): it asks no model, and has everything else that a run has. */
import { describe, expect, it } from "vitest";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import { Cancelled } from "../../src/loop/control.ts";
import { type Lead, type LeadDeps, leadTask, TaskOver } from "../../src/loop/lead-task.ts";
import type { CheckResult } from "../../src/loop/ports.ts";
import { contractOf, START, TestClock } from "../support/task.ts";

const USED = {
  ...{ input_uncached_tokens: 700, input_cached_tokens: 20, output_tokens: 30, cost_usd: 0.5 },
};

const SAID = { text: "…", isSaid: true };

function scene(
  outcomes: CheckResult["outcome"][] = ["passed"],
  extra: Partial<LeadDeps> = {},
  checks: Partial<ReturnType<typeof contractOf>> = {},
) {
  const contract = contractOf({ caps: { max_wall_ms: 600_000 }, ...checks });
  const clock = new TestClock();
  const store = new MemoryRunStore(contract, () => clock.now());
  let looks = 0;
  const deps: LeadDeps = {
    store,
    clock,
    usage: async () => USED,
    checks: {
      run: async ({ check_id }) => {
        const outcome = outcomes[Math.min(looks, outcomes.length - 1)] ?? "passed";
        looks += 1;
        return { check_id, outcome, detail: `ματιά ${looks}` };
      },
    },
    ...extra,
  };
  const phases = () =>
    store.events.map(
      ({ event_type, payload }) => (payload as { phase?: string }).phase ?? event_type,
    );
  const run = (lead: Lead, more: Partial<LeadDeps> = {}) =>
    leadTask(contract, { ...deps, ...more }, lead);
  return { contract, clock, store, deps, run, phases, looks: () => looks };
}

describe("a run that a program leads", () => {
  it("ends with the checks, what the others have used, and words that a model can go on from", async () => {
    const { run, store, phases } = scene();
    const { receipt, answer } = await run(async ({ append }) => {
      await append({ type: "status", payload: { phase: "board", change: "x" } });
      return { text: "Δύο μέρη έγιναν.", isSaid: false };
    });
    expect(receipt).toMatchObject({ terminal_state: "succeeded", usage: USED });
    expect(receipt.checks).toEqual([{ check_id: "note", outcome: "passed", detail: "ματιά 1" }]);
    expect(answer).toBe("Δύο μέρη έγιναν.");
    expect(phases()).toEqual([
      ...["started", "board", "verifying", "check"],
      ...["token_delta", "input", "answer", "done"],
    ]);
    expect(store.entries.map(({ role, text }) => [role, text])).toEqual([
      ["user", "Διόρθωσε τη σημείωση και τρέξε τα tests."],
      ["assistant", "Δύο μέρη έγιναν."],
    ]);
    const kept = JSON.parse(await store.read(receipt.evidence));
    expect(kept).toMatchObject({ role: "assistant", content: [{ text: "Δύο μέρη έγιναν." }] });
  });

  it("hears what did not pass, goes on working and looks again", async () => {
    const { run, store, phases, looks } = scene(["failed", "passed"]);
    const said: (string | null)[] = [];
    const { receipt } = await run(async ({ append, check, goOn }) => {
      said.push(await check());
      await goOn();
      await append({ type: "status", payload: { phase: "board" } });
      said.push(await check(), await check());
      return SAID;
    });
    expect(store.entries).toEqual([]);
    expect(said[0]).toContain("Η σημείωση υπάρχει (note.md): ματιά 1");
    expect(said.slice(1)).toEqual([null, null]);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(looks()).toBe(3);
    expect(phases()).toEqual([
      ...["started", "verifying", "check", "repair", "board", "verifying", "check"],
      ...["verifying", "check", "token_delta", "done"],
    ]);
  });

  it("does not succeed when a check fails, or when nobody could decide it", async () => {
    for (const [outcome, reason] of [
      ["failed", "check_failed"],
      ["missing", "check_missing"],
    ] as const) {
      const { receipt } = await scene([outcome]).run(async ({ check }) => {
        expect(await check()).toMatch(outcome === "failed" ? /note.md/ : /Nobody could run/);
        return { text: "done, I swear", isSaid: false };
      });
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: reason });
    }
  });

  it("does not send anybody to work because no model gave its opinion, and still does not succeed", async () => {
    const opinion = { description: "ο οδηγός το εξηγεί", target: "ο οδηγός", required: true };
    const acceptance_checks = [{ check_id: "o", kind: "model" as const, ...opinion }];
    const missing = scene(["missing"], {}, { acceptance_checks });
    const { receipt } = await missing.run(async ({ check }) => {
      expect(await check()).toBeNull();
      return SAID;
    });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_missing" });
    // What it has found wrong is work.
    await scene(["failed"], {}, { acceptance_checks }).run(async ({ check }) => {
      expect(await check()).toContain("ο οδηγός το εξηγεί");
      return SAID;
    });
  });

  it("ends as whoever leads it says, without a check", async () => {
    for (const terminal of ["budget_exhausted", "failed", "cancelled"] as const) {
      const { run, looks } = scene();
      const { receipt } = await run(async () => {
        throw new TaskOver(terminal, "token_limit");
      });
      expect(receipt).toMatchObject({ terminal_state: terminal, state_reason: "token_limit" });
      expect(receipt.checks).toMatchObject([{ outcome: "missing" }]);
      expect(looks()).toBe(0);
    }
  });

  it("does not succeed when whoever leads it says that work is left, and the checks still say what they saw", async () => {
    const left: Lead = async () => ({
      text: "Το ένα μέρος λείπει.",
      isSaid: false,
      left: "work_failed",
    });
    const { run, store } = scene();
    const { receipt, answer } = await run(left);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "work_failed" });
    expect(receipt.checks).toMatchObject([{ outcome: "passed" }]);
    // Somebody can go on with the conversation, so the words are there.
    expect(answer).toBe("Το ένα μέρος λείπει.");
    expect(store.entries.map(({ role }) => role)).toEqual(["user", "assistant"]);
    // A check that did not pass says more.
    const broken = await scene(["failed"]).run(left);
    expect(broken.receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "check_failed",
    });
  });

  it("ends when a person cancels it, when the time is over, and when somebody else has ended it", async () => {
    const waits: Lead = ({ signal }) =>
      new Promise((_, fail) => {
        const over = () => fail(new Error("whatever was cut off"));
        if (signal.aborted) over();
        else signal.addEventListener("abort", over, { once: true });
      });
    const stop = new AbortController();
    const first = scene().run(waits, { signal: stop.signal });
    stop.abort(new Cancelled("user_cancelled"));
    expect((await first).receipt).toMatchObject({
      ...{ terminal_state: "cancelled", state_reason: "user_cancelled" },
    });

    const slow = scene();
    const second = slow.run(async (at) => {
      // The last part of the time belongs to the checks.
      expect(at.until).toBe(START + 540_000);
      const work = waits(at);
      slow.clock.pass(600_000);
      return work;
    });
    expect((await second).receipt).toMatchObject({
      ...{ terminal_state: "budget_exhausted", state_reason: "time_limit" },
    });

    const outside = scene();
    const third = await outside.run(async (at) => {
      const work = waits(at);
      outside.store.cancelFromOutside();
      return work;
    });
    expect(third.receipt).toMatchObject({ terminal_state: "cancelled" });
    expect(outside.phases()).toEqual(["started", "error"]);
  });

  it("stays open when the program itself is broken, and the next worker reads what was done", async () => {
    const { run, store, deps, contract } = scene();
    await expect(
      run(async ({ append }) => {
        await append({ type: "status", payload: { phase: "board", change: "first" } });
        throw new TypeError("a mistake in the program");
      }),
    ).rejects.toThrow("a mistake in the program");
    expect(await store.receipt()).toBeNull();
    const next = store.takeOver();
    const seen: unknown[] = [];
    const { receipt } = await leadTask(contract, { ...deps, store: next }, async ({ events }) => {
      seen.push(...events.map(({ payload }) => (payload as { change?: unknown }).change));
      return SAID;
    });
    expect(seen).toContain("first");
    expect(receipt.terminal_state).toBe("succeeded");
    // Whoever lost the run does not speak for it.
    await expect(run(async () => SAID)).rejects.toMatchObject({ code: "ERR_STALE_LEASE" });
  });

  it("goes on after a worker that was lost between the checks and the receipt", async () => {
    const { run, store, deps, contract, looks } = scene();
    await expect(
      run(async ({ check }) => {
        await check();
        throw new TypeError("gone");
      }),
    ).rejects.toThrow("gone");
    const { receipt } = await leadTask(
      contract,
      { ...deps, store: store.takeOver() },
      async () => SAID,
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(looks()).toBe(2);
  });

  describe("whose worker was lost while a check ran", () => {
    const target = { kind: "process_exec", target: "npm test" } as const;
    /** The command is on its way, and nobody will hear how far it came. */
    async function cutOff(more: Partial<LeadDeps> = {}) {
      const one = scene();
      const lost: Lead = async ({ append }) => {
        await append({ type: "status", payload: { phase: "check" }, effects: [target] });
        throw new TypeError("gone");
      };
      await expect(one.run(lost)).rejects.toThrow("gone");
      const store = one.store.takeOver();
      const deps = { ...one.deps, store, ...more };
      let leads = 0;
      const { receipt } = await leadTask(one.contract, deps, async () => {
        leads += 1;
        return SAID;
      });
      return { receipt, leads, store };
    }

    it("goes on in a copy of its own, where the next check begins from what is accepted", async () => {
      const { receipt, leads, store } = await cutOff({ isInCopy: true });
      expect([receipt.terminal_state, leads]).toEqual(["succeeded", 1]);
      expect(receipt.outstanding_effects).toEqual([]);
      const seen = store.events.find(({ payload }) => payload.phase === "reconciled");
      // The record does not say more than what is known.
      expect(seen?.payload.effects).toEqual([{ effect_id: expect.any(String), seen: "unknown" }]);
    });

    it("ends with a receipt in the folder of a person, who has to look", async () => {
      const { receipt, leads } = await cutOff();
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
      expect(leads).toBe(0);
      expect(receipt.outstanding_effects).toMatchObject([target]);
    });
  });

  it("refuses another contract than the one of the record", async () => {
    const { deps } = scene();
    await expect(
      leadTask(contractOf({ goal: "κάτι άλλο" }), deps, async () => SAID),
    ).rejects.toMatchObject({ code: "ERR_CONTRACT_CHANGED" });
  });
});
