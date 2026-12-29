/** Budget is taken before every request and settled after it, repeats included (plan 8.5, H8). */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { AttemptEnd, AttemptWish } from "../../src/kernel/run-store.ts";
import type { TaskContract } from "../../src/loop/ports.ts";
import { Secret } from "../../src/providers/credentials.ts";
import {
  adapterFor,
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  type TestDialect,
  testModel,
  text,
} from "../support/replay.ts";
import { closePlaces, closeTasks, Place, payloads, type TaskDeps } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

const usage = (input: number, output: number) => ({
  usage: { dialect: "openai", prompt_tokens: input, completion_tokens: output, cached_tokens: 0 },
});
const reads = (extra = {}) => ({
  ...calls(call("r", "read"), args({ path: "note.md" })),
  ...extra,
});
const done = (extra = {}) => ({ ...says(text("Έτοιμο")), ...extra });
const cut = { chunks: [text("μισή απ")], finish: "cut" };
const price = { inputPerMtok: 10, cachedInputPerMtok: 1, outputPerMtok: 100, asOf: "2026-03-01" };

/** What the run asked of the record of the budget, and what it said at the end of each request. */
interface Entry {
  readonly wish: AttemptWish;
  end: AttemptEnd | null;
}

/** Reads along between the run and the kernel, which decides. `sent` tells how many requests the provider has got. */
class Book {
  readonly log: string[] = [];
  readonly entries: Entry[] = [];
  readonly #ids: string[] = [];

  constructor(at: Place, sent: () => number) {
    const reserve = at.store.reserve.bind(at.store);
    const settle = at.store.settleCharge.bind(at.store);
    // watches: the real budget of the kernel, which decides. Each wish and each answer goes into the log.
    at.store.reserve = async (wish) => {
      this.log.push(`reserve ${wish.attempt} of turn ${wish.turn} after ${sent()} requests`);
      const id = await reserve(wish);
      this.#ids.push(id);
      this.entries.push({ wish, end: null });
      return id;
    };
    // watches: the real budget of the kernel. The end of each request goes into the log.
    at.store.settleCharge = async (id, end) => {
      const n = this.#ids.indexOf(id);
      this.log.push(`${end.outcome} charge-${n + 1} after ${sent()} requests`);
      const entry = this.entries[n];
      if (entry !== undefined) entry.end = end;
      await settle(id, end);
    };
  }
}

let providers = 0;

/** A provider that no other test uses, because the kernel counts by provider and day. */
async function scene(turns: unknown[], contract: Partial<TaskContract> = {}) {
  providers += 1;
  const id = `local-${providers}`;
  const { adapter, server, bodies } = await replay("openai", turns, { id });
  const at = await Place.make({ contract });
  const sent = () => server.player.requests.length;
  return { at, adapter, bodies, sent, id, book: new Book(at, sent) };
}

async function ran(turns: unknown[], deps: TaskDeps = {}) {
  const { at, adapter, sent, ...rest } = await scene(turns);
  const result = await at.run(adapter, deps);
  return { ...result, ...rest, sent: sent(), used: await at.usedAt(rest.id) };
}

describe("the budget of a request", () => {
  it("is taken before it is sent and settled after it, for each repeat on its own", async () => {
    const { receipt, book, used } = await ran([
      reads(usage(700, 100)),
      cut,
      { chunks: [], finish: { error: { status: 429, retry_after_ms: 1_000 } } },
      done(usage(900, 50)),
    ]);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(book.log).toEqual([
      "reserve 1 of turn 1 after 0 requests",
      "used charge-1 after 1 requests",
      "reserve 2 of turn 2 after 1 requests",
      "unknown charge-2 after 2 requests",
      "reserve 3 of turn 2 after 2 requests",
      "not_made charge-3 after 3 requests",
      "reserve 4 of turn 2 after 3 requests",
      "used charge-4 after 4 requests",
    ]);
    // What the kernel has counted: two are measured, and one was given back.
    expect(used).toMatchObject({
      ...{ settled_tokens: 800 + 950, refunded_entries: 1, reserved_tokens: 0, cost_known_usd: 0 },
    });
    // Of an answer that broke off nobody knows how long it became, so all of it stays counted.
    expect(used.uncertain_tokens).toBeGreaterThan(testModel.maxOutputTokens);
  });

  it("tells the kernel the whole input of an answer that came to its end, and nothing of one that was cut", async () => {
    const said = async (dialect: TestDialect, turns: unknown[]) => {
      providers += 1;
      const { adapter, server } = await replay(dialect, turns, { id: `local-${providers}` });
      const at = await Place.make();
      const { entries } = new Book(at, () => server.player.requests.length);
      await at.run(adapter);
      return entries.map(({ end }) => (end?.outcome === "used" ? end.inputTokens : end?.outcome));
    };
    const cached = {
      usage: { dialect: "openai", prompt_tokens: 900, completion_tokens: 5, cached_tokens: 700 },
    };
    // What was in the cache is a part of the input.
    expect(await said("openai", [done(cached)])).toEqual([900]);
    expect(await said("openai", [done()])).toEqual(["unknown"]);
    // This dialect says its input at the beginning. The answer that is cut after it proves nothing about the request.
    const early = {
      dialect: "anthropic",
      ...{ input_tokens: 40, cache_creation_input_tokens: 10, cache_read_input_tokens: 50 },
      output_tokens: 7,
    };
    expect(
      await said("anthropic", [
        { ...cut, usage: early },
        { ...done(), usage: early },
      ]),
    ).toEqual([null, 100]);
  });

  it("counts a whole answer that nobody has measured by its length, and calls it uncertain", async () => {
    const { used } = await ran([done()]);
    expect(used).toMatchObject({ settled_tokens: 0, reserved_tokens: 0 });
    expect(used.uncertain_tokens).toBeGreaterThan(0);
    expect(used.uncertain_tokens).toBeLessThan(1_000);
  });

  it("goes on with the numbers of the worker before, also after a request whose end nobody saw", async () => {
    const { at, adapter, book, id } = await scene([reads(usage(700, 100)), done(usage(900, 50))]);
    const settle = at.store.settleCharge;
    // watches: the real budget of the kernel, whose connection ends in between.
    at.store.settleCharge = async (...given) => {
      // The connection of this worker ends right before it could say how the second request ended.
      if (book.entries.length === 2) await at.store.close();
      return settle(...given);
    };
    await expect(at.run(adapter)).rejects.toMatchObject({ code: "ERR_CLOSED" });
    const next = await at.takeOver();
    const before = await next.usedAt(id);
    expect(before).toMatchObject({ settled_tokens: 800, reserved_tokens: 0 });
    expect(before.uncertain_tokens).toBeGreaterThan(testModel.maxOutputTokens);
    const again = await replay("openai", [done(usage(900, 60))], { id });
    const later = new Book(next, () => again.server.player.requests.length);
    expect((await next.run(again.adapter)).receipt.terminal_state).toBe("succeeded");
    const all = [...book.entries, ...later.entries];
    expect(all.map(({ wish }) => [wish.attempt, wish.turn])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });
});

/** What the owner writes down when this event of the run is in the record. */
const whenComes = (at: Place, phase: string, limits: unknown): TaskDeps => ({
  observe: (written) => {
    if (written.kind === "event" && written.event.payload.phase === phase) at.limits(limits);
  },
});
const NOTHING_LEFT = { day: { max_tokens: 0, max_cost_usd: null } };

describe("a limit that the run does not know", () => {
  it("ends the run before the request, and the record says which limit it was", async () => {
    const { at, adapter, sent } = await scene([reads(usage(700, 100)), done()]);
    const { receipt, events } = await at.run(adapter, whenComes(at, "answer", NOTHING_LEFT));
    expect(receipt).toMatchObject({
      terminal_state: "budget_exhausted",
      state_reason: "budget_limit",
      usage: { output_tokens: 100 },
    });
    expect(sent()).toBe(1);
    expect(payloads(events, "no_budget")).toEqual([
      {
        ...{ phase: "no_budget", turn: 2, code: "ERR_BUDGET_EXHAUSTED" },
        limit: expect.stringMatching(/day/),
      },
    ]);
  });

  it("holds for a repeat too", async () => {
    const { at, adapter, sent } = await scene([cut, done()]);
    const { receipt } = await at.run(adapter, whenComes(at, "retry", NOTHING_LEFT));
    expect([receipt.state_reason, sent()]).toEqual(["budget_limit", 1]);
  });

  it("is a price that nobody knows: the run fails and nothing is sent", async () => {
    const { at, adapter, sent } = await away(null);
    at.limits({ day: { max_cost_usd: 1 } });
    const { receipt } = await at.run(adapter);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "cost_unknown" });
    expect(sent()).toBe(0);
  });

  it("is nothing else: when the record cannot take the budget, nobody says that it is used up", async () => {
    const { at, adapter, sent } = await scene([done()]);
    const reserve = at.store.reserve;
    // watches: the real budget of the kernel, whose connection ends right before it is asked.
    at.store.reserve = async (wish) => {
      await at.store.close();
      return reserve(wish);
    };
    await expect(at.run(adapter)).rejects.toMatchObject({ code: "ERR_CLOSED" });
    expect(await at.receipt()).toBeNull();
    expect(payloads(await at.events(), "no_budget")).toEqual([]);
    expect(sent()).toBe(0);
  });
});

/** The same replay as if it were a provider outside: https, with a key, and allowed by the contract. */
async function away(priced: typeof price | null, caps: TaskContract["caps"] = {}) {
  providers += 1;
  const id = `remote-${providers}`;
  const { server } = await replay("openai", [done(usage(1_000, 10))]);
  const adapter = adapterFor("openai", "https://models.example.com", {
    id,
    models: [{ ...testModel, price: priced }],
    // stands in: the key of a provider. The server of the test asks for none.
    broker: { credentialFor: async () => ({ scheme: "bearer", secret: new Secret("k") }) },
    fetch: async (input, init) =>
      fetch(String(input).replace("https://models.example.com", server.url), init),
  });
  const privacy = { local_only: false, allowed_providers: [id] };
  const at = await Place.make({ contract: { privacy, caps } });
  const sent = () => server.player.requests.length;
  return { at, adapter, id, sent, book: new Book(at, sent) };
}

describe("the estimate before a request", () => {
  it("has the highest price of the longest answer, and the end has what it really cost", async () => {
    const { at, adapter, id, book } = await away(price);
    at.limits({ day: { max_cost_usd: 1_000 } });
    await at.run(adapter);
    const [entry] = book.entries;
    if (entry === undefined) throw new Error("nothing was asked");
    const { wish } = entry;
    expect(wish).toMatchObject({ attempt: 1, turn: 1, providerId: id });
    expect(wish.modelId).toBe("replay-model");
    // A third of the bytes stands for the tokens. For the money each letter can be one, and the kernel says how much comes on top.
    const letters = (wish.tokensHigh - testModel.maxOutputTokens) * 3;
    const least = ((letters + 1_024 + 2_048) * 20 + testModel.maxOutputTokens * 100) / 1e6;
    expect(wish.costUsdHigh).toBeGreaterThan(least);
    expect(wish.costUsdHigh).toBeLessThan(least + 0.01);
    const used = await at.usedAt(id);
    expect(used).toMatchObject({ settled_tokens: 1_010, uncertain_tokens: 0 });
    expect(used.cost_known_usd).toBeCloseTo((1_000 * 10 + 10 * 100) / 1e6, 9);
  });

  it("says that a price is unknown, which is not nothing", async () => {
    // The kernel takes such a model only for a run that something else ends.
    const { at, adapter, id, book } = await away(null, { max_tokens: 50_000 });
    at.limits({ day: { max_cost_usd: null } });
    await at.run(adapter);
    expect(book.entries.map(({ wish }) => wish.costUsdHigh)).toEqual([null]);
    expect(book.entries[0]?.end).toMatchObject({ outcome: "used", costUsd: null });
    expect(await at.usedAt(id)).toMatchObject({ settled_tokens: 1_010, cost_known_usd: 0 });
  });

  it("is nothing for a model on this computer", async () => {
    const { book, used } = await ran([done(usage(10, 5))]);
    expect(book.entries.map(({ wish }) => wish.costUsdHigh)).toEqual([0]);
    expect(used).toMatchObject({ settled_tokens: 15, cost_known_usd: 0, uncertain_tokens: 0 });
  });
});

describe("the size of a request", () => {
  it.each(DIALECTS)("is that of the body that leaves, in %s", async (dialect) => {
    const { adapter, bodies } = await replay(dialect, [reads(), done()]);
    const at = await Place.make();
    const book = new Book(at, () => bodies.length);
    await at.run(adapter);
    const sent = bodies.map((body) => {
      // The limit of the answer is `max_tokens` in the chat forms and `max_output_tokens` at `/v1/responses`.
      const { max_tokens, max_output_tokens } = JSON.parse(body);
      return Math.ceil(Buffer.byteLength(body) / 3) + (max_tokens ?? max_output_tokens);
    });
    expect(sent).toHaveLength(2);
    expect(book.entries.map(({ wish }) => wish.tokensHigh)).toEqual(sent);
  });

  it("leaves the answer as much as the limit allows beside the whole body, tools too", async () => {
    const max_tokens = 2_500;
    const { at, adapter, bodies } = await scene([done()], { caps: { max_tokens } });
    const { receipt } = await at.run(adapter);
    expect(receipt.terminal_state).toBe("succeeded");
    const [body = ""] = bodies;
    const { max_tokens: answer, tools } = JSON.parse(body);
    expect(tools.length).toBeGreaterThan(0);
    // One letter less in the number of the answer can make the body shorter by a token.
    const all = Math.ceil(Buffer.byteLength(body) / 3) + answer;
    expect([max_tokens - 1, max_tokens]).toContain(all);
  });

  it("is worked out before a request that somebody has stopped meanwhile, and then nothing leaves", async () => {
    const stop = new AbortController();
    const { at, adapter, sent, id } = await scene([done()]);
    const reserve = at.store.reserve;
    // watches: the real budget of the kernel. The person stops the run right before it is asked.
    at.store.reserve = async (wish) => {
      stop.abort();
      return reserve(wish);
    };
    const { receipt } = await at.run(adapter, { signal: stop.signal });
    expect([receipt.terminal_state, sent()]).toEqual(["cancelled", 0]);
    // What was taken for it is given back, and the receipt knows that nothing was used.
    const nothing = { reserved_tokens: 0, uncertain_tokens: 0, refunded_entries: 1 };
    expect(await at.usedAt(id)).toMatchObject(nothing);
    expect(receipt.usage).toMatchObject({ input_uncached_tokens: 0, output_tokens: 0 });
  });
});
