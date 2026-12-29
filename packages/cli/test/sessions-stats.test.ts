/** `sessions stats`: runs, time, tokens, money and how they ended, by project and by model, from the ledger (extras §2). The kernel and the runs are real, and the model is played. */

import { stripVTControlCharacters } from "node:util";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, replay, says, text } from "../../runtime/test/support/replay.ts";
import { plainLook } from "../src/show/look.ts";
import { statsText } from "../src/show/stats.ts";
import { type StatsRun, statsOf } from "../src/work/stats.ts";
import { bash, Workshop } from "./support/workshop.ts";

const PRICE = {
  ...{ input_per_mtok: 3, cached_input_per_mtok: 0.3, output_per_mtok: 15 },
  as_of: "2026-12-01",
};

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

interface Counted {
  readonly sum: number;
  readonly unknown: number;
}
interface Ends {
  readonly succeeded: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly budget_exhausted: number;
  readonly undone: number;
  readonly open: number;
}
interface Group {
  readonly key: string | null;
  readonly label: string;
  readonly runs: number;
  readonly conversations: number;
  readonly ends: Ends;
  readonly time_ms: Counted;
  readonly tokens: Counted;
  readonly usd: Counted;
}
interface Stats {
  readonly days: number;
  readonly since: string;
  readonly runs: number;
  readonly conversations: number;
  readonly ends: Ends;
  readonly time_ms: Counted;
  readonly tokens: Counted;
  readonly usd: Counted;
  readonly unpriced: number;
  readonly projects: readonly Group[];
  readonly models: readonly Group[];
  readonly by_day: readonly Group[];
}

/** The day of a moment on the calendar of this computer. */
const dayOf = (at: Date) =>
  [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");

const stats = async (...words: string[]) =>
  (await shop.cli(["sessions", "stats", "--json", ...words])).json() as Stats;

describe("sessions stats", () => {
  it("is empty before the first run, and says so with zeros", async () => {
    const none = await stats();
    expect([none.days, none.runs, none.conversations]).toEqual([30, 0, 0]);
    expect(none.models).toEqual([]);
    const shown = await shop.cli(["sessions", "stats"]);
    expect([shown.exit, shown.out]).toEqual([
      0,
      `No run in the last 30 days. Begin with: ${BRAND.command} run "…"\n`,
    ]);
  });

  it("counts each run and its conversation, how it ended, and says unknown where nobody reported", async () => {
    const before = await stats();
    await shop.scene([says(text("Έγινε."))]);
    expect((await shop.cli(["run", "Πες κάτι"])).exit).toBe(0);
    await shop.scene([says(text("Τίποτα."))]);
    expect(
      (await shop.cli(["run", "Τι κάνει;", "-m", "accept-edits", "--check", "test -f nothing.txt"]))
        .exit,
    ).not.toBe(0);
    const after = await stats();
    expect(after.runs - before.runs).toBe(2);
    expect(after.conversations - before.conversations).toBe(2);
    expect(after.ends.succeeded - before.ends.succeeded).toBe(1);
    expect(after.ends.failed - before.ends.failed).toBe(1);
    // Both stand on the day on which they began. A run over midnight has two of them.
    const lately = after.by_day.slice(0, 2).map(({ runs }) => runs);
    expect(lately.reduce((all, runs) => all + runs, 0)).toBe(after.runs);
    expect(after.by_day[0]?.key).toBe(dayOf(new Date()));
    // The played model says nothing of what it has read: the tokens are unknown, and a model on this computer bills nothing.
    expect(after.tokens.unknown - before.tokens.unknown).toBe(2);
    expect(after.usd).toEqual({ sum: 0, unknown: 0 });
    expect(after.unpriced).toBe(after.runs);
  });

  it("does not count a run as succeeded that did nothing because nobody answered it", async () => {
    const before = await stats();
    await shop.scene([bash("touch x"), says(text("Έτοιμο!"))]);
    expect((await shop.cli(["run", "Φτιάξε το x"])).exit).toBe(3);
    const after = await stats();
    expect(after.ends).toEqual({ ...before.ends, undone: before.ends.undone + 1 });
    expect((await shop.cli(["sessions", "stats"])).out).toContain(
      "1 not done for want of an answer",
    );
  });

  it("adds up the tokens and the money of a model with a price, exactly", async () => {
    const usage = {
      ...{ dialect: "openai", prompt_tokens: 4_000, cached_tokens: 3_000 },
      completion_tokens: 100,
    };
    const { server } = await replay("openai", [{ ...says(text("Ναι.")), usage }]);
    const model = { id: "paid", context_window: 64_000, max_output_tokens: 4_096, price: PRICE };
    const provider = { id: "priced", dialect: "openai", base_url: `${server.url}/v1` };
    shop.models({ default: "priced/paid", providers: [{ ...provider, models: [model] }] });
    shop.limits({ day: { max_cost_usd: 5 } });
    try {
      expect((await shop.cli(["run", "Τι κάνει;"])).exit).toBe(0);
      const { models } = await stats();
      const priced = models.find(({ key }) => key === "priced/paid");
      expect(priced).toMatchObject({
        runs: 1,
        conversations: 1,
        ends: { succeeded: 1 },
        tokens: { sum: 4_100, unknown: 0 },
        usd: { unknown: 0 },
      });
      expect(priced?.usd.sum).toBeCloseTo((1_000 * 3 + 3_000 * 0.3 + 100 * 15) / 1e6, 9);
    } finally {
      shop.limits({});
    }
  });

  it("counts a run that still waits as open, and its time, tokens and money as unknown, never as zero", async () => {
    const before = await stats();
    await shop.scene([bash("touch y"), says(text("Έγινε."))]);
    const going = shop.cli(["run", "Φτιάξε το y", "--wait-minutes", "5"]);
    const code = await shop.questionCode();
    const during = await stats();
    expect(during.runs - before.runs).toBe(1);
    expect(during.ends.open - before.ends.open).toBe(1);
    expect(during.time_ms.unknown - before.time_ms.unknown).toBe(1);
    expect(during.tokens.unknown - before.tokens.unknown).toBe(1);
    expect(during.usd.unknown - before.usd.unknown).toBe(1);
    expect((await shop.cli(["deny", code])).exit).toBe(0);
    await going;
    expect((await stats()).ends.open).toBe(before.ends.open);
  });

  it("takes --days as a whole number from 1 on, and the window starts that many days back", async () => {
    expect((await shop.cli(["sessions", "stats", "--days", "0"])).exit).toBe(2);
    expect((await shop.cli(["sessions", "stats", "--days", "x"])).exit).toBe(2);
    const week = await stats("--days", "7");
    expect(week.days).toBe(7);
    const days = (Date.now() - Date.parse(week.since)) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
  });

  it("fits into forty columns, and has no colour in it for a file", async () => {
    const { out } = await shop.cli(["sessions", "stats"], { columns: 40, isTerminal: true });
    // The colours of a terminal are no letters: the width is that of the words.
    const lines = stripVTControlCharacters(out).trimEnd().split("\n");
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(40);
    expect(lines[0]).toMatch(/^Last 30 days/);
    const plain = await shop.cli(["sessions", "stats", "--plain"], { isTerminal: true });
    expect(plain.out).not.toContain("\u001b[");
  });
});

describe("the words of sessions stats", () => {
  const look = plainLook(80, "en");
  const summary = statsOf([
    {
      run_id: "a",
      session_id: "s1",
      project_id: "p",
      state: "succeeded",
      model: null,
      created_at: "2026-12-27T10:00:00Z",
      started_utc: "2026-12-27T10:00:00Z",
      finished_utc: "2026-12-27T10:00:30Z",
      usage: { input_uncached_tokens: 1_000, input_cached_tokens: 0, output_tokens: 200 },
      usd: 0,
    },
    {
      run_id: "b",
      session_id: "s1",
      project_id: "p",
      state: "failed",
      model: null,
      created_at: "2026-12-27T10:00:00Z",
      started_utc: null,
      finished_utc: null,
      usage: null,
      usd: null,
    },
  ]);
  const told = { ...summary, days: 30, since: "2026-11-28T00:00:00.000Z" };

  it("says a sum with the runs that are not in it, and unknown where nothing is known", () => {
    const text = statsText(told, look);
    expect(text).toContain("Last 30 days: 2 runs in 1 conversation");
    expect(text).toContain("Ended   1 succeeded, 1 failed");
    expect(text).toContain("Time    30 s, unknown for 1 run");
    expect(text).toContain("Tokens  1,200 tokens, unknown for 1 run");
    expect(text).toContain("Money   $0, unknown for 1 run");
    expect(statsText({ ...told, time_ms: { sum: 0, unknown: 2 } }, look)).toContain(
      "Time    unknown",
    );
  });

  it("says no price for the work of a model on this computer, and never $0", () => {
    const local = { ...told, usd: { sum: 0, unknown: 0 } };
    const without = (unpriced: number) => {
      const of = <T extends object>(groups: readonly T[]) =>
        groups.map((one) => ({ ...one, usd: { sum: 0.5, unknown: 0 }, unpriced }));
      const { by_day, projects, models } = told;
      return { unpriced, by_day: of(by_day), projects: of(projects), models: of(models) };
    };
    const all = statsText({ ...local, ...without(2) }, look);
    expect(all).toContain("Money   no price, a model on this computer");
    expect(all).toMatch(/2 runs {2}at least 1,200 tokens, no price/);
    expect(all).not.toContain("$0");
    const some = { ...local, usd: { sum: 0.5, unknown: 0 }, ...without(1) };
    const partly = statsText(some, look);
    expect(partly).toContain("Money   $0.5000, no price for 1 run on this computer");
  });

  it("says that nothing ran in the window, and how to begin", () => {
    const none = statsText({ ...statsOf([]), days: 7, since: "x" }, look);
    expect(none).toBe(`No run in the last 7 days. Begin with: ${BRAND.command} run "…"`);
  });

  it("says of a day at least so much when a run of it told nothing, and unknown when none did", () => {
    const day = dayOf(new Date("2026-12-27T10:00:00Z"));
    expect(statsText(told, look)).toMatch(
      new RegExp(`${day}  █{10}  2 runs  at least 1,200 tokens, at least \\$0`),
    );
    const [only] = told.by_day;
    if (only === undefined) throw new Error("there is a day");
    const dark = { ...only, tokens: { sum: 0, unknown: 2 }, usd: { sum: 0, unknown: 2 } };
    expect(statsText({ ...told, by_day: [dark] }, look)).toContain("tokens unknown, money unknown");
  });

  it("names a model that nobody knows as unknown, and lists the models by runs", () => {
    const text = statsText(told, look);
    expect(text).toContain("By project");
    expect(text).toContain("By model");
    expect(text).toMatch(/unknown\s+2 runs in 1 conversation/);
  });
});

describe("the sums of sessions stats", () => {
  const run = (over: Partial<StatsRun>): StatsRun => ({
    run_id: "r",
    session_id: "s",
    project_id: "p",
    state: "succeeded",
    model: null,
    created_at: "2026-12-27T10:00:00Z",
    started_utc: "2026-12-27T10:00:00Z",
    finished_utc: "2026-12-27T10:01:00Z",
    usage: { input_uncached_tokens: 10, input_cached_tokens: 0, output_tokens: 5 },
    usd: 0.5,
    ...over,
  });

  it("says unknown for a total with one unknown part, and never adds a guess", () => {
    const partly = statsOf([
      run({ run_id: "a" }),
      run({
        run_id: "b",
        usage: { input_uncached_tokens: null, input_cached_tokens: 0, output_tokens: 5 },
        usd: null,
      }),
    ]);
    expect(partly.tokens).toEqual({ sum: 15, unknown: 1 });
    expect(partly.usd).toEqual({ sum: 0.5, unknown: 1 });
  });

  it("keeps a run without a receipt out of time, tokens and money, and counts it as open", () => {
    const open = statsOf([
      run({ state: "running", usage: null, usd: null, started_utc: null, finished_utc: null }),
    ]);
    expect(open.ends.open).toBe(1);
    expect([open.time_ms, open.tokens, open.usd]).toEqual([
      { sum: 0, unknown: 1 },
      { sum: 0, unknown: 1 },
      { sum: 0, unknown: 1 },
    ]);
  });

  it("groups by model with the unknown model apart, and counts each conversation once", () => {
    const grouped = statsOf([
      run({ run_id: "a", session_id: "s1", model: "x/one" }),
      run({ run_id: "b", session_id: "s1", model: "x/one" }),
      run({ run_id: "c", session_id: "s2", model: null }),
    ]);
    expect(
      grouped.models.map(({ key, runs, conversations }) => [key, runs, conversations]),
    ).toEqual([
      ["x/one", 2, 1],
      [null, 1, 1],
    ]);
  });

  /** So many runs that began on a day of December, at an hour of this computer. */
  const on = (day: number, times: number, hour = 12): StatsRun[] =>
    Array.from({ length: times }, () =>
      run({ created_at: new Date(2026, 11, day, hour, 30).toISOString() }),
    );

  it("puts each run on the day of this computer on which it began, the newest day first, and names no day without one", () => {
    const { by_day } = statsOf([...on(3, 1, 0), ...on(5, 2, 23), ...on(3, 1, 23)]);
    expect(by_day.map(({ key, runs }) => [key, runs])).toEqual([
      ["2026-12-05", 2],
      ["2026-12-03", 2],
    ]);
    expect(by_day[1]).toMatchObject({ tokens: { sum: 30, unknown: 0 }, usd: { sum: 1 } });
  });

  it.each([
    ["Asia/Tokyo", "2026-12-28"],
    ["America/New_York", "2026-12-27"],
  ])("knows the calendar of a computer in %s", (zone, day) => {
    const { TZ } = process.env;
    process.env.TZ = zone;
    try {
      const late = run({ created_at: "2026-12-27T20:00:00Z" });
      expect(statsOf([late]).by_day.map(({ key }) => key)).toEqual([day]);
    } finally {
      if (TZ === undefined) delete process.env.TZ;
      else process.env.TZ = TZ;
    }
  });

  it("draws the days beside each other, one with little is seen too, and the older ones are counted", () => {
    const all = Array.from({ length: 16 }, (_, index) => on(index + 1, index === 15 ? 40 : 1));
    const told = { ...statsOf(all.flat()), days: 30, since: "x" };
    const text = statsText(told, plainLook(80, "en"));
    expect(text).toContain("By day");
    expect(text).toContain(`2026-12-16  ${"█".repeat(10)}  40 runs`);
    expect(text).toContain(`2026-12-15  █${" ".repeat(9)}  1 run`);
    expect(text).toContain("2026-12-03");
    expect(text).not.toContain("2026-12-02");
    expect(text).toContain("2 earlier days with runs: --json has them");
    const narrow = statsText(told, plainLook(40, "en")).split("\n");
    expect(Math.max(...narrow.map((line) => line.length))).toBeLessThanOrEqual(40);
    // Whoever listens hears no picture.
    expect(statsText(told, { ...plainLook(80, "en"), speaks: true })).not.toContain("█");
  });
});
