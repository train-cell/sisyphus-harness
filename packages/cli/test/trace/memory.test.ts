/** A search in the notes stands in the trace as numbers (plan §15): the command line, the kernel, the memory program and the notes are the real ones. */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { writeNote } from "../support/notes.ts";
import { Workshop } from "../support/workshop.ts";
import { lastSpans } from "./spans.ts";

let shop: Workshop;

const recall = (values: object, id = "c1") => calls(call(id, "recall"), args(values));
const DONE = says(text("Έτοιμο."));
/** Long enough that no ID and no time of a trace has it by chance. */
const NUMBER = "480620917355";

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([DONE]);
  expect((await shop.cli(["flags", "set", "tools.recall", "on"])).exit).toBe(0);
  await writeNote(shop, {
    ...{ rel: "10_episodic/port.md", title: "Θύρα του API" },
    body: `Η θύρα του API έχει τον αριθμό ${NUMBER} και δεν αλλάζει.`,
  });
});
afterEach(closeReplays);
afterAll(() => shop.close());

it("each search says how it looked, how much it found and how long it took, below the turn that asked", async () => {
  await shop.modelSays([
    recall({ query: "θύρα API" }),
    recall({ query: "κβαντική χρωμοδυναμική", deep: true }, "c2"),
    DONE,
  ]);
  const said = await shop.cli(["run", "Ψάξε στις σημειώσεις."]);
  expect(said.exit, said.err).toBe(0);

  const spans = await lastSpans(shop);
  const turns = spans.filter(({ name }) => name === "harness.turn");
  const [found, nothing, ...others] = spans.filter(
    ({ name }) => name === "harness.memory.retrieve",
  );
  expect(others).toEqual([]);
  expect(found?.parent_span_id).toBe(turns[0]?.span_id);
  expect(nothing?.parent_span_id).toBe(turns[1]?.span_id);
  expect(found).toMatchObject({ status: "OK", attributes: { hits: 1, mode: "keyword" } });
  expect(found?.attributes.top_score).toBeGreaterThan(0);
  expect(found?.attributes.latency_ms).toBeGreaterThan(0);
  // Nothing was found, so there is no best score: null, and never zero.
  expect(nothing).toMatchObject({ status: "OK", attributes: { hits: 0, top_score: null } });
  expect(nothing?.attributes.latency_ms).toBeGreaterThan(0);
  // Neither the words that were looked for nor those of the note.
  const all = JSON.stringify(spans);
  for (const word of ["θύρα", "Θύρα", "χρωμοδυναμική", "αλλάζει", NUMBER, "port.md", "note-port"])
    expect(all).not.toContain(word);
});
