/**
 * A task that several agents do (plan §8.3). This run asks no model itself. It leads the runs below it, joins what they give, runs the checks
 * of the task over the whole, and has one receipt for all of them.
 */

import { gitIn, readGit } from "@harness/context";
import { HOOKS_FLAG } from "@harness/hooks";
import {
  MixedHands,
  ORCHESTRATION_FLAGS,
  orchestrate,
  type Plan,
  Stage,
  type WayChoice,
} from "@harness/orchestrator";
import { BRAND, type ContractTypes, KernelClient } from "@harness/protocol";
import { hasRecipes } from "@harness/router";
import { JoinLog, type JsonRecord, KernelRunStore, NearTask, totalUse } from "@harness/runtime";
import { KernelTools } from "@harness/tools";
import { NotAvailable } from "../errors.ts";
import { shelfFor } from "../parts/run-parts.ts";
import { measuredFor } from "../parts/switches.ts";
import { reviewedBy } from "../review/desk.ts";
import { goalFor } from "../review/goal.ts";
import { usesBelow } from "../runs.ts";
import { readAim } from "../work/aim.ts";
import { digestsOf } from "../work/anew.ts";
import { RunApprover } from "../work/approver.ts";
import { Opened, type WorkOptions, type WorkResult, withoutServers } from "../work/assemble.ts";
import type { Job } from "../work/begin.ts";
import { fillerFor, readyIn } from "../work/bring.ts";
import { changedIn } from "../work/changed.ts";
import { CommandChecks } from "../work/checks.ts";
import { flagsFor } from "../work/flags.ts";
import { noteFound } from "../work/found.ts";
import { tellOfHome } from "../work/home-notes.ts";
import { OwnChange, undoneBy } from "../work/own-change.ts";
import { rulesMustCount } from "../work/own-rules.ts";
import type { KnownModel } from "../work/provider.ts";
import { type Setup, setupOfRun } from "../work/story.ts";
import { Triage } from "../work/triage.ts";
import { usedIn } from "../work/used.ts";
import { ExternalHands } from "./external-hands.ts";
import { HelperGuard } from "./guard.ts";
import { KernelHands } from "./hands.ts";
import { turnTold } from "./home-line.ts";
import { agentsFor, placesAt, Rooms } from "./room-for.ts";
import { inTurn } from "./sitting.ts";
import { needsParts } from "./ways.ts";

type Run = ContractTypes["Run"];
type System = Pick<KernelClient, "call">;

export interface LeadOptions {
  /** As one agent would get it. */
  readonly work: WorkOptions;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Null when somebody goes on with a task that another program has left. Its record says how. */
  readonly given: { readonly plan: Plan; readonly choice: WayChoice } | null;
  readonly planner: string;
  readonly route?: Job["route"];
}

export async function lead(options: LeadOptions): Promise<WorkResult> {
  const opened = new Opened();
  try {
    return await joined(options, opened);
  } finally {
    await opened.close();
  }
}

async function joined(options: LeadOptions, opened: Opened): Promise<WorkResult> {
  const { work, env, given, planner, route } = options;
  const { appHome, own, hookFolders, preference, effort, parts, allOff, staysHome, history } = work;
  const { servers, folder } = work;
  // Everybody who asks for this task shares one person.
  const asking = { ...work.asking, sitting: inTurn(work.asking.sitting) };
  const { grant, model, note, signal, reviewer, goal, setOnce } = work;
  const { run } = grant;
  const { contract } = run;
  const close = (thing: { close(): unknown }) => thing.close();
  const system = opened.add(await KernelClient.connect({ appHome, as: "system" }), close);
  // Before anybody gets a copy and a run for a part.
  const { language } = asking.look;
  await rulesMustCount(system, { appHome, run_id: run.run_id, language });
  const hasOwnParts = parts !== undefined || allOff === true;
  await tellOfHome(system, { appHome, hasOwnParts, language, note });
  const shelf = await shelfFor({
    ...{ system, appHome, folder: parts, allOff, runId: run.run_id, note },
  });
  const { rows } = await measuredFor({
    ...{ shelf, modelId: model.info.id, rows: await flagsFor(system, work), note },
  });
  const store = opened.add(await KernelRunStore.connect({ appHome, grant }), close);
  const kernel = opened.add(await KernelTools.connect({ appHome, run }), close);
  const tell = (event: Parameters<typeof store.append>[0]) => store.append(event);
  const person = new RunApprover({ ...asking, system, run, note, tell });
  const rooms = new Rooms(system);
  const turn = turnTold(store, tell);
  const lineOf = (one: KnownModel) => rooms.at(one, turn);
  const judge = reviewer === undefined ? {} : { reviewer };
  const { approver, denied: deniedHere } = reviewedBy(
    { appHome, system, run, rows, model, tell, ...judge, lineOf },
    person,
  );
  const { root } = contract.project;
  const changes = () => changedIn(system, contract);
  const isTakenOver = work.from !== undefined || (await setupOfRun(system, run.run_id)) !== null;
  const changed = new OwnChange(contract, gitIn(root), { isTakenOver });
  // Its helpers do the work, and each one of them can change something.
  await changed.begins();
  const checks = new CommandChecks({
    ...{ contract, kernel, approver, ...(folder === undefined ? {} : { folder: folder.gate }) },
    triage: hasRecipes(model.info.id, rows) ? new Triage(kernel, contract.project.root) : null,
    hasChanged: () => changed.has(),
    goal: await goalFor(store, system, contract, goal),
  });
  const guard = opened.add(
    await HelperGuard.open({
      ...{ appHome, run, approver, flags: rows, folders: [...hookFolders] },
      ...{ modelId: model.info.id, providerId: model.provider.id },
      onProblem: ({ hook_id, text }) => note(`the hook ${hook_id}: ${text}`),
    }),
    close,
  );
  const width = agentsFor(await placesAt(system, model));
  const aim = await readAim(appHome, run.session_id);
  const setup: JsonRecord = { ...setupOf(work, planner), phase: "setup" };
  await store.append({ type: "status", payload: setup });
  // As in a run of one agent (`assemble.ts`).
  if (!isTakenOver && run.parent_run_id === undefined && work.history !== undefined)
    await noteFound(store, root, await readGit(gitIn(root)), work.snapshots !== false);
  let hands: KernelHands | null = null;
  let outside: ExternalHands | null = null;
  let nearTask: NearTask | null = null;
  // Its helpers have runs of their own, and each one says for itself what it used.
  const firedHere = () => ({
    ...outside?.flagsFired,
    ...(given === null || given.choice.way === "single"
      ? {}
      : { [ORCHESTRATION_FLAGS[given.choice.way].flag_id]: 1 }),
    ...(guard.fired === 0 ? {} : { [HOOKS_FLAG.flag_id]: guard.fired }),
  });
  store.tellsUse(() => usedIn({ modelId: model.info.id, fired: firedHere() }));
  const unanswered = () =>
    person.unanswered + (hands?.unanswered ?? 0) + (outside?.unanswered ?? 0);
  // An outside worker has no review.
  const denied = () => deniedHere() + (hands?.denied ?? 0);
  const result = await orchestrate(given, {
    ...{ contract, store, checks, changes, width, note, signal },
    undone: undoneBy(contract, () => unanswered() + denied(), changed),
    // Each join of a part goes into the record of this run, so that `rewind` of this run takes it back.
    journal: new JoinLog(store, contract.project.root),
    command: (target, stop) =>
      checks.run(
        {
          ...{ check_id: "part", kind: "command", description: "The part is done" },
          ...{ target, required: true },
        },
        stop,
      ),
    stage: await stageOf(system, run, given?.choice.way ?? null, { appHome, env, note }),
    hands: (at) => {
      const { until } = at;
      const near = new NearTask({ store, providerId: model.provider.id, at });
      nearTask = near;
      hands = new KernelHands({
        used: (use) => near.used(use),
        around: {
          ...{ appHome, own, hookFolders, asking, note, ...judge },
          ...(preference === undefined ? {} : { preference }),
          ...(effort === undefined ? {} : { effort }),
          ...(setOnce === undefined ? {} : { setOnce }),
          ...(parts === undefined ? {} : { parts }),
          ...(allOff === undefined ? {} : { allOff }),
          ...(staysHome === undefined ? {} : { staysHome }),
          ...(servers === undefined ? {} : { servers }),
          ...(folder === undefined ? {} : { folder }),
        },
        ...{ env, system, lead: run, worker: model.name, planner, until, guard, rooms, tell },
        ...{ talk: history?.entry ?? null, aim },
        ...(route === undefined ? {} : { route }),
      });
      outside = new ExternalHands({
        around: { ...{ appHome, asking, note }, ...(folder === undefined ? {} : { folder }) },
        ...{ env, system, lead: run, until, guard, tell },
        ...{ modelId: model.info.id, own: hands },
      });
      return new MixedHands(hands, outside);
    },
    usage: async () => {
      await nearTask?.settled();
      return totalUse(await usesBelow(system, run, hands?.receipts));
    },
  });
  // TypeScript does not see that `orchestrate` has called the function above.
  const crew = hands as KernelHands | null;
  const flagsFired = { ...crew?.flagsFired, ...firedHere() };
  const nearLimits = (nearTask as NearTask | null)?.said ?? [];
  // Their hands work in copies of their own, and what comes together here can be anything.
  const more = { unanswered: unanswered(), denied: denied(), refused: null };
  return { ...result, flagsFired, nearLimits, ...more };
}

/**
 * The copy in which the parts come together. It is cleaned again and again, so it has to be a copy that this program has made for this
 * conversation, and never the folder of a person.
 */
async function stageOf(
  system: System,
  run: Run,
  way: WayChoice["way"] | null,
  { appHome, env, note }: Pick<WorkOptions, "appHome" | "note"> & Pick<LeadOptions, "env">,
) {
  const { session_id, contract } = run;
  const { root } = contract.project;
  const session = await system.call("ledger.session_get", { session_id });
  const { worktree_path, git_branch, repo_root } = session;
  const isOurs =
    worktree_path === root && repo_root !== root && git_branch?.startsWith(`${BRAND.command}/`);
  if (isOurs === true && git_branch !== null && repo_root !== null) {
    const ready = await readyIn(appHome, repo_root, root, env);
    return new Stage(root, git_branch, fillerFor({ appHome, env, note }, repo_root, ready));
  }
  if (way !== null && needsParts(way))
    throw new NotAvailable(
      "parts of a task come together in a copy of the project, and there is none",
    );
  return null;
}

function setupOf(
  { model, own, setup, reviewer, effort, setOnce, allOff, staysHome, servers }: WorkOptions,
  planner: string,
): JsonRecord {
  const said: Setup = {
    ...{ model: model.name, model_version: model.facts.version },
    ...{ model_quantization: model.facts.quantization, planner, is_local: model.isLocal },
    has_price: model.info.price !== null,
    ...(reviewer === undefined ? {} : { reviewer }),
    // The word of the person, for whoever goes on with this task. What each agent made of it stands in the record of that one.
    ...(effort === undefined ? {} : { effort }),
    ...(setOnce === undefined ? {} : { set_once: setOnce }),
    ...{ instructions: setup.instructions.map(({ path }) => path) },
    ...{ own_instructions: own.instructions.length, instructions_sha256: digestsOf(own, setup) },
    ...{ skills: [], tools: [], on_the_shelf: [] },
    ...(allOff === undefined ? {} : { all_off: allOff }),
    ...(staysHome === undefined ? {} : { stays_home: staysHome }),
    ...withoutServers(servers),
  };
  return { ...said };
}
