/** What the requests of a task were for (plan §15 "What each receipt shows"), from the events and the spans of its runs. */
import { describe, expect, it } from "vitest";
import { type Split, type SplitRun, type SplitSpan, splitOf } from "../../src/trace/split.ts";

const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms).toISOString();
const usage = (fresh: number | null, cached: number | null, out: number | null) => ({
  usage: { input_uncached_tokens: fresh, input_cached_tokens: cached, output_tokens: out },
});
const event = (phase: string, more: object = {}, ms = 0) => ({
  ts_utc: at(ms),
  payload: { phase, ...more },
});
const span = (turn_index: number, startMs: number, ms: number, more: object = {}): SplitSpan => ({
  name: "harness.llm.call",
  attributes: { turn_index, ...more },
  start_ns: startMs * 1e6,
  end_ns: (startMs + ms) * 1e6,
});
const run = (duty: SplitRun["duty"], events: SplitRun["events"], spans: SplitSpan[] = []) => ({
  ...{ duty, events, spans },
});
/** Every token of the split. It has to be what the receipt has. */
const sum = ({ shares, repeated }: Split) =>
  Object.values(shares).reduce((all, one) => all + (one.tokens ?? 0), repeated.tokens ?? 0);

const NONE = { requests: 0, tokens: 0, unmeasured: 0, ms: 0 };

describe("the requests of a task", () => {
  it("are work, and what the server read again from its cache stands apart", () => {
    const split = splitOf([
      run(
        "work",
        [
          event("answer", { turn: 1, use: usage(1_000, 0, 50) }),
          event("answer", { turn: 2, use: usage(80, 1_000, 20) }),
        ],
        [span(1, 0, 900, { ttft_ms: 300 }), span(2, 1_000, 100, { ttft_ms: 40 })],
      ),
    ]);
    expect(split.shares.work).toEqual({ requests: 2, tokens: 1_150, unmeasured: 0, ms: 1_000 });
    expect(split.repeated).toEqual({ tokens: 1_000, unmeasured: 0 });
    expect(split.first_word_ms).toBe(300);
    expect(sum(split)).toBe(2_150);
    for (const duty of ["planning", "retries", "checks", "learning"] as const)
      expect(split.shares[duty]).toEqual(NONE);
  });

  it("are retries when nothing came of them: a request that failed, an answer that was refused, and the work after a failed check", () => {
    const split = splitOf([
      run("work", [
        event("retry", { turn: 1, use: usage(10, 0, 0) }),
        event("answer", { turn: 1, use: usage(100, 0, 1), refused: "ERR_DEFECT" }),
        event("answer", { turn: 2, use: usage(200, 0, 2) }),
        event("repair", { round: 1 }),
        event("answer", { turn: 3, use: usage(400, 0, 4) }),
      ]),
    ]);
    expect(split.shares.work).toMatchObject({ requests: 1, tokens: 202 });
    expect(split.shares.retries).toMatchObject({ requests: 3, tokens: 515 });
  });

  it("are work too when the program asks beside the conversation, with the time of their own span", () => {
    const answer = (turn: number) => event("answer", { turn, use: usage(100, 0, 10) });
    const aside = event("aside", { turn: 2, use: usage(1_000, 0, 7) });
    const failed = event("retry", { turn: 2, use: usage(1, 0, 0) });
    const spans = [span(1, 0, 10), span(2, 100, 5_000), span(2, 200, 3), span(2, 300, 30)];
    // Its answer can come before the one of its turn, and also after it.
    for (const events of [
      [answer(1), aside, failed, answer(2)],
      [answer(1), failed, answer(2), aside],
    ]) {
      const { work, retries } = splitOf([run("work", events, spans)]).shares;
      expect(work).toEqual({ requests: 3, tokens: 1_227, unmeasured: 0, ms: 5_040 });
      expect(retries).toEqual({ requests: 1, tokens: 1, unmeasured: 0, ms: 3 });
    }
    const refused = event("aside", { turn: 2, use: { tokens: 0, ...usage(0, 0, 0) } });
    const { requests, ms } = splitOf([
      run("work", [answer(1), refused, answer(2)], [span(1, 0, 10), span(2, 200, 30)]),
    ]).shares.work;
    expect([requests, ms]).toEqual([2, 40]);
  });

  it("belong to what their run was for, and a trial of a lesson stays learning whatever becomes of it", () => {
    const one = (tokens: number) => event("answer", { turn: 1, use: usage(tokens, 0, 0) });
    const failed = event("retry", { turn: 1, use: usage(7, 0, 0) });
    const { shares } = splitOf([
      run("planning", [failed, one(10)]),
      run("checks", [one(20)]),
      run("learning", [failed, one(30)]),
    ]);
    expect(shares.planning.tokens).toBe(10);
    expect(shares.checks.tokens).toBe(20);
    expect(shares.learning.tokens).toBe(37);
    expect(shares.retries.tokens).toBe(7);
  });
});

describe("what nobody has measured", () => {
  it("is null and never zero, and a part of it is counted", () => {
    const unknown = usage(null, null, null);
    const none = splitOf([run("work", [event("answer", { turn: 1, use: unknown })])]);
    expect(none.shares.work).toEqual({ requests: 1, tokens: null, unmeasured: 1, ms: null });
    expect(none.repeated).toEqual({ tokens: null, unmeasured: 1 });
    expect(none.first_word_ms).toBeNull();

    const some = splitOf([
      run("work", [
        event("answer", { turn: 1, use: unknown }),
        event("answer", { turn: 2, use: usage(5, 0, 5) }),
      ]),
    ]);
    expect(some.shares.work).toMatchObject({ requests: 2, tokens: 10, unmeasured: 1 });
  });

  it("is only the repeated part, when the server says how much it read and not how much of it again", () => {
    const { shares, repeated } = splitOf([
      run(
        "work",
        [event("answer", { turn: 1, use: usage(null, null, 9) })],
        [span(1, 0, 10, { prompt_tokens: 91 })],
      ),
    ]);
    expect(shares.work.tokens).toBe(100);
    expect(repeated).toEqual({ tokens: null, unmeasured: 1 });
  });

  it("is not the time of a request that the provider turned away: no model worked on it, and it has no span", () => {
    const turnedAway = { turn: 1, use: { ...usage(0, 0, 0), tokens: 0 } };
    const { shares, first_word_ms } = splitOf([
      run(
        "work",
        [
          event("retry", turnedAway),
          event("retry", turnedAway),
          event("answer", { turn: 1, use: usage(5, 0, 5) }),
        ],
        [span(1, 0, 10, { ttft_ms: 4 })],
      ),
    ]);
    expect(shares.work).toEqual({ requests: 1, tokens: 10, unmeasured: 0, ms: 10 });
    expect(shares.retries).toEqual({ requests: 2, tokens: 0, unmeasured: 0, ms: 0 });
    expect(first_word_ms).toBe(4);
  });

  it("is the time, when the record has not as many spans as requests in a turn", () => {
    const { shares } = splitOf([
      run(
        "work",
        [
          event("retry", { turn: 1, use: usage(0, 0, 0) }),
          event("answer", { turn: 1, use: usage(5, 0, 5) }),
          event("answer", { turn: 2, use: usage(5, 0, 5) }),
        ],
        [span(1, 0, 10), span(2, 20, 30)],
      ),
    ]);
    expect(shares.work).toMatchObject({ tokens: 20, ms: null });
    expect(shares.retries).toMatchObject({ tokens: 0, ms: null });
  });
});

it("what the kernel has not sent was no request, and the one after it keeps its time", () => {
  const { shares } = splitOf([
    run(
      "work",
      [
        event("retry", {
          turn: 1,
          reason: "provider_not_allowed",
          use: { ...usage(0, 0, 0), tokens: 0 },
        }),
        event("answer", { turn: 1, use: usage(5, 0, 5) }),
      ],
      [span(1, 0, 10)],
    ),
  ]);
  expect(shares.retries).toEqual(NONE);
  expect(shares.work).toMatchObject({ requests: 1, tokens: 10, ms: 10 });
});

it("the last words of a run that leads others are the program's, and no request", () => {
  const { shares } = splitOf([
    run("work", [event("answer", { turn: 1, use: { ...usage(0, 0, 0), tokens: 0 } })]),
  ]);
  expect(shares.work).toEqual(NONE);
});

it("the checks of the harness have a number and the time between the events of each round", () => {
  const work = [
    event("verifying", {}, 100),
    event("check", {}, 350),
    event("check", {}, 400),
    event("repair", { round: 1 }, 401),
    event("verifying", {}, 1_000),
    event("check", {}, 1_010),
  ];
  expect(splitOf([run("work", work)]).commands).toEqual({ count: 3, ms: 310 });
  expect(splitOf([run("work", work.slice(1, 2))]).commands).toEqual({ count: 1, ms: null });
});
