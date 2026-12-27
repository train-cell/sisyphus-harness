/** One run is up to nine clients of the kernel for a moment when it begins, so twelve together are more than a hundred. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

const MANY = 12;
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene(Array.from({ length: MANY }, () => says(text("Έτοιμο."))));
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

it("twelve runs that begin at the same moment all come to their end", async () => {
  const begun = await Promise.all(
    Array.from({ length: MANY }, (_, number) =>
      shop.cli(["run", "--detach", "--json", "--mode", "plan", `Διάβασε το a.txt, ${number}`]),
    ),
  );
  expect(
    begun.map(({ exit }) => exit),
    begun.map(({ screen }) => screen).join("\n"),
  ).toEqual(begun.map(() => 0));
  const { system } = shop.at;
  await expect
    .poll(async () => (await system.call("run.list", { open: true })).runs.length, {
      timeout: 120_000,
    })
    .toBe(0);
  const { runs } = await system.call("run.list", {});
  expect(runs.map(({ state, state_reason }) => [state, state_reason])).toEqual(
    begun.map(() => ["succeeded", null]),
  );
}, 180_000);
