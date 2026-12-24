/** The next model waits for the place of the run before it, whose last command can still be there (plan §8.2, decision D32). */
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import { readModels } from "../src/models/settings.ts";
import { begin, type Job } from "../src/work/begin.ts";
import { checksFor } from "../src/work/checks.ts";
import { projectAt } from "../src/work/project.ts";
import { chooseForRun } from "../src/work/route.ts";
import { takeoverAfter } from "../src/work/takeover.ts";
import { twoModels } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let job: Job;
beforeAll(async () => {
  shop = await Workshop.open();
  await twoModels(shop, [], []);
  const { system } = shop.at;
  const signal = new AbortController().signal;
  const caps = { max_turns: 5 };
  const chosen = await chooseForRun({
    ...{ system, appHome: shop.at.home, file: await readModels(shop.at.home), root: shop.root },
    ...{ goal: "Γράψε κάτι", changes: true, places: [], caps, preference: "balanced", signal },
    ...{ localOnly: false, wordBytes: 0, note: () => undefined },
  });
  const grant = await begin(system, {
    ...{ chosen, project: await projectAt(shop.root, shop.env), runId: "run-first" },
    ...{ goal: "Γράψε κάτι", mode: "accept_edits", scope: ["."], caps, hasServers: false },
    checks: checksFor("accept_edits", [], null),
  });
  const tried = [chosen.choice.selected.route.routeId];
  const { model, privacy: _, ...routed } = chosen;
  job = {
    ...{ grant, model: model.name, after: null, hasServers: false, patienceMs: 0 },
    route: { routed, tried },
  };
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

/** The first run has ended with its provider down. `before` is asked at each wish for the next one. */
async function takesOver(before: () => void, signal = new AbortController().signal) {
  const given: TaskContract[] = [];
  const call = async (method: string, params: object) => {
    if (method === "route.record") return {};
    if (method !== "run.submit") return shop.at.system.call(method as never, params as never);
    before();
    const { contract } = params as { contract: TaskContract };
    given.push(contract);
    return { ...job.grant, run: { ...job.grant.run, run_id: contract.run_id, contract } };
  };
  const now = new Date().toISOString();
  const receipt = {
    ...{ run_id: "run-first", terminal_state: "failed", state_reason: "provider_overloaded" },
    ...{ usage: {}, started_utc: now, finished_utc: now, checks: [] },
  } as unknown as ContractTypes["ResultReceipt"];
  const system = { call } as unknown as Pick<KernelClient, "call">;
  return { next: await takeoverAfter(system, job, receipt, signal), given };
}
const taken = () => {
  throw Object.assign(new Error("somebody has it"), { code: "ERR_WRITE_TAKEN" });
};

it("waits until the last command of the run before it has ended", async () => {
  let refusals = 0;
  const { next, given } = await takesOver(() => {
    if (refusals === 2) return;
    refusals += 1;
    taken();
  });
  expect(next).toMatchObject({ job: { model: "large/replay-model" } });
  expect([refusals, given.length]).toEqual([2, 1]);
});

it("does not begin when that command does not end, and says why", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { next, given } = await takesOver(() => {
    vi.setSystemTime(Date.now() + 60_000);
    taken();
  });
  expect(next).toEqual({ why: expect.stringContaining("still at work in the same place") });
  expect(given).toEqual([]);
});

it("does not wait any more when a person has stopped the task", async () => {
  const stop = new AbortController();
  const { next } = await takesOver(() => {
    stop.abort();
    taken();
  }, stop.signal);
  expect(next).toBeNull();
});

it("hides no other error", async () => {
  const other = () => {
    throw Object.assign(new Error("χαλασμένο"), { code: "ERR_INTERNAL" });
  };
  await expect(takesOver(other)).rejects.toThrow("χαλασμένο");
});
