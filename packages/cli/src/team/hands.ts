/**
 * Begins the runs of the agents of a task and works on each one to its end (plan §8.3, H4). Such a run is a run like any other: it has a
 * contract of its own, below the run that leads the task, so the kernel holds it inside of the rights and the limits of that one (decision
 * D32). Everything that it may do is decided as always, and its questions come to the same person.
 */
import { type ProjectSetup, readProject } from "@harness/importers";
import type { Ended, Errand, Hands, Listening } from "@harness/orchestrator";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import {
  type AttemptUse,
  Cancelled,
  type NewEvent,
  type RunGrant,
  SessionTrees,
  type TaskContract,
  TaskOver,
} from "@harness/runtime";
import { codeOf, messageOf } from "../cause.ts";
import { BudgetGone, NotAvailable, UsageError } from "../errors.ts";
import { readModels } from "../models/settings.ts";
import { ABOVE_ENDED, followerOf } from "../runs.ts";
import { historyOf, pause, placeAfter, takeAgain, WRITE_TAKEN, whenGone } from "../work/again.ts";
import type { Aim } from "../work/aim.ts";
import { type WorkOptions, type WorkResult, work } from "../work/assemble.ts";
import { type Job, newRunId } from "../work/begin.ts";
import type { Caps } from "../work/budget.ts";
import { checksFor } from "../work/checks.ts";
import { contractOf } from "../work/contract.ts";
import { lastWords } from "../work/last-words.ts";
import { projectAt } from "../work/project.ts";
import { chooseModel, type KnownModel, meet, mustBeUsable } from "../work/provider.ts";
import { type Chosen, chooseForRun, inWay, recordOfChoice } from "../work/route.ts";
import { storyOf } from "../work/story.ts";
import { takeoverAfter } from "../work/takeover.ts";
import type { HelperGuard } from "./guard.ts";
import type { Rooms } from "./room-for.ts";
import { inTurn, type SharedSitting } from "./sitting.ts";

type Run = ContractTypes["Run"];
type Receipt = ContractTypes["ResultReceipt"];

/** What every agent gets as the run that leads the task has it. */
export type Around = Pick<
  WorkOptions,
  | "appHome"
  | "own"
  | "hookFolders"
  | "asking"
  | "folder"
  | "note"
  | "preference"
  | "effort"
  | "reviewer"
  | "parts"
  | "allOff"
  | "staysHome"
  | "setOnce"
  | "waits"
  | "servers"
>;

export interface HandsOptions {
  readonly around: Around;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly system: KernelClient;
  readonly lead: Run;
  /** `provider/model` of whoever does the work. */
  readonly worker: string;
  /** `provider/model` of whoever plans and reviews. It can be the same one. */
  readonly planner: string;
  /** Who may take the work over when the model of the worker is away. */
  readonly route?: Job["route"];
  /** No agent works longer than this. Null without a limit. */
  readonly until: number | null;
  /** Less than the run that leads the task has, for each agent. */
  readonly caps?: Partial<Caps>;
  /** Only tools of these kinds, for a helper whose file says so. */
  readonly kinds?: readonly TaskContract["tool_classes"][number][];
  /** The agent sees its order and nothing else: no words of the project or of the person, no notes, no skill and no state of git. */
  readonly seesOnlyItsGoal?: true;
  readonly guard: Pick<HelperGuard, "start" | "stop">;
  readonly rooms: Pick<Rooms, "at">;
  /** The last entry of the conversation before the task, or null when the task has begun it. */
  readonly talk: string | null;
  /** The goal of the conversation of the person. Absent for a helper that a model has asked: it has its own order. */
  readonly aim?: Aim | null;
  /** Tells whoever follows the task. */
  readonly tell: (event: NewEvent) => Promise<unknown>;
  /** Hears what each request of an agent has used. */
  readonly used?: (use: AttemptUse) => void;
}

/** The run that leads the task has stopped this one. When only the program was gone, somebody goes on with the work. */
export const LEAD_STOPPED = "lead_stopped";
const STOPPED_FROM_ABOVE = new Set([LEAD_STOPPED, ABOVE_ENDED]);
const SHORTEST_MS = 1_000;

export class KernelHands implements Hands {
  readonly #options: HandsOptions;
  readonly #asking: Omit<Around["asking"], "sitting">;
  readonly #sitting: SharedSitting | null;
  readonly #models = new Map<string, Promise<KnownModel>>();
  readonly #receipts = new Map<string, Receipt>();
  readonly #fired = new Map<string, number>();
  #unanswered = 0;
  #denied = 0;

  constructor(options: HandsOptions) {
    this.#options = options;
    const { asking } = options.around;
    this.#asking = asking;
    this.#sitting = inTurn(asking.sitting);
  }

  /** Questions of agents that nobody has answered. */
  get unanswered(): number {
    return this.#unanswered;
  }

  /** Questions of agents to which the automatic review has said no. */
  get denied(): number {
    return this.#denied;
  }

  /** How often each flag has changed what an agent did. */
  get flagsFired(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.#fired);
  }

  /** Of every run that has ended in this program. */
  get receipts(): ReadonlyMap<string, Receipt> {
    return this.#receipts;
  }

  newRunId = newRunId;

  async work(given: Errand, listening: Listening, signal: AbortSignal): Promise<Ended> {
    const { guard } = this.#options;
    const errand = await guard.start(given, signal);
    if ("refusal" in errand) return notDone(`an agent was refused: ${errand.refusal}`);
    let job: Job;
    try {
      job = await this.#begin(errand, signal);
    } catch (error) {
      // Such an agent cannot begin, and whoever leads the task finds another way.
      const isKnown =
        error instanceof NotAvailable ||
        error instanceof UsageError ||
        error instanceof BudgetGone ||
        codeOf(error) === WRITE_TAKEN;
      if (!isKnown) throw error;
      return notDone(messageOf(error));
    }
    return this.#toEnd(job, errand, listening, signal);
  }

  async goOn(errand: Errand, listening: Listening, signal: AbortSignal): Promise<Ended | null> {
    const { system } = this.#options;
    let run = await this.#known(errand.run_id);
    if (run === null) return null;
    // Another model may have taken the work over since the board was written.
    for (let next = await followerOf(system, run); next !== null; ) {
      run = await system.call("run.get", { run_id: next });
      next = await followerOf(system, run);
    }
    const { run_id, session_id, receipt } = run;
    if (receipt !== undefined) {
      this.#receipts.set(run_id, receipt);
      const answer = await lastWords(this.#options.system, run);
      if (STOPPED_FROM_ABOVE.has(receipt.state_reason ?? ""))
        return { answer, session_id, outcome: "stopped", why: "it was stopped with the task" };
      return endedOf(receipt, answer, session_id);
    }
    const story = await storyOf(system, run_id);
    const after = await placeAfter(system, run, story);
    const grant = await takeBack(system, run, this.#options.around.note, signal);
    const model = story.setup?.model ?? this.#nameFor(errand);
    return this.#toEnd(this.#jobOf(grant, model, after), errand, listening, signal);
  }

  #nameFor({ role }: Errand): string {
    return role === "planner" ? this.#options.planner : this.#options.worker;
  }

  async #known(run_id: string): Promise<Run | null> {
    try {
      return await this.#options.system.call("run.get", { run_id });
    } catch (error) {
      if (codeOf(error) === "ERR_NOT_FOUND") return null;
      throw error;
    }
  }

  async #begin(errand: Errand, signal: AbortSignal): Promise<Job> {
    const { system, lead, worker, env } = this.#options;
    const { run_id, folder, session_id } = errand;
    const name = this.#nameFor(errand);
    const { contract: above } = lead;
    const found = await projectAt(folder, env);
    // It is the same project, wherever the copy lies.
    const { project_id, display_name } = above.project;
    const project = { ...found, ref: { ...found.ref, project_id, display_name } };
    const chosen = name === worker ? null : await this.#choose(errand, name, signal);
    const sessionId = session_id ?? (await this.#newSession(errand, name, project));
    const before = await new SessionTrees(system).read(sessionId);
    const contract = this.#contractOf(errand, sessionId, project);
    const grant = await submitBelow(system, lead.run_id, contract, signal);
    // A model of its own has a decision of its own. All others count with the task, as they were chosen with it.
    if (chosen !== null) await system.call("route.record", recordOfChoice(chosen, run_id, 0));
    return this.#jobOf(grant, name, before.last?.entry.entry_id ?? null);
  }

  async #newSession(
    { scope, folder, knowsTalk }: Errand,
    model_profile: string,
    { ref, branch: git_branch }: Awaited<ReturnType<typeof projectAt>>,
  ): Promise<string> {
    const { system, lead, talk } = this.#options;
    if (knowsTalk === true && talk !== null) {
      const trees = new SessionTrees(system);
      return (await trees.fork(await trees.read(lead.session_id), talk)).sessionId;
    }
    const { mode, project } = lead.contract;
    const session = await system.call("ledger.session_create", {
      ...{ surface: "tui", mode: modeFor(scope, mode), model_profile },
      ...{ project_id: ref.project_id, repo_root: project.root, worktree_path: folder, git_branch },
    });
    return session.session_id;
  }

  #contractOf(
    { run_id, goal, scope, done }: Errand,
    sessionId: string,
    project: Awaited<ReturnType<typeof projectAt>>,
  ): TaskContract {
    const { lead, until, kinds } = this.#options;
    const { mode, privacy, caps, tool_classes, deadline_utc } = lead.contract;
    const isPlan = scope.length === 0;
    // The checks and the tools of an evaluation are those of a copy.
    const own = isPlan ? "plan" : mode === "sandbox_eval" ? "worktree" : mode;
    const contract = contractOf({
      ...{ runId: run_id, sessionId, project, goal, mode: own, privacy, scope },
      checks: checksFor(own, done, null),
      // Tokens and money are held by the kernel for all agents of the task together. The turns are for each one.
      caps: {
        ...{ ...caps, ...this.#options.caps },
        ...(until === null ? {} : { max_wall_ms: Math.max(SHORTEST_MS, until - Date.now()) }),
      },
      hasServers: !isPlan,
    });
    return {
      ...contract,
      mode: modeFor(scope, mode),
      // An agent asks no other agent.
      tool_classes: contract.tool_classes.filter(
        (one) =>
          one !== "agent" &&
          tool_classes.includes(one) &&
          (kinds === undefined || kinds.includes(one)),
      ),
      ...(deadline_utc === undefined ? {} : { deadline_utc }),
    };
  }

  /** The decision for a model that is not the one of the task. */
  async #choose({ goal, folder }: Errand, named: string, signal: AbortSignal): Promise<Chosen> {
    const { system, lead, around } = this.#options;
    const { caps, privacy } = lead.contract;
    const chosen = await chooseForRun({
      ...{ system, appHome: around.appHome, file: await readModels(around.appHome) },
      ...{ root: folder, goal, changes: false, places: [], caps, named, signal },
      ...{ preference: around.preference ?? "balanced", localOnly: privacy.local_only },
      ...{ allOff: around.allOff, wordBytes: 0, note: () => undefined },
    });
    mustBeUsable(chosen.model);
    // A plan or a review has no check, so it says nothing about the work of this model.
    return inWay(chosen, "planner");
  }

  #jobOf(grant: RunGrant, model: string, after: string | null): Job {
    const { around, worker, route } = this.#options;
    const { preference, asking } = around;
    return {
      ...{ grant, model, after, patienceMs: asking.patienceMs },
      hasServers: grant.run.contract.tool_classes.includes("mcp"),
      ...(preference === undefined ? {} : { preference }),
      ...(route === undefined || model !== worker ? {} : { route }),
    };
  }

  /** Works until the run has its end, also when another model takes it over. */
  async #toEnd(
    first: Job,
    errand: Errand,
    listening: Listening,
    signal: AbortSignal,
  ): Promise<Ended> {
    const { system, around, guard } = this.#options;
    const { session_id, lease_epoch } = first.grant.run;
    await listening.began({ lease_epoch, session_id });
    for (let job = first; ; ) {
      const result = await this.#oneRun(job, errand, listening, signal);
      const { receipt } = result;
      const { run_id } = job.grant.run;
      this.#receipts.set(run_id, receipt);
      this.#unanswered += result.unanswered;
      this.#denied += result.denied;
      for (const [flag, times] of Object.entries(result.flagsFired))
        this.#fired.set(flag, (this.#fired.get(flag) ?? 0) + times);
      const next = signal.aborted ? null : await takeoverAfter(system, job, receipt, signal);
      if (next === null || "why" in next) {
        const ended = endedOf(receipt, result.answer, session_id);
        await guard.stop(errand, ended, signal);
        return ended;
      }
      around.note(`${errand.title}: ${next.notice}`);
      await pause(next.waitMs, signal);
      job = next.job;
    }
  }

  async #oneRun(
    { grant, model: name, after, hasServers, route }: Job,
    { title, folder, tools }: Errand,
    listening: Listening,
    signal: AbortSignal,
  ): Promise<WorkResult> {
    const { around, system, rooms, tell, lead, aim = null, seesOnlyItsGoal } = this.#options;
    const {
      appHome,
      own,
      hookFolders,
      preference,
      effort,
      note,
      reviewer,
      parts,
      allOff,
      staysHome,
      servers,
      setOnce,
      folder: word,
    } = around;
    const [model, found] = [await this.#model(name), await readProject(folder)];
    const forAgent = (words: ProjectSetup): ProjectSetup => ({
      ...words,
      ...(hasServers ? {} : { servers: [] }),
      ...(seesOnlyItsGoal === true ? { instructions: [], skills: [], commands: [] } : {}),
    });
    const history = await historyOf(system, grant.run, { after });
    const stop = new AbortController();
    const cancel = () => stop.abort(new Cancelled(LEAD_STOPPED));
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await work({
        ...{ appHome, hookFolders, grant, model, tools, signal: stop.signal },
        env: this.#options.env,
        ...(preference === undefined ? {} : { preference }),
        ...(effort === undefined ? {} : { effort }),
        ...(reviewer === undefined ? {} : { reviewer }),
        ...(parts === undefined ? {} : { parts }),
        ...(allOff === undefined ? {} : { allOff }),
        ...(staysHome === undefined ? {} : { staysHome }),
        ...(servers === undefined ? {} : { servers }),
        ...(setOnce === undefined ? {} : { setOnce }),
        ...(word === undefined ? {} : { folder: word }),
        // Whoever works in the conversation of the person is the one who answers them.
        aim: { aim, answersPerson: grant.run.session_id === lead.session_id },
        lineOf: (one, onTurn) => rooms.at(one, onTurn),
        ...{ setup: forAgent(word?.allowed(found) ?? found), own: forAgent(own) },
        ...(seesOnlyItsGoal === undefined ? {} : { seesOnlyItsGoal }),
        asking: { ...this.#asking, sitting: this.#sitting?.of(title) ?? null },
        note: (text) => note(`${title}: ${text}`),
        // Whoever follows the task sees the questions of its agents, and can answer them.
        tellAbove: (event) =>
          tell({
            ...event,
            payload: { ...event.payload, asked_by: title, below: grant.run.run_id },
          }),
        observe: (seen) => {
          if (seen.kind !== "event") return;
          const { phase, use } = seen.event.payload;
          if (phase === "answer") listening.answered();
          if (phase === "answer" || phase === "retry" || phase === "aside")
            this.#options.used?.(use as AttemptUse);
        },
        ...(history === null ? {} : { history }),
        ...(route?.from === undefined ? {} : { from: route.from }),
      });
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  /** Each model is asked once who it is. */
  #model(name: string): Promise<KnownModel> {
    const { appHome } = this.#options.around;
    const known =
      this.#models.get(name) ??
      readModels(appHome).then((file) =>
        meet(chooseModel(file, name), new AbortController().signal),
      );
    this.#models.set(name, known);
    return known;
  }
}

/** The place of an agent that was stopped is free when its last command has ended, a moment later. Two parts at once never have one. */
export function submitBelow(
  system: Pick<KernelClient, "call">,
  lead: string,
  contract: TaskContract,
  signal: AbortSignal,
): Promise<RunGrant> {
  const wish = { contract, command_id: contract.run_id, parent_run_id: lead };
  return whenGone(WRITE_TAKEN, () => system.call("run.submit", wish), signal);
}

/** The kernel gives the run away only when its last worker is surely gone. */
export const takeBack = (
  system: Pick<KernelClient, "call">,
  run: Run,
  note: (text: string) => void,
  signal: AbortSignal,
): Promise<RunGrant> => whenGone("ERR_WORKER_ALIVE", () => takeAgain(system, run, note), signal);

export const notDone = (why: string): Ended => ({
  ...{ outcome: "failed", why, answer: "", session_id: null },
});

/** Limits that all agents of a task share. Of turns each one has its own. */
export function endedOf(receipt: Receipt, answer: string, session_id: string): Ended {
  const { terminal_state, state_reason, checks } = receipt;
  const reason = state_reason ?? terminal_state;
  const ended = { answer, session_id } as const;
  if (terminal_state === "succeeded") return { ...ended, outcome: "done", why: null };
  const failed = { ...ended, outcome: "failed", why: reason } as const;
  if (terminal_state === "cancelled" || terminal_state === "budget_exhausted") {
    if (reason === "turn_limit") return failed;
    return { ...failed, over: new TaskOver(terminal_state, reason) };
  }
  if (reason === "effect_unknown") return { ...failed, outcome: "uncertain" };
  // Whoever tries it again needs the words of the check, and not only that there was one.
  const wrong = checks.find(({ outcome }) => outcome === "failed");
  return wrong === undefined || reason !== "check_failed"
    ? failed
    : { ...failed, why: `a check has failed. ${wrong.detail}` };
}

/** Who changes nothing only plans. In an evaluation nobody is asked, and there is no other mode below it. */
const modeFor = (scope: Errand["scope"], mode: TaskContract["mode"]): TaskContract["mode"] =>
  scope.length === 0 && mode !== "sandbox_eval" ? "plan" : mode;
