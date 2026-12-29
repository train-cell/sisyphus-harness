/** A stack of branches: each one holds the commits of the one below it and some of its own, so each one is a change that others read by itself. */
import type { GitRunner } from "@harness/context";
import { UsageError } from "../errors.ts";
import { commitOf } from "./own-changes.ts";

export interface StackPart {
  readonly branch: string;
  /** What lies below it: the branch before, or BASE. */
  readonly below: string;
}

export interface Stack {
  /** From the lowest to the one that is checked out. */
  readonly parts: readonly StackPart[];
  /** Branches that lie in the work here and in no line with the others, such as one that was merged from the side. */
  readonly beside: readonly string[];
  readonly base: string;
}

/** Each part costs a look of its own. */
const MOST_PARTS = 10;
const USUAL = ["main", "master"] as const;

export async function stackOf(git: GitRunner, named: string | null): Promise<Stack> {
  const base = named ?? (await usualBase(git));
  await commitOf(git, base);
  const top = await commitOf(git, "HEAD");
  const listed = await git([
    ...["for-each-ref", "--format=%(objectname)%(HEAD)%(refname:short)", "--merged=HEAD"],
    ...[`--no-merged=${base}`, "refs/heads"],
  ]);
  const branches = listed
    .split("\n")
    .filter((line) => line !== "")
    .flatMap((line) => {
      const [, hash = "", here = "", branch = ""] = /^([0-9a-f]+)([* ])(.+)$/u.exec(line) ?? [];
      return hash === "" ? [] : [{ hash, branch, isHere: here === "*" }];
    })
    // Of two names for one commit the person knows the one better that they have checked out.
    .toSorted((a, b) => Number(b.isHere) - Number(a.isHere));
  // Without a branch the commit that is checked out is the top.
  if (!branches.some(({ hash }) => hash === top) && !(await isIn(git, top, base)))
    branches.push({ hash: top, branch: "HEAD", isHere: true });
  const counted = await Promise.all(
    branches.map(async (one) => ({
      ...one,
      above: Number(await git(["rev-list", "--count", one.hash, `^${base}`, "--"])),
    })),
  );
  const line: { hash: string; branch: string }[] = [];
  const beside: string[] = [];
  // From the top down: each one that lies below the last one belongs to the line.
  for (const one of counted.toSorted((a, b) => b.above - a.above)) {
    const last = line.at(-1);
    // Two names for one commit are one part.
    if (last?.hash === one.hash) continue;
    if (last === undefined || (await isIn(git, one.hash, last.hash))) line.push(one);
    else beside.push(one.branch);
  }
  if (line.length > MOST_PARTS)
    throw new UsageError(
      `${line.length} branches lie between ${base} and the work here, and each one costs a look of its own. Name a nearer BASE: at most ${MOST_PARTS} go at once`,
    );
  const names = line.map(({ hash, branch }) => (/[\s"]/u.test(branch) ? hash : branch)).reverse();
  const parts = names.map((branch, at) => ({ branch, below: names[at - 1] ?? base }));
  return { parts, beside, base };
}

const isIn = (git: GitRunner, one: string, other: string): Promise<boolean> =>
  git(["merge-base", "--is-ancestor", one, other]).then(
    () => true,
    () => false,
  );

/** The branch that others work on: as the place says from which this was copied, or by its usual name. */
async function usualBase(git: GitRunner): Promise<string> {
  // A folder without a repository says so itself, in the words of git.
  await git(["rev-parse", "--git-dir"]);
  const said = await git(["rev-parse", "--abbrev-ref", "--verify", "--quiet", "origin/HEAD"]).then(
    (name) => name.trim(),
    () => "",
  );
  for (const name of [...(said === "" || said === "origin/HEAD" ? [] : [said]), ...USUAL])
    if (await commitOf(git, name).then(Boolean, () => false)) return name;
  throw new UsageError("say where the stack begins, for example: check-changes --stack main");
}
