/** The trace of a turn (plan §15): a real run of the real program, read back from the real kernel. */
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { cutOff } from "../support/cut-off.ts";
import { atTerminal } from "../support/stand-ins.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
import { lastSpans } from "./spans.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const spansOfLastRun = () => lastSpans(shop);

it("a run with one tool call writes one parentless harness.turn per model request", async () => {
  await shop.scene([writes("β.txt", "δύο\n"), says(text("Έγραψα το β.txt."))]);
  const done = await shop.cli(["run", "Γράψε το β.txt"]);
  // Nobody says yes to its file, so somebody is needed (D219). The trace is there all the same.
  expect(done.exit).toBe(3);

  const turns = (await spansOfLastRun()).filter((span) => span.name === "harness.turn");
  // The numbers are those of the record: the first request is turn 1, as its status event says.
  expect(turns.map((span) => span.attributes.turn_index)).toEqual([1, 2]);
  expect(turns.every((span) => span.parent_span_id === null)).toBe(true);
});

it("the times of a trace count from the moment that the record gives its run", async () => {
  // The command writes down the time of the computer while its span is open.
  await shop.scene([
    bash("perl -MTime::HiRes=time -e 'printf \"%.3f\", time' > ώρα.txt"),
    says(text("Έτοιμο.")),
  ]);
  expect((await shop.cli(["run", "Τι ώρα είναι;"], atTerminal())).exit).toBe(0);
  const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
  const tool = (await spansOfLastRun()).find((span) => span.name === "harness.tool.exec");
  const sinceRun =
    (Number(readFileSync(shop.inProject("ώρα.txt"), "utf8")) * 1_000 -
      Date.parse(run?.created_at ?? "")) *
    1e6;
  expect(sinceRun).toBeGreaterThan(tool?.start_ns ?? Number.POSITIVE_INFINITY);
  expect(sinceRun).toBeLessThan(tool?.end_ns ?? 0);
});

it("a program that takes a run over counts from the same moment, and not from its own start", async () => {
  await shop.scene([bash("touch never")]);
  const run_id = await cutOff(shop, "Φτιάξε το");
  await shop.modelSays([says(text("Δεν χρειάζεται."))]);
  const again = Date.now();
  expect((await shop.cli(["resume", run_id], atTerminal())).exit).toBe(0);

  const { created_at } = await shop.at.system.call("run.get", { run_id });
  const last = (await spansOfLastRun()).filter(({ name }) => name === "harness.turn").at(-1);
  expect(last?.start_ns).toBeGreaterThanOrEqual((again - Date.parse(created_at)) * 1e6);
});
