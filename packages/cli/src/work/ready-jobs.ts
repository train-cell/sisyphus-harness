/**
 * The jobs that come with the program (plan §17, D283): `defaults/cron/NAME.json` has the words for WHEN and GOAL of `cron task`, in both
 * languages. None of them is a job. The project, the model and the limits are those of the person, and so is the yes.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import type { Language } from "../history/language.ts";

const FOLDER = resolve(fileURLToPath(import.meta.url), "../../../../../defaults/cron");
const END = ".json";

/** What `cron task` asks a person for, ready to take. */
export interface ReadyJob {
  readonly name: string;
  readonly when: string;
  readonly goal: string;
}
type Kept = Readonly<Record<keyof ReadyJob, Readonly<Record<Language, string>>>>;

export async function readyNames(): Promise<string[]> {
  const files = await readdir(FOLDER);
  return files
    .filter((file) => file.endsWith(END))
    .map((file) => file.slice(0, -END.length))
    .sort();
}

export async function readyJob(wanted: string, language: Language): Promise<ReadyJob> {
  const names = await readyNames();
  // Only a name out of the folder becomes a path.
  if (!names.includes(wanted)) {
    throw new UsageError(
      `there is no ready job "${oneLine(wanted, 60)}". There are: ${names.join(", ")}`,
    );
  }
  const kept = JSON.parse(await readFile(join(FOLDER, `${wanted}${END}`), "utf8")) as Kept;
  return { name: kept.name[language], when: kept.when[language], goal: kept.goal[language] };
}
