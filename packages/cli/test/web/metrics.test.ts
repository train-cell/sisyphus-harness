/**
 * `GET /metrics` on this computer (plan §15 "Prometheus /metrics"): the numbers of the spans of the runs of the last week, read from the
 * kernel by the program that serves the page. A number that nobody measured is not in the text, never 0, and no label holds an ID.
 * The page and the runs are real. stands in: the replay server, for a real model, which would cost money.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const SPAN_NAMES = [
  "harness_turns_total",
  "harness_llm_ttft_seconds",
  "harness_llm_decode_tps",
  "harness_tokenizer_mape_ratio",
  "harness_compaction_recall_ratio",
];

let shop: Workshop;
let origin = "";

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Γεια."))]);
  origin = (await startPage(shop)).origin;
}, 120_000);
afterAll(async () => {
  await stopPages();
  await shop.close();
});

async function metricsText(): Promise<string> {
  const response = await fetch(`${origin}/metrics`);
  expect(response.status).toBe(200);
  return response.text();
}

it("has none of the span numbers while no run has been measured, and never writes them as 0", async () => {
  const body = await metricsText();
  expect(body).toContain("harness_web_runs_begun_total 0");
  for (const name of SPAN_NAMES) expect(body).not.toContain(name);
});

it("counts the turns of the runs of the last week, and says in its HELP line how many runs it read", async () => {
  expect((await shop.cli(["run", "Πρώτο βήμα"])).exit).toBe(0);
  await shop.modelSays([says(text("Δεύτερο."))]);
  expect((await shop.cli(["run", "Δεύτερο βήμα"])).exit).toBe(0);

  const body = await metricsText();
  expect(body).toMatch(/^# HELP harness_turns_total .*\b2 runs\b/m);
  expect(body).toMatch(/^harness_turns_total 2$/m);
  // No label holds an ID, a path or a word of a person: the names of the runs and the sessions are not in the text.
  expect(body).not.toMatch(/run-|session-|έργο/);
});

it("leaves out a ratio that no run has measured", async () => {
  // Neither run compacted its conversation, so no compaction was checked: that number is not written at all.
  const body = await metricsText();
  expect(body).not.toContain("harness_compaction_recall_ratio");
});
