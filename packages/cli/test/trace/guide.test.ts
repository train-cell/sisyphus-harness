/** The guide about traces (docs/guides/TRACES.md) knows every span and every number that a run really writes. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { hookAt } from "../support/guards.ts";
import { bash, Workshop } from "../support/workshop.ts";
import { lastSpans } from "./spans.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(closeReplays);
afterAll(() => shop.close());

it("the guide names each span and each of its attributes, beside the ones that every kind of span has", async () => {
  await hookAt(shop, { id: "looks", event: "PreToolUse" }, '() => ({ action: "allow" })');
  await shop.scene([bash("echo ένα", "c1"), says(text("Έτοιμο."))]);
  expect((await shop.cli(["run", "Τρέξε την εντολή"])).exit).toBe(0);
  const spans = await lastSpans(shop);
  expect([...new Set(spans.map(({ name }) => name))].toSorted()).toEqual([
    ...["harness.context.append", "harness.hook.exec", "harness.llm.call"],
    ...["harness.tokenizer.count", "harness.tool.exec", "harness.turn"],
  ]);

  const guide = readFileSync(new URL("../../../../docs/guides/TRACES.md", import.meta.url), "utf8");
  const named = new Set([...guide.matchAll(/`([^`]+)`/g)].map(([, word]) => word));
  const missing = spans.flatMap(({ name, attributes }) =>
    [name, ...Object.keys(attributes)]
      .filter((word) => !named.has(word))
      .map((word) => `${word} of ${name}`),
  );
  expect([...new Set(missing)]).toEqual([]);
});
