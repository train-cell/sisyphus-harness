/**
 * Where a path of the model really is. The kernel judges the real place, and exactly that place is opened afterwards: links
 * and `..` are gone before anybody is asked.
 */
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { systemCodeOf, ToolError } from "../errors.ts";

export interface Place {
  /** The real path, as the disk spells it. */
  readonly absolute: string;
  /** In the project, with `/`. The project itself is `.`. */
  readonly relative: string;
}

export async function placeOf(root: string, given: string): Promise<Place> {
  if (given.trim() === "" || given.includes("\0")) {
    throw new ToolError(
      "ERR_PATH_INVALID",
      "the path is empty or has a sign that no path has",
      "none",
    );
  }
  // A shell would mean the home folder. No program that gets the text as it is does.
  if (given === "~" || given.startsWith("~/")) throw outside();
  const base = await realFolder(root);
  let head = isAbsolute(given) ? resolve(given) : resolve(base, given);
  const missing: string[] = [];
  let real: string | null = null;
  while (real === null) {
    real = await realOrNull(head);
    if (real !== null) break;
    missing.unshift(basename(head));
    head = dirname(head);
  }
  const absolute = join(real, ...missing);
  const inside = relative(base, absolute);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw outside();
  return { absolute, relative: inside === "" ? "." : inside.split(sep).join("/") };
}

/** The place that the kernel was asked about. When its path leads somewhere else by now, nobody has judged that. */
export async function judgedPlace(root: string, absolute: string | undefined): Promise<Place> {
  const place = await placeOf(root, absolute ?? "");
  if (place.absolute !== absolute) throw moved();
  return place;
}

async function realFolder(root: string): Promise<string> {
  try {
    return await realpath(root);
  } catch {
    // intentionally ignored: whatever is wrong with it, there is no project to work in
    throw new ToolError("ERR_PROJECT_MISSING", "the folder of the project is not there", "none");
  }
}

/** The real path, or null when there is nothing under this name. */
async function realOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch (error) {
    const code = systemCodeOf(error);
    if (code === "ENOTDIR") {
      throw new ToolError("ERR_PATH_KIND", "a part of the path is a file and no folder", "none");
    }
    if (code !== "ENOENT") throw unreadable(code);
  }
  // A link that leads nowhere is there, although its target is not. Writing through it would make a file somewhere else.
  const isLink = await lstat(path).then(
    () => true,
    () => false,
  );
  if (isLink)
    throw new ToolError("ERR_PATH_OUTSIDE", "the path is a link that leads nowhere", "none");
  return null;
}

/** Whether a path still is its own real path. A folder on the way could have become a link meanwhile. */
export async function isRealPlace(path: string): Promise<boolean> {
  try {
    return (await realpath(path)) === path;
  } catch {
    // intentionally ignored: a path that cannot be followed is not the one that was judged
    return false;
  }
}

export const moved = () =>
  new ToolError("ERR_PATH_CHANGED", "the path changed while it was checked", "none");

const outside = () => new ToolError("ERR_PATH_OUTSIDE", "the path is outside the project", "none");

export function unreadable(code: string): ToolError {
  const why = code === "" ? "it cannot be opened" : `the system says ${code}`;
  return new ToolError("ERR_FILE_UNREADABLE", `the file cannot be read: ${why}`, "none");
}
