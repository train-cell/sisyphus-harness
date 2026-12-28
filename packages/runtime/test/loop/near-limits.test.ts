/**
 * A word before a limit is reached: at 70 and at 85 percent of the money or the tokens of the run, of a provider, of the day and of the month,
 * once each (plan H8, §14). The kernel counts and the limits are its own; the run only says how near it is.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { NewEvent, RunEvent, WrittenEvent } from "../../src/kernel/run-store.ts";
import { NearLimits, NearTask } from "../../src/loop/near-limits.ts";
import type { TaskContract } from "../../src/loop/ports.ts";
import { Secret } from "../../src/providers/credentials.ts";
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
import { closePlaces, closeTasks, Place, payloads } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const usage = (input: number, output: number) => ({
  usage: { dialect: "openai", prompt_tokens: input, completion_tokens: output, cached_tokens: 0 },
});
const reads = (used: object) => ({
  ...calls(call("r", "read"), args({ path: "note.md" })),
  ...used,
});
const done = (used: object) => ({ ...says(text("Έτοιμο")), ...used });

let providers = 0;
async function scene(turns: unknown[], contract: Partial<TaskContract> = {}) {
  providers += 1;
  const id = `near-${providers}`;
  const { adapter } = await replay("openai", turns, { id });
  return { id, adapter, at: await Place.make({ contract }) };
}
const said = (events: Parameters<typeof payloads>[0]) =>
  payloads(events, "near_limit").map(({ limit, what, step }) => [limit, what, step]);

describe("a run that comes near its limit of tokens", () => {
  const caps = { max_tokens: 100_000 };

  it("says so at 70 and at 85 percent, once each, right after the request that has used them", async () => {
    const { at, adapter } = await scene(
      [
        reads(usage(60_000, 100)),
        reads(usage(10_500, 100)),
        reads(usage(1_000, 100)),
        reads(usage(14_000, 100)),
        done(usage(1_000, 100)),
      ],
      { caps },
    );
    const { receipt, events, nearLimits } = await at.run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(payloads(events, "near_limit")).toEqual([
      {
        ...{ phase: "near_limit", turn: 2, limit: "run", what: "tokens" },
        ...{ step: 70, percent: 70, spent: 70_700, most: 100_000 },
      },
      {
        ...{ phase: "near_limit", turn: 4, limit: "run", what: "tokens" },
        ...{ step: 85, percent: 85, spent: 85_900, most: 100_000 },
      },
    ]);
    // The receipt has the last word of each limit.
    expect(nearLimits).toEqual([
      { limit: "run", what: "tokens", step: 85, percent: 85, spent: 85_900, most: 100_000 },
    ]);
  });

  it("says only the higher one when it goes past both at once, and nothing below 70 percent", async () => {
    const far = await scene([done(usage(69_800, 100))], { caps });
    expect(said((await far.at.run(far.adapter)).events)).toEqual([]);
    const near = await scene([reads(usage(90_000, 100)), done(usage(10, 1))], { caps });
    expect(said((await near.at.run(near.adapter)).events)).toEqual([["run", "tokens", 85]]);
  });

  it("does not say it again when another worker goes on with the run", async () => {
    const { at, adapter, id } = await scene([reads(usage(75_000, 100)), done(usage(500, 1))], {
      caps,
    });
    const settle = at.store.settleCharge.bind(at.store);
    let ended = 0;
    // watches: the real budget of the kernel, whose connection ends after the second request.
    at.store.settleCharge = async (...given) => {
      ended += 1;
      if (ended === 2) await at.store.close();
      return settle(...given);
    };
    await expect(at.run(adapter)).rejects.toMatchObject({ code: "ERR_CLOSED" });
    const next = await at.takeOver();
    const again = await replay("openai", [done(usage(500, 1))], { id });
    const { events, nearLimits } = await next.run(again.adapter);
    // Nobody knows what the cut request has used, so the most that it can be may take the run over the next step. The first one is said once.
    expect(said(events).filter(([, , step]) => step === 70)).toEqual([["run", "tokens", 70]]);
    expect(nearLimits.map(({ limit }) => limit)).toEqual(["run"]);
  });
});

describe("a run that leads others", () => {
  it("says a step once for all of them, also when two end at once and after another worker of it has said it", async () => {
    const { at, adapter, id } = await scene([reads(usage(75_000, 100)), done(usage(500, 1))], {
      caps: { max_tokens: 100_000 },
    });
    const settle = at.store.settleCharge.bind(at.store);
    // watches: the real budget of the kernel, whose connection ends after the first request.
    at.store.settleCharge = async (...given) => {
      const settled = await settle(...given);
      await at.store.close();
      return settled;
    };
    await expect(at.run(adapter)).rejects.toMatchObject({ code: "ERR_CLOSED" });
    const { store } = await at.takeOver();
    const written: RunEvent[] = [];
    // stands in: the record of a run that leads. It keeps what is written, in order.
    const place = (events: readonly RunEvent[]) => ({
      events,
      append: async ({ type, payload }: NewEvent) => {
        const event = { event_type: type, payload } as RunEvent;
        written.push(event);
        return { event, names: {} } as unknown as WrittenEvent;
      },
    });
    const first = new NearTask({ store, providerId: id, at: place([]) });
    first.used({ tokens: 75_100, cost: 0 });
    first.used({ tokens: 75_100, cost: 0 });
    await first.settled();
    expect(said(written)).toEqual([["run", "tokens", 70]]);
    // What several of them use at once is one question to the kernel, and it is waited for.
    written.length = 0;
    let asked = 0;
    const counted = new NearTask({
      ...{ providerId: id, at: place([]) },
      // stands in: other work between the two questions, which nobody does here, so the limit is far away at first. The numbers are the kernel's.
      store: {
        limitsUsed: async (provider) => {
          asked += 1;
          const far = asked === 1 ? 1_000 : 1;
          return (await store.limitsUsed(provider)).map((one) => ({
            ...one,
            most: one.most * far,
          }));
        },
      },
    });
    await counted.settled();
    for (const tokens of [8e7, 1, 1, 1]) counted.used({ tokens, cost: 0 });
    await counted.settled();
    expect([asked, said(written)]).toEqual([2, [["run", "tokens", 70]]]);
    const next = new NearTask({ store, providerId: id, at: place([...written]) });
    next.used({ tokens: 90_000, cost: 0 });
    await next.settled();
    expect(written).toHaveLength(1);
    expect(next.said).toEqual(first.said);
  });

  it("stops nobody when the record is gone", async () => {
    const { at, id } = await scene([done(usage(1, 1))], { caps: { max_tokens: 100_000 } });
    await at.store.close();
    const append = () => Promise.reject(new Error("nothing is written"));
    const near = new NearTask({ store: at.store, providerId: id, at: { events: [], append } });
    near.used({ tokens: 99_000, cost: 1 });
    await expect(near.settled()).resolves.toBeUndefined();
    expect(near.said).toEqual([]);
  });
});

describe("the limits of the owner", () => {
  /** What this and every other run has used by now. Other tests count in the same day. */
  const now = async (at: Place, id: string) => {
    const of = (used: { settled_tokens: number; uncertain_tokens: number }) =>
      used.settled_tokens + used.uncertain_tokens;
    const budget = await at.budgetAt(id);
    return { day: of(budget.day), month: of(budget.month) };
  };

  it("are said by their name: the provider, the day and the month", async () => {
    const { at, adapter, id } = await scene([
      reads(usage(3_000, 0)),
      reads(usage(500, 0)),
      done(usage(500, 0)),
    ]);
    const { month } = await now(at, id);
    at.limits({
      month: { max_tokens: Math.floor((month + 4_000) / 0.72), max_cost_usd: null },
      providers: { [id]: { max_tokens: 40_000 } },
      provider_day: { max_tokens: 1 },
    });
    const { events, receipt } = await at.run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    // The limit for every other provider is not the one of a provider that the file names.
    expect(said(events).filter(([limit]) => limit === "provider")).toEqual([]);
    expect(said(events).filter(([limit]) => limit === "day")).toEqual([]);
    expect(said(events).filter(([limit]) => limit === "month")).toHaveLength(1);
  });

  it("hold for a provider that the file does not name too", async () => {
    const { at, adapter } = await scene([reads(usage(7_100, 0)), done(usage(10, 0))]);
    at.limits({ provider_day: { max_tokens: 10_000 } });
    expect(said((await at.run(adapter)).events)).toEqual([["provider", "tokens", 70]]);
  });
});

describe("a run that costs money", () => {
  it("says how much of its money is used, and a free model hears nothing of the money of others", async () => {
    const price = {
      ...{ inputPerMtok: 10, cachedInputPerMtok: 1, outputPerMtok: 100 },
      asOf: "2026-03-01",
    };
    const { server } = await replay("openai", [reads(usage(75_000, 0)), done(usage(1_000, 0))]);
    const adapter = adapterFor("openai", "https://models.example.com", {
      id: "near-money",
      models: [{ ...testModel, price }],
      // stands in: the key of a provider. The server of the test asks for none.
      broker: { credentialFor: async () => ({ scheme: "bearer", secret: new Secret("k") }) },
      fetch: async (input, init) =>
        fetch(String(input).replace("https://models.example.com", server.url), init),
    });
    const privacy = { local_only: false, allowed_providers: ["near-money"] };
    const at = await Place.make({ contract: { privacy, caps: { max_cost_usd: 1 } } });
    at.limits({ day: { max_cost_usd: 500 } });
    const { events, receipt } = await at.run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(payloads(events, "near_limit")).toEqual([
      expect.objectContaining({ limit: "run", what: "money", step: 70, percent: 75, most: 1 }),
    ]);
    // More than three quarters of the money of this day is used now, and none of it by a model that costs nothing.
    const free = await scene([done(usage(100, 10))]);
    const { cost_known_usd } = (await at.budgetAt("near-money")).day;
    free.at.limits({ day: { max_cost_usd: cost_known_usd / 0.8 } });
    expect(said((await free.at.run(free.adapter)).events)).toEqual([]);
  });
});

describe("the question to the kernel", () => {
  const none = { tokens: 0, money: 0 };
  const day = (spent: number) => [{ limit: "day", what: "tokens", spent, most: 100_000 }] as const;

  it("comes at the beginning, when the own requests can have reached the next step, and else once a minute", () => {
    const near = new NearLimits();
    expect(near.isDue(0, none)).toBe(true);
    expect(near.of(day(60_000), 0, none)).toEqual([]);
    const own = (tokens: number) => ({ tokens, money: 0 });
    expect([near.isDue(1, own(9_999)), near.isDue(1, own(10_000))]).toEqual([false, true]);
    expect([near.isDue(59_999, none), near.isDue(60_000, none)]).toEqual([false, true]);
    // Others have used it meanwhile, and the next step is the higher one.
    expect(near.of(day(71_000), 60_000, own(10))).toMatchObject([{ step: 70 }]);
    expect([near.isDue(60_001, own(14_009)), near.isDue(60_001, own(14_010))]).toEqual([
      false,
      true,
    ]);
  });

  it("does not come with each turn of a run that is far from every limit", async () => {
    const { at, adapter } = await scene(
      [reads(usage(100, 10)), reads(usage(100, 10)), done(usage(100, 10))],
      { caps: { max_tokens: 1_000_000 } },
    );
    const { limitsUsed } = at.store;
    let asked = 0;
    // watches: the real budget of the kernel, which answers.
    at.store.limitsUsed = (...given) => {
      asked += 1;
      return limitsUsed.apply(at.store, given);
    };
    await at.run(adapter);
    expect(asked).toBe(1);
  });
});
