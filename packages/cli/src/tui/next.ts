/** The next task of a conversation: the first message that waits. It gets the limits of the conversation and what the person has chosen here. */
import { readOwn, readProject } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import { EFFORTS } from "@harness/router";
import { type Effort, SessionQueue, SessionTrees } from "@harness/runtime";
import { OWN_TOOL_FLAGS } from "@harness/tools";
import { PersonNeeded } from "../errors.ts";
import type { Io } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { needsJudge, withReviewer } from "../review/reviewer.ts";
import { shortId } from "../runs.ts";
import { withAdvisor } from "../team/advisor.ts";
import { type Cast, castFor } from "../team/cast.ts";
import {
  calledIn,
  type Described,
  describedIn,
  mustNotLeave,
  withHelpers,
} from "../team/described.ts";
import { wayText } from "../team/ways.ts";
import type { Job } from "../work/begin.ts";
import { fullCopy } from "../work/bring.ts";
import { outsideTools } from "../work/browser.ts";
import { type Copy, dropCopy, dropFilled, leftOut, noteReady } from "../work/copy.ts";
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
  let by: Described | null = null;
  const called = async (text: string) => {
    const { project } = last.contract;
    return calledIn(text, await describedIn({ appHome, project, file: await readModels(appHome) }));
  };
  const choose = async (goal: string, helper: Described | null) => {
    const found = await castIn(given, goal, helper);
    [cast, by] = [found, helper];
    const { privacy, model } = found.chosen;
    const mayPropose = await maySchedule(system, model.info.id);
    return { privacy, hasBrowser: found.hasBrowser, mayPropose };
  };
  const { repo_root } = await system.call("ledger.session_get", { session_id: sessionId });
  const home = repo_root ?? last.contract.project.root;
  let copy: { readonly from: string; readonly made: Copy } | null = null;
  let isReady = false;
  const inCopy = async (project: FoundProject, runId: string): Promise<FoundProject> => {
    const isInCopy = last.contract.mode === "worktree" && last.isCopyGone !== true;
    const hasCopy = isInCopy || last.hasCopy === true;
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
    await noteReady(copy.made.folder);
    note(`it works in ${copy.made.folder} on the branch ${copy.made.branch}`);
    return copy.made.project;
  };
  const found = await new SessionQueue(system, sessionId)
    .startNext(({ text }, runId) =>
      contractFor(
        {
          ...{ text, runId, sessionId, last: last.contract, scope: last.scope, mode, caps, isWide },
          hasServers: last.hasServers ?? last.contract.tool_classes.includes("mcp"),
        },
        {
          env,
          appHome,
          home,
          offServers,
          called,
          choose,
          inCopy: (project) => inCopy(project, runId),
        },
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
  const { chosen, way, planner, reviewer, advisor, staysHome, asksAway }: Judged = cast;
  const helper: Described | null = by;
  await system.call("route.record", recordOfChoice(chosen, contract.run_id, 0));
  const { nodes } = await new SessionTrees(system).read(sessionId);
  return {
    ...run,
    job: {
      grant,
      model: chosen.model.name,
      preference,
      ...effortOf(effort, helper),
      route: { routed: routedOf(chosen), tried: [chosen.choice.selected.route.routeId] },
      after: nodes.findLast((node) => node.run_id !== contract.run_id)?.entry.entry_id ?? null,
      hasServers: contract.tool_classes.includes("mcp"),
      ...talkOf(given, helper),
      ...(offServers.length === 0 ? {} : { withoutServers: offServers }),
      goalMessage: message.id,
      ...(planner === null ? {} : { planner }),
      ...(reviewer === null ? {} : { reviewer }),
      ...(advisor === null ? {} : { advisor }),
      ...(staysHome ? { staysHome } : {}),
      ...(asksAway ? { asksAway } : {}),
      ...(way.plan === null ? {} : { team: { plan: way.plan, choice: way.choice } }),
    },
  };
}

const effortOf = (typed: Effort | undefined, helper: Described | null): Pick<Job, "effort"> => {
  const effort = typed ?? helper?.effort ?? undefined;
  return effort === undefined ? {} : { effort };
};

/** The conversation goes on as it was before a helper has done one task of it. */
function talkOf(
  { choices: { last, named } }: Given,
  helper: Described | null,
): Pick<Job, "asHelper" | "talkModel"> {
  if (helper === null) return {};
  const isOwnModel = helper.model !== null && named === undefined;
  return { asHelper: helper.name, ...(isOwnModel ? { talkModel: last.model } : {}) };
}

interface Judged extends Cast {
  readonly reviewer: string | null;
  readonly advisor: string | null;
  /** The switch of the browser is on, as with the first task of the conversation, and `--local-only` does not hold. */
  readonly hasBrowser: boolean;
  /** An earlier message said `--local-only`. */
  readonly staysHome: boolean;
  /** Only a helper or the advisor may be asked on another computer. */
  readonly asksAway: boolean;
}

/** The same choices that `run` makes for a conversation that goes on: who does it, and who plans, reviews and judges when a flag says so. */
async function castIn(given: Given, goal: string, helper: Described | null): Promise<Judged> {
  const { system, choices, appHome, note, tell } = given;
  const { mode, caps, last, preference } = choices;
  const named = choices.named ?? helper?.model ?? undefined;
  const { root } = last.contract.project;
  const story = await storyOf(system, last.contract.run_id);
  const [setup, own] = [await readProject(root), await readOwn(appHome)];
  const file = await readModels(appHome);
  const isKeptHere = staysHere(last.contract, story);
  // Each server has its own time to answer.
  const { signal } = new AbortController();
  if (helper !== null && choices.named === undefined)
    await mustNotLeave(helper, isKeptHere, { file, signal });
  const changes = mode !== "plan";
  // What a conversation holds stays on this computer until the person names another place for it.
  const staysByModel = named === undefined && isKeptHere;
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
    // A helper does its task alone.
    given: { options: helper === null ? {} : { single: true } },
    ...{ goesOn: true, isCommitted: false },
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
  const judged = needsJudge({ mode, acceptance_checks }, rows)
    ? { ...cast, ...(await withReviewer({ ...cast, file, localOnly, caps, note, signal })) }
    : { ...cast, reviewer: null };
  // Whoever has only the tools of a file asks nobody. A question to somebody else opens the way for that question and for nothing else.
  const mayAsk = helper === null || helper.kinds === null;
  const about = {
    ...{ file, caps, note, signal },
    localOnly: staysHome || (staysByModel && story.setup?.asks_away !== true),
  };
  const hasHelpers = mayAsk && isOn(OWN_TOOL_FLAGS.helper.flag_id, chosen.model.info.id, rows);
  const described = hasHelpers
    ? await describedIn({ appHome, project: contract.project, file })
    : [];
  const helped = await withHelpers(described, { ...judged, ...about });
  const advised =
    mayAsk && cast.way.plan === null
      ? await withAdvisor({ ...about, chosen: helped })
      : { chosen: helped, advisor: null };
  const asksAway = judged.chosen.privacy.local_only && !advised.chosen.privacy.local_only;
  return { ...judged, ...advised, ...tools, asksAway };
}
