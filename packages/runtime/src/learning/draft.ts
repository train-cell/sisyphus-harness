/** Makes the new version of a rule or a skill out of a lesson. It is only text here, and nothing is written yet. */
import { canonicalSha256 } from "@harness/protocol";
import { type KeptLesson, LESSONS_FILE, writeLessons } from "./kept.ts";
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
  /** What the harness reads now, and what it would read. */
  readonly guidance: { readonly before: string | null; readonly after: string };
}

export interface DraftOrder {
  readonly lesson: KeptLesson;
  readonly decision: Exclude<Decision, { kind: "stop" }>;
  readonly language: Language;
  /** Given for a lesson that becomes a skill of its own when nothing fits. */
  readonly skill: SkillText | null;
}

export function draftOf({ lesson, decision, language, skill }: DraftOrder): Draft {
  if (decision.kind === "create") return newDraft(lesson, skill);
  const { target, replaces } = decision;
  const { live } = target;
  const base = newestOf(target);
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
    version: nextVersion(base.version),
    files,
    live: live?.sha256 == null ? null : { version: live.version, sha256: live.sha256 },
    guidance: {
      before: live === null ? null : guidanceOf(live),
      after: guidanceOf({ ...base, files }),
    },
  };
}

function newDraft(lesson: KeptLesson, skill: SkillText | null): Draft {
  const name = canonicalSha256({ project_id: lesson.project_id, claim: lesson.claim }).slice(0, 16);
  const kind: Kind = skill === null ? "prompt_module" : "skill";
  const artifact_id = `${skill === null ? RULE_PREFIX : SKILL_PREFIX}${name}`;
  const text =
    skill === null
      ? ruleText(artifact_id, [lesson])
      : `${head(artifact_id, skill.description)}\n${skill.body}\n`;
  const files = new Map([
    [skill === null ? RULE_FILE : SKILL_FILE, Buffer.from(text, "utf8")],
    [LESSONS_FILE, writeLessons([lesson])],
  ]);
  const after = guidanceOf({ kind, files });
  return {
    artifact_id,
    kind,
    version: "1.0.0",
    files,
    live: null,
    guidance: { before: null, after },
  };
}

/** The place of the old line stays, so that a person sees one changed line and nothing else. */
function replaced(
  lessons: readonly KeptLesson[],
  old: KeptLesson | null,
  lesson: KeptLesson,
): KeptLesson[] {
  if (old === null) return [...lessons, lesson];
  return lessons.map((item) => (item === old ? lesson : item));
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

/** The section at the end of a skill. It is made anew each time, and the text above it is never touched. */
function withSection(text: string, lessons: readonly KeptLesson[], language: Language): string {
  const own = HEADINGS.en[0];
  const greek = HEADINGS.el[0];
  const starts = [own, greek].map((heading) => text.lastIndexOf(`\n${heading}\n`));
  const start = Math.max(...starts);
  // A skill keeps the language that its section began with.
  const isGreek = start < 0 ? language === "el" : starts[1] === start;
  const [heading, note] = HEADINGS[isGreek ? "el" : "en"];
  const above = (start < 0 ? text : text.slice(0, start)).trimEnd();
  const lines = lessons.map((lesson) => `- ${inProject(lesson, isGreek)}`).join("\n");
  return `${above}\n\n${heading}\n\n${note}\n\n${lines}\n`;
}

/** A skill serves every project, and what a person said in one of them counts only there. */
const inProject = ({ project_id, line }: KeptLesson, greek: boolean): string =>
  greek ? `Στο project \`${project_id}\`: ${line}` : `In the project \`${project_id}\`: ${line}`;

/** The text without its header, as it goes to the model. */
function guidanceOf({ kind, files }: Pick<Version, "kind" | "files">): string {
  const text = files.get(kind === "skill" ? SKILL_FILE : RULE_FILE)?.toString("utf8") ?? "";
  return text.replace(/^---\n[\s\S]*?\n---\n/u, "").trim();
}
