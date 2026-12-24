/** `run GOAL`: a task from its goal to its receipt (plan H12). The same run can be watched, answered and stopped from any other terminal. */
import { readOwn, readProject } from "@harness/importers";
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, UsageError } from "../errors.ts";
import type { ExitCode } from "../exit.ts";
import { hasPerson, readAll } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { shortId } from "../runs.ts";
import { beginText } from "../show/contract.ts";
import { attend } from "../work/attend.ts";
import { begin, type Earlier, earlier, type Job, newRunId } from "../work/begin.ts";
import { BUDGET_HELP, BUDGET_OPTIONS, capsOf } from "../work/budget.ts";
import { checksFor, testCommandOf } from "../work/checks.ts";
import { chooseProject } from "../work/choose.ts";
import { goalIn, MODE_HELP, type Mode, modeOf } from "../work/contract.ts";
import { copyFor, dropCopy, leftOut } from "../work/copy.ts";
import { WORKER } from "../work/detach.ts";
import { goOn, patienceOf, WORKING_HELP, WORKING_OPTIONS } from "../work/go-on.ts";
import { spelledOut } from "../work/named.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import { chooseModel, meet, mustBeUsable } from "../work/provider.ts";
import { sameModel } from "../work/same-model.ts";
import { setupOfRun } from "../work/story.ts";

const GOAL_BYTES = 1 << 20;
const JOB_BYTES = 4 << 20;

export const run: Command = {
  name: "run",
  places: ["GOAL..."],
  options: {
    mode: { type: "string", short: "m" },
    project: { type: "string", short: "C" },
    model: { type: "string" },
    check: { type: "string", multiple: true },
    scope: { type: "string", multiple: true },
    continue: { type: "boolean", short: "c" },
    session: { type: "string" },
    "no-servers": { type: "boolean" },
    ...WORKING_OPTIONS,
    ...BUDGET_OPTIONS,
  },
  summary: "do a task: say in your own words what you want",
  help: `GOAL is what you want, in your own words. With - it is read from standard input. A goal that begins with /NAME sends the command or
the skill of the project or of your own with that name, and the words after it.
${MODE_HELP}
  -C, --project DIR   the project (the folder you are in)
  --model NAME        PROVIDER/MODEL, for this run only
  --check COMMAND     has to pass at the end. Can be given more than once. Without it the tests of the project are used
  --scope PATH        only this file or folder may change. Can be given more than once
${BUDGET_HELP}
  -c, --continue      go on with the last conversation of the project, within the same limits
  --session ID        go on with this one
${WORKING_HELP}
  --no-servers        without the MCP servers of the project`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const typed = await goalOf(invocation);
  const found = await chooseProject(invocation, textOf(given, "project"), typed);
  const isDetached = given.options.detach === true;
  const patienceMs = patienceOf(given, isDetached);
  // Everything that can be wrong is looked at before the kernel begins anything.
  const { goal, from } = await spelledOut(
    typed,
    { name: "project", root: found.ref.root, setup: await readProject(found.ref.root) },
    { name: "own", root: kernel.appHome, setup: await readOwn(kernel.appHome) },
  );
  if (from !== null) output.note(look.quiet(`· the text is from ${from}`));
  const file = await readModels(kernel.appHome);
  const session = textOf(given, "session") ?? null;
  const goesOn = session !== null || given.options.continue === true;
  if (goesOn && !kernel.hasHome) throw new UsageError("there is no conversation yet");
  if (!goesOn) mustBeUsable(chooseModel(file, textOf(given, "model")));
  const system = await kernel.system();
  const before = goesOn ? await earlier(system, session, found.ref.project_id) : null;
  const wanted = textOf(given, "model");
  const model = await meet(chooseModel(file, wanted ?? before?.model), io.interrupted);
  mustBeUsable(model);
  if (before !== null && wanted === undefined)
    await sameModel(invocation, await setupOfRun(system, before.contract.run_id), model);

  const run_id = newRunId();
  const mode = given.options.mode === undefined && before !== null ? modeIn(before) : modeOf(given);
  if (mode === "plan" && wordsOf(given.options.scope).length > 0) {
    throw new UsageError(
      "a plan changes nothing, so it cannot keep the places of --scope. Name them for the run that does the work",
    );
  }
  // A conversation that began in a copy goes on there.
  const base = before === null ? found : await projectAt(before.contract.project.root, io.env);
  const kept: FoundProject = {
    ...base,
    ref: before === null ? base.ref : before.contract.project,
  };
  if (io.interrupted.aborted) throw new Interrupted("nothing was begun");
  // Two conversations never share a copy, so a fork gets its own.
  const needsCopy =
    mode === "worktree" && (before === null || before.isFork || modeIn(before) !== "worktree");
  const home = before?.home ?? found.ref.root;
  const copy = needsCopy ? await copyFor(kept, shortId({ run_id }), io.env, home) : null;
  const project = copy?.project ?? kept;
  const left = copy === null ? null : leftOut(kept);
  if (left !== null) output.note(look.warn(left));
  const named = wordsOf(given.options.check);
  const scope = wordsOf(given.options.scope);
  const hasBudget = Object.keys(BUDGET_OPTIONS).some((name) => given.options[name] !== undefined);
  const hasServers = given.options["no-servers"] !== true;
  const beginning = async () =>
    begin(system, {
      runId: run_id,
      project,
      goal,
      mode,
      model,
      hasServers,
      caps: before !== null && !hasBudget ? before.contract.caps : capsOf(given),
      checks:
        before !== null && named.length === 0 && mode === modeIn(before)
          ? before.contract.acceptance_checks
          : checksFor(mode, named, await testCommandOf(project.ref.root)),
      scope: before !== null && scope.length === 0 ? before.scope : scope,
      ...(before === null ? {} : { tree: before.tree }),
      ...(copy === null
        ? {}
        : { copy: { folder: copy.folder, branch: copy.branch, original: home } }),
    });
  const grant = await beginning().catch(async (error: unknown) => {
    if (copy !== null) await dropCopy(kept.ref.root, copy);
    throw error;
  });
  const job: Job = {
    grant,
    model: model.name,
    after: before?.tree.last?.entry.entry_id ?? null,
    hasServers,
    patienceMs,
  };
  if (io.stderr.isTTY === true) output.note(beginText(grant.run.contract, project.branch, look));
  if (copy !== null)
    output.note(look.quiet(`· works in ${copy.folder} on the branch ${copy.branch}`));
  return goOn(invocation, job, isDetached);
}

const modeIn = ({ contract }: Earlier): Mode =>
  contract.mode === "sandbox_eval" ? "ask" : contract.mode;

const wordsOf = (value: string | boolean | readonly string[] | undefined): readonly string[] =>
  Array.isArray(value)
    ? value.map((word: string) => word.trim()).filter((word) => word !== "")
    : [];

async function goalOf({ given, io }: Invocation): Promise<string> {
  if (given.places.length !== 1 || given.places[0] !== "-") return goalIn(given.places.join(" "));
  if (io.stdin.isTTY === true) {
    throw new UsageError(
      "- reads the goal from a pipe or a file, and here is a keyboard. Write the goal after run",
    );
  }
  const bytes = await readAll(io, GOAL_BYTES);
  if (bytes === null)
    throw new UsageError(
      "the goal is too long. Put the text into a file of the project and name it",
    );
  return goalIn(bytes.toString("utf8"));
}

/** The other side of `--detach`. Only this program starts it. */
export const workOn: Command = {
  name: WORKER,
  places: [],
  options: {},
  isHidden: true,
  summary: "works on a run that another process has begun",
  help: "The run comes through standard input.",
  async run(invocation) {
    const { io } = invocation;
    if (hasPerson(io))
      throw new UsageError(`this is no command for people. Use ${BRAND.command} run --detach`);
    const bytes = await readAll(io, JOB_BYTES);
    if (bytes === null) throw new UsageError("this is no run");
    return attend(invocation, JSON.parse(bytes.toString("utf8")) as Job);
  },
};
