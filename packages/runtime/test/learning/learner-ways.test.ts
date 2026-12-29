/** The other ways to a lesson in the real kernel: `/learn`, a hard task, a change taken back; and what is there already. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { LESSONS_FILE } from "../../src/learning/kept.ts";
import type { Learned } from "../../src/learning/learned.ts";
import { SKILL_FILE } from "../../src/learning/shelf.ts";
import { digestsBelow } from "../../src/learning/undone.ts";
import { type KernelHome, kernelHome } from "../support/kernel-run.ts";
import { closeReplays } from "../support/replay.ts";
import {
  artifactsOf,
  correctedIn,
  endOf,
  HARD,
  HARD_HABIT,
  habit,
  hardShop,
  INSTALL,
  learnerFor,
  memoryProgram,
  never,
  notedIn,
  PNPM,
  pnpm,
  promoted,
  rulesIn,
  runs,
  switches,
  Talk,
  versionsOf,
} from "./kernel-support.ts";
import { answers, edit, type Habit } from "./support.ts";

let at: KernelHome;
const folders: string[] = [];
const corrected = (project: string, words?: string) => correctedIn(at, project, words);
const rulesOf = (project: string) => rulesIn(at, project);
/** No proposal, and nothing in the store. */
const nothingIn = async (learned: Learned, project: string) => {
  expect(learned.proposal).toBeNull();
  expect(await rulesOf(project)).toEqual([]);
};

beforeAll(async () => {
  at = await kernelHome();
  await switches(at, true);
});
afterEach(closeReplays);
afterAll(async () => {
  await endOf(at);
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe("/learn", () => {
  it("needs no flag, and takes the newest correction", async () => {
    const talk = await corrected("learn-newest");
    await talk.say("Ωραία. Δείξε μου το README.", [answers("Ορίστε.")]);
    const { learner } = learnerFor(at, "learn-newest", pnpm, { flags: [] });
    expect(await learner.learn(talk, "", never)).toMatchObject({
      code: "proposed",
      way: "learn",
      proposal: { line: PNPM, test: { request: INSTALL } },
    });
  });

  it("takes a focus that is the lesson itself", async () => {
    const talk = new Talk(at, "learn-focus");
    await talk.say(INSTALL, runs("npm install")());
    const { learner } = learnerFor(at, "learn-focus", pnpm);
    const learned = await learner.learn(talk, "χρησιμοποίησε pnpm, όχι npm", never);
    expect(learned).toMatchObject({ code: "proposed", proposal: { line: PNPM } });
  });

  it.each([
    ["χρησιμοποίησε pnpm, όχι npm", "Τίποτα από όσα έκανα"],
    ["use pnpm, not npm", "Nothing that I did in this conversation went against this"],
    ["Μην αγγίζεις ποτέ το package.json", "Τίποτα από όσα έκανα"],
  ])(
    "says why a rule that nothing went against is not tried, and what the person can do: %s",
    async (focus, says) => {
      const name = `learn-kept-${focus.length}`;
      const talk = new Talk(at, name);
      await talk.say("Τρέξε τα tests.", runs("pnpm test")());
      const { learner } = learnerFor(at, name, pnpm);
      const learned = await learner.learn(talk, focus, never);
      expect(learned).toMatchObject({ code: "nothing_against_it", way: "learn", proposal: null });
      expect(learned.explanation).toContain(says);
      expect(learned.explanation).toContain("AGENTS.md");
      await nothingIn(learned, name);
    },
  );

  it("takes a focus that says what it is about", async () => {
    const talk = await corrected("learn-about");
    const { learner } = learnerFor(at, "learn-about", pnpm);
    expect((await learner.learn(talk, "τη βάση δεδομένων", never)).code).toBe("nothing_to_learn");
    expect((await learner.learn(talk, "τις εξαρτήσεις", never)).code).toBe("proposed");
  });

  it("says so when there is nothing", async () => {
    const talk = new Talk(at, "learn-nothing");
    await talk.say(INSTALL, runs("pnpm install")());
    const noted = await notedIn(at.system, "nothing_to_learn");
    const { learner } = learnerFor(at, "learn-nothing", pnpm);
    const learned = await learner.learn(talk, "", never);
    expect(learned).toMatchObject({ code: "nothing_to_learn", way: "learn" });
    expect(await notedIn(at.system, "nothing_to_learn")).toBe(noted + 1);
    expect((await learner.learn({ runs: [] }, "τίποτα", never)).code).toBe("nothing_to_learn");
    await nothingIn(learned, "learn-nothing");
  });
});

describe("a hard task that worked in the end", () => {
  it("becomes a skill draft with the step that made the difference", async () => {
    const talk = new Talk(at, "hard");
    await talk.say("Χτίσε το project.", HARD, { shop: hardShop() });
    // In the rooms the first `make all` fails too.
    const { learner } = learnerFor(at, "hard", { ...HARD_HABIT, shop: hardShop });
    const learned = await learner.watch(talk, never);
    expect(learned).toMatchObject({
      code: "proposed",
      way: "experience",
      reason: "hard_task",
      proposal: {
        kind: "skill",
        is_new: true,
        reason: "nothing_fits",
        line: "Πριν από το `make all` τρέξε `make gen`.",
      },
    });
    const [version] = await versionsOf(at, learned.proposal?.artifact_id ?? "");
    const text = version?.texts[SKILL_FILE] ?? "";
    expect(text).toContain("1. Τρέξε `make gen`. Αυτό έκανε τη διαφορά.\n2. Τρέξε `make all`.");
    expect(text).toContain("## Έλεγχος");
    expect(text).toContain("απέτυχε 2 φορές");
    expect((await learner.watch(talk, never)).code).toBe("already_waiting");
  });

  it("is a skill that the memory program can read", async () => {
    const program = memoryProgram(at.home);
    try {
      const listed = (await artifactsOf(at.system)).find((item) =>
        item.artifact_id.startsWith("skill.learned-"),
      );
      const { artifact_id = "" } = listed ?? {};
      const [version] = await versionsOf(at, artifact_id);
      at = { ...at, kernel: await promoted(at, artifact_id, version?.manifest.sha256 ?? "") };
      const opened = await program.open(artifact_id, "");
      expect(opened).toMatchObject({ source: "installed", files: [LESSONS_FILE] });
    } finally {
      await program.close();
    }
  });
});

describe("what is there comes first", () => {
  it("a rule in use that says the opposite gets a new version", async () => {
    const first = await corrected("live");
    const learned = await learnerFor(at, "live", pnpm).learner.watch(first, never);
    const { artifact_id = "", sha256 = "" } = learned.proposal ?? {};
    at = { ...at, kernel: await promoted(at, artifact_id, sha256) };
    // The rule is in use now, and the harness did not keep to it. A second one would not help.
    const known = await learnerFor(at, "live", pnpm).learner.watch(await corrected("live"), never);
    expect(known).toMatchObject({ code: "already_known", where: artifact_id, proposal: null });
    // The person wants something else.
    const NPM = "Χρησιμοποίησε `npm`, όχι `pnpm`.";
    const talk = new Talk(at, "live");
    await talk.say(INSTALL, runs("pnpm install")());
    await talk.say("Όχι pnpm, npm.", runs("npm install")());
    const back = learnerFor(at, "live", habit(NPM, "npm install", "pnpm install"));
    const second = await back.learner.watch(talk, never);
    expect(second).toMatchObject({
      code: "proposed",
      proposal: {
        artifact_id,
        version: "1.1.0",
        is_new: false,
        reason: "says_the_opposite",
        instead_of: [PNPM],
      },
    });
    // The replay before the change has the rule that is in use.
    expect(back.prompts[0]).toContain(PNPM);
    const newest = (await versionsOf(at, artifact_id)).at(-1);
    expect(newest?.manifest).toMatchObject({ previous_version: "1.0.0", previous_sha256: sha256 });
    const listed = (await artifactsOf(at.system)).find((item) => item.artifact_id === artifact_id);
    expect(listed?.current_sha256).toBe(sha256);
    // Back to the first lesson. It is in use, but the text that waits would take it away, and the last word of the person counts.
    const third = await learnerFor(at, "live", pnpm).learner.watch(await corrected("live"), never);
    expect(third).toMatchObject({
      code: "proposed",
      proposal: { artifact_id, version: "1.2.0", line: PNPM, instead_of: [NPM] },
    });
  });

  it("the skill for this kind of work gets the line, when it speaks of the same thing", async () => {
    const program = memoryProgram(at.home);
    try {
      const talk = new Talk(at, "skill");
      const wrong = "git log --oneline -10";
      const right = "git log -5";
      await talk.say("Γράψε ένα commit message για τις αλλαγές.", runs(wrong)());
      await talk.say(`Όχι \`${wrong}\`, βάλε \`${right}\`.`, runs(right)());
      const line = `Χρησιμοποίησε \`${right}\`, όχι \`${wrong}\`.`;
      const { learner } = learnerFor(at, "skill", habit(line, right, wrong), { skills: program });
      const learned = await learner.watch(talk, never);
      expect(learned).toMatchObject({
        code: "proposed",
        proposal: {
          artifact_id: "skill.commit-message",
          version: "1.1.0",
          kind: "skill",
          is_new: false,
          reason: "same_kind_of_work",
          line,
        },
      });
      expect(learned.explanation).toContain("skill για αυτό το είδος δουλειάς");
      const [version] = await versionsOf(at, "skill.commit-message");
      expect(version?.texts[SKILL_FILE]).toContain(`- Στο project \`skill\`: ${line}`);
      expect(version?.texts[SKILL_FILE]).toContain("name: commit-message");
      expect(Object.keys(version?.texts ?? {})).toContain("examples.toml");
    } finally {
      await program.close();
    }
  });

  it("a skill that its person has locked keeps its text, and the line becomes a rule of its own", async () => {
    const program = memoryProgram(at.home);
    const person = memoryProgram(at.home, { asOwner: true });
    try {
      const before = await versionsOf(at, "skill.commit-message");
      await person.ask("pin_skill", { skill: "skill.commit-message", pinned: true });
      const talk = new Talk(at, "locked");
      const wrong = "git log --oneline -10";
      const right = "git log -5";
      await talk.say("Γράψε ένα commit message για τις αλλαγές.", runs(wrong)());
      await talk.say(`Όχι \`${wrong}\`, βάλε \`${right}\`.`, runs(right)());
      const line = `Χρησιμοποίησε \`${right}\`, όχι \`${wrong}\`.`;
      const { learner } = learnerFor(at, "locked", habit(line, right, wrong), { skills: program });
      expect(await learner.watch(talk, never)).toMatchObject({
        code: "proposed",
        proposal: { kind: "prompt_module", is_new: true, reason: "nothing_fits", line },
      });
      expect(await versionsOf(at, "skill.commit-message")).toEqual(before);
    } finally {
      await person.ask("pin_skill", { skill: "skill.commit-message", pinned: false });
      await person.close();
      await program.close();
    }
  });
});

describe("a change that the person took back", () => {
  const text = 'import axios from "axios";';
  const files = async (project: string) => {
    const root = await mkdtemp(join(tmpdir(), "learn-"));
    folders.push(root);
    await writeFile(join(root, "note.md"), "παλιό κείμενο");
    const talk = new Talk(at, project);
    await talk.say("Write a client.", [edit("note.md", text), answers("Done.")]);
    return { root, talk };
  };

  it("teaches with the words that come with it, and alone it is only noted", async () => {
    const { root, talk } = await files("undone");
    // The harness wrote into its own world. On the disk is the old text, as after an undo in an editor.
    const { learner } = learnerFor(at, "undone", pnpm, { digestNow: digestsBelow(root) });
    expect(await learner.undoneBefore(talk.runs[0] ?? "")).toEqual(["note.md"]);
    await talk.say("What time is it?", [answers("Late.")]);
    expect(await learner.watch(talk, never)).toMatchObject({
      code: "nothing_to_learn",
      reason: "took_the_change_back",
    });
    const more = await files("undone-words");
    await more.talk.say("Without axios.", [answers("ok")]);
    const rule = "For a request such as “Write a client.”: do not use `axios`.";
    const habits: Habit = {
      knows: [rule],
      taught: () => [edit("note.md", "fetch"), answers("ok")],
      otherwise: () => [edit("note.md", text), answers("ok")],
    };
    const second = learnerFor(at, "undone-words", habits, { digestNow: digestsBelow(more.root) });
    expect(await second.learner.watch(more.talk, never)).toMatchObject({
      code: "proposed",
      proposal: { line: rule },
    });
  });

  it("is none when the file has what the harness wrote", async () => {
    const { root, talk } = await files("kept");
    await writeFile(join(root, "note.md"), text);
    await talk.say("What time is it?", [answers("Late.")]);
    const { learner } = learnerFor(at, "kept", pnpm, { digestNow: digestsBelow(root) });
    expect(await learner.undoneBefore(talk.runs[0] ?? "")).toEqual([]);
    expect((await learner.watch(talk, never)).code).toBe("no_correction");
  });
});
