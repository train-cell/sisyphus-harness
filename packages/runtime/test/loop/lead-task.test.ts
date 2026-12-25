/** A run that a program leads (plan §8.3): it asks no model, and has everything else that a run has. */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { OwnerRules } from "../../../tools/test/support/rules.ts";
import { Cancelled } from "../../src/loop/control.ts";
import { type Lead, type LeadDeps, leadTask, TaskOver } from "../../src/loop/lead-task.ts";
import type { AcceptanceCheck, CheckRunner } from "../../src/loop/ports.ts";
import { dieAfter, killWorkers, startWorker } from "../support/deaths.ts";
import { takeOver } from "../support/kernel-run.ts";
import { closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, payloads, sharedKernel, until } from "../support/task.ts";

const SLOW = 90_000;

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(async () => {
  killWorkers();
  await closeTasks();
});

const USED = {
  ...{ input_uncached_tokens: 700, input_cached_tokens: 20, output_tokens: 30, cost_usd: 0.5 },
};

/** No model takes part, and the server of a worker program wants one turn. */
const UNASKED = says(text("δεν ζητήθηκε"));
const SAID = { text: "…", isSaid: true };

type Outcome = "passed" | "failed" | "missing" | "unjudged";
/** Real checks: a command that ends well, one that does not until somebody writes the file, a question for a person, and one for a model that is not there. */
const CHECK: Record<Outcome, Pick<AcceptanceCheck, "kind" | "target">> = {
  passed: { kind: "command", target: "cat note.md" },
  failed: { kind: "command", target: "cat έτοιμο.md" },
  missing: { kind: "person", target: "Is it right?" },
  unjudged: { kind: "model", target: "Η σημείωση το εξηγεί" },
};

async function scene(outcome: Outcome = "passed", extra: Partial<LeadDeps> = {}) {
  const check = { check_id: "note", description: "Η σημείωση υπάρχει", required: true };
  const at = await Place.make({
    contract: {
      caps: { max_wall_ms: 600_000 },
      acceptance_checks: [{ ...check, ...CHECK[outcome] }],
    },
  });
  let looks = 0;
  // watches: how often the real checks run.
  const checks: CheckRunner = {
    run: (...given) => {
      looks += 1;
      return at.checks.run(...given);
    },
  };
  const deps: LeadDeps = {
    ...{ store: at.store, clock: at.clock, usage: async () => USED, checks },
    ...extra,
  };
  const phases = async () =>
    (await at.events()).map(
      ({ event_type, payload }) => (payload as { phase?: string }).phase ?? event_type,
    );
  const run = (lead: Lead, more: Partial<LeadDeps> = {}) =>
    leadTask(at.contract, { ...deps, ...more }, lead);
  const said = async () => [await at.said("user"), await at.said("assistant")];
  return { at, deps, run, phases, said, looks: () => looks };
}

describe("a run that a program leads", () => {
  it("ends with the checks, what the others have used, and words that a model can go on from", async () => {
    const { at, run, phases, said } = await scene();
    const { receipt, answer } = await run(async ({ append }) => {
      await append({ type: "status", payload: { phase: "board", change: "x" } });
      return { text: "Δύο μέρη έγιναν.", isSaid: false };
    });
    expect(receipt).toMatchObject({ terminal_state: "succeeded", usage: USED });
    expect(receipt.checks).toMatchObject([{ check_id: "note", outcome: "passed" }]);
    expect(answer).toBe("Δύο μέρη έγιναν.");
    expect(await phases()).toEqual([
      ...["started", "board", "verifying", "check"],
      ...["token_delta", "input", "answer", "done"],
    ]);
    expect(await said()).toEqual([
      ["Διόρθωσε τη σημείωση και τρέξε τα tests."],
      ["Δύο μέρη έγιναν."],
    ]);
    const [answered] = payloads(await at.events(), "answer");
    const handles = answered?.message as string[];
    expect(receipt.evidence).toEqual(expect.arrayContaining(handles));
    const kept = JSON.parse(await at.store.read(handles));
    expect(kept).toMatchObject({ role: "assistant", content: [{ text: "Δύο μέρη έγιναν." }] });
  });

  it("hears what did not pass, goes on working and looks again", async () => {
    const { at, run, phases, looks, said: words } = await scene("failed");
    const said: (string | null)[] = [];
    const { receipt } = await run(async ({ append, check, goOn }) => {
      said.push(await check());
      await goOn();
      await append({ type: "status", payload: { phase: "board" } });
      writeFileSync(join(at.root, "έτοιμο.md"), "ναι");
      said.push(await check(), await check());
      return SAID;
    });
    expect(await words()).toEqual([[], []]);
    expect(said[0]).toContain("Η σημείωση υπάρχει (cat έτοιμο.md):");
    expect(said.slice(1)).toEqual([null, null]);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(looks()).toBe(3);
    expect(await phases()).toEqual([
      ...["started", "verifying", "check", "repair", "board", "verifying", "check"],
      ...["verifying", "check", "token_delta", "done"],
    ]);
  });

  it("does not succeed when a check fails, or when nobody could decide it", async () => {
    for (const [outcome, reason] of [
      ["failed", "check_failed"],
      ["missing", "check_missing"],
    ] as const) {
      const { run } = await scene(outcome);
      const { receipt } = await run(async ({ check }) => {
        expect(await check()).toMatch(outcome === "failed" ? /έτοιμο.md/ : /Nobody could run/);
        return { text: "done, I swear", isSaid: false };
      });
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: reason });
    }
  });

  it("does not send anybody to work because no model gave its opinion, and still does not succeed", async () => {
    const unjudged = await scene("unjudged");
    const { receipt } = await unjudged.run(async ({ check }) => {
      expect(await check()).toBeNull();
      return SAID;
    });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_missing" });
    // What it has found wrong is work. stands in: the model that judges.
    const checks: CheckRunner = {
      run: async ({ check_id }) => ({ check_id, outcome: "failed", detail: "δεν το εξηγεί" }),
    };
    await (await scene("unjudged", { checks })).run(async ({ check }) => {
      expect(await check()).toContain("δεν το εξηγεί");
      return SAID;
    });
  });

  it("ends as whoever leads it says, without a check", async () => {
    for (const terminal of ["budget_exhausted", "failed", "cancelled"] as const) {
      const { run, looks } = await scene();
      const { receipt } = await run(async () => {
        throw new TaskOver(terminal, "token_limit");
      });
      expect(receipt).toMatchObject({ terminal_state: terminal, state_reason: "token_limit" });
      expect(receipt.checks).toMatchObject([{ outcome: "missing" }]);
      expect(looks()).toBe(0);
    }
  });

  it("does not succeed when whoever leads it says that work is left, and the checks still say what they saw", async () => {
    // stands in: who leads a team and could not do a part. `packages/cli/test/team-*.test.ts` has the real one.
    const left: Lead = async () => ({
      text: "Το ένα μέρος λείπει.",
      isSaid: false,
      left: "work_failed",
    });
    const { run, said } = await scene();
    const { receipt, answer } = await run(left);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "work_failed" });
    expect(receipt.checks).toMatchObject([{ outcome: "passed" }]);
    // Somebody can go on with the conversation, so the words are there.
    expect(answer).toBe("Το ένα μέρος λείπει.");
    expect((await said()).map((words) => words.length)).toEqual([1, 1]);
    // A check that did not pass says more.
    const broken = await (await scene("failed")).run(left);
    expect(broken.receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "check_failed",
    });
  });

  it("ends when a person cancels it, when the time is over, and when somebody else has ended it", async () => {
    // stands in: who leads a team and works until somebody stops it.
    const waits: Lead = ({ signal }) =>
      new Promise((_, fail) => {
        const over = () => fail(new Error("whatever was cut off"));
        if (signal.aborted) over();
        else signal.addEventListener("abort", over, { once: true });
      });
    const stop = new AbortController();
    const first = (await scene()).run(waits, { signal: stop.signal });
    stop.abort(new Cancelled("user_cancelled"));
    expect((await first).receipt).toMatchObject({
      ...{ terminal_state: "cancelled", state_reason: "user_cancelled" },
    });

    const slow = await scene();
    const second = slow.run(async (at) => {
      // The last part of the time belongs to the checks.
      expect(at.until).toBe(Date.parse(slow.at.grant.run.created_at) + 540_000);
      const work = waits(at);
      slow.at.clock.pass(600_000);
      return work;
    });
    expect((await second).receipt).toMatchObject({
      ...{ terminal_state: "budget_exhausted", state_reason: "time_limit" },
    });

    const outside = await scene();
    const third = await outside.run(async (at) => {
      const work = waits(at);
      await outside.at.cancel();
      return work;
    });
    expect(third.receipt).toMatchObject({ terminal_state: "cancelled" });
    // The kernel says first that somebody wants the end.
    expect(await outside.phases()).toEqual(["started", "status", "error"]);
  });

  it("stays open when the program itself is broken, and the next worker reads what was done", async () => {
    const { at, run, deps } = await scene();
    await expect(
      run(async ({ append }) => {
        await append({ type: "status", payload: { phase: "board", change: "first" } });
        throw new TypeError("a mistake in the program");
      }),
    ).rejects.toThrow("a mistake in the program");
    expect(await at.receipt()).toBeNull();
    const next = await at.takeOver();
    const seen: unknown[] = [];
    const { receipt } = await leadTask(
      at.contract,
      { ...deps, store: next.store, checks: next.checks },
      async ({ events }) => {
        seen.push(...events.map(({ payload }) => (payload as { change?: unknown }).change));
        return SAID;
      },
    );
    expect(seen).toContain("first");
    expect(receipt.terminal_state).toBe("succeeded");
    // Whoever lost the run does not speak for it.
    const { grant } = at;
    const old = await Place.hold(await sharedKernel(), grant);
    const late = leadTask(at.contract, { ...deps, store: old.store }, async () => SAID);
    // The kernel says why and closes the door, and sometimes only the second of these is heard.
    const code = expect.stringMatching(/^ERR_(STALE_LEASE|CONNECTION_LOST)$/);
    await expect(late).rejects.toMatchObject({ code });
  });

  it(
    "goes on after a worker that was lost between the checks and the receipt",
    async () => {
      const { at, events } = await dieAfter(
        { turns: () => [UNASKED], leads: true },
        { phase: "check" },
      );
      expect(payloads(events, "check")).toHaveLength(1);
      const deps = { store: at.store, checks: at.checks, usage: async () => USED };
      const { receipt } = await leadTask(at.contract, deps, async () => SAID);
      expect(receipt.terminal_state).toBe("succeeded");
      // The second one has looked itself.
      expect(payloads(await at.events(), "check")).toHaveLength(2);
    },
    SLOW,
  );

  describe("whose worker was lost while a check ran", () => {
    const target = "touch άρχισε; sleep 600";
    /** The command is on its way, and nobody will hear how far it came. */
    async function cutOff(more: Partial<LeadDeps> = {}) {
      const check = { check_id: "note", description: "Αργός", required: true };
      const { home, grant } = await Place.submit({
        contract: { acceptance_checks: [{ ...check, kind: "command", target }] },
      });
      const { root } = grant.run.contract.project;
      new OwnerRules(home.home).command("allow", ["touch"]).command("allow", ["sleep"]);
      const { server } = await replay("openai", [UNASKED]);
      const { program, end } = startWorker({
        ...{ appHome: home.home, grant, dialect: "openai", modelUrl: server.url },
        ...{ extra: "nothing", leads: true },
      });
      await until(() => existsSync(join(root, "άρχισε")), "the check has begun");
      program.kill("SIGKILL");
      await end;
      const at = await Place.hold(home, await takeOver(home.system, grant.run.run_id));
      const { store } = at;
      let leads = 0;
      // stands in: the check of the second worker, which would take ten minutes
      const checks: CheckRunner = {
        run: async ({ check_id }) => ({ check_id, outcome: "passed", detail: "" }),
      };
      const deps = { store, checks, usage: async () => USED, ...more };
      const { receipt } = await leadTask(at.contract, deps, async () => {
        leads += 1;
        return SAID;
      });
      return { receipt, leads, root, events: await at.events() };
    }

    it(
      "goes on in a copy of its own, where the next check begins from what is accepted",
      async () => {
        const { receipt, leads, events } = await cutOff({ isInCopy: true });
        expect([receipt.terminal_state, leads]).toEqual(["succeeded", 1]);
        expect(receipt.outstanding_effects).toEqual([]);
        // The record does not say more than what is known.
        const [seen] = payloads(events, "reconciled");
        expect(seen?.effects).toEqual([{ effect_id: expect.any(String), seen: "unknown" }]);
      },
      SLOW,
    );

    it(
      "ends with a receipt in the folder of a person, who has to look",
      async () => {
        const { receipt, leads, root } = await cutOff();
        expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
        expect(leads).toBe(0);
        expect(receipt.outstanding_effects).toMatchObject([{ target: root }]);
      },
      SLOW,
    );
  });

  it("refuses another contract than the one of the record", async () => {
    const { at, deps } = await scene();
    await expect(
      leadTask({ ...at.contract, goal: "κάτι άλλο" }, deps, async () => SAID),
    ).rejects.toMatchObject({ code: "ERR_CONTRACT_CHANGED" });
  });
});
