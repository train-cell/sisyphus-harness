/** The project that a run works on: one folder that the person has named or stands in, never a guess (plan §1.4, H1). */
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, parse } from "node:path";
import { gitIn, readGit } from "@harness/context";
import type { ContractTypes } from "@harness/protocol";
import { UsageError } from "../errors.ts";

export interface FoundProject {
  readonly ref: ContractTypes["ProjectRef"];
  /** The commit, or null without git or before the first commit. */
  readonly base: string | null;
  readonly branch: string | null;
  readonly isGit: boolean;
  /** Files with changes that no commit has. */
  readonly changed: readonly string[];
}

/** The folder holds projects and is none. */
export class ManyProjects extends UsageError {}

export async function projectAt(
  folder: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<FoundProject> {
  const place = await realpath(folder).catch(() => null);
  if (place === null || !(await stat(place)).isDirectory())
    throw new UsageError(`${folder} is no folder`);
  const root = await rootOf(place);
  const home = await realpath(env.HOME ?? homedir()).catch(() => null);
  if (root === parse(root).root || root === home || home?.startsWith(`${root}/`) === true) {
    throw new ManyProjects(
      `${root} is not one project but the place of all of them. Go into the project, or name it with --project`,
    );
  }
  const git = await readGit(gitIn(root));
  return {
    ref: { project_id: projectId(root), root, display_name: nameOf(root) },
    base: git?.head ?? null,
    branch: git?.branch ?? null,
    isGit: git !== null,
    changed: git?.changed ?? [],
  };
}

/** The same folder has the same ID on this computer, whatever it is called on a screen. */
export function projectId(root: string): string {
  const slug = basename(root)
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 40);
  const digest = createHash("sha256").update(root).digest("hex").slice(0, 12);
  return slug === "" ? `project-${digest}` : `${slug}-${digest}`;
}

const nameOf = (root: string): string => [...basename(root)].slice(0, 255).join("");

/** The nearest folder above with a `.git`, or the folder itself. Git is not started for this: it would obey settings that it finds. */
async function rootOf(place: string): Promise<string> {
  for (let at = place; ; at = dirname(at)) {
    if ((await stat(join(at, ".git")).catch(() => null)) !== null) return at;
    if (dirname(at) === at) return place;
  }
}
