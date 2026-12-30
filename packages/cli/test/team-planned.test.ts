/** A strong model plans and reviews, and the model of the task does the work (plan §8.3), with the real program and a real kernel. */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saidIn } from "../../runtime/test/support/kernel-run.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat, runsIn, switchOff, switchOn } from "./support/team.ts";
import { down, many, twoModels, UNASKED } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "planned");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const use = {
  usage: { dialect: "openai", prompt_tokens: 1_000, completion_tokens: 10, cached_tokens: 0 },
};
const done = (words: string) => ({ ...says(text(words)), ...use });
/** On another computer. Its key is missing, so nothing is ever asked there. */
const FAR = {
  ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
  models: [
    {
      id: "big",
      price: {
        ...{ input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 },
        as_of: "2026-12-01",
      },
    },
  ],
};
const GOAL = "Γράψε σωστό στο α.txt";
const RUN = ["run", GOAL, "--mode", "accept-edits", "--plan-first"];
const CHECK = ["--check", "grep -q σωστό α.txt"];
const GOOD = done('Το διάβασα.\n{"verdict": "good", "findings": []}');
const heard = (server: ReplayServer, at: number): string =>
  (server.player.requests[at]?.request.messages ?? []).map((message) => message.text).join("\n");
const read = (name: string) => readFileSync(shop.inProject(name), "utf8");

describe("a planner and an executor", () => {
  it("each do their part, with their own model, and the checks decide", async () => {
    const { small, large } = await twoModels(
      shop,
      [{ ...writes("α.txt", "σωστό\n"), ...use }, done("Έγραψα τη λέξη.")],
      [done("Γράψε στο α.txt τη λέξη."), GOOD],
    );
    const ran = await shop.cli([...RUN, ...CHECK]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([2, 2]);
    expect(read("α.txt")).toBe("σωστό\n");
    expect(flat(ran)).toContain(
      "large/replay-model plans and reviews, and small/replay-model does the work",
    );
    expect(flat(ran)).toContain("Έγραψα τη λέξη.");
    expect(heard(small, 0)).toContain("> Γράψε στο α.txt τη λέξη.");
    // Whoever plans may change nothing, so it does not even see the tools for that.
    const tools = large.player.requests[0]?.request.tools?.map(({ name }) => name) ?? [];
    expect(tools).toContain("read");
    for (const name of ["edit", "write"]) expect(tools).not.toContain(name);
  });

  it("leave the words of the person as theirs, and nothing else", async () => {
    const { system } = shop.at;
    const byPerson = (await runsIn(shop)).map(async ({ run_id, session_id }) => {
      const { project_id } = (await system.call("run.get", { run_id })).contract.project;
      return saidIn(system, { session_id, project_id }, "user");
    });
    // The one who does the work does it in the conversation of the task, and whoever plans has one of its own.
    expect(await Promise.all(byPerson)).toEqual([[GOAL], [], [GOAL], []]);
  });

  it("have one task in the lists and one sum, which counts nothing twice", async () => {
    const [lead, ...agents] = await runsIn(shop);
    expect(agents.map(({ parent_run_id }) => parent_run_id)).toEqual(many(lead?.run_id, 3));
    const told = flat(await shop.cli(["inspect", "last"]));
    expect(told).toContain(`run ${lead?.run_id}`);
    expect(told).toMatch(/Agents ✓ plan run \S+ ✓ work run \S+ ✓ review run \S+/);
    const { report } = JSON.parse((await shop.cli(["costs", "--json"])).out);
    // The first two requests of each model.
    expect(report.all.inputFresh.sum).toBe(4_000);
  });

  it("know what was said before, when the conversation goes on, and the person works with one agent again", async () => {
    const { small, large } = await twoModels(
      shop,
      [done("Είμαι έτοιμος."), done("Δεν άλλαξα τίποτα."), done("Κι εγώ θυμάμαι.")],
      [done("Μην αλλάξεις τίποτα."), GOOD],
    );
    const first = await shop.cli(["run", "Θυμήσου τη λέξη θάλασσα", "--single"]);
    expect(first.exit, flat(first)).toBe(0);
    const second = await shop.cli(["run", "Ποια λέξη;", "--continue", "--plan-first"]);
    expect(second.exit, flat(second)).toBe(0);
    expect(heard(large, 0)).toContain("Θυμήσου τη λέξη θάλασσα");
    expect(heard(small, 1)).toContain("Θυμήσου τη λέξη θάλασσα");
    const third = await shop.cli(["run", "Και τώρα;", "--continue", "--single"]);
    expect(third.exit, flat(third)).toBe(0);
    expect(heard(small, 2)).toContain("Δεν άλλαξα τίποτα.");
    const { sessions } = await shop.at.system.call("ledger.session_list", { limit: 500 });
    // The conversation of a planner is no conversation of the person.
    expect(sessions).toHaveLength(2);
  });

  it("judge what the task has changed, and not what an earlier task of the conversation has left there", async () => {
    const { large } = await twoModels(
      shop,
      [
        ...[writes("πριν.txt", "παλιό\n"), done("Το έγραψα.")],
        ...[writes("α.txt", "σωστό\n", "c2"), done("Έγραψα τη λέξη.")],
      ],
      [done("Γράψε στο α.txt τη λέξη."), GOOD],
    );
    const first = await shop.cli(["run", "Γράψε κάτι", "--mode", "accept-edits", "--single"]);
    expect(first.exit, flat(first)).toBe(0);
    const second = await shop.cli(["run", GOAL, "--continue", "--plan-first"]);
    expect(second.exit, flat(second)).toBe(0);
    const [, changed = ""] =
      /Changed files:(.*?)The checks of the task/su.exec(heard(large, 1)) ?? [];
    expect(changed).toContain("α.txt");
    expect(changed).not.toContain("πριν.txt");
  });

  it("are called undone when nobody answered the one who does the work, and nothing was changed", async () => {
    await twoModels(
      shop,
      [{ ...bash("touch α.txt"), ...use }, done("Έτοιμο!")],
      [done("Φτιάξε το α.txt."), GOOD],
    );
    const ran = await shop.cli(["run", GOAL, "--mode", "ask", "--plan-first"]);
    expect(ran.exit, flat(ran)).toBe(3);
    expect(ran.out).toContain("? not done: a question had no yes");
    expect(ran.out).not.toContain("succeeded");
  });
});

describe("a review that finds something", () => {
  const FOUND = done('Κοίταξα.\n{"verdict": "repair", "findings": ["α.txt:1 η λέξη θέλει τόνο"]}');

  it("leads to one repair, and not to a talk without an end", async () => {
    const { small, large } = await twoModels(
      shop,
      [
        { ...writes("α.txt", "σωστο\n"), ...use },
        done("Έγραψα τη λέξη."),
        { ...bash("printf 'σωστό\\n' > α.txt", "c2"), ...use },
        done("Έβαλα τον τόνο."),
      ],
      [done("Γράψε τη λέξη."), FOUND],
    );
    const ran = await shop.cli([...RUN, ...CHECK]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([4, 2]);
    expect(heard(large, 1)).toContain("exit 1");
    expect(heard(small, 2)).toContain("- α.txt:1 η λέξη θέλει τόνο");
    expect(read("α.txt")).toBe("σωστό\n");
    expect(flat(ran)).toContain("Έβαλα τον τόνο.");
  });

  it("does not make a success of a failed check", async () => {
    await twoModels(
      shop,
      [{ ...writes("α.txt", "λάθος\n"), ...use }, done("Έτοιμο."), done("Είναι καλό έτσι.")],
      [done("Γράψε τη λέξη."), GOOD],
    );
    const ran = await shop.cli([...RUN, ...CHECK]);
    expect(ran.exit, flat(ran)).toBe(1);
    expect(flat(ran)).toContain("failed: check failed");
  });
});

describe("a planner that is not there", () => {
  it("stops nobody: the work begins without a plan, and the person hears it", async () => {
    const { small, large } = await twoModels(
      shop,
      [{ ...writes("α.txt", "σωστό\n"), ...use }, done("Έγραψα.")],
      many(down(), 8),
    );
    const ran = await shop.cli([...RUN, ...CHECK]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("there is no plan, so the work begins without one");
    expect(small.player.requests).toHaveLength(2);
    expect(large.player.requests.length).toBeGreaterThan(1);
    expect(heard(small, 0)).not.toContain("made this plan");
  });
});

describe("who plans", () => {
  it("is the one that the person names, else the one of the owner", async () => {
    const two = await twoModels(
      shop,
      [done("Σχέδιο."), done("Καμία αλλαγή."), GOOD, done("Σχέδιο."), done("Καμία."), GOOD],
      UNASKED,
      { routing: { planner: "small/replay-model" } },
    );
    const owner = await shop.cli(["run", "Δες το", "--mode", "accept-edits", "--plan-first"]);
    expect(owner.exit, flat(owner)).toBe(0);
    const named = [...["--plan-first", "--planner", "small/replay-model"]];
    const person = await shop.cli(["run", "Δες το", "--mode", "accept-edits", ...named]);
    expect(person.exit, flat(person)).toBe(0);
    expect(two.large.player.requests).toHaveLength(0);
  });

  it("is never a model far away for work that stays on this computer", async () => {
    const { small } = await twoModels(shop, UNASKED, UNASKED);
    const file = JSON.parse(readFileSync(`${shop.at.home}/config/models.json`, "utf8"));
    file.providers.push(FAR);
    shop.models(file);
    const words = ["--plan-first", "--local-only", "--planner", "far/big"];
    const ran = await shop.cli(["run", "Δες το", "--mode", "accept-edits", ...words]);
    expect([ran.exit, small.player.requests.length]).toEqual([2, 0]);
    expect(flat(ran)).toContain("far/big is not on this computer, and this work stays here");
  });

  it("is none for a later message either, also when that names another model of this computer", async () => {
    const touch = bash("touch γ.txt");
    const { small, large } = await twoModels(
      shop,
      [done("Ναι.")],
      [
        done("Σχέδιο."),
        done("Έγινε."),
        GOOD,
        touch,
        done("Έγινε."),
        done("Σχέδιο 2."),
        done("Ναι."),
        GOOD,
      ],
    );
    const file = JSON.parse(readFileSync(`${shop.at.home}/config/models.json`, "utf8"));
    file.providers.push(FAR);
    file.routing = { ...file.routing, local_only: false, planner: "far/big" };
    shop.models(file);
    const why = "far/big does not plan this, because the work stays on this computer";
    const first = await shop.cli([
      "run",
      "Δες το",
      "-m",
      "accept-edits",
      "--single",
      "--local-only",
    ]);
    expect([first.exit, small.player.requests.length]).toEqual([0, 1]);
    const other = ["--continue", "--model", "large/replay-model", "--plan-first"];
    const next = await shop.cli(["run", "Φτιάξε το", "-m", "accept-edits", ...other]);
    expect(next.exit, flat(next)).toBe(0);
    expect(flat(next)).toContain(why);
    expect(large.player.requests).toHaveLength(3);

    // The same for a message that waited at the desk, where the person has chosen that model.
    await switchOff(shop, "planned");
    const at = new Opened(shop, { model: "large/replay-model" });
    try {
      await at.desk.open(
        (await runsIn(shop)).findLast((one) => one.parent_run_id === null)?.session_id,
      );
      const task = at.desk.submit("Φτιάξε το γ.txt");
      await at.asks();
      await at.desk.queue("Μετά δες το");
      await switchOn(shop, "planned");
      at.answers(true);
      await task;
      expect(at.lines.join(" ").replaceAll(/\s+/g, " ")).toContain(why);
    } finally {
      await switchOn(shop, "planned");
      await at.desk.close(5_000);
      await at.kernel.close();
    }
    expect(large.player.requests).toHaveLength(8);
  });
});

describe("the flag", () => {
  it("lets the model plan first by itself, and --single says no to it", async () => {
    const { small, large } = await twoModels(
      shop,
      [done("Καμία αλλαγή."), done("Μόνος μου.")],
      [done("Σχέδιο."), GOOD],
    );
    const flagged = await shop.cli(["run", "Δες το", "--mode", "accept-edits"]);
    expect(flagged.exit, flat(flagged)).toBe(0);
    expect(flat(flagged)).toContain("because orchestration.planned is switched on");
    const alone = await shop.cli(["run", "Δες το", "--mode", "accept-edits", "--single"]);
    expect(alone.exit, flat(alone)).toBe(0);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([2, 2]);
  });

  it("changes nothing for a plan, and nothing at all when it is off", async () => {
    const { small, large } = await twoModels(
      shop,
      [done("Ένα σχέδιο."), done("Μία απάντηση.")],
      UNASKED,
    );
    expect((await shop.cli(["run", "Δες το", "--mode", "plan"])).exit).toBe(0);
    await switchOff(shop, "planned");
    expect((await shop.cli(["run", "Δες το", "--mode", "accept-edits"])).exit).toBe(0);
    await switchOn(shop, "planned");
    expect([small.player.requests.length, large.player.requests.length]).toEqual([2, 0]);
  });
});

describe("Ctrl-C", () => {
  it("stops the agent that works and the run that leads it, and both have their record", async () => {
    await twoModels(shop, [bash("sleep 60"), done("Ποτέ.")], [done("Τρέξε κάτι.")]);
    const stop = new AbortController();
    const words = ["run", "Περίμενε", "--mode", "accept-edits", "--plan-first"];
    const going = shop.cli(words, { interrupted: stop.signal });
    for (;;) {
      const { runs } = await shop.at.system.call("run.list", { limit: 3 });
      if (runs[0]?.goal.includes("made this plan") && runs[0].state === "running") break;
      await new Promise((next) => setTimeout(next, 50));
    }
    stop.abort();
    const ran = await going;
    expect(ran.exit, flat(ran)).toBe(130);
    const runs = (await runsIn(shop)).slice(-3);
    expect(runs.map(({ state, state_reason }) => [state, state_reason])).toEqual([
      ["cancelled", "user_cancelled"],
      ["succeeded", null],
      ["cancelled", expect.stringMatching(/^(user_cancelled|lead_stopped|above_ended)$/)],
    ]);
  });
});

describe("a project without git", () => {
  it("is planned and worked on like any other", async () => {
    const { small } = await twoModels(
      shop,
      [{ ...writes("α.txt", "σωστό\n"), ...use }, done("Έγραψα.")],
      [done("Γράψε."), GOOD],
    );
    rmSync(shop.inProject(".git"), { recursive: true });
    writeFileSync(shop.inProject("b.txt"), "β\n");
    const ran = await shop.cli([...RUN, ...CHECK]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(small.player.requests).toHaveLength(2);
  });
});
