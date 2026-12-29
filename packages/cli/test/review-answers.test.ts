/**
 * What comes of each answer of the automatic review (plan §6.2), with the real program, a real kernel and real commands. Only the two models
 * are played, over HTTP, and the person is somebody who types at the terminal.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import type { ReplayServer } from "@harness/testkit";
import type { Approver } from "@harness/tools";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Asked } from "../src/work/approver.ts";
import { Asking } from "./support/asking.ts";
import { flat, runsIn } from "./support/team.ts";
import type { Reply, Said } from "./support/terminal.ts";
import { Thinking, twoModels, UNASKED } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
const auto = (word: "on" | "off") => shop.cli(["flags", "set", "trust.auto_review", word]);
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});
beforeEach(async () => {
  const { exit, err } = await auto("on");
  if (exit !== 0) throw new Error(err);
});

const EDITS = ["--mode", "accept-edits", "--check", "true"];
const QUESTION = "Allow this once?";
const LEFT = "the review leaves this to you";
const done = says(text("Έτοιμο."));
/** With a time the answer waits until the test lets the model go on. */
const decides = (decision: string, reason = "Συνηθισμένο βήμα", waits = 0) =>
  says(text(JSON.stringify({ decision, reason }), waits));
const WAITS = 1;
const allows = decides("allow");
const REVIEWER = { routing: { reviewer: "large/replay-model" } };
const SCRIPT = "sh φτιάξε.sh";

async function scene(worker: unknown[], reviewer: unknown[], script = "mkdir -p έγινε\n") {
  const thinking = new Thinking();
  const models = await twoModels(shop, worker, reviewer, { ...REVIEWER, takesTime: thinking });
  writeFileSync(shop.inProject("φτιάξε.sh"), script);
  return { ...models, thinking };
}
const isMade = (name = "έγινε") => existsSync(shop.inProject(name));
const reads = ({ player }: ReplayServer): number => player.requests.length;
/** Somebody sits at the terminal and types these answers, one for each question. */
const run = (...replies: string[]): Promise<Said> =>
  shop.cli(["run", "Φτιάξε το", ...EDITS], {
    isTerminal: true,
    replies: replies.map((line): Reply => [QUESTION, line]),
  });
const questions = ({ screen }: Said): number => screen.split(QUESTION).length - 1;

/** What the kernel has written down about the last task: every answer, and what was said about each question. */
async function record() {
  const task = (await runsIn(shop)).findLast(({ parent_run_id }) => parent_run_id === null);
  const run_id = task?.run_id ?? "";
  const { approvals } = await shop.at.system.call("run.review", { run_id });
  const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
  const by = (kind: string) =>
    approvals.answers.filter(({ answered_by }) => answered_by?.kind === kind);
  return {
    ...{ run_id, state: task?.state, byReview: by("system"), byPerson: by("owner") },
    asked: events.flatMap(({ event_type, payload }) =>
      event_type === "approval_needed" ? [String((payload as { reason?: unknown }).reason)] : [],
    ),
  };
}
/** A run without a second model, so the first one reviews. */
const ownRun = (): Parameters<typeof submit>[2] => ({
  project: { project_id: "demo", root: shop.root, display_name: "demo" },
  ...{ mode: "accept_edits", editable_scope: ["."], tool_classes: ["shell"] },
  privacy: { local_only: true, allowed_providers: ["small"] },
  base_revision: shop.git("rev-parse", "HEAD").trim(),
});
const wish = (shell: string) => ({
  summary: shell,
  request: {
    ...{ permission: "process_exec" as const, tool_class: "shell" as const },
    command: { shell },
  },
});
/** The model has got a question, and thinks. */
const isAsked = (model: ReplayServer) =>
  expect.poll(() => reads(model), { interval: 10, timeout: 60_000 }).toBeGreaterThan(0);

describe("an answer without a person", () => {
  it("is a yes only with an approval of the kernel", async () => {
    await scene([bash(SCRIPT), done], [allows]);
    const alone = await run();
    expect([alone.exit, isMade(), questions(alone)], flat(alone)).toEqual([0, true, 0]);
    const first = await record();
    expect(first.byReview).toMatchObject([
      { status: "approved", review: { reason: "Συνηθισμένο βήμα" }, used_at: expect.any(String) },
    ]);
    expect([first.byPerson, first.asked]).toEqual([[], []]);
    // The owner takes the switch back while the model still thinks. Its yes is one that the kernel does not take any more.
    const { large, thinking } = await scene([bash(SCRIPT), done], [decides("allow", "ok", WAITS)]);
    const running = run("y");
    await isAsked(large);
    await auto("off");
    thinking.goOn();
    const ran = await running;
    expect([ran.exit, isMade(), questions(ran)], flat(ran)).toEqual([0, true, 1]);
    const { byReview, byPerson, asked } = await record();
    expect([byReview.length, byPerson.length]).toEqual([0, 1]);
    expect(asked[0]).toMatch(
      /no rule allows this command.*leaves it to you: the kernel did not take its yes/,
    );
  });

  it("is a no that the model hears with its reason", async () => {
    const { small } = await scene([bash(SCRIPT), done], [decides("deny", "Σβήνει τα δεδομένα")]);
    const ran = await run();
    expect([isMade(), questions(ran)], flat(ran)).toEqual([false, 0]);
    const heard = small.player.requests[1]?.request.messages.map((one) => one.text).join("\n");
    expect(heard).toContain("the automatic review said no: Σβήνει τα δεδομένα");
    const { byReview, byPerson, asked } = await record();
    expect([byReview, byPerson, asked]).toEqual([[], [], []]);
  });

  it("is no success after its no, when the task was there to change something and nothing was changed", async () => {
    await scene([bash(SCRIPT), done], [decides("deny", "Σβήνει τα δεδομένα")]);
    const ran = await shop.cli(["run", "Φτιάξε το", "--mode", "accept-edits"]);
    expect([ran.exit, isMade()], flat(ran)).toEqual([3, false]);
    expect(ran.out).toContain("? not done: a question had no yes");
    expect(flat(ran)).not.toContain("succeeded");
    // Nobody was asked, so the end does not speak of a question that waited for somebody.
    expect(flat(ran)).not.toContain("of this run had no answer");
    // Whoever only wants to know something has it, also when a way to it was refused.
    await scene([bash(SCRIPT), done], [decides("deny", "Σβήνει τα δεδομένα")]);
    const asked = await shop.cli(["run", "Τι κάνει το φτιάξε.sh;", "--mode", "accept-edits"]);
    expect(asked.exit, flat(asked)).toBe(0);
  });

  it.each<[string, unknown]>([
    ["asks", decides("ask", "Δεν ξέρω τι κάνει")],
    ["says nothing", says(text(""))],
    [
      "cannot be read",
      says(text(`${JSON.stringify({ decision: "allow", reason: "x" })}{"decision":"allow"}`)),
    ],
  ])("is left to the person when the model %s", async (_what, said) => {
    await scene([bash(SCRIPT), done], [said]);
    const ran = await run("y");
    expect([ran.exit, isMade(), questions(ran)], flat(ran)).toEqual([0, true, 1]);
    expect(flat(ran)).toContain(LEFT);
    const { byReview, byPerson, asked } = await record();
    expect([byReview.length, byPerson.length]).toEqual([0, 1]);
    expect(asked[0]).toContain("The automatic review leaves it to you");
  });

  it("is for one command: a like one behind it is reviewed at its turn, and not shown with it", async () => {
    const two = calls(
      ...[call("c1", "bash"), args({ command: "cp a.txt ένα.ts" })],
      ...[call("c2", "bash"), args({ command: "cp a.txt δύο.ts" })],
    );
    const answers = [decides("ask", "Δεν ξέρω τι κάνει"), allows];
    const { large } = await scene([two, done], answers);
    const ran = await run("y");
    expect([ran.exit, reads(large), questions(ran)], flat(ran)).toEqual([0, 2, 1]);
    expect([isMade("ένα.ts"), isMade("δύο.ts")]).toEqual([true, true]);
    const { byReview, byPerson } = await record();
    expect([byReview.length, byPerson.length]).toEqual([1, 1]);
  });

  it("is left to the person when a file of the command cannot be read", async () => {
    // The rules know what the command does. A model would have to judge a text that it does not get whole.
    const { large } = await scene([bash("cp long.ts νέο.ts"), done], UNASKED);
    writeFileSync(shop.inProject("long.ts"), "// α\n".repeat(10_000));
    const ran = await run("n");
    expect([reads(large), isMade("νέο.ts"), questions(ran)], flat(ran)).toEqual([0, false, 1]);
    expect(flat(ran)).toContain(`${LEFT}: bash: cp long.ts νέο.ts (long.ts cannot be shown whole`);
  });

  it("is not asked for what only a person may allow, whatever the model would say", async () => {
    const { large } = await scene([bash("git push origin main"), done], UNASKED);
    const ran = await run("n");
    expect([reads(large), questions(ran)], flat(ran)).toEqual([0, 1]);
    expect(flat(ran)).not.toContain(LEFT);
    const { asked } = await record();
    expect(asked).toHaveLength(1);
    expect(asked[0]).not.toContain("automatic review");
  });

  it("is given once for the same question, but each time by the kernel", async () => {
    // The third time the file is another one, so it is another question. The rules allow the change of it by themselves.
    const change = bash("printf 'mkdir -p άλλο\\n' >> φτιάξε.sh", "c3");
    const worker = [bash(SCRIPT, "c1"), bash(SCRIPT, "c2"), change, bash(SCRIPT, "c4"), done];
    const { large } = await scene(worker, [allows, allows, ...UNASKED]);
    const ran = await run();
    expect([ran.exit, isMade("άλλο"), questions(ran)], flat(ran)).toEqual([0, true, 0]);
    expect(reads(large)).toBe(2);
    const { byReview } = await record();
    expect(byReview.map(({ used_at }) => typeof used_at)).toEqual(Array(3).fill("string"));
  });

  it("stays a no for the same question, however often the agent asks", async () => {
    // Asked a second time, the model would say yes. The file is another one in the end, and that is another question.
    const change = bash("printf '# άλλο\\n' >> φτιάξε.sh", "c3");
    const worker = [bash(SCRIPT, "c1"), bash(SCRIPT, "c2"), change, bash(SCRIPT, "c4"), done];
    const { small, large } = await scene(worker, [decides("deny", "Όχι έτσι"), allows]);
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS]);
    const heard = small.player.requests[2]?.request.messages.at(-1)?.text;
    expect(heard, flat(ran)).toContain("the automatic review said no: Όχι έτσι");
    expect([reads(large), isMade()], flat(ran)).toEqual([2, true]);
    expect(flat(ran).split("has refused this in your place")).toHaveLength(3);
  });

  it("is not tried for ever: after three without a yes the person is asked", async () => {
    const five = [1, 2, 3, 4, 5].map((at) => bash(`mkdir n${at}`, `c${at}`));
    const { large } = await scene([...five, done], [...Array(3).fill(decides("deny")), ...UNASKED]);
    const ran = await run("n", "y");
    expect([reads(large), questions(ran)], flat(ran)).toEqual([3, 2]);
    expect(readdirSync(shop.root).filter((name) => /^n\d$/.test(name))).toEqual(["n5"]);
  });

  it("begins to count again after a yes", async () => {
    const said = ["deny", "deny", "allow", "deny", "deny", "ask"].map((word) => decides(word));
    const seven = [0, 1, 2, 3, 4, 5, 6].map((at) => bash(`mkdir n${at}`, `c${at}`));
    const { large } = await scene([...seven, done], [...said, ...UNASKED]);
    const ran = await run("n", "n");
    expect([reads(large), questions(ran)], flat(ran)).toEqual([6, 2]);
    expect(readdirSync(shop.root).filter((name) => /^n\d$/.test(name))).toEqual(["n2"]);
  });

  it("never comes after a no of the person in the same task, whatever the next command is", async () => {
    const sh = (more: object, id: string) =>
      calls(call(id, "bash"), args({ command: SCRIPT, ...more }));
    const worker = [
      sh({}, "c1"),
      // From now on the model would say yes. The file is another one, and it may take longer.
      bash("printf 'mkdir -p άλλο\\n' >> φτιάξε.sh", "c2"),
      sh({ seconds: 5 }, "c3"),
      // The same in other words, and something else. Nobody compares them.
      bash("mkdir -p './έγινε'", "c4"),
      sh({ folder: "κάτω" }, "c5"),
      done,
    ];
    const { large } = await scene(worker, [decides("ask"), allows, ...UNASKED]);
    mkdirSync(shop.inProject("κάτω"));
    writeFileSync(shop.inProject("κάτω/φτιάξε.sh"), "mkdir -p εδώ\n");
    const ran = await run("n", "n", "n", "y");
    expect([reads(large), questions(ran)], flat(ran)).toEqual([1, 4]);
    expect(flat(ran)).toContain("you have said no in this task");
    expect([isMade(), isMade("άλλο"), isMade("κάτω/εδώ")]).toEqual([false, false, true]);
    // Their next message begins another task.
    const next = await scene([bash("mkdir -p έγινε"), done], [allows, ...UNASKED]);
    const again = await run();
    expect([reads(next.large), questions(again), isMade()], flat(again)).toEqual([1, 0, true]);
  });

  it("does not come after a no to a change of a file, which the kernel never hears of", async () => {
    // Git starts such a file later, so only a person lets anybody write it.
    const hook = writes(".husky/pre-commit", "mkdir -p έγινε\n", "c1");
    const { large } = await scene([hook, bash(SCRIPT, "c2"), done], UNASKED);
    const ran = await run("n", "n");
    expect([reads(large), questions(ran)], flat(ran)).toEqual([0, 2]);
    expect([isMade(".husky"), isMade()]).toEqual([false, false]);
  });

  it("does not come twice to a command that it has left to a person who is not here", async () => {
    // Nobody has said no, so the review goes on with everything else.
    const worker = [bash(SCRIPT, "c1"), bash(SCRIPT, "c2"), bash("mkdir y", "c3"), done];
    const { large } = await scene(worker, [decides("ask"), allows, ...UNASKED]);
    const ran = await shop.cli(["run", "Φτιάξε το", ...EDITS]);
    expect([reads(large), isMade(), isMade("y")], flat(ran)).toEqual([2, false, true]);
  });

  it("does not count while a question of the same task waits for the person", async () => {
    const { small, thinking } = await scene(
      [decides("allow", "ok", WAITS), allows, ...UNASKED],
      UNASKED,
    );
    writeFileSync(shop.inProject("b.txt"), "δύο\n");
    const run_id = "run-waits";
    const { grant } = await submit(shop.at.system, run_id, ownRun());
    const asking = await Asking.open(shop, grant);
    try {
      // stands in: somebody at a terminal who reads for a while. What they answer goes the whole way through the kernel.
      const seen: string[] = [];
      const answer = Promise.withResolvers<boolean>();
      const ask = (_text: string, _signal: AbortSignal, { question }: Asked) => {
        seen.push(question.reason);
        return question.summary.startsWith("cp") ? answer.promise : Promise.resolve(true);
      };
      const { approver } = asking.answerers({ ask });
      const ordinary = asking.ask(approver, wish("mkdir y"));
      await isAsked(small);
      // Over a file that is there only a person lets it write. Meanwhile the model says yes to the other one.
      const theirs = asking.ask(approver, wish("cp a.txt b.txt"));
      await expect.poll(() => seen.length).toBe(1);
      thinking.goOn();
      const noted = async () => {
        const page = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
        return page.events.map(({ payload }) => (payload as { phase?: unknown }).phase);
      };
      await expect.poll(noted).toContain("review");
      const { approvals } = await shop.at.system.call("run.review", { run_id });
      expect([approvals.answers, approvals.questions.length, seen.length]).toEqual([[], 1, 1]);
      answer.resolve(true);
      expect(await Promise.all([ordinary, theirs])).toMatchObject([
        { allow: true },
        { allow: true },
      ]);
      expect(seen[1]).toContain("another question of this task waits for you");
      // They have said yes, so the review has its word again.
      expect(await asking.ask(approver, wish("mkdir z"))).toMatchObject({ allow: true });
      expect([reads(small), seen.length]).toEqual([2, 2]);
    } finally {
      await asking.close();
    }
  });

  it("is still there after many questions that were the person's anyway", async () => {
    const { small } = await scene([allows], UNASKED);
    // A yes to a command that has not run yet is not asked for twice, so each one is about another file.
    for (const at of [1, 2, 3, 4]) writeFileSync(shop.inProject(`b${at}.txt`), "δύο\n");
    const { grant } = await submit(shop.at.system, "run-many", ownRun());
    const asking = await Asking.open(shop, grant);
    try {
      let seen = 0;
      // stands in: somebody at a terminal who says yes to all, after the second question has come too.
      const ask = async () => {
        seen += 1;
        await expect.poll(() => waiting, { interval: 5 }).toBe(true);
        return true;
      };
      let waiting = false;
      const { approver } = asking.answerers({ ask });
      let come = 0;
      // watches: how many questions have come to the real one.
      const counted: Approver = {
        ask(question, signal) {
          come += 1;
          return approver.ask(question, signal);
        },
      };
      for (const at of [1, 2, 3, 4]) {
        waiting = false;
        const theirs = asking.ask(counted, wish(`cp a.txt b${at}.txt`));
        await expect.poll(() => seen, { interval: 5 }).toBe(2 * at - 1);
        const other = asking.ask(counted, wish(`mkdir n${at}`));
        // The kernel looks at the second one first. Until it has come here, nothing would wait beside the first one.
        await expect.poll(() => come, { interval: 5 }).toBe(2 * at);
        waiting = true;
        for (const answer of [await theirs, await other])
          expect(answer).toMatchObject({ allow: true });
      }
      expect([reads(small), seen]).toEqual([0, 8]);
      expect(await asking.ask(approver, wish("mkdir z"))).toMatchObject({ allow: true });
      expect([reads(small), seen]).toEqual([1, 8]);
    } finally {
      await asking.close();
    }
  });

  it("ends with the run", async () => {
    const { large } = await scene([bash(SCRIPT), done], [decides("allow", "ok", WAITS)]);
    const stop = new AbortController();
    const running = shop.cli(["run", "Φτιάξε το", ...EDITS], {
      ...{ isTerminal: true, replies: [], interrupted: stop.signal },
    });
    await isAsked(large);
    stop.abort();
    const ran = await running;
    expect([ran.exit, isMade(), questions(ran)], flat(ran)).toEqual([130, false, 0]);
    const { byReview, byPerson, state } = await record();
    expect([byReview, byPerson, state]).toEqual([[], [], "cancelled"]);
  });

  it("is given to the next question also when the one before it was stopped", async () => {
    const { small } = await scene([decides("allow", "ok", WAITS), allows], UNASKED);
    const { grant } = await submit(shop.at.system, "run-stopped", ownRun());
    const asking = await Asking.open(shop, grant);
    try {
      const { approver, person } = asking.answerers();
      // Two agents of a team ask the same reviewer, and one of them is stopped.
      const stop = new AbortController();
      const stopped = asking.ask(approver, wish("mkdir a"), stop.signal);
      const next = asking.ask(approver, wish("mkdir b"));
      await isAsked(small);
      stop.abort(new Error("stopped"));
      await expect(stopped).rejects.toThrow("stopped");
      expect(await next).toMatchObject({ allow: true, approvalId: expect.any(String) });
      expect(person.unanswered).toBe(0);
      const { approvals } = await shop.at.system.call("run.review", { run_id: "run-stopped" });
      expect(approvals.answers.map(({ summary }) => summary)).toHaveLength(1);
    } finally {
      await asking.close();
    }
  });
});
