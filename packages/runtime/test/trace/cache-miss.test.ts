/** Why the provider read fewer tokens from its cache than before (plan 7.3, 8.5): only what the harness knows is said. */
import { describe, expect, it } from "vitest";
import {
  type Asked,
  askedOf,
  type Front,
  type FrontWritten,
  frontHash,
  frontWritten,
  missesOf,
} from "../../src/trace/cache-miss.ts";

const front = (more: Partial<Front> = {}): Front => ({
  model: "home/org/μοντέλο",
  effort: "high",
  rules: frontHash("the rules of the harness"),
  tools: frontHash(["read", "edit"]),
  earlier: [frontHash("first"), frontHash("second")],
  ...more,
});
const asked = (turn: number, cached: number | null, more: Partial<Asked> = {}): Asked => ({
  turn,
  cached,
  front: front(),
  at_ms: turn * 60_000,
  ...more,
});

describe("why the cache missed", () => {
  it("says nothing when the cache read as much as before or more", () => {
    expect(missesOf([asked(1, 1000), asked(2, 1000), asked(3, 4000)])).toEqual([]);
  });

  it("names the model, the effort, the rules and the tools when they changed", () => {
    const [miss] = missesOf([
      asked(1, 5000),
      asked(2, 0, {
        front: front({
          model: "home/other",
          effort: "low",
          rules: frontHash("other rules"),
          tools: frontHash(["read"]),
        }),
      }),
    ]);
    expect(miss).toMatchObject({
      turn: 2,
      fewer: 5000,
      complete: true,
      causes: [{ kind: "model" }, { kind: "effort" }, { kind: "rules" }, { kind: "tools" }],
    });
  });

  it("names the first earlier message that changed, and a conversation that became shorter", () => {
    const [changed] = missesOf([
      asked(1, 5000),
      asked(2, 100, { front: front({ earlier: [frontHash("first"), frontHash("edited")] }) }),
    ]);
    expect(changed?.causes).toEqual([{ kind: "earlier", message: 2 }]);
    const [shorter] = missesOf([
      asked(1, 5000),
      asked(2, 100, { front: front({ earlier: [frontHash("first")] }) }),
    ]);
    expect(shorter?.causes).toEqual([{ kind: "shorter" }]);
  });

  it("does not call appended messages a cause: a longer conversation with the same start is the normal case", () => {
    const [miss] = missesOf([
      asked(1, 5000),
      asked(2, 100, { front: front({ earlier: [...front().earlier, frontHash("third")] }) }),
    ]);
    expect(miss?.causes).toEqual([]);
    expect(miss?.complete).toBe(true);
  });

  it("says that a part is not known, and never guesses a cause", () => {
    const [miss] = missesOf([asked(1, 5000), asked(2, 0, { front: null })]);
    expect(miss).toMatchObject({ fewer: 5000, causes: [], complete: false });
  });

  it("shows a pause as a fact, and never as the cause", () => {
    const [miss] = missesOf([asked(1, 5000), asked(2, 0, { at_ms: 1 * 60_000 + 900_000 })]);
    expect(miss).toMatchObject({ paused_ms: 900_000, causes: [] });
  });

  it("skips a request whose provider said nothing about its cache", () => {
    expect(missesOf([asked(1, null), asked(2, 0), asked(3, 0)])).toEqual([]);
  });
});

describe("what the record says of each request", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 28, 10, minute)).toISOString();
  const front = { ...front0(), earlier: [frontHash("first")] };
  const request = (minute: number, turn: number, given: unknown = front) => ({
    ts_utc: at(minute),
    payload: { phase: "request", turn, front: given },
  });
  const answer = (minute: number, turn: number, cached: number | null, tokens = 10) => ({
    ts_utc: at(minute),
    payload: {
      phase: "answer",
      turn,
      use: {
        tokens,
        usage: { input_uncached_tokens: 1, input_cached_tokens: cached, output_tokens: 1 },
      },
    },
  });

  it("pairs each answer with the front and the time of the request before it", () => {
    expect(askedOf([request(1, 1), answer(2, 1, 0), request(3, 2), answer(4, 2, 4000)])).toEqual([
      { turn: 1, cached: 0, front, at_ms: Date.parse(at(1)) },
      { turn: 2, cached: 4000, front, at_ms: Date.parse(at(3)) },
    ]);
  });

  it("uses the request that was sent last when a retry came before the answer", () => {
    const again = front0();
    expect(
      askedOf([
        request(1, 1),
        { ts_utc: at(2), payload: { phase: "retry", turn: 1 } },
        request(3, 1, again),
        answer(4, 1, 0),
      ]),
    ).toEqual([{ turn: 1, cached: 0, front: again, at_ms: Date.parse(at(3)) }]);
  });

  it("has no front for a request that the record does not describe, and no cache for a provider that says nothing", () => {
    expect(askedOf([request(1, 1, "old record"), answer(2, 1, null)])).toEqual([
      { turn: 1, cached: null, front: null, at_ms: Date.parse(at(1)) },
    ]);
  });

  it("reads back what was written: a conversation that grows, that changes in the middle, and that becomes shorter", () => {
    const talks = [["a"], ["a", "b", "c"], ["a", "x", "c", "d"], ["a", "x"], ["s"], ["s", "t"]];
    let before: string[] = [];
    const events = talks.flatMap((names, n) => {
      const earlier = names.map(frontHash);
      const written = frontWritten({ ...front, earlier }, before);
      before = earlier;
      return [request(2 * n, n + 1, written), answer(2 * n + 1, n + 1, 0)];
    });
    expect(events.map(({ payload }) => (payload as { front?: FrontWritten }).front?.same)).toEqual(
      [0, 1, 1, 2, 0, 1].flatMap((same) => [same, undefined]),
    );
    expect(askedOf(events).map((one) => one.front?.earlier)).toEqual(
      talks.map((names) => names.map(frontHash)),
    );
  });

  it("puts the messages of a front together from what each request has added, and trusts no gap", () => {
    const { earlier: _, ...same } = front;
    const added = (minute: number, turn: number, same_: number, ...names: string[]) =>
      request(minute, turn, { ...same, same: same_, added: names.map(frontHash) });
    const told = askedOf([
      ...[added(1, 1, 0, "a", "b"), answer(2, 1, 0), added(3, 2, 2, "c"), answer(4, 2, 0)],
      // The conversation was made shorter behind its first message.
      ...[added(5, 3, 1, "short"), answer(6, 3, 0)],
      // More of the one before than it had: the record is not whole.
      ...[added(7, 4, 5, "x"), answer(8, 4, 0), added(9, 5, 1, "y"), answer(10, 5, 0)],
      // Another worker begins with all of them.
      ...[added(11, 6, 0, "a", "short"), answer(12, 6, 0)],
    ]);
    const lists = [["a", "b"], ["a", "b", "c"], ["a", "short"], null, null, ["a", "short"]];
    expect(told.map((one) => one.front?.earlier ?? null)).toEqual(
      lists.map((names) => names?.map(frontHash) ?? null),
    );
  });

  it("has no front for an answer whose request was already counted", () => {
    expect(askedOf([request(1, 1), answer(2, 1, 0), answer(3, 1, 0)])).toEqual([
      { turn: 1, cached: 0, front, at_ms: Date.parse(at(1)) },
      { turn: 1, cached: 0, front: null, at_ms: null },
    ]);
  });

  it("does not count an answer that used nothing: a provider that turned the request away", () => {
    expect(askedOf([request(1, 1), answer(2, 1, 0, 0)])).toEqual([]);
  });
});

function front0() {
  return {
    model: "home/org/μοντέλο",
    effort: "high",
    rules: frontHash("the rules of the harness"),
    tools: frontHash(["read", "edit"]),
    earlier: [],
  };
}
