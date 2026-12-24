/** How the run of an agent begins below the run that leads the task (plan §8.3, decision D32), with a real kernel and no model. */
import type { Errand } from "@harness/orchestrator";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { type TaskContract, TaskOver } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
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
afterEach(() => vi.useRealTimers());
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
type Call = (method: string, params: object) => Promise<unknown>;

const nothing = async () => undefined;
const listening = { began: nothing, answered: () => undefined };
const never = new AbortController().signal;

const handsWith = (lead: ContractTypes["Run"], call: Call) =>
  new KernelHands({
    around: { asking: { sitting: null } } as unknown as HandsOptions["around"],
    ...{ env: shop.env, system: { call } as unknown as KernelClient, lead },
    ...{ worker: "small/replay-model", planner: "small/replay-model", until: null },
    ...{ guard: { start: async (errand) => errand, stop: nothing }, talk: null, tell: nothing },
    rooms: { at: () => Promise.reject(new Error("no model is asked here")) },
  });
const errandFor = (scope: readonly string[]): Errand => ({
  ...{ run_id: newRunId(), title: "ένα μέρος", goal: "Κάνε το", folder: shop.root },
  ...{ role: "worker", scope, done: [], session_id: null, tools: [] },
});

/** Begins an agent with this scope and no more. `before` is asked at each wish for its run. */
async function begun(lead: ContractTypes["Run"], scope: readonly string[], before = () => {}) {
  const { system } = shop.at;
  let given: TaskContract | null = null;
  const hands = handsWith(lead, async (method, params) => {
    if (method !== "run.submit") return system.call(method as never, params as never);
    before();
    await system.call(method, params as never);
    given = (params as { contract: TaskContract }).contract;
    throw new Enough();
  });
  const work = hands.work(errandFor(scope), listening, never);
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

it("an agent whose place stays taken has not done its part, and the task goes on", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { system } = shop.at;
  const hands = handsWith(await leadIn("accept_edits"), async (method, params) => {
    if (method !== "run.submit") return system.call(method as never, params as never);
    vi.setSystemTime(Date.now() + 60_000);
    throw Object.assign(new Error("run-9 has it"), { code: "ERR_WRITE_TAKEN" });
  });
  expect(await hands.work(errandFor(["src"]), listening, never)).toMatchObject({
    ...{ outcome: "failed", why: expect.stringContaining("run-9 has it") },
  });
});

it("an agent that was stopped with the task has not failed, and whoever goes on hears what it had said", async () => {
  const { system } = shop.at;
  const lead = await leadIn("accept_edits");
  const errand = errandFor([]);
  for (const state_reason of ["lead_stopped", "above_ended", "user_cancelled"]) {
    const receipt = {
      run_id: errand.run_id,
      terminal_state: "cancelled",
      state_reason,
      checks: [],
    };
    const hands = handsWith(lead, async (method, params) =>
      method === "run.get"
        ? { ...lead, run_id: errand.run_id, receipt }
        : system.call(method as never, params as never),
    );
    const left = await hands.goOn(errand, listening, never);
    if (state_reason === "user_cancelled") expect(left?.over).toBeInstanceOf(TaskOver);
    else expect(left).toMatchObject({ outcome: "stopped", session_id: lead.session_id });
  }
  const unknown = handsWith(lead, (method, params) =>
    system.call(method as never, params as never),
  );
  expect(await unknown.goOn(errand, listening, never)).toBeNull();
});
