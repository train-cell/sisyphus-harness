/** The next task of a conversation: the first message that waits. It gets the limits of the conversation and what the person has chosen here. */
import { readOwn, readProject } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import { EFFORTS } from "@harness/router";
import { SessionQueue, SessionTrees } from "@harness/runtime";
import { PersonNeeded } from "../errors.ts";
import type { Io } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { needsJudge, withReviewer } from "../review/reviewer.ts";
import { shortId } from "../runs.ts";
import { type Cast, castFor } from "../team/cast.ts";
import { wayText } from "../team/ways.ts";
import type { Job } from "../work/begin.ts";
import { fullCopy } from "../work/bring.ts";
import { outsideTools } from "../work/browser.ts";
import { type Copy, dropCopy, dropFilled, leftOut } from "../work/copy.ts";
import type { Places } from "../work/copy-command.ts";
import { isOn, maySchedule, storedFlags } from "../work/flags.ts";
import type { FoundProject } from "../work/project.ts";
import { keyMissing, mustBeUsable } from "../work/provider.ts";
import { announced, bytesOf, chooseForRun, recordOfChoice, routedOf } from "../work/route.ts";
import { waysOn, whatChanged } from "../work/same-model.ts";
import { AT_HOME, heldIn, homeEnds, keepsHome, staysHere, storyOf } from "../work/story.ts";
import type { Choices, Last } from "./choices.ts";
import { contractFor } from "./words.ts";

export interface Given {
  readonly system: KernelClient;
  readonly sessionId: string;
  readonly choices: Pick<
    Choices,
    "mode" | "caps" | "named" | "preference" | "effort" | "offServers"
  > & {
    readonly last: Last;
  };
  readonly env: Io["env"];
  readonly appHome: string;
  /** What is good to know of the copy in which it works. */
  readonly note: (text: string) => void;
  /** Who does it, and why. */
  readonly tell: (text: string) => void;
  /** Does something for which a person can wait too long: Esc ends it. */
  readonly stoppable: <T>(act: (stop: AbortSignal) => Promise<T>) => Promise<T>;
  /** Gets a new copy ready with the command of the person. False: there is none. */
  readonly ready: (copy: Copy, places: Places) => Promise<boolean>;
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
  const { mode, caps, last, preference, effort, offServers } = choices;
  const { widerChecks: isWide } = EFFORTS[preference];
  let cast: Judged | null = null;
  const choose = async (goal: string) => {
    const found = await castIn(given, goal);
    cast = found;
    const { privacy, model } = found.chosen;
    const mayPropose = await maySchedule(system, model.info.id);
    return { privacy, hasBrowser: found.hasBrowser, mayPropose };
  };
  const { repo_root } = await system.call("ledger.session_get", { session_id: sessionId });
  const home = repo_root ?? last.contract.project.root;
  let copy: { readonly from: string; readonly made: Copy } | null = null;
  let isReady = false;
  const inCopy = async (project: FoundProject, runId: string): Promise<FoundProject> => {
    const hasCopy = last.contract.mode === "worktree" || last.hasCopy === true;
    if (mode !== "worktree" || hasCopy) return project;
    const from = project.ref.root;
    const name = shortId({ run_id: runId });
    const full = await given.stoppable((signal) =>
      fullCopy({ appHome, env, signal, tell: note }, project, name, repo_root ?? from),
    );
    copy = {
      from,
      made: full.copy,
    };
    for (const text of full.notes) note(text);
    const left = leftOut(project);
    if (left !== null) note(left);
    isReady = await given.ready(copy.made, { home: repo_root ?? from, from });
    note(`it works in ${copy.made.folder} on the branch ${copy.made.branch}`);
    return copy.made.project;
  };
  const found = await new SessionQueue(system, sessionId)
    .startNext(({ text }, runId) =>
      contractFor(
        { text, runId, sessionId, last: last.contract, scope: last.scope, mode, caps, isWide },
        { env, appHome, home, offServers, choose, inCopy: (project) => inCopy(project, runId) },
      ),
    )
    .catch(async (error: unknown) => {
      if (copy !== null) await (isReady ? dropFilled : dropCopy)(copy.from, copy.made);
      throw error;
    });
  if (found === null) return null;
  const { message, contract, grant } = found;
  const run = { messageId: message.id, text: message.text, runId: contract.run_id };
  if (grant === null || cast === null) return { ...run, job: null };
  const { chosen: by, way, planner, reviewer, staysHome }: Judged = cast;
  await system.call("route.record", recordOfChoice(by, contract.run_id, 0));
  const { nodes } = await new SessionTrees(system).read(sessionId);
  return {
    ...run,
    job: {
      grant,
      model: by.model.name,
      preference,
      ...(effort === undefined ? {} : { effort }),
      route: { routed: routedOf(by), tried: [by.choice.selected.route.routeId] },
      after: nodes.findLast((node) => node.run_id !== contract.run_id)?.entry.entry_id ?? null,
      hasServers: contract.tool_classes.includes("mcp"),
      ...(offServers.length === 0 ? {} : { withoutServers: offServers }),
      goalMessage: message.id,
      ...(planner === null ? {} : { planner }),
      ...(reviewer === null ? {} : { reviewer }),
      ...(staysHome ? { staysHome } : {}),
      ...(way.plan === null ? {} : { team: { plan: way.plan, choice: way.choice } }),
    },
  };
}

interface Judged extends Cast {
  readonly reviewer: string | null;
  /** The switch of the browser is on, as with the first task of the conversation, and `--local-only` does not hold. */
  readonly hasBrowser: boolean;
  /** An earlier message said `--local-only`. */
  readonly staysHome: boolean;
}

/** The same choices that `run` makes for a conversation that goes on: who does it, and who plans, reviews and judges when a flag says so. */
async function castIn(given: Given, goal: string): Promise<Judged> {
  const { system, choices, appHome, note, tell } = given;
  const { mode, caps, last, named, preference } = choices;
  const { root } = last.contract.project;
  const story = await storyOf(system, last.contract.run_id);
  const [setup, own] = [await readProject(root), await readOwn(appHome)];
  const file = await readModels(appHome);
  const changes = mode !== "plan";
  // What a conversation holds stays on this computer until the person names another place for it.
  const staysByModel = named === undefined && staysHere(last.contract, story);
  // Each server has its own time to answer.
  const { signal } = new AbortController();
  const chosen = await chooseForRun({
    ...{ system, appHome, file, root, goal, caps, preference, note, changes, signal },
    localOnly: staysByModel,
    places: [],
    ...(named === undefined ? {} : { named }),
    before: { model: last.model, tokens: await heldIn(system, last.contract, story) },
    wordBytes: bytesOf([...own.instructions, ...setup.instructions]),
  });
  mustBeUsable(chosen.model);
  const what =
    named !== undefined || story.setup === null ? null : whatChanged(story.setup, chosen.model);
  if (what !== null) throw new PersonNeeded(`${what}. The message waits. ${waysOn(chosen.model)}`);
  const staysHome = keepsHome(last.contract, story, chosen.model);
  const ends = homeEnds(story, chosen.model);
  if (ends !== null) note(ends);
  // Another model of this computer opens the way to it and to no planner or reviewer elsewhere.
  const localOnly = staysByModel || staysHome;
  tell(announced(chosen, caps));
  const noKey = await keyMissing(chosen.model, system);
  if (noKey !== null) tell(noKey);
  const { contract, scope } = last;
  const rows = await storedFlags(system);
  const cast = await castFor({
    ...{ chosen, file, goal, caps, preference, localOnly, note, signal, changes, cwd: root },
    ...{ given: { options: {} }, goesOn: true, isCommitted: false },
    rows,
    contract: { project: contract.project, editable_scope: [...scope] },
  });
  if (cast.way.plan !== null) tell(wayText(cast.way.choice, cast.planner, chosen.model.name));
  // In another mode the checks are other ones, and none of them asks a model.
  const acceptance_checks = mode === contract.mode ? contract.acceptance_checks : [];
  const outside = outsideTools((flag) => isOn(flag, chosen.model.info.id, rows));
  const wantsBrowser = changes && outside.length > 0;
  if (wantsBrowser && staysHome)
    for (const tool of outside) note(`${tool} is not there, ${AT_HOME}`);
  const tools = { hasBrowser: wantsBrowser && !staysHome, staysHome };
  if (!needsJudge({ mode, acceptance_checks }, rows)) return { ...cast, reviewer: null, ...tools };
  const judged = await withReviewer({ ...cast, file, localOnly, caps, note, signal });
  return { ...cast, ...judged, ...tools };
}
