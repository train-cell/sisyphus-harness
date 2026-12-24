/** Output filters in a real run over a kernel that cannot shorten yet: the output is cut as always, and somebody is told (plan 8.4). */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const LOG = [
  ...Array.from({ length: 2_000 }, (_, at) => `tests/test_a.py::test_${at} PASSED`),
  "tests/test_a.py:7: AssertionError",
  "1 failed, 2000 passed in 1.02s",
].join("\n");

/** What the model reads in a run that shows the log. */
async function read(value: "on" | "off") {
  await shop.cli(["flags", "set", "context.output_filters", value]);
  const server = await shop.modelSays([bash("cat log.txt"), says(text("Είδα."))]);
  const done = await shop.cli(["run", "Δες το log.txt"]);
  expect(done.exit).toBe(0);
  const bytes = JSON.stringify(server.player.requests.map(({ request }) => request));
  // How long the command took is no part of the comparison.
  return { bytes: bytes.replace(/\[exit 0, [\d.]+ s\]/, "[exit 0]"), err: done.err };
}

it("cuts the middle out with a mark, and never gives nothing", async () => {
  await shop.scene([says(text("x"))]);
  writeFileSync(shop.inProject("log.txt"), `${LOG}\n`);
  const [off, on] = [await read("off"), await read("on")];
  expect(on.err).toContain("this kernel cannot shorten outputs");
  expect(off.err).not.toContain("shorten");
  expect(on.bytes).toMatch(/bytes are left out here\. All of it: read evidence:\/\/[0-9a-f]{64}/);
  expect(on.bytes).toContain("1 failed, 2000 passed in 1.02s");
  // The model reads exactly what it reads without the feature.
  expect(on.bytes).toBe(off.bytes);
});
