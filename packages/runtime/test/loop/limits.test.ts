/** Limits of turns, tokens, cost and time, and who may be asked at all (plan 5.4, H4, H8). */
import { renameSync } from "node:fs";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { systemClock } from "../../src/clock.ts";
import type { AttemptWish } from "../../src/kernel/run-store.ts";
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
import { closePlaces, closeTasks, Place, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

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

const utc = (at: number) => new Date(at).toISOString();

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
    // stands in: the key of a provider. The server of the test asks for none.
    broker: { credentialFor: async () => ({ scheme: "bearer", secret: new Secret("k") }) },
    fetch: async (input, init) => {
      asked += 1;
      return fetch(String(input).replace(REMOTE, server.url), init);
    },
  });
  return { adapter, server, asked: () => asked };
}
const outside = { privacy: { local_only: false, allowed_providers: ["remote"] } };
/** The owner allows money. Without this the kernel allows none. */
const RICH = { day: { max_cost_usd: 1_000 } };

/** A run whose owner allows money, and what it asked for before each request. */
async function paid(adapter: ReturnType<typeof adapterFor>, caps = {}) {
  const at = await Place.make({ contract: { ...outside, caps } });
  at.limits(RICH);
  const wishes: AttemptWish[] = [];
  const reserve = at.store.reserve.bind(at.store);
  // watches: the real budget of the kernel, and keeps what it was asked for.
  at.store.reserve = (wish) => {
    wishes.push(wish);
    return reserve(wish);
  };
  return { ...(await at.run(adapter)), wishes };
}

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
    const { receipt } = await paid(adapter, { max_cost_usd: 1 });
    expect(receipt.terminal_state).toBe("succeeded");
    const first = (600 * 10 + 400 * 1 + 100 * 100) / 1e6;
    expect(receipt.usage.cost_usd).toBeNull();
    const only = await remote([{ ...done, ...usage(1_000, 100, 400) }], priced);
    const once = await paid(only.adapter, { max_cost_usd: 1 });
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
    const [wish] = (await paid(adapter)).wishes;
    return wish?.costUsdHigh ?? Number.NaN;
  };

  it("of cost: no request that could go over it", async () => {
    const { adapter, server } = await remote([read("a", usage(1_000, 100)), read("b")], priced);
    const answer = (testModel.maxOutputTokens * 100) / 1e6;
    // Room for what goes in and for an answer of 50 tokens.
    const max_cost_usd = (await firstNeeds(priced)) - answer + 0.005;
    const { receipt, wishes } = await paid(adapter, { max_cost_usd });
    expect(receipt.state_reason).toBe("cost_limit");
    expect(server.player.requests).toHaveLength(1);
    expect(wishes).toHaveLength(1);
    expect(wishes[0]?.costUsdHigh).toBeCloseTo(max_cost_usd, 4);
    // The limit is computed in floats, so the high estimate may be above it by float noise only (1e-9 is far below a cent).
    expect(wishes[0]?.costUsdHigh).toBeLessThanOrEqual(max_cost_usd + 1e-9);
  });

  it("of cost: also with a price that counts only what goes in", async () => {
    const price = { inputPerMtok: 10, cachedInputPerMtok: 1, outputPerMtok: 0, asOf: "2026-03-01" };
    const turns = [read("a", usage(1_000, 100)), read("b", usage(1_000, 100)), done];
    const first = await firstNeeds({ ...priced, price });
    // It has cost 0.01 in the end. What is left is less than the next one can cost, although it is more than it would.
    for (const max_cost_usd of [first, first + 0.0099]) {
      const { adapter, server } = await remote(turns, { ...priced, price });
      const { receipt } = await paid(adapter, { max_cost_usd });
      expect(receipt.state_reason).toBe("cost_limit");
      expect(receipt.usage.cost_usd).toBeCloseTo(0.01, 9);
      expect(server.player.requests).toHaveLength(1);
    }
  });

  it.each([
    ["max_wall_ms", () => ({ caps: { max_wall_ms: 60_000 } }), "time_limit"],
    ["deadline_utc", (now: number) => ({ deadline_utc: utc(now + 60_000) }), "deadline"],
  ])("of time (%s): also in the middle of a command", async (_name, contract, reason) => {
    const command = "echo begins; sleep 100";
    const turn = calls(call("b", "bash"), args({ command }));
    const { adapter } = await replay("openai", [turn, done]);
    const at = await Place.make({ contract });
    // The command runs in the sandbox of the kernel by then.
    at.before.set("bash", () => void setTimeout(() => at.clock.pass(60_000), 700));
    const began = Date.now();
    const { receipt, effects } = await at.run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "budget_exhausted", state_reason: reason });
    expect(effects).toMatchObject([{ target: "bash", state: "confirmed" }]);
    expect(Date.now() - began).toBeLessThan(50_000);
  });

  it.each([
    [50_000, 120_000, "time_limit"],
    [120_000, 60_000, "deadline"],
  ])(
    "of time: %i ms or a deadline after %i ms, whichever is first",
    async (max_wall_ms, deadline, reason) => {
      for (const isOver of [false, true]) {
        const { adapter } = await replay("openai", [read("a"), done]);
        const at = await Place.make({
          contract: (now) => ({
            ...{ caps: { max_wall_ms }, deadline_utc: utc(now + deadline) },
            // Only a person decides here, so no time is kept for a check.
            acceptance_checks: [BY_PERSON],
          }),
        });
        const last = Date.parse(at.contract.deadline_utc ?? "");
        // Of the time before a deadline the receipt needs the last twelve seconds.
        const end = reason === "deadline" ? last - 12_000 : at.clock.now() + max_wall_ms;
        at.before.set("read", () => at.clock.pass(end - at.clock.now() - (isOver ? 0 : 1)));
        const { receipt } = await at.run(adapter);
        expect(receipt.state_reason).toBe(isOver ? reason : undefined);
        // The token of the run ends at the deadline, so the receipt has to come before it.
        expect(Date.parse(receipt.finished_utc)).toBeLessThan(last);
      }
    },
  );

  it.each([
    ["the time of the run", { caps: { max_wall_ms: 100_000 } }, 90_000, "time_limit"],
    ["a long run", { caps: { max_wall_ms: 3_600_000 } }, 3_480_000, "time_limit"],
    ["a deadline", null, null, "deadline"],
  ])("the last part of %s belongs to the checks, and no request begins in it", async (...given) => {
    const [, caps, after, reason] = given;
    for (const isLate of [false, true]) {
      const { adapter, server } = await replay("openai", [read("a"), done]);
      const at = await Place.make({
        contract: (now) => caps ?? { deadline_utc: utc(now + 112_000) },
      });
      const begun = at.clock.now();
      const whole = Date.parse(at.contract.deadline_utc ?? "") - 12_000 - begun;
      const from = after ?? Math.ceil(whole * 0.9);
      at.before.set("read", () => at.clock.pass(from - (isLate ? 0 : 1)));
      const { receipt } = await at.run(adapter);
      expect(receipt.terminal_state).toBe(isLate ? "budget_exhausted" : "succeeded");
      expect(receipt.state_reason).toBe(isLate ? reason : undefined);
      expect(server.player.requests).toHaveLength(isLate ? 1 : 2);
      expect(receipt.checks).toMatchObject([{ outcome: "passed" }]);
    }
  });

  it("of time: the receipt comes before the deadline, also after a tool and a look that do not listen", async () => {
    const edit = calls(call("e", "write"), args({ path: "a.md", text: "νέο" }));
    const { adapter } = await replay("openai", [edit, done]);
    // The kernel has its own time, so this run has the real one too.
    const at = await Place.make({ contract: (now) => ({ deadline_utc: utc(now + 9_000) }) });
    // stands in: a tool and a disk with a fault, because each real one ends when it is told
    const hang = () => new Promise<never>(() => {});
    at.before.set("write", hang);
    const { receipt } = await at.run(adapter, {
      ...{ host: { ...at.host, probe: hang }, clock: systemClock, settings: { graceMs: 1_500 } },
    });
    expect(receipt.state_reason).toBe("deadline");
    expect(receipt.outstanding_effects).toMatchObject([{ target: "a.md", state: "unknown" }]);
    const deadline = Date.parse(at.contract.deadline_utc ?? "");
    expect(Date.parse(receipt.finished_utc)).toBeLessThan(deadline);
    // The kernel took it with the token of the run, which is worth nothing after the deadline.
    expect(await at.receipt()).toEqual(receipt);
    expect(Date.now()).toBeLessThan(deadline);
  });

  it("of time: counted from the submit, not from the start of a worker", async () => {
    const { adapter } = await replay("openai", [read("a"), done]);
    const at = await Place.make({ contract: { caps: { max_wall_ms: 60_000 } } });
    // No worker was free for so long.
    at.clock.pass(50_000);
    at.before.set("read", () => at.clock.pass(10_000));
    expect((await at.run(adapter)).receipt.state_reason).toBe("time_limit");
  });

  it("of time: a clock that is set back does not end a run before it began", async () => {
    const { adapter } = await replay("openai", [read("a"), done]);
    const at = await Place.make();
    at.before.set("read", () => at.clock.pass(-3_600_000));
    const { receipt } = await at.run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(receipt.finished_utc).toBe(receipt.started_utc);
  });

  it("of time: a run whose time was over before it began sends nothing", async () => {
    const { adapter, server } = await replay("openai", [done]);
    const at = await Place.make({ contract: (now) => ({ deadline_utc: utc(now + 60_000) }) });
    at.clock.pass(60_001);
    const { receipt } = await at.run(adapter);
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
    const gone = await Place.make();
    renameSync(gone.root, `${gone.root}-moved`);
    expect((await gone.run(adapter)).receipt.state_reason).toBe("project_missing");
    expect(server.player.requests).toHaveLength(0);
  });

  it("a local model that does not answer never leads to a request outside", async () => {
    const adapter = adapterFor("openai", "http://127.0.0.1:9");
    const { receipt, at } = await run(adapter);
    expect(receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "provider_unreachable",
    });
    expect(at.clock.slept).toHaveLength(2);
  });
});
