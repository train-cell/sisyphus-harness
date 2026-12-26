/**
 * A task that has its result keeps it, whatever happens to the lesson that comes after it (plan §9.2): the person has the receipt before
 * anything is tried, hears of it before it begins, and can end it. The real program, kernel and memory program, with a played model.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import {
  copiesOf,
  corrects,
  flat,
  IN_ENGLISH,
  IN_GREEK,
  INSTALL,
  inGit,
  runWithYes,
  THINKS,
  untilTried,
  WITHOUT,
  wentWrong,
  withIt,
  YES,
  yesIn,
} from "./support/lessons.ts";
import { Thinking } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
const PROGRAM = join(import.meta.dirname, "../src/bin.ts");

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await shop.close();
  await closeReplays();
});

/** The program in a process of its own, with a pipe for each of its two outputs. */
function programSays(words: readonly string[]) {
  const child: ChildProcess = spawn(process.execPath, [PROGRAM, ...words], {
    env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "", ...shop.env },
    cwd: shop.root,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const said = { out: "", err: "" };
  child.stdout?.setEncoding("utf8").on("data", (piece: string) => {
    said.out += piece;
  });
  child.stderr?.setEncoding("utf8").on("data", (piece: string) => {
    said.err += piece;
  });
  const gone = new Promise<number | null>((done) => child.once("close", done));
  return { child, said, gone };
}

const TOLD = {
  "in Greek": {
    heard: "Κρατάω τη διόρθωσή σου ως μάθημα:",
    costs: "Ως 10 λεπτά και 60.000 tokens με το replay/replay-model.",
    free: "Το Ctrl-C σταματά μόνο αυτή τη δοκιμή.",
    later: `\n  ${BRAND.command} learn 'Χρησιμοποίησε pnpm, όχι npm.'`,
    stopped: "Η δοκιμή σταμάτησε και δεν γράφτηκε τίποτα.",
    broke: "Η μάθηση διακόπηκε. Η εργασία σου και οι κανόνες μένουν όπως ήταν.",
  },
  "in English": {
    heard: "I take your correction as a lesson:",
    costs: "That takes at most 10 minutes and 60,000 tokens of replay/replay-model.",
    free: "Ctrl-C ends only this try.",
    later: `\n  ${BRAND.command} learn 'Use yarn, not npm.'`,
    stopped: "The try was stopped, and nothing was written.",
    broke: "Learning broke off. Your task and the rules stay as they were.",
  },
} as const;

describe("before the first try", () => {
  for (const language of [IN_GREEK, IN_ENGLISH]) {
    it(`${language.name}: the person has the receipt, and hears what is tried, how long and with what`, async () => {
      await wentWrong(shop);
      const { said } = await corrects(shop, language);
      const told = TOLD[language.name];
      expect(said.exit).toBe(0);
      const { screen } = said;
      const receipt = screen.indexOf("succeeded");
      expect(receipt).toBeGreaterThan(-1);
      expect(screen.indexOf(told.heard)).toBeGreaterThan(receipt);
      expect(screen).toContain(told.costs);
      expect(screen).toContain(told.free);
      // It is said once, although two tries follow.
      expect(screen.split(told.heard)).toHaveLength(2);
      expect(screen.indexOf("learn yes")).toBeGreaterThan(screen.indexOf(told.free));
      expect(yesIn(said)[0]).toMatch(/^rule\.learned-/);
    });
  }

  it("a program has the result of its task, and hears on the other output what still goes on", async () => {
    const thinking = new Thinking();
    await wentWrong(shop, { sleep: thinking.sleep });
    await shop.modelSays([YES, THINKS, ...withIt("pnpm")]);
    const at = programSays(["run", IN_GREEK.correction, "--continue", "--json"]);
    await untilTried(shop);
    // The try hangs, and the one value of `--json` is there already.
    expect(JSON.parse(at.said.out)).toMatchObject({ terminal_state: "succeeded" });
    expect(at.said.err).toContain(TOLD["in Greek"].costs);
    thinking.goOn();
    expect(await at.gone).toBe(0);
  });
});

describe("the exit code of a task that has succeeded stays", () => {
  for (const language of [IN_GREEK, IN_ENGLISH]) {
    it(`${language.name}: Ctrl-C ends the try and not the result, and nothing of the try stays`, async () => {
      await wentWrong(shop, { sleep: new Thinking().sleep });
      await shop.modelSays([YES, THINKS]);
      const at = programSays(["run", language.correction, "--continue"]);
      await untilTried(shop);
      at.child.kill("SIGINT");
      const code = await at.gone;
      expect(at.said.err).toContain(TOLD[language.name].stopped);
      expect(at.said.err).toContain(TOLD[language.name].later);
      expect(at.said.out).toContain("succeeded");
      expect(code).toBe(0);
      expect(copiesOf(shop)).toEqual([]);
      expect(inGit(shop)).toEqual([]);
    });

    it(`${language.name}: the kernel is killed in the middle of a try`, async () => {
      await wentWrong(shop, { sleep: new Thinking().sleep });
      await shop.modelSays([YES, THINKS]);
      const at = programSays(["run", language.correction, "--continue"]);
      await untilTried(shop);
      await killKernel(shop.at.kernel);
      const code = await at.gone;
      expect(at.said.err).toContain(TOLD[language.name].broke.split(". ")[0]);
      expect(at.said.out).toContain("succeeded");
      expect(code).toBe(0);
      expect(copiesOf(shop)).toEqual([]);
    });
  }

  it("the rules of the owner are damaged while the lesson is tried", async () => {
    const thinking = new Thinking();
    await wentWrong(shop, { sleep: thinking.sleep });
    await shop.modelSays([YES, THINKS, ...WITHOUT, ...withIt("pnpm")]);
    const at = programSays(["run", IN_GREEK.correction, "--continue"]);
    await untilTried(shop);
    writeFileSync(join(shop.at.home, "config", "rules.toml"), "version = ", { mode: 0o600 });
    thinking.goOn();
    const code = await at.gone;
    expect(at.said.out).toContain("succeeded");
    expect(at.said.err).not.toMatch(/learn yes/);
    expect(code).toBe(0);
    expect(copiesOf(shop)).toEqual([]);
  });

  it("the folder around the project cannot be written, so there is no place for a copy", async () => {
    await wentWrong(shop);
    await shop.modelSays([YES]);
    const around = dirname(shop.root);
    chmodSync(around, 0o500);
    try {
      const said = await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
      expect(said.exit).toBe(0);
      expect(said.out).toContain("succeeded");
      expect(said.err).toContain("αντίγραφο");
      expect(said.err).not.toMatch(/learn yes/);
    } finally {
      chmodSync(around, 0o700);
    }
  });

  it("a rule in the store is damaged", async () => {
    await wentWrong(shop);
    const [artifact] = yesIn((await corrects(shop, IN_GREEK)).said);
    const versions = join(shop.at.home, "store", "artifacts", artifact, "versions");
    for (const name of readdirSync(versions)) {
      const file = join(versions, name, "RULE.md");
      expect(existsSync(file)).toBe(true);
      chmodSync(file, 0o600);
      writeFileSync(file, "broken");
    }
    await shop.modelSays([...WITHOUT, YES]);
    expect((await runWithYes(shop, ["run", INSTALL, "--continue"])).exit).toBe(0);
    const said = await runWithYes(shop, ["run", "Όχι, βάλε yarn αντί για npm.", "--continue"]);
    expect(flat(said)).toContain(
      "Η μάθηση διακόπηκε. Κανένας κανόνας και κανένα skill σε χρήση δεν άλλαξε.",
    );
    expect(said.err).toContain("Για αναφορά σφάλματος: ERR_LEARN_DRIFT");
    expect(said.exit).toBe(0);
  });
});
