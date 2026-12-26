import { describe, expect, it } from "vitest";
import { type Artifact, draftOf, textFor } from "../../src/learning/draft.ts";
import {
  type KeptLesson,
  LESSONS_FILE,
  readLessons,
  writeLessons,
} from "../../src/learning/kept.ts";
import { type Decision, placeFor } from "../../src/learning/place.ts";
import { claimOfText } from "../../src/learning/rule.ts";
import {
  isNewer,
  nextVersion,
  type OwnFile,
  RULE_FILE,
  type Shelf,
  type Shelved,
  SKILL_FILE,
  type Version,
} from "../../src/learning/shelf.ts";

const kept = (line: string, project_id = "demo"): KeptLesson => ({
  project_id,
  line,
  claim: claimOfText(line),
  test: { test_id: "lesson-1", request: "Install it.", needs_work: true, expects: [] },
  source: "session://session-1/0/entry-1",
  why: "nothing_fits",
});

/** What a model reads of an artifact in a project, as text. */
const textOf = (artifact: Artifact | null, project_id: string): string | null =>
  artifact === null ? null : textFor(artifact, project_id);
const textsOf = (
  { before, after }: { readonly before: Artifact | null; readonly after: Artifact },
  project_id: string,
) => ({ before: textOf(before, project_id), after: textOf(after, project_id) });

const rule = (id: string, lessons: KeptLesson[], version = "1.0.0"): Version => ({
  artifact_id: `rule.learned-${id}`,
  kind: "prompt_module",
  version,
  sha256: "a".repeat(64),
  files: new Map([
    [RULE_FILE, Buffer.from(lessons.map((lesson) => lesson.line).join("\n"))],
    [LESSONS_FILE, writeLessons(lessons)],
  ]),
  lessons,
});
const SKILL_TEXT = "---\nname: install\ndescription: x\n---\n\n# Install\n\n1. Run `npm ci`.\n";
const skill = (lessons: KeptLesson[] = [], text = SKILL_TEXT): Shelved => ({
  live: {
    artifact_id: "skill.install",
    kind: "skill",
    version: "1.0.0",
    sha256: null,
    files: new Map([
      [SKILL_FILE, Buffer.from(text)],
      ["references/a.md", Buffer.from("α")],
    ]),
    lessons,
  },
  waiting: null,
});
const live = (version: Version): Shelved => ({ live: version, waiting: null });
const waiting = (version: Version, now: Version | null = null): Shelved => ({
  live: now,
  waiting: version,
});

const RULE = "Use `pnpm`, not `npm`.";
const place = (
  learned: Shelved[],
  more: { found?: Shelved | "project" | null; own?: OwnFile[]; line?: string } = {},
): Promise<Decision> => {
  const shelf: Shelf = { learned: async () => learned, skillFor: async () => more.found ?? null };
  const claim = claimOfText(more.line ?? RULE);
  return placeFor(
    { claim, project_id: "demo", request: "Install it.", ownFiles: more.own ?? [] },
    shelf,
  );
};

describe("where a lesson belongs", () => {
  it("makes something new only when nothing fits, and says so", async () => {
    expect(await place([])).toEqual({ kind: "create", reason: "nothing_fits" });
    const other = live(rule("1", [kept("Answer in Greek.")]));
    expect(await place([other], { found: skill([], "Read the notes.") })).toEqual({
      kind: "create",
      reason: "nothing_fits",
    });
  });

  it("replaces the line that says the opposite, in the language of whoever said it", async () => {
    const old = kept("Χρησιμοποίησε `npm`, όχι `pnpm`.");
    const target = live(rule("1", [kept("Answer in Greek."), old]));
    expect(await place([target])).toEqual({
      kind: "update",
      reason: "says_the_opposite",
      target,
      replaces: [old],
    });
  });

  it("changes the rule on the same subject, and takes the old line away only when nothing is lost", async () => {
    const weak = kept("Do not use `npm`.");
    expect(await place([live(rule("1", [weak]))])).toMatchObject({
      reason: "same_subject",
      replaces: [weak],
    });
    const more = kept("When you write docs: do not use `npm`.");
    expect(await place([live(rule("1", [more]))])).toMatchObject({
      reason: "same_subject",
      replaces: [],
    });
  });

  it("replaces every line of that text that says the opposite", async () => {
    const lines = ["Use `npm`, not `pnpm`.", "Answer in Greek.", "Use `yarn`, not `pnpm`."];
    const old = rule(
      "1",
      lines.map((line) => kept(line)),
    );
    const draft = order(await place([live(old)]));
    expect(textOf(draft.guidance.after, "demo")).toBe(`- ${RULE}\n- Answer in Greek.`);
  });

  it("goes on when it is in use and a newer text that waits says the opposite", async () => {
    const now = rule("1", [kept(RULE)]);
    const next = rule("1", [kept("Use `npm`, not `pnpm`.")], "1.1.0");
    const decision = await place([waiting(next, now)]);
    expect(decision).toMatchObject({ kind: "update", reason: "says_the_opposite" });
    const draft = order(decision);
    expect(draft.version).toBe("1.2.0");
    // The text in use says it already, so the comparison is with the one that would take its place.
    expect(textsOf(draft.guidance, "demo")).toEqual({
      before: "- Use `npm`, not `pnpm`.",
      after: `- ${RULE}`,
    });
  });

  it("never goes into a skill that another project was taught", async () => {
    const text = "---\nname: learned-1\ndescription: x\n---\n\n1. Run `npm ci`.\n";
    const other = skill([kept("Run `npm ci`.", "other")], text);
    const found = {
      live: { ...(other.live as Version), artifact_id: "skill.learned-1" },
      waiting: null,
    };
    expect(await place([found], { found })).toEqual({ kind: "create", reason: "nothing_fits" });
  });

  it("goes to the skill for this kind of request when that speaks of the same thing", async () => {
    const found = skill();
    expect(await place([], { found })).toEqual({
      kind: "update",
      reason: "same_kind_of_work",
      target: found,
      replaces: [],
    });
    // A skill of the project is a file of the person.
    expect(await place([], { found: "project" })).toMatchObject({ kind: "create" });
  });

  it("writes nothing when the lesson is there or waits", async () => {
    const there = rule("1", [kept(RULE)]);
    expect(await place([live(there)])).toEqual({
      kind: "stop",
      reason: "already_known",
      where: "rule.learned-1",
    });
    expect(await place([waiting(there)])).toMatchObject({ reason: "already_waiting" });
    const older = rule("1", [kept("Use `npm`, not `pnpm`.")]);
    expect(await place([waiting({ ...there, version: "1.1.0" }, older)])).toMatchObject({
      reason: "already_waiting",
    });
  });

  it("leaves the word to a file of the person", async () => {
    const text = "# Rules\n\n- Be kind.\n- Always use npm, never pnpm.\n";
    expect(await place([], { own: [{ path: "AGENTS.md", text }] })).toEqual({
      kind: "stop",
      reason: "your_file_says_the_opposite",
      where: "AGENTS.md:4",
    });
    const same = "Κανόνες\nΧρησιμοποίησε pnpm, όχι npm.";
    expect(await place([], { own: [{ path: "SOUL.md", text: same }] })).toMatchObject({
      reason: "your_file_says_it",
      where: "SOUL.md:2",
    });
  });

  it("never looks at the rules of another project", async () => {
    const other = live(rule("1", [kept("Use `npm`, not `pnpm`.", "secret-project")]));
    expect(await place([other])).toEqual({ kind: "create", reason: "nothing_fits" });
  });
});

const order = (decision: Decision, line = RULE) => {
  if (decision.kind === "stop") throw new Error("nothing to draft");
  return draftOf({ lesson: kept(line), decision, language: "en", skill: null });
};

describe("the new version", () => {
  it("of a new rule has its text, its test and its source, and names no older one", async () => {
    const draft = order(await place([]));
    expect(draft).toMatchObject({ kind: "prompt_module", version: "1.0.0", live: null });
    expect(draft.artifact_id).toMatch(/^rule\.learned-[0-9a-f]{16}$/);
    expect(textsOf(draft.guidance, "demo")).toEqual({ before: null, after: `- ${RULE}` });
    expect(readLessons(draft.files.get(LESSONS_FILE))).toEqual([kept(RULE)]);
    expect(order(await place([])).artifact_id).toBe(draft.artifact_id);
  });

  it("of a rule changes the one line and keeps the others", async () => {
    const old = rule("1", [kept("Answer in Greek."), kept("Use `npm`, not `pnpm`.")], "1.4.2");
    const draft = order(await place([live(old)]));
    expect(draft).toMatchObject({
      artifact_id: "rule.learned-1",
      version: "1.5.0",
      live: { version: "1.4.2", sha256: old.sha256 },
    });
    expect(textOf(draft.guidance.after, "demo")).toBe(`- Answer in Greek.\n- ${RULE}`);
  });

  it("goes on from the one that waits, and is compared with the one in use", async () => {
    const now = rule("1", [kept("Use `yarn`, not `npm`.")], "1.0.0");
    const next = rule("1", [kept("Use `npm`, not `pnpm`.")], "1.1.0");
    const draft = order(await place([waiting(next, now)]));
    expect(draft).toMatchObject({ version: "1.2.0", live: { version: "1.0.0" } });
    expect(textOf(draft.guidance.before, "demo")).toContain("yarn");
  });

  it("of a skill adds one section, keeps every other file, and counts only in this project", async () => {
    const draft = order(await place([], { found: skill() }));
    expect(draft).toMatchObject({ artifact_id: "skill.install", version: "1.1.0", live: null });
    const text = draft.files.get(SKILL_FILE)?.toString("utf8") ?? "";
    expect(text.startsWith(SKILL_TEXT.trimEnd())).toBe(true);
    expect(text).toContain(`## Learned from corrections`);
    expect(text).toContain(`- In the project \`demo\`: ${RULE}`);
    expect(draft.files.get("references/a.md")?.toString()).toBe("α");
    const lessons = readLessons(draft.files.get(LESSONS_FILE));
    const again = order(
      { kind: "update", reason: "same_kind_of_work", target: skill(lessons, text), replaces: [] },
      "Answer in Greek.",
    );
    const second = again.files.get(SKILL_FILE)?.toString("utf8") ?? "";
    expect(second.split("## Learned from corrections")).toHaveLength(2);
    expect(second).toContain("Use `pnpm`");
    expect(second).toContain("Answer in Greek.");
  });
});

describe("what a project may read of a learned text", () => {
  it("is a rule or a line of its own, and never one of another project", async () => {
    const lessons = [kept(RULE), kept("Answer in Greek.", "other")];
    const both = rule("1", lessons);
    expect(textFor(both, "demo")).toBe(`- ${RULE}`);
    expect(textFor(both, "third")).toBeNull();
    const found = skill();
    const first = order(await place([], { found }));
    const more = {
      live: { ...(found.live as Version), files: first.files, lessons: [lessons[0] as KeptLesson] },
      waiting: null,
    };
    const second = draftOf({
      lesson: kept("Answer in Greek.", "other"),
      decision: { kind: "update", reason: "same_kind_of_work", target: more, replaces: [] },
      language: "en",
      skill: null,
    });
    const text = second.files.get(SKILL_FILE)?.toString("utf8") ?? "";
    expect(text).toContain("`demo`");
    expect(textOf(second.guidance.after, "other")).not.toContain("`demo`");
    expect(textOf(second.guidance.after, "other")).toContain(
      "- In the project `other`: Answer in Greek.",
    );
    // In a project that has taught nothing the skill reads as it did before.
    const version = { ...(found.live as Version), files: second.files };
    expect(textFor(version, "third")).toBe("# Install\n\n1. Run `npm ci`.");
    expect(textFor({ ...version, artifact_id: "skill.learned-1" }, "third")).toBeNull();
  });
});

describe("versions and kept lessons", () => {
  it("are ordered by number", () => {
    expect(isNewer("1.10.0", "1.9.9")).toBe(true);
    expect(isNewer("1.0.0", "1.0.0")).toBe(false);
    expect(isNewer("0.9.0", "1.0.0")).toBe(false);
    expect(nextVersion("2.3.4")).toBe("2.4.0");
  });

  it("are refused in a form that we do not know", () => {
    for (const text of [
      "{",
      "[]",
      "null",
      '{"format":2,"lessons":[]}',
      '{"format":1,"lessons":[{}]}',
    ]) {
      expect(() => readLessons(Buffer.from(text))).toThrow(
        expect.objectContaining({ code: "ERR_LEARN_LESSONS" }),
      );
    }
    expect(readLessons(undefined)).toEqual([]);
  });
});
