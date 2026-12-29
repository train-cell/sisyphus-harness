/**
 * `check-changes [BASE]`: somebody who has not seen the work reads what the person has changed, before others do (extras §2). `--stack` does it for
 * each branch of a stack by itself, and `--files` asks no model: it names the files in the order in which a person should read them.
 */
import { gitIn } from "@harness/context";
import { oneLine } from "@harness/tools/text";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { BUDGET_HELP, BUDGET_OPTIONS } from "../work/budget.ts";
import { findingsText, lookedAt, type Result, RULES, saidByGit } from "../work/changes-look.ts";
import { chooseProject } from "../work/choose.ts";
import { ownChanges, type Since } from "../work/own-changes.ts";
import { type Stack, stackOf } from "../work/stack.ts";
import { type Weighed, type Weights, weighed } from "../work/weight.ts";

export const checkChanges: Command = {
  name: "check-changes",
  places: ["BASE?"],
  options: {
    staged: { type: "boolean" },
    path: { type: "string", multiple: true },
    project: { type: "string", short: "C" },
    model: { type: "string" },
    prefer: { type: "string" },
    "local-only": { type: "boolean" },
    most: { type: "string" },
    files: { type: "boolean" },
    stack: { type: "boolean" },
    ...BUDGET_OPTIONS,
  },
  summary: "a second look at what you have changed, before others read it",
  help: `A model that has not seen the work reads your change and the files around it, and says what is wrong and where. It changes nothing and starts no
command. Without BASE it reads what is not committed, new files too. With BASE (main, a commit, HEAD~3) everything since the work went
away from there. ${RULES} in the project says what a review should look at. A closed file such as .env is not read.

  --staged            only what is staged
  --path PATTERN      only these files, for example "src/**". Can be given more than once
  -C, --project DIR   the project (the folder you are in)
  --model NAME        PROVIDER/MODEL. Best one that has not done the work
  --prefer WAY        economy, balanced or thorough
  --local-only        nothing of it leaves this computer
  --most N            show at most N findings, the heaviest first
  --stack             each branch between BASE (the main branch) and here by itself, the lowest first. Each one costs a look
  --files             ask no model. Name the changed files in the order in which to read them: first what other files use
${BUDGET_HELP}

It ends with 0 when nothing important was found, and with 1 when something was. When nobody could look it ends with another number.`,
  run: check,
};

/** These say something about a model or what it finds. */
const ASKING = ["most", "model", "prefer", "local-only", ...Object.keys(BUDGET_OPTIONS)];

async function check(invocation: Invocation): Promise<ExitCode> {
  const { given, output, look } = invocation;
  const since = sinceOf(given);
  const most = numberOf(given, "most") ?? Number.POSITIVE_INFINITY;
  if (most < 1) throw new UsageError("--most is a number from 1");
  const { root } = (await chooseProject(invocation, textOf(given, "project"), "")).ref;
  if (given.options.files === true) return inOrder(invocation, root, since);
  if (given.options.stack === true) return ofStack(invocation, root, since, most);
  const looked = await lookedAt(invocation, { root, since, part: null, most });
  if ("exit" in looked) return looked.exit;
  const { result, isImportant } = looked;
  output.result(result, () =>
    result.files === 0 ? nothingText(since) : findingsText(result, look.width),
  );
  return isImportant ? EXIT.failedCheck : EXIT.success;
}

/** Each branch of a stack by itself: a mistake in a low one is said there, and not again in all that stand on it. */
async function ofStack(
  invocation: Invocation,
  root: string,
  { base, paths }: Since,
  most: number,
): Promise<ExitCode> {
  const { output, look } = invocation;
  const stack = await stackOf(gitIn(root), base).catch(saidByGit);
  if (stack.beside.length > 0)
    output.note(
      look.warn(
        `! ${stack.beside.map((name) => oneLine(name, 200)).join(", ")}: in no line with the others, so ${stack.beside.length === 1 ? "it is" : "they are"} read as a part of the branch above`,
      ),
    );
  const open = await ownChanges(gitIn(root), { kind: "diff", base: null, paths });
  if (open.known.length + open.fresh.length > 0)
    output.note(
      look.warn(
        "! what is not committed belongs to no branch, so nobody reads it here. For that: check-changes",
      ),
    );
  const parts: ({ readonly branch: string; readonly below: string } & Result)[] = [];
  let isImportant = false;
  for (const { branch, below } of stack.parts) {
    output.note(look.quiet(`· ${branch}, on ${below}`));
    const since: Since = { kind: "diff", base: below, until: branch, paths };
    // What is known already was paid for, so it is said also when a later look comes to nothing.
    const tellKnown = () => {
      if (parts.length > 0) output.note(stackText({ ...stack, parts }, look.width));
    };
    const asked = { root, since, part: branch, most };
    const looked = await lookedAt(invocation, asked).catch((error: unknown) => {
      tellKnown();
      throw error;
    });
    if ("exit" in looked) {
      tellKnown();
      return looked.exit;
    }
    parts.push({ branch, below, ...looked.result });
    isImportant ||= looked.isImportant;
  }
  const told = { base: stack.base, beside: stack.beside, parts };
  output.result(told, () => stackText(told, look.width));
  return isImportant ? EXIT.failedCheck : EXIT.success;
}

function stackText(
  {
    base,
    parts,
  }: Pick<Stack, "base"> & { parts: readonly ({ branch: string; below: string } & Result)[] },
  width: number,
): string {
  if (parts.length === 0) return `No branch lies between ${base} and the work here.`;
  return parts
    .map(
      (one) =>
        `${one.branch}, on ${one.below}\n\n${one.files === 0 ? "Nothing is changed." : findingsText(one, width)}`,
    )
    .join("\n\n\n");
}

/** The files alone, for a person who reads them. */
async function inOrder(
  { io, output, kernel, look }: Invocation,
  root: string,
  since: Since,
): Promise<ExitCode> {
  const git = gitIn(root);
  const changes = await ownChanges(git, since).catch(saidByGit);
  if (changes.known.length + changes.fresh.length === 0) {
    output.result({ files: [], unknown: null }, () => nothingText(since));
    return EXIT.success;
  }
  const system = await kernel.system();
  const weights = await weighed({
    ...{ appHome: kernel.appHome, system, root, git, changes },
    signal: io.interrupted,
  });
  output.result(weights, () => orderText(weights));
  if (weights.unknown !== null)
    output.note(look.warn(`! nobody could say of all files who uses them: ${weights.unknown}`));
  return EXIT.success;
}

const orderText = ({ files }: Weights): string => {
  const longest = Math.min(60, Math.max(...files.map(({ file }) => file.length)));
  return files.map((one) => `${oneLine(one.file, 1_000).padEnd(longest)}  ${why(one)}`).join("\n");
};

function why({ place, users, is_gone }: Weighed): string {
  const gone = is_gone ? "gone; " : "";
  if (place === "made") return `${gone}written by a program`;
  if (users === null) return `${gone}nobody has said who uses it`;
  if (users === 0) return `${gone}used by no other file that the index knows`;
  return `${gone}used by ${users === 1 ? "one other file" : `${users} other files`}`;
}

function sinceOf(given: Invocation["given"]): Since {
  const [base = null] = given.places;
  const isStaged = given.options.staged === true;
  if (given.options.stack === true && (isStaged || given.options.files === true))
    throw new UsageError("--stack is about commits, so it goes with neither --staged nor --files");
  const idle = given.options.files === true ? ASKING.filter((name) => name in given.options) : [];
  if (idle[0] !== undefined)
    throw new UsageError(`--files asks no model, so it does not go with --${idle[0]}`);
  // `A..B` would be read as a part of a stack.
  if (base?.includes("..") === true)
    throw new UsageError(`name one branch or one commit, not ${JSON.stringify(base)}`);
  if (isStaged && base !== null)
    throw new UsageError("--staged is about the last commit, so it takes no BASE");
  // The words of a message could not hold it.
  if (base !== null && /[\s"]/u.test(base))
    throw new UsageError(
      `${JSON.stringify(base)} cannot be named here. Name the commit that it stands for`,
    );
  const paths = given.options.path;
  const all = Array.isArray(paths) ? paths.map(String) : [];
  const wrong = all.find((path) => path === "" || /[\s"]/u.test(path) || path.startsWith(":"));
  if (wrong !== undefined)
    throw new UsageError(
      `${JSON.stringify(wrong)} is no pattern for files. Put ? in the place of a blank or a quotation mark`,
    );
  return { kind: isStaged ? "staged" : "diff", base, paths: all };
}

const nothingText = ({ kind, base }: Since): string =>
  base !== null
    ? `Nothing is changed since ${base}.`
    : kind === "staged"
      ? "Nothing is staged."
      : "Nothing is changed that is not committed. Name a branch to look at all of your work, for example: check-changes main";
