/** A person after a review (plan §6.2): their answer is the one that counts, and a yes that nobody has used is not asked for twice. */
import { existsSync } from "node:fs";
import type { RunGrant } from "@harness/runtime";
import type { ActionRequest, Question } from "@harness/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { lookOf } from "../src/show/look.ts";
import { RunApprover } from "../src/work/approver.ts";
import { Workshop } from "./support/workshop.ts";

const signal = new AbortController().signal;
let shop: Workshop;
let run: RunGrant["run"];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  const { exit, err } = await shop.cli(["flags", "set", "trust.auto_review", "on"]);
  if (exit !== 0) throw new Error(err);
  const project = { project_id: "demo", root: shop.root, display_name: "demo" };
  const { grant } = await submit(shop.at.system, "run-person", {
    ...{ mode: "accept_edits", editable_scope: ["."], project, tool_classes: ["shell"] },
    base_revision: shop.git("rev-parse", "HEAD").trim(),
  });
  run = grant.run;
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const shell = (command: string): ActionRequest => ({
  ...{ permission: "process_exec", tool_class: "shell", command: { shell: command } },
});
const about = (command: string): Question => ({
  ...{ contract: run.contract, tool: "bash", summary: command, request: shell(command) },
  ...{ reason: "no rule knows it", answeredBy: "review", ring: null, inKernel: true },
});

/** Somebody who sits here and says this to every question. */
function sitting(yes: boolean) {
  const { system, owner } = shop.at;
  const seen: string[] = [];
  const approver = new RunApprover({
    ...{ system, owner: async () => owner, run, note: () => undefined, patienceMs: 0 },
    look: lookOf({ stdout: {}, env: {} } as Parameters<typeof lookOf>[0], true),
    tell: async () => undefined,
    sitting: {
      ask: async (_text, _signal, { question }) => {
        seen.push(question.summary);
        return yes;
      },
    },
  });
  return { approver, seen };
}

async function byReview(command: string): Promise<string> {
  const { run_id, lease_epoch } = run;
  const yes = { files: [], model: "m/reviewer", reason: "ordinary" };
  const request = shell(command);
  const given = await shop.at.system.call("trust.review_allow", {
    ...{ run_id, lease_epoch, request },
    ...yes,
  });
  return given.approval_id;
}

const start = (command: string, approval_id: string) => {
  const { run_id, lease_epoch } = run;
  const request = shell(command);
  return shop.at.system.call("trust.run_sandboxed", { run_id, lease_epoch, request, approval_id });
};
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "nothing",
    (error: { code?: string }) => error.code,
  );

describe("a person who is asked after a review", () => {
  it("answers although several answers of the review were never used", async () => {
    const old = await byReview("mkdir α");
    await byReview("mkdir b");
    await byReview("mkdir c");
    const { approver, seen } = sitting(true);
    const answer = await approver.ask(about("mkdir α"), signal);
    expect([answer.yes, seen]).toEqual([true, ["mkdir α"]]);
    if (!answer.yes || answer.approvalId === undefined) throw new Error("no approval");
    expect(answer.approvalId).not.toBe(old);
    expect(await refusal(start("mkdir α", old))).toBe("ERR_APPROVAL_EXPIRED");
    expect((await start("mkdir α", answer.approvalId)).code).toBe(0);
    expect(existsSync(shop.inProject("α"))).toBe(true);
  });

  it("is not asked again while their yes to exactly this was not used", async () => {
    const { approver, seen } = sitting(true);
    const first = await approver.ask(about("mkdir d"), signal);
    // The worker was killed before it could use it, and the next one asks the same.
    const other = sitting(false);
    expect(await other.approver.ask(about("mkdir d"), signal)).toEqual(first);
    expect([seen, other.seen]).toEqual([["mkdir d"], []]);
  });

  it("says no, and no review of this run says yes to it later", async () => {
    const { approver } = sitting(false);
    const answer = await approver.ask(about("mkdir e"), signal);
    expect(answer).toEqual({ yes: false, reason: "the person said no" });
    expect(await refusal(byReview("mkdir e"))).toBe("ERR_APPROVAL_REQUIRED");
  });
});
