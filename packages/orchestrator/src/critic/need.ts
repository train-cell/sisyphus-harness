/**
 * When another agent reads a change (plan §8.3): it touches security, data, public interfaces or many files, or no test can cover it. It is
 * not asked about every task. The rule looks at the goal, the names of the changed files and the checks, and asks no model.
 */
import { riskOf } from "@harness/router";
import type { AcceptanceCheck } from "@harness/runtime";
import { commandsOf } from "../lead/judge.ts";

/** From here on a change is more than one can see at a glance. */
export const MANY_FILES = 8;

export interface Finished {
  readonly goal: string;
  readonly files: readonly string[];
  readonly checks: readonly AcceptanceCheck[];
}

/** Files that say what others may rely on, or how data lies on the disk. */
const DATA =
  /(?:^|\/)(?:migrations?|schemas?|models?|db|database|prisma|alembic)\/|\.(?:sql|prisma|proto|avsc)$|(?:^|\/)schema\.[a-z]+$/i;
const PUBLIC =
  /(?:^|\/)(?:api|routes?|public|include|openapi|contracts?)\/|(?:^|\/)(?:openapi|swagger)[^/]*\.(?:json|ya?ml)$|\.(?:graphql|d\.ts|h|hpp)$|(?:^|\/)(?:index\.(?:ts|js|mjs)|lib\.rs|mod\.rs|__init__\.py|package\.json|Cargo\.toml|pyproject\.toml)$/i;

/** The reasons, for the person. None when nobody has to look. */
export function reasonsForCritic({ goal, files, checks }: Finished): readonly string[] {
  if (files.length === 0) return [];
  return [
    ...(riskOf(goal, files) === "high"
      ? ["it touches security, money or something that cannot be undone"]
      : []),
    ...(files.some((file) => DATA.test(file)) ? ["it touches how data is kept"] : []),
    ...(files.some((file) => PUBLIC.test(file)) ? ["it touches what others rely on"] : []),
    ...(files.length >= MANY_FILES ? [`it changes ${files.length} files`] : []),
    ...(commandsOf(checks).length === 0 ? ["no test covers it"] : []),
  ];
}
