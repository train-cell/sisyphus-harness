/** The page of a run says when a limit comes near (plan §14): the same event of the record that the terminal reads. */
import { describe, expect, it } from "vitest";

// Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
const TIMELINE = "../../../../apps/web/src/run/timeline.ts";

interface Read {
  readonly items: readonly { readonly remark?: string; readonly detail?: string }[];
}

/** What the page shows of events with these payloads, one after the other. */
async function remarksOf(...payloads: object[]) {
  const { NOTHING, reduce } = (await import(TIMELINE)) as {
    NOTHING: Read;
    reduce(before: Read, batch: readonly object[]): Read;
  };
  const batch = payloads.map((payload, at) => ({
    type: "event",
    event: {
      ...{ run_seq: at + 1, event_type: "status", ts_utc: "2026-12-28T10:00:00.000Z" },
      payload: { phase: "near_limit", turn: 1, step: 70, percent: 72, ...payload },
    },
  }));
  // The groups of a number do not break at the end of a line.
  return reduce(NOTHING, batch).items.map(({ remark, detail }) => [
    remark,
    detail?.replaceAll("\u00a0", "_"),
  ]);
}

describe("a limit that comes near, on the page of the run", () => {
  it("is a remark that names the limit, and how much of it is used", async () => {
    expect(
      await remarksOf(
        { limit: "run", what: "tokens", spent: 720_000, most: 1_000_000 },
        { limit: "day", what: "money", spent: 3.6, most: 5 },
        { limit: "month", what: "money", spent: 43.2, most: 60 },
        { limit: "provider", what: "tokens", spent: 72_000, most: 100_000 },
      ),
    ).toEqual([
      ["near_run", "72% (720_000 / 1_000_000 tokens)"],
      ["near_day", "72% ($3.60 / $5.00)"],
      ["near_month", "72% ($43.20 / $60.00)"],
      ["near_provider", "72% (72_000 / 100_000 tokens)"],
    ]);
  });

  it("is only the share on a phone, which does not get the amounts, and nothing for a limit that nobody knows", async () => {
    expect(await remarksOf({ limit: "day" })).toEqual([["near_day", "72%"]]);
    expect(await remarksOf({ limit: "year", what: "money", spent: 1, most: 1 })).toEqual([]);
  });
});
