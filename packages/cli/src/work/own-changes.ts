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
  /** Those among them of which git shows no text: they have none, or `.gitattributes` says so. */
  readonly blind: readonly string[];
  /** New files that git does not know yet. */
  readonly fresh: readonly string[];
  /** The change of these files as text. */
  readonly patch: (names: readonly string[]) => Promise<string>;
}

const DIFF = [
  "diff",
  ...["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--relative"],
  // Whoever reads a patch finds the names and the places in it, however the person has set git up.
  ...["--src-prefix=a/", "--dst-prefix=b/", "--unified=3"],
  // A submodule has settings of its own, with programs in them, so only its commit is compared.
  ...["--submodule=short", "--ignore-submodules=dirty"],
];
/** Lines that have come and gone, and the name. For a file without a text there are no numbers. */
const COUNTED = /^(-|\d+)\t(?:-|\d+)\t(.+)$/su;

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

/** Without quotes a word ends at some signs, such as a bracket, and it does not have the point after it. */
const PLAIN = /^(?:diff|staged)(?::[\p{L}\p{N}_./~^+%=#-]*[\p{L}\p{N}_/~^+-])?$/u;

/** The word that names these changes in a message. */
export const wordOf = ({ kind, base, paths }: Since): string => {
  const name = `${kind}${base === null ? "" : `:${base}`}${paths.length === 0 ? "" : ` -- ${paths.join(" ")}`}`;
  return PLAIN.test(name) ? `@${name}` : `@"${name}"`;
};

/** The same for a person. */
export const whatOf = ({ kind, base }: Since): string =>
  base !== null
    ? `what is changed since ${base}`
    : kind === "staged"
      ? "what is staged"
      : "what is changed and not committed";

export async function ownChanges(
  git: GitRunner,
  { kind, base, paths }: Since,
): Promise<OwnChanges> {
  const since = await startOf(git, kind, base);
  const only = paths.map((path) => `:(glob)${path}`);
  const listOf = async (args: readonly string[]) =>
    (await git(args)).split("\0").filter((one) => one !== "");
  const known = new Map<string, boolean>();
  for (const one of await listOf([...DIFF, "--numstat", "-z", since, "--", ...only])) {
    const [, come, name] = COUNTED.exec(one) ?? [];
    if (name !== undefined) known.set(name, come === "-");
  }
  const fresh =
    kind === "staged"
      ? []
      : await listOf(["ls-files", "--others", "--exclude-standard", "-z", "--", ...only]);
  return {
    known: [...known.keys()],
    blind: [...known].flatMap(([name, isBlind]) => (isBlind ? [name] : [])),
    // The project can be one folder of the repository, and a pattern can lead out of it.
    fresh: fresh.filter((name) => !name.startsWith("../")),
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
