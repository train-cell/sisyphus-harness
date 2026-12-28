/**
 * `run --plan-with PROVIDER/MODEL`: one model makes the plan, the person sees it, and the usual one carries it out (plan §7.6, §8.3). The command
 * line, the kernel and both agents are the real ones. stands in: the replay servers, for two real models, which would cost money.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { GREEK } from "./support/strangers.ts";
import { flat, runsIn } from "./support/team.ts";
import { down, many, twoModels, UNASKED } from "./support/two-models.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const PLANNER = "large/replay-model";
const PLAN = says(text("Σχέδιο: γράψε το νέο.txt."));
const DONE = says(text("Έγινε."));
const WORK = [writes("νέο.txt", "ένα\n"), DONE];
const TASK = "Φτιάξε ένα νέο αρχείο";
const heard = (server: ReplayServer, at: number): string =>
  (server.player.requests[at]?.request.messages ?? []).map((one) => one.text).join("\n");
const toolsOf = (server: ReplayServer, at: number): string[] =>
  (server.player.requests[at]?.request.tools ?? []).map(({ name }) => name);
const with_plan = (...more: string[]) => ["run", TASK, "--plan-with", PLANNER, ...more];
const EDITS = ["--mode", "accept-edits"];
/** The tasks of the newest conversation, the oldest first. */
const tasks = async () => {
  const runs = await runsIn(shop);
  const session = runs.at(-1)?.session_id;
  const own = runs.filter((run) => run.session_id === session && run.parent_run_id === null);
  return Promise.all(own.map(async ({ run_id }) => shop.at.system.call("run.get", { run_id })));
};

describe("run --plan-with", () => {
  it("lets one model plan and change nothing, shows the plan, asks, and gives it to the usual model", async () => {
    const { small, large } = await twoModels(shop, WORK, [PLAN]);
    const ran = await shop.cli(with_plan(...EDITS), {
      isTerminal: true,
      replies: [["carry it out", "y"]],
    });
    expect(ran.exit, flat(ran)).toBe(0);
    expect([large.player.requests.length, small.player.requests.length]).toEqual([1, 2]);
    expect(toolsOf(large, 0)).not.toContain("write");
    // The plan stands before the question.
    const seen = flat(ran);
    expect(seen).toContain("Σχέδιο: γράψε το νέο.txt.");
    expect(heard(small, 0)).toContain("Σχέδιο: γράψε το νέο.txt.");
    expect(heard(small, 0)).toContain(
      "Εκτέλεσε το σχέδιο που είναι παραπάνω. Το είδα και συμφωνώ.",
    );
    expect(heard(small, 0)).toContain(`> ${TASK}`);
    expect(readFileSync(shop.inProject("νέο.txt"), "utf8")).toBe("ένα\n");

    const [plan, work] = await tasks();
    expect([plan?.contract.mode, work?.contract.mode]).toEqual(["plan", "accept_edits"]);
    expect(plan?.contract.editable_scope).toEqual([]);
    const { model_profile } = await shop.at.system.call("ledger.session_get", {
      session_id: work?.session_id ?? "",
    });
    expect(model_profile).toBe("small/replay-model");
  });

  it("carries nothing out after a no, and the plan stays for later", async () => {
    const { small, large } = await twoModels(shop, WORK, [PLAN]);
    const ran = await shop.cli(with_plan(...EDITS), {
      ...{ isTerminal: true, env: { ...shop.env, ...GREEK } },
      replies: [["Να το εκτελέσει", "όχι"]],
    });
    expect(ran.exit).toBe(3);
    expect([large.player.requests.length, small.player.requests.length]).toEqual([1, 0]);
    expect(existsSync(shop.inProject("νέο.txt"))).toBe(false);
    const session = /--session (\S+) --mode accept-edits/u.exec(flat(ran))?.[1] ?? "";
    expect(flat(ran)).toContain("Το σχέδιο μένει στη συνομιλία");
    // The command that it names works, with the usual model.
    const later = await shop.cli(["run", "--session", session, ...EDITS, "Τώρα κάνε το"]);
    expect(later.exit, flat(later)).toBe(0);
    expect(small.player.requests).toHaveLength(2);
    expect(heard(small, 0)).toContain("Σχέδιο: γράψε το νέο.txt.");
  });

  it("begins nothing where nobody can see the plan, and with --yes gives a program one value", async () => {
    const { small, large } = await twoModels(shop, WORK, [PLAN]);
    const nobody = await shop.cli(with_plan(...EDITS));
    expect([nobody.exit, large.player.requests.length]).toEqual([3, 0]);
    expect(flat(nobody)).toContain("--yes");
    const ran = await shop.cli(with_plan(...EDITS, "--yes", "--json"));
    expect(ran.exit, flat(ran)).toBe(0);
    const [plan, work] = await tasks();
    expect(ran.json()).toMatchObject({
      run_id: work?.run_id,
      answer: "Έγινε.",
      plan: { run_id: plan?.run_id, model: PLANNER, answer: "Σχέδιο: γράψε το νέο.txt." },
    });
    expect(small.player.requests).toHaveLength(2);
    // Nobody has read it, so nobody says that they have.
    expect(heard(small, 0)).not.toContain("Το είδα");
    expect(heard(small, 0)).toContain("Δεν το έχω διαβάσει");
  });

  it("counts both in one budget, and says so when the plan has used it up", async () => {
    const { small } = await twoModels(shop, WORK, [PLAN]);
    const ran = await shop.cli(with_plan(...EDITS, "--yes", "--max-turns", "5"));
    expect(ran.exit, flat(ran)).toBe(0);
    const [plan, work] = await tasks();
    expect([plan?.contract.caps.max_turns, work?.contract.caps.max_turns]).toEqual([5, 4]);
    const [first = 0, second = 0] = [plan, work].map((one) => one?.contract.caps.max_tokens ?? 0);
    expect(second).toBeLessThan(first);
    expect(work?.contract.caps.max_wall_ms ?? 0).toBeLessThanOrEqual(
      plan?.contract.caps.max_wall_ms ?? 0,
    );

    const { small: idle } = await twoModels(shop, WORK, [PLAN]);
    const gone = await shop.cli(with_plan(...EDITS, "--yes", "--max-turns", "1"));
    expect([gone.exit, idle.player.requests.length]).toEqual([5, 0]);
    expect(flat(gone)).toContain("has used up the limits");
    expect(small.player.requests).toHaveLength(2);
  });

  it("gives no right: without --mode the work has the one of the conversation, or asks about each change", async () => {
    const { small } = await twoModels(shop, [DONE, DONE, DONE], [PLAN, PLAN]);
    const fresh = await shop.cli(with_plan("--yes"));
    expect(fresh.exit, flat(fresh)).toBe(0);
    expect((await tasks()).map(({ contract }) => contract.mode)).toEqual(["plan", "ask"]);

    expect((await shop.cli(["run", "Κάτι άλλο", ...EDITS, "--scope", "src"])).exit).toBe(0);
    const next = await shop.cli(["run", "-c", "Και μετά αυτό", "--plan-with", PLANNER, "--yes"]);
    expect(next.exit, flat(next)).toBe(0);
    const all = (await tasks()).map(({ contract }) => [contract.mode, contract.editable_scope]);
    expect(all).toEqual([
      ["accept_edits", ["src"]],
      ["plan", []],
      ["accept_edits", ["src"]],
    ]);
    expect(small.player.requests).toHaveLength(3);
  });

  it("takes words of the task that forbid a change for the task, and not for a new order", async () => {
    const { small } = await twoModels(shop, WORK, [PLAN]);
    // With this switch words of a follow-up can take a right away. These are the first words of a task, quoted for whoever carries the plan out.
    const switched = (value: "on" | "off") =>
      shop.cli(["flags", "set", "context.follow_up_rules", value]);
    expect((await switched("on")).exit).toBe(0);
    const words = "Μην αλλάξεις τίποτα. Γράψε μόνο το νέο.txt, @a.txt";
    const ran = await shop.cli(["run", words, "--plan-with", PLANNER, "--yes", ...EDITS]);
    expect((await switched("off")).exit).toBe(0);
    expect(ran.exit, flat(ran)).toBe(0);
    expect((await tasks()).at(-1)?.contract.mode).toBe("accept_edits");
    // The file went along with the plan, so it is in the conversation once.
    expect(heard(small, 0).split("Attached by the person").length - 1).toBe(1);
  });

  it("carries nothing out when there is no plan, and refuses what does not go with it before anything costs", async () => {
    const { small, large } = await twoModels(shop, UNASKED, many(down(400), 4));
    const failed = await shop.cli(with_plan(...EDITS, "--yes"));
    expect(failed.exit).not.toBe(0);
    expect(small.player.requests).toHaveLength(0);
    const asked = large.player.requests.length;
    for (const [more, why] of [
      [["--mode", "plan"], "--mode says what the work may do"],
      [["--plan-first"], "neither with a way for several agents"],
      [["--all-off"], "--all-off"],
      [["--detach"], "--detach"],
      [["--model", "nobody/x"], "nobody"],
      [["--mode", "gladly"], "--mode is"],
    ] as const) {
      const said = await shop.cli(with_plan("--yes", ...more));
      expect([said.exit, flat(said)], more.join(" ")).toEqual([2, expect.stringContaining(why)]);
    }
    const wrong = await shop.cli(["run", TASK, "--plan-with", "nobody/x", "--yes"]);
    expect(wrong.exit).toBe(2);
    const alone = await shop.cli(["run", TASK, "--yes"]);
    expect([alone.exit, flat(alone)]).toEqual([2, expect.stringContaining("--plan-with")]);
    // Whoever does the work is missing: that is said before the plan costs something.
    const path = join(shop.at.home, "config/models.json");
    shop.models({ ...JSON.parse(readFileSync(path, "utf8")), default: null, routing: null });
    const nobody = await shop.cli(with_plan("--yes"));
    expect([nobody.exit, flat(nobody)]).toEqual([2, expect.stringContaining("no model is chosen")]);
    expect([large.player.requests.length, small.player.requests.length]).toEqual([asked, 0]);
    expect(existsSync(join(shop.root, "νέο.txt"))).toBe(false);
  });
});
