/** Privacy of the spans (plan §15): no word of a task reaches a span, only metrics, IDs and digests. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";

// Marks that a person would never want in a trace: in the goal, a file name, the arguments, the answer and a tool output.
const GREEK_MARK = "ΜΑΡΚΑ-ΕΛ-4417";
const ENGLISH_MARK = "MARK-EN-9083";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

it("no mark of a whole task is in a raw row of otel_spans", async () => {
  await shop.scene([
    writes(`${GREEK_MARK}.txt`, `κείμενο ${ENGLISH_MARK}\n`),
    bash(`echo ${ENGLISH_MARK}`, "c2"),
    says(text(`Τελείωσα το ${GREEK_MARK} με το ${ENGLISH_MARK}.`)),
  ]);
  const goal = `Γράψε το ${GREEK_MARK} και ${ENGLISH_MARK}`;
  expect((await shop.cli(["run", goal])).exit).toBe(0);

  // The raw rows, read from the file of the kernel with a second connection, as a person with the file would.
  const path = join(shop.at.home, "state", "ledger.sqlite");
  const raw = new DatabaseSync(path, { readOnly: true });
  const rows = JSON.stringify(raw.prepare("SELECT * FROM otel_spans").all());
  raw.close();
  // The control: the marks are in the record, so an empty search below means something.
  const record = readFileSync(path).toString("utf8") + readFileSync(`${path}-wal`).toString("utf8");
  expect(record).toContain(GREEK_MARK);
  expect(record).toContain(ENGLISH_MARK);

  expect(rows).not.toContain(GREEK_MARK);
  expect(rows).not.toContain(ENGLISH_MARK);
});
