/** What the harness has learned reaches the model: lines for the prompt, settings, and which version of them a conversation has (plan §7.3, §10.4). */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import type { UsedPart } from "../../src/parts/in-use.ts";
import { setupOfRun } from "../../src/work/story.ts";
import {
  Changes,
  learnedOf,
  RULE,
  ruleOf,
  SETTING,
  settingOf,
  type Texts,
} from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
});
// Another folder is another project for the harness.
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

interface Seen {
  readonly run_id: string;
  readonly session_id: string;
  readonly err: string;
  /** The words that stand in front of the first request. */
  readonly prompt: string;
  readonly parts: readonly UsedPart[];
}

async function run(goal = "Τι κάνει το έργο;", ...more: string[]): Promise<Seen> {
  const server: ReplayServer = await shop.modelSays([says(text("Έτοιμο."))]);
  const done = await shop.cli(["run", goal, "-m", "ask", "--json", ...more]);
  expect(done.exit, done.err).toBe(0);
  const { run_id } = done.json() as { run_id: string };
  const { session_id } = await shop.at.system.call("run.get", { run_id });
  const [first] = server.player.requests;
  return {
    ...{ run_id, session_id, err: done.err, prompt: JSON.stringify(first?.request) },
    parts: await partsOf(run_id),
  };
}

const partsOf = async (run_id: string): Promise<readonly UsedPart[]> =>
  (await setupOfRun(shop.at.system, run_id))?.parts ?? [];

const projectOf = async (run_id: string): Promise<string> =>
  (await shop.at.system.call("run.get", { run_id })).contract.project.project_id;

describe("what a correction has taught", () => {
  it("stands in the prompt of the next conversation of its project, and in no other project", async () => {
    const before = await run();
    expect(before.parts).toEqual([]);
    const project = await projectOf(before.run_id);
    const lines = learnedOf(project, "Τρέξε τα τεστ με pnpm και όχι με npm");
    const sha256 = await changes.taught("lesson-pnpm", "rule.learned-pnpm", lines);

    const after = await run();
    expect(after.prompt).toContain("- Τρέξε τα τεστ με pnpm και όχι με npm");
    expect(after.parts).toEqual([{ id: "rule.learned-pnpm", sha256, arm: "live" }]);
    const why = await shop.cli(["explain", after.run_id]);
    expect(why.out).toMatch(/learned.*rule\.learned-pnpm/su);

    await shop.scene([says(text("Έτοιμο."))]);
    const elsewhere = await run();
    expect(elsewhere.prompt).not.toContain("pnpm");
    expect(elsewhere.parts).toEqual([]);
  });

  it("waits for the next conversation when one has begun already", async () => {
    const old = await run();
    const project = await projectOf(old.run_id);
    const lines = learnedOf(project, "Γράψε το changelog στα ελληνικά");
    await changes.taught("lesson-log", "rule.learned-log", lines);
    const goesOn = await run("Και τώρα;", "--session", old.session_id);
    expect(goesOn.prompt).not.toContain("changelog στα ελληνικά");
    expect(goesOn.parts).toEqual([]);
    const next = await run();
    expect(next.prompt).toContain("- Γράψε το changelog στα ελληνικά");
  });

  it("counts as a person has written it over", async () => {
    const project = await projectOf((await run()).run_id);
    await changes.taught("lesson-tabs", "rule.learned-tabs", learnedOf(project, "Βάζε δύο κενά"));
    appendFileSync(
      changes.liveFile("rule.learned-tabs", "RULE.md"),
      "- Και κενή γραμμή στο τέλος\n",
    );
    const seen = await run();
    expect(seen.prompt).toContain("- Και κενή γραμμή στο τέλος");
    expect(seen.parts).toMatchObject([{ id: "rule.learned-tabs", arm: "live", is_edited: true }]);
  });
});

describe("the setting for a model", () => {
  const LINES = Array.from({ length: 30 }, (_, at) => `Κανόνας ${at}: κράτα το μήνυμα μικρό`);

  it("says how much room the learned lines get, and what has none is said", async () => {
    await changes.taught("lesson-rules", RULE, ruleOf(...LINES));
    const usual = await run();
    expect(usual.prompt).toContain("Κανόνας 0:");
    expect(usual.prompt).not.toContain("Κανόνας 29:");
    expect(usual.err).toMatch(/\d+ learned rules have no room in the \d+ tokens for them/u);
    const sha256 = await changes.tried("cand-room", SETTING, settingOf(0.7, 4_000));
    const wide = await run();
    expect(wide.prompt).toContain("Κανόνας 29:");
    expect(wide.err).not.toContain("no room");
    expect(wide.parts).toContainEqual({ id: SETTING, sha256, arm: "live" });
  });

  it("that nobody can read is told, and the task goes on without it", async () => {
    writeFileSync(changes.liveFile(SETTING, "compaction.json"), '{"trigger_ratio": 3}');
    const seen = await run();
    expect(seen.err).toMatch(new RegExp(`${SETTING} cannot be read`));
    expect(seen.prompt).not.toContain("Κανόνας 29:");
    expect(seen.parts.map(({ id }) => id)).toEqual([RULE]);
  });
});

describe("a trial", () => {
  const written = (name: string, parts: Readonly<Record<string, Texts>>): string => {
    const folder = shop.inProject(name);
    for (const [id, texts] of Object.entries(parts))
      for (const [path, content] of Object.entries(texts)) {
        mkdirSync(join(folder, id), { recursive: true });
        writeFileSync(join(folder, id, path), content);
      }
    return folder;
  };

  it("has the parts of its folder and none of the store", async () => {
    const folder = written("parts", {
      [RULE]: ruleOf("Διάβασε πρώτα το σφάλμα"),
      [SETTING]: settingOf(0.7, 400),
    });
    const seen = await run("Τι κάνει το έργο;", "--parts", folder);
    expect(seen.prompt).toContain("- Διάβασε πρώτα το σφάλμα");
    expect(seen.prompt).not.toContain("Κανόνας 0:");
    expect(seen.parts.map(({ id, arm }) => [id, arm])).toEqual([
      [SETTING, "trial"],
      [RULE, "trial"],
    ]);
  });

  it("of a folder that is none is refused before anything begins", async () => {
    const { runs } = await shop.at.system.call("run.list", {});
    const done = await shop.cli(["run", "x", "--parts", "δεν υπάρχει"]);
    expect([done.exit, done.err]).toEqual([2, expect.stringContaining("--parts names a folder")]);
    expect((await shop.at.system.call("run.list", {})).runs).toHaveLength(runs.length);
  });
});
