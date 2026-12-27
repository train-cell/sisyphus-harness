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

/** One part of the guide, from its title to the next one. */
const partOf = (title: string): string => {
  const guide = readFileSync(new URL("../../../../docs/guides/TRACES.md", import.meta.url), "utf8");
  return guide.split("\n## ").find((part) => part.startsWith(`${title}\n`)) ?? "";
};

it("the guide names exactly the attributes that an export may send, each under its kind", () => {
  const kernel = readFileSync(
    new URL("../../../../crates/harness-kernel/src/otlp.rs", import.meta.url),
    "utf8",
  );
  const list = kernel.slice(kernel.indexOf("const ATTRIBUTES"), kernel.indexOf("\n};"));
  const known = [...list.matchAll(/\(\s*"([a-z_0-9]+)",\s*(Number|YesNo|Word)\b/g)];
  expect(known.length).toBeGreaterThan(30);
  const part = partOf("To your own collector");
  const titles = {
    Number: "- numbers:",
    YesNo: "- yes or no:",
    Word: "- one word of a fixed list",
  };
  for (const [kind, title] of Object.entries(titles)) {
    const [line = ""] = part.slice(part.indexOf(title)).split(/\n(?! )/);
    const named = [...line.matchAll(/`([a-z_0-9]+)`/g)].map(([, name]) => name);
    expect([kind, named]).toEqual([
      ...[kind, known.filter(([, , one]) => one === kind).map(([, name]) => name)],
    ]);
  }
});

it("the guide no longer says that an export is not built, and the commands that it shows are there", async () => {
  const guide = readFileSync(new URL("../../../../docs/guides/TRACES.md", import.meta.url), "utf8");
  expect(guide).not.toMatch(/not built|not sent anywhere/);
  const help = await shop.cli(["trace", "export", "--help"]);
  expect(help.exit).toBe(0);
  for (const word of ["--dry-run", "config/telemetry.json"]) {
    expect(help.out).toContain(word);
    expect(partOf("To your own collector")).toContain(word);
  }
});
