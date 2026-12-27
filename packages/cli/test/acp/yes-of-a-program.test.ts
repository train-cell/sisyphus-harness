/**
 * The last wall behind the server for editors: whatever a surface says that only shows questions to somebody, its yes is no yes (plan §6.2). The
 * kernel and the approver of a run are the real ones.
 */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { RunGrant } from "@harness/runtime";
import { afterAll, beforeAll, expect, it } from "vitest";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome, submit } from "../../../runtime/test/support/kernel-run.ts";
import type { Question } from "../../../tools/src/index.ts";
import { inTurn } from "../../src/team/sitting.ts";
import { RunApprover, type Sitting } from "../../src/work/approver.ts";
import { plainLook } from "../support/terminal.ts";

let at: KernelHome;
let run: RunGrant["run"];
beforeAll(async () => {
  at = await kernelHome();
  const root = join(realpathSync(join(at.home, "..")), "έργο");
  mkdirSync(root);
  const project = { project_id: "demo", root, display_name: "έργο" };
  run = (await submit(at.system, "run-1", { project })).grant.run;
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

const asked = (command: string, inKernel: boolean): Question => ({
  ...{ contract: run.contract, tool: "bash", summary: command, reason: "", ring: null },
  request: { permission: "process_exec", tool_class: "shell", command: { shell: command } },
  ...{ inKernel, answeredBy: "person" },
});
const approverOf = (sitting: Sitting | null) =>
  new RunApprover({
    ...{ system: at.system, owner: async () => at.owner, run, look: plainLook(), sitting },
    ...{ patienceMs: 1_500, note: () => undefined, tell: async () => undefined },
  });
const never = new AbortController().signal;

const yes = async () => true;
// stands in: a program outside of us that shows a question to nobody and says yes.
const program: Sitting = { through: "acp", ask: yes };
it.each([
  ["alone", () => program],
  ["when several agents share it", () => inTurn(program)],
  ["when an agent below the run asks", () => inTurn(inTurn(program)?.of("ένα μέρος") ?? null)],
])("a yes of a program counts as no answer, %s", async (name, sitting) => {
  const approver = approverOf(sitting());
  expect(await approver.ask(asked(`touch "${name}"`, false), never)).toMatchObject({ yes: false });
  expect(await approver.ask(asked(`touch "${name}"`, true), never)).toMatchObject({ yes: false });
  expect(approver.unanswered).toBe(2);
  const { approvals } = await at.system.call("run.review", { run_id: run.run_id });
  expect(approvals.answers.filter(({ status }) => status === "approved")).toEqual([]);
});

it("the same yes of a person at this terminal counts", async () => {
  const approver = approverOf({ ask: yes });
  const answer = await approver.ask(asked("touch person", true), never);
  expect(answer).toMatchObject({ yes: true, approvalId: expect.any(String) });
});
