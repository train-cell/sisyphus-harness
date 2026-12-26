/**
 * Whose work a run was is asked in two places: the learning walks through the record (origin.ts), and the observer of the self-upgrade
 * engine gets it from the kernel (`ledger.observe`). Both must say the same about the same record.
 */
import type { ContractTypes } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Lineage } from "../../src/learning/origin.ts";
import { contractOf } from "../support/contract.ts";
import { type KernelHome, kernelHome } from "../support/kernel-run.ts";
import { endOf, originIn } from "./kernel-support.ts";

let at: KernelHome;
beforeAll(async () => {
  at = await kernelHome();
});
afterAll(() => endOf(at));

type Below = { readonly below?: string; readonly origin_id?: string };

async function session(session_id: string, surface: "tui" | "cron" | "eval" = "tui") {
  await at.system.call("ledger.session_create", {
    session_id,
    surface,
    mode: "plan",
    model_profile: "replay",
    project_id: "demo",
  });
}

async function begin(run_id: string, session_id: string, { below, origin_id }: Below = {}) {
  const looks: Partial<ContractTypes["TaskContract"]> = {
    mode: "plan",
    editable_scope: [],
    tool_classes: ["read"],
  };
  const { project } = contractOf();
  await at.system.call("run.submit", {
    contract: contractOf({
      ...looks,
      run_id,
      session_id,
      goal: `Η δουλειά ${run_id}`,
      project: { ...project, project_id: "demo" },
    }),
    ...(below === undefined ? {} : { parent_run_id: below }),
    ...(origin_id === undefined ? {} : { origin_id }),
  });
}

/**
 * Ends every run that is still open. The kernel begins work that nobody waits for only while few others work, and on a busy
 * computer that is one.
 */
async function endAll() {
  const { runs } = await at.system.call("run.list", { limit: 500 });
  for (const { run_id } of runs) {
    const { state } = await at.system.call("run.get", { run_id });
    if (state !== "cancelled")
      await at.owner.call("run.cancel", { command_id: `stop-${run_id}`, run_id });
  }
  return runs.length;
}

describe("whose work a run was", () => {
  it("is the same for the learning and for the observer", async () => {
    for (const talk of ["talk", "mixed", "trial", "other"]) await session(talk);
    await session("night", "cron");
    await session("exam", "eval");
    await begin("mine", "talk");
    await begin("mine-helper", "talk", { below: "mine" });
    await endAll();
    await begin("try", "trial", { origin_id: "evolve_trial" });
    await begin("try-child", "trial", { below: "try", origin_id: "user" });
    // It says that a person wanted it, and works in another conversation. It still comes from a trial.
    await begin("try-grandchild", "other", { below: "try-child", origin_id: "user" });
    // Nothing stands above it, and nothing in its conversation says so. It still was said next to the helper of a trial.
    await begin("beside-grandchild", "other");
    await endAll();
    await begin("job", "night");
    await endAll();
    await begin("job-says-user", "night", { origin_id: "user" });
    await endAll();
    await begin("exam-says-user", "exam", { origin_id: "user" });
    await begin("before", "mixed");
    await endAll();
    await begin("replayed", "mixed", { origin_id: "replay" });
    await begin("after", "mixed");
    await at.system.call("ledger.fork_session", { source_id: "mixed", at_turn: 0, new_id: "fork" });
    await begin("in-fork", "fork");
    await at.system.call("ledger.fork_session", {
      source_id: "talk",
      at_turn: 0,
      new_id: "branch",
    });
    await begin("in-branch", "branch");

    const begun = await endAll();
    const seen = await at.system.call("ledger.observe", { limit: 50 });
    expect(seen.runs).toHaveLength(begun);
    const lineage = new Lineage(at.system, originIn(at.home));
    const said: { [run: string]: readonly [learning: boolean, observer: boolean] } = {};
    for (const { run_id, came_from } of seen.runs) {
      const run = await at.system.call("run.get", { run_id });
      said[run_id] = [(await lineage.whose(run)) === "person", came_from.join() === "user"];
    }
    const yes = [true, true];
    const no = [false, false];
    expect(said).toEqual({
      mine: yes,
      "mine-helper": yes,
      try: no,
      "try-child": no,
      "try-grandchild": no,
      "beside-grandchild": no,
      job: no,
      "job-says-user": no,
      "exam-says-user": no,
      before: no,
      replayed: no,
      after: no,
      "in-fork": no,
      "in-branch": yes,
    });
    expect(seen.runs.find(({ run_id }) => run_id === "in-branch")?.conversation_id).toBe("talk");
  });

  it("is told without a word of the goal", async () => {
    const seen = await at.system.call("ledger.observe", { limit: 50 });
    expect(JSON.stringify(seen)).not.toContain("δουλειά");
  });
});
