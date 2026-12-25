/**
 * `rewind TARGET [--turn N]`: brings back the files that the harness changed, from turn N of a run (or of the session's last run that
 * changed anything) on, as they were before the first of those changes (plan H12, §7.6). A change that a person made after the harness
 * stays, and it is named. What nobody knows is not touched. A rewind is a change of its own: `rewind rewind:ID` undoes it.
 */
import {
  applyRewind,
  type Done,
  latestRunOf,
  type Plan,
  planRewind,
  storeFor,
  type Target,
} from "@harness/runtime";
import { numberOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { findRun, shortId } from "../runs.ts";
import { count, type Look, wrapped } from "../show/look.ts";
import { projectAt } from "../work/project.ts";

const UNCHANGED = "nothing was changed";

/** Where the files of a target are: the folder of its project, the session, and the run (null: the last one that changed something). */
interface Where {
  readonly root: string;
  readonly session: string;
  readonly run: string | null;
  readonly project_id: string | null;
}

export const rewind: Command = {
  name: "rewind",
  places: ["TARGET"],
  options: { turn: { type: "string" }, yes: { type: "boolean", short: "y" } },
  summary: "bring back the files that the harness changed, from a turn of a run",
  help: `TARGET is a session, or a run: its ID, the beginning of one, or "last". rewind:ID undoes the rewind with that ID.
  --turn N        undo from turn N on (the whole run without it)
  -y, --yes       do not ask again. Needed where there is no terminal
A change of a person after the harness stays, and is named. A file that nobody can know about is not touched.`,
  run: start,
};

async function start(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const typed = given.places[0] ?? "";
  const turn = numberOf(given, "turn");
  if (turn !== undefined && (!Number.isInteger(turn) || turn < 1)) {
    throw new UsageError("--turn is a number from 1");
  }
  const where = await whereOf(invocation, typed);
  const owner = await kernel.owner();
  const open = await owner.call("run.list", {
    open: true,
    limit: 5,
    ...(where.project_id === null
      ? { session_id: where.session }
      : { project_id: where.project_id }),
  });
  if (open.runs.length > 0) {
    throw new UsageError(
      `a run of this project is open (${shortId(open.runs[0] ?? { run_id: "" })}): rewind it after that run has ended`,
    );
  }
  const store = storeFor(kernel.appHome, where.root);
  const run = where.run ?? (await latestRunOf(store, where.session));
  if (run === null) throw new UsageError("nothing of this session was changed by the harness");
  const target: Target = { session: where.session, run, ...(turn === undefined ? {} : { turn }) };
  const plan = await planRewind(where.root, store, target);
  if (plan.actions.length === 0) {
    output.result(emptyOf(plan), () => look.quiet(`nothing to bring back: ${summaryOf(plan)}`));
    return EXIT.success;
  }
  if (given.options.yes !== true) {
    if (!hasPerson(io))
      throw new PersonNeeded("nobody can be asked here. Look at the line above and add --yes");
    output.note(wrapped(`${run}: ${summaryOf(plan)}`, look.width));
    if (!(await askYes(io, "Bring these files back?", UNCHANGED)))
      throw new PersonNeeded(UNCHANGED);
  }
  const done = await applyRewind(where.root, store, plan);
  output.result(done, () => doneText(done, look));
  return done.failed.length > 0 ? EXIT.failedCheck : EXIT.success;
}

/** The folder, session and run of a target. `rewind:ID` is looked for in the folder where the person is. */
async function whereOf({ io, kernel }: Invocation, typed: string): Promise<Where> {
  if (typed.startsWith("rewind:")) {
    const found = await projectAt(io.cwd, io.env);
    const store = storeFor(kernel.appHome, found.ref.root);
    const record = (await store.log()).find((one) => one.run === typed);
    if (record === undefined) throw new UsageError(`${typed} is not a rewind of this folder`);
    return { root: found.ref.root, session: record.session, run: typed, project_id: null };
  }
  const owner = await kernel.owner();
  const system = await kernel.system();
  const sessionRuns = (await owner.call("run.list", { session_id: typed, limit: 500 })).runs;
  const latest = sessionRuns.reduce<(typeof sessionRuns)[number] | null>(
    (best, one) => (best === null || one.created_at > best.created_at ? one : best),
    null,
  );
  if (latest !== null) {
    const run = await system.call("run.get", { run_id: latest.run_id });
    return {
      root: run.contract.project.root,
      session: typed,
      run: null,
      project_id: run.project_id ?? null,
    };
  }
  const run_id = await findRun(system, typed);
  const run = await system.call("run.get", { run_id });
  return {
    root: run.contract.project.root,
    session: run.session_id,
    run: run_id,
    project_id: run.project_id ?? null,
  };
}

const emptyOf = (plan: Plan): Done => ({
  rewind: "",
  restored: [],
  removed: [],
  kept: plan.kept,
  unknown: plan.unknown,
  failed: [],
});

function summaryOf(plan: Plan): string {
  const back = plan.actions.filter((action) => action.to !== null).length;
  const away = plan.actions.length - back;
  return [
    `${count(back, "file")} back`,
    `${count(away, "file")} taken away`,
    `${count(plan.kept.length, "file")} kept, changed by a person`,
    `${count(plan.unknown.length, "file")} not touched, state unknown`,
  ].join(", ");
}

function doneText(done: Done, look: Look): string {
  const lines = [
    look.good(
      `✓ brought back ${count(done.restored.length, "file")}, took away ${count(done.removed.length, "file")}. This rewind is ${done.rewind}: \`rewind ${done.rewind}\` brings those changes back`,
    ),
    ...done.kept.map((note) => look.warn(wrapped(`! kept ${note.path}: ${note.why}`, look.width))),
    ...done.unknown.map((note) =>
      look.warn(wrapped(`! not touched ${note.path}: ${note.why}`, look.width)),
    ),
    ...done.failed.map((note) => look.bad(wrapped(`✗ ${note.path}: ${note.why}`, look.width))),
  ];
  return lines.join("\n");
}
