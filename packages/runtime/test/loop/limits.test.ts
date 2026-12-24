/** Limits of turns, tokens, cost and time, and who may be asked at all (plan 5.4, H4, H8). */
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import { Secret } from "../../src/providers/credentials.ts";
import type { ModelInfo } from "../../src/providers/types.ts";
import {
  adapterFor,
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  testModel,
  text,
} from "../support/replay.ts";
import { contractOf, run, START, TestClock, World } from "../support/task.ts";

afterEach(closeReplays);

const usage = (input: number, output: number, cached = 0) => ({
  usage: {
    dialect: "openai",
    prompt_tokens: input,
    completion_tokens: output,
    cached_tokens: cached,
  },
});
const read = (id: string, extra = {}) => ({
  ...calls(call(id, "read"), args({ path: "note.md" })),
  ...extra,
});
const done = says(text("Έτοιμο"));
const priced: ModelInfo = {
  ...testModel,
  price: { inputPerMtok: 10, cachedInputPerMtok: 1, outputPerMtok: 100, asOf: "2026-03-01" },
};

/** The same replay as if it were a provider outside: https, with a key, and allowed by the contract. */
const BY_PERSON = {
  check_id: "person",
  kind: "person" as const,
  description: "You find it right",
  target: "Is this right?",
  required: false,
};
const REMOTE = "https://models.example.com";
async function remote(turns: unknown[], model: ModelInfo) {
  const { server } = await replay("openai", turns);
  let asked = 0;
  const adapter = adapterFor("openai", REMOTE, {
    id: "remote",
    models: [model],
    broker: { credentialFor: async () => ({ scheme: "bearer", secret: new Secret("k") }) },
    fetch: async (input, init) => {
      asked += 1;
      return fetch(String(input).replace(REMOTE, server.url), init);
    },
  });
  return { adapter, server, asked: () => asked };
}
const outside = { privacy: { local_only: false, allowed_providers: ["remote"] } };

describe("a limit ends the run with its own reason", () => {
  it("of turns: no request is sent after the last one", async () => {
    const { adapter, server } = await replay("openai", [read("a"), read("b"), read("c"), done]);
    const { receipt } = await run(adapter, { contract: { caps: { max_turns: 2 } } });
    expect(receipt).toMatchObject({
      terminal_state: "budget_exhausted",
      state_reason: "turn_limit",
    });
    expect(server.player.requests).toHaveLength(2);
    // The checks still say where the work stands, and a passed one does not make a run succeed that has not said that it is done.
    expect(receipt.checks).toMatchObject([{ outcome: "passed" }]);
  });

  it("of zero turns: nothing is sent at all", async () => {
    const { adapter, server } = await replay("openai", [done]);
    const { receipt } = await run(adapter, { contract: { caps: { max_turns: 0 } } });
    expect(receipt.state_reason).toBe("turn_limit");
    expect(server.player.requests).toHaveLength(0);
    expect(receipt.usage).toMatchObject({ output_tokens: 0, cost_usd: 0 });
  });

  it("of tokens: the answer may only be as long as the rest allows", async () => {
    const { adapter, server, bodies } = await replay("openai", [
      read("a", usage(700, 100)),
      read("b", usage(900, 400)),
      done,
    ]);
    const caps = { max_tokens: 2_000 };
    const { receipt } = await run(adapter, { contract: { caps } });
    expect(receipt.state_reason).toBe("token_limit");
    expect(server.player.requests).toHaveLength(2);
    const asked = bodies.map((body) => JSON.parse(body).max_completion_tokens as number);
    // The second request counts the 800 tokens of the first and its own input.
    expect(asked[0]).toBeLessThanOrEqual(2_000);
    expect(asked[1]).toBeLessThan(1_200);
  });

  it("of tokens: also when the provider reports nothing", async () => {
    const many = Array.from({ length: 30 }, (_, n) => read(`c${n}`));
    const { adapter } = await replay("openai", many);
    const { receipt } = await run(adapter, { contract: { caps: { max_tokens: 3_000 } } });
    expect(receipt.state_reason).toBe("token_limit");
    // What nobody reported stays unknown. The estimate is for the limit only.
    expect(receipt.usage.output_tokens).toBeNull();
  });

  it("of cost: counted with the dated price, cached tokens at their own", async () => {
    const { adapter } = await remote([read("a", usage(1_000, 100, 400)), done], priced);
    const { receipt } = await run(adapter, { contract: { ...outside, caps: { max_cost_usd: 1 } } });
    expect(receipt.terminal_state).toBe("succeeded");
    const first = (600 * 10 + 400 * 1 + 100 * 100) / 1e6;
    expect(receipt.usage.cost_usd).toBeNull();
    const only = await remote([{ ...done, ...usage(1_000, 100, 400) }], priced);
    const once = await run(only.adapter, { contract: { ...outside, caps: { max_cost_usd: 1 } } });
    expect(once.receipt.usage).toMatchObject({
      cost_usd: first,
      cost_source: "dated_price_table",
      input_uncached_tokens: 600,
      input_cached_tokens: 400,
    });
  });

  /** What the first request reserves. It counts its letters, as if they were written into a cache, so this is more than it costs. */
  const firstNeeds = async (model: ModelInfo): Promise<number> => {
    const { adapter } = await remote([done], model);
    const [charge] = (await run(adapter, { contract: outside })).store.charges.values();
    return charge?.wish.costUsdHigh ?? Number.NaN;
  };

  it("of cost: no request that could go over it", async () => {
    const { adapter, server } = await remote([read("a", usage(1_000, 100)), read("b")], priced);
    const answer = (testModel.maxOutputTokens * 100) / 1e6;
    // Room for what goes in and for an answer of 50 tokens.
    const max_cost_usd = (await firstNeeds(priced)) - answer + 0.005;
    const { receipt, store } = await run(adapter, {
      contract: { ...outside, caps: { max_cost_usd } },
    });
    expect(receipt.state_reason).toBe("cost_limit");
    expect(server.player.requests).toHaveLength(1);
    const [first] = store.charges.values();
    expect(first?.wish.costUsdHigh).toBeCloseTo(max_cost_usd, 4);
    expect(first?.wish.costUsdHigh).toBeLessThanOrEqual(max_cost_usd);
  });

  it("of cost: also with a price that counts only what goes in", async () => {
    const price = { inputPerMtok: 10, cachedInputPerMtok: 1, outputPerMtok: 0, asOf: "2026-03-01" };
    const turns = [read("a", usage(1_000, 100)), read("b", usage(1_000, 100)), done];
    const first = await firstNeeds({ ...priced, price });
    // It has cost 0.01 in the end. What is left is less than the next one can cost, although it is more than it would.
    for (const max_cost_usd of [first, first + 0.0099]) {
      const { adapter, server } = await remote(turns, { ...priced, price });
      const { receipt } = await run(adapter, { contract: { ...outside, caps: { max_cost_usd } } });
      expect(receipt.state_reason).toBe("cost_limit");
      expect(receipt.usage.cost_usd).toBeCloseTo(0.01, 9);
      expect(server.player.requests).toHaveLength(1);
    }
  });

  it.each([
    ["max_wall_ms", { caps: { max_wall_ms: 60_000 } }, "time_limit"],
    ["deadline_utc", { deadline_utc: new Date(START + 60_000).toISOString() }, "deadline"],
  ])("of time (%s): also in the middle of a tool", async (_name, contract, reason) => {
    const { adapter } = await replay("openai", [read("a"), done]);
    const clock = new TestClock();
    const world = new World();
    world.acts.set("read", async (_call, signal) => {
      clock.pass(60_000);
      signal.throwIfAborted();
      return { ok: true, text: "too late" };
    });
    const { receipt } = await run(adapter, { contract, clock, world });
    expect(receipt).toMatchObject({ terminal_state: "budget_exhausted", state_reason: reason });
  });

  it.each([
    [50_000, 120_000, 50_000, "time_limit"],
    [120_000, 60_000, 48_000, "deadline"],
  ])(
    "of time: %i ms or a deadline after %i ms, whichever is first",
    async (max_wall_ms, deadline, at, reason) => {
      const deadline_utc = new Date(START + deadline).toISOString();
      for (const passed of [at - 1, at]) {
        const { adapter } = await replay("openai", [read("a"), done]);
        const clock = new TestClock();
        const world = new World();
        world.acts.set("read", () => {
          clock.pass(passed);
          return { ok: true, text: "" };
        });
        // Only a person decides here, so no time is kept for a check.
        const contract = {
          ...{ caps: { max_wall_ms }, deadline_utc },
          acceptance_checks: [BY_PERSON],
        };
        const { receipt } = await run(adapter, { contract, clock, world });
        expect(receipt.state_reason).toBe(passed === at ? reason : undefined);
        // The token of the run ends at the deadline, so the receipt has to come before it.
        expect(Date.parse(receipt.finished_utc)).toBeLessThan(Date.parse(deadline_utc));
      }
    },
  );

  it.each([
    ["the time of the run", { caps: { max_wall_ms: 100_000 } }, 90_000, "time_limit"],
    ["a long run", { caps: { max_wall_ms: 3_600_000 } }, 3_480_000, "time_limit"],
    ["a deadline", { deadline_utc: new Date(START + 112_000).toISOString() }, 90_000, "deadline"],
  ])("the last part of %s belongs to the checks, and no request begins in it", async (...given) => {
    const [, contract, from, reason] = given;
    for (const passed of [from - 1, from]) {
      const { adapter, server } = await replay("openai", [read("a"), done]);
      const clock = new TestClock();
      const world = new World();
      world.acts.set("read", () => {
        clock.pass(passed);
        return { ok: true, text: "" };
      });
      const { receipt } = await run(adapter, { contract, clock, world });
      const isLate = passed === from;
      expect(receipt.terminal_state).toBe(isLate ? "budget_exhausted" : "succeeded");
      expect(receipt.state_reason).toBe(isLate ? reason : undefined);
      expect(server.player.requests).toHaveLength(isLate ? 1 : 2);
      expect(receipt.checks).toMatchObject([{ outcome: "passed" }]);
    }
  });

  it("of time: the receipt comes before the deadline, also after a tool and a look that do not listen", async () => {
    const edit = calls(call("e", "edit"), args({ path: "note.md", text: "νέο" }));
    const { adapter } = await replay("openai", [edit, done]);
    const clock = new TestClock();
    const world = new World();
    let over = false;
    const tick = () => {
      if (over) return;
      clock.pass(100);
      setImmediate(tick);
    };
    world.acts.set("edit", () => {
      tick();
      return new Promise<never>(() => {});
    });
    world.probe = () => new Promise<never>(() => {});
    const deadline = START + 60_000;
    const contract = { deadline_utc: new Date(deadline).toISOString() };
    const { receipt } = await run(adapter, { contract, clock, world });
    over = true;
    expect(receipt.state_reason).toBe("deadline");
    expect(Date.parse(receipt.finished_utc)).toBeLessThan(deadline);
  });

  it("of time: counted from the submit, not from the start of a worker", async () => {
    const { adapter } = await replay("openai", [read("a"), done]);
    const contract = { caps: { max_wall_ms: 60_000 } };
    const clock = new TestClock();
    const store = new MemoryRunStore(contractOf(contract), () => clock.now());
    clock.pass(50_000);
    const world = new World();
    world.acts.set("read", () => {
      clock.pass(10_000);
      return { ok: true, text: "" };
    });
    const { receipt } = await run(adapter, { contract, clock, world, store });
    expect(receipt.state_reason).toBe("time_limit");
  });

  it("of time: a clock that is set back does not end a run before it began", async () => {
    const { adapter } = await replay("openai", [read("a"), done]);
    const clock = new TestClock();
    const world = new World();
    world.acts.set("read", () => {
      clock.pass(-3_600_000);
      return { ok: true, text: "" };
    });
    const { receipt } = await run(adapter, { clock, world });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(receipt.finished_utc).toBe(receipt.started_utc);
  });

  it("of time: a run whose time was over before it began sends nothing", async () => {
    const { adapter, server } = await replay("openai", [done]);
    const contract = { deadline_utc: new Date(START - 1).toISOString() };
    const { receipt } = await run(adapter, { contract });
    expect(receipt.state_reason).toBe("deadline");
    expect(server.player.requests).toHaveLength(0);
  });
});

describe("who may be asked", () => {
  it("a run that is local only sends nothing outside, whatever else is allowed", async () => {
    const { adapter, asked } = await remote([done], priced);
    for (const privacy of [
      { local_only: true, allowed_providers: ["remote"] },
      { local_only: false, allowed_providers: [] },
      { local_only: false, allowed_providers: ["another"] },
    ]) {
      const { receipt } = await run(adapter, { contract: { privacy } });
      expect(receipt).toMatchObject({
        terminal_state: "failed",
        state_reason: "provider_not_allowed",
      });
    }
    expect(asked()).toBe(0);
  });

  it("a local provider that the contract does not name is not asked either", async () => {
    const { adapter, server } = await replay("openai", [done]);
    const privacy = { local_only: true, allowed_providers: ["another"] };
    const { receipt } = await run(adapter, { contract: { privacy } });
    expect(receipt.state_reason).toBe("provider_not_allowed");
    expect(server.player.requests).toHaveLength(0);
  });

  it("a limit of the cost with a price that nobody knows is refused before anything is spent", async () => {
    const { adapter, asked } = await remote([done], { ...testModel, price: null });
    const contract = { ...outside, caps: { max_cost_usd: 1 } };
    const { receipt } = await run(adapter, { contract });
    expect(receipt.state_reason).toBe("cost_unknown");
    expect(asked()).toBe(0);
  });

  it("a local model costs nothing that can be limited, and says so", async () => {
    const { adapter } = await replay("openai", [{ ...done, ...usage(10, 5) }]);
    const { receipt } = await run(adapter, { contract: { caps: { max_cost_usd: 0 } } });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(receipt.usage).toMatchObject({ cost_usd: null, cost_source: "local_unpriced" });
  });

  it("an unknown model and a missing project end the run before a request", async () => {
    const { adapter, server } = await replay("openai", [done]);
    expect((await run(adapter, { modelId: "x" })).receipt.state_reason).toBe("model_unknown");
    const gone = await run(adapter, { projectExists: async () => false });
    expect(gone.receipt.state_reason).toBe("project_missing");
    expect(server.player.requests).toHaveLength(0);
  });

  it("a local model that does not answer never leads to a request outside", async () => {
    const adapter = adapterFor("openai", "http://127.0.0.1:9");
    const { receipt, clock } = await run(adapter);
    expect(receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "provider_unreachable",
    });
    expect(clock.slept).toHaveLength(2);
  });
});
