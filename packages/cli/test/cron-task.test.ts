/**
 * `cron task` over the real kernel: the job that works on a project is saved with everything that decides about its run, and only after a
 * yes. Nothing runs here. What becomes of such a job stands in job-worker.test.ts.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CRON_PROJECT, parseBlueprint } from "@harness/cron";
import type { ContractTypes } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { profileOf } from "../src/work/job-model.ts";
import { readyJob, readyNames } from "../src/work/ready-jobs.ts";
import { Workshop } from "./support/workshop.ts";

type Job = ContractTypes["CronJob"];

let shop: Workshop;
const greek = { LANG: "el_GR.UTF-8" };

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("κανείς δεν ρωτά"))]);
});
afterAll(() => shop.close());

const kept = async (): Promise<Job[]> => {
  const { items } = (await shop.at.system.call("cron.list", {
    limit: 100,
    cursor: null,
  })) as unknown as { items: Job[] };
  return items;
};

async function doesOf({ blueprint_sha256: sha256 }: Job) {
  const { data_hex } = await shop.at.system.call("store.get_blob", {
    ...{ sha256, project_id: CRON_PROJECT },
  });
  return parseBlueprint(JSON.parse(Buffer.from(data_hex, "hex").toString("utf8")));
}

describe("a job that works on a project", () => {
  it("shows in Greek what it will do, and is saved after a yes with its project, its model and its limits", async () => {
    const said = await shop.cli(["cron", "task", "κάθε μέρα στις 8", "Πες μου τι άλλαξε χθες"], {
      ...{ env: { ...shop.env, ...greek }, isTerminal: true },
      replies: [["Να αποθηκευτεί η δουλειά;", "ναι"]],
    });
    expect(said).toMatchObject({ exit: 0 });
    for (const words of [
      "Εργασία: Πες μου τι άλλαξε χθες",
      `Έργο: ${shop.root}`,
      "διαβάζει το έργο και απαντά. Δεν αλλάζει τίποτα",
      "Δικαιώματα: διαβάζει όλο το έργο · τρέχει εντολές",
      "Μοντέλο: replay/replay-model",
      "Απάντηση σε: μόνο στο ιστορικό της",
      "120 λεπτά",
      "αποθηκεύτηκε",
    ])
      expect(said.screen).toContain(words);
    const [job] = await kept();
    expect(job).toMatchObject({ name: "Πες μου τι άλλαξε χθες" });
    expect(job).not.toHaveProperty("delivery_channel");
    expect(await doesOf(job as Job)).toMatchObject({
      ...{ kind: "task", goal: "Πες μου τι άλλαξε χθες", mode: "plan", editable_scope: [] },
      project: { root: shop.root },
      model_profile: profileOf("replay/replay-model"),
      // The model is on this computer, so the job never leaves it.
      privacy: { local_only: true, allowed_providers: ["replay"] },
      caps: { max_tokens: 1_000_000, max_cost_usd: 1 },
      deadline_minutes: 120,
    });
  });

  it("without a yes is not saved", async () => {
    const before = await kept();
    const said = await shop.cli(["cron", "task", "every day at 9", "Say what is new"], {
      isTerminal: true,
      replies: [["Save this job?", "n"]],
    });
    expect(said).toMatchObject({ exit: 0 });
    expect(said.screen).toContain("nothing was saved");
    // Nobody at the terminal says no yes either, and nothing waits for them.
    const alone = await shop.cli(["cron", "task", "every day at 9", "Say what is new"]);
    expect([alone.exit, alone.err]).toEqual([3, expect.stringContaining("add --yes")]);
    expect(await kept()).toEqual(before);
  });

  it("that changes files keeps its places, its own check and the tools that the person has named", async () => {
    const words = ["cron", "task", "every monday at 9", "Tidy the docs", "--mode", "worktree"];
    const more = ["--scope", "docs", "--check", "true", "--tools", "read,edit", "--max-tokens"];
    const said = await shop.cli([...words, ...more, "5000", "--deadline", "30", "--yes", "--json"]);
    expect(said).toMatchObject({ exit: 0 });
    expect(await doesOf(said.json() as Job)).toMatchObject({
      ...{ mode: "worktree", editable_scope: ["docs"], tool_classes: ["read", "edit", "test"] },
      acceptance_checks: [{ kind: "command", target: "true", required: true }],
      ...{ caps: { max_tokens: 5000 }, deadline_minutes: 30 },
    });
  });

  it("comes ready with the program: its words are taken in the language of the person, and nothing is saved before their yes", async () => {
    const before = await kept();
    const around = { env: { ...shop.env, ...greek }, isTerminal: true };
    const no = await shop.cli(["cron", "task", "--ready", "what-changed"], {
      ...around,
      replies: [["Να αποθηκευτεί η δουλειά;", "όχι"]],
    });
    expect(no.screen).toContain("Διάβασε τα commits αυτού του έργου");
    expect(await kept()).toEqual(before);
    const yes = await shop.cli(
      ["cron", "task", "--ready", "what-changed", "--yes", "--json"],
      around,
    );
    expect(yes, yes.err).toMatchObject({ exit: 0 });
    expect(yes.json()).toMatchObject({ name: "Τι άλλαξε", timezone: expect.any(String) });
    expect(await doesOf(yes.json() as Job)).toMatchObject({
      ...{ kind: "task", mode: "plan", editable_scope: [], project: { root: shop.root } },
      goal: expect.stringContaining("Μην αλλάξεις τίποτα"),
    });
    // The time of the person counts before the one that the job brings.
    const words = ["cron", "task", "every sunday at 7", "--ready", "left-open", "--yes", "--json"];
    const own = await shop.cli(words);
    expect(own.json()).toMatchObject({
      name: "What was left open",
      trigger: { expression: "0 7 * * 0" },
    });
  });

  it("every ready job is named in the help, and its words are understood in both languages", async () => {
    const names = await readyNames();
    expect(names).toEqual(["left-open", "old-texts", "what-changed"]);
    const { out } = await shop.cli(["cron", "task", "--help"]);
    for (const name of names) {
      expect(out).toContain(name);
      for (const language of ["en", "el"] as const) {
        const { when, goal, name: title } = await readyJob(name, language);
        const words = ["cron", "task", when, goal, "--name", `${title} ${language}`, "--yes"];
        const said = await shop.cli(words);
        expect(said, `${name} ${language}: ${said.err}`).toMatchObject({ exit: 0 });
      }
    }
  });

  it.each([
    [["--ready", "../router/rules"], 'there is no ready job "../router/rules"'],
    [["every day at 9", "Say", "--ready", "left-open"], "a GOAL of its own"],
    [["every day at 9"], "cron task needs GOAL"],
    [[], "cron task needs WHEN"],
  ])("refuses %j", async (words, why) => {
    const said = await shop.cli(["cron", "task", ...words, "--yes"]);
    expect([said.exit, said.err]).toEqual([2, expect.stringContaining(why)]);
  });

  it.each([
    ["a mode that asks the person at each step", ["--mode", "ask"], "plan or worktree"],
    ["places of a job that changes nothing", ["--scope", "docs"], "changes nothing"],
    ["a model that nobody has set up", ["--model", "replay/none"], "there is no model"],
    ["no time at all", ["--deadline", "0"], "--deadline is"],
    ["more than a day", ["--deadline", "1441"], "--deadline is"],
  ])("refuses %s", async (_what, more, why) => {
    const before = await kept();
    const said = await shop.cli(["cron", "task", "every day at 9", "Say", "--yes", ...more]);
    expect({ exit: said.exit, err: said.err }).toEqual({
      exit: 2,
      err: expect.stringContaining(why),
    });
    expect(await kept()).toEqual(before);
  });

  it("refuses words that are no schedule, and a job without words", async () => {
    expect(await shop.cli(["cron", "task", "κάποτε", "Πες", "--yes"])).toMatchObject({ exit: 2 });
    expect(await shop.cli(["cron", "task", "every day at 9", " ", "--yes"])).toMatchObject({
      exit: 2,
    });
    expect(await shop.cli(["cron", "task", "every day at 9"])).toMatchObject({ exit: 2 });
  });

  it("in a project without a commit can only read", async () => {
    const root = join(shop.root, "..", "χωρίς commit");
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root);
    writeFileSync(join(root, "a.txt"), "ένα\n");
    const words = ["cron", "task", "every day at 9", "Write", "--project", root, "--yes"];
    const refused = await shop.cli([...words, "--mode", "worktree"], {
      env: { ...shop.env, ...greek },
    });
    expect(refused).toMatchObject({ exit: 2 });
    expect(refused.err).toContain("δεν έχει commit");
    expect(await shop.cli(words)).toMatchObject({ exit: 0 });
  });
});
