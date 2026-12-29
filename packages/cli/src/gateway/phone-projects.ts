/**
 * The projects that the phone may name (plan §13, function 1: "the harness finds the project (asks if unsure)"). They stand in one place, the
 * `projects` of the owner's file of the channel. While that list is empty the phone has the project in which the gateway works, as before. A yes
 * of `folders allow` is about the tests of a folder, and gives a phone nothing.
 *
 * The file is read at each message. So a project that the owner takes away is gone with the next one, and no program has to begin anew.
 */
import { sep } from "node:path";
import { ownerRulesOf } from "@harness/gateways/whatsapp";
import { UsageError } from "../errors.ts";
import type { Io } from "../io.ts";
import { projectAt, projectId } from "../work/project.ts";

export interface NamedProject {
  readonly project_id: string;
  readonly root: string;
  /** What the person types behind a `#`. No two projects have the same. */
  readonly name: string;
}

export async function projectsOfPhone(
  env: Io["env"],
  appHome: string,
  /** Where the gateway works. */
  root: string,
): Promise<readonly NamedProject[]> {
  const { projects } = ownerRulesOf(appHome);
  if (projects.length === 0) return named([root]);
  const there = await Promise.all(projects.map((one) => isProject(one, env)));
  return named(projects.filter((_, at) => there[at]));
}

/** A folder that has gone, or that is a part of another project by now, is not what the owner has named. */
async function isProject(root: string, env: Io["env"]): Promise<boolean> {
  try {
    return (await projectAt(root, env)).ref.root === root;
  } catch (error) {
    if (error instanceof UsageError) return false;
    throw error;
  }
}

/** The last folder of each path. Where two have the same one, the folders above it stand before it, as many as it takes. */
export function named(roots: readonly string[]): readonly NamedProject[] {
  const depths = new Map(roots.map((root) => [root, 1]));
  const nameOf = (root: string) =>
    partsOf(root)
      .slice(-(depths.get(root) ?? 1))
      .join("-");
  for (;;) {
    const known = new Map<string, string[]>();
    for (const root of roots) {
      const key = asTyped(nameOf(root));
      known.set(key, [...(known.get(key) ?? []), root]);
    }
    const same = [...known.values()].filter((all) => all.length > 1).flat();
    const longer = same.filter((root) => (depths.get(root) ?? 1) < partsOf(root).length);
    if (longer.length === 0) break;
    for (const root of longer) depths.set(root, (depths.get(root) ?? 1) + 1);
  }
  return roots.map((root) => ({ project_id: projectId(root), root, name: nameOf(root) }));
}

const partsOf = (root: string): string[] => root.split(sep).filter((part) => part !== "");

/** As the channel compares names: accents and the size of letters say nothing, and a blank or a dot is a dash. */
const asTyped = (name: string): string =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("ς", "σ")
    .replace(/[\s.]+/gu, "-");
