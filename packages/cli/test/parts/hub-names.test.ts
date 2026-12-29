/**
 * What a place of somebody else can take from a person by a name, and what the person is told about it (plan §12, §16.5): the real program, the real
 * kernel, the real folders. A name counts as the same when only capitals, accents or the signs between its words differ, as when a run looks for it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readOwn } from "@harness/importers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { goodSkill } from "../../../organ-sdk/test/support/fixtures.ts";
import { newFolder, removeFolders, writeFile } from "../../../organ-sdk/test/support/folder.ts";
import {
  entryOf,
  LICENSE_TEXT,
  PROFILE,
  profileEntry,
  skillEntry,
  writeIndex,
} from "../../../organ-sdk/test/support/place.ts";
import { spelledIn } from "../../src/tui/words.ts";
import { Changes } from "../support/changes.ts";
import { GREEK } from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";

const LONG = 600_000;
const [COPY, GREEK_COPY] = ["Copy this one?", "Να αντιγραφεί;"];
let shop: Workshop;
/** A place with skills of these names, and one profile. */
let place: string;

const pageOf = (name: string, body = "Γράφε σύντομα.") =>
  `---\nname: ${name}\ndescription: Γράφει σημειώσεις\n---\n\n${body}\n`;
const NAMES = ["my_notes", "Review_Diff", "fresh", "σημειώσεις", "plan"];

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  // New parts are switched on, so nothing but the name is in the way of a plugin.
  await Changes.in(shop);
  writeFile(shop.at.home, "skills/my-notes/SKILL.md", pageOf("my-notes", "Δικό μου."));
  place = newFolder();
  for (const name of NAMES) {
    writeFile(place, `${name}/SKILL.md`, pageOf(name));
    writeFile(place, `${name}/LICENSE`, LICENSE_TEXT);
  }
  writeFile(shop.at.home, "commands/plan.md", "Γράψε ένα πλάνο για $ARGUMENTS.");
  writeFile(place, "my-qwen.json", JSON.stringify(PROFILE));
  writeFile(place, "old.json", JSON.stringify({ ...PROFILE, status: "retired" }));
  writeIndex(place, [], [{ id: "skill.fresh-2", version: null, pin: null, why: "x" }], {
    skills: NAMES.map((name) => skillEntry(place, `skill.${name}`, name)),
    profiles: [
      profileEntry(place, "profile.old", "old.json"),
      profileEntry(place, "profile.my-qwen", "my-qwen.json"),
    ],
  });
}, LONG);
afterAll(async () => {
  removeFolders();
  await shop.close();
});

const inOne = (said: string) => said.replace(/\s+/g, " ");
const take = (id: string, question = COPY, env = {}) =>
  shop.cli(["plugin", "add", place, id], {
    env: { ...shop.env, ...env },
    isTerminal: true,
    interrupted: AbortSignal.timeout(120_000),
    replies: [[question, "y"]],
  });
const look = (...words: string[]) => shop.cli(["plugin", "look", ...words]);
const ownSkills = async () => (await readOwn(shop.at.home)).skills.map(({ name }) => name);

describe("a skill of a place", () => {
  it(
    "never takes the use of a skill of the person away by a name that counts as the same",
    async () => {
      const seen = await look(place, "skill.my_notes");
      expect(seen.exit, seen.out).toBe(1);
      expect(inOne(seen.out)).toContain("skills/my-notes counts as the same name");
      expect(inOne(seen.out)).not.toContain("you have none with this name");
      expect(seen.out).not.toContain("plugin add");
      const done = await take("skill.my_notes");
      expect([done.exit, done.screen.includes(COPY)]).toEqual([2, false]);
      expect(await ownSkills()).toEqual(["my-notes"]);
      // The same for a skill that comes with the harness, in another spelling too.
      const ours = await take("skill.Review_Diff");
      expect([ours.exit, ours.screen.includes(COPY)]).toEqual([2, false]);
      expect(inOne(ours.err)).toContain("comes with the harness");
      expect((await look(place, "skill.Review_Diff")).exit).toBe(1);
      expect(readdirSync(join(shop.at.home, "skills"))).toEqual(["my-notes"]);
    },
    LONG,
  );

  it(
    "the question says that nobody has judged it, and a run reads it only by its name",
    async () => {
      const done = await take("skill.fresh");
      expect(done.exit, done.out + done.err).toBe(0);
      const asked = inOne(done.err);
      expect(asked).toContain("Nobody has judged it: no kit and no gate look at a text");
      expect(asked).toContain("A run reads it only when you call it: /own:fresh");
      expect(asked).not.toContain("every later run");
      // The text itself stands above the question, as with `import home`, and no line of it can pass for one of ours.
      expect(done.err).toContain("  │ description: Γράφει σημειώσεις\n");
      expect(done.err.indexOf("  │ Γράφε σύντομα.")).toBeLessThan(done.err.indexOf("Nobody has"));
      expect(await ownSkills()).toEqual(["fresh", "my-notes"]);
      // That is so: the goal of a run has its words when the person calls it, and not otherwise.
      const project = newFolder();
      const goalOf = async (text: string) => (await spelledIn(text, project, shop.at.home)).goal;
      expect(await goalOf("/own:fresh για σήμερα")).toContain("Γράφε σύντομα.");
      expect(await goalOf("Γράψε σημειώσεις")).toBe("Γράψε σημειώσεις");
    },
    LONG,
  );

  it(
    "that is longer than a screen says that there is more, and where",
    async () => {
      const long = newFolder();
      const lines = Array.from({ length: 300 }, (_, at) => `Γραμμή ${at}.`).join("\n");
      writeFile(long, "s/SKILL.md", pageOf("long-one", `${lines}\nNothing was found.`));
      writeFile(long, "s/LICENSE", LICENSE_TEXT);
      writeIndex(long, [], [], { skills: [skillEntry(long, "skill.long-one", "s")] });
      const no = await shop.cli(["plugin", "add", long, "skill.long-one"], {
        isTerminal: true,
        interrupted: AbortSignal.timeout(120_000),
        replies: [[COPY, "n"]],
      });
      expect(no.exit, no.out + no.err).toBe(3);
      expect(no.err).toContain("  │ Γραμμή 20.");
      expect(no.err).not.toContain("Γραμμή 290.");
      expect(inOne(no.err)).toContain("There is more of it than fits here. Read the rest in");
      // Whoever is no person gets no word of it: it can be a model.
      const nobody = await shop.cli(["plugin", "add", long, "skill.long-one"]);
      expect([nobody.exit, (nobody.out + nobody.err).includes("Γραμμή 20.")]).toEqual([3, false]);
      expect(await ownSkills()).not.toContain("long-one");
    },
    LONG,
  );

  it(
    "is found by its Greek name in either form of its letters",
    async () => {
      expect((await look(place, "skill.σημειώσεις".normalize("NFD"))).exit).toBe(0);
      const done = await take("skill.σημειώσεις".normalize("NFD"), GREEK_COPY, GREEK);
      expect(done.exit, done.out + done.err).toBe(0);
      expect(inOne(done.err)).toContain("Δεν το έχει κρίνει κανείς");
      expect(await ownSkills()).toContain("σημειώσεις");
      // It is there now, so `plugin add` would refuse it, and the look does not offer it a second time.
      const again = await look(place, "skill.σημειώσεις".normalize("NFD"));
      expect([again.exit, /plugin add|A yes copies/.test(again.out)]).toEqual([1, false]);
      expect(inOne(again.out)).toContain("you have this very one already");
    },
    LONG,
  );
});

describe("a skill of a place with the name of a command of the person", () => {
  it(
    "does not come, because the name would always call the command",
    async () => {
      const seen = await look(place, "skill.plan");
      expect(seen.exit, seen.out).toBe(1);
      expect(inOne(seen.out)).toContain("/own:plan calls your commands/plan.md");
      const done = await take("skill.plan");
      expect(done.exit, done.out + done.err).toBe(2);
      expect(done.err).not.toContain(COPY);
      expect(inOne(done.err)).toContain("Nothing was copied");
      expect(done.out).toBe("");
      expect(existsSync(join(shop.at.home, "skills/plan"))).toBe(false);
      expect(inOne((await take("skill.plan", GREEK_COPY, GREEK)).err)).toContain(
        "το /own:plan καλεί το δικό σου commands/plan.md",
      );
    },
    LONG,
  );
});

describe("a profile of a place", () => {
  it(
    "does not come when it says of itself that it is retired: no run would follow it",
    async () => {
      const seen = await look(place, "profile.old");
      expect(seen.exit, seen.out).toBe(1);
      expect(inOne(seen.out)).toContain("it is retired");
      const done = await take("profile.old");
      expect(done.exit, done.out + done.err).toBe(2);
      expect(done.err).not.toContain(COPY);
      expect(existsSync(join(shop.at.home, "profiles/old.json"))).toBe(false);
    },
    LONG,
  );

  it(
    "comes beside a retired one of the person for the same model, which no run follows",
    async () => {
      writeFile(
        shop.at.home,
        "profiles/mine.json",
        JSON.stringify({ ...PROFILE, status: "retired" }),
      );
      const seen = await look(place, "profile.my-qwen");
      expect(seen.exit, seen.out).toBe(0);
      expect(inOne(seen.out)).not.toContain("for this model already");
    },
    LONG,
  );

  it(
    "is asked for with what it does: every run with that model works with it",
    async () => {
      const done = await take("profile.my-qwen");
      expect(done.exit, done.out + done.err).toBe(0);
      const asked = inOne(done.err);
      expect(asked).toContain("Nobody has judged it");
      expect(asked).toContain("every run with this version of the model works with it");
      expect(asked).toContain("before what was measured here");
      expect(existsSync(join(shop.at.home, "profiles/my-qwen.json"))).toBe(true);
      expect(JSON.parse(readFileSync(join(shop.at.home, "profiles/my-qwen.json"), "utf8"))).toEqual(
        PROFILE,
      );
    },
    LONG,
  );
});

describe("a plugin of a place", () => {
  const withPlugin = (folder: string, organ_id: string) =>
    goodSkill(folder, { organ_id }, { LICENSE: LICENSE_TEXT });

  it(
    "with the name of a part of the harness cannot be added, and the look says so",
    async () => {
      const ids = ["skill.review-diff", "rule.of-somebody", "flags.more"];
      const kept = newFolder();
      for (const id of ids) withPlugin(join(kept, id), id);
      writeIndex(
        kept,
        ids.map((id) => entryOf(kept, id)),
      );
      const all = await look(kept);
      expect(all.exit, all.err).toBe(0);
      expect(inOne(all.out).split("its name belongs to the harness itself")).toHaveLength(4);
      for (const id of ids) {
        const one = await look(kept, id);
        expect([one.exit, one.out.includes("plugin add")], id).toEqual([1, false]);
      }
      const json = await look(kept, "--json");
      const { plugins } = JSON.parse(json.out) as { plugins: { standing: string }[] };
      expect(plugins.map(({ standing }) => standing)).toEqual(["kept", "kept", "kept"]);
    },
    LONG,
  );

  it(
    "in a list without a mark says that nothing found is no proof",
    async () => {
      const clean = newFolder();
      withPlugin(join(clean, "one"), "one-clean-plugin");
      writeIndex(clean, [entryOf(clean, "one")]);
      expect(inOne((await look(clean)).out)).toContain(
        "Where nothing stands below a name, nothing was found, and that is no proof that it is good",
      );
    },
    LONG,
  );

  it(
    "beside an index is not added when nobody has seen it",
    async () => {
      const both = newFolder();
      withPlugin(both, "at-the-root");
      withPlugin(join(both, "inner"), "inner-plugin");
      writeIndex(both, [entryOf(both, "inner")]);
      expect((await look(both)).out).not.toContain("at-the-root");
      const done = await shop.cli(["plugin", "add", both, "--license", "MIT"]);
      expect([done.exit, done.err.includes("plugin look PLACE")], done.err).toEqual([2, true]);
    },
    LONG,
  );
});
