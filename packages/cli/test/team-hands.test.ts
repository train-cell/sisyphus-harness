/** How the run of an agent begins below the run that leads the task (plan §8.3, decision D32), with a real kernel and no model. */
import type { Errand } from "@harness/orchestrator";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { type HandsOptions, KernelHands } from "../src/team/hands.ts";
import { newRunId } from "../src/work/begin.ts";
import { checksFor } from "../src/work/checks.ts";
import { contractOf } from "../src/work/contract.ts";
import { projectAt } from "../src/work/project.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

async function leadIn(mode: TaskContract["mode"]): Promise<ContractTypes["Run"]> {
  const { system } = shop.at;
  const project = await projectAt(shop.root, shop.env);
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "tui", mode, model_profile: "small/replay-model" },
    project_id: project.ref.project_id,
  });
  const contract = contractOf({
    ...{ runId: newRunId(), sessionId: session_id, project, goal: "Άλλαξε κάτι", mode: "worktree" },
    ...{ privacy: { local_only: true, allowed_providers: [] }, scope: ["."] },
    checks: checksFor("worktree", [], null),
    ...{ caps: { max_turns: 5 }, hasServers: false },
  });
  const { run } = await system.call("run.submit", {
    contract: { ...contract, mode },
    command_id: contract.run_id,
  });
  return run;
}

class Enough extends Error {}

/** Begins an agent with this scope and no more. `before` is asked at each wish for its run. */
async function begun(lead: ContractTypes["Run"], scope: readonly string[], before = () => {}) {
  const { system } = shop.at;
  let given: TaskContract | null = null;
  const call = async (method: string, params: object) => {
    if (method !== "run.submit") return system.call(method as never, params as never);
    before();
    await system.call(method, params as never);
    given = (params as { contract: TaskContract }).contract;
    throw new Enough();
  };
  const nothing = async () => undefined;
  const hands = new KernelHands({
    around: { asking: { sitting: null } } as unknown as HandsOptions["around"],
    ...{ env: shop.env, system: { call } as unknown as KernelClient, lead },
    ...{ worker: "small/replay-model", planner: "small/replay-model", until: null },
    ...{ guard: { start: async (errand) => errand, stop: nothing }, talk: null, tell: nothing },
    rooms: { at: () => Promise.reject(new Error("no model is asked here")) },
  });
  const errand: Errand = {
    ...{ run_id: hands.newRunId(), title: "ένα μέρος", goal: "Κάνε το", folder: shop.root },
    ...{ role: "worker", scope, done: [], session_id: null, tools: [] },
  };
  const listening = { began: nothing, answered: () => undefined };
  const work = hands.work(errand, listening, new AbortController().signal);
  await expect(work).rejects.toBeInstanceOf(Enough);
  return given as TaskContract | null;
}

it("an agent that changes nothing plans, and in an evaluation it is an evaluation too", async () => {
  expect(await begun(await leadIn("accept_edits"), [])).toMatchObject({ mode: "plan" });
  const lead = await leadIn("sandbox_eval");
  const reader = await begun(lead, []);
  // The kernel has taken it: nobody is asked there, so there is no other mode below it.
  expect(reader).toMatchObject({ mode: "sandbox_eval", editable_scope: [] });
  expect(reader?.tool_classes).not.toContain("write");
  expect(await begun(lead, ["src"])).toMatchObject({ mode: "sandbox_eval" });
});

it("an agent waits for the place of one that was stopped a moment ago", async () => {
  let refusals = 0;
  const contract = await begun(await leadIn("accept_edits"), ["src"], () => {
    if (refusals === 2) return;
    refusals += 1;
    throw Object.assign(new Error("somebody has it"), { code: "ERR_WRITE_TAKEN" });
  });
  expect(contract).toMatchObject({ editable_scope: ["src"] });
  expect(refusals).toBe(2);
});
