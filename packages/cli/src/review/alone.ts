/**
 * One question to a model that hears nothing but this question: no words of the project, no tools, no conversation. It is a run below the one
 * that asks, so the kernel holds it inside of the limits of that one and its record says what it has used.
 */
import type { Said } from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import {
  Cancelled,
  effortFor,
  KernelRunStore,
  type Line,
  type RunGrant,
  runTask,
  type TaskContract,
  type ToolGate,
  type ToolHost,
} from "@harness/runtime";
import { newRunId } from "../work/begin.ts";
import { adapterOf, type KnownModel } from "../work/provider.ts";
import { usedIn } from "../work/used.ts";

/** Somebody waits for the answer. A model that has to be loaded first gets some of this time too. */
const WALL_MS = 120_000;
/** The answer is one line. A model that thinks before it answers needs more. */
const MOST_OUTPUT = 4_096;

export interface Alone {
  readonly appHome: string;
  readonly system: Pick<KernelClient, "call">;
  readonly above: RunGrant["run"];
  readonly model: KnownModel;
  readonly line?: Line;
  readonly signal: AbortSignal;
}

const NO_TOOLS: ToolHost = {
  tools: [],
  plan: () => Promise.reject(new TypeError("this run has no tools")),
  run: () => Promise.reject(new TypeError("this run has no tools")),
};
const CLOSED: ToolGate = {
  check: async () => ({ allow: false, code: "ERR_DENIED", reason: "this run has no tools" }),
};

export async function askAlone(
  { line, ...alone }: Alone,
  prompt: string,
  text: string,
): Promise<Said> {
  // Its time begins with its turn: that somebody else asks the model for some minutes is no answer that did not come.
  const leave = await line?.enter(alone.signal);
  try {
    return await asked(alone, prompt, text);
  } finally {
    leave?.();
  }
}

async function asked(
  { appHome, system, above, model, signal }: Omit<Alone, "line">,
  prompt: string,
  text: string,
): Promise<Said> {
  const { project, base_revision, caps, deadline_utc } = above.contract;
  const { name: model_profile, info, provider, isLocal } = model;
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "tui", mode: "plan", model_profile, project_id: project.project_id },
    ...{ repo_root: project.root, worktree_path: null, git_branch: null },
  });
  const run_id = newRunId();
  const contract: TaskContract = {
    ...{ run_id, session_id, project, base_revision, contract_revision: 1, goal: text },
    acceptance_checks: [
      {
        ...{ check_id: "person", kind: "person", required: false },
        ...{ description: "You find the answer right", target: "Is this what you would say?" },
      },
    ],
    ...{ mode: "plan", editable_scope: [], tool_classes: [] },
    privacy: { local_only: isLocal, allowed_providers: [provider.id] },
    caps: {
      ...caps,
      max_turns: Math.min(1, caps.max_turns ?? 1),
      max_wall_ms: Math.min(WALL_MS, caps.max_wall_ms ?? WALL_MS),
    },
    ...(deadline_utc === undefined ? {} : { deadline_utc }),
  };
  const wish = { contract, command_id: run_id, parent_run_id: above.run_id };
  const grant = await system.call("run.submit", wish);
  const stop = new AbortController();
  const cancel = () => stop.abort(new Cancelled("lead_stopped"));
  if (signal.aborted) cancel();
  signal.addEventListener("abort", cancel, { once: true });
  const store = await KernelRunStore.connect({ appHome, grant });
  // Without a word a model that also takes `none` would be told that, and this one has to judge. It is one line, so the least is enough.
  const effort = effortFor(info.efforts, "low");
  // It has a prompt of its own, without anything that the harness has learned.
  store.tellsUse(() => usedIn({ modelId: info.id, fired: {} }));
  try {
    const { receipt, answer } = await runTask(contract, {
      ...{ provider: adapterOf(model, { appHome, grant }), modelId: info.id, systemPrompt: prompt },
      ...{ host: NO_TOOLS, gate: CLOSED, store, signal: stop.signal },
      settings: {
        ...{ maxOutputTokens: MOST_OUTPUT, sharedRetries: 1 },
        ...(effort === undefined ? {} : { effort }),
      },
    });
    if (receipt.terminal_state === "succeeded") return { model: model.name, text: answer };
    const why = (receipt.state_reason ?? receipt.terminal_state).replaceAll("_", " ");
    return { problem: `${model.name} gave no answer: ${why}` };
  } finally {
    signal.removeEventListener("abort", cancel);
    await store.close();
  }
}
