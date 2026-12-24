/**
 * `grow` in a terminal, with a real kernel, the real kit and a played model. The model is a program
 * of ours that answers a plugin text (stands in: the model, which is outside of us and is played).
 */
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Workshop } from "../support/workshop.ts";

const REPO = resolve(import.meta.dirname, "../../../..");
const PYTHON = resolve(REPO, ".venv/bin/python");
// The played answer of the Python tests: the same plugin text that the growth tests stage.
const ANSWER = `import json, sys
sys.path.insert(0, ${JSON.stringify(resolve(REPO, "python"))})
from tests.harness_evolve.grow.grow_support import played_answer
print(json.dumps(played_answer()))
`;
const SLOW = 300_000;

let shop: Workshop;
let writer: string;

beforeAll(async () => {
  shop = await Workshop.open();
  writer = join(shop.at.home, "grow-writer.json");
  writeFileSync(
    writer,
    JSON.stringify({
      command: [PYTHON, "-c", ANSWER],
      provider_id: "local",
      model_id: "small",
      version: "rev-1",
      most_usd: 0,
    }),
  );
}, SLOW);
afterAll(() => shop.close());

const candidates = async () =>
  (await shop.at.system.call("promotion.candidates", { limit: 50 })).items;

describe("grow", () => {
  it("wants to know which program writes the plugin, and asks nobody", async () => {
    const said = await shop.cli(["grow", "μέτρησε", "τις", "γραμμές"]);
    expect(said.exit).toBe(2);
    expect(said.err).toContain("grow needs --writer FILE");
    expect(await candidates()).toEqual([]);
  });

  it.each([
    ["Greek", ["μέτρησε", "τις", "γραμμές"]],
    ["English", ["count", "the", "lines"]],
  ])(
    "refuses a plugin from a model that was not measured here, in %s, and stages nothing",
    async (_language, words) => {
      // The kernel asks for a measured model: a plugin of this size needs one (the Python tests
      // measure a model and then stage the same plugin). Here it is not measured, so nothing is kept.
      await shop.at.owner.call("guards.set_killswitch", {
        evolution_enabled: true,
        growth_enabled: true,
      });
      expect((await shop.cli(["flags", "set", "evolve.propose", "on"])).exit).toBe(0);
      const said = await shop.cli(["grow", ...words, "--writer", writer, "--json"]);
      expect(said.exit).toBe(0);
      const done = said.json() as Record<string, unknown>;
      expect(done).toMatchObject({ outcome: "none", code: "ERR_ABILITY_LEVEL", in_use: false });
      expect(await candidates()).toEqual([]);
    },
    SLOW,
  );
});
