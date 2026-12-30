/**
 * What a plugin costs in the prompts (plan §10.5, §10.7): real tasks of the real program with two models, each at the price that stands in
 * `config/models.json`, the real observer and the review that the night starts. How the sum is made stands in
 * `python/tests/harness_evolve/homeostasis/test_money.py`.
 * stands in: the replay server, for real models, which would cost money. Its prices are made up. The word of the gate is `Changes`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { runEngine } from "../src/daemon/night.ts";
import { Changes, folderTexts, TOOL_PACK } from "./support/changes.ts";
import { Workshop } from "./support/workshop.ts";

const LONG = 600_000;
const PACK = "echo-pack";
const FIXTURE = fileURLToPath(new URL("./parts/fixtures/echo-pack", import.meta.url));
/** What its words add to a prompt, as it says itself. Nobody has measured a pack that no task has called. */
const TOKENS: number = JSON.parse(
  readFileSync(join(FIXTURE, "organ.json"), "utf8"),
).prompt_cost_tokens;
const GREEK = { LC_ALL: "", LC_MESSAGES: "", LANG: "el_GR.UTF-8" };

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  const changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  for (const flag of ["tools.deferral", "tools.grown", "evolve.observe", "evolve.homeostasis"])
    expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
  await changes.tried("echo-pack-1", PACK, folderTexts(FIXTURE), TOOL_PACK);
  // A model with a price is asked only where the person has allowed some money.
  shop.limits({ day: { max_cost_usd: 1_000 }, month: { max_cost_usd: 1_000 } });
}, LONG);
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const costs = (input_per_mtok: number) => ({
  ...{ input_per_mtok, cached_input_per_mtok: 0.1, output_per_mtok: 90, as_of: "2026-12-01" },
});
/** One task with each of these models, which nobody asks for its pack. */
async function works(...models: readonly string[]): Promise<void> {
  for (const model of models) {
    const server = await shop.modelSays([says(text("Έτοιμο."))]);
    const size = { context_window: 128_000, max_output_tokens: 4_096 };
    const place = { id: "replay", dialect: "openai", base_url: `${server.url}/v1` };
    const all = [
      { id: "replay-model", ...size, price: costs(2) },
      { id: "dear-model", ...size, price: costs(30) },
      { id: "own-model", ...size },
    ];
    shop.models({ default: "replay/replay-model", providers: [{ ...place, models: all }] });
    const done = await shop.cli([
      "run",
      "Τι κάνει το έργο;",
      "-m",
      "ask",
      "--model",
      model,
      "--max-cost",
      "10",
    ]);
    expect(done.exit, done.out + done.err).toBe(0);
  }
}
/** The review as the night starts it. It looks at the work of the day first. */
async function reviewOfTheNight() {
  const night = runEngine(shop.at.home);
  const done = await night(["homeostasis", "review"], AbortSignal.timeout(LONG));
  expect(done.code, done.err).toBe(0);
  return numbersOf(JSON.parse(done.out));
}
const numbersOf = (seen: unknown) =>
  (
    seen as { accounts: { organ_id: string; numbers: Record<string, number | null> }[] }
  ).accounts.find(({ organ_id }) => organ_id === PACK)?.numbers;
const inOne = (said: string) => said.replace(/\s+/g, " ");

it(
  "is the price of the model of each task, in the review of the night and in the list of the person",
  async () => {
    await works("replay/replay-model", "replay/dear-model");
    const numbers = await reviewOfTheNight();
    expect(numbers).toMatchObject({ offered: 2, uses: 0, prompt_tokens_30d: 2 * TOKENS });
    const dollars = (TOKENS * 2 + TOKENS * 30) / 1_000_000;
    expect(numbers?.money_usd_30d).toBeCloseTo(dollars, 9);
    expect(numbersOf((await shop.cli(["plugins", "--json"])).json())).toEqual(numbers);
    const shown = `$${dollars.toFixed(4)}`;
    expect(inOne((await shop.cli(["plugins"])).out)).toContain(`${shown} for its words in 30 days`);
    const greek = await shop.cli(["plugins"], { env: { ...shop.env, ...GREEK } });
    expect(inOne(greek.out)).toContain(`${shown} για τα λόγια του σε 30 μέρες`);
  },
  LONG,
);

it(
  "is unknown as soon as one task was done by a model without a price, and no part of the sum is shown",
  async () => {
    await works("replay/own-model");
    expect(await reviewOfTheNight()).toMatchObject({ offered: 3, money_usd_30d: null });
    const list = await shop.cli(["plugins"]);
    expect(list.out).toContain(PACK);
    expect(list.out).not.toContain("$");
  },
  LONG,
);
