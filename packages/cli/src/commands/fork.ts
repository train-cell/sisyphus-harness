/**
 * `fork RUN --turn N`: another conversation that begins with the first one up to that turn (plan H12, H13). It has the words and
 * none of the rights: every action is asked for again, and its runs have a budget of their own. What it cannot bring back it names.
 * With `--files` the files of that turn go into a copy of the project, on a branch of its own. The project itself is not changed.
 */
import { gitIn } from "@harness/context";
import { BRAND, type KernelClient } from "@harness/protocol";
import {
  copyFiles,
  type Done,
  logOf,
  type Note,
  planRewind,
  SessionTrees,
  type Target,
} from "@harness/runtime";
import { numberOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { findRun, isRewind, shortId } from "../runs.ts";
import { count, type Look, wrapped } from "../show/look.ts";
import { newRunId } from "../work/begin.ts";
import { type Copy, copyFor, dropCopy } from "../work/copy.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import { storyOf } from "../work/story.ts";
import { contextOf, type Told, type TurnContext } from "../work/turns.ts";
import { applying, busyOthers, inUse, recordsFrom, type Where } from "./rewind.ts";

type Run = Awaited<ReturnType<typeof runOf>>;
const runOf = (system: KernelClient, run_id: string) => system.call("run.get", { run_id });

interface Fork {
  readonly session_id: string;
  readonly parent: { readonly session_id: string; readonly run_id: string; readonly turn: number };
  /** Something of that turn is not here any more, or is another one now. */
  readonly is_partial: boolean;
  readonly gaps: readonly string[];
  /** With `--files`: the copy that holds the files of the turn, and what was brought back in it. */
  readonly copy?: CopyOf;
}

interface CopyOf {
  readonly folder: string;
  readonly branch: string;
  readonly done: Done;
}

export const fork: Command = {
  name: "fork",
  places: ["RUN"],
  options: { turn: { type: "string" }, files: { type: "boolean" } },
  summary: "try another way from an earlier turn of a run",
  help: `RUN is an ID, the beginning of one, or "last".
  --turn N        the last turn that the new conversation keeps (all of them)
  --files         the files of that turn go into a copy of the project, on a branch of its own. The project is not changed
The files stay as they are now without --files. ${BRAND.command} rewind brings back the files of a turn. Go on with: ${BRAND.command} run --session ID "…", and with --mode worktree in a copy.`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, output, kernel, look } = invocation;
  const wanted = numberOf(given, "turn");
  const files = given.options.files === true;
  const system = await kernel.system();
  // A rewind has no turn, and the files of a fork come with one. So the last run is the last work.
  const run_id = await findRun(system, given.places[0] ?? "", (one) => !isRewind(one));
  const run = await runOf(system, run_id);
  const story = await storyOf(system, run_id);
  const last = story.turns.at(-1)?.number;
  if (last === undefined)
    throw new UsageError("this run has no turn yet, so there is nothing to fork");
  const turn = wanted ?? last;
  if (!story.turns.some(({ number }) => number === turn))
    throw new UsageError(`this run has the turns 1 to ${last}`);

  const trees = new SessionTrees(system);
  const tree = await trees.read(run.session_id);
  const ownTurn = (story.follows?.turn ?? 0) + turn;
  const place = tree.nodes.findLast(
    (node) => node.run_id === run_id && node.entry.turn_index <= ownTurn,
  );
  if (place === undefined) throw new UsageError("nothing of this turn was kept");
  const told: Told = { run, story, routes: [], next_run_id: null, forked_from: null };
  const gaps = await gapsOf(system, invocation, told, turn, last, files);
  const begin = async () => (await trees.fork(tree, place.entry.entry_id)).sessionId;
  const made = files
    ? await withFiles(invocation, { system, run, turn, begin })
    : { session_id: await begin(), gaps: [] };
  const all = [...gaps, ...made.gaps];
  const result: Fork = {
    ...{ session_id: made.session_id, parent: { session_id: run.session_id, run_id, turn } },
    ...{ is_partial: all.length > 0, gaps: all },
    ...("copy" in made ? { copy: made.copy } : {}),
  };
  output.result(result, () => forkText(result, look));
  return EXIT.success;
}

interface WithFiles {
  readonly session_id: string;
  readonly gaps: readonly string[];
  readonly copy: CopyOf;
}

/**
 * The files of the turn go into a copy: every file that the runs of the session changed comes from the project as it is now, and then what
 * was done after the turn is undone there, as a rewind does. The record of that rewind is a run of the new conversation, so the conversation
 * begins only when nothing is left that can be known before. When something fails, the copy goes away again.
 */
async function withFiles(
  { io, kernel }: Invocation,
  {
    system,
    run,
    turn,
    begin,
  }: {
    readonly system: KernelClient;
    readonly run: Run;
    readonly turn: number;
    readonly begin: () => Promise<string>;
  },
): Promise<WithFiles> {
  const { run_id, session_id } = run;
  const { root } = run.contract.project;
  const project = await projectAt(root, io.env).catch(() => {
    throw new UsageError(
      `the folder of the project is not there any more, so there is nothing to copy: ${root}`,
    );
  });
  const owner = await kernel.owner();
  const at = { run: run_id, part: false };
  const here: Where = {
    ...at,
    root: project.ref.root,
    session: session_id,
    project: run.contract.project,
  };
  const [busy] = await busyOthers(owner, system, here, null);
  if (busy !== undefined) throw inUse(busy.run_id);
  const records = await recordsFrom(owner, system, session_id);
  const [first] = records;
  const changed =
    first === undefined ? [] : logOf(records, { session: session_id, run: first.runId }).paths;
  const copy = await copyFor(project, shortId({ run_id: newRunId() }), io.env);
  const { folder, branch } = copy;
  try {
    await copyFiles(project.ref.root, folder, changed);
    const target: Target = { session: session_id, run: run_id, turn: turn + 1 };
    const plan = await planRewind(folder, records, target);
    const session = await begin();
    const there: Where = {
      ...at,
      root: folder,
      session,
      project: { ...run.contract.project, root: folder },
    };
    const done = await applying(there, owner, system, kernel.appHome, plan);
    const gaps = othersGap(project.changed.filter((path) => !changed.includes(path)));
    return { session_id: session, gaps, copy: { folder, branch, done } };
  } catch (error) {
    await takeBack(project.ref.root, copy);
    throw error;
  }
}

/** Nobody has worked in this copy yet, and what is in it is in the project too. */
async function takeBack(root: string, copy: Copy): Promise<void> {
  const git = gitIn(copy.folder);
  const empty = async () => {
    await git(["reset", "--quiet", "--hard"]);
    await git(["clean", "--quiet", "-ffd"]);
  };
  // intentionally ignored: a copy that cannot be emptied stays, and what went wrong first is what the person has to read
  await empty().catch(() => undefined);
  await dropCopy(root, copy);
}

/** Changes of a person, or of another conversation, that no commit has. */
function othersGap(paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const some = paths.slice(0, 5).join(", ");
  const more = paths.length > 5 ? ` and ${paths.length - 5} more` : "";
  const files = count(paths.length, "file that is", "files that are");
  return [
    `the copy does not have ${files} in no commit and not from this conversation: ${some}${more}`,
  ];
}

/** What of that turn the fork does not have, by comparing what was kept with what is here now. */
async function gapsOf(
  system: KernelClient,
  { io, kernel }: Invocation,
  told: Told,
  turn: number,
  last: number,
  copied: boolean,
): Promise<string[]> {
  const { run, story } = told;
  const { root } = run.contract.project;
  // intentionally ignored: a project that cannot be found is said in the next line
  const now = await projectAt(root, io.env).catch(() => null);
  if (now === null) return [`the folder of the project is not there any more: ${root}`];
  // The context before the next turn is the one after this turn.
  const then = await contextOf(system, told, Math.min(turn + 1, last));
  const model = story.setup?.model ?? null;
  const chosen = (await readModels(kernel.appHome)).default;
  return [
    ...filesGap(then, now, turn, last, copied),
    ...(model !== null && chosen !== null && model !== chosen
      ? [
          `the run worked with ${model}. A new run takes your default, ${chosen}, unless you name one`,
        ]
      : []),
  ];
}

function filesGap(
  then: TurnContext | null,
  now: FoundProject,
  turn: number,
  last: number,
  copied: boolean,
): string[] {
  if (then === null) return ["nothing was kept of the state of the files at that turn"];
  if (then.commit !== now.base)
    return [
      copied
        ? `the project was at ${short(then.commit)} then and is at ${short(now.base)} now. The copy has what this conversation changed, and the other files are the ones of now`
        : `the project was at ${short(then.commit)} then and is at ${short(now.base)} now. The files are the ones of now`,
    ];
  if (!copied && turn < last && (then.changed_files > 0 || now.changed.length > 0))
    return [
      `${count(then.changed_files, "file")} had changes then, ${now.changed.length} now. The files are the ones of now`,
    ];
  return [];
}

const short = (commit: string | null): string => commit?.slice(0, 12) ?? "no commit";

function forkText({ session_id, parent, gaps, copy }: Fork, look: Look): string {
  return [
    look.good(`✓ a conversation of its own, from turn ${parent.turn} of ${shortId(parent)}`),
    ...gaps.map((gap) => look.warn(wrapped(`! ${gap}`, look.width))),
    ...(copy === undefined ? [] : copyLines(copy, parent.turn, look)),
    look.quiet("  no approval came along, and its runs have a budget of their own"),
    ...(copy === undefined
      ? [
          look.quiet(
            `  the files stay as they are now: ${BRAND.command} rewind brings back the files of a turn`,
          ),
        ]
      : []),
    look.quiet(`  go on: ${BRAND.command} run --session ${session_id} "…"`),
  ].join("\n");
}

function copyLines({ folder, branch, done }: CopyOf, turn: number, look: Look): string[] {
  const named = (note: Note) => `${note.path}: ${note.why}`;
  return [
    look.good(
      `✓ the files of turn ${turn} are in ${folder} (branch ${branch}). The project is not changed`,
    ),
    ...done.kept.map((note) => look.warn(wrapped(`! ${named(note)}`, look.width))),
    ...done.unknown.map((note) => look.warn(wrapped(`! ${named(note)}`, look.width))),
    ...done.failed.map((note) => look.bad(wrapped(`✗ ${named(note)}`, look.width))),
  ];
}
