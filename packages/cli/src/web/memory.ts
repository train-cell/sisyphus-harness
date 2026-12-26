/**
 * The memory program (`python -m harness_memory`, python/harness_memory/worker.py) as the page's `site` port asks it, through the one
 * client of the program (`MemoryProgram` in the runtime): the same program that answers the skill desk. The page keeps one program for
 * its searches and its notes, and `close` ends it with the page.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Site, SiteMemory, SiteMemoryNote } from "@harness/bff";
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
