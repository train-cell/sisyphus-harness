/** Who plans and reviews, and what the person hears about it before anything is sent (plan §8.3, H4), without a kernel and without a request. */
import type { ContractTypes } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { modelsIn } from "../src/models/settings.ts";
import { type CastWanted, castFor } from "../src/team/cast.ts";
import { chooseModel, meet } from "../src/work/provider.ts";

const signal = new AbortController().signal;
const price = {
  ...{ input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 },
  as_of: "2026-12-01",
};
const LISTED = ["here/small", "here/large", "far/big"];
const file = (routing: object = {}) =>
  modelsIn(
    JSON.stringify({
      default: "here/small",
      providers: [
        {
          // Nobody answers there.
          ...{ id: "here", dialect: "openai", base_url: "http://127.0.0.1:9/v1" },
          models: [{ id: "small" }, { id: "large" }],
        },
        {
          ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far" },
          models: [{ id: "big", price }],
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
  /** Which models the choice has left over. */
  readonly eligible?: readonly string[];
  readonly worker?: string;
}

async function cast(change: Change = {}) {
  const { routing = {}, planner, localOnly = false, worker = "here/small" } = change;
  const { eligible = LISTED } = change;
  const settings = file(routing);
  const model = await meet(chooseModel(settings, worker), signal);
  const notes: string[] = [];
  const route = (name: string) => {
    const [providerId, modelId] = name.split("/");
    return { route: { providerId, modelId, isLocal: name.startsWith("here/") } };
  };
  const chosen = {
    ...{ model, privacy: model.privacy },
    ...{ policies: {}, policy: "" },
    choice: { errand: { named: {} }, eligible: eligible.map(route) },
  };
  const wanted = {
    ...{
      chosen,
      file: settings,
      localOnly,
      signal,
      cwd: "/",
      goal: "x",
      rows: ON,
      preference: "balanced",
    },
    ...{ changes: true, goesOn: false, isCommitted: true, caps: { max_cost_usd: 1 } },
    given: { options: { "plan-first": true, ...(planner === undefined ? {} : { planner }) } },
    contract: { project: { root: "/" }, editable_scope: ["."] },
    note: (text: string) => notes.push(text),
  } as unknown as CastWanted;
  const { planner: name, chosen: by } = await castFor(wanted);
  return { name, privacy: by.privacy, notes };
}

describe("who plans", () => {
  it("is the last one of the list that may do the task, and never one far away by itself", async () => {
    expect((await cast()).name).toBe("here/large");
    expect((await cast({ eligible: ["here/small"] })).name).toBe("here/small");
    expect((await cast({ eligible: [] })).name).toBe("here/small");
    // Work that is far away already may have a planner there.
    expect((await cast({ worker: "far/big" })).name).toBe("far/big");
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
      expect(kept.name).toBe("here/large");
      expect(kept.notes[0]).toBe(
        "far/big does not plan this, because the work stays on this computer",
      );
      expect(kept.notes.join()).not.toContain("is sent to");
      expect(kept.privacy).toEqual({ local_only: true, allowed_providers: ["here"] });
    }
  });

  it("is the one that the person names, before every other one", async () => {
    const routing = { planner: "here/large" };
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
    expect(privacy).toEqual({ local_only: false, allowed_providers: ["here", "far"] });
  });

  it("is not said twice when the same model does the work", async () => {
    expect((await cast({ worker: "far/big", planner: "far/big" })).notes).toEqual([]);
  });
});
