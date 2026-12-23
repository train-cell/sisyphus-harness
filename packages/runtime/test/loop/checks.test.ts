/** The checks at the end, and the flags (plan H4 step 6, 5.4; gate M2: every flag on and off). */
import { validate } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { defaultRows, type FeatureFlag, FlagSet, RUNTIME_FLAGS } from "../../src/flags/registry.ts";
import type { CheckRunner, TaskContract } from "../../src/loop/ports.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { lines, payloads, run } from "../support/task.ts";

afterEach(closeReplays);

const check = (check_id: string, required: boolean) =>
  ({
    check_id,
    kind: "test",
    description: `Έλεγχος ${check_id}`,
    target: "npm test",
    required,
  }) as const;
const two: Partial<TaskContract> = {
  acceptance_checks: [check("must", true), check("nice", false)],
};
const outcomes = (
  map: Record<string, "passed" | "failed" | "skipped" | "missing">,
): CheckRunner => ({
  run: async ({ check_id }) => ({
    check_id,
    outcome: map[check_id] ?? "missing",
    detail: "λεπτομέρεια",
    evidence: `evidence://${check_id}`,
  }),
});
const done = says(text("Όλα τα tests περνούν!"));
const flag = (flag_id: string, value: FeatureFlag["value"], model_id = "*"): FeatureFlag => ({
  flag_id,
  model_id,
  value,
  default_value: value,
  proven_benefit: false,
  times_fired_30d: 0,
  updated_at: "2026-03-01T00:00:00Z",
});

describe("a run succeeds", () => {
  it.each([
    [{ must: "passed", nice: "failed" }, "succeeded", undefined],
    [{ must: "failed", nice: "passed" }, "failed", "check_failed"],
    [{ must: "missing", nice: "passed" }, "failed", "check_missing"],
    [{ must: "skipped", nice: "passed" }, "failed", "check_missing"],
  ] as const)("only when every required check passed: %o", async (map, state, reason) => {
    const { adapter } = await replay("openai", [done]);
    const { receipt } = await run(adapter, { contract: two, checks: outcomes(map) });
    expect(receipt.terminal_state).toBe(state);
    expect(receipt.state_reason).toBe(reason);
    expect(receipt.checks.map((result) => result.outcome)).toEqual([map.must, map.nice]);
    expect(receipt.evidence).toEqual(
      expect.arrayContaining(["evidence://must", "evidence://nice"]),
    );
  });

  it("never by the word of the model, when nobody can decide the check", async () => {
    const { adapter } = await replay("openai", [done]);
    const { receipt, answer } = await run(adapter, { checks: undefined as never });
    expect(answer).toContain("περνούν");
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_missing" });
  });

  it("never by a check that broke, or that answered about another one", async () => {
    const wrong: CheckRunner[] = [
      {
        run: async () => {
          throw new Error("no such command");
        },
      },
      { run: async () => ({ check_id: "other", outcome: "passed", detail: "ok" }) },
      { run: async ({ check_id }) => ({ check_id, outcome: "great" as never, detail: "ok" }) },
    ];
    for (const checks of wrong) {
      const { adapter } = await replay("openai", [done]);
      const { receipt } = await run(adapter, { checks });
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_missing" });
    }
  });
});

describe("the answer of one check", () => {
  it("does not count for another one", async () => {
    // The first check says that the second one passed. The second one says that it failed.
    const contract = { acceptance_checks: [check("nice", false), check("must", true)] };
    const checks: CheckRunner = {
      run: async ({ check_id }) => ({
        check_id: "must",
        outcome: check_id === "nice" ? "passed" : "failed",
        detail: "x",
      }),
    };
    const { adapter } = await replay("openai", [done]);
    const { receipt } = await run(adapter, { contract, checks });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
  });
});

describe("the flags", () => {
  const failsOnce = (): CheckRunner => {
    let times = 0;
    return {
      run: async ({ check_id }) => {
        times += 1;
        const outcome = times === 1 ? "failed" : "passed";
        return { check_id, outcome, detail: "expected 3, got 4" };
      },
    };
  };
  const repair = () => [
    done,
    calls(call("e", "edit"), args({ path: "note.md", text: "3" })),
    says(text("Τώρα ναι")),
  ];

  it("are all off without a stored row, and `ours-all-off` runs a whole task", async () => {
    const { adapter, bodies } = await replay("openai", repair());
    const { receipt, flagsFired } = await run(adapter, {
      checks: failsOnce(),
      flags: FlagSet.allOff(),
    });
    expect(receipt.state_reason).toBe("check_failed");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain("cache");
    expect(flagsFired).toEqual({});
  });

  it("runtime.check_repair gives a failed check back to the model, as often as it says", async () => {
    const flags = new FlagSet("replay-model", [
      flag("runtime.check_repair", { kind: "number", value: 1 }),
    ]);
    const { adapter, server } = await replay("openai", repair());
    const { receipt, store, flagsFired } = await run(adapter, { checks: failsOnce(), flags });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(server.player.requests[1]?.request.messages.at(-1)?.text).toContain("expected 3, got 4");
    expect(flagsFired).toEqual({ "runtime.check_repair": 1 });
    expect(lines(store)).toContain("status repair running");

    const never = await replay("openai", [done, done, done]);
    const checks = outcomes({ note: "failed" });
    const again = new FlagSet("*", [flag("runtime.check_repair", { kind: "number", value: 1 })]);
    const { receipt: still } = await run(never.adapter, { checks, flags: again });
    expect(still.state_reason).toBe("check_failed");
    expect(never.server.player.requests).toHaveLength(2);
  });

  it("runtime.check_repair does not repair a check that nobody can decide", async () => {
    const flags = new FlagSet("*", [flag("runtime.check_repair", { kind: "number", value: 3 })]);
    const { adapter, server } = await replay("openai", [done, done]);
    const { receipt } = await run(adapter, { checks: outcomes({}), flags });
    expect(receipt.state_reason).toBe("check_missing");
    expect(server.player.requests).toHaveLength(1);
  });

  it("runtime.prompt_cache asks for a cache in both dialects, and only then", async () => {
    const flags = () =>
      new FlagSet("*", [flag("runtime.prompt_cache", { kind: "switch", value: true })]);
    const openai = await replay("openai", [done]);
    const { flagsFired } = await run(openai.adapter, { flags: flags() });
    expect(openai.bodies[0]).toContain('"prompt_cache_key":"session-1"');
    expect(flagsFired).toEqual({ "runtime.prompt_cache": 1 });
    const anthropic = await replay("anthropic", [done, done]);
    await run(anthropic.adapter, { flags: flags() });
    expect(anthropic.bodies[0]).toContain('"cache_control":{"type":"ephemeral"}');
    await run(anthropic.adapter);
    expect(anthropic.bodies[1]).not.toContain("cache_control");
  });

  it("a row for the model wins over the row for every model", () => {
    const rows = [
      flag("runtime.check_repair", { kind: "number", value: 2 }),
      flag("runtime.check_repair", { kind: "number", value: 5 }, "small"),
    ];
    expect(new FlagSet("small", rows).number("check_repair")).toBe(5);
    expect(new FlagSet("large", rows).number("check_repair")).toBe(2);
    expect(new FlagSet("large", []).isOn("prompt_cache")).toBe(false);
  });

  it("a value that makes no sense is refused by name", () => {
    for (const value of [
      { kind: "switch", value: true },
      { kind: "number", value: 1.5 },
      { kind: "number", value: -1 },
      { kind: "number", value: 11 },
    ] as const) {
      expect(() => new FlagSet("*", [flag("runtime.check_repair", value)])).toThrow(
        expect.objectContaining({ code: "ERR_FLAG_VALUE" }),
      );
    }
  });

  it("the registry is data that the ledger takes, and every default is off", () => {
    const rows = defaultRows("2026-03-01T00:00:00Z");
    expect(rows).toHaveLength(Object.keys(RUNTIME_FLAGS).length);
    for (const row of rows) {
      expect(validate("FeatureFlag", row)).toBeNull();
      expect(row).toMatchObject({ model_id: "*", proven_benefit: false });
      expect([false, 0]).toContain(row.value.value);
      expect(row.value).toEqual(row.default_value);
    }
  });

  it("every check has an event, and only the first event of the checks moves the run", async () => {
    const { adapter } = await replay("openai", [done]);
    const { store } = await run(adapter, { contract: two, checks: outcomes({ must: "passed" }) });
    expect(payloads(store, "check")).toMatchObject([
      { check_id: "must", outcome: "passed", required: true },
      { check_id: "nice", outcome: "missing", required: false },
    ]);
  });
});
