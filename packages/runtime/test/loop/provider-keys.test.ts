/**
 * Several keys of one provider (plan H8, D243): the first one that may is used. The next one takes over when a limit with a known end or the end of the
 * money is in the way, at once, and nobody takes turns.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { LimitWait } from "../../src/loop/model-call.ts";
import type { Carrier } from "../../src/providers/transport.ts";
import { ProviderKeys } from "../../src/retry/keys.ts";
import { closeRawServers, openaiSse, type RawAnswer, rawServer } from "../support/raw-server.ts";
import { adapterFor } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, payloads, run } from "../support/task.ts";

afterEach(closeRawServers);
afterEach(closePlaces);
afterAll(closeTasks);

const HOUR = 3_600_000;
const good: RawAnswer = { body: openaiSse([{ role: "assistant", content: "Έτοιμο" }], "stop") };
const refusal = (status: number, message: string, headers = {}): RawAnswer => ({
  status,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify({ error: { message } }),
});
const limited = (seconds: number) =>
  refusal(429, "Too many requests.", { "retry-after": `${seconds}` });
const spent = refusal(429, "You exceeded your quota: insufficient_quota");
const wrong = refusal(401, "Incorrect API key provided.");
const once = {
  retry: { max_attempts: 1, backoff_base_ms: 1, retry_on: ["rate_limit" as const] },
};

const slow = {
  retry: {
    ...{ max_attempts: 1, backoff_base_ms: 1_000 },
    retry_on: ["rate_limit" as const, "overloaded" as const],
  },
};

/** A provider that answers each key with its own answers, one after the other. The last one repeats. `each`: what happens while it answers. */
async function keyed(answers: Readonly<Record<string, readonly RawAnswer[]>>, each?: () => void) {
  const used: string[] = [];
  const server = await rawServer(({ headers }) => {
    const key = String(headers["x-test-key"]);
    const mine = answers[key] ?? [];
    const nth = used.filter((one) => one === key).length;
    used.push(key);
    each?.();
    return mine[Math.min(nth, mine.length - 1)] ?? good;
  });
  // stands in: the kernel, which knows the value of the key behind each name.
  const carrier: Carrier = ({ path, body, key, signal }) =>
    fetch(`${server.url}/v1/${path}`, {
      ...{ method: "POST", body, headers: { "x-test-key": key ?? "none" } },
      ...(signal === undefined ? {} : { signal }),
    });
  const keys = new ProviderKeys(Object.keys(answers));
  return { used, adapter: adapterFor("openai", server.url, { carrier, keys }) };
}

const asked: LimitWait[] = [];
afterEach(() => void asked.splice(0));
const mayWait = async (wait: LimitWait) => {
  asked.push(wait);
  return true;
};
const contract = { caps: { max_wall_ms: 10 * HOUR } };

describe("the next key takes over", () => {
  it.each([
    ["a limit with a known end", limited(7_200), "provider_rate_limit"],
    ["the end of the money", spent, "provider_quota"],
    ["a bill", refusal(402, "Payment required"), "provider_quota"],
  ])(
    "at %s: at once, without a question, and the record says which one",
    async (_what, refused, reason) => {
      const { used, adapter } = await keyed({ one: [refused], two: [good], three: [good] });
      const { receipt, events, answer, at } = await run(adapter, { contract, mayWait });
      expect([receipt.terminal_state, answer]).toEqual(["succeeded", "Έτοιμο"]);
      expect([used, asked, at.clock.slept]).toEqual([["one", "two"], [], []]);
      const [takeover] = payloads(events, "retry");
      expect(takeover).toMatchObject({ reason, key: "two", instead_of: "one", wait_ms: 0 });
      expect("rests_until" in (takeover ?? {})).toBe(reason === "provider_rate_limit");
    },
  );

  it("goes on to the third one, and a limit that is over gives the first one back", async () => {
    const { used, adapter } = await keyed({
      ...{ one: [limited(90), good], two: [limited(7_200)], three: [limited(100), good] },
    });
    const { receipt, at } = await run(adapter, { contract, mayWait });
    expect(receipt.terminal_state).toBe("succeeded");
    // None may now, so the run waits for the one whose limit ends first, as it does for a short limit of a single key.
    expect(used).toEqual(["one", "two", "three", "one"]);
    expect(at.clock.slept).toEqual([90_000]);
    expect(asked).toEqual([]);
  });

  it("gives the first one back when its time is over, also when the other one is at no limit", async () => {
    const at = await Place.make({ contract });
    const { used, adapter } = await keyed(
      { one: [limited(90), good], two: [refusal(503, "Overloaded.")] },
      () => at.clock.pass(100_000),
    );
    const { receipt } = await at.run(adapter, { settings: slow });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(used).toEqual(["one", "two", "one"]);
  });

  it("asks about the limit that ends first when none may for long, and not about the last one that said no", async () => {
    const { used, adapter } = await keyed({
      ...{ one: [limited(3_600), good], two: [limited(7_200)] },
    });
    const { receipt, at } = await run(adapter, { contract, mayWait });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(asked).toMatchObject([{ reason: "provider_rate_limit", waitMs: HOUR }]);
    expect(at.clock.slept).toEqual([HOUR]);
    expect(used).toEqual(["one", "two", "one"]);
  });
});

describe("it does not go round", () => {
  it("with a key that the provider does not take: the run ends, and says which one", async () => {
    for (const [answers, tried] of [
      [{ one: [wrong], two: [good] }, ["one"]],
      [{ one: [limited(7_200)], two: [wrong] }, ["one", "two"]],
    ] as const) {
      const { used, adapter } = await keyed(answers);
      const { receipt, events } = await run(adapter, { contract, mayWait });
      expect(receipt.state_reason).toBe("provider_refused");
      expect([used, asked]).toEqual([tried, []]);
      expect(payloads(events, "refused")).toMatchObject([{ status: 401, key: tried.at(-1) }]);
    }
  });

  it("where every key is at a short limit again and again", async () => {
    const { used, adapter } = await keyed({ one: [limited(1)], two: [limited(0)] });
    const { receipt } = await run(adapter, { contract, settings: once });
    expect(receipt.state_reason).toBe("provider_rate_limit");
    // Each try of the run is one of each key at most, and it has one repeat.
    expect(used.length).toBeLessThanOrEqual(4);
  });

  it("where the limits are so short that one is over before the other key has its answer", async () => {
    const short = refusal(429, "Too many requests.", { "retry-after-ms": "1" });
    // After twenty requests the provider gives in, so a run that goes round ends too, and is seen.
    const all = [...Array.from({ length: 10 }, () => short), good];
    const at = await Place.make({ contract });
    const { used, adapter } = await keyed({ one: all, two: all }, () => at.clock.pass(5));
    const { receipt } = await at.run(adapter, { settings: once });
    expect(receipt.state_reason).toBe("provider_rate_limit");
    expect(used).toEqual(["one", "two", "one", "two"]);
  });

  it("where all the money is spent", async () => {
    const { used, adapter } = await keyed({ one: [spent], two: [spent] });
    const { receipt } = await run(adapter, { contract, mayWait });
    expect(receipt.state_reason).toBe("provider_quota");
    expect([used, asked]).toEqual([["one", "two"], []]);
  });

  it("at a trouble that is not one of the key", async () => {
    for (const [trouble, waits] of [
      [refusal(503, "Overloaded.", { "retry-after": "1" }), [1_000]],
      // Without a time it is no limit with an end, and the ordinary wait of a repeat comes before the next try.
      [refusal(429, "Slow down."), [expect.toSatisfy((ms: number) => ms > 0)]],
      [refusal(400, "No."), []],
    ] as const) {
      const { used, adapter } = await keyed({ one: [trouble], two: [good] });
      const isAsked = async (wait: LimitWait) => (await mayWait(wait)) && false;
      const { receipt, events, at } = await run(adapter, {
        ...{ contract, settings: slow, mayWait: isAsked },
      });
      expect(receipt.terminal_state).toBe("failed");
      expect(new Set(used)).toEqual(new Set(["one"]));
      expect([at.clock.slept, asked]).toEqual([waits, []]);
      // Nobody has refused the key, so nobody reads that something is wrong with it.
      const [refused] = payloads(events, "refused");
      expect(refused).toMatchObject({ status: trouble.status });
      expect(refused).not.toHaveProperty("key");
    }
  });

  it("at a limit without a time while the first key rests: it waits like an ordinary repeat, and asks nobody", async () => {
    const { used, adapter } = await keyed({
      ...{ one: [limited(7_200)], two: [refusal(429, "Slow down.")] },
    });
    const { receipt, at } = await run(adapter, { contract, settings: slow, mayWait });
    expect(receipt.state_reason).toBe("provider_rate_limit");
    expect([used, asked]).toEqual([["one", "two", "two"], []]);
    expect(at.clock.slept).toEqual([expect.toSatisfy((ms: number) => ms > 0)]);
  });

  it("at a limit without a time after one that is over: the old end is no reason to ask again at once", async () => {
    const { used, adapter } = await keyed({
      ...{ one: [limited(7_200)], two: [limited(30), refusal(429, "Slow down."), good] },
    });
    const settings = { retry: { ...slow.retry, max_attempts: 2 } };
    const { receipt, at } = await run(adapter, { contract, settings, mayWait });
    expect(receipt.terminal_state).toBe("succeeded");
    expect([used, asked]).toEqual([["one", "two", "two", "two"], []]);
    expect(at.clock.slept).toEqual([30_000, expect.toSatisfy((ms: number) => ms > 0)]);
  });
});

it("a takeover is no repeat: the run has as many repeats afterwards as before", async () => {
  const { used, adapter } = await keyed({
    one: [limited(7_200)],
    two: [refusal(503, "Overloaded."), good],
  });
  const settings = { ...once, retry: { ...once.retry, retry_on: ["overloaded" as const] } };
  const { receipt } = await run(adapter, { contract, settings });
  expect(receipt.terminal_state).toBe("succeeded");
  expect(used).toEqual(["one", "two", "two"]);
});

it("a takeover of a lost worker is no repeat either: the next worker has all of them", async () => {
  const at = await Place.make({ contract });
  // The worker is lost while the second key is asked.
  const lost = await keyed({ one: [limited(7_200)], two: [good] }, () => {
    if (lost.used.length === 2) void at.store.close();
  });
  await expect(at.run(lost.adapter)).rejects.toThrow();
  const next = await at.takeOver();
  expect(payloads(await next.events(), "retry")).toMatchObject([{ key: "two" }]);
  const { used, adapter } = await keyed({
    ...{ one: [limited(7_200)], two: [refusal(503, "Overloaded."), good] },
  });
  const settings = { retry: { ...slow.retry, backoff_base_ms: 1 }, sharedRetries: 1 };
  const { receipt } = await next.run(adapter, { settings });
  expect(receipt.terminal_state).toBe("succeeded");
  expect(used).toEqual(["one", "two", "two"]);
}, 60_000);
