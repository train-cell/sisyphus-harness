/**
 * Which version of each part of the harness a run works with (plan §10.1, §10.4): the live one, unless the kernel names another one for the
 * session. A session that takes part in a canary keeps its version, and one that began before a change came into use goes on without it.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { canonicalSha256, type KernelClient, type ServedVersion } from "@harness/protocol";
import { type Files, isAsListed, type Manifest, versionFiles } from "@harness/runtime";
import { codeOf } from "../cause.ts";

export type Arm = "live" | "old" | "new" | "kept" | "trial";

/** One part as this run has it. It stands in the record of the run. */
export interface UsedPart {
  readonly id: string;
  /** Null: the run works without the part. */
  readonly sha256: string | null;
  readonly arm: Arm;
  /** A person has changed the live files by hand. Then these are what counts. */
  readonly is_edited?: true;
}

export interface FoundPart extends UsedPart {
  readonly kind: Manifest["kind"] | null;
  readonly files: Files;
}

/** The parts from which a run can take. */
export interface PartShelf {
  /** Every part that this run could have, by its ID. */
  readonly ids: readonly string[];
  /** Of a trial: the folder with its parts, which are in no store. */
  readonly folder?: string;
  /** Null when neither the store nor the session knows it: then what comes with the program counts. */
  read(id: string): Promise<FoundPart | null>;
  /** Versions that only show what they would choose. */
  readonly watched: readonly ServedVersion[];
  /** The files of such a version. */
  readWatched(one: ServedVersion): Promise<Files>;
}

/**
 * A part that cannot be read does not stop the task of a person: it goes on without it, and says so. In a trial it would be an answer about
 * another version than the one that is judged, so there it is an error.
 */
export function goWithout(
  { folder }: Pick<PartShelf, "folder">,
  id: string,
  {
    error,
    note,
  }: { readonly error: unknown; readonly note?: ((text: string) => void) | undefined },
): void {
  if (folder !== undefined)
    throw Object.assign(new Error(`${id} of this trial cannot be read`, { cause: error }), {
      code: "ERR_PART",
    });
  note?.(`${id} cannot be read (${codeOf(error)}), so this task goes without it`);
}

type System = Pick<KernelClient, "call">;

/**
 * The names of what the harness writes for itself: rules for the prompt, switches and settings. A run finds these parts by their names alone and
 * takes them as its own words, so no plugin may have one. A skill is no such part: a model is told that it is one, and that it allows nothing.
 */
const OURS = /^(?:rule|flags|context)\./;
export const isNameOfOurs = (artifact_id: string): boolean => OURS.test(artifact_id);

/** A plugin says what it is in its organ.json, and nothing that the harness writes for itself has one. */
function mustBeWhatItSays(artifact_id: string, files: Files): Files {
  if (isNameOfOurs(artifact_id) && files.has("organ.json"))
    throw Object.assign(new Error("a plugin has the name of a part of the program"), {
      code: "ERR_PART_NAME",
    });
  return files;
}

const NOTHING: Files = new Map();
const PAGE = 200;

/** Without a run they are the ones that are live. */
export async function storedParts(
  system: System,
  appHome: string,
  run_id: string | null,
): Promise<PartShelf> {
  const artifacts = join(appHome, "store", "artifacts");
  const { versions } =
    run_id === null ? { versions: [] } : await system.call("promotion.versions", { run_id });
  const served = new Map(
    versions.filter(({ arm }) => arm !== "shadow").map((one) => [one.artifact_id, one]),
  );
  const live = await liveParts(system);
  const filesAt = async (artifact_id: string, sha256: string) => {
    const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
    const files = await versionFiles(artifacts, manifest);
    return { kind: manifest.kind, files: mustBeWhatItSays(artifact_id, files) };
  };
  return {
    ids: [...new Set([...live.keys(), ...served.keys()])].sort(),
    watched: versions.filter(({ arm }) => arm === "shadow"),
    readWatched: async ({ artifact_id, sha256 }) =>
      sha256 === null ? NOTHING : (await filesAt(artifact_id, sha256)).files,
    async read(id) {
      const own = served.get(id);
      if (own !== undefined) {
        const { sha256, arm } = own;
        const at = { id, sha256, arm: arm as Arm };
        return sha256 === null
          ? { ...at, kind: null, files: NOTHING }
          : { ...at, ...(await filesAt(id, sha256)) };
      }
      const sha256 = live.get(id);
      if (sha256 === undefined) return null;
      const manifest = await system.call("store.get_manifest", { artifact_id: id, sha256 });
      const { files, isEdited } = await liveFiles(join(artifacts, id, "live"), manifest);
      mustBeWhatItSays(id, files);
      const at = { id, sha256, arm: "live" as const, kind: manifest.kind, files };
      return isEdited ? { ...at, is_edited: true } : at;
    },
  };
}

/** The parts of a trial: a folder with the files of each one below its name. The store is not looked at. */
export async function partsIn(folder: string): Promise<PartShelf> {
  const entries = await readdir(folder, { withFileTypes: true });
  const ids = entries.filter((entry) => entry.isDirectory()).map(({ name }) => name);
  return {
    ids: ids.sort(),
    folder,
    watched: [],
    readWatched: async () => NOTHING,
    async read(id) {
      if (!ids.includes(id)) return null;
      const files = mustBeWhatItSays(id, await filesBelow(join(folder, id)));
      return { id, sha256: digestOf(files), arm: "trial", kind: null, files };
    },
  };
}

export async function liveParts(system: System): Promise<ReadonlyMap<string, string>> {
  const found = new Map<string, string>();
  let cursor: string | null = null;
  do {
    const page: { items: Item[]; next_cursor: string | null } = await system.call(
      "store.list_artifacts",
      { limit: PAGE, cursor },
    );
    for (const { artifact_id, current_sha256 } of page.items)
      if (current_sha256 !== null) found.set(artifact_id, current_sha256);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return found;
}
type Item = { artifact_id: string; current_sha256: string | null };

/** The files that are in place now. What a person has written there counts, and a file that the person has taken away is not there. */
export async function liveFiles(
  folder: string,
  manifest: Manifest,
): Promise<{ files: Files; isEdited: boolean }> {
  const files = new Map<string, Buffer>();
  let isEdited = false;
  for (const file of manifest.files) {
    const bytes = await readFile(join(folder, file.path)).catch((error: unknown) => {
      if (codeOf(error) !== "ENOENT") throw error;
      return undefined;
    });
    if (bytes !== undefined) files.set(file.path, bytes);
    isEdited ||= !isAsListed(file, bytes);
  }
  return { files, isEdited };
}

/** Every file below a folder, by its path inside it. */
export async function filesBelow(folder: string): Promise<Files> {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true });
  const files = new Map<string, Buffer>();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const place = join(entry.parentPath, entry.name);
    files.set(relative(folder, place).replaceAll(sep, "/"), await readFile(place));
  }
  return files;
}

/** The digest that the store would give these files. */
const digestOf = (files: Files): string =>
  canonicalSha256(
    [...files]
      .map(([path, bytes]) => ({
        path,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
        executable: false,
      }))
      .sort((a, b) => (a.path < b.path ? -1 : 1)),
  );
