/** Who plans and reviews, and what the person hears about it before anything is sent (plan §8.3, H4), without a request to a model. */
import { randomUUID } from "node:crypto";
import type { ContractTypes } from "@harness/protocol";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import { modelsIn } from "../src/models/settings.ts";
import { castFor } from "../src/team/cast.ts";
import { chooseForRun } from "../src/work/route.ts";
import { twoModels } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";

const signal = new AbortController().signal;
const price = {
  ...{ input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 },
  as_of: "2026-12-01",
};
const LISTED = ["small/replay-model", "large/replay-model", "far/big"];
let shop: Workshop;
let servers: { readonly small: ReplayServer; readonly large: ReplayServer };
beforeAll(async () => {
  shop = await Workshop.open();
  // Money is allowed, so a model that costs some may do the work too.
  shop.limits({ day: { max_cost_usd: 5 } });
  servers = await twoModels(shop, [], []);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const file = (routing: object = {}) =>
  modelsIn(
    JSON.stringify({
      default: "small/replay-model",
      providers: [
        ...(["small", "large"] as const).map((id) => ({
          ...{ id, dialect: "openai", base_url: `${servers[id].url}/v1` },
          models: [{ id: "replay-model", context_window: 64_000 }],
        })),
        {
          ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far" },
          models: [{ id: "big", price, context_window: 64_000 }],
        },
      ],
      routing: { models: LISTED, ...routing },
    }),
  );
const ON = ["orchestration.planned"].map((flag_id): ContractTypes["FeatureFlag"] => ({
  ...{ flag_id, model_id: "*", proven_benefit: false, times_fired_30d: 0 },
  value: { kind: "switch", value: true },
  default_value: { kind: "switch", value: false },
  updated_at: "2026-01-01T00:00:00.000Z",
}));

interface Change {
  readonly routing?: object;
  readonly planner?: string;
  readonly localOnly?: boolean;
  /** The models of the owner, from the smallest to the strongest. */
  readonly models?: readonly string[];
  /** The one that the person has named for the work. */
  readonly named?: string;
}

async function cast(change: Change = {}) {
  const { routing = {}, planner, localOnly = false, models = LISTED, named } = change;
  const { system, home } = shop.at;
  const settings = file({ models, ...routing });
  const notes: string[] = [];
  const note = (text: string) => void notes.push(text);
  const caps = { max_cost_usd: 1 };
  const goal = "Γράψε κάτι";
  const chosen = await chooseForRun({
    ...{ system, appHome: home, file: settings, root: shop.root, goal, changes: true, places: [] },
    ...{ caps, preference: "balanced", localOnly, wordBytes: 0, note: () => undefined, signal },
    ...(named === undefined ? {} : { named }),
  });
  const { contract } = await submit(system, `run-${randomUUID()}`, {
    project: { project_id: "demo", root: shop.root, display_name: "demo" },
  });
  const options = { "plan-first": true, ...(planner === undefined ? {} : { planner }) };
  const { planner: name, chosen: by } = await castFor({
    ...{ chosen, file: settings, localOnly, signal, cwd: shop.root, goal, rows: ON, note, caps },
    ...{ changes: true, goesOn: false, isCommitted: true, contract, preference: "balanced" },
    given: { options },
  });
  return { name, privacy: by.privacy, notes };
}

describe("who plans", () => {
  it("is the last one of the list that may do the task, and never one far away by itself", async () => {
    expect((await cast()).name).toBe("large/replay-model");
    expect((await cast({ models: ["small/replay-model"] })).name).toBe("small/replay-model");
    // One that the person has named does everything.
    expect((await cast({ named: "small/replay-model" })).name).toBe("small/replay-model");
    // Work that is far away already may have a planner there.
    expect((await cast({ named: "far/big" })).name).toBe("far/big");
  });

  it("is the one of the owner, and far away only when nothing has to stay here", async () => {
    const settings = { planner: "far/big" };
    const open = await cast({ routing: { ...settings, local_only: false } });
    expect(open.name).toBe("far/big");
    for (const change of [
      { routing: settings },
      { routing: { ...settings, local_only: false }, localOnly: true },
    ]) {
      const kept = await cast(change);
      expect(kept.name).toBe("large/replay-model");
      expect(kept.notes[0]).toBe(
        "far/big does not plan this, because the work stays on this computer",
      );
      expect(kept.notes.join()).not.toContain("is sent to");
      // The list names them all, and the first word is the one that holds.
      expect(kept.privacy).toEqual({
        local_only: true,
        allowed_providers: ["small", "large", "far"],
      });
    }
  });

  it("is the one that the person names, before every other one", async () => {
    const routing = { planner: "large/replay-model" };
    expect((await cast({ routing, planner: "far/big" })).name).toBe("far/big");
    await expect(cast({ planner: "far/big", localOnly: true })).rejects.toThrow(
      "far/big is not on this computer, and this work stays here",
    );
  });
});

describe("a planner far away", () => {
  it("is said before the work begins: where the words go, and how much money it can be", async () => {
    const { notes, privacy } = await cast({ planner: "far/big" });
    expect(notes).toContain(
      "far/big is not on this computer: what the run reads is sent to models.example",
    );
    expect(notes).toContain("far/big costs money: the whole task takes at most $1.00");
    expect(privacy).toEqual({ local_only: false, allowed_providers: ["small", "large", "far"] });
  });

  it("is not said twice when the same model does the work", async () => {
    expect((await cast({ named: "far/big", planner: "far/big" })).notes).toEqual([]);
  });
});
