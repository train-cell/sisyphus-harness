/**
 * Who works for a run, as its page hears it (plan §8.3, H13): the same agents as `/helpers` in the terminal, with the cost of each. The page, the kernel
 * and the runs are real.
 * stands in: the replay server, for a real model, which would cost money and could not be held at one word.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunAgents } from "@harness/bff/wire";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { runsIn } from "../support/team.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

// Loaded by a path in a variable: the web's files need the browser's types, which this package's check does not have.
const TIMELINE = "../../../../apps/web/src/run/timeline.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
  ask = await signedIn(await startPage(shop));
}, 120_000);
afterAll(async () => {
  await closeReplays();
  await stopPages();
  await shop.close();
});

const QUESTION = "Τι γράφει το a.txt;";
const TURNS = [
  calls(call("h1", "helper"), args({ question: QUESTION })),
  calls(call("r1", "read"), args({ path: "a.txt" })),
  says(text("Γράφει\n"), text("«ένα».", 1)),
  says(text("Εντάξει.")),
];
/** Without its numbers nobody knows what a request has cost. */
const COUNTED = TURNS.map((turn) => ({
  ...turn,
  usage: { dialect: "openai", prompt_tokens: 1_000, completion_tokens: 100, cached_tokens: 0 },
}));
async function agentsOf(run_id: string) {
  const response = await ask(`/api/v1/runs/${run_id}/agents`);
  expect(response.status).toBe(200);
  const said = await response.text();
  return { said, ...(JSON.parse(said) as { data: RunAgents }).data };
}
/** What the page makes of the newest events of an agent. */
async function doingOf(events: RunAgents["agents"][number]["newest"]): Promise<object> {
  const { NOTHING, reduce } = (await import(TIMELINE)) as {
    NOTHING: { doing: object };
    reduce(before: object, batch: readonly object[]): { doing: object };
  };
  return reduce(
    NOTHING,
    events.map((event) => ({ type: "event", event })),
  ).doing;
}

it("names each agent with what it was asked, what it does now and its cost so far, and then how it ended", async () => {
  const gate = Promise.withResolvers<void>();
  await shop.scene(COUNTED, { sleep: () => gate.promise });
  const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
  const price = { input_per_mtok: 4, cached_input_per_mtok: 0.4, output_per_mtok: 20 };
  file.providers[0].models[0].price = { ...price, as_of: "2026-12-01" };
  shop.models(file);
  shop.limits({ day: { max_cost_usd: 5 } });
  const known = (await runsIn(shop)).length;
  const task = shop.cli(["run", "--no-check", "Ρώτα κάποιον"]);
  await vi.waitFor(async () => expect(await runsIn(shop)).toHaveLength(known + 2), {
    ...{ timeout: 60_000, interval: 50 },
  });
  const [lead = "", helper = ""] = (await runsIn(shop)).slice(known).map(({ run_id }) => run_id);

  const working = await vi.waitFor(
    async () => {
      const found = await agentsOf(lead);
      expect(await doingOf(found.agents[0]?.newest ?? [])).toEqual({ what: "writes" });
      return found;
    },
    { timeout: 60_000, interval: 50 },
  );
  expect(working).toMatchObject({
    agents: [{ run_id: helper, asked: QUESTION, state: "running", finished_at: null }],
    more: 0,
  });
  const [{ cost_usd: soFar, is_unpriced } = { cost_usd: null, is_unpriced: true }] = working.agents;
  // One request has its answer: 1,000 tokens read and 100 written.
  expect([soFar, is_unpriced]).toEqual([0.006, false]);
  // A look costs nothing, however often the page looks.
  expect((await agentsOf(lead)).agents[0]?.cost_usd).toBe(soFar);
  // A secret can be cut between two pieces of its words, so none of them is here. Its own page has them.
  expect(working.said).not.toContain("Γράφει");
  // Nobody works for the helper itself.
  expect((await agentsOf(helper)).agents).toEqual([]);

  gate.resolve();
  expect((await task).exit).toBe(0);
  const { receipt } = await shop.at.system.call("run.get", { run_id: helper });
  const [ended] = (await agentsOf(lead)).agents;
  expect(ended).toMatchObject({
    ...{ state: "succeeded", finished_at: receipt?.finished_utc, newest: [] },
    ...{ cost_usd: receipt?.usage.cost_usd, is_unpriced: false },
  });
  expect(ended?.cost_usd).toBe(0.012);
}, 180_000);

it("says of a model on this computer that it has no price, and not that it cost nothing", async () => {
  await shop.scene(TURNS);
  expect((await shop.cli(["run", "--no-check", "Ρώτα πάλι κάποιον"])).exit).toBe(0);
  const lead = (await runsIn(shop)).findLast(({ parent_run_id }) => parent_run_id === null);
  expect((await agentsOf(lead?.run_id ?? "")).agents).toMatchObject([
    { cost_usd: null, is_unpriced: true },
  ]);
}, 120_000);
