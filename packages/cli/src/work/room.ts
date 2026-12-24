/**
 * The place where a lesson is tried (D47): a copy of the project that is thrown away, and a run of its own in the kernel with the
 * origin `replay`. The run is put together by the same functions as any run (begin.ts, assemble.ts). It asks nobody: a question
 * that nobody answers is refused, and the refusal is marked, so the learner counts that command as the choice of the model.
 */
import { readOwn, readProject } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import {
  Cancelled,
  type Replayer,
  type RunGrant,
  RuntimeError,
  recordedInKernel,
  roundsOf,
} from "@harness/runtime";
import { messageOf } from "../cause.ts";
import { readModels } from "../models/settings.ts";
import type { Look } from "../show/look.ts";
import { PersonsWord } from "./approver.ts";
import { type WorkOptions, work } from "./assemble.ts";
import { begin, newRunId, TRIAL_SURFACE } from "./begin.ts";
import type { Caps } from "./budget.ts";
import { checksFor } from "./checks.ts";
import { type Copy, copyFor, dropCopy, leftOut } from "./copy.ts";
import { hookFolders } from "./hook-places.ts";
import { projectAt } from "./project.ts";
import { chooseModel, meet } from "./provider.ts";
import { chooseForRun } from "./route.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What one try may use: 30,000 tokens, 12 turns and 5 minutes. The budget of the day and of the month is checked by the kernel. */
export const TRIAL_CAPS: Caps = {
  max_tokens: 30_000,
  max_turns: 12,
  max_wall_ms: 5 * 60_000,
  max_cost_usd: 0.25,
};

/** The surface of the command line that a trial needs: the environment, how it looks, and what it says while it works. */
export interface Trial {
  readonly env: Env;
  readonly look: Look;
  readonly note: (text: string) => void;
}

export interface RoomGiven {
  readonly appHome: string;
  readonly system: KernelClient;
  readonly project: { readonly project_id: string; readonly root: string };
  /** The model of the run that went wrong. A try uses the same one. */
  readonly model: { readonly model_id: string; readonly provider_id: string };
  readonly trial: Trial;
}

/**
 * The replayer of the learner. Each call is one try: a copy, a run of its own, and its record as the learner reads it. The copy
 * is taken away at the end, also after an error or a stop. A text of a lesson is not put into a run yet, so such a try is refused
 * before anything starts.
 */
export function roomFor(given: RoomGiven): Replayer {
  return async ({ request, guidance }, signal) => {
    if (guidance !== null) {
      throw new RuntimeError(
        "ERR_LEARN_LESSON",
        "the text of a lesson is not put into a trial run in this build yet",
      );
    }
    signal.throwIfAborted();
    const { appHome, system, trial } = given;
    const copy = await makeCopy(given, signal);
    const stop = new AbortController();
    const cancel = () => stop.abort(new Cancelled("user_cancelled"));
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const leftOutText = leftOut(copy.project);
      if (leftOutText !== null) trial.note(leftOutText);
      const grant = await startRun(given, copy, request, stop.signal);
      const model = await meet(chooseModel(await readModels(appHome), named(given)), stop.signal);
      const setup = await readProject(copy.project.ref.root);
      const own = await readOwn(appHome);
      const options: WorkOptions = {
        appHome,
        grant,
        model,
        setup: { ...setup, servers: [] },
        own: { ...own, servers: [] },
        hookFolders: hookFolders(appHome),
        asking: {
          // A trial has no owner, and nobody sits at it: no answer can come from anybody (D47).
          owner: () => Promise.reject(new RuntimeError("ERR_LEARN_ROOM", "a trial has no owner")),
          sitting: null,
          look: trial.look,
          patienceMs: 0,
          word: new PersonsWord(),
          trial: true,
        },
        note: trial.note,
        signal: stop.signal,
      };
      trial.note(
        "· a lesson is tried in a copy of the project: nobody is asked, and your files are not changed",
      );
      await work(options);
      signal.throwIfAborted();
      const [round] = await roundsOf(await recordedInKernel(system, grant.run.run_id));
      if (round === undefined)
        throw new RuntimeError("ERR_LEARN_REPLAY", "the trial did not begin");
      return round;
    } finally {
      signal.removeEventListener("abort", cancel);
      await dropCopy(given.project.root, copy);
    }
  };
}

/** The copy of the project from its commit. A project without git or without a commit has none, and that is said in words. */
async function makeCopy(given: RoomGiven, signal: AbortSignal): Promise<Copy> {
  signal.throwIfAborted();
  const project = await projectAt(given.project.root, given.trial.env);
  try {
    return await copyFor(project, `replay-${newRunId().slice(4, 12)}`, given.trial.env);
  } catch (error) {
    throw new RuntimeError("ERR_LEARN_ROOM", messageOf(error));
  }
}

const named = ({ model }: Pick<RoomGiven, "model">): string =>
  `${model.provider_id}/${model.model_id}`;

/** The run is begun in the kernel with origin `replay`, in a conversation of its own that is not the person's. */
async function startRun(
  given: RoomGiven,
  copy: Copy,
  goal: string,
  signal: AbortSignal,
): Promise<RunGrant> {
  const { system, appHome, trial } = given;
  const runId = newRunId();
  const chosen = await chooseForRun({
    system,
    appHome,
    file: await readModels(appHome),
    root: copy.project.ref.root,
    goal,
    changes: true,
    places: ["."],
    caps: TRIAL_CAPS,
    preference: "balanced",
    named: named(given),
    localOnly: false,
    wordBytes: 0,
    note: trial.note,
    signal,
  });
  return begin(system, {
    runId,
    project: copy.project,
    goal,
    mode: "accept_edits",
    chosen,
    hasServers: false,
    caps: TRIAL_CAPS,
    // No test of the project is run: the one check that a run without tests has is not required, so it decides nothing.
    checks: checksFor("accept_edits", [], null),
    scope: ["."],
    copy: { folder: copy.folder, branch: copy.branch, original: given.project.root },
    surface: TRIAL_SURFACE,
    origin: "replay",
  });
}
