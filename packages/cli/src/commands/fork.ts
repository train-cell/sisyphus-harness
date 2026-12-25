/**
 * `fork RUN --turn N`: another conversation that begins with the first one up to that turn (plan H12, H13). It has the words and
 * none of the rights: every action is asked for again, and its runs have a budget of their own. What it cannot bring back it names.
 * With `--files` the files of that turn go into a copy of the project, on a branch of its own. The project itself is not changed.
 */
import { BRAND, type KernelClient } from "@harness/protocol";
import {
  copyFiles,
  type Done,
  logOf,
  type Note,
  planRewind,
  SessionTrees,
  type Target,
  type TaskContract,
} from "@harness/runtime";
import { numberOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { findRun, shortId } from "../runs.ts";
import { count, type Look, wrapped } from "../show/look.ts";
import { newRunId } from "../work/begin.ts";
import { type Copy, copyFor } from "../work/copy.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import { storyOf } from "../work/story.ts";
import { contextOf, type Told, type TurnContext } from "../work/turns.ts";
import { applying, busyOthers, inUse, type Owner, recordsFrom, type Where } from "./rewind.ts";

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
  const { given, io, output, kernel, look } = invocation;
  const wanted = numberOf(given, "turn");
  const files = given.options.files === true;
  const system = await kernel.system();
  const owner = await kernel.owner();
  const run_id = await findRun(system, given.places[0] ?? "");
  const run = await system.call("run.get", { run_id });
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
  const project = files
    ? await projectAt(run.contract.project.root, io.env).catch(() => {
        throw new UsageError(
          `the folder of the project is not there any more, so there is nothing to copy: ${run.contract.project.root}`,
        );
      })
    : null;
  const gaps = await gapsOf(system, invocation, told, turn, last, project !== null);
  // Nothing is made before the way is clear: a copy is made only when no other run of the project is open.
  if (project !== null) {
    const where: Where = {
      root: project.ref.root,
      session: run.session_id,
      run: run_id,
      project: run.contract.project,
      part: false,
    };
    const [busy] = await busyOthers(owner, system, where, null);
    if (busy !== undefined) throw inUse(busy.run_id);
  }
  const copy =
    project === null ? null : await copyFor(project, shortId({ run_id: newRunId() }), io.env);
  const { sessionId } = await trees.fork(tree, place.entry.entry_id);
  const copied =
    project === null || copy === null
      ? null
      : await bringing({ kernel, owner, system, project, copy, run, run_id, turn, sessionId });
  const made: Fork = {
    session_id: sessionId,
    parent: { session_id: run.session_id, run_id, turn },
    is_partial: gaps.length > 0,
    gaps,
    ...(copied === null ? {} : { copy: copied }),
  };
  output.result(made, () => forkText(made, look));
  return EXIT.success;
}

/**
 * The files of the turn go into the copy: the state of every file that the runs of the session changed is copied from the project, and
 * then what the runs did from the turn on is undone there, as a rewind does. The record of that rewind is a run of the new conversation.
 */
async function bringing({
  kernel,
  owner,
  system,
  project,
  copy,
  run,
  run_id,
  turn,
  sessionId,
}: {
  readonly kernel: Invocation["kernel"];
  readonly owner: Owner;
  readonly system: KernelClient;
  readonly project: FoundProject;
  readonly copy: Copy;
  readonly run: {
    readonly session_id: string;
    readonly contract: { readonly project: TaskContract["project"] };
  };
  readonly run_id: string;
  readonly turn: number;
  readonly sessionId: string;
}): Promise<CopyOf> {
  const target: Target = { session: run.session_id, run: run_id, turn: turn + 1 };
  const records = await recordsFrom(owner, system, run.session_id, run_id);
  // Every file that the runs changed is copied as the project has it now: the undo below takes back what came after the turn.
  const whole = logOf(records, { session: run.session_id, run: run_id });
  await copyFiles(project.ref.root, copy.folder, whole.paths);
  const plan = await planRewind(copy.folder, records, target);
  const where: Where = {
    root: copy.folder,
    session: sessionId,
    run: run_id,
    project: { ...run.contract.project, root: copy.folder },
    part: false,
  };
  const done = await applying(where, owner, system, kernel.appHome, plan);
  return { folder: copy.folder, branch: copy.branch, done };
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
        ? `the project was at ${short(then.commit)} then and is at ${short(now.base)} now. The copy has the files that the runs changed, and the other files are those of now`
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
    look.quiet(
      "  the copy has the files that the runs changed; other changes of the project that are in no commit are not in it",
    ),
    ...done.kept.map((note) => look.warn(wrapped(`! ${named(note)}`, look.width))),
    ...done.unknown.map((note) => look.warn(wrapped(`! ${named(note)}`, look.width))),
    ...done.failed.map((note) => look.bad(wrapped(`✗ ${named(note)}`, look.width))),
  ];
}
