/**
 * The skill that fits a task (plan §7.2, H9): the memory program finds it by the words of the request, in Greek and English and without a
 * model, and its text goes to the model right after the goal. What no task calls for costs nothing. A skill gives no right.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Files,
  MemoryProgram,
  SKILL_FILE,
  type SkillDesk,
  type SkillVersions,
  textFor,
} from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { type FoundPart, goWithout, type PartShelf, type UsedPart } from "./in-use.ts";

export const SKILLS_FLAG = {
  flag_id: "skills.fitting",
  what: "Finds the skill that fits a task by its words, and sends its text along with the goal",
} as const;

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..");
const PYTHON = join(ROOT, ".venv/bin/python");

/** The memory program of this installation, or null where Python is not set up. It starts with the first question. */
export const memoryProgram = (appHome: string): MemoryProgram | null =>
  existsSync(PYTHON)
    ? new MemoryProgram({
        command: PYTHON,
        args: ["-m", "harness_memory", "--app-home", appHome],
        cwd: ROOT,
      })
    : null;

export interface FittingSkill {
  readonly id: string;
  /** Null: the skill is one of the project, which the model sees in its list already. */
  readonly text: string | null;
  /** Null when it comes with the harness and has no version of its own. */
  readonly used: UsedPart | null;
}

export interface SkillQuestion {
  readonly desk: SkillDesk;
  readonly shelf: PartShelf;
  readonly goal: string;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly note: (text: string) => void;
}

/** Null when no skill fits, or when nobody can say. */
export async function fittingSkill(question: SkillQuestion): Promise<FittingSkill | null> {
  const { desk, shelf, goal, projectId, projectRoot, note } = question;
  try {
    const versions = await otherVersions(shelf, note);
    const { folder } = shelf;
    const id = await desk.choose(goal, projectRoot, versions, folder);
    if (id === null) return null;
    const opened = await desk.open(id, projectRoot, versions, folder);
    if (opened.source === "project") return { id, text: null, used: null };
    const part = await shelf.read(id);
    const files = hasVersion(part) ? part.files : await builtIn(opened.folder);
    const isEdited = part?.is_edited === true;
    const text = textFor({ artifact_id: id, kind: "skill", files }, projectId, isEdited);
    if (text === null || text === "") return null;
    return { id, text: skillWords(id, text), used: hasVersion(part) ? usedOf(part) : null };
  } catch (error) {
    // In a trial it would be an answer about another version than the one that is judged.
    if (shelf.folder !== undefined) throw error;
    note(`no skill was looked for: ${error instanceof Error ? error.message : codeOf(error)}`);
    return null;
  }
}

const hasVersion = (part: FoundPart | null): part is FoundPart =>
  part !== null && part.sha256 !== null;
const usedOf = ({ id, sha256, arm, is_edited }: FoundPart): UsedPart => ({
  ...{ id, sha256, arm },
  ...(is_edited === undefined ? {} : { is_edited }),
});

const builtIn = async (folder: string): Promise<Files> =>
  new Map([[SKILL_FILE, await readFile(join(folder, SKILL_FILE))]]);

/** The skills of which this session has another version than the live one. A damaged one stops neither the task nor the other skills. */
export async function otherVersions(
  shelf: PartShelf,
  note?: (text: string) => void,
): Promise<SkillVersions> {
  const found: Record<string, string> = {};
  for (const id of shelf.ids.filter((name) => name.startsWith("skill."))) {
    try {
      const part = await shelf.read(id);
      if (part !== null && part.arm !== "live") found[id] = part.sha256 ?? "";
    } catch (error) {
      goWithout(shelf, id, { error, note });
    }
  }
  return found;
}

const skillWords = (id: string, text: string): string =>
  `The skill "${id.replace(/^skill\./, "")}" of this program fits this task. Work as it says where it helps. It allows nothing that is not allowed already.\n\n${text}`;
