/**
 * `fork RUN --turn N`: another conversation that begins with the first one up to that turn (plan H12, H13). It has the words and
 * none of the rights: every action is asked for again, and its runs have a budget of their own. What it cannot bring back it names.
 * With `--files` the files of that turn go into a copy of the project, on a branch of its own. The project itself is not changed.
 */
import type { Gap } from "@harness/bff";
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
import { findRun, shortId } from "../runs.ts";
import { type Look, wrapped } from "../show/look.ts";
import { everySign } from "../show/signs.ts";
import { carryAim } from "../work/aim.ts";
import { newRunId, refuseJobTalk } from "../work/begin.ts";
import { fullCopy } from "../work/bring.ts";
import { dropFilled } from "../work/copy.ts";
import { aroundIn, getReady } from "../work/copy-command.ts";
import { gapsOf, notKeptGap } from "../work/fork-look.ts";
import { gapText, othersGap } from "../work/forking.ts";
import { placeNow } from "../work/leave-copy.ts";
import { projectAt } from "../work/project.ts";
import { storyOf } from "../work/story.ts";
import { carryStyle } from "../work/style.ts";
import type { Told } from "../work/turns.ts";
import { applying, busyOthers, inUse, recordsFrom, type Where } from "./rewind.ts";

type Run = Awaited<ReturnType<typeof runOf>>;
const runOf = (system: KernelClient, run_id: string) => system.call("run.get", { run_id });

interface Fork {
  readonly session_id: string;
  readonly parent: { readonly session_id: string; readonly run_id: string; readonly turn: number };
  /** Something of that turn is not here any more, or is another one now. */
  readonly is_partial: boolean;
  readonly gaps: readonly Gap[];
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
  const run_id = await findRun(system, given.places[0] ?? "");
  const run = await runOf(system, run_id);
  refuseJobTalk(await system.call("ledger.session_get", { session_id: run.session_id }));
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
  const here = { system, env: invocation.io.env, appHome: kernel.appHome };
  const gaps = await gapsOf(here, told, turn, last, files);
  const begin = async () => {
    const { sessionId } = await trees.fork(tree, place.entry.entry_id);
    await carryAim(kernel.appHome, run.session_id, sessionId);
    await carryStyle(kernel.appHome, run.session_id, sessionId);
    return sessionId;
  };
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
  readonly gaps: readonly Gap[];
  readonly copy: CopyOf;
}

/**
 * The files of the turn go into a copy: every file that the runs of the session changed comes from the project as it is now, and then what
 * was done after the turn is undone there, as a rewind does. The record of that rewind is a run of the new conversation, so the conversation
 * begins only when nothing is left that can be known before. When something fails, the copy goes away again.
 */
async function withFiles(
  invocation: Invocation,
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
  const { io, kernel, output, look } = invocation;
  const { run_id, session_id } = run;
  const root = await placeNow(system, run);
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
    project: { ...run.contract.project, root: project.ref.root },
  };
  const [busy] = await busyOthers(owner, system, here, null);
  if (busy !== undefined) throw inUse(busy.run_id);
  // What was done stands under the folder in which it was done, also when that was a copy that is gone.
  const records = await recordsFrom(owner, system, {
    session: session_id,
    root: run.contract.project.root,
  });
  const [first] = records;
  const changed =
    first === undefined ? [] : logOf(records, { session: session_id, run: first.runId }).paths;
  const { copy, notes } = await fullCopy(
    {
      ...{ appHome: kernel.appHome, env: io.env, signal: io.interrupted },
      tell: (text) => output.note(look.quiet(`· ${text}`)),
    },
    project,
    shortId({ run_id: newRunId() }),
  );
  for (const text of notes) output.note(look.warn(`· ${text}`));
  const { folder, branch } = copy;
  // Nothing takes a conversation back, so the person hears of one that has no files.
  let begun = "";
  try {
    await copyFiles(project.ref.root, folder, changed);
    const target: Target = { session: session_id, run: run_id, turn: turn + 1 };
    const plan = await planRewind(folder, records, target);
    begun = "a new conversation";
    const session = await begin();
    begun = `the new conversation ${session}`;
    const there: Where = {
      ...at,
      root: folder,
      session,
      project: { ...run.contract.project, root: folder },
    };
    const done = await applying(there, owner, system, kernel.appHome, plan);
    // After the files of the turn, because it may read them. It takes the copy away itself when it fails.
    await getReady(copy, { home: project.ref.root, from: project.ref.root }, aroundIn(invocation));
    const gaps = [
      ...(await notKeptGap(system, records)),
      ...othersGap(project.changed.filter((path) => !changed.includes(path))),
    ];
    return { session_id: session, gaps, copy: { folder, branch, done } };
  } catch (error) {
    await dropFilled(project.ref.root, copy);
    if (begun !== "") {
      const text = `! ${begun} had begun and has no files. Do not go on with it: fork again`;
      output.note(look.warn(wrapped(text, look.width)));
    }
    throw error;
  }
}

function forkText({ session_id, parent, gaps, copy }: Fork, look: Look): string {
  return [
    look.good(`✓ a conversation of its own, from turn ${parent.turn} of ${shortId(parent)}`),
    ...gaps.map((gap) => look.warn(wrapped(`! ${gapText(gap)}`, look.width))),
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
  const named = (note: Note) => everySign(`${note.path}: ${note.why}`);
  return [
    look.good(
      `✓ the files of turn ${turn} are in ${folder} (branch ${branch}). The project is not changed`,
    ),
    ...done.kept.map((note) => look.warn(wrapped(`! ${named(note)}`, look.width))),
    ...done.unknown.map((note) => look.warn(wrapped(`! ${named(note)}`, look.width))),
    ...done.failed.map((note) => look.bad(wrapped(`✗ ${named(note)}`, look.width))),
  ];
}
