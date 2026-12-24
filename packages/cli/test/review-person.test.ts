/**
 * A person after a review (plan §6.2): their answer is the one that counts, and a yes that nobody has used is not asked for twice. The program,
 * its kernel, the commands and the end of a killed program are real. The person types at the terminal.
 */
import { existsSync } from "node:fs";
import type { ReplayServer } from "@harness/testkit";
import type { ActionRequest } from "@harness/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cassetteOf, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { flat, runsIn } from "./support/team.ts";
import type { Said } from "./support/terminal.ts";
import { Thinking, twoModels } from "./support/two-models.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  const { exit, err } = await shop.cli(["flags", "set", "trust.auto_review", "on"]);
  if (exit !== 0) throw new Error(err);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const EDITS = ["--mode", "accept-edits", "--check", "true"];
const QUESTION = "Allow this once?";
const REVIEWER = { routing: { reviewer: "large/replay-model" } };
const done = (after_ms = 0) => says(text("Έτοιμο.", after_ms));
const leaves = (after_ms = 0) => says(text('{"decision":"ask","reason":"δεν ξέρω"}', after_ms));
const isMade = (name: string) => existsSync(shop.inProject(name));
const questions = ({ screen }: Said): number => screen.split(QUESTION).length - 1;
const run = (answer: string) =>
  shop.cli(["run", "Φτιάξε το", ...EDITS], { isTerminal: true, replies: [[QUESTION, answer]] });

/** The task that works now, for a second program that asks the kernel about the same commands. */
async function other() {
  const { system } = shop.at;
  const run_id = (await runsIn(shop)).findLast((one) => one.parent_run_id === null)?.run_id ?? "";
  const { lease_epoch } = await system.call("run.get", { run_id });
  const shell = (command: string): ActionRequest => ({
    ...{ permission: "process_exec", tool_class: "shell", command: { shell: command } },
  });
  const about = (command: string) => ({
    ...{ run_id, lease_epoch, wall_ms: 120_000, request: shell(command) },
  });
  return {
    byReview: async (command: string): Promise<string> => {
      const yes = { files: [], model: "m/reviewer", reason: "ordinary" };
      return (await system.call("trust.review_allow", { ...about(command), ...yes })).approval_id;
    },
    start: (command: string, approval_id: string) =>
      system.call("trust.run_sandboxed", { ...about(command), approval_id }),
    answers: async () => (await system.call("run.review", { run_id })).approvals.answers,
  };
}
/** The model has got so many questions. A busy computer takes its time. */
const isAsked = (model: ReplayServer, times: number) =>
  expect.poll(() => model.player.requests.length, { interval: 10 }).toBe(times);
/** A turn with a time waits until the test lets it go on, so that the test can ask the kernel as another program. */
const WAITS = 1;
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "nothing",
    (error: { code?: string }) => error.code,
  );

describe("a person who is asked after a review", () => {
  it("answers although several answers of the review were never used", async () => {
    const thinking = new Thinking();
    const { small, large } = await twoModels(
      shop,
      [bash("mkdir α"), done(WAITS)],
      [leaves(WAITS)],
      { ...REVIEWER, takesTime: thinking },
    );
    const running = run("y");
    await isAsked(large, 1);
    const { byReview, start, answers } = await other();
    const old = await byReview("mkdir α");
    await byReview("mkdir b");
    await byReview("mkdir c");
    thinking.goOn();
    await isAsked(small, 2);
    expect(await refusal(start("mkdir α", old))).toBe("ERR_APPROVAL_EXPIRED");
    thinking.goOn();
    const ran = await running;
    expect([ran.exit, questions(ran), isMade("α")], flat(ran)).toEqual([0, 1, true]);
    const [used, ...more] = (await answers()).filter((one) => typeof one.used_at === "string");
    expect(used?.approval_id).not.toBe(old);
    expect([used?.answered_by?.kind, more]).toEqual(["owner", []]);
  });

  it("is not asked again while their yes to exactly this was not used", async () => {
    // The program is killed while it waits, so the yes comes for nobody.
    const { small, large } = await twoModels(shop, [bash("mkdir d")], [leaves()], REVIEWER);
    await cutOff(shop, "Φτιάξε το", undefined, EDITS);
    const code = await shop.questionCode();
    const yes = await shop.cli(["approve", code], {
      ...{ isTerminal: true, replies: [[QUESTION, "y"]] },
    });
    expect([yes.exit, isMade("d")], flat(yes)).toEqual([0, false]);
    await small.goOn(cassetteOf([bash("mkdir d"), done()]));
    await large.goOn(cassetteOf([leaves()]));
    const ran = await shop.cli(["resume", "last"], {
      ...{ isTerminal: true, replies: [[QUESTION, "n"]] },
    });
    expect([ran.exit, questions(ran), isMade("d")], flat(ran)).toEqual([0, 0, true]);
    expect(await (await other()).answers()).toMatchObject([{ answered_by: { kind: "owner" } }]);
  });

  it("says no, and no review says yes to anything of this task later", async () => {
    const worker = [bash("mkdir e"), done(WAITS)];
    const thinking = new Thinking();
    const { small } = await twoModels(shop, worker, [leaves()], {
      ...REVIEWER,
      takesTime: thinking,
    });
    const running = run("n");
    await isAsked(small, 2);
    const heard = small.player.requests[1]?.request.messages.map((one) => one.text).join("\n");
    expect(heard).toContain("the person said no");
    const { byReview } = await other();
    expect(await refusal(byReview("mkdir e"))).toBe("ERR_APPROVAL_REQUIRED");
    expect(await refusal(byReview("mkdir f"))).toBe("ERR_APPROVAL_REQUIRED");
    thinking.goOn();
    const ran = await running;
    expect([ran.exit, isMade("e")], flat(ran)).toEqual([0, false]);
  });
});
