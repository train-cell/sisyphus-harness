/**
 * One execution of a job: its worktree, its worker, and what came out of it. The state of the run in the kernel says how it ended. So a
 * scheduler that starts after a crash finds out the same as the one before it would have.
 */
import { basename, sep } from "node:path";
import { type ContractTypes, KernelError } from "@harness/protocol";
import {
  contractFor,
  type JobBlueprint,
  NO_MODEL,
  parseJobBlueprint,
  runIdOf,
  type WorkBlueprint,
} from "./blueprint.ts";
import type { Clock } from "./clock.ts";
import { type Call, codeOf, patient } from "./kernel.ts";
import type { FailureReason } from "./say.ts";
import { cutTo, MAX_ANSWER, TAKEN_CODE, type Worker, type WorkerRun } from "./worker.ts";
import type { Changes, WorktreeKeeper } from "./worktrees.ts";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];
type Run = ContractTypes["Run"];

/** All descriptions and patches of jobs are kept under this project, so that a job alone is enough to find them. */
export const CRON_PROJECT = "cron";
const MINUTE_MS = 60_000;
const POLL_MS = 500;

export interface Outcome {
  readonly status: "succeeded" | "failed" | "cancelled";
  readonly reason?: FailureReason;
  /** null: nobody knows. */
  readonly tokens: number | null;
  readonly answer?: string;
  /** Questions of the run that nobody has answered in their time. */
  readonly unanswered?: number;
  /** Changes of the job: kept as a patch, or still in their worktree. */
  readonly changes?: Changes | { readonly kept: string };
}

export interface Tools {
  readonly call: Call;
  readonly clock: Clock;
  readonly worker: Worker;
  readonly worktrees: WorktreeKeeper;
  /** The last words of a run, from the record of the kernel: for a run whose worker has said them to a scheduler that is gone. */
  readonly answerOf?: (run: Run) => Promise<string | null>;
}

/** The person is away and has allowed no jobs for that time (`reasonsToWait`). */
const WHILE_AWAY = "away";

type OfABlueprint = Pick<Job, "blueprint_sha256">;

/** A text that is only sent: it starts no program and no model. */
export async function isReminder(call: Call, job: OfABlueprint): Promise<boolean> {
  try {
    return (await readBlueprint(call, job.blueprint_sha256)).kind === "remind";
  } catch {
    // intentionally ignored: it waits like every other job, and its run says what is wrong with it
    return false;
  }
}

/** Why work with the model of this profile (`model_profile`) has to wait. */
export type RoomOfModel = (model: string) => Promise<readonly string[]>;

/** Which of the reasons hold this job back, and those of its own model. A computer without room holds no reminder, and a command asks no model. */
export async function reasonsFor(
  call: Call,
  job: OfABlueprint,
  reasons: readonly string[],
  ofModel?: RoomOfModel,
): Promise<readonly string[]> {
  if (reasons.length === 0 && ofModel === undefined) return reasons;
  // intentionally ignored: it waits like every other job, and its run says what is wrong with it
  const blueprint = await readBlueprint(call, job.blueprint_sha256).catch(() => null);
  if (blueprint?.kind === "remind") return reasons.filter((why) => why === WHILE_AWAY);
  if (blueprint?.kind !== "task" || ofModel === undefined) return reasons;
  return [...reasons, ...(await ofModel(blueprint.model_profile))];
}

export async function readBlueprint(call: Call, sha256: string): Promise<JobBlueprint> {
  const parts: Buffer[] = [];
  for (let offset = 0, total = 1; offset < total; ) {
    const part = await call("store.get_blob", { sha256, project_id: CRON_PROJECT, offset });
    if (part.length === 0) break;
    parts.push(Buffer.from(part.data_hex, "hex"));
    offset += part.length;
    total = part.total;
  }
  return parseJobBlueprint(JSON.parse(Buffer.concat(parts).toString("utf8")));
}

const ENDED: readonly Run["state"][] = ["succeeded", "failed", "cancelled", "budget_exhausted"];
/** A run in one of these has let go of its worker by itself, and it goes on with `run.resume`. */
const WAITING: readonly Run["state"][] = ["waiting_input", "waiting_approval", "paused"];
/** The kernel says of a run that its worker was lost and that it ended for it. */
const CRASHED = "crashed";
/** So often a run that is followed is asked whether anybody works on it. The kernel counts a worker as lost after five seconds. */
const LOOKS_FOR_WORKER = 6;

/** An execution that goes on. `done` never throws. */
export class Activity {
  readonly done: Promise<Outcome>;
  readonly #tools: Tools;
  /** A kernel that is away for a moment does not make a run fail that has succeeded. */
  readonly #call: Call;
  readonly #job: Job;
  readonly #execution: Execution;
  /** When it has to end, once its description was read. */
  #deadline = Number.POSITIVE_INFINITY;
  /** The same on the clock that only goes forward, for a job that began while the date was wrong. */
  #latestMs = Number.POSITIVE_INFINITY;
  #stopped: "deadline" | "cancelled" | undefined;
  #worker: WorkerRun | undefined;

  /** `isTakenOver`: another scheduler began it and is gone. `over`: this scheduler has stopped, so the next one says how it went. */
  constructor(
    tools: Tools,
    job: Job,
    execution: Execution,
    isTakenOver: boolean,
    over: AbortSignal,
  ) {
    this.#tools = tools;
    this.#call = patient(tools.call, over);
    this.#job = job;
    this.#execution = execution;
    this.done = this.#perform(isTakenOver);
  }

  /** Looked at with every tick of the scheduler. */
  checkDeadline(): void {
    const { clock } = this.#tools;
    const isOver = clock.now().getTime() >= this.#deadline || clock.monotonicMs() >= this.#latestMs;
    if (this.#stopped === undefined && isOver) {
      this.#stopped = "deadline";
      this.#worker?.stop();
    }
  }

  cancel(): void {
    this.#stopped ??= "cancelled";
    this.#worker?.stop();
  }

  /** This program ends, and the worker goes on. */
  letGo(): void {
    this.#worker?.letGo();
  }

  async #perform(isTakenOver: boolean): Promise<Outcome> {
    let blueprint: JobBlueprint;
    try {
      blueprint = await readBlueprint(this.#call, this.#job.blueprint_sha256);
    } catch {
      return { status: "failed", reason: "blueprint", tokens: 0 };
    }
    if (blueprint.kind === "remind") {
      return { status: "succeeded", tokens: 0, answer: blueprint.text };
    }
    const startedAt = new Date(this.#execution.started_utc);
    const longest = blueprint.deadline_minutes * MINUTE_MS;
    this.#deadline = startedAt.getTime() + longest;
    const { clock } = this.#tools;
    const left = Math.min(this.#deadline - clock.now().getTime(), longest);
    this.#latestMs = clock.monotonicMs() + left;
    try {
      const run = isTakenOver ? await this.#findRun() : null;
      if (run !== null) return await this.#follow(blueprint, run);
      this.checkDeadline();
      if (this.#stopped === "cancelled") {
        return { status: "cancelled", reason: "cancelled", tokens: 0 };
      }
      if (this.#stopped !== undefined) {
        return { status: "failed", reason: "interrupted", tokens: 0 };
      }
      return await this.#work(blueprint, startedAt);
    } catch (error) {
      const reason = codeOf(error) === "ERR_CRON_WORKTREE" ? "worktree" : "interrupted";
      return { status: "failed", reason, tokens: null };
    }
  }

  async #findRun(): Promise<Run | null> {
    try {
      return await this.#call("run.get", { run_id: runIdOf(this.#execution.exec_id) });
    } catch (error) {
      if (codeOf(error) === "ERR_NOT_FOUND") return null;
      throw error;
    }
  }

  async #work(blueprint: WorkBlueprint, startedAt: Date): Promise<Outcome> {
    const { worktrees, worker } = this.#tools;
    const { exec_id, lease_epoch } = this.#execution;
    const { root } = blueprint.project;
    // The worker of a scheduler that is gone may be at work in the folder of its own attempt. So each attempt has another one.
    const tree =
      blueprint.mode === "worktree" ? await worktrees.open(this.#treeOf(lease_epoch), root) : null;
    const contract = contractFor(blueprint, {
      exec_id,
      root: tree?.path ?? root,
      baseRevision: tree?.revision ?? null,
      startedAt,
    });
    this.#worker = worker.start({
      format: "cron_work/1",
      contract,
      model_profile: blueprint.kind === "task" ? blueprint.model_profile : NO_MODEL,
      worktree: tree?.path ?? null,
      repo_root: root,
    });
    if (this.#stopped !== undefined) this.#worker.stop();
    const { code, answer, problem, unanswered } = await this.#worker.done;
    const run = await this.#findRun();
    // The worker of the scheduler before this one was faster, and it goes on with the run.
    if (code === TAKEN_CODE && run !== null) return this.#follow(blueprint, run);
    const outcome = this.#judge(blueprint, run, problem ?? "worker_ended");
    await this.#endRun(run);
    return {
      ...outcome,
      ...(answer === undefined ? {} : { answer }),
      ...(unanswered === undefined ? {} : { unanswered }),
      ...(tree === null ? {} : await this.#collect(root, tree.revision, tree.path)),
    };
  }

  /** The worker of another scheduler may still be at work. It gets the time that it had. */
  async #follow(blueprint: WorkBlueprint, first: Run): Promise<Outcome> {
    let run = first;
    for (let looks = 0; !ENDED.includes(run.state); looks += 1) {
      this.checkDeadline();
      if (this.#stopped !== undefined) break;
      if (looks % LOOKS_FOR_WORKER === 0) await this.#endIfLost(run);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      run = (await this.#findRun()) ?? run;
    }
    const outcome = {
      ...this.#judge(blueprint, run, "interrupted"),
      ...(await this.#saidIn(blueprint, run)),
    };
    await this.#endRun(run);
    const revision = run.contract.base_revision;
    if (blueprint.mode !== "worktree" || revision === null) return outcome;
    const { root } = run.contract.project;
    return { ...outcome, ...(await this.#collect(blueprint.project.root, revision, root)) };
  }

  /**
   * Ends a run that nobody works on any more, with that reason: the worker may have died together with its scheduler, or with the kernel, and the
   * run would then wait until its deadline. The kernel decides it, because it sees the connection of the worker, and refuses while the worker
   * lives. A run that waits for a person is first taken back from its worker, which closes the question that nobody would hear answered.
   */
  async #endIfLost({ run_id, state }: Run): Promise<void> {
    try {
      await this.#call(WAITING.includes(state) ? "run.resume" : "run.close", { run_id });
    } catch (error) {
      // intentionally ignored: the worker lives, or the run has gone on meanwhile, and the next look at the run says which.
      if (!(error instanceof KernelError)) throw error;
    }
  }

  /** What a run has said whose worker told it to a scheduler that is gone. The end of the run counts without it too. */
  async #saidIn({ kind }: WorkBlueprint, run: Run): Promise<Pick<Outcome, "answer">> {
    // How a command has ended is said also when it has ended with an error.
    const hasEnd = kind === "person_command" && run.state === "failed";
    if (run.state !== "succeeded" && !hasEnd) return {};
    try {
      const answer = await this.#tools.answerOf?.(run);
      return answer ? { answer: cutTo(answer, MAX_ANSWER) } : {};
    } catch {
      // intentionally ignored: the history then says that the job is done, and the run itself has its words
      return {};
    }
  }

  /** `unfinished` is the reason when the run has no end although nobody works on it any more. */
  #judge({ kind }: WorkBlueprint, run: Run | null, unfinished: FailureReason): Outcome {
    const usage = run?.receipt?.usage;
    const counts = [
      usage?.input_uncached_tokens,
      usage?.input_cached_tokens,
      usage?.output_tokens,
    ].map((count) => count ?? null);
    const tokens = counts.some((count) => count === null)
      ? null
      : counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
    if (run?.state === "succeeded") return { status: "succeeded", tokens };
    if (this.#stopped === "deadline") return { status: "failed", reason: "deadline", tokens };
    if (this.#stopped === "cancelled" || run?.state === "cancelled") {
      return { status: "cancelled", reason: "cancelled", tokens };
    }
    if (run?.state === "budget_exhausted") return { status: "failed", reason: "budget", tokens };
    if (run?.state === "failed" && run.state_reason === CRASHED)
      return { status: "failed", reason: "worker_ended", tokens };
    const failed = kind === "person_command" ? "command" : "run_failed";
    const reason = run?.state === "failed" ? failed : unfinished;
    return { status: "failed", reason, tokens };
  }

  /** A run without an end would wait for somebody for ever. */
  async #endRun(run: Run | null): Promise<void> {
    if (run === null || ENDED.includes(run.state)) return;
    const command_id = `cron-end-${this.#execution.exec_id}`;
    await this.#call("run.cancel", { run_id: run.run_id, command_id });
  }

  /** The name of the worktree that the scheduler with this lease has made for its worker. */
  #treeOf(lease_epoch: number): string {
    return `${this.#execution.exec_id}.${lease_epoch}`;
  }

  /** Reads out the worktree in which the run has worked, and takes away what the other attempts at this execution have left. */
  async #collect(
    root: string,
    revision: string,
    workedIn: string,
  ): Promise<Pick<Outcome, "changes">> {
    const { worktrees } = this.#tools;
    const attempts = Array.from({ length: this.#execution.lease_epoch + 1 }, (_, epoch) =>
      this.#treeOf(epoch),
    );
    const parts = workedIn.split(sep);
    const isOfRun = (name: string) => parts.includes(basename(worktrees.pathOf(name)));
    for (const name of attempts.filter((each) => !isOfRun(each))) {
      // intentionally ignored: no run has worked there, and a folder that stays harms nobody. Something in it is never thrown away.
      await worktrees.close(name, root, revision, notKept).catch(() => null);
    }
    const name = attempts.find(isOfRun);
    if (name === undefined) return {};
    const keep = async (patch: Buffer): Promise<string> => {
      const stored = await this.#call("store.put_blob", {
        project_id: CRON_PROJECT,
        retention_class: "evidence",
        data_hex: patch.toString("hex"),
      });
      return `evidence://${stored.sha256}`;
    };
    try {
      // The kernel refuses a patch that is too large for one message. The worktree then stays for the person.
      const changes = await worktrees.close(name, root, revision, keep);
      return changes === null ? {} : { changes };
    } catch {
      return { changes: { kept: worktrees.pathOf(name) } };
    }
  }
}

const notKept = (): Promise<string> =>
  Promise.reject(new Error("no run has worked here, so nobody knows whose changes these are"));
