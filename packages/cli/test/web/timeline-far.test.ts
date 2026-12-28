/** The page of a run says how far a long call is (plan H13): the same event of the record that the terminal reads. */
import { expect, it } from "vitest";

// Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
const TIMELINE = "../../../../apps/web/src/run/timeline.ts";

interface Read {
  readonly doing: object;
  readonly items: readonly object[];
}

async function read(...events: readonly (readonly [string, object])[]): Promise<Read> {
  const { NOTHING, reduce } = (await import(TIMELINE)) as {
    NOTHING: Read;
    reduce(before: Read, batch: readonly object[]): Read;
  };
  const batch = events.map(([event_type, payload], at) => ({
    type: "event",
    event: { run_seq: at + 1, event_type, ts_utc: "2026-12-28T10:00:00.000Z", payload },
  }));
  return reduce(NOTHING, batch);
}
const call = { turn: 1, call: "c", tool: "mcp__demo__far" };
const begins = ["tool_start", { ...call, summary: "demo: far {}" }] as const;
const far = (said: object) => ["status", { phase: "call_progress", ...said }] as const;

it("says how far the call is that works, and adds no line for it", async () => {
  const page = await read(begins, far({ ...call, done: 4, of: 10, text: "reads" }));
  expect(page.doing).toEqual({
    ...{ what: "calls", summary: "demo: far {}" },
    far: { done: 4, of: 10, text: "reads" },
  });
  expect(page.items).toHaveLength(1);
});

it("names the tool of a call inside of another one, and knows no end that nobody has said", async () => {
  const inside = { turn: 1, parent: "c", inside: 1, tool: "mcp__demo__add" };
  expect((await read(begins, far({ ...inside, done: 17, of: 0 }))).doing).toEqual({
    ...{ what: "calls", summary: "mcp__demo__add" },
    far: { done: 17, of: null, text: "" },
  });
});

it("leaves out what is no number, and forgets it with the end of the call", async () => {
  expect((await read(begins, far({ ...call, done: "much" }))).doing).toEqual({
    ...{ what: "calls", summary: "demo: far {}" },
  });
  const ended = ["tool_result", { ...call, ok: true }] as const;
  expect((await read(begins, far({ ...call, done: 1 }), ended)).doing).toEqual({ what: "works" });
});
