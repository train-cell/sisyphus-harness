/**
 * Which places two parts of a task may change. The kernel refuses two runs of one task that may change the same place, whoever asks (decision
 * D32). Here the same is found out before anybody begins, so that such parts are worked on one after the other.
 */
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { OrchestratorError } from "../errors.ts";

/** The parts of a path, the same for every spelling of one place on a disk that does not tell `A` from `a`. */
export function partsOf(place: string): readonly string[] {
  return place
    .split("/")
    .filter((name) => name !== "" && name !== ".")
    .map((name) => name.normalize("NFD").toLowerCase().toUpperCase().normalize("NFC"));
}

const holds = (outer: readonly string[], inner: readonly string[]): boolean =>
  outer.length <= inner.length && outer.every((name, at) => name === inner[at]);

/** The first place of the one that the other may change too, or null. */
export function sharedPlace(one: readonly string[], other: readonly string[]): string | null {
  const others = other.map(partsOf);
  const shared = one.find((place) => {
    const own = partsOf(place);
    return others.some((parts) => holds(own, parts) || holds(parts, own));
  });
  return shared ?? null;
}

/** The files that lie in none of these places. */
export function outside(files: readonly string[], places: readonly string[]): readonly string[] {
  const own = places.map(partsOf);
  return files.filter((file) => !own.some((place) => holds(place, partsOf(file))));
}

/** A path as a contract writes it, or an error that says what is wrong with it. */
export function placeIn(typed: string): string {
  const place = typed
    .trim()
    .toWellFormed()
    .replace(/^(?:\.\/+)+/, "")
    .replace(/\/+$/, "");
  const names = place.split("/");
  if (place === "" || place.startsWith("/") || names.some((name) => name === ".." || name === ""))
    throw new OrchestratorError(
      "ERR_PARTS",
      `${JSON.stringify(typed)} is no place in the project. Name a file or a folder below it`,
    );
  return place;
}

/**
 * The place in the spelling of the disk. Many disks take `src/a.ts` and `SRC/A.ts` for one file, and the permissions know it only under the
 * name that it has there. A worker with another spelling in its contract could change nothing. What is not there yet stays as it is typed.
 */
export async function asOnDisk(root: string, place: string): Promise<string> {
  const names = place.split("/");
  const found: string[] = [];
  for (const [at, name] of names.entries()) {
    const real = name === "." ? name : await nameOnDisk(join(root, ...found), name);
    if (real === null) return [...found, ...names.slice(at)].join("/");
    found.push(real);
  }
  return found.join("/");
}

async function nameOnDisk(folder: string, name: string): Promise<string | null> {
  try {
    const { ino, dev } = await lstat(join(folder, name));
    const names = await readdir(folder);
    if (names.includes(name)) return name;
    const [wanted] = partsOf(name);
    for (const other of names.filter((one) => partsOf(one)[0] === wanted)) {
      const at = await lstat(join(folder, other));
      if (at.ino === ino && at.dev === dev) return other;
    }
    return name;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(String((error as { code?: unknown }).code))) return null;
    throw error;
  }
}

/**
 * A link leads to a place with another name, so two parts could mean the same file without anybody seeing it. The permissions change nothing
 * behind a link, and a part that names one could never do its work.
 */
export async function mustBeNoLink(root: string, place: string): Promise<void> {
  let at = root;
  for (const name of place.split("/")) {
    at = join(at, name);
    let found: Awaited<ReturnType<typeof lstat>>;
    try {
      found = await lstat(at);
    } catch (error) {
      // What is not there yet can be made, and it is no link.
      if (["ENOENT", "ENOTDIR"].includes(String((error as { code?: unknown }).code))) return;
      throw error;
    }
    if (found.isSymbolicLink())
      throw new OrchestratorError(
        "ERR_PARTS",
        `${place} goes through the link ${name}. Name the place itself`,
      );
  }
}
