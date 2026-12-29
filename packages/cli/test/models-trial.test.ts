/** `models trial`: how often the rules on trial would have taken another model (plan H8, "shadow mode"). */
import { readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { TRIAL_FILE } from "../src/work/rules-file.ts";
import { many, twoModels } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";

const [NAME, OTHER] = ["small/replay-model", "large/replay-model"];
const RULES = readFileSync(new URL("../../../defaults/router/rules.json", import.meta.url), "utf8");

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  rmSync(join(shop.at.home, TRIAL_FILE), { force: true });
  await closeReplays();
});
afterAll(() => shop.close());

const onTrial = (content: string, seconds: number) => {
  const file = join(shop.at.home, TRIAL_FILE);
  writeFileSync(file, content);
  utimesSync(file, seconds, seconds);
};
/** A task in which the rules on trial wanted the other model. In the record it is like every other one. */
async function differs(): Promise<void> {
  const { system } = shop.at;
  const { items } = await system.call("route.list", {});
  const decision = items.map((one) => one.decision).find(({ eligible }) => eligible.length === 2);
  if (decision === undefined) throw new Error("no task had a choice");
  // What it has used comes from its receipt.
  const { actual: _, ...asked } = decision;
  const { contract } = await system.call("run.get", { run_id: decision.run_id });
  const run_id = "task-that-differs";
  await system.call("run.submit", { contract: { ...contract, run_id } });
  const other = decision.eligible.find(({ route_id }) => route_id !== decision.selected);
  const seen = { task_class: "small_edit" as const, shadow_choice: other?.route_id ?? "" };
  await system.call("route.record", { ...asked, ...seen, run_id });
}

const words = (out: string): string => out.replaceAll(/\s+/g, " ");

it("says how to begin when no rules are on trial", async () => {
  const none = await shop.cli(["models", "trial"]);
  expect([none.exit, none.err]).toEqual([0, ""]);
  expect(none.out).toContain("No rules are on trial.");
  expect((await shop.cli(["models", "trial", "--help"])).out).toContain(TRIAL_FILE);
});

it("counts the tasks that had a choice since the file was written, and names each model that was wanted", async () => {
  await twoModels(shop, many(says(text("Ναι.")), 2), []);
  const now = Math.floor(Date.now() / 1000);
  onTrial(RULES, now - 60);
  expect((await shop.cli(["run", "Τι κάνει;"])).exit).toBe(0);
  // One model that the person has named leaves nothing to choose.
  expect((await shop.cli(["run", "--model", NAME, "Τι κάνει;"])).exit).toBe(0);
  const same = await shop.cli(["models", "trial"]);
  expect([same.exit, same.err]).toEqual([0, ""]);
  expect(words(same.out)).toContain("1 task since then had more than one model to choose from.");
  expect(words(same.out)).toContain("1 of them: both tables took the same model");

  await differs();
  const { compared } = JSON.parse((await shop.cli(["models", "trial", "--json"])).out);
  expect(compared).toMatchObject({ tasks: 2, same: 1, silent: 0 });
  expect(compared.differing).toEqual([
    { kind: "small_edit", did: NAME, wanted: OTHER, tasks: 1, verified: 0 },
  ]);
  const told = words((await shop.cli(["models", "trial"])).out);
  expect(told).toContain(`small edit 1 0 ${NAME} → ${OTHER}`);
  expect(told).toContain("and not which one is better");

  // Another table begins anew: what the older one wanted is not its word.
  onTrial(RULES, now + 60);
  const fresh = await shop.cli(["models", "trial", "--json"]);
  expect(JSON.parse(fresh.out).compared).toMatchObject({ tasks: 0, same: 0, differing: [] });
});

it("says why the rules on trial cannot be read, and ends as a wrong request", async () => {
  onTrial("{ όχι json", 1);
  const wrong = await shop.cli(["models", "trial"]);
  expect(wrong.exit).toBe(2);
  expect(wrong.err).toContain(`the rules on trial are not used: ${TRIAL_FILE}`);
});
