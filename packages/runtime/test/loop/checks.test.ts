/** The checks at the end, and the flags (plan H4 step 6, 5.4; gate M2: every flag on and off). */
import { validate } from "@harness/protocol";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { type FeatureFlag, FlagSet, RUNTIME_FLAGS } from "../../src/flags/registry.ts";
import type {
  AcceptanceCheck,
  CheckResult,
  CheckRunner,
  TaskContract,
} from "../../src/loop/ports.ts";
import { switchRow } from "../support/flag-row.ts";
import { args, call, calls, closeReplays, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, lines, OLD_NOTE, Place, payloads, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

type Outcome = "passed" | "failed" | "missing";
/** What the checks of the program say about these: a command that ends well, one that does not, and a question for a person. */
const REAL: Record<Outcome, Pick<AcceptanceCheck, "kind" | "target">> = {
  passed: { kind: "command", target: "cat note.md" },
  failed: { kind: "command", target: "cat λείπει.md" },
  missing: { kind: "person", target: "Is it right?" },
};
const check = (check_id: string, required: boolean, outcome: Outcome): AcceptanceCheck => ({
  ...{ check_id, description: `Έλεγχος ${check_id}`, required },
  ...REAL[outcome],
});
const two = (must: Outcome, nice: Outcome): Partial<TaskContract> => ({
  acceptance_checks: [check("must", true, must), check("nice", false, nice)],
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

/** The checks of the program, and what one of them says is changed. */
async function saying(
  change: (result: CheckResult) => CheckResult,
  contract = two("passed", "passed"),
) {
  const { adapter } = await replay("openai", [done]);
  const at = await Place.make({ contract });
  // stands in: checks with a fault, because ours answer about their own check and skip none that has to pass
  const checks: CheckRunner = {
    run: async (...given) => change(await at.checks.run(...given)),
  };
  return (await at.run(adapter, { checks })).receipt;
}

describe("a run succeeds", () => {
  it.each([
    // Nobody asked for it, and still nobody may read "succeeded" above a red test (D219).
    [{ must: "passed", nice: "failed" }, "failed", "check_failed"],
    [{ must: "passed", nice: "missing" }, "succeeded", undefined],
    [{ must: "failed", nice: "passed" }, "failed", "check_failed"],
    [{ must: "missing", nice: "passed" }, "failed", "check_missing"],
  ] as const)("only when every required check passed: %o", async (map, state, reason) => {
    const { adapter } = await replay("openai", [done]);
    const { receipt } = await run(adapter, { contract: two(map.must, map.nice) });
    expect(receipt.terminal_state).toBe(state);
    expect(receipt.state_reason).toBe(reason);
    expect(receipt.checks.map((result) => result.outcome)).toEqual([map.must, map.nice]);
    const evidence = receipt.checks.flatMap((result) => result.evidence ?? []);
    expect(evidence).toHaveLength(map.must === "missing" || map.nice === "missing" ? 1 : 2);
    expect(receipt.evidence).toEqual(expect.arrayContaining(evidence));
  });

  it.each([[{ must: "skipped", nice: "passed" }, "failed", "check_missing"]] as const)(
    "only when every required check passed: %o",
    async (map, state, reason) => {
      const receipt = await saying((result) =>
        result.check_id === "must" ? { ...result, outcome: map.must } : result,
      );
      expect(receipt).toMatchObject({ terminal_state: state, state_reason: reason });
      expect(receipt.checks.map((result) => result.outcome)).toEqual([map.must, map.nice]);
    },
  );

  it("not when a command that is not required could not run, but when it was left out", async () => {
    const nice = (outcome: "missing" | "skipped") => (result: CheckResult) =>
      result.check_id === "nice" ? { ...result, outcome } : result;
    expect(await saying(nice("missing"))).toMatchObject({
      ...{ terminal_state: "failed", state_reason: "check_missing" },
    });
    expect(await saying(nice("skipped"))).toMatchObject({ terminal_state: "succeeded" });
  });

  it("never by the word of the model, when nobody can decide the check", async () => {
    const { adapter } = await replay("openai", [done]);
    const { receipt, answer } = await run(adapter, { checks: undefined as never });
    expect(answer).toContain("περνούν");
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_missing" });
  });

  it("never by a check that broke, or that answered about another one", async () => {
    for (const change of [
      () => {
        throw new Error("no such command");
      },
      (result: CheckResult) => ({ ...result, check_id: "other" }),
      (result: CheckResult) => ({ ...result, outcome: "great" as never }),
    ]) {
      const receipt = await saying(change);
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_missing" });
    }
  });
});

describe("the answer of one check", () => {
  it("does not count for another one", async () => {
    // The first check says that the second one passed. The second one says that it failed.
    const contract = {
      acceptance_checks: [check("nice", false, "passed"), check("must", true, "failed")],
    };
    const receipt = await saying((result) => ({ ...result, check_id: "must" }), contract);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
  });
});

describe("the flags", () => {
  /** It fails until there is a 3 in the note, and shows the note. */
  const contract: Partial<TaskContract> = {
    acceptance_checks: [
      {
        ...{ check_id: "three", kind: "command", description: "Το τρία", required: true },
        target: "cat note.md; grep -q 3 note.md",
      },
    ],
  };
  const files = { "note.md": "παλιό κείμενο" };
  const repair = () => [
    done,
    calls(call("e", "write"), args({ ...OLD_NOTE, text: "3" })),
    says(text("Τώρα ναι")),
  ];

  it("are all off without a stored row, and `ours-all-off` runs a whole task", async () => {
    const { adapter, bodies } = await replay("openai", repair());
    const { receipt, flagsFired } = await run(adapter, {
      ...{ contract, files, flags: FlagSet.allOff() },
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
    const { receipt, events, flagsFired } = await run(adapter, { contract, files, flags });
    expect(receipt.terminal_state).toBe("succeeded");
    const told = server.player.requests[1]?.request.messages.at(-1)?.text;
    expect(told).toMatch(/Το τρία \(cat note\.md; .*\): exit 1 .*παλιό κείμενο/);
    // The model reads it as a message, and it is not the word of the person.
    expect(payloads(events, "input").map(({ role }) => role)).toEqual([
      ...["system", "user", "program"],
    ]);
    expect(flagsFired).toEqual({ "runtime.check_repair": 1 });
    expect(lines(events)).toContain("status repair running");

    const never = await replay("openai", [done, done, done]);
    const again = new FlagSet("*", [flag("runtime.check_repair", { kind: "number", value: 1 })]);
    const { receipt: still } = await run(never.adapter, {
      ...{ contract: two("failed", "passed"), flags: again },
    });
    expect(still.state_reason).toBe("check_failed");
    expect(never.server.player.requests).toHaveLength(2);
  });

  it("runtime.check_repair does not repair a check that nobody can decide", async () => {
    const flags = new FlagSet("*", [flag("runtime.check_repair", { kind: "number", value: 3 })]);
    const { adapter, server } = await replay("openai", [done, done]);
    const { receipt } = await run(adapter, { contract: two("missing", "passed"), flags });
    expect(receipt.state_reason).toBe("check_missing");
    expect(server.player.requests).toHaveLength(1);
  });

  it("runtime.prompt_cache asks for a cache in both dialects, and only then", async () => {
    const flags = () =>
      new FlagSet("*", [flag("runtime.prompt_cache", { kind: "switch", value: true })]);
    const openai = await replay("openai", [done]);
    const { flagsFired, at } = await run(openai.adapter, { flags: flags() });
    expect(openai.bodies[0]).toContain(`"prompt_cache_key":"${at.contract.session_id}"`);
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
    for (const { flag_id, off } of Object.values(RUNTIME_FLAGS)) {
      const row = { ...switchRow(flag_id, false), value: off, default_value: off };
      expect(validate("FeatureFlag", row)).toBeNull();
      expect([false, 0]).toContain(off.value);
    }
  });

  it("every check has an event, and only the first event of the checks moves the run", async () => {
    const { adapter } = await replay("openai", [done]);
    const { events } = await run(adapter, { contract: two("passed", "missing") });
    expect(lines(events).filter((line) => line.startsWith("status verifying"))).toHaveLength(1);
    expect(payloads(events, "check")).toMatchObject([
      { check_id: "must", outcome: "passed", required: true },
      { check_id: "nice", outcome: "missing", required: false },
    ]);
  });
});
