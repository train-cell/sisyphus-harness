/** Budget is taken before every request and settled after it, repeats included (plan 8.5, H8). */
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeError } from "../../src/errors.ts";
import { type Charge, MemoryRunStore } from "../../src/kernel/memory-store.ts";
import type { AttemptEnd, AttemptWish } from "../../src/kernel/run-store.ts";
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
  testModel,
  text,
} from "../support/replay.ts";
import { contractOf, payloads, run, type TaskOptions } from "../support/task.ts";

afterEach(closeReplays);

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

/** Writes down what is asked, and refuses what the test names. */
class Book extends MemoryRunStore {
  readonly log: string[] = [];
  refuses: (wish: AttemptWish) => string | null = () => null;
  sent: () => number = () => 0;

  constructor(contract: TaskOptions["contract"] = {}) {
    super(contractOf(contract));
  }

  override async reserve(wish: AttemptWish): Promise<string> {
    this.log.push(`reserve ${wish.attempt} of turn ${wish.turn} after ${this.sent()} requests`);
    const code = this.refuses(wish);
    if (code !== null) throw new RuntimeError(code, `today: nothing is left (${wish.providerId})`);
    return super.reserve(wish);
  }

  override async settleCharge(id: string, end: AttemptEnd): Promise<void> {
    this.log.push(`${end.outcome} ${id} after ${this.sent()} requests`);
    return super.settleCharge(id, end);
  }

  get counted(): [string, number, number | null][] {
    return [...this.charges.values()].map(({ state, tokens, costUsd }: Charge) => [
      state,
      tokens,
      costUsd,
    ]);
  }
}

async function ran(turns: unknown[], options: TaskOptions = {}, book = new Book(options.contract)) {
  const { adapter, server } = await replay("openai", turns);
  book.sent = () => server.player.requests.length;
  const result = await run(adapter, { ...options, store: book });
  return { ...result, book, sent: book.sent() };
}

describe("the budget of a request", () => {
  it("is taken before it is sent and settled after it, for each repeat on its own", async () => {
    const { receipt, book } = await ran([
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
    const [first, second, third, fourth] = book.counted;
    expect([first, fourth]).toEqual([
      ["settled", 800, 0],
      ["settled", 950, 0],
    ]);
    expect(third?.[0]).toBe("refunded");
    // Of an answer that broke off nobody knows how long it became, so all of it stays counted.
    expect(second?.[0]).toBe("uncertain");
    expect(second?.[1]).toBeGreaterThan(testModel.maxOutputTokens);
  });

  it("counts a whole answer that nobody has measured by its length, and calls it uncertain", async () => {
    const { book } = await ran([done()]);
    const [[state, tokens] = []] = book.counted;
    expect(state).toBe("uncertain");
    expect(tokens).toBeGreaterThan(0);
    expect(tokens).toBeLessThan(1_000);
  });

  it("goes on with the numbers of the worker before, also after a request whose end nobody saw", async () => {
    const book = new Book();
    const { adapter } = await replay("openai", [reads(usage(700, 100)), done(usage(900, 50))]);
    await expect(
      run(adapter, {
        store: Object.assign(book, {
          settleCharge: async (id: string, end: AttemptEnd) => {
            if (id === "charge-2") throw new Error("the worker is gone");
            return Book.prototype.settleCharge.call(book, id, end);
          },
        }),
      }),
    ).rejects.toThrow("the worker is gone");
    const next = book.takeOver();
    expect(book.counted.map(([state]) => state)).toEqual(["settled", "uncertain"]);
    const again = await replay("openai", [done(usage(900, 60))]);
    const { receipt } = await run(again.adapter, { store: next });
    expect(receipt.terminal_state).toBe("succeeded");
    expect([...next.charges.values()].map(({ wish }) => [wish.attempt, wish.turn])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });
});

describe("a limit that the run does not know", () => {
  it("ends the run before the request, and the record says which limit it was", async () => {
    const book = new Book();
    book.refuses = ({ turn }) => (turn === 2 ? "ERR_BUDGET_EXHAUSTED" : null);
    const { receipt, sent } = await ran([reads(usage(700, 100)), done()], {}, book);
    expect(receipt).toMatchObject({
      terminal_state: "budget_exhausted",
      state_reason: "budget_limit",
      usage: { output_tokens: 100 },
    });
    expect(sent).toBe(1);
    expect(payloads(book, "no_budget")).toEqual([
      {
        phase: "no_budget",
        turn: 2,
        code: "ERR_BUDGET_EXHAUSTED",
        limit: "today: nothing is left (local-replay)",
      },
    ]);
  });

  it("holds for a repeat too", async () => {
    const book = new Book();
    book.refuses = ({ attempt }) => (attempt === 2 ? "ERR_BUDGET_EXHAUSTED" : null);
    const { receipt, sent } = await ran([cut, done()], {}, book);
    expect([receipt.state_reason, sent]).toEqual(["budget_limit", 1]);
  });

  it("is a price that nobody knows: the run fails and nothing is sent", async () => {
    const book = new Book();
    book.refuses = () => "ERR_PRICE_UNKNOWN";
    const { receipt, sent } = await ran([done()], {}, book);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "cost_unknown" });
    expect(sent).toBe(0);
  });

  it("is nothing else: when the record cannot take the budget, nobody says that it is used up", async () => {
    const book = new Book();
    book.refuses = () => "ERR_STORAGE";
    await expect(ran([done()], {}, book)).rejects.toThrow("nothing is left");
    expect(book.run.state).toBe("running");
    expect(book.sent()).toBe(0);
  });
});

describe("the estimate before a request", () => {
  const privacy = { local_only: false, allowed_providers: ["remote"] };
  const wishOf = async (isPriced: boolean) => {
    const { server } = await replay("openai", [done(usage(1_000, 10))]);
    const model = { ...testModel, price: isPriced ? price : null };
    const adapter = adapterFor("openai", "https://models.example.com", {
      id: "remote",
      models: [model],
      broker: { credentialFor: async () => ({ scheme: "bearer", secret: new Secret("k") }) },
      fetch: async (input, init) =>
        fetch(String(input).replace("https://models.example.com", server.url), init),
    });
    const { store } = await run(adapter, { contract: { privacy } });
    const [charge] = store.charges.values();
    return charge as Charge;
  };

  it("has the highest price of the longest answer, and the end has what it really cost", async () => {
    const { wish, state, costUsd } = await wishOf(true);
    expect(wish).toMatchObject({ attempt: 1, turn: 1, providerId: "remote" });
    expect(wish.modelId).toBe("replay-model");
    // A third of the bytes stands for the tokens. For the money each letter can be one, and the kernel says how much comes on top.
    const letters = (wish.tokensHigh - testModel.maxOutputTokens) * 3;
    const least = ((letters + 1_024 + 2_048) * 20 + testModel.maxOutputTokens * 100) / 1e6;
    expect(wish.costUsdHigh).toBeGreaterThan(least);
    expect(wish.costUsdHigh).toBeLessThan(least + 0.01);
    expect(state).toBe("settled");
    expect(costUsd).toBeCloseTo((1_000 * 10 + 10 * 100) / 1e6, 9);
  });

  it("says that a price is unknown, which is not nothing", async () => {
    const { wish, state, costUsd } = await wishOf(false);
    expect([wish.costUsdHigh, state, costUsd]).toEqual([null, "settled", null]);
  });

  it("is nothing for a model on this computer", async () => {
    const { book } = await ran([done(usage(10, 5))]);
    const [charge] = book.charges.values();
    expect([charge?.wish.costUsdHigh, charge?.costUsd, charge?.state]).toEqual([0, 0, "settled"]);
  });
});

describe("the size of a request", () => {
  it.each(DIALECTS)("is that of the body that leaves, in %s", async (dialect) => {
    const { adapter, bodies } = await replay(dialect, [reads(), done()]);
    const book = new Book();
    await run(adapter, { store: book });
    const sent = bodies.map((body) => {
      const { max_tokens, max_completion_tokens } = JSON.parse(body);
      return Math.ceil(Buffer.byteLength(body) / 3) + (max_tokens ?? max_completion_tokens);
    });
    expect(sent).toHaveLength(2);
    expect([...book.charges.values()].map(({ wish }) => wish.tokensHigh)).toEqual(sent);
  });

  it("leaves the answer as much as the limit allows beside the whole body, tools too", async () => {
    const limit = { max_tokens: 1_500 };
    const { adapter, bodies } = await replay("openai", [done()]);
    const book = new Book({ caps: limit });
    const { receipt } = await run(adapter, { contract: { caps: limit }, store: book });
    expect(receipt.terminal_state).toBe("succeeded");
    const [body = ""] = bodies;
    const { max_completion_tokens, tools } = JSON.parse(body);
    expect(tools.length).toBeGreaterThan(0);
    // One letter less in the number of the answer can make the body shorter by a token.
    const all = Math.ceil(Buffer.byteLength(body) / 3) + max_completion_tokens;
    expect([1_499, 1_500]).toContain(all);
  });

  it("is worked out before a request that somebody has stopped meanwhile, and then nothing leaves", async () => {
    const stop = new AbortController();
    const book = new Book();
    book.refuses = () => {
      stop.abort();
      return null;
    };
    const { receipt, sent } = await ran([done()], { signal: stop.signal }, book);
    expect([receipt.terminal_state, sent]).toEqual(["cancelled", 0]);
  });
});
