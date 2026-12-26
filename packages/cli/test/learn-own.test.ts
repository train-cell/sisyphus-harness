/**
 * What is there comes before anything new (plan §18 M3 "an existing skill is updated rather than duplicated", §9.2): a skill of the harness gets
 * the line, a text that the person has written is read and never changed, and one that they have changed by hand is theirs.
 * The real program, kernel, store, memory program and git. stands in: the replay server, for a real model, which would cost money.
 */
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import {
  answering,
  corrects,
  flat,
  hasLessonNow,
  IN_ENGLISH,
  IN_GREEK,
  INSTALL,
  notesOf,
  runWithYes,
  triesOf,
  WITHOUT,
  withIt,
  YES,
  yesIn,
} from "./support/lessons.ts";
import { bash, Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let shop: Workshop;
beforeEach(async () => {
  shop = await Workshop.open();
  expect((await shop.cli(["learn", "on"])).exit).toBe(0);
  shop.limits({ trials: { cooldown_hours: 0 } });
  await shop.scene([...WITHOUT]);
});
afterEach(async () => {
  await shop.close();
  await closeReplays();
});

/** The parts that corrections have put into the store, in use or not. */
const learnedParts = () =>
  readdirSync(join(shop.at.home, "store/artifacts")).filter((name) => name.includes(".learned-"));

const written = (root: string, path: string, content: string): string => {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
};

describe("a skill of the harness", () => {
  // Its own words name `time`, so a correction of that command belongs into it.
  const GREEK = {
    ...IN_GREEK,
    request: "Το build αργεί πολύ.",
    said: "Όχι `time`, βάλε `hyperfine`.",
    line: "Χρησιμοποίησε `hyperfine`, όχι `time`.",
    goesTo: "Μπαίνει στο skill για αυτό το είδος δουλειάς. · Skill που αλλάζει:",
    first: "Ένα skill πρέπει πρώτα να συγκριθεί σε άλλες εργασίες. Για να παραδοθεί:",
    handed:
      "Δεν ισχύει τίποτα: πρέπει να συγκριθεί σε άλλες εργασίες. Η σύγκριση δεν ξεκινά μόνη της",
  };
  const ENGLISH = {
    ...IN_ENGLISH,
    request: "The build is slow.",
    said: "No, use `hyperfine` instead of `time`.",
    line: "Use `hyperfine`, not `time`.",
    goesTo: "It goes into the skill for this kind of work. · Changed skill:",
    first: "A skill has to be compared on other tasks first. To hand it over:",
    handed:
      "Nothing is in use: it has to be compared on other tasks. That comparison does not begin by itself",
  };
  const builtIn = resolve(
    fileURLToPath(import.meta.url),
    "../../../../defaults/skills/slow-command/SKILL.md",
  );
  /** A skill stands beside the request, and a rule in the system prompt. */
  const measured = async (
    { request, said }: { readonly request: string; readonly said: string },
    where: "contains" | "system_contains",
  ) => {
    await shop.modelSays([bash("time make"), says(text("Έγινε."))]);
    expect((await runWithYes(shop, ["run", request])).exit).toBe(0);
    const model = await shop.modelSays([
      ...[YES, bash("time make"), says(text("Έγινε."))],
      { ...bash("hyperfine make"), when: { [where]: "`hyperfine`" } },
      says(text("Έγινε.")),
    ]);
    return { model, answer: await runWithYes(shop, ["run", said, "--continue"]) };
  };

  it.each([GREEK, ENGLISH])(
    "gets the line, and no rule is made beside it, $name",
    async (words) => {
      expect((await shop.cli(["flags", "set", "skills.fitting", "on"])).exit).toBe(0);
      const before = readFileSync(builtIn, "utf8");
      const { model, answer } = await measured(words, "contains");
      const [artifact, digest] = yesIn(answer);
      expect(artifact, flat(answer)).toBe("skill.slow-command");
      expect(flat(answer)).toContain(`${words.goesTo} ${words.line}`);
      expect(flat(answer)).toContain(words.first);
      // The second try had the whole skill with the new line, and the first one had it as it is now.
      const texts = model.player.requests.map(({ request }) => JSON.stringify(request.messages));
      const withSkill = texts.filter((one) => one.includes("# Find what is slow"));
      expect(withSkill.some((one) => one.includes("hyperfine"))).toBe(true);
      expect(withSkill.some((one) => !one.includes("hyperfine"))).toBe(true);

      const yes = await shop.cli(
        ["learn", "yes", artifact, digest],
        answering(shop, words, words.ask),
      );
      expect(yes.exit, flat(yes)).toBe(0);
      expect(flat(yes)).toContain(words.handed);
      const { items } = await shop.at.system.call("promotion.candidates", { limit: 10 });
      expect(items.map(({ candidate }) => [candidate.artifact_id, candidate.status])).toEqual([
        ["skill.slow-command", "staged"],
      ]);
      expect(learnedParts()).toEqual([]);
      expect(readFileSync(builtIn, "utf8")).toBe(before);
    },
  );

  it("that no task gets is left alone: the correction becomes a rule, which every task reads", async () => {
    const { answer } = await measured(GREEK, "system_contains");
    const [artifact] = yesIn(answer);
    expect(artifact, flat(answer)).toMatch(/^rule\.learned-/);
    expect(flat(answer)).toContain(`Νέος κανόνας: ${GREEK.line}`);
    const said = await shop.cli(["learn"], { env: { ...shop.env, ...IN_GREEK.env } });
    expect(flat(said)).toContain("όχι μια εργασία παίρνει το skill που της ταιριάζει (skills.fit");
    expect(flat(said)).toContain(
      `Δεν μαθαίνω τίποτα σε skill όσο καμία εργασία δεν παίρνει skill. Άνοιγμα: ${BRAND.command} flags set skills.fitting on`,
    );
  });
});

describe("a hard task that worked in the end", () => {
  const MARK = "Αυτό έκανε τη διαφορά";
  /** Two failures, then the step that made the difference, and the check of the person passes. After it come two tries. */
  const hard = async () => {
    await shop.scene([
      bash("cp out.txt copy.txt"),
      bash("cp -f out.txt copy.txt"),
      bash("cp in.txt out.txt"),
      bash("cp out.txt copy.txt"),
      says(text("Έγινε.")),
      ...[bash("cp out.txt copy.txt"), says(text("Έγινε."))],
      { ...bash("cp in.txt out.txt"), when: { contains: MARK } },
      ...[bash("cp out.txt copy.txt"), says(text("Έγινε."))],
    ]);
    written(shop.root, "in.txt", "α\n");
    shop.git("add", "in.txt");
    shop.git("commit", "-qm", "αρχή");
    return runWithYes(shop, ["run", "Χτίσε το project.", "--check", "test -f copy.txt"]);
  };

  it("becomes a skill that its try has read, and is not said to be a correction of the person", async () => {
    expect((await shop.cli(["flags", "set", "skills.fitting", "on"])).exit).toBe(0);
    const said = await hard();
    const [artifact, digest] = yesIn(said);
    expect(artifact, flat(said)).toMatch(/^skill\.learned-/);
    expect(flat(said)).toContain(
      "Πέτυχε αφού πρώτα απέτυχε. Κρατάω ως μάθημα αυτό που έκανε τη διαφορά: Πριν από το `cp out.txt copy.txt` τρέξε `cp in.txt out.txt`.",
    );
    expect(flat(said)).not.toContain("διόρθωσή σου");
    expect(flat(said)).toContain("Νέο skill:");
    // The model wrote these steps, so it has to show first that it can, and the person hears which command does that.
    const yes = async () => {
      const answer = await shop.cli(
        ["learn", "yes", artifact, digest],
        answering(shop, IN_GREEK, IN_GREEK.ask),
      );
      expect(answer.exit).toBe(2);
      return flat(answer);
    };
    expect(await yes()).toContain(`${BRAND.command} flags set evolve.propose on`);
    expect((await shop.cli(["flags", "set", "evolve.propose", "on"])).exit).toBe(0);
    expect(await yes()).toContain(
      `Το μοντέλο δεν έχει δείξει ακόμη ότι μπορεί να γράψει skill. Για να μετρηθεί: ${BRAND.command} bench model`,
    );
  });

  it("is not tried while no task gets a skill, and whoever asks for the lesson hears why", async () => {
    const said = await hard();
    expect(flat(said)).toContain("✓ succeeded");
    expect(flat(said)).not.toContain("μάθημα");
    const asked = await shop.cli(["learn", "το project"]);
    expect(flat(asked)).toContain(
      `Αυτό θα ήταν skill, και τα skills δεν διαβάζονται τώρα, οπότε δεν έγραψα τίποτα. Για να το επιτρέψεις: ${BRAND.command} flags set skills.fitting on`,
    );
    expect(await triesOf(shop)).toEqual([]);
    expect(await notesOf(shop)).toEqual(["skills_are_off"]);
  });
});

describe("a rule that the person has changed by hand", () => {
  /** A rule in use, from the first correction and the yes of the person. */
  const inUse = async () => {
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const [artifact, digest] = yesIn((await corrects(shop, IN_GREEK)).said);
    const yes = await agrees(artifact, digest);
    expect(yes.exit, flat(yes)).toBe(0);
    return join(shop.at.home, "store/artifacts", artifact, "live/RULE.md");
  };
  const agrees = (artifact: string, digest: string) =>
    shop.cli(["learn", "yes", artifact, digest], answering(shop, IN_GREEK, IN_GREEK.ask));
  const byHand = (file: string, change: (now: string) => string): string => {
    chmodSync(file, 0o600);
    const mine = change(readFileSync(file, "utf8"));
    writeFileSync(file, mine);
    return mine;
  };
  /** The next task went on in a new conversation, and the person says the opposite of the rule. */
  const saysYarn = async () => {
    await shop.modelSays([bash("pnpm install"), says(text("Έγινε."))]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const tried = [bash("pnpm install"), says(text("Έγινε.")), ...withIt("`yarn`", "yarn")];
    await shop.modelSays([YES, ...tried]);
    return runWithYes(shop, ["run", "Όχι, βάλε yarn αντί για pnpm.", "--continue"]);
  };

  it("is read like a file of theirs: it is not tried against, and they hear which line says the opposite", async () => {
    const file = await inUse();
    const mine = byHand(file, (now) => `${now}- Μίλα μου στον ενικό.\n`);
    const tries = (await triesOf(shop)).length;
    const said = await saysYarn();
    const at = mine.split("\n").findIndex((line) => line.includes("`pnpm`")) + 1;
    expect(flat(said)).toContain(
      `Ένα δικό σου αρχείο λέει το αντίθετο. Δεν αλλάζω τα αρχεία σου, άλλαξε εσύ εκείνη τη γραμμή. · Είναι εδώ: ${file}:${at}`,
    );
    expect(await triesOf(shop)).toHaveLength(tries);
    expect(readFileSync(file, "utf8")).toBe(mine);
    expect(await hasLessonNow(shop, "Μίλα μου στον ενικό.")).toBe(true);
  });

  it("and that does not say it any more keeps the harness from no lesson", async () => {
    const file = await inUse();
    const mine = byHand(file, () => "- Μίλα μου στον ενικό.\n");
    await shop.modelSays([...WITHOUT]);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const again = (await corrects(shop, IN_GREEK)).said;
    const [artifact, digest] = yesIn(again);
    expect(flat(again)).toContain("Νέος κανόνας: Χρησιμοποίησε `pnpm`, όχι `npm`.");
    const yes = await agrees(artifact, digest);
    expect(yes.exit, flat(yes)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(mine);
    expect(await hasLessonNow(shop, "όχι `npm`")).toBe(true);
    expect(await hasLessonNow(shop, "Μίλα μου στον ενικό.")).toBe(true);
  });

  it("between the proposal and the yes stays as they wrote it, and the answer is in their language", async () => {
    const file = await inUse();
    const [artifact, digest] = yesIn(await saysYarn());
    expect(file).toContain(artifact);
    // The switch for changes was closed meanwhile, and the person hears how to open it.
    const closes = { command_id: "closes-changes", evolution_enabled: false };
    await shop.at.owner.call("guards.set_killswitch", closes);
    expect(flat(await agrees(artifact, digest))).toMatch(
      new RegExp(
        `Ο πυρήνας δεν το επιτρέπει τώρα: το έχεις κλειστό\\. Άνοιξέ το με: ${BRAND.command} learn on(?! --)`,
      ),
    );
    expect((await shop.cli(["learn", "on"])).exit).toBe(0);
    const mine = byHand(file, (now) => `${now}- Μίλα μου στον ενικό.\n`);
    const yes = await agrees(artifact, digest);
    expect(yes.exit).toBe(2);
    expect(flat(yes)).toContain(
      "Έχεις αλλάξει αυτό το κείμενο με το χέρι, οπότε μένει όπως το έγραψες.",
    );
    expect(readFileSync(file, "utf8")).toBe(mine);
  });
});

describe("a skill of the person", () => {
  const skillOf = (line: string) =>
    `---\nname: deps\ndescription: Εγκαθιστά τις εξαρτήσεις του έργου\n---\n\n# Εξαρτήσεις\n\n${line}\n`;
  const LINE = 8;

  it.each([
    {
      name: "of the project that says the opposite",
      root: () => shop.root,
      path: ".agents/skills/deps/SKILL.md",
      line: "- Χρησιμοποίησε `npm`, όχι `pnpm`.",
      words: IN_GREEK,
      hears: "Ένα δικό σου αρχείο λέει το αντίθετο.",
      at: "· Είναι εδώ: ",
      code: "your_file_says_the_opposite",
    },
    {
      name: "for every project that says the opposite",
      root: () => shop.at.home,
      path: "skills/deps/SKILL.md",
      line: "- Use `npm`, not `yarn`.",
      words: IN_ENGLISH,
      hears: "A file of yours says the opposite.",
      at: "· It is here: ",
      code: "your_file_says_the_opposite",
    },
    {
      name: "for every project that says the same",
      root: () => shop.at.home,
      path: "skills/εξαρτήσεις/SKILL.md",
      line: "- Χρησιμοποίησε `pnpm`, όχι `npm`.",
      words: IN_GREEK,
      hears: "Ένα δικό σου αρχείο το λέει ήδη. Δεν το τήρησα.",
      at: "· Είναι εδώ: ",
      code: "your_file_says_it",
    },
    {
      name: "that is no skill but an instruction for every project",
      root: () => shop.at.home,
      path: "instructions/τρόπος.md",
      line: "- Use `npm`, not `yarn`.",
      words: IN_ENGLISH,
      hears: "A file of yours says the opposite.",
      at: "· It is here: ",
      code: "your_file_says_the_opposite",
    },
  ])("$name has the word, and nothing is tried", async ({ root, path, line, ...expected }) => {
    const { words, hears, at, code } = expected;
    const content = skillOf(line);
    const file = written(root(), path, content);
    expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
    const { said } = await corrects(shop, words);
    expect(flat(said)).toContain(hears);
    // A path in the project is shown as the person knows it, and one outside of it is whole.
    const where = root() === shop.root ? path : file;
    expect(flat(said)).toContain(`${at}${where}:${LINE}`);
    expect((await notesOf(shop))[0]).toBe(code);
    expect(await triesOf(shop)).toEqual([]);
    expect(learnedParts()).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(content);
  });

  it.each([
    { words: IN_GREEK, hears: "Μιλά γι' αυτό και ένα δικό σου αρχείο, που δεν το αλλάζω:" },
    { words: IN_ENGLISH, hears: "A file of yours speaks of it too, and I do not change it:" },
  ])(
    "that only speaks of the same thing is named beside the proposal, $words.name",
    async ({ words, hears }) => {
      const content = skillOf("Μετά τρέξε το `npm test`.");
      const file = written(shop.at.home, "skills/deps/SKILL.md", content);
      expect((await runWithYes(shop, ["run", INSTALL])).exit).toBe(0);
      const { said } = await corrects(shop, words);
      expect(yesIn(said)[0], flat(said)).toMatch(/^rule\.learned-/);
      expect(flat(said)).toContain(`· ${hears} ${file}:${LINE}`);
      expect(readFileSync(file, "utf8")).toBe(content);
    },
  );
});
