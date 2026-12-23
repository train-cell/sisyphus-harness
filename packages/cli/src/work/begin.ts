/** The beginning of a run: its session, its contract and the right to work on it. */
import { randomUUID } from "node:crypto";
import type { KernelClient, MethodResults } from "@harness/protocol";
import { type RunGrant, type SessionTree, SessionTrees, type TaskContract } from "@harness/runtime";
import { UsageError } from "../errors.ts";
import { type ContractParts, contractOf } from "./contract.ts";
import type { ChosenModel } from "./provider.ts";

/** What a worker needs. It goes to another process as text, and its token is worth the run. */
export interface Job {
  readonly grant: RunGrant;
  /** `provider/model`. */
  readonly model: string;
  /** The entry of the session after which the run goes on, or null at its beginning. */
  readonly after: string | null;
  readonly hasServers: boolean;
  /** How long a question waits for an answer from another surface when nobody sits at this one. */
  readonly patienceMs: number;
  readonly goalMessage?: string;
}

export const newRunId = (): string => `run-${randomUUID().replaceAll("-", "").slice(0, 24)}`;

export interface NewRun extends Omit<ContractParts, "sessionId" | "privacy"> {
  readonly model: ChosenModel;
  /** The conversation to go on with. */
  readonly tree?: SessionTree;
  /** The copy of the project in which the run works. */
  readonly copy?: { readonly folder: string; readonly branch: string; readonly original: string };
}

export async function begin(system: KernelClient, given: NewRun): Promise<RunGrant> {
  const { project, model, mode, tree, copy } = given;
  const sessionId =
    tree?.sessionId ??
    (
      await system.call("ledger.session_create", {
        surface: "tui",
        mode,
        model_profile: model.name,
        project_id: project.ref.project_id,
        repo_root: copy?.original ?? project.ref.root,
        worktree_path: copy?.folder ?? null,
        git_branch: copy?.branch ?? project.branch,
      })
    ).session_id;
  const contract = contractOf({ ...given, sessionId, privacy: model.privacy });
  return system.call("run.submit", { contract, command_id: contract.run_id });
}

export interface Earlier {
  readonly tree: SessionTree;
  /** The contract of its last run. A follow-up keeps its limits. */
  readonly contract: TaskContract;
  /** What its runs may change. A plan may change nothing, so then it is the one of the run before. */
  readonly scope: readonly string[];
  /** The model that it worked with. */
  readonly model: string;
  /** It was forked from another conversation and has no run of its own yet. */
  readonly isFork: boolean;
  /** The project itself, also when the conversation works in a copy of it. */
  readonly home: string | null;
}

/** The conversation that somebody wants to go on with: by its ID, or the last one of the project. */
export async function earlier(
  system: KernelClient,
  typed: string | null,
  projectId: string,
): Promise<Earlier> {
  const { sessions } = await system.call("ledger.session_list", {
    ...(typed === null ? { project_id: projectId } : {}),
    limit: 500,
  });
  const like =
    typed === null
      ? sessions.slice(0, 1)
      : sessions.filter((one) => one.session_id.startsWith(typed));
  const [session, second] = like;
  if (session === undefined) {
    throw new UsageError(
      typed === null ? "this project has no conversation yet" : `there is no session "${typed}"`,
    );
  }
  if (second !== undefined)
    throw new UsageError(`"${typed}" is the beginning of ${like.length} sessions. Type more of it`);
  const tree = await new SessionTrees(system).read(session.session_id);
  if (tree.openRuns.length > 0) {
    throw new UsageError(
      `a run of this conversation has not ended: ${tree.openRuns.join(", ")}. Watch, resume or cancel it first`,
    );
  }
  const { runs } = await system.call("run.list", { session_id: session.session_id, limit: 500 });
  const last = runs[0]?.run_id ?? (await runBefore(system, session));
  if (last === null)
    throw new UsageError("this conversation has no run, so there is nothing to go on with");
  const { contract } = await system.call("run.get", { run_id: last });
  const changing = contract.mode === "plan" ? runs.find(({ mode }) => mode !== "plan") : undefined;
  const limits =
    changing === undefined
      ? contract
      : (await system.call("run.get", { run_id: changing.run_id })).contract;
  return {
    tree,
    contract,
    scope: limits.editable_scope,
    model: session.model_profile,
    isFork: runs.length === 0,
    home: session.repo_root,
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
