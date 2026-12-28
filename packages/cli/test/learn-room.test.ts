/**
 * The place where a lesson is tried (plan §9.2, D47): with the model that went wrong and nothing else of the person, and gone when it is over.
 * The real program, kernel and git, with played models.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import type { ReplayServer } from "@harness/testkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { startRun } from "./support/cut-off.ts";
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
  triesOf,
  WITHOUT,
  withIt,
  YES,
  yesIn,
} from "./support/lessons.ts";
import { Thinking, twoModels, UNASKED } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
  expect((await shop.cli(["learn", "on"])).exit).toBe(0);
});
afterEach(async () => {
  await shop.close();
  await closeReplays();
});

const [SMALL, LARGE] = ["small/replay-model", "large/replay-model"];

interface Models {
  readonly providers: readonly { readonly id: string }[];
  readonly routing?: unknown;
}

/** The person changes the file of their models. */
function change(how: (models: Models) => object): void {
  const file = join(shop.at.home, "config", "models.json");
  const models = JSON.parse(readFileSync(file, "utf8")) as Models;
  writeFileSync(file, JSON.stringify(how(models)), { mode: 0o600 });
}

/** Until every answer of the model has been asked for. */
async function untilAsked(player: ReplayServer["player"]): Promise<void> {
  for (const end = Date.now() + 60_000; player.remaining() > 0; ) {
    if (Date.now() > end) throw new Error(`${player.remaining()} answers were not asked for`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe("a try has the model of the run that went wrong", () => {
  it("also when another one has answered the correction", async () => {
    const { small, large } = await twoModels(
      shop,
      [YES],
      [bash("npm install"), says(text("Έγινε.")), ...WITHOUT, ...withIt("pnpm")],
    );
    expect((await runWithYes(shop, ["run", INSTALL, "--model", LARGE])).exit).toBe(0);
    const words = ["run", IN_GREEK.correction, "--continue", "--model", SMALL];
    const said = await runWithYes(shop, words);
    expect(said.exit).toBe(0);
    expect(yesIn(said)[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(flat(said)).toContain(`60.000 tokens με το ${LARGE}`);
    expect(small.player.requests).toHaveLength(1);
    expect(large.player.remaining()).toBe(0);
  });

  it("and `learn` asks the record for it, when no model is chosen for this computer", async () => {
    const { large } = await twoModels(shop, UNASKED, [
      ...WITHOUT,
      YES,
      ...WITHOUT,
      ...withIt("pnpm"),
    ]);
    change(({ routing: _, ...models }) => ({ ...models, default: null }));
    // Learning after a task is off, so the command makes the only try.
    expect((await shop.cli(["flags", "set", "learning.corrections", "off"])).exit).toBe(0);
    expect((await runWithYes(shop, ["run", INSTALL, "--model", LARGE])).exit).toBe(0);
    expect((await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"])).exit).toBe(0);
    const learned = await shop.cli(["learn", "npm"]);
    expect(flat(learned)).toMatch(/learn yes rule\.learned-/);
    expect(learned.exit).toBe(0);
    expect(large.player.remaining()).toBe(0);
  });

  const GONE = {
    "in Greek":
      "Το μοντέλο που έκανε το λάθος δεν είναι πια ρυθμισμένο, οπότε το μάθημα δεν δοκιμάστηκε.",
    "in English":
      "The model that did it wrong is not set up any more, so the lesson was not tried.",
  };
  for (const { name, correction } of [IN_GREEK, IN_ENGLISH]) {
    it(`${name}: when it is gone, that is said and nobody else tries in its place`, async () => {
      const { small } = await twoModels(shop, [YES], WITHOUT);
      expect((await runWithYes(shop, ["run", INSTALL, "--model", LARGE])).exit).toBe(0);
      change(({ providers, routing: _, ...models }) => ({
        ...models,
        providers: providers.filter(({ id }) => id !== "large"),
      }));
      const said = await runWithYes(shop, ["run", correction, "--continue", "--model", SMALL]);
      expect(said.exit).toBe(0);
      expect(flat(said)).toContain(GONE[name]);
      expect(said.err).not.toContain("ERR_");
      expect(await triesOf(shop)).toEqual([]);
      expect(small.player.requests).toHaveLength(1);
    });
  }

  it("and what was to stay on this computer stays on it in the tries too", async () => {
    await shop.scene([...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL, "--local-only"])).exit).toBe(0);
    const { said } = await corrects(shop, IN_GREEK);
    expect(yesIn(said)[0]).not.toBe("");
    const tries = await triesOf(shop);
    expect(tries).toHaveLength(2);
    for (const { contract } of tries) expect(contract.privacy.local_only).toBe(true);
  });
});

describe("what a person hears of the copy", () => {
  for (const [language, missing] of [
    [IN_GREEK, "Από το αντίγραφο λείπουν 2 αλλαγμένα αρχεία: δεν είναι σε κανένα commit."],
    [IN_ENGLISH, "The copy is without 2 changed files, because they are in no commit."],
  ] as const) {
    it(`${language.name}: what it does not have, once and before the tries`, async () => {
      await shop.scene([...WITHOUT]);
      expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
      writeFileSync(shop.inProject("δικό μου.txt"), "not in a commit\n");
      writeFileSync(shop.inProject("mine.txt"), "not in a commit\n");
      const { said } = await corrects(shop, language);
      expect(said.exit).toBe(0);
      expect(flat(said).split(missing)).toHaveLength(2);
      // Everything after the receipt is in the language of the person.
      if (language === IN_GREEK) expect(said.err).not.toMatch(/changed files|copy of the project/);
    });
  }
});

describe("nothing of a try stays", () => {
  /** The first task went wrong, and the model takes its time when a test wants it to. */
  async function begins(time?: Thinking): Promise<void> {
    await shop.scene([...WITHOUT], time === undefined ? undefined : { sleep: time.sleep });
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
  }

  it("also when it has written files: the copy, its branch and its place in git are gone", async () => {
    await begins();
    const first = writes("new.txt", "of the first try\n", "w1");
    const second = writes("new.txt", "of the second try\n", "w2");
    await shop.modelSays([YES, first, ...WITHOUT, second, ...withIt("pnpm")]);
    const said = await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"]);
    expect(said.exit).toBe(0);
    // Both have really written their file.
    for (const { run_id } of await triesOf(shop)) {
      const asked = { run_id, after_seq: 0, limit: 500 };
      const { events } = await shop.at.system.call("run.events", asked);
      const results = events.filter(({ event_type }) => event_type === "tool_result");
      expect(results[0]?.payload).toMatchObject({ ok: true });
    }
    expect(copiesOf(shop)).toEqual([]);
    expect(inGit(shop)).toEqual([]);
    expect(existsSync(shop.inProject("new.txt"))).toBe(false);
  });

  it("has what the owner has named for each copy of the project", async () => {
    await begins();
    mkdirSync(shop.inProject("node_modules"));
    writeFileSync(shop.inProject("node_modules/x.js"), "of the project\n");
    writeFileSync(join(shop.root, ".git", "info", "exclude"), "node_modules\n");
    expect((await shop.cli(["copies", "node_modules"])).exit).toBe(0);
    const look = calls(call("r1", "read"), args({ path: "node_modules/x.js" }));
    const { player } = await shop.modelSays([YES, look, ...WITHOUT, ...withIt("pnpm")]);
    expect((await runWithYes(shop, ["run", IN_GREEK.correction, "--continue"])).exit).toBe(0);
    const told = player.requests.map(({ request }) => JSON.stringify(request.messages));
    expect(told.some((messages) => messages.includes("of the project"))).toBe(true);
    expect(copiesOf(shop)).toEqual([]);
  });

  for (const [which, turns] of [
    ["first", [YES, writes("new.txt", "x\n", "w1"), THINKS]],
    ["second", [YES, ...WITHOUT, writes("new.txt", "x\n", "w2"), THINKS]],
  ] as const) {
    it(`the program is killed twice in the ${which} try: the next task takes away what is left`, async () => {
      await begins(new Thinking());
      for (const _ of [1, 2]) {
        const { player } = await shop.modelSays([...WITHOUT, ...turns]);
        expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
        const { child, gone } = startRun(shop, IN_GREEK.correction, ["--continue"]);
        await untilAsked(player);
        process.kill(child.pid ?? 0, "SIGKILL");
        await gone;
        expect(copiesOf(shop)).toHaveLength(2);
        expect(inGit(shop)).not.toEqual([]);
        expect(existsSync(shop.inProject("new.txt"))).toBe(false);
      }
      // A task that is no correction tries nothing, and what was left is gone when it is over.
      await shop.modelSays([says(text("Εδώ είμαι."))]);
      expect((await shop.cli(["run", "Είσαι εδώ;"])).exit).toBe(0);
      expect(copiesOf(shop)).toEqual([]);
      expect(inGit(shop)).toEqual([]);
      expect(existsSync(`${shop.root}-${BRAND.command}`)).toBe(false);
      const open = { origin_id: "replay", open: true, limit: 50 } as const;
      expect((await shop.at.owner.call("run.list", open)).runs).toEqual([]);
    });
  }

  it("a copy that the person has made beside the project is not touched", async () => {
    await begins();
    const own = `${shop.root}-${BRAND.command}/mine`;
    shop.git("worktree", "add", "--quiet", "-b", "mine", own);
    const { said } = await corrects(shop, IN_GREEK);
    expect(yesIn(said)[0]).not.toBe("");
    expect(existsSync(own)).toBe(true);
    expect(copiesOf(shop)).toEqual([]);
  });
});
