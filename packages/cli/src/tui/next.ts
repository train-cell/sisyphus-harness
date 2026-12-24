/** The next task of a conversation: the first message that waits. It gets the limits of the conversation and what the person has chosen here. */
import { readOwn, readProject } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import { EFFORTS } from "@harness/router";
import { SessionQueue, SessionTrees } from "@harness/runtime";
import { PersonNeeded } from "../errors.ts";
import type { Io } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { shortId } from "../runs.ts";
import type { Job } from "../work/begin.ts";
import { type Copy, copyFor, dropCopy, leftOut } from "../work/copy.ts";
import type { FoundProject } from "../work/project.ts";
import { mustBeUsable } from "../work/provider.ts";
import {
  announced,
  bytesOf,
  type Chosen,
  chooseForRun,
  recordOfChoice,
  routedOf,
} from "../work/route.ts";
import { waysOn, whatChanged } from "../work/same-model.ts";
import { heldIn, storyOf } from "../work/story.ts";
import type { Choices, Last } from "./choices.ts";
import { contractFor } from "./words.ts";

export interface Given {
  readonly system: KernelClient;
  readonly sessionId: string;
  readonly choices: Pick<Choices, "mode" | "caps" | "named" | "preference"> & {
    readonly last: Last;
  };
  readonly env: Io["env"];
  readonly appHome: string;
  /** What is good to know of the copy in which it works. */
  readonly note: (text: string) => void;
  /** Who does it, and why. */
  readonly tell: (text: string) => void;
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
  const { mode, caps, last, preference } = choices;
  const { widerChecks: isWide } = EFFORTS[preference];
  let chosen: Chosen | null = null;
  const choose = async (goal: string): Promise<Chosen["privacy"]> => {
    chosen = await chosenFor(given, goal);
    return chosen.privacy;
  };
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
        { text, runId, sessionId, last: last.contract, scope: last.scope, mode, caps, isWide },
        { env, appHome, choose, inCopy: (project) => inCopy(project, runId) },
      ),
    )
    .catch(async (error: unknown) => {
      if (copy !== null) await dropCopy(copy.from, copy.made);
      throw error;
    });
  if (found === null) return null;
  const { message, contract, grant } = found;
  const run = { messageId: message.id, text: message.text, runId: contract.run_id };
  if (grant === null || chosen === null) return { ...run, job: null };
  const by: Chosen = chosen;
  await system.call("route.record", recordOfChoice(by, contract.run_id, 0));
  const { nodes } = await new SessionTrees(system).read(sessionId);
  return {
    ...run,
    job: {
      grant,
      model: by.model.name,
      preference,
      route: { routed: routedOf(by), tried: [by.choice.selected.route.routeId] },
      after: nodes.findLast((node) => node.run_id !== contract.run_id)?.entry.entry_id ?? null,
      hasServers: contract.tool_classes.includes("mcp"),
      goalMessage: message.id,
    },
  };
}

/** The same choice that `run` makes for a conversation that goes on. */
async function chosenFor(given: Given, goal: string): Promise<Chosen> {
  const { system, choices, appHome, note, tell } = given;
  const { mode, caps, last, named, preference } = choices;
  const { root } = last.contract.project;
  const story = await storyOf(system, last.contract.run_id);
  const [setup, own] = [await readProject(root), await readOwn(appHome)];
  const chosen = await chooseForRun({
    ...{ system, appHome, file: await readModels(appHome), root, goal, caps, preference, note },
    changes: mode !== "plan",
    places: [],
    ...(named === undefined ? {} : { named }),
    before: { model: last.model, tokens: await heldIn(system, last.contract, story) },
    // What a conversation holds stays on this computer until the person names another place for it.
    localOnly: named === undefined && last.contract.privacy.local_only,
    wordBytes: bytesOf([...own.instructions, ...setup.instructions]),
    // Each server has its own time to answer.
    signal: new AbortController().signal,
  });
  mustBeUsable(chosen.model);
  const what =
    named !== undefined || story.setup === null ? null : whatChanged(story.setup, chosen.model);
  if (what !== null) throw new PersonNeeded(`${what}. The message waits. ${waysOn(chosen.model)}`);
  tell(announced(chosen, caps));
  return chosen;
}
