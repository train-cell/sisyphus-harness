/** Makes the new version of a rule or a skill out of a lesson. It is only text here, and nothing is written yet. */
import { canonicalSha256 } from "@harness/protocol";
import { type KeptLesson, LESSONS_FILE, readLessons, writeLessons } from "./kept.ts";
import type { Language } from "./lesson.ts";
import { type Decision, newestOf } from "./place.ts";
import {
  type Files,
  type Kind,
  nextVersion,
  RULE_FILE,
  RULE_PREFIX,
  SKILL_FILE,
  SKILL_PREFIX,
  type Version,
} from "./shelf.ts";

/** A skill that a hard task gives, before it has a name. */
export interface SkillText {
  /** What the skill is for, in one line. */
  readonly description: string;
  readonly body: string;
}

export interface Draft {
  readonly artifact_id: string;
  readonly kind: Kind;
  readonly version: string;
  readonly files: Files;
  /** The version in use, which a rollback goes back to. */
  readonly live: { readonly version: string; readonly sha256: string } | null;
  /** What the harness reads now in this project, and what it would read. */
  readonly guidance: { readonly before: Artifact | null; readonly after: Artifact };
}

export interface DraftOrder {
  readonly lesson: KeptLesson;
  readonly decision: Exclude<Decision, { kind: "stop" }>;
  readonly language: Language;
  /** Given for a lesson that becomes a skill of its own when nothing fits. */
  readonly skill: SkillText | null;
  /** The names that the store has already. */
  readonly taken?: ReadonlySet<string>;
}

export function draftOf({ lesson, decision, language, skill, taken }: DraftOrder): Draft {
  if (decision.kind === "create") return newDraft(lesson, skill, taken ?? new Set());
  const { target, replaces } = decision;
  const { live } = target;
  const base = newestOf(target);
  // The text in use may say the lesson already, and a newer one that waits takes it back. Then that one is what would be read.
  const isTakenBack = live !== null && linesOf(live, lesson.project_id).includes(lesson.line);
  const lessons = replaced(base.lessons, replaces, lesson);
  const files = new Map(base.files);
  files.set(LESSONS_FILE, writeLessons(lessons));
  if (base.kind === "skill") {
    const text = base.files.get(SKILL_FILE)?.toString("utf8") ?? "";
    files.set(SKILL_FILE, Buffer.from(withSection(text, lessons, language), "utf8"));
  } else {
    files.set(RULE_FILE, Buffer.from(ruleText(base.artifact_id, lessons), "utf8"));
  }
  return {
    artifact_id: base.artifact_id,
    kind: base.kind,
    version: nextVersion(target.highest ?? base.version),
    files,
    live: live?.sha256 == null ? null : { version: live.version, sha256: live.sha256 },
    guidance: {
      before: live === null ? null : artifactOf(isTakenBack ? base : live),
      after: artifactOf({ artifact_id: base.artifact_id, kind: base.kind, files }),
    },
  };
}

function newDraft(lesson: KeptLesson, skill: SkillText | null, taken: ReadonlySet<string>): Draft {
  const { project_id, claim } = lesson;
  const kind: Kind = skill === null ? "prompt_module" : "skill";
  const nameOf = (times: number): string => {
    const again = times === 0 ? {} : { times };
    const name = canonicalSha256({ project_id, claim, ...again }).slice(0, 16);
    return `${skill === null ? RULE_PREFIX : SKILL_PREFIX}${name}`;
  };
  // The text that this lesson once began may say something else by now. Then a first version there would never be looked at.
  let times = 0;
  while (taken.has(nameOf(times))) times += 1;
  const artifact_id = nameOf(times);
  const text =
    skill === null
      ? ruleText(artifact_id, [lesson])
      : `${head(artifact_id, skill.description)}\n${skill.body}\n`;
  const files = new Map([
    [skill === null ? RULE_FILE : SKILL_FILE, Buffer.from(text, "utf8")],
    [LESSONS_FILE, writeLessons([lesson])],
  ]);
  return {
    artifact_id,
    kind,
    version: "1.0.0",
    files,
    live: null,
    guidance: { before: null, after: artifactOf({ artifact_id, kind, files }) },
  };
}

/** The place of the first old line stays, so that a person sees one changed line and nothing else. */
function replaced(
  lessons: readonly KeptLesson[],
  old: readonly KeptLesson[],
  lesson: KeptLesson,
): KeptLesson[] {
  const [first] = old;
  if (first === undefined) return [...lessons, lesson];
  return lessons.flatMap((item) => {
    if (item === first) return [lesson];
    return old.includes(item) ? [] : [item];
  });
}

/** The name of a skill has no `skill.` in front of it. */
const head = (artifactId: string, description: string): string =>
  // JSON is YAML too, so no sign in a description can end the line or begin another member.
  `---\nname: ${artifactId.replace(/^skill\./u, "")}\ndescription: ${JSON.stringify(description)}\n---\n`;

function ruleText(artifactId: string, lessons: readonly KeptLesson[]): string {
  const project = lessons[0]?.project_id ?? "";
  const lines = lessons.map((lesson) => `- ${lesson.line}`).join("\n");
  return `${head(artifactId, `What corrections have taught in the project ${project}.`)}\n${lines}\n`;
}

const HEADINGS: { readonly [language in Language]: readonly [string, string] } = {
  en: ["## Learned from corrections", "What is said here goes before everything above."],
  el: ["## Τι έμαθα από διορθώσεις", "Ό,τι λέει εδώ προηγείται από όλα τα παραπάνω."],
};

/** The text above our section at the end of a skill, and the language in which the section began. Null when there is none. */
function partsOf(text: string): { above: string; isGreek: boolean | null } {
  const [english, greek] = [HEADINGS.en[0], HEADINGS.el[0]].map((heading) =>
    text.lastIndexOf(`\n${heading}\n`),
  ) as [number, number];
  const start = Math.max(english, greek);
  if (start < 0) return { above: text.trimEnd(), isGreek: null };
  return { above: text.slice(0, start).trimEnd(), isGreek: start === greek };
}

/** The section is made anew each time, and the text above it is never touched. A skill keeps the language that it began with. */
export function withSection(
  text: string,
  lessons: readonly KeptLesson[],
  language: Language,
): string {
  const { above, isGreek } = partsOf(text);
  const greek = isGreek ?? language === "el";
  const [heading, note] = HEADINGS[greek ? "el" : "en"];
  const lines = lessons.map((lesson) => `- ${inProject(lesson, greek)}`).join("\n");
  return `${above}\n\n${heading}\n\n${note}\n\n${lines}\n`;
}

/** A skill serves every project, and what a person said in one of them counts only there. */
const inProject = ({ project_id, line }: KeptLesson, greek: boolean): string =>
  greek ? `Στο project \`${project_id}\`: ${line}` : `In the project \`${project_id}\`: ${line}`;

/** A line that `inProject` has written, with its project. */
const IN_PROJECT = /^\s*- (?:Στο project|In the project) `([^`]+)`:/u;

/** An artifact with its files, as the store keeps it. A trial puts it in place of the store's copy. */
export type Artifact = Pick<Version, "artifact_id" | "kind" | "files">;
type Text = Artifact;

const artifactOf = ({ artifact_id, kind, files }: Artifact): Artifact => ({
  artifact_id,
  kind,
  files,
});

/**
 * What a try was given, as the text that the project reads. A lesson of another project changes the files but not this text, so
 * it does not make a try out of date.
 */
export function guidanceKey(
  guidance: Draft["guidance"] | null | undefined,
  project_id: string,
): unknown {
  if (guidance === null || guidance === undefined) return null;
  const { before, after } = guidance;
  return {
    before: before === null ? null : textFor(before, project_id),
    after: textFor(after, project_id),
  };
}

const lessonsFor = ({ files }: Text, project_id: string): KeptLesson[] =>
  readLessons(files.get(LESSONS_FILE)).filter((lesson) => lesson.project_id === project_id);
const linesOf = (version: Text, project_id: string): string[] =>
  lessonsFor(version, project_id).map((lesson) => lesson.line);

/**
 * What a model may read of a rule or a skill in a project, without its header. A lesson of another project is not in it, and
 * null says that nothing is left. Whoever puts such a text into a prompt has to take it from here. What a person has written over by hand
 * counts as it stands (`isEdited`).
 */
export function textFor(version: Text, project_id: string, isEdited = false): string | null {
  const { artifact_id, kind, files } = version;
  const lessons = lessonsFor(version, project_id);
  const isSkill = kind === "skill";
  if (lessons.length === 0 && (!isSkill || artifact_id.startsWith(SKILL_PREFIX))) return null;
  const file = files.get(isSkill ? SKILL_FILE : RULE_FILE);
  const text = (file?.toString("utf8") ?? "").replace(HEADER, "");
  if (isEdited) {
    const isMine = (line: string) => (IN_PROJECT.exec(line)?.[1] ?? project_id) === project_id;
    return text.split("\n").filter(isMine).join("\n").trim();
  }
  if (!isSkill) return lessons.map((lesson) => `- ${lesson.line}`).join("\n");
  const { above, isGreek } = partsOf(text);
  const whole =
    isGreek === null || lessons.length === 0
      ? above
      : withSection(above, lessons, isGreek ? "el" : "en");
  return whole.trim();
}
const HEADER = /^---\n[\s\S]*?\n---\n/u;
