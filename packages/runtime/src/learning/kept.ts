/**
 * A lesson as it is kept beside the text that it became: `lessons.json` in the folder of a rule or a skill. It holds the
 * test, so whoever decides about the text can run it again, and the place in the record where the person said it.
 */
import { canonicalJson } from "@harness/protocol";
import { RuntimeError } from "../errors.ts";
import type { Claim } from "./rule.ts";
import type { LessonTest } from "./trial.ts";

export const LESSONS_FILE = "lessons.json";
const FORMAT = 1;

export interface KeptLesson {
  readonly project_id: string;
  /** The line of the text that says it. */
  readonly line: string;
  readonly claim: Claim;
  readonly test: LessonTest;
  /** The turn that taught it: `session://<session>/<turn>/<entry>`. */
  readonly source: string;
  /** Why the text was changed or made, as a code. */
  readonly why: string;
}

export function writeLessons(lessons: readonly KeptLesson[]): Buffer {
  return Buffer.from(`${canonicalJson({ format: FORMAT, lessons })}\n`, "utf8");
}

export function readLessons(bytes: Buffer | undefined): KeptLesson[] {
  if (bytes === undefined) return [];
  let found: { format?: unknown; lessons?: unknown };
  try {
    found = JSON.parse(bytes.toString("utf8")) as typeof found;
  } catch {
    throw broken();
  }
  const { format, lessons } = found ?? {};
  if (format !== FORMAT || !Array.isArray(lessons) || !lessons.every(isLesson)) throw broken();
  return lessons;
}

const broken = () =>
  new RuntimeError("ERR_LEARN_LESSONS", `a ${LESSONS_FILE} in the store cannot be read`);

/** The kernel has checked the digest, so this only keeps a later format from being read as this one. */
function isLesson(value: unknown): value is KeptLesson {
  const lesson = value as Partial<KeptLesson> | null;
  const texts = [lesson?.project_id, lesson?.line, lesson?.source, lesson?.why];
  if (!texts.every((text) => typeof text === "string")) return false;
  const lists = [
    lesson?.claim?.uses,
    lesson?.claim?.avoids,
    lesson?.claim?.leaves,
    lesson?.claim?.only,
  ];
  return lists.every(Array.isArray) && Array.isArray(lesson?.test?.expects);
}

/** A skill serves every project, and what a person said in one of them counts only there. */
export const inProject = ({ project_id, line }: KeptLesson, greek: boolean): string =>
  greek ? `Στο project \`${project_id}\`: ${line}` : `In the project \`${project_id}\`: ${line}`;

/** A line that `inProject` has written, with its project. */
const IN_PROJECT = /^\s*- (?:Στο project|In the project) `([^`]+)`:/u;

/** Whether a project reads this line: it stands for every project, or for this one. */
export const isLineOf = (line: string, project_id: string): boolean =>
  (IN_PROJECT.exec(line)?.[1] ?? project_id) === project_id;
