/**
 * `plugin bundle` and what is taken out of a bundle (plan §12 "Bundles", §16.5): the parts of one home as a folder, and in another home only those
 * that the person there has chosen. The program, both kernels, the scan of the export in Python and the files are real.
 * stands in: the word of the gate after a trial (`Changes`). Nothing else is replaced.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newFolder, removeFolders, writeFile } from "../../../organ-sdk/test/support/folder.ts";
import {
  entryOf,
  LICENSE_TEXT,
  PROFILE,
  skillEntry,
  writeIndex,
} from "../../../organ-sdk/test/support/place.ts";
import { Changes, ruleOf } from "../support/changes.ts";
import { changesOf, ECHO, isInStore, Strangers } from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";

const LONG = 600_000;
const [ID, SKILL, MODEL] = ["shared-echo", "skill.σημειώσεις", "profile.my-qwen"];
const PAGE =
  "---\nname: σημειώσεις\ndescription: Γράφει σύντομες σημειώσεις\n---\n\nΓράφε σύντομα.\n";
/** Of nobody: only the own list of this home has it. */
const NAME = "Παπαδόπουλος";
/** In pieces: a title that stands as a whole in the release, and so in this file, is public, and nobody looks for it. */
const NOTE = ["Τι μου είπε", "ο δικηγόρος", "χθες"].join(" ");
const [WRITE, EACH] = ["Write this folder?", "Does this profile leave?"];

const strangers = new Strangers();
let mine: Workshop;
let theirs: Workshop;
/** The files of the plugin as its author has given them. */
let files: readonly string[];

/** The files below a folder, each by its path. */
const filesIn = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((one) => !one.isDirectory())
    .map((one) => join(one.parentPath, one.name).slice(folder.length + 1))
    .sort();
const inOne = (said: string) => said.replace(/\s+/g, " ");
const bundle = (
  words: readonly string[],
  answers: { readonly each?: string; readonly write?: string } = {},
) =>
  mine.cli(["plugin", "bundle", ...words], {
    isTerminal: true,
    // A question that never comes would keep the ones after it waiting.
    interrupted: AbortSignal.timeout(120_000),
    // They are typed one after the other, so each has to belong to a question that comes.
    replies: [
      ...(words.includes(MODEL) ? [[EACH, answers.each ?? "y"] as const] : []),
      [WRITE, answers.write ?? "y"],
    ],
  });
const own = (home: Workshop, path: string) => join(home.at.home, path);

beforeAll(async () => {
  [mine, theirs] = [
    await Workshop.open({ keepsSecrets: true }),
    await Workshop.open({ keepsSecrets: true }),
  ];
  const changes = await Changes.in(mine);
  // The person there has switched new parts on.
  const there = await Changes.in(theirs);
  const learned = { "SKILL.md": PAGE.replace("σημειώσεις", "learned-notes") };
  await there.tried("cand-notes", "skill.learned-notes", learned);
  const place = newFolder();
  const folder = strangers.folder(ECHO, ID, (organ) => {
    organ.prompt_cost_tokens = 800;
  });
  for (const name of readdirSync(folder))
    writeFile(place, `${ID}/${name}`, readFileSync(join(folder, name)));
  writeFile(place, `${ID}/LICENSE`, LICENSE_TEXT);
  files = filesIn(join(place, ID));
  writeIndex(place, [entryOf(place, ID)]);
  const added = await mine.cli(["plugin", "add", place, ID], {
    isTerminal: true,
    replies: [["with these rights?", "y"]],
  });
  expect(added.exit, added.out + added.err).toBe(0);
  const [change] = await changesOf(mine, ID);
  await changes.wins(change?.candidate_id ?? "");
  await changes.taught("lesson-client", "rule.learned-client", ruleOf("Λέγε το όνομα του πελάτη"));
  expect(await changes.live("rule.learned-client")).not.toBe(null);

  writeFile(mine.at.home, "skills/σημειώσεις/SKILL.md", PAGE);
  writeFile(mine.at.home, "skills/σημειώσεις/LICENSE", LICENSE_TEXT);
  const profile = { ...PROFILE, status: "verified", evidence_run_id: "run-of-my-own" };
  writeFile(mine.at.home, "profiles/my-qwen.json", JSON.stringify(profile));
  // What never leaves: a note, a rule that was learned, and the list of what is private.
  writeFile(mine.at.home, "memory/10_episodic/a.md", `---\ntitle: ${NOTE}\n---\n`);
  writeFile(mine.at.home, "config/private-words.toml", `version = 1\nwords = ["${NAME}"]\n`);
}, LONG);
afterAll(async () => {
  strangers.close();
  removeFolders();
  await mine.close();
  await theirs.close();
});

describe("a setup leaves as a folder", () => {
  it(
    "says what could go, and nothing goes that has no name",
    async () => {
      const done = await mine.cli(["plugin", "bundle", "--json"]);
      expect(done.exit, done.err).toBe(0);
      expect(JSON.parse(done.out)).toEqual({
        parts: [
          { id: ID, sort: "plugin", about: "0.1.0" },
          { id: SKILL, sort: "skill", about: "Γράφει σύντομες σημειώσεις" },
          { id: MODEL, sort: "profile", about: "qwen3-coder 0123abcd" },
        ],
        problems: [],
      });
      writeFile(mine.at.home, "profiles/broken.json", "{}");
      const said = await mine.cli(["plugin", "bundle"]);
      expect(inOne(said.out)).toContain("profiles/broken.json cannot go");
      rmSync(own(mine, "profiles/broken.json"));
      expect(inOne(said.out)).toContain("Notes, conversations, learned rules and keys never go");
      const to = join(newFolder(), "out");
      for (const name of [
        "memory",
        "memory/10_episodic/a.md",
        "rule.learned",
        "config",
        "skill.other",
      ]) {
        const refused = await bundle([ID, name, "--to", to]);
        expect(refused.exit, name).toBe(2);
        expect(refused.err, name).toContain("ERR_NOT_FOUND");
        expect(refused.out, name).toBe("");
      }
      expect(existsSync(to)).toBe(false);
    },
    LONG,
  );

  it(
    "holds exactly the named parts, and a stranger can look at every one of them",
    async () => {
      const folder = newFolder();
      const to = join(folder, "δική μου");
      const done = await bundle([ID, SKILL, MODEL, "--to", to, "--license", "MIT"]);
      expect(done.exit, done.out + done.err).toBe(0);
      expect(filesIn(to)).toEqual([
        "hub.json",
        ...files.map((name) => `plugins/${ID}/${name}`),
        "profiles/my-qwen.json",
        "skills/σημειώσεις/LICENSE",
        "skills/σημειώσεις/SKILL.md",
      ]);
      expect(readdirSync(folder)).toEqual(["δική μου"]);
      // The profile goes by its model and version, and what a run of this home has proven stays here.
      const profile = readFileSync(join(to, "profiles/my-qwen.json"), "utf8");
      expect(JSON.parse(profile)).toEqual(PROFILE);
      const screen = inOne(done.err);
      expect(screen).toContain("for the model qwen3-coder, version 0123abcd");
      expect(screen).toContain("No program finds these, so read everything yourself");
      expect(screen.indexOf(EACH)).toBeLessThan(screen.indexOf(WRITE));
      expect(inOne(done.out)).toContain("Nothing was sent");

      const seen = await theirs.cli(["plugin", "look", to, "--json"]);
      expect(seen.exit, seen.err).toBe(0);
      const { plugins, texts } = JSON.parse(seen.out);
      expect(
        [...plugins, ...texts].map(({ id, stopped, concerns }) => [id, stopped, concerns]),
      ).toEqual([ID, SKILL, MODEL].map((id) => [id, null, []]));
    },
    LONG,
  );

  it(
    "a no to the profile keeps it here, a no to the folder keeps all, and nobody is no yes",
    async () => {
      const folder = newFolder();
      const without = await bundle([SKILL, MODEL, "--to", join(folder, "a"), "--license", "MIT"], {
        each: "n",
      });
      expect(without.exit, without.out + without.err).toBe(0);
      expect(filesIn(join(folder, "a"))).toEqual([
        ...["hub.json", "skills/σημειώσεις/LICENSE", "skills/σημειώσεις/SKILL.md"],
      ]);
      expect((await bundle([MODEL, "--to", join(folder, "b")], { each: "n" })).exit).toBe(3);
      expect((await bundle([MODEL, "--to", join(folder, "b")], { write: "n" })).exit).toBe(3);
      expect((await mine.cli(["plugin", "bundle", MODEL, "--to", join(folder, "b")])).exit).toBe(3);
      expect(readdirSync(folder)).toEqual(["a"]);
    },
    LONG,
  );

  it(
    "nothing is written when something private is in it, and the person reads where",
    async () => {
      const folder = newFolder();
      const page = own(mine, "skills/σημειώσεις/extra.md");
      const words = [SKILL, "--to", join(folder, "out"), "--license", "MIT"];
      for (const [text, rule] of [
        ["Το ζήτησε ο κ. Παπαδοπουλος.\n", "owner-data"],
        [`${NOTE.toUpperCase()}\n`, "owner-data"],
      ] as const) {
        writeFileSync(page, `# Και αυτό\n\n${text}`);
        const done = await bundle(words);
        expect(done.exit, done.out + done.err).not.toBe(0);
        const said = done.out + done.err + done.screen;
        expect(said).toContain("skills/σημειώσεις/extra.md:3");
        expect(said).toContain(rule);
        expect(said).toContain("ERR_PRIVATE_FOUND");
        expect(said).not.toMatch(/Παπαδ|δικηγ|ΔΙΚΗΓ/i);
        expect(said).not.toContain(WRITE);
      }
      // A key is seen by the look of a stranger already, and a program is no part of a text.
      for (const [name, text, code] of [
        ["extra.md", `api_key = "${"k".repeat(24)}"\n`, "ERR_SECRET"],
        ["run.sh", "echo\n", "ERR_RING_NOT_ALLOWED"],
      ] as const) {
        writeFileSync(page, "x\n");
        writeFile(mine.at.home, `skills/σημειώσεις/${name}`, text);
        const done = await bundle(words);
        expect(done.exit, name).toBe(2);
        expect(done.err, name).toContain(code);
      }
      expect(readdirSync(folder)).toEqual([]);
    },
    LONG,
  );

  it(
    "every file is named above the question, also one that nobody has thought of, and none is taken from a history",
    async () => {
      const folder = newFolder();
      const skill = own(mine, "skills/drafts");
      const page = PAGE.replace("σημειώσεις", "drafts");
      writeFile(skill, "SKILL.md", page);
      writeFile(skill, ".draft of a letter.txt", "x\n");
      const words = ["skill.drafts", "--to", join(folder, "out"), "--license", "MIT"];
      const no = await bundle(words, { write: "n" });
      expect(no.exit, no.out + no.err).toBe(3);
      const said = inOne(no.err);
      for (const name of [
        "hub.json",
        "skills/drafts/SKILL.md",
        "skills/drafts/.draft of a letter.txt",
      ])
        expect(said.indexOf(name), name).toBeGreaterThan(-1);
      expect(said.indexOf(".draft of a letter.txt")).toBeLessThan(said.indexOf(WRITE));

      // What git keeps of older versions would leave with it, also a file that was taken out again.
      const git = (...more: string[]) =>
        execFileSync("git", ["-C", skill, "-c", "user.name=t", "-c", "user.email=t", ...more]);
      git("init", "--quiet");
      git("add", ".");
      git("commit", "--quiet", "-m", "first");
      const refused = await bundle(words);
      expect([refused.exit, refused.screen.includes(WRITE)]).toEqual([2, false]);
      expect(inOne(refused.err)).toContain("the history of git lies in it (.git)");
      expect(readdirSync(folder)).toEqual([]);
      rmSync(skill, { recursive: true });
    },
    LONG,
  );

  it(
    "goes only to a new folder outside of the harness, with a licence for what is the person's",
    async () => {
      const folder = newFolder();
      mkdirSync(join(folder, "there"));
      for (const [words, code] of [
        [[MODEL, "--to", join(folder, "there")], "ERR_ALREADY_THERE"],
        [[MODEL, "--to", join(folder, "none/out")], "ERR_NO_FOLDER"],
        [[MODEL, "--to", own(mine, "out")], "ERR_IN_HOME"],
        [[SKILL, "--to", join(folder, "out")], "ERR_LICENSE"],
        [[SKILL, "--to", join(folder, "out"), "--license", "x\ny"], "ERR_LICENSE"],
      ] as const) {
        const done = await bundle(words);
        expect(done.exit, words.join(" ")).toBe(2);
        expect(done.err, words.join(" ")).toContain(code);
      }
      expect((await bundle([MODEL])).exit).toBe(2);
      const what = await mine.cli(["plugin", "bundle", "--to", join(folder, "out")]);
      expect([what.exit, what.err.includes("Name what goes")]).toEqual([2, true]);
      expect(filesIn(folder)).toEqual([]);
    },
    LONG,
  );
});

describe("a setup of somebody else", () => {
  const take = (place: string, id: string, reply: string | (() => string) = "y") =>
    theirs.cli(["plugin", "add", place, id], {
      isTerminal: true,
      interrupted: AbortSignal.timeout(300_000),
      replies: [[id === ID ? "with these rights?" : "Copy this one?", reply]],
    });
  /** A bundle of its own, so that no test waits for what another one has made. */
  async function aBundle(): Promise<string> {
    const to = join(newFolder(), "out");
    for (const name of ["extra.md", "run.sh"])
      rmSync(own(mine, `skills/σημειώσεις/${name}`), { force: true });
    const done = await bundle([ID, SKILL, MODEL, "--to", to, "--license", "MIT"]);
    expect(done.exit, done.out + done.err).toBe(0);
    return to;
  }

  it(
    "only what was chosen is taken, each part by its own way",
    async () => {
      const place = await aBundle();
      const no = await take(place, SKILL, "n");
      expect(no.exit, no.out + no.err).toBe(3);
      expect((await theirs.cli(["plugin", "add", place, SKILL])).exit).toBe(3);
      expect(existsSync(own(theirs, "skills"))).toBe(false);

      const skill = await take(place, SKILL);
      expect(skill.exit, skill.out + skill.err).toBe(0);
      expect(readFileSync(own(theirs, "skills/σημειώσεις/SKILL.md"), "utf8")).toBe(PAGE);
      expect(inOne(skill.err)).toContain("Nobody has judged it: no kit and no gate look at a text");
      expect(inOne(skill.err)).toContain("no proof that it is good: only known shapes");
      expect(existsSync(own(theirs, "profiles"))).toBe(false);
      expect(await isInStore(theirs, ID)).toBe(false);

      const profile = await take(place, MODEL);
      expect(profile.exit, profile.out + profile.err).toBe(0);
      expect(JSON.parse(readFileSync(own(theirs, "profiles/my-qwen.json"), "utf8"))).toEqual(
        PROFILE,
      );
      expect(await isInStore(theirs, ID)).toBe(false);

      // A plugin has the one way of a plugin: the kit, the yes, the gate. It is a candidate then, and in no use.
      const plugin = await take(place, ID);
      expect(plugin.exit, plugin.out + plugin.err).toBe(0);
      const { items } = await theirs.at.system.call("store.list_artifacts", { limit: 200 });
      expect(items.find(({ artifact_id }) => artifact_id === ID)?.current_sha256 ?? null).toBe(
        null,
      );
      expect((await changesOf(theirs, ID)).length).toBe(1);
    },
    LONG,
  );

  it(
    "nothing of the person is written over, and nothing comes that was not read",
    async () => {
      const place = await aBundle();
      const page = own(theirs, "skills/σημειώσεις/SKILL.md");
      writeFile(theirs.at.home, "skills/σημειώσεις/SKILL.md", `${PAGE}Και δικό μου.\n`);
      const taken = await take(place, SKILL);
      expect([
        taken.exit,
        inOne(taken.err).includes("nothing is written over what is yours"),
      ]).toEqual([2, true]);
      expect(readFileSync(page, "utf8")).toBe(`${PAGE}Και δικό μου.\n`);
      expect(inOne((await theirs.cli(["plugin", "look", place, SKILL])).out)).toContain(
        "you have ANOTHER one with this name",
      );

      // The same model under another name: two profiles for one model would leave open which one counts.
      rmSync(own(theirs, "profiles"), { recursive: true, force: true });
      writeFile(theirs.at.home, "profiles/of-mine.json", JSON.stringify(PROFILE));
      const second = await take(place, MODEL);
      expect([
        second.exit,
        inOne(second.err).includes("for this model already: profiles/of-mine.json"),
      ]).toEqual([2, true]);
      expect(readdirSync(own(theirs, "profiles"))).toEqual(["of-mine.json"]);

      // Between the question and the yes the file becomes another one.
      rmSync(own(theirs, "profiles"), { recursive: true });
      const file = join(place, "profiles/my-qwen.json");
      const changed = await take(place, MODEL, () => {
        writeFileSync(
          file,
          readFileSync(file, "utf8").replace('"parallelism": 2', '"parallelism": 8'),
        );
        return "y";
      });
      expect([changed.exit, changed.err.includes("is not what you have read")]).toEqual([2, true]);
      expect(existsSync(own(theirs, "profiles/my-qwen.json"))).toBe(false);
      expect((await take(place, "skill.none")).err).toContain("ERR_NOT_LISTED");

      // The name of a skill that comes with the harness, and the name of a part in the store: a copy would take the use of both away.
      const kept = join(newFolder(), "kept");
      mkdirSync(kept);
      const names = ["review-diff", "learned-notes"];
      for (const name of names)
        writeFile(kept, `skills/${name}/SKILL.md`, PAGE.replace("σημειώσεις", name));
      const skills = names.map((name) => skillEntry(kept, `skill.${name}`, `skills/${name}`));
      writeIndex(kept, [], [], { skills });
      for (const name of names) {
        const refused = await take(kept, `skill.${name}`);
        expect([refused.exit, refused.screen.includes("Copy this one?")], name).toEqual([2, false]);
        expect(existsSync(own(theirs, `skills/${name}`)), name).toBe(false);
      }
    },
    LONG,
  );
});
