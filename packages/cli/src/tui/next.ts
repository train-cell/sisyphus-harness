/** The next task of a conversation: the first message that waits. It gets the limits of the conversation and what the person has chosen here. */
import type { KernelClient } from "@harness/protocol";
import { SessionQueue, SessionTrees } from "@harness/runtime";
import type { Io } from "../io.ts";
import { shortId } from "../runs.ts";
import type { Job } from "../work/begin.ts";
import { type Copy, copyFor, dropCopy, leftOut } from "../work/copy.ts";
import type { FoundProject } from "../work/project.ts";
import type { Choices, Last } from "./choices.ts";
import { contractFor } from "./words.ts";

export interface Given {
  readonly system: KernelClient;
  readonly sessionId: string;
  readonly choices: Pick<Choices, "mode" | "caps" | "model"> & { readonly last: Last };
  readonly env: Io["env"];
  readonly appHome: string;
  /** What is good to know of the copy in which it works. */
  readonly note: (text: string) => void;
}

export interface Next {
  readonly messageId: string;
  readonly text: string;
  readonly runId: string;
  /** Null when the run was begun before and has not ended. */
  readonly job: Omit<Job, "patienceMs"> | null;
}

/** Null: nothing waits, or a run of this conversation still works. */
export async function startNext(given: Given): Promise<Next | null> {
  const { system, sessionId, choices, env, appHome, note } = given;
  const { mode, caps, last } = choices;
  let copy: { readonly from: string; readonly made: Copy } | null = null;
  const inCopy = async (project: FoundProject, runId: string): Promise<FoundProject> => {
    if (mode !== "worktree" || last.contract.mode === "worktree") return project;
    const { repo_root } = await system.call("ledger.session_get", { session_id: sessionId });
    const from = project.ref.root;
    copy = {
      from,
      made: await copyFor(project, shortId({ run_id: runId }), env, repo_root ?? from),
    };
    const left = leftOut(project);
    if (left !== null) note(left);
    note(`it works in ${copy.made.folder} on the branch ${copy.made.branch}`);
    return copy.made.project;
  };
  const found = await new SessionQueue(system, sessionId)
    .startNext(({ text }, runId) =>
      contractFor(
        { text, runId, sessionId, last: last.contract, scope: last.scope, mode, caps },
        { env, appHome, inCopy: (project) => inCopy(project, runId) },
      ),
    )
    .catch(async (error: unknown) => {
      if (copy !== null) await dropCopy(copy.from, copy.made);
      throw error;
    });
  if (found === null) return null;
  const { message, contract, grant } = found;
  const run = { messageId: message.id, text: message.text, runId: contract.run_id };
  if (grant === null) return { ...run, job: null };
  const { nodes } = await new SessionTrees(system).read(sessionId);
  return {
    ...run,
    job: {
      grant,
      model: choices.model ?? last.model,
      after: nodes.findLast((node) => node.run_id !== contract.run_id)?.entry.entry_id ?? null,
      hasServers: contract.tool_classes.includes("mcp"),
      goalMessage: message.id,
    },
  };
}
