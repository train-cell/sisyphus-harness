/**
 * Profiles as files: `profiles/*.json` in the app folder, written by the owner, and the same folder of a project. A file is used as a whole
 * or not at all, and a file that is wrong is named. A file can say how to work with a model. That it is proven only the kernel can say.
 */
import type { Dirent } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ContractError, decode, parseStrict } from "@harness/protocol";
import type { ModelProfile } from "./careful.ts";

export type FileSource = "owner" | "project";

export interface SourcedProfile {
  readonly source: FileSource;
  /** Below the folder of its source. */
  readonly path: string;
  readonly profile: ModelProfile;
}

export interface FileProblem {
  readonly source: FileSource;
  readonly path: string;
  readonly why: string;
}

export interface ProfileFiles {
  readonly profiles: readonly SourcedProfile[];
  readonly problems: readonly FileProblem[];
}

const FOLDER = "profiles";
const MOST_BYTES = 256 << 10;
const MOST_FILES = 500;

/** `root` is the app folder, or the folder of the program in a project. */
export async function readProfiles(source: FileSource, root: string): Promise<ProfileFiles> {
  const profiles: SourcedProfile[] = [];
  const problems: FileProblem[] = [];
  const wrong = (path: string, why: string) => problems.push({ source, path, why });
  const entries = await entriesOf(join(root, FOLDER));
  if (typeof entries === "string") {
    wrong(FOLDER, entries);
    return { profiles, problems };
  }
  const names = entries.filter(({ name }) => name.endsWith(".json"));
  if (names.length > MOST_FILES) wrong(FOLDER, `only its first ${MOST_FILES} files were read`);
  for (const entry of names.slice(0, MOST_FILES)) {
    const path = `${FOLDER}/${entry.name}`;
    try {
      if (!entry.isFile()) throw new TypeError("it is a link or a folder, and is not followed");
      const profile = profileIn(await textOf(join(root, path)));
      const same = profiles.find((one) => isSameModel(one.profile, profile));
      if (same !== undefined) throw new TypeError(`${same.path} is for the same model already`);
      profiles.push({ source, path, profile });
    } catch (error) {
      wrong(path, whyOf(error));
    }
  }
  return { profiles, problems };
}

const isSameModel = (one: ModelProfile, other: ModelProfile): boolean =>
  one.model_id === other.model_id && one.model_version === other.model_version;

async function entriesOf(folder: string): Promise<Dirent[] | string> {
  try {
    if (!(await lstat(folder)).isDirectory()) return "it is no folder";
    const entries = await readdir(folder, { withFileTypes: true });
    return entries.sort((one, other) => (one.name < other.name ? -1 : 1));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : whyOf(error);
  }
}

async function textOf(place: string): Promise<string> {
  const { size } = await lstat(place);
  if (size > MOST_BYTES) throw new TypeError(`it is longer than ${MOST_BYTES >> 10} KiB`);
  return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(place));
}

export function profileIn(text: string): ModelProfile {
  const { evidence_run_id: _claimed, ...profile } = decode("ModelProfile", parseStrict(text));
  return { ...profile, status: profile.status === "retired" ? "retired" : "unverified" };
}

/** Without the place: an error of the system has a path of the person in it. */
function whyOf(error: unknown): string {
  const { code } = error as NodeJS.ErrnoException;
  if (error instanceof ContractError) return error.message;
  if (typeof code === "string") return `it cannot be read (${code})`;
  return error instanceof Error ? error.message : String(error);
}
