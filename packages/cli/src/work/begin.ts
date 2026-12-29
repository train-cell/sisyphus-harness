/** The beginning of a run: its session, its contract and the right to work on it. */
import { randomUUID } from "node:crypto";
import type { Plan, TestsBefore, WayChoice } from "@harness/orchestrator";
import {
  BRAND,
  type ContractTypes,
  type KernelClient,
  type MethodResults,
} from "@harness/protocol";
import type { Preference } from "@harness/router";
import {
  ASIDE,
  type Effort,
  type RunGrant,
  type SessionTree,
  SessionTrees,
  type TaskContract,
} from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { isNoTask, limitsOf, taskOf } from "../runs.ts";
import type { AnswerSchema } from "./answer-schema.ts";
import { type ContractParts, contractOf } from "./contract.ts";
import { maySchedule } from "./flags.ts";
import { homeOfGone } from "./leave-copy.ts";
import { originIn } from "./origin.ts";
import { type Chosen, type Routed, recordOfChoice } from "./route.ts";
import { scopeOf } from "./scope.ts";
import type { SetOnce } from "./set-once.ts";

/** Where the last answer goes: an absolute path, and whether it may be written over a file that is there. */
export interface AnswerFile {
  readonly path: string;
  readonly force: boolean;
}

/** What a worker needs. It goes to another process as text, and its token is worth the run. */
export interface Job {
  readonly grant: RunGrant;
  /** `provider/model`. */
  readonly model: string;
  /** The entry of the session after which the run goes on, or null at its beginning. */
  readonly after: string | null;
  /** The run begins the conversation anew, although the session has entries: their words were taken back before a model had answered them. */
  readonly isAnew?: boolean;
  readonly hasServers: boolean;
  /** Servers of the project or of the person that do not start for this run (`--without-server`). */
  readonly withoutServers?: readonly string[];
  /** False when the person has switched the snapshots off (`--no-snapshots`): then nothing before a change is kept. */
  readonly snapshots?: boolean;
  /** False when no person has written the goal (`--no-attachments`): then a word with `@` in it names nothing. */
  readonly attachments?: boolean;
  /** What came through the pipe beside the words of the goal. */
  readonly piped?: string;
  /** How long a question waits for an answer from another surface when nobody sits at this one. */
  readonly patienceMs: number;
  readonly goalMessage?: string;
  /** The files that the person took back since the run before this one, looked at before this run changed anything. */
  readonly undone?: readonly string[];
  /** How much is spent on the task and how widely it is checked. */
  readonly preference?: Preference;
  /** How much the model works on each answer, when the person has said it. */
  readonly effort?: Effort;
  /** The time of `run --timeout` in milliseconds. A run that ends by it has used up its budget. */
  readonly timeoutMs?: number;
  /** `--wait-for-limit`: how long the task may wait, all in all, for the end of a limit of its provider. Absent: only a person at the terminal says so. */
  readonly waitForLimitMs?: number;
  /** `provider/model` of whoever plans, and looks at a change a second time. Absent when it is the one that does the work. */
  readonly planner?: string;
  /** `provider/model` of whoever answers for the person. Absent when it is the one that does the work. */
  readonly reviewer?: string;
  /** `provider/model` that the run may ask for advice. Absent: it has no tool for that. */
  readonly advisor?: string;
  /** How the tests stood before the task, when its end condition is measured by them. */
  readonly testsBefore?: TestsBefore;
  /** Several agents do it. `null` when they have begun already, and then the record says how. */
  readonly team?: { readonly plan: Plan; readonly choice: WayChoice } | null;
  /** For a trial: the folder with the parts of the harness that count in place of the stored ones. */
  readonly parts?: string;
  /** `--answer FILE`: where the last answer of the run is written when it ends. */
  readonly answerTo?: AnswerFile;
  /** `--set KEY=VALUE`: for this run and every agent below it. */
  readonly setOnce?: SetOnce;
  /** `--schema FILE`: what the last answer of the run fits. */
  readonly answerSchema?: AnswerSchema;
  /** Every switch is off in this run, and nothing that was learned counts, whatever is stored. */
  readonly allOff?: true;
  /** `--web`: the tool web is on in this run, and in no other. */
  readonly webNow?: true;
  /** Nothing of the task leaves this computer (`--local-only`), so no command goes to another one either. */
  readonly staysHome?: true;
  /** Only a helper or the advisor may be asked on another computer. The conversation itself stays on this one. */
  readonly asksAway?: true;
  /** For a try of a plugin: the origin of a test, which counts nothing as use. */
  readonly origin?: TestOrigin;
  /** Whoever began it sees no question of its model, such as a program that asks over the local API. */
  readonly asksNobody?: true;
  /** What the choice of the model was made from, when another model may take the task over. */
  readonly route?: Relayed;
  /** The helper of a file that does this task (`@NAME`), for the record. */
  readonly asHelper?: string;
  /** With which model the conversation goes on, when that helper has worked with its own. Null: nobody has chosen one for it. */
  readonly talkModel?: string | null;
}

export interface Relayed {
  readonly routed: Routed;
  /** The routes that this task has had, the first one with them. */
  readonly tried: readonly string[];
  /** The run before this one, and what the person was told when this one took over. */
  readonly from?: { readonly run_id: string; readonly kind: string; readonly notice: string };
}

export const newRunId = (): string => `run-${randomUUID().replaceAll("-", "").slice(0, 24)}`;

/** The origin of a try of a plugin: a conversation of a test, which counts nothing as use (plan §12, point 6). */
export type TestOrigin = "test";

export interface NewRun extends Omit<ContractParts, "sessionId" | "privacy"> {
  /** The conversation that a new run begins in, when a surface has made it already. */
  readonly sessionId?: string;
  readonly chosen: Chosen;
  /** The conversation to go on with. */
  readonly tree?: SessionTree;
  /** The copy of the project in which the run works. */
  readonly copy?: { readonly folder: string; readonly branch: string; readonly original: string };
  /** Who the conversation is with. A trial has nobody at it, so it is not a conversation of the person (D47). */
  readonly surface?: ContractTypes["Surface"];
  /** Where the run comes from. A trial is `replay`, and nothing it does teaches anything (D47). */
  readonly origin?: ContractTypes["OriginId"];
  /** The ID that a new conversation has already, because an editor knew it before its first run. */
  readonly newSessionId?: string;
  /** The model of a new conversation, when it is not the one of its first run. Null: none is chosen. */
  readonly talkModel?: string | null;
}

/** What a conversation says that names no model. */
const NO_MODEL = "default";

/** The conversation that a trial has is marked `eval`, so `--continue` never goes on with it. */
export const TRIAL_SURFACE = "eval";
/** The conversation of a job. */
export const JOB_SURFACE = "cron";
const WITHOUT_PERSON: ReadonlySet<string> = new Set([TRIAL_SURFACE, JOB_SURFACE]);

/**
 * Nobody else goes on with the conversation of a job, and nobody makes another one of it. The kernel holds each run there to the row of the job, and
 * only a run that the calendar has begun has such a row. So the run of a person would be refused every tool, without a word about why.
 */
export function refuseJobTalk({ surface }: { readonly surface: ContractTypes["Surface"] }): void {
  if (surface === JOB_SURFACE)
    throw new UsageError(
      `this is the conversation of a job, and only the job works in it. \`${BRAND.command} cron history JOB\` shows what it has said. Begin a new conversation for what you want`,
    );
}

export async function begin(system: KernelClient, given: NewRun): Promise<RunGrant> {
  const { tree, chosen, origin, surface = "tui" } = given;
  const sessionId = tree?.sessionId ?? given.sessionId ?? (await newSession(system, given));
  // Only a run that a person asks for: the kernel refuses the proposal of any other one too.
  const isOfPerson =
    !WITHOUT_PERSON.has(surface) &&
    origin === undefined &&
    originIn(process.env).origin_id === undefined;
  const mayPropose = isOfPerson && (await maySchedule(system, chosen.model.info.id));
  const contract = contractOf({ ...given, sessionId, mayPropose, privacy: chosen.privacy });
  return submit(system, contract, recordOfChoice(chosen, contract.run_id, 0), undefined, origin);
}

async function newSession(system: KernelClient, given: NewRun): Promise<string> {
  const { project, chosen, mode, copy, surface = "tui", newSessionId, talkModel } = given;
  const made = system.call("ledger.session_create", {
    ...(newSessionId === undefined ? {} : { session_id: newSessionId }),
    surface,
    mode,
    model_profile: talkModel === undefined ? chosen.model.name : (talkModel ?? NO_MODEL),
    project_id: project.ref.project_id,
    repo_root: copy?.original ?? project.ref.root,
    worktree_path: copy?.folder ?? null,
    git_branch: copy?.branch ?? project.branch,
  });
  if (newSessionId === undefined) return (await made).session_id;
  return made.then(
    ({ session_id }) => session_id,
    (error: unknown) => {
      // It was made for a run that the kernel then refused, for example for want of money. It is empty, and this is its first run.
      if (codeOf(error) === "ERR_COMMAND_CONFLICT") return newSessionId;
      throw error;
    },
  );
}

/** The run and the decision who does it. The decision stands in the record before anything is asked. */
export async function submit(
  system: Pick<KernelClient, "call">,
  contract: TaskContract,
  decision: ContractTypes["RouteDecision"],
  parent_run_id?: string,
  origin_id?: ContractTypes["OriginId"],
  /** The name of this one submission. Whoever gives another one for the same run is refused, and does not get its token. */
  command_id: string = contract.run_id,
): Promise<RunGrant> {
  const above = parent_run_id === undefined ? {} : { parent_run_id };
  // Who asks for the run knows it best. Otherwise the one that has started this program has said it.
  const origin = origin_id === undefined ? originIn(process.env) : { origin_id };
  const grant = await system.call("run.submit", {
    contract,
    command_id,
    ...above,
    ...origin,
  });
  try {
    await system.call("route.record", decision);
  } catch (error) {
    await giveUp(system, contract.run_id);
    throw error;
  }
  return grant;
}

/** Ends a run that nobody will work on, because whoever began it has failed or was stopped before it was in anybody's hands. */
export async function giveUp(system: Pick<KernelClient, "call">, run_id: string): Promise<void> {
  const wish = { run_id, command_id: randomUUID(), reason: "nobody works on it" };
  // intentionally ignored: it has ended or was never there, and what went wrong before is what the caller tells
  await system.call("run.cancel", wish).catch(() => undefined);
}

export interface Earlier {
  readonly tree: SessionTree;
  /** The contract of its last run, with the limits of the whole task. A follow-up keeps them. */
  readonly contract: TaskContract;
  /** What its runs may change, also when the last one was a plan. */
  readonly scope: readonly string[];
  /** The model that it worked with, as `provider/model`. Null when none is recorded: a gateway gives a conversation the placeholder `default`, which names no model. */
  readonly model: string | null;
  /** It was forked from another conversation and has no work of its own yet. */
  readonly isFork: boolean;
  /** It has a copy of the project of its own already: the fork was made with the files of its turn. */
  readonly hasCopy: boolean;
  /** The project itself, also when the conversation works in a copy of it. */
  readonly home: string | null;
  /** Its copy had nothing of its own and is gone. It goes on with the project, and what works in a copy gets a new one. */
  readonly isCopyGone: boolean;
}

/** The conversation that somebody has named by the beginning of its ID, or the last one of the project. */
export async function conversationOf(
  system: KernelClient,
  typed: string | null,
  projectId: string,
): Promise<MethodResults["ledger.session_get"]> {
  const { sessions } = await system.call("ledger.session_list", {
    ...(typed === null ? { project_id: projectId } : {}),
    limit: 500,
  });
  // Neither a trial (D47) nor the work of a job is a conversation of the person, so the newest one that is theirs is the one that goes on.
  const like =
    typed === null
      ? sessions
          .filter(
            ({ surface, session_id }) =>
              !WITHOUT_PERSON.has(surface) && !session_id.startsWith(ASIDE),
          )
          .slice(0, 1)
      : sessions.filter((one) => one.session_id.startsWith(typed));
  const [session, second] = like;
  if (session === undefined) {
    throw new UsageError(
      typed === null ? "this project has no conversation yet" : `there is no session "${typed}"`,
    );
  }
  if (second !== undefined)
    throw new UsageError(`"${typed}" is the beginning of ${like.length} sessions. Type more of it`);
  return session;
}

/** The conversation that somebody wants to go on with: by its ID, or the last one of the project. */
export async function earlier(
  system: KernelClient,
  typed: string | null,
  projectId: string,
): Promise<Earlier> {
  const session = await conversationOf(system, typed, projectId);
  refuseJobTalk(session);
  const tree = await new SessionTrees(system).read(session.session_id);
  if (tree.openRuns.length > 0) {
    throw new UsageError(
      `a run of this conversation has not ended: ${tree.openRuns.join(", ")}. Watch, resume or cancel it first`,
    );
  }
  const { runs } = await system.call("run.list", { session_id: session.session_id, limit: 500 });
  // A rewind has no scope, no limits and no checks that a task could go on with.
  const works = runs.filter((run) => !isNoTask(run));
  const last = works[0]?.run_id ?? (await runBefore(system, session));
  if (last === null)
    throw new UsageError("this conversation has no run, so there is nothing to go on with");
  // An agent of the task may have worked in this conversation after the run that led it.
  const run = await taskOf(system, last);
  // A fork with files begins with a rewind in its copy, and that copy is where its first task works.
  const [made] = works.length === 0 ? runs : [];
  const project =
    made === undefined
      ? run.contract.project
      : (await system.call("run.get", { run_id: made.run_id })).contract.project;
  const { repo_root } = session;
  const gone =
    repo_root === null ? null : await homeOfGone({ home: repo_root, folder: project.root });
  const contract = {
    ...run.contract,
    project: gone === null ? project : { ...project, root: gone },
    caps: await limitsOf(system, run),
  };
  return {
    tree,
    contract,
    scope: await scopeOf(system, session.session_id, contract),
    model: session.model_profile.includes("/") ? session.model_profile : null,
    isFork: works.length === 0,
    hasCopy: made !== undefined && gone === null,
    home: session.repo_root,
    isCopyGone: gone !== null,
  };
}

/** The run from which a fork was made. A fork of a fork looks further back. */
async function runBefore(
  system: KernelClient,
  fork: MethodResults["ledger.session_get"],
): Promise<string | null> {
  for (let at = fork; at.parent_session_id !== null; ) {
    const session_id = at.parent_session_id;
    const turn = at.forked_from_turn ?? 0;
    const { nodes } = await new SessionTrees(system).read(session_id);
    const own = nodes.findLast((node) => node.run_id !== null && node.entry.turn_index <= turn);
    if (own !== undefined) return own.run_id;
    at = await system.call("ledger.session_get", { session_id });
  }
  return null;
}

/**
 * What a person has asked for in this conversation, for a run that stands below another one: it took the task over, or it does the work of
 * the task there. Null for a run that has nobody above it, and for one in a conversation of its own, which another run has begun.
 */
export async function askedByPerson(
  system: Pick<KernelClient, "call">,
  { session_id, parent_run_id }: RunGrant["run"],
): Promise<string | null> {
  let goal: string | null = null;
  for (let above = parent_run_id; above !== undefined; ) {
    const run = await system.call("run.get", { run_id: above });
    if (run.session_id !== session_id) return null;
    goal = run.contract.goal;
    above = run.parent_run_id;
  }
  return goal;
}
