/**
 * Who gets no persona (`persona.ts`): only the run that speaks with the person has it. A scheduled job, a helper, a crew, a try of a lesson,
 * an exam and an evaluation work for somebody else, and the tone of one person must not change what they measure or make. The program, the
 * kernel, the sandbox and git are the real ones. stands in: played models, for real ones, which would cost money.
 */
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Exams, HANGS } from "./support/exams.ts";
import { corrects, IN_GREEK, wentWrong } from "./support/lessons.ts";
import { onlyFast } from "./support/student.ts";
import { flat, partOf, runsIn, switchOn } from "./support/team.ts";
import { cli } from "./support/terminal.ts";
import { Workshop, writes } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const WORDS = "Μίλα μου στον πληθυντικό, με πολύ σύντομες φράσεις.";
const writePersona = (shop: Workshop): void =>
  writeFileSync(join(shop.at.home, "SOUL.md"), `${WORDS}\n`, "utf8");
/** What each request of the model has of the persona. */
const heard = (server: ReplayServer): boolean[] =>
  server.player.requests.map((one) => JSON.stringify(one).includes(WORDS));

describe("only the run that speaks with the person has the persona", () => {
  let shop: Workshop;
  beforeEach(async () => {
    shop = await Workshop.open();
    writePersona(shop);
  });
  afterEach(async () => {
    await closeReplays();
    await shop.close();
  });

  it("a scheduled job gets none, and the same words of the person themselves get it", async () => {
    const own = await shop.scene([says(text("Ναι."))]);
    expect((await shop.cli(["run", "Τι κάνει;"])).exit).toBe(0);
    expect(heard(own)).toEqual([true]);
    const planned = await shop.modelSays([says(text("Ναι."))]);
    const env = { ...shop.env, HARNESS_ORIGIN: "cron_run" };
    expect((await shop.cli(["run", "Τι κάνει;"], { env })).exit).toBe(0);
    expect(heard(planned)).toEqual([false]);
  });

  it("a helper gets none, and the run that asked it keeps it", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
    const server = await shop.modelSays([
      calls(call("h1", "helper"), args({ question: "Τι γράφει το a.txt;" })),
      calls(call("r1", "read"), args({ path: "a.txt" })),
      says(text("Γράφει «ένα» (a.txt:1).")),
      says(text("Εντάξει.")),
    ]);
    const ran = await shop.cli(["run", "Ρώτα κάποιον", "-m", "accept-edits"]);
    expect(ran.exit, flat(ran)).toBe(0);
    // The run, its helper twice, and the run again.
    expect(heard(server)).toEqual([true, false, false, true]);
  });

  it("the agents of a crew get none", async () => {
    await shop.scene([says(text("Έτοιμο."))]);
    await switchOn(shop, "parallel");
    const server = await shop.modelSays([
      partOf("part-1", writes("α/ένα.txt", "πρώτο\n", "c1")),
      partOf("part-2", writes("b/two.txt", "second\n", "c1")),
      partOf("part-1", says(text("Το πρώτο μέρος είναι έτοιμο."))),
      partOf("part-2", says(text("The second part is done."))),
    ]);
    const ran = await shop.cli([
      ...["run", "Φτιάξε δύο αρχεία", "--mode", "accept-edits"],
      ...["--part", "α: γράψε το ένα.txt", "--part", "b: write two.txt"],
      ...["--check", "test -f α/ένα.txt && test -f b/two.txt"],
    ]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect((await runsIn(shop)).filter(({ parent_run_id }) => parent_run_id !== null)).toHaveLength(
      2,
    );
    expect(heard(server)).toEqual([false, false, false, false]);
  });

  it("a try of a lesson gets none, and the run before it has it", async () => {
    await wentWrong(shop);
    const { model } = await corrects(shop, IN_GREEK);
    const { runs } = await shop.at.owner.call("run.list", { origin_id: "replay", limit: 50 });
    expect(runs.length).toBeGreaterThan(0);
    // The first request is the correction of the person. All the others are of the tries.
    const [first, ...tries] = heard(model);
    expect(first).toBe(true);
    expect(tries.length).toBeGreaterThan(1);
    expect(tries).not.toContain(true);
  });
});

describe("what is measured does not hear the persona of the person", () => {
  let exams: Exams;
  beforeAll(async () => {
    exams = await Exams.open("5e".repeat(32));
    writePersona(exams.shop);
  });
  afterAll(() => exams.close());

  it("an exam of a model gets none", { timeout: HANGS }, async () => {
    const model = await exams.play(onlyFast, "persona:1b");
    const asked: string[] = [];
    model.onAnswer = (_count, words) => void asked.push(words);
    expect((await exams.bench(["--json"])).exit).toBe(0);
    expect(asked.length).toBeGreaterThan(5);
    expect(asked.filter((words) => words.includes(WORDS))).toEqual([]);
  });

  it("an evaluation gets none: each arm has a home of its own", { timeout: 300_000 }, async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "persona-eval-")));
    try {
      const said = await cli(["eval", "experiment", "e4", "--quick", "--out", "results"], {
        cwd: folder,
        env: { ...process.env, APP_HOME: exams.shop.at.home },
      });
      expect(said.exit, said.screen).toBe(0);
      const files = readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((one) => one.isFile())
        .map((one) => join(one.parentPath, one.name));
      const withWords = files.filter((file) => readFileSync(file).includes(WORDS));
      expect([files.length > 0, withWords]).toEqual([true, []]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
