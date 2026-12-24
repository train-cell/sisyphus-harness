/** How the run of an agent begins below the run that leads the task (plan §8.3, decision D32), with a real kernel and no model. */
import { readProject } from "@harness/importers";
import type { Errand } from "@harness/orchestrator";
import type { ContractTypes } from "@harness/protocol";
import { type TaskContract, TaskOver } from "@harness/runtime";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { HelperGuard } from "../src/team/guard.ts";
import { KernelHands } from "../src/team/hands.ts";
import { RunApprover } from "../src/work/approver.ts";
import { newRunId } from "../src/work/begin.ts";
import { checksFor } from "../src/work/checks.ts";
import { contractOf } from "../src/work/contract.ts";
import { hookFolders } from "../src/work/hook-places.ts";
import { projectAt } from "../src/work/project.ts";
import { ends, linesIn, receiptOf, writesOn } from "./support/taken.ts";
import { plainLook } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
const guards: HelperGuard[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterAll(async () => {
  for (const guard of guards.splice(0)) guard.close();
  await closeReplays();
  await shop.close();
});

async function leadIn(mode: TaskContract["mode"]): Promise<ContractTypes["Run"]> {
  const { system } = shop.at;
  const project = await projectAt(shop.root, shop.env);
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "tui", mode, model_profile: "replay/replay-model" },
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

const nothing = async () => undefined;
// stands in: the crew, which only writes down who has begun. `team-ways.test.ts` has the real one.
const listening = { began: nothing, answered: () => undefined };
const never = new AbortController().signal;

async function handsOf(run: ContractTypes["Run"]): Promise<KernelHands> {
  const { at, env } = shop;
  const { system, home: appHome } = at;
  const asking = {
    ...{ owner: async () => at.owner, sitting: null, look: plainLook(), patienceMs: 0 },
  };
  const note = () => undefined;
  const approver = new RunApprover({ ...asking, system, run, note, tell: nothing });
  const guard = await HelperGuard.open({
    ...{ appHome, run, approver, flags: [], folders: [...hookFolders(appHome)], onProblem: note },
    ...{ modelId: "replay-model", providerId: "replay" },
  });
  guards.push(guard);
  return new KernelHands({
    around: {
      ...{ appHome, own: await readProject(appHome), hookFolders: [], note, asking },
    },
    ...{ env, system, lead: run, guard, until: null, talk: null, tell: nothing },
    ...{ worker: "replay/replay-model", planner: "replay/replay-model" },
    // stands in: the place of the agent at its model. Its run has begun then, and what a model does with it is shown by the tests of whole tasks.
    rooms: { at: () => Promise.reject(new Enough()) },
  });
}
const errandFor = (scope: readonly string[]): Errand => ({
  ...{ run_id: newRunId(), title: "ένα μέρος", goal: "Κάνε το", folder: shop.root },
  ...{ role: "worker", scope, done: [], session_id: null, tools: [] },
});

/** Begins an agent with this scope, and gives the contract that the kernel has of it. */
async function begun(lead: ContractTypes["Run"], scope: readonly string[]): Promise<TaskContract> {
  const errand = errandFor(scope);
  const hands = await handsOf(lead);
  await expect(hands.work(errand, listening, never)).rejects.toBeInstanceOf(Enough);
  const run = await shop.at.system.call("run.get", { run_id: errand.run_id });
  expect(run.parent_run_id).toBe(lead.run_id);
  return run.contract;
}

/** Another agent of the task, which has its place now. */
function another(lead: ContractTypes["Run"], run_id: string, editable_scope: string[]) {
  const contract = { ...lead.contract, run_id, editable_scope };
  return shop.at.system.call("run.submit", { contract, parent_run_id: lead.run_id });
}

it("an agent that changes nothing plans, and in an evaluation it is an evaluation too", async () => {
  expect(await begun(await leadIn("accept_edits"), [])).toMatchObject({ mode: "plan" });
  const lead = await leadIn("sandbox_eval");
  const reader = await begun(lead, []);
  // The kernel has taken it: nobody is asked there, so there is no other mode below it.
  expect(reader).toMatchObject({ mode: "sandbox_eval", editable_scope: [] });
  expect(reader.tool_classes).not.toContain("write");
  expect(await begun(lead, ["src"])).toMatchObject({ mode: "sandbox_eval" });
});

it("an agent waits for the place of one that was stopped a moment ago", async () => {
  const lead = await leadIn("accept_edits");
  await another(lead, "run-before", ["src"]);
  await writesOn(shop.at, shop.root, "run-before");
  const ending = shop.at.owner.call("run.cancel", { run_id: "run-before" });
  await receiptOf(shop.at, "run-before");
  await expect(another(lead, "run-too-early", ["src"])).rejects.toMatchObject({
    code: "ERR_WRITE_TAKEN",
  });
  const contract = await begun(lead, ["src"]);
  const written = linesIn(shop.root);
  expect(contract).toMatchObject({ editable_scope: ["src"] });
  await new Promise((done) => setTimeout(done, 500));
  expect(linesIn(shop.root)).toBe(written);
  await ending;
});

it("an agent whose place stays taken has not done its part, and the task goes on", async () => {
  const lead = await leadIn("accept_edits");
  await another(lead, "run-that-stays", ["src"]);
  const hands = await handsOf(lead);
  expect(await hands.work(errandFor(["src"]), listening, never)).toMatchObject({
    ...{ outcome: "failed", why: expect.stringContaining("run-that-stays") },
  });
  expect((await shop.at.system.call("run.get", { run_id: lead.run_id })).state).toBe("accepted");
});

it("an agent that was stopped with the task has not failed, and whoever goes on hears what it had said", async () => {
  const { system, owner } = shop.at;
  const lead = await leadIn("accept_edits");
  const hands = await handsOf(lead);
  const endedBy = async (how: "lead_stopped" | "user_cancelled" | "above_ended") => {
    const errand = errandFor([]);
    const grant = await another(lead, errand.run_id, []);
    if (how === "lead_stopped") await ends(shop.at, grant, "cancelled", how);
    else {
      const run_id = how === "above_ended" ? lead.run_id : errand.run_id;
      await owner.call("run.cancel", { run_id });
    }
    const { receipt } = await system.call("run.receipt", { run_id: errand.run_id });
    expect(receipt?.state_reason).toBe(how);
    return hands.goOn(errand, listening, never);
  };
  const stopped = { outcome: "stopped", session_id: lead.session_id };
  expect(await endedBy("lead_stopped")).toMatchObject(stopped);
  expect((await endedBy("user_cancelled"))?.over).toBeInstanceOf(TaskOver);
  expect(await endedBy("above_ended")).toMatchObject(stopped);
  expect(await hands.goOn(errandFor([]), listening, never)).toBeNull();
});

it("goes on with the last one of the runs that took the work over, when two models had failed", async () => {
  const lead = await leadIn("accept_edits");
  const errand = errandFor([]);
  const first = await another(lead, errand.run_id, []);
  await ends(shop.at, first, "failed", "provider_down");
  const second = await another(first.run, newRunId(), []);
  await ends(shop.at, second, "failed", "provider_down");
  const third = await another(second.run, newRunId(), []);
  await ends(shop.at, third, "cancelled", "lead_stopped");
  const hands = await handsOf(lead);
  expect(await hands.goOn(errand, listening, never)).toMatchObject({ outcome: "stopped" });
  expect([...hands.receipts.keys()]).toEqual([third.run.run_id]);
});
