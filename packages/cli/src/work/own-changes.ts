/** What a person has changed in a project, as git says it. No program that the repository names is started, and nothing is written. */
import type { GitRunner } from "@harness/context";
import { UsageError } from "../errors.ts";

/** What is changed and not committed, only what is staged, or everything since the work went away from another branch. */
export interface Since {
  readonly kind: "diff" | "staged";
  /** A branch or a commit, or null for the last commit. */
  readonly base: string | null;
  /** Patterns of git for the files, or none for all. */
  readonly paths: readonly string[];
}

export interface OwnChanges {
  /** Files that git knows, by their names in the folder of the project. */
  readonly known: readonly string[];
  /** New files that git does not know yet. */
  readonly fresh: readonly string[];
  /** The change of these files as text. */
  readonly patch: (names: readonly string[]) => Promise<string>;
}

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--relative"];

/** `diff`, `staged`, `diff:main`, and after ` -- ` the files, as `@` names them. Null for any other word. */
export function sinceIn(name: string): Since | null {
  const [, kind, base, paths] = /^(diff|staged)(?::(\S+))?(?: -- (.+))?$/u.exec(name) ?? [];
  if (kind === undefined || (kind === "staged" && base !== undefined)) return null;
  return {
    kind: kind as Since["kind"],
    base: base ?? null,
    paths: paths === undefined ? [] : paths.split(" ").filter((one) => one !== ""),
  };
}

/** The word that names these changes in a message. */
export const wordOf = ({ kind, base, paths }: Since): string => {
  const name = `${kind}${base === null ? "" : `:${base}`}${paths.length === 0 ? "" : ` -- ${paths.join(" ")}`}`;
  return /\s/u.test(name) ? `@"${name}"` : `@${name}`;
};

export async function ownChanges(
  git: GitRunner,
  { kind, base, paths }: Since,
): Promise<OwnChanges> {
  const since = await startOf(git, kind, base);
  const only = paths.map((path) => `:(glob)${path}`);
  const namesOf = async (args: readonly string[]) =>
    (await git(args)).split("\0").filter((name) => name !== "");
  const known = await namesOf([...DIFF, "--name-only", "-z", since, "--", ...only]);
  const fresh =
    kind === "staged"
      ? []
      : await namesOf(["ls-files", "--others", "--exclude-standard", "-z", "--", ...only]);
  return {
    known,
    fresh,
    patch: async (names) =>
      names.length === 0
        ? ""
        : git([...DIFF, since, "--", ...names.map((name) => `:(literal)${name}`)]),
  };
}

async function startOf(git: GitRunner, kind: Since["kind"], base: string | null): Promise<string> {
  const commit = (name: string) =>
    git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]).then(
      (hash) => hash.trim(),
      () => null,
    );
  // A folder without a repository says so itself, in the words of git.
  await git(["rev-parse", "--git-dir"]);
  const head = await commit("HEAD");
  // Before the first commit everything that git knows is staged.
  if (base === null) return kind === "staged" || head === null ? "--cached" : "HEAD";
  const other = await commit(base);
  if (other === null)
    throw new UsageError(`git knows no branch and no commit ${JSON.stringify(base)}`);
  if (head === null) return "--cached";
  const common = await git(["merge-base", other, head]).then(
    (hash) => hash.trim(),
    () => null,
  );
  if (common === null) throw new UsageError(`${base} and the work here have no commit in common`);
  return common;
}
