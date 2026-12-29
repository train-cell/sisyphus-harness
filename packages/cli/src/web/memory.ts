/**
 * The memory program (`python -m harness_memory`, python/harness_memory/worker.py) as the page's `site` port asks it, through the one
 * client of the program (`MemoryProgram` in the runtime): the same program that answers the skill desk. The page keeps one program for
 * its searches and its notes, and `close` ends it with the page.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Site,
  SiteForgotten,
  SiteMemory,
  SiteMemoryChange,
  SiteMemoryNote,
  SiteMemoryProblem,
  SiteRemembered,
  SiteSkill,
  SiteSkills,
} from "@harness/bff";
import { MemoryProgram, RuntimeError } from "@harness/runtime";

export const ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..");

export const NOT_SET_UP =
  "the memory program is not set up in this checkout: scripts/setup.sh sets it up";

/**
 * The client of the memory program of this app home, or null where Python is not set up. No program runs until a question is asked. Only
 * one that is started `asOwner` may do what a person decides, and it lives for that one answer: the program of the searches never may.
 */
export function memoryProgramOf(
  appHome: string,
  { asOwner = false }: { readonly asOwner?: boolean } = {},
): MemoryProgram | null {
  const command = resolve(ROOT, ".venv/bin/python");
  return existsSync(command)
    ? new MemoryProgram({
        command,
        args: ["-m", "harness_memory", "--app-home", appHome, ...(asOwner ? ["--as-owner"] : [])],
        cwd: ROOT,
      })
    : null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One question as the page may use it: the value, or the reason why the program could not give one. */
export async function asked<T>(
  program: MemoryProgram | null,
  answer: (program: MemoryProgram) => Promise<T>,
): Promise<SiteMemory<T>> {
  if (program === null) return { kind: "unavailable", reason: NOT_SET_UP };
  try {
    return { kind: "answered", value: await answer(program) };
  } catch (error) {
    if (error instanceof RuntimeError) return { kind: "unavailable", reason: error.message };
    throw error;
  }
}

/** The program knows the skills. How often tasks got one, only the kernel knows. */
type ListedSkills = Omit<SiteSkills, "counts_use" | "skills"> & {
  readonly skills: readonly Omit<SiteSkill, "uses" | "last_used_utc">[];
};

/** The skills as the program lists them. Another shape is refused with its reason, and never shown. */
export function skillsIn(value: unknown): ListedSkills {
  if (isSkills(value)) return value;
  throw new RuntimeError("ERR_MEMORY_PROGRAM", "the memory answered skills in another form");
}

const isSkills = (value: unknown): value is ListedSkills =>
  typeof value === "object" &&
  value !== null &&
  "listing" in value &&
  typeof value.listing === "object" &&
  value.listing !== null &&
  "skills" in value &&
  Array.isArray(value.skills) &&
  "away" in value &&
  Array.isArray(value.away) &&
  "problems" in value &&
  Array.isArray(value.problems);

/** Errors of the program that say nothing about the question: it is not there, or it did not answer in time. */
const NOT_ANSWERED = new Set(["ERR_MEMORY_PROGRAM", "ERR_TIMEOUT"]);

/**
 * One change that the program makes for the person: its answer, its refusal with its code, or the reason it could not be asked. A
 * program that was started for this one change is ended after it.
 */
async function changed<T>(
  program: MemoryProgram | null,
  act: (client: MemoryProgram) => Promise<T>,
  { endAfter = false }: { readonly endAfter?: boolean } = {},
): Promise<SiteMemoryChange<T>> {
  if (program === null) return { kind: "unavailable", reason: NOT_SET_UP };
  try {
    return { kind: "done", value: await act(program) };
  } catch (error) {
    if (!(error instanceof RuntimeError)) throw error;
    if (NOT_ANSWERED.has(error.code)) return { kind: "unavailable", reason: error.message };
    return { kind: "refused", code: error.code, message: error.message };
  } finally {
    if (endAfter) await program.close();
  }
}

/** The answer of the program in the form the page's port promises, or a failure of the program that says so. */
function answerOf<T>(value: unknown, is: (value: unknown) => value is T, op: string): T {
  if (is(value)) return value;
  throw new RuntimeError("ERR_MEMORY_PROGRAM", `the memory answered ${op} in another form`);
}

const isForgotten = (value: unknown): value is SiteForgotten =>
  isObject(value) &&
  typeof value.note_id === "string" &&
  Array.isArray(value.backups) &&
  Array.isArray(value.made_from_it) &&
  Array.isArray(value.kept_ended);

const isRemembered = (value: unknown): value is SiteRemembered =>
  isObject(value) &&
  isObject(value.note) &&
  typeof value.is_new === "boolean" &&
  typeof value.waits === "string" &&
  Array.isArray(value.still_in_force);

const isProblem = (value: unknown): value is SiteMemoryProblem =>
  isObject(value) &&
  typeof value.rel_path === "string" &&
  typeof value.code === "string" &&
  typeof value.reason === "string";

const isProblemList = (value: unknown): value is readonly SiteMemoryProblem[] =>
  Array.isArray(value) && value.every(isProblem);

/**
 * The changes of the memory that a person makes on the page. Forgetting is a decision of the person, so only a program that a person sits
 * in front of does it (`--as-owner`), and that program lives for this one answer. Correcting and rebuilding go through the program of the
 * page, which asks nothing of the person beyond what the page sent.
 */
export function memoryChangesOf(
  appHome: string,
  program: MemoryProgram | null,
): Pick<Site, "memoryForget" | "memoryCorrect" | "memoryRebuild"> {
  return {
    memoryForget: (note) =>
      changed(
        memoryProgramOf(appHome, { asOwner: true }),
        async (client) => answerOf(await client.ask("forget", { note }), isForgotten, "forget"),
        { endAfter: true },
      ),
    memoryCorrect: (note, claim) =>
      changed(program, async (client) =>
        answerOf(await client.ask("correct", { note, claim }), isRemembered, "correct"),
      ),
    memoryRebuild: () =>
      changed(program, async (client) =>
        answerOf(await client.ask("rebuild"), isProblemList, "rebuild"),
      ),
  };
}

/** The `site` port of the memory: the search and the note by its path, asked of the one program of the page. */
export function memorySiteOf(
  program: MemoryProgram | null,
): Pick<Site, "memorySearch" | "memoryNote" | "memoryReadFiles"> {
  return {
    // The index is filled when the program reads the files: the list of what waits asks for that first, as a search does.
    memoryReadFiles: () =>
      asked(program, async (client) => {
        await client.ask("problems");
        return null;
      }),
    // The program brings its index in line with the files before the search, in the same turn, so the search sees them as they are.
    memorySearch: ({ project, query, mode, limit }) =>
      asked(program, async (client) => {
        await client.ask("problems");
        const value = await client.ask("search", { project, query, mode, limit });
        if (!isObject(value) || typeof value.mode !== "string" || !Array.isArray(value.hits))
          throw new RuntimeError(
            "ERR_MEMORY_PROGRAM",
            "the memory answered the search in another form",
          );
        return { mode: value.mode, hits: value.hits };
      }),
    memoryNote: (project, rel_path) =>
      asked(program, async (client): Promise<SiteMemoryNote | null> => {
        let value: unknown;
        try {
          value = await client.ask("inspect_at", { project, rel_path });
        } catch (error) {
          // No such note that the AI may see: the program says so with its code, and the page answers as for a path that is not there.
          if (error instanceof RuntimeError && error.code === "ERR_NOT_FOUND") return null;
          throw error;
        }
        if (
          !isObject(value) ||
          typeof value.rel_path !== "string" ||
          typeof value.body !== "string" ||
          !isObject(value.note) ||
          !isObject(value.members)
        )
          throw new RuntimeError(
            "ERR_MEMORY_PROGRAM",
            "the memory answered the note in another form",
          );
        if (value.note.project_id !== project) return null;
        return {
          rel_path: value.rel_path,
          note: value.note,
          members: value.members,
          body: value.body,
        };
      }),
  };
}
