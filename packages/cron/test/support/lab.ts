/**
 * A real kernel, a clock that the test moves, and workers that do what the goal of their task says. Only the state of the runs is kept
 * here, because no worker of the harness itself takes part. Whatever tries to reach the network fails the test.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type ContractTypes, decode, KernelClient, KernelError } from "@harness/protocol";
import { installEgressGuard } from "@harness/testkit";
import {
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
  stopKernelAt,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { type Blueprint, blueprintText, parseBlueprint } from "../../src/blueprint.ts";
import { SimClock } from "../../src/clock.ts";
import { CRON_PROJECT } from "../../src/execution.ts";
import { type Call, KernelLink } from "../../src/kernel.ts";
import type { Notice, SchedulerOptions } from "../../src/options.ts";
import { nextMoment, type Trigger } from "../../src/schedule/moments.ts";
import { Zone } from "../../src/schedule/zone.ts";
import { Scheduler } from "../../src/scheduler.ts";
import { CronService } from "../../src/service.ts";
import type { Work, Worker, WorkerEnd } from "../../src/worker.ts";
import type { WorktreeKeeper } from "../../src/worktrees.ts";

type Run = ContractTypes["Run"];
type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

export interface OutboxRow {
  readonly target: string;
  readonly key: string;
  readonly payload: Record<string, unknown>;
  readonly due: string;
}

/** What the worker of a task does: it ends well or badly, dies, or works until the test ends it. */
export type Goal = "succeed" | "fail" | "die" | "work";

export const taskText = (goal: Goal, more: Record<string, unknown> = {}): Blueprint =>
  parseBlueprint({
    format: "cron_blueprint/1",
    kind: "task",
    goal,
    project: { project_id: "proj-alpha", root: "/Users/example/alpha", display_name: "Άλφα" },
    mode: "plan",
    model_profile: "small",
    editable_scope: [],
    tool_classes: ["read"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: { max_tokens: 1000, max_cost_usd: 0 },
    acceptance_checks: [
      { check_id: "c", kind: "model", description: "d", target: "t", required: true },
    ],
    deadline_minutes: 30,
    ...more,
  });

export const remind = (text: string): Blueprint =>
  parseBlueprint({ format: "cron_blueprint/1", kind: "remind", text });

export interface JobPlan {
  readonly name: string;
  readonly trigger?: Trigger | string;
  readonly timezone?: string;
  readonly policy?: Job["missed_run_policy"];
  readonly quiet?: Job["quiet_hours"];
  readonly channel?: string;
  readonly does?: Blueprint;
}

export class Lab {
  readonly clock: SimClock;
  readonly home: string;
  readonly runs = new Map<string, Run>();
  readonly started: Work[] = [];
  readonly notices: Notice[] = [];
  /** What the machine says: reasons to wait. */
  waits: string[] = [];
  readonly #open = new Map<string, (end: WorkerEnd) => void>();
  readonly #links: KernelLink[] = [];
  readonly #schedulers: Scheduler[] = [];
  readonly #guard = installEgressGuard({ allowLoopbackPorts: [] });
  #kernel: RunningKernel | undefined;
  #owner: KernelClient | undefined;

  private constructor(home: string, start: string) {
    this.home = home;
    this.clock = new SimClock(start);
  }

  static async open(start: string): Promise<Lab> {
    const lab = new Lab(await makeHome(), start);
    await lab.startKernel();
    return lab;
  }

  async startKernel(): Promise<void> {
    this.#kernel = await startKernel(this.home);
  }

  async stopKernel(): Promise<void> {
    this.#owner?.close();
    this.#owner = undefined;
    await stopKernelAt(this.home);
    await this.#kernel?.exited;
  }

  async close(): Promise<void> {
    for (const [, end] of this.#open) end({ code: null });
    await Promise.all(this.#schedulers.map((scheduler) => scheduler.stop()));
    await Promise.all(this.#links.map((link) => link.close()));
    await this.stopKernel();
    await removeHomes();
    this.#guard.uninstall();
    this.#guard.assertZeroExternalEgress();
  }

  readonly worker: Worker = {
    start: (work) => {
      this.started.push(work);
      const { run_id, goal } = work.contract;
      const at = this.clock.now().toISOString();
      const run = decode("Run", {
        run_id,
        session_id: work.contract.session_id,
        contract: work.contract,
        contract_revision: 1,
        state: "running",
        last_seq: 0,
        lease_epoch: 0,
        created_at: at,
        updated_at: at,
      });
      this.runs.set(run_id, run);
      const { promise, resolve } = Promise.withResolvers<WorkerEnd>();
      if (goal === "succeed" || goal === "fail") {
        this.finish(run_id, goal === "succeed" ? "succeeded" : "failed");
        resolve({ code: 0, answer: "έτοιμο" });
      } else if (goal === "die") resolve({ code: 139 });
      else this.#open.set(run_id, resolve);
      return { done: promise, stop: () => resolve({ code: null }) };
    },
  };

  /** The end of a run as the kernel shows it, with 60 tokens. */
  finish(runId: string, state: "succeeded" | "failed" | "cancelled"): void {
    const run = this.runs.get(runId);
    if (run === undefined) throw new Error(`there is no run ${runId}`);
    const at = this.clock.now().toISOString();
    this.runs.set(
      runId,
      decode("Run", {
        ...run,
        state,
        ...(state === "succeeded" ? {} : { state_reason: "checked" }),
        receipt: {
          run_id: runId,
          terminal_state: state,
          ...(state === "succeeded" ? {} : { state_reason: "checked" }),
          checks: [],
          evidence: [],
          base_revision: run.contract.base_revision,
          approvals: [],
          outstanding_effects: [],
          started_utc: at,
          finished_utc: at,
          usage: {
            input_uncached_tokens: 10,
            input_cached_tokens: 20,
            output_tokens: 30,
            cost_usd: 0,
          },
          corrections: [],
          rollback_available: false,
        },
      }),
    );
    this.#open.get(runId)?.({ code: 0, answer: "έτοιμο" });
  }

  /** The kernel, with the runs of this lab in place of its own. */
  #callOf(link: KernelLink): Call {
    const call = async (
      method: string,
      params: { run_id?: string; status?: string },
      options?: object,
    ) => {
      if (method !== "run.get" && method !== "run.cancel") {
        const answer = await link.call(method as "kernel.ping", params as never, options);
        if (!this.#isLost(method, params)) return answer;
        throw new KernelError({
          code: "ERR_CONNECTION",
          message: "the connection was lost",
          outcome: "unknown_outcome",
        });
      }
      const run = this.runs.get(params.run_id ?? "");
      if (run === undefined) {
        throw new KernelError({ code: "ERR_NOT_FOUND", message: "no run", outcome: "answered" });
      }
      if (method === "run.get") return run;
      this.finish(run.run_id, "cancelled");
      return { run: this.runs.get(run.run_id) };
    };
    return call as Call;
  }

  #isLost: (method: string, params: { status?: string }) => boolean = () => false;

  /** The kernel does what it is asked, and for these calls the scheduler never hears the answer. */
  loseAnswer(isLost: (method: string, params: { status?: string }) => boolean): void {
    this.#isLost = isLost;
  }

  scheduler(options: Partial<SchedulerOptions> = {}): Scheduler {
    const link = KernelLink.at(this.home);
    this.#links.push(link);
    const none: WorktreeKeeper = {
      open: () => Promise.reject(new Error("no worktree in this test")),
      close: () => Promise.resolve(null),
      pathOf: (name) => name,
    };
    const scheduler = new Scheduler({
      call: this.#callOf(link),
      clock: this.clock,
      worker: this.worker,
      worktrees: none,
      room: async () => this.waits,
      onNotice: (notice) => this.notices.push(notice),
      ...options,
    });
    this.#schedulers.push(scheduler);
    return scheduler;
  }

  /** The program of a scheduler dies: its connection closes, and nothing more is written. */
  async kill(scheduler: Scheduler): Promise<void> {
    const at = this.#schedulers.indexOf(scheduler);
    this.#schedulers.splice(at, 1);
    const [link] = this.#links.splice(at, 1);
    scheduler.abandon();
    await link?.close();
  }

  async owner(): Promise<KernelClient> {
    this.#owner ??= await KernelClient.connect({ appHome: this.home, as: "owner" });
    return this.#owner;
  }

  /** Jobs as a person deals with them. It finds the kernel again after a restart. */
  async service(): Promise<CronService> {
    const call = async (method: "kernel.ping", params: Record<string, never>) =>
      (await this.owner()).call(method, params);
    return new CronService({ call: call as Call, clock: this.clock, origin: "tui" });
  }

  async job(plan: JobPlan): Promise<Job> {
    const { trigger = "0 * * * *", timezone = "UTC", does = taskText("succeed") } = plan;
    const kept =
      typeof trigger === "string"
        ? ({ kind: "cron_expression", expression: trigger } as const)
        : trigger;
    const next = nextMoment(kept, new Zone(timezone), this.clock.now().getTime());
    const owner = await this.owner();
    const stored = await owner.call("store.put_blob", {
      project_id: CRON_PROJECT,
      retention_class: "permanent",
      data_hex: Buffer.from(blueprintText(does)).toString("hex"),
    });
    return owner.call("cron.register", {
      name: plan.name,
      trigger: kept,
      timezone,
      origin_kind: "human",
      blueprint_sha256: stored.sha256,
      delivery_channel: plan.channel ?? null,
      quiet_hours: plan.quiet ?? null,
      missed_run_policy: plan.policy ?? "run_once",
      permissions: [],
      next_run_utc: next === null ? null : new Date(next).toISOString(),
    });
  }

  /** Moves the plan of a job, as a clock that was wrong would have. */
  async plan(job: Job, next_run_utc: string): Promise<void> {
    await (await this.owner()).call("cron.resume", { job_id: job.job_id, next_run_utc });
  }

  /** Changes the stored row of a job past the kernel, as a damaged file or another version would have. */
  damage(job: Job, change: string): void {
    const ledger = new DatabaseSync(join(this.home, "state", "ledger.sqlite"), { timeout: 5000 });
    try {
      ledger.prepare(`UPDATE cron_jobs SET ${change} WHERE job_id = ?`).run(job.job_id);
    } finally {
      ledger.close();
    }
  }

  async read(job: Job): Promise<Job> {
    const owner = await this.owner();
    const { items } = await owner.call("cron.list", { limit: 200 });
    const found = items.find((each) => each.job_id === job.job_id);
    if (found === undefined) throw new Error("the job is gone");
    return found;
  }

  /** Newest first. */
  async history(job: Job): Promise<Execution[]> {
    return (await this.owner()).call("cron.history", { job_id: job.job_id, limit: 1000 });
  }

  /** The history in short form, oldest first: "10:00 succeeded". */
  async rows(job: Job): Promise<string[]> {
    const rows = await this.history(job);
    return rows.map((row) => `${row.scheduled_utc.slice(11, 16)} ${row.status}`).reverse();
  }

  outbox(): OutboxRow[] {
    const ledger = new DatabaseSync(join(this.home, "state", "ledger.sqlite"), { readOnly: true });
    try {
      return ledger
        .prepare("SELECT * FROM durable_outbox ORDER BY rowid")
        .all()
        .map((row) => ({
          target: String(row.target),
          key: String(row.idempotency_key),
          payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
          due: String(row.next_retry_utc),
        }));
    } finally {
      ledger.close();
    }
  }
}
