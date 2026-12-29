/**
 * The work of one execution of a job (plan §13, H9). The scheduler has made the contract and has said which model does it, and this program
 * does the run the same way as `run`: the same record, tools, hooks, limits and checks. Nobody sits here. A question waits in the kernel for
 * the phone or the page of the owner, and no other model takes the task over. The last line on stdout is what the scheduler hears.
 */
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { NO_MODEL, TAKEN_CODE, type Work, type WorkerProblem } from "@harness/cron";
import { readOwn, readProject } from "@harness/importers";
import { decode, type KernelClient, KernelError } from "@harness/protocol";
import { isCommandRun, type RunGrant, type TaskContract } from "@harness/runtime";
import { codeOf, messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { BudgetGone, Interrupted, NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode, exitOfRun } from "../exit.ts";
import { readModels } from "../models/settings.ts";
import { Output } from "../output.ts";
import { ofTask, oneRun } from "./attend.ts";
import { giveUp, submit } from "./begin.ts";
import { type CommandSaid, commandOfJob } from "./job-command.ts";
import { nameOfProfile } from "./job-model.ts";
import { originIn } from "./origin.ts";
import { chooseModel, keyMissing, meet, mustBeUsable } from "./provider.ts";
import { bytesOf, type Chosen, chooseForRun, recordOfChoice } from "./route.ts";

const MINUTE_MS = 60_000;
/** A question of a run without a person waits this long, as with `run --detach`, and never longer than the job may take. */
export const PATIENCE_MINUTES = 60;
const PATIENCE_MS = PATIENCE_MINUTES * MINUTE_MS;
/** So long a job waits for a place beside the runs that work now. The scheduler has looked before, and somebody was faster. */
const ROOM_MS = 10 * MINUTE_MS;
const LOOK_EVERY_MS = 1_000;
const MEMBERS = ["contract", "format", "model_profile", "repo_root", "worktree"];

/** No run was begun, and the history of the job says why. */
class NotBegunWork extends Error {
  readonly problem: WorkerProblem;

  constructor(problem: WorkerProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

/** Reads the one line of the scheduler. Anything else is refused: a member that is passed over could have mattered. */
export function workIn(text: string): Work {
  let value: { readonly [name: string]: unknown } | null;
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    throw new UsageError("this is no work of a job");
  }
  const { format, contract, model_profile, worktree, repo_root } = value ?? {};
  const isWhole =
    Object.keys(value ?? {})
      .sort()
      .join() === MEMBERS.join();
  if (!isWhole || format !== "cron_work/1" || typeof model_profile !== "string")
    throw new UsageError("this is no work of a job");
  const read = decode("TaskContract", contract);
  // Only a command of the person asks no model, and it asks none in any case.
  if ((model_profile === NO_MODEL) !== isCommandRun(read))
    throw new UsageError("the work of the job does not say who does it");
  if (typeof repo_root !== "string" || read.project.root !== (worktree ?? repo_root))
    throw new UsageError("the contract of the job names another folder than its work");
  return {
    ...{ format, contract: read, model_profile, repo_root },
    worktree: worktree === null ? null : read.project.root,
  };
}

/** The pinned model and the decision for the record, or the reason why it cannot be asked. */
async function chosenFor(
  { io, kernel }: Invocation,
  { contract, model_profile }: Work,
  note: (text: string) => void,
): Promise<Chosen> {
  const { appHome } = kernel;
  const file = await readModels(appHome);
  const named = nameOfProfile(file, model_profile);
  if (named === null)
    throw new NotBegunWork("model", "the model of this job is not in the settings any more");
  const known = await meet(chooseModel(file, named), io.interrupted);
  if (contract.privacy.local_only && !known.isLocal)
    throw new NotBegunWork("privacy", `${named} is not on this computer, and the job stays here`);
  const system = await kernel.system();
  const noKey = await keyMissing(known, system);
  if (noKey !== null) throw new NotBegunWork("key", noKey);
  const { root } = contract.project;
  const [setup, own] = [await readProject(root), await readOwn(appHome)];
  try {
    mustBeUsable(known);
    return await chooseForRun({
      ...{ system, appHome, file, root, named, note, signal: io.interrupted },
      goal: contract.goal,
      changes: contract.mode !== "plan",
      places: contract.editable_scope.filter((path) => path !== "."),
      caps: contract.caps,
      preference: file.routing?.prefer ?? "balanced",
      localOnly: contract.privacy.local_only,
      wordBytes: bytesOf([...own.instructions, ...setup.instructions]),
    });
  } catch (error) {
    if (error instanceof BudgetGone) throw new NotBegunWork("owner_limit", error.message);
    if (error instanceof NotAvailable) throw new NotBegunWork("model", error.message);
    throw error;
  }
}

/** The session of the job. It has a name before it is made, so a program that starts again after a stop finds it there. */
async function sessionOf(
  system: KernelClient,
  { contract, worktree, repo_root }: Work,
  model: string,
): Promise<void> {
  try {
    await system.call("ledger.session_create", {
      session_id: contract.session_id,
      surface: "cron",
      mode: contract.mode,
      model_profile: model,
      project_id: contract.project.project_id,
      repo_root,
      worktree_path: worktree,
      git_branch: null,
    });
  } catch (error) {
    if (!(error instanceof KernelError && error.code === "ERR_COMMAND_CONFLICT")) throw error;
  }
}

/**
 * The run, as soon as there is a place for it. A run that no person asked for is refused while the computer is full. Null: another worker has
 * it. The submission has a name of its own, because the same name again would give this worker the token of the other one.
 */
async function begun(
  system: KernelClient,
  contract: TaskContract,
  /** Null: a command, which asks no model. */
  chosen: Chosen | null,
  signal: AbortSignal,
): Promise<RunGrant | null> {
  const command_id = `worker-${randomUUID()}`;
  for (const giveUp = Date.now() + ROOM_MS; ; ) {
    if (signal.aborted) throw new Interrupted("the job was stopped before its run began");
    try {
      if (chosen === null)
        return await system.call("run.submit", { contract, command_id, ...originIn(process.env) });
      const decision = recordOfChoice(chosen, contract.run_id, 0);
      return await submit(system, contract, decision, undefined, undefined, command_id);
    } catch (error) {
      if (codeOf(error) === "ERR_COMMAND_CONFLICT") return null;
      if (codeOf(error) !== "ERR_PAUSED") throw error;
      if (Date.now() > giveUp) throw new NotBegunWork("no_room", messageOf(error));
    }
    // intentionally ignored: a stop ends the pause early, and the loop looks at the signal
    await sleep(LOOK_EVERY_MS, undefined, { signal }).catch(() => undefined);
  }
}

const patienceFor = ({ deadline_utc }: TaskContract): number =>
  deadline_utc === undefined
    ? PATIENCE_MS
    : Math.max(0, Math.min(PATIENCE_MS, Date.parse(deadline_utc) - Date.now()));

/** A stop, or a fault of the program around it, leaves no run behind that nobody would ever end. */
async function workOnCommand(
  invocation: Invocation,
  contract: TaskContract,
  grant: RunGrant,
  note: (text: string) => void,
): Promise<CommandSaid> {
  try {
    return await commandOfJob(invocation, contract, grant, {
      note,
      patienceMs: patienceFor(contract),
    });
  } catch (error) {
    await giveUp(await invocation.kernel.system(), contract.run_id);
    throw error;
  }
}

/** Does the run and says as its last line what came out of it. */
export async function workOnJob(invocation: Invocation, work: Work): Promise<ExitCode> {
  const { io, kernel, look } = invocation;
  const { contract } = work;
  const system = await kernel.system();
  // Nobody reads the stderr of a job. What a person has to know afterwards stands where the log of every run without a terminal is.
  const log = createWriteStream(join(kernel.appHome, "logs", `${contract.run_id}.log`), {
    flags: "a",
    mode: 0o600,
  });
  const output = new Output("json", io.stdout, log, io.env.HOME);
  const note = (text: string) => output.note(look.quiet(`· ${text}`));
  try {
    const isCommand = work.model_profile === NO_MODEL;
    const chosen = isCommand ? null : await chosenFor(invocation, work, note);
    await sessionOf(system, work, chosen?.model.name ?? NO_MODEL);
    const grant = await begun(system, contract, chosen, io.interrupted);
    if (grant === null) {
      note("another worker has the run of this job, so this one ends");
      return TAKEN_CODE;
    }
    if (chosen === null) {
      const said = await workOnCommand(invocation, contract, grant, note);
      output.result(said, () => said.answer);
      return exitOfRun(await system.call("run.get", { run_id: contract.run_id }));
    }
    const job = {
      ...{ grant, model: chosen.model.name, after: null },
      hasServers: contract.tool_classes.includes("mcp"),
      patienceMs: patienceFor(contract),
    };
    const { result } = await oneRun({ io, output, kernel, look }, job, ofTask(job));
    const { answer, unanswered } = result;
    output.result({ answer, unanswered }, () => answer);
    return exitOfRun(await system.call("run.get", { run_id: contract.run_id }));
  } catch (error) {
    output.note(`${messageOf(error)} (${codeOf(error)})`);
    if (!(error instanceof NotBegunWork)) throw error;
    const { problem } = error;
    output.result({ problem }, () => problem);
    return EXIT.unavailable;
  } finally {
    await output.flush();
    await new Promise<void>((done) => log.end(done));
  }
}
