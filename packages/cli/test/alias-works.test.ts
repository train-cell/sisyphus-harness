/** A second name of a model does what the model does: with `run`, with `resume`, and the record has the model itself. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { modelIn } from "../src/work/route.ts";
import { cutOff } from "./support/cut-off.ts";
import { twoModels } from "./support/two-models.ts";
import { bash, Workshop } from "./support/workshop.ts";

const LARGE = "large/replay-model";
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
beforeEach(async () => {
  const { small, large } = await twoModels(shop, [bash("touch x")], [says(text("Ναι."))]);
  asked = () => [small, large].map(({ player }) => player.requests.length);
  expect((await shop.cli(["models", "alias", "big", LARGE])).exit).toBe(0);
});
afterEach(closeReplays);
afterAll(() => shop.close());

let asked = (): number[] => [];
const newestRoute = async (run_id: string) => {
  const { items } = await shop.at.system.call("route.list", { run_id, limit: 1 });
  return modelIn(items[0]?.decision);
};

it("a run with a second name is done by its model, which stands in the record", async () => {
  const done = await shop.cli(["run", "--model", "big", "--mode", "plan", "Τι κάνει;", "--json"]);
  expect(done.exit, done.err).toBe(0);
  expect(asked()).toEqual([0, 1]);
  const { run_id } = done.json() as { run_id: string };
  expect(await newestRoute(run_id)).toBe(LARGE);
  const { session_id } = await shop.at.system.call("run.get", { run_id });
  const { model_profile } = await shop.at.system.call("ledger.session_get", { session_id });
  expect(model_profile).toBe(LARGE);
});

it("a run that was cut off goes on with it, and one with its own model has not changed it", async () => {
  expect((await shop.cli(["models", "alias", "own", "small/replay-model"])).exit).toBe(0);
  const run_id = await cutOff(shop, "Φτιάξε το x", async () => undefined, [
    ...["--model", "small/replay-model", "--mode", "ask"],
  ]);
  const { items } = await shop.at.system.call("route.list", { run_id });
  const large = await shop.cli(["resume", run_id, "--model", "big"]);
  // It may ask only the providers that its contract names, and that is said of the model and not of the word.
  expect(large.err).toContain(`${LARGE} is another place`);
  const own = await shop.cli(["resume", run_id, "--model", "own"]);
  expect(own.err).not.toContain("no model may do this work");
  // The same model under its other name is no new decision.
  expect((await shop.at.system.call("route.list", { run_id })).items).toHaveLength(items.length);
});
