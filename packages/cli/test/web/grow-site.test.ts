/**
 * A tool that a person asks for on the page of the gaps (plan §10.7, Appendix C `POST /evolve/grow`), on its whole way: the page's server, the
 * command line's part, the engine, the kernel, the kit and the sandbox. stands in: the model that writes, a replay server.
 */
import { randomUUID } from "node:crypto";
import type { Growing } from "@harness/bff/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { codeOf, dataOf } from "../../../bff/test/support/web.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { candidatesOf, measuredModel, packText, growing as switchedOn } from "../grow/played.ts";
import { untilNobodyAsks } from "../support/cut-off.ts";
import { type PageInside, pageInside } from "../support/page-inside.ts";
import { Workshop } from "../support/workshop.ts";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });
const SLOWLY = { timeout: 200_000, interval: 100 };
const GAPS = "/evolve/gaps?since=2026-01-01T00:00:00.000Z";

let shop: Workshop;
let page: PageInside;
beforeAll(async () => {
  shop = await Workshop.open();
  shop.limits({ trials: { max_per_cluster: 20, cooldown_hours: 24, max_per_day: 20 } });
  await shop.scene([says(text("Nobody has asked."))]);
  await switchedOn(shop);
  page = await pageInside(shop);
});
afterAll(async () => {
  await page.close();
  await closeReplays();
  await shop.close();
});

const now = async () => (await page.owner.read<{ growing: Growing | null }>(GAPS)).growing;
const grow = async (body: object) => {
  const answer = await page.owner.post("/evolve/grow", { command_id: randomUUID(), ...body });
  expect(answer.status, answer.text).toBe("stop" in body ? 200 : 202);
  return dataOf<{ growing: Growing | null }>(answer).growing;
};
const ended = async () => {
  await expect.poll(async () => (await now())?.state, SLOWLY).not.toBe("works");
  return now();
};

describe("a tool that is asked for on the page", () => {
  it("is nothing before somebody asks, and a wish is a text of a person's length", async () => {
    expect(await now()).toBeNull();
    expect(await grow({ stop: true })).toBeNull();
    const long = { command_id: randomUUID(), capability: "x".repeat(501) };
    const refused = await page.owner.post("/evolve/grow", long);
    expect([refused.status, codeOf(refused)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    expect(await now()).toBeNull();
  });

  it("says in the language of the page why a model that has shown nothing may not write", async () => {
    const begun = await grow({ capability: "μέτρησε τις γραμμές", language: "el" });
    expect(begun).toMatchObject({ capability: "μέτρησε τις γραμμές", state: "works", said: null });
    const end = await ended();
    expect(end).toMatchObject({ state: "nothing", candidate_id: null, is_found: false });
    expect(end?.said).toMatch(/^Δεν φτιάχτηκε τίποτα: .*replay-model/);
  });

  it("is looked for first among what is there, and the person can say that it is not that", async () => {
    await grow({ capability: "undo", language: "en" });
    expect(await ended()).toMatchObject({ state: "nothing", is_found: true });
  });

  it("is made once, step by step, and waits for a yes", async () => {
    await measuredModel(shop);
    await shop.modelSays([says(text(packText()))]);
    const wish = { capability: "count the rows of a text", language: "en", is_new: true };
    await grow(wish);
    // Whoever asks again while it works gets the one that is under way.
    expect(await grow({ capability: "something else" })).toMatchObject({
      capability: wish.capability,
    });
    const end = await ended();
    expect(end, JSON.stringify(end)).toMatchObject({ state: "made", is_found: false });
    expect(end?.steps.length).toBeGreaterThan(2);
    expect(end?.said).toContain("count_lines");
    const [proposal, ...others] = await candidatesOf(shop);
    expect(others).toEqual([]);
    expect(proposal?.candidate).toMatchObject({
      ...{ candidate_id: end?.candidate_id, status: "staged" },
    });
  });

  it("stops when the person says so, and nothing is made", async () => {
    await shop.modelSays([says(text("Never.", 1))], { sleep: untilNobodyAsks });
    await grow({ capability: "count the stamps", language: "en", is_new: true });
    await expect
      .poll(async () => (await now())?.steps.some((step) => step.includes("asking")), SLOWLY)
      .toBe(true);
    const end = await grow({ stop: true });
    expect(end).toMatchObject({ state: "stopped", candidate_id: null });
    expect(end?.said).toContain("nothing is lost");
    expect(await candidatesOf(shop)).toHaveLength(1);
  });
});
