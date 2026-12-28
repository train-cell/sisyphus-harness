/** What a person has changed in a project, as git says it. No program that the repository names is started, and nothing is written. */
import type { GitRunner } from "@harness/context";
import { UsageError } from "../errors.ts";

/** What is changed and not committed, only what is staged, or everything since the work went away from another branch. */
export interface Since {
  readonly kind: "diff" | "staged";
  /** A branch or a commit, or null for the last commit. */
  readonly base: string | null;
  /** The commit at which the change ends, for one part of a stack. Without it the change ends in the files as they are now. */
  readonly until?: string;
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
  /** What a file had before the change. Null for a new one, and for one that is too long to be asked about. */
  readonly before: (name: string) => Promise<string | null>;
}

const DIFF = [
  "diff",
  ...["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--relative"],
  // Whoever reads a patch finds the names and the places in it, however the person has set git up.
  ...["--src-prefix=a/", "--dst-prefix=b/", "--unified=3"],
  // A submodule has settings of its own, with programs in them, so only its commit is compared.
  ...["--submodule=short", "--ignore-submodules=dirty"],
];
/** An older text with more letters than this is not looked at. */
const MOST_OLD = 500_000;
/** A computer starts no command that is longer than about a million signs, and a change can have more names than fit into that. */
const MOST_NAMES_AT_ONCE = 200_000;
/** What stands around each name: the word before it, and its place in the list. */
const AROUND = 32;

/** Asks git about all of these files, in as many commands as it takes, and puts what it says together. */
export async function aboutAll(
  names: readonly string[],
  ask: (some: readonly string[]) => Promise<string>,
): Promise<string> {
  const said: string[] = [];
  let some: string[] = [];
  let long = 0;
  for (const name of names) {
    const more = Buffer.byteLength(name) + AROUND;
    if (long + more > MOST_NAMES_AT_ONCE && some.length > 0) {
      said.push(await ask(some));
      [some, long] = [[], 0];
    }
    some.push(name);
    long += more;
  }
  if (some.length > 0) said.push(await ask(some));
  return said.join("");
}

/** Lines that have come and gone, and the name. For a file without a text there are no numbers. */
const COUNTED = /^(-|\d+)\t(?:-|\d+)\t(.+)$/su;

/** `diff`, `staged`, `diff:main`, `diff:main..part`, and after ` -- ` the files, as `@` names them. Null for any other word. */
export function sinceIn(name: string): Since | null {
  const [, kind, base, paths] = /^(diff|staged)(?::(\S+))?(?: -- (.+))?$/u.exec(name) ?? [];
  if (kind === undefined || (kind === "staged" && base !== undefined)) return null;
  // No name of git has two points in it.
  const [from, until] = base?.split("..") ?? [];
  return {
    kind: kind as Since["kind"],
    base: from ?? null,
    ...(until === undefined ? {} : { until }),
    paths: paths === undefined ? [] : paths.split(" ").filter((one) => one !== ""),
  };
}

/** Without quotes a word ends at some signs, such as a bracket, and it does not have the point after it. */
const PLAIN = /^(?:diff|staged)(?::[\p{L}\p{N}_./~^+%=#-]*[\p{L}\p{N}_/~^+-])?$/u;

/** The word that names these changes in a message. */
export const wordOf = ({ kind, base, until, paths }: Since): string => {
  const start = `${base ?? ""}${until === undefined ? "" : `..${until}`}`;
  const name = `${kind}${start === "" ? "" : `:${start}`}${paths.length === 0 ? "" : ` -- ${paths.join(" ")}`}`;
  return PLAIN.test(name) ? `@${name}` : `@"${name}"`;
};

/** The same for a person. */
export const whatOf = ({ kind, base, until }: Since): string =>
  base !== null
    ? `what is changed ${until === undefined ? `since ${base}` : `from ${base} to ${until}`}`
    : kind === "staged"
      ? "what is staged"
      : "what is changed and not committed";

export async function ownChanges(
  git: GitRunner,
  { kind, base, until, paths }: Since,
): Promise<OwnChanges> {
  const start = await startOf(git, kind, base, until);
  // With two commits git looks at neither the index nor the files.
  const since = until === undefined ? [start] : [start, await commitOf(git, until)];
  const only = paths.map((path) => `:(glob)${path}`);
  const listOf = async (args: readonly string[]) =>
    (await git(args)).split("\0").filter((one) => one !== "");
  const known = new Map<string, boolean>();
  for (const one of await listOf([...DIFF, "--numstat", "-z", ...since, "--", ...only])) {
    const [, come, name] = COUNTED.exec(one) ?? [];
    if (name !== undefined) known.set(name, come === "-");
  }
  const fresh =
    kind === "staged" || until !== undefined
      ? []
      : await listOf(["ls-files", "--others", "--exclude-standard", "-z", "--", ...only]);
  return {
    known: [...known.keys()],
    blind: [...known].flatMap(([name, isBlind]) => (isBlind ? [name] : [])),
    // The project can be one folder of the repository, and a pattern can lead out of it.
    fresh: fresh.filter((name) => !name.startsWith("../")),
    patch: (names) =>
      aboutAll(names, (some) =>
        git([...DIFF, ...since, "--", ...some.map((name) => `:(literal)${name}`)]),
      ),
    before: (name) => oldText(git, start === "--cached" ? "HEAD" : start, name),
  };
}

/** What a file had in a commit. Null when it was not there, when it has no text, and when it is too long to be asked about. */
export const oldText = (git: GitRunner, commit: string, name: string): Promise<string | null> =>
  // `./` is the folder of the project, which can be one folder of the repository.
  git(["cat-file", "blob", `${commit}:./${name}`]).then(
    (text) => (text.length > MOST_OLD || text.includes("\0") ? null : text),
    () => null,
  );

const commitIn = (git: GitRunner, name: string): Promise<string | null> =>
  git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`]).then(
    (hash) => hash.trim(),
    () => null,
  );

/** The commit that a person names. */
export async function commitOf(git: GitRunner, name: string): Promise<string> {
  const hash = await commitIn(git, name);
  if (hash === null)
    throw new UsageError(`git knows no branch and no commit ${JSON.stringify(name)}`);
  return hash;
}

async function startOf(
  git: GitRunner,
  kind: Since["kind"],
  base: string | null,
  until: string | undefined,
): Promise<string> {
  // A folder without a repository says so itself, in the words of git.
  await git(["rev-parse", "--git-dir"]);
  const head = await commitIn(git, until ?? "HEAD");
  // Before the first commit everything that git knows is staged.
  if (base === null) return kind === "staged" || head === null ? "--cached" : "HEAD";
  const other = await commitOf(git, base);
  if (head === null) return "--cached";
  const common = await git(["merge-base", other, head]).then(
    (hash) => hash.trim(),
    () => null,
  );
  if (common === null) throw new UsageError(`${base} and the work here have no commit in common`);
  return common;
}
