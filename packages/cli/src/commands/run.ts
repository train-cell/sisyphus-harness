/** `run GOAL`: a task from its goal to its receipt (plan H12). The same run can be watched, answered and stopped from any other terminal. */
import { BRAND } from "@harness/protocol";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson, readAll } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { shortId } from "../runs.ts";
import { attend } from "../work/attend.ts";
import { begin, type Earlier, earlier, type Job, newRunId } from "../work/begin.ts";
import { BUDGET_HELP, BUDGET_OPTIONS, capsOf } from "../work/budget.ts";
import { checksFor, testCommandOf } from "../work/checks.ts";
import { goalIn, MODE_HELP, type Mode, modeOf } from "../work/contract.ts";
import { copyFor } from "../work/copy.ts";
import { giveAway, WORKER } from "../work/detach.ts";
import { projectAt } from "../work/project.ts";
import { adapterOf, chooseModel } from "../work/provider.ts";

const MINUTE = 60_000;
/** A detached run waits this long for an answer from another terminal. */
const DETACHED_MINUTES = 60;
const MOST_MINUTES = 7 * 24 * 60;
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
    detach: { type: "boolean", short: "d" },
    continue: { type: "boolean", short: "c" },
    session: { type: "string" },
    "no-servers": { type: "boolean" },
    "wait-minutes": { type: "string" },
    ...BUDGET_OPTIONS,
  },
  summary: "do a task: say in your own words what you want",
  help: `GOAL is what you want, in your own words. With - it is read from standard input.
${MODE_HELP}
  -C, --project DIR   the project (the folder you are in)
  --model NAME        PROVIDER/MODEL, for this run only
  --check COMMAND     has to pass at the end. Can be given more than once. Without it the tests of the project are used
  --scope PATH        only this file or folder may change. Can be given more than once
${BUDGET_HELP}
  -c, --continue      go on with the last conversation of the project, within the same limits
  --session ID        go on with this one
  -d, --detach        work in the background. Come back with: ${BRAND.command} watch RUN
  --wait-minutes N    how long a question waits for ${BRAND.command} approve when nobody is at this terminal (0, with --detach ${DETACHED_MINUTES})
  --no-servers        without the MCP servers of the project`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const goal = await goalOf(invocation);
  const found = await projectAt(textOf(given, "project") ?? io.cwd, io.env);
  const isDetached = given.options.detach === true;
  const minutes = numberOf(given, "wait-minutes") ?? (isDetached ? DETACHED_MINUTES : 0);
  if (minutes > MOST_MINUTES) throw new UsageError(`--wait-minutes is at most ${MOST_MINUTES}`);
  // Everything that can be wrong is looked at before the kernel begins anything.
  const file = await readModels(kernel.appHome);
  const typed = textOf(given, "session") ?? null;
  const goesOn = typed !== null || given.options.continue === true;
  if (goesOn && !kernel.hasHome) throw new UsageError("there is no conversation yet");
  if (!goesOn) adapterOf(chooseModel(file, textOf(given, "model")));
  const system = await kernel.system();
  const before = goesOn ? await earlier(system, typed, found.ref.project_id) : null;
  const model = chooseModel(file, textOf(given, "model") ?? before?.model);
  adapterOf(model);

  const run_id = newRunId();
  const mode = given.options.mode === undefined && before !== null ? modeIn(before) : modeOf(given);
  // A conversation that began in a copy goes on there.
  const base = before === null ? found : await projectAt(before.contract.project.root, io.env);
  const copy =
    mode === "worktree" && before === null
      ? await copyFor(found, shortId({ run_id }), io.env)
      : null;
  const project = copy?.project ?? {
    ...base,
    ref: before === null ? base.ref : before.contract.project,
  };
  if (copy !== null && found.changed.length > 0) {
    output.note(
      look.warn(
        `${found.changed.length} changed files are in no commit, so the copy does not have them`,
      ),
    );
  }
  const named = wordsOf(given.options.check);
  const scope = wordsOf(given.options.scope);
  const hasBudget = Object.keys(BUDGET_OPTIONS).some((name) => given.options[name] !== undefined);
  const hasServers = given.options["no-servers"] !== true;
  const grant = await begin(system, {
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
    scope: before !== null && scope.length === 0 ? before.contract.editable_scope : scope,
    ...(before === null ? {} : { tree: before.tree }),
    ...(copy === null
      ? {}
      : { copy: { folder: copy.folder, branch: copy.branch, original: found.ref.root } }),
  });
  const job: Job = {
    grant,
    model: model.name,
    after: before?.tree.last?.entry.entry_id ?? null,
    hasServers,
    patienceMs: minutes * MINUTE,
  };
  if (copy !== null)
    output.note(look.quiet(`· works in ${copy.folder} on the branch ${copy.branch}`));
  if (!isDetached) return attend(invocation, job);
  const { log } = await giveAway(job, kernel.appHome, { ...io.env });
  output.result({ run_id, session_id: grant.run.session_id, log }, () =>
    [
      look.good(`✓ ${shortId({ run_id })} works in the background`),
      look.quiet(`  watch it: ${BRAND.command} watch ${shortId({ run_id })}`),
      look.quiet(`  stop it:  ${BRAND.command} cancel ${shortId({ run_id })}`),
    ].join("\n"),
  );
  return EXIT.success;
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
