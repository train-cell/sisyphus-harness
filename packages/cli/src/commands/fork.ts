/**
 * `fork RUN --turn N`: another conversation that begins with the first one up to that turn (plan H12, H13). It has the words and
 * none of the rights: every action is asked for again, and its runs have a budget of their own. What it cannot bring back it names.
 */
import { BRAND, type KernelClient } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";
import { numberOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { findRun, shortId } from "../runs.ts";
import { count, type Look, wrapped } from "../show/look.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import { storyOf } from "../work/story.ts";
import { contextOf, type Told, type TurnContext } from "../work/turns.ts";

interface Fork {
  readonly session_id: string;
  readonly parent: { readonly session_id: string; readonly run_id: string; readonly turn: number };
  /** Something of that turn is not here any more, or is another one now. */
  readonly is_partial: boolean;
  readonly gaps: readonly string[];
}

export const fork: Command = {
  name: "fork",
  places: ["RUN"],
  options: { turn: { type: "string" } },
  summary: "try another way from an earlier turn of a run",
  help: `RUN is an ID, the beginning of one, or "last".
  --turn N        the last turn that the new conversation keeps (all of them)
The files stay as they are now: fork brings no file back. ${BRAND.command} rewind brings back the files of a turn. Go on with: ${BRAND.command} run --session ID "…", and with --mode worktree in a copy.`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, output, kernel, look } = invocation;
  const wanted = numberOf(given, "turn");
  const system = await kernel.system();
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
  const gaps = await gapsOf(system, invocation, told, turn, last);
  const { sessionId } = await trees.fork(tree, place.entry.entry_id);
  const made: Fork = {
    session_id: sessionId,
    parent: { session_id: run.session_id, run_id, turn },
    is_partial: gaps.length > 0,
    gaps,
  };
  output.result(made, () => forkText(made, look));
  return EXIT.success;
}

/** What of that turn the fork does not have, by comparing what was kept with what is here now. */
async function gapsOf(
  system: KernelClient,
  { io, kernel }: Invocation,
  told: Told,
  turn: number,
  last: number,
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
    ...filesGap(then, now, turn, last),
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
): string[] {
  if (then === null) return ["nothing was kept of the state of the files at that turn"];
  if (then.commit !== now.base)
    return [
      `the project was at ${short(then.commit)} then and is at ${short(now.base)} now. The files are the ones of now`,
    ];
  if (turn < last && (then.changed_files > 0 || now.changed.length > 0))
    return [
      `${count(then.changed_files, "file")} had changes then, ${now.changed.length} now. The files are the ones of now`,
    ];
  return [];
}

const short = (commit: string | null): string => commit?.slice(0, 12) ?? "no commit";

function forkText({ session_id, parent, gaps }: Fork, look: Look): string {
  return [
    look.good(`✓ a conversation of its own, from turn ${parent.turn} of ${shortId(parent)}`),
    ...gaps.map((gap) => look.warn(wrapped(`! ${gap}`, look.width))),
    look.quiet("  no approval came along, and its runs have a budget of their own"),
    look.quiet(
      `  the files stay as they are now: ${BRAND.command} rewind brings back the files of a turn`,
    ),
    look.quiet(`  go on: ${BRAND.command} run --session ${session_id} "…"`),
  ].join("\n");
}
