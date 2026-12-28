/** `watch-files`: a comment that the person writes into a file and saves begins a task (f-more §1). Every task is a run like any other one. */
import { setTimeout as sleep } from "node:timers/promises";
import { FileLog } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { readArguments, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode, exitOfError } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { Output } from "../output.ts";
import { hasEnded } from "../runs.ts";
import { newRunId } from "../work/begin.ts";
import { BUDGET_HELP, BUDGET_OPTIONS } from "../work/budget.ts";
import { chooseProject } from "../work/choose.ts";
import { MarkedFiles, NOTHING, type Ours } from "../work/marked-files.ts";
import { foundText, goalOf, type Placed } from "../work/marks.ts";
import { chooseModel, mustBeUsable } from "../work/provider.ts";
import { recordsFrom } from "./rewind.ts";
import { run } from "./run.ts";

/** These are handed on to each task as they were given. */
const HANDED_ON = ["model", "prefer", "effort", ...Object.keys(BUDGET_OPTIONS)] as const;
const MODES = ["ask", "accept-edits"];

export const watchFiles: Command = {
  name: "watch-files",
  places: [],
  options: {
    mode: { type: "string", short: "m" },
    project: { type: "string", short: "C" },
    once: { type: "boolean" },
    model: { type: "string" },
    prefer: { type: "string" },
    effort: { type: "string" },
    "local-only": { type: "boolean" },
    check: { type: "string", multiple: true },
    "no-check": { type: "boolean" },
    ...BUDGET_OPTIONS,
  },
  summary: "begins a task when you save a comment that ends in AI!",
  help: `Write in your own editor. A comment that ends in AI! is a task, one that ends in AI? is a question, and one that ends in AI is something
to know for the task that comes next:

  // Read this file once and keep it for the day. AI!

The task takes the comment out of the file when it is done. A question is answered here, and changes nothing. One task works at a time, each
is a conversation of its own, and a comment that you save meanwhile is the next one. Ctrl-C ends the task that works, or the wait.
Only what you write while this command waits counts: not what was there before, not what git brings in, not what a task has written, here or elsewhere,
and nothing in a file that git ignores or that may hold keys, such as .env.

  -m, --mode MODE     ask (asks before each change) or accept-edits (changes files without asking). Without it: ask
  -C, --project DIR   the project (the folder you are in). It needs git
  --once              end after the first task, with its exit code
  --model NAME        PROVIDER/MODEL, for these tasks only
  --prefer WAY        economy, balanced or thorough
  --effort LEVEL      low, medium, high, xhigh or max, for a model that takes one
  --local-only        nothing of it leaves this computer
  --check COMMAND     has to pass at the end of each task. Can be given more than once. Without it the tests of the project are used
  --no-check          nothing is measured at the end
The limits are those of each task:
${BUDGET_HELP}`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const mode = modeIn(textOf(given, "mode"));
  const project = await chooseProject(invocation, textOf(given, "project"), "");
  const { root } = project.ref;
  if (!project.isGit)
    throw new UsageError(
      `git says which words are new, and ${root} has none. Begin with: git init`,
    );
  // What can be wrong for each task is said now, and not after the first comment.
  mustBeUsable(chooseModel(await readModels(kernel.appHome), textOf(given, "model")));
  const files = await MarkedFiles.open(root);
  const waits = () =>
    output.note(
      look.quiet(
        `· waits for a comment that ends in AI! (do it) or AI? (answer it). Ctrl-C ends it`,
      ),
    );
  const watch = { root, begun: new Set<string>() };
  let toldMany = false;
  waits();
  let ours: Ours | undefined;
  for (let took = 0; ; ) {
    const many = files.tooMany;
    if (many !== null && !toldMany)
      output.note(
        look.warn(
          `! ${many.toLocaleString("en")} files are changed, and it looks only at the first 2,000 of them. Commit what is yours, and let git ignore what a program has made`,
        ),
      );
    toldMany = many !== null;
    // Right after a task it is looked at once: the person can have written the next one meanwhile.
    if (ours === undefined && !(await pause(took, io.interrupted))) return EXIT.success;
    const began = performance.now();
    const { fresh, notes, left } = await files.look(ours, (since) =>
      writtenByOthers(invocation, watch, since),
    );
    took = performance.now() - began;
    ours = undefined;
    for (const { mark, why } of left)
      output.note(look.warn(`! ${foundText(mark)}\n  begins nothing: ${why}`));
    if (fresh.length === 0) continue;
    for (const mark of fresh) output.note(look.strong(foundText(mark)));
    const run_id = newRunId();
    watch.begun.add(run_id);
    const done = await oneTask(invocation, { root, mode, marks: [...fresh, ...notes], run_id });
    if (io.interrupted.aborted) return EXIT.interrupted;
    if (given.options.once === true) return done.exit;
    ours = done.ours;
    waits();
  }
}

/**
 * The program looks for itself, and does not wait for a notice of the system: that comes late, or not at all, from a drive of another computer,
 * from a container, or when the part of the system that gives it is ill. Where a look takes long it looks less often, so that it needs little of
 * the computer, and still often enough for somebody who has just saved a file.
 */
const LOOK_MS = 1_000;
const MOST_MS = 5_000;
const SHARE = 10;

/** False when the person ends the wait. */
const pause = (took: number, signal: AbortSignal): Promise<boolean> =>
  sleep(Math.min(MOST_MS, Math.max(LOOK_MS, took * SHARE)), true, { signal }).catch(
    // intentionally ignored: the only thing that ends it early is the signal
    () => false,
  );

function modeIn(typed = "ask"): string {
  if (MODES.includes(typed)) return typed;
  throw new UsageError(
    typed === "worktree"
      ? "--mode worktree works in a copy, and your comment stands in your own files. Take ask or accept-edits"
      : `--mode is ${MODES.join(" or ")} here, not "${oneLine(typed, 40)}"`,
  );
}

interface Task {
  readonly root: string;
  readonly mode: string;
  readonly marks: readonly Placed[];
  readonly run_id: string;
}

async function oneTask(
  invocation: Invocation,
  { root, mode, marks, run_id }: Task,
): Promise<{ readonly exit: ExitCode; readonly ours: Ours }> {
  const { given, io, output } = invocation;
  const isQuestion = marks.every(({ kind }) => kind !== "do");
  const checks = given.options.check as readonly string[] | undefined;
  const words = [
    ...["--project", root],
    // Whoever only asks gets no tool that changes something, whatever the mode is.
    ...(isQuestion
      ? ["--mode", "ask", "--tools", "read,search", "--no-check"]
      : [
          ...["--mode", mode],
          ...(checks ?? []).flatMap((one) => ["--check", one]),
          ...(given.options["no-check"] === true ? ["--no-check"] : []),
        ]),
    // The words of a comment are no names of files with @.
    "--no-attachments",
    ...HANDED_ON.flatMap((name) => {
      const value = given.options[name];
      return typeof value === "string" ? [`--${name}`, value] : [];
    }),
    ...(given.options["local-only"] === true ? ["--local-only"] : []),
  ];
  // Each task has its one result, so with `--json` there is one line for each.
  const paper = new Output(output.form, io.stdout, io.stderr, io.env.HOME);
  let exit: ExitCode;
  try {
    exit = await run.run({
      ...invocation,
      given: readArguments(run, [...words, "--", goalOf(marks)]),
      output: paper,
      assigned: { run_id },
    });
  } catch (error) {
    // One task that cannot be done is no reason not to wait for the next one.
    exit = io.interrupted.aborted ? EXIT.interrupted : exitOfError(error);
    paper.failure(error, exit);
  }
  await paper.flush();
  return { exit, ours: io.interrupted.aborted ? NOTHING : await writtenBy(invocation, run_id) };
}

/** The files that the task has written, as its record names them. A command in it can have written more than anybody has seen. */
async function writtenBy({ kernel }: Invocation, run_id: string): Promise<Ours> {
  const [owner, system] = [await kernel.owner(), await kernel.system()];
  // intentionally ignored: a task that did not begin has no record, and has written nothing
  const found = await system.call("run.get", { run_id }).catch(() => null);
  if (found === null) return NOTHING;
  const where = { session: found.session_id, root: found.contract.project.root };
  const log = new FileLog();
  for (const { runId, events } of await recordsFrom(owner, system, where)) log.add(runId, events);
  return { paths: new Set(log.paths), isUnsure: log.unknown.length > 0 };
}

/**
 * The same for every task in this folder that this program has not begun, and that worked since the last look: one in another terminal, a job, one from
 * a phone. Its marks are words of a model, and a model gives no orders here.
 */
async function writtenByOthers(
  { kernel }: Invocation,
  { root, begun }: { readonly root: string; readonly begun: ReadonlySet<string> },
  since: number,
): Promise<Ours> {
  const [owner, system] = [await kernel.owner(), await kernel.system()];
  const { runs } = await system.call("run.list", { limit: 500 });
  const late = runs.filter(
    (run) => !begun.has(run.run_id) && (!hasEnded(run) || Date.parse(run.updated_at) >= since),
  );
  const log = new FileLog();
  for (const session of new Set(late.map(({ session_id }) => session_id)))
    for (const { runId, events } of await recordsFrom(owner, system, { session, root }))
      if (late.some(({ run_id }) => run_id === runId)) log.add(runId, events);
  return { paths: new Set(log.paths), isUnsure: log.unknown.length > 0 };
}
