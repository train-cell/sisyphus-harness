/**
 * A real kernel with real runs, a clock that the test moves, and workers that end their run as the goal of their task says. The program of
 * the harness that does such work is tested in packages/cli. Whatever tries to reach the network fails the test.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type ContractTypes, KernelClient, KernelError } from "@harness/protocol";
import { installEgressGuard } from "@harness/testkit";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
  stopKernelAt,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { KernelRunStore } from "../../../runtime/src/kernel/kernel-store.ts";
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

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

export interface OutboxRow {
  readonly target: string;
  readonly key: string;
  readonly payload: Record<string, unknown>;
  readonly due: string;
}

/**
 * What the worker of a task does: it ends well or badly, dies, or works until the test ends it. `begin`: it has its run and has not done a step of
 * it. `ask`: its run waits for a person.
 */
export type Goal = "succeed" | "fail" | "die" | "work" | "begin" | "ask";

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
  readonly started: Work[] = [];
  readonly notices: Notice[] = [];
  /** What the machine says: reasons to wait. */
  waits: string[] = [];
  /** What went wrong in a worker. A test that expects nothing there finds it here. */
  readonly problems: unknown[] = [];
  readonly #open = new Map<string, (end: WorkerEnd) => void>();
  readonly #runs = new Map<string, Promise<KernelRunStore>>();
  /** Runs that their own worker ends. */
  readonly #ending = new Set<string>();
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
    for (const run of this.#runs.values())
      await run.then((store) => store.close()).catch(() => null); // intentionally ignored: `problems` has it
    await Promise.all(this.#schedulers.map((scheduler) => scheduler.stop()));
    await Promise.all(this.#links.map((link) => link.close()));
    await this.stopKernel();
    await removeHomes();
    this.#guard.uninstall();
    this.#guard.assertZeroExternalEgress();
  }

  /** stands in: the program that asks a model, because no model is asked here. Its run is a real one in the kernel. */
  readonly worker: Worker = {
    start: (work) => {
      this.started.push(work);
      const { run_id, goal } = work.contract;
      const { promise, resolve } = Promise.withResolvers<WorkerEnd>();
      this.#open.set(run_id, resolve);
      const begun = this.#begin(work);
      this.#runs.set(run_id, begun);
      begun
        .then(async (store) => {
          // The scheduler ends a run whose worker it has stopped.
          const stop = () => this.#ending.has(run_id) || resolve({ code: null });
          store.interrupted.addEventListener("abort", stop, { once: true });
          if (goal === "succeed") await this.finish(run_id, "succeeded");
          if (goal === "fail") await this.finish(run_id, "failed");
          if (goal === "die") resolve({ code: 139 });
        })
        .catch((error: unknown) => {
          this.problems.push(error);
          resolve({ code: 1 });
        });
      // stands in: the program of a worker, whose run is a real one of the kernel, because the test says when and how the program ends.
      return { done: promise, stop: () => resolve({ code: null }), letGo: () => undefined };
    },
  };

  async #begin({ contract, model_profile }: Work): Promise<KernelRunStore> {
    const system = await KernelClient.connect({ appHome: this.home, as: "system" });
    try {
      const { session_id, mode, project } = contract;
      const { project_id } = project;
      const session = { session_id, surface: "cron", mode, model_profile, project_id } as const;
      await system.call("ledger.session_create", session);
      const grant = await system.call("run.submit", {
        contract: { ...contract, ...this.#deadlineOf(contract) },
        origin_id: "cron_run",
      });
      const store = await KernelRunStore.connect({ appHome: this.home, grant });
      const { goal } = contract;
      if (goal === "begin") return store;
      await store.append({ type: "status", payload: {}, nextState: "running" });
      if (goal === "ask")
        await store.append({ type: "status", payload: {}, nextState: "waiting_input" });
      return store;
    } finally {
      system.close();
    }
  }

  /** The kernel lives in the time of this computer and the scheduler in that of the test, so the end is moved by what lies between them. */
  #deadlineOf({ deadline_utc }: Work["contract"]): Pick<Work["contract"], "deadline_utc"> {
    if (deadline_utc === undefined) return {};
    const left = Date.parse(deadline_utc) - this.clock.now().getTime();
    return { deadline_utc: new Date(Date.now() + Math.max(left, 60_000)).toISOString() };
  }

  /** The program that works on this run dies, and the kernel sees its connection close. */
  async killWorker(run_id: string): Promise<void> {
    (await this.#runs.get(run_id))?.close();
  }

  /** The kernel dies in the middle of whatever it does. */
  async killKernel(): Promise<void> {
    this.#owner?.close();
    this.#owner = undefined;
    if (this.#kernel !== undefined) await killKernel(this.#kernel);
  }

  /** The worker of this run comes to its end. */
  async finish(run_id: string, terminal_state: "succeeded" | "failed"): Promise<void> {
    await this.endRun(run_id, terminal_state);
    this.leave(run_id);
  }

  /** The person answers, and the worker that has waited for it goes on. */
  async answered(run_id: string): Promise<void> {
    const store = await this.#runs.get(run_id);
    await store?.append({ type: "status", payload: {}, nextState: "running" });
  }

  /** The program of the worker ends after its run. */
  leave(run_id: string, answer = "έτοιμο"): void {
    this.#open.get(run_id)?.({ code: 0, answer });
  }

  /** The run gets its end in the kernel, with 60 tokens. Its program is still there. */
  async endRun(run_id: string, terminal_state: "succeeded" | "failed"): Promise<void> {
    this.#ending.add(run_id);
    const store = await this.#runs.get(run_id);
    if (store === undefined) throw new Error(`there is no run ${run_id}`);
    const isGood = terminal_state === "succeeded";
    if (isGood) await store.append({ type: "status", payload: {}, nextState: "verifying" });
    const { run } = await store.open();
    const now = new Date().toISOString();
    await store.finish({
      ...{ run_id, terminal_state, ...(isGood ? {} : { state_reason: "check_failed" }) },
      checks: [{ check_id: "c", outcome: isGood ? "passed" : "failed", detail: "κοίταξα" }],
      ...{ evidence: [], approvals: [], outstanding_effects: [], corrections: [] },
      ...{ base_revision: run.contract.base_revision, rollback_available: false },
      ...{ started_utc: run.created_at, finished_utc: now },
      usage: {
        ...{ input_uncached_tokens: 10, input_cached_tokens: 20 },
        ...{ output_tokens: 30, cost_usd: 0 },
      },
    });
  }

  /** The states of all runs, as the kernel has them, oldest first. */
  async states(): Promise<string[]> {
    const { runs } = await (await this.owner()).call("run.list", { limit: 500 });
    return runs.map(({ state }) => state).reverse();
  }

  /** The way of a scheduler to the kernel, which can lose an answer. */
  #callOf(link: KernelLink): Call {
    const call = async (method: string, params: { status?: string }, options?: object) => {
      const answer = await link.call(method as "kernel.ping", params as never, options);
      if (!this.#isLost(method, params)) return answer;
      throw new KernelError({
        code: "ERR_CONNECTION_LOST",
        message: "the connection was lost",
        outcome: "unknown_outcome",
      });
    };
    // stands in: a connection that breaks after the kernel has done what it was asked, which no test can hit from outside.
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
    // stands in: a place for copies of a project, for jobs that change no files. The tests of those that do give the real one.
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

  /**
   * The program of a scheduler dies: its connection closes, and nothing more is written. Its workers have begun their runs by then, because a
   * scheduler that finds no run starts the work itself.
   */
  async kill(scheduler: Scheduler): Promise<void> {
    await Promise.allSettled(this.#runs.values());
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
    const link = new KernelLink(() => this.owner());
    return new CronService({ call: link.call, clock: this.clock, origin: "tui" });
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
