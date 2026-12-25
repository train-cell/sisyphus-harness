/**
 * The way a version of a plugin of somebody else goes to the gate (plan §12, addition). It is the way that `containment.py` goes: a session and a run of
 * its own, a trial for the artifact, then the proposal with the contract and the economics. Numbers that nobody knows are null; none is invented.
 * The kit's receipt is read at once. A version that does not pass is rejected with its reasons. This module writes no word of the gate.
 */
import { randomUUID } from "node:crypto";
import { type KernelClient, KernelError } from "@harness/protocol";

type System = Pick<KernelClient, "call">;

export interface Addition {
  readonly artifact_id: string;
  readonly sha256: string;
  /** The version that is live now, or null for a new part. A living part changes only as an evolution. */
  readonly live: string | null;
  readonly pin: string;
  readonly license: string;
  readonly rights: readonly string[];
  readonly project: {
    readonly project_id: string;
    readonly root: string;
    readonly display_name: string;
  };
}

export interface Proposed {
  readonly candidate_id: string;
  readonly passed: boolean;
  /** The kit's failures, or the reason of the rejection. */
  readonly reasons: readonly string[];
}

export async function proposeAddition(system: System, addition: Addition): Promise<Proposed> {
  const { artifact_id, sha256, live, project } = addition;
  const candidate_id = `add-${artifact_id}-${sha256.slice(0, 12)}`;
  const cluster_id = `plugin-${artifact_id}`;
  const run_id = `run-add-${randomUUID()}`;
  const session = await system.call("ledger.session_create", {
    surface: "cron",
    mode: "ask",
    model_profile: "default",
    project_id: project.project_id,
  });
  const contract = {
    run_id,
    session_id: session.session_id,
    project,
    base_revision: null,
    contract_revision: 1,
    goal: `Add ${artifact_id} from a folder of somebody else.`,
    // The same shape as the harness's own runs of a change (python/harness_evolve/propose/runs.py): one check that the gate decides,
    // no tools and no files, and no model is asked. A run needs at least one check, so the gate is the one.
    acceptance_checks: [
      {
        check_id: "gate",
        kind: "person" as const,
        description: "the promotion gate decides",
        target: "promotion.evaluate",
        required: true,
      },
    ],
    mode: "ask" as const,
    editable_scope: [],
    tool_classes: [],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
  };
  await system.call("run.submit", {
    command_id: `${run_id}.submit`,
    contract,
    origin_id: "cron_run",
  });
  const lock = { kind: "artifact", name: artifact_id } as const;
  const owner = `add-${randomUUID()}`;
  const { trial } = await system.call("guards.acquire_lock", {
    locks: [lock],
    owner,
    wait_ms: 0,
    trial: {
      cluster_id,
      artifact_id,
      run_id,
      part: live === null ? "growth" : "evolution",
    },
  });
  await system.call("guards.release_lock", { locks: [lock], owner });
  if (trial == null) throw new Error("the kernel has given no trial for this addition");
  try {
    await system.call("promotion.propose", {
      trial_id: trial.trial_id,
      cluster_id,
      artifact_id,
      sha256,
      baseline_sha256: live,
      authors: [],
      contract: {
        candidate_id,
        mode: live === null ? "organic_growth" : "repair_optimize",
        weakness: `A plugin of somebody else, pinned to ${addition.pin} and licensed under ${addition.license}.`,
        change: `It asks for these rights, and no others: ${addition.rights.join(", ") || "none"}.`,
        // A task that the change puts right, and the outcome that is expected in plain words. The outcome is not a result: the trial decides.
        expected_fixes: [
          {
            task_id: `add-${artifact_id}`,
            outcome: "the owner can try this plugin, and decide about it after a trial",
          },
        ],
        expected_risks: [],
        expected_cost_delta: null,
        expected_time_delta: null,
        undo: [{ step: 1, action: "store.rollback" }],
      },
      economics: {
        candidate_id,
        trial_cost_usd: null,
        expected_saving_30d_usd: null,
        measured_saving_30d_usd: null,
        trial_cost_tokens: null,
        expected_saving_30d_tokens: null,
        measured_saving_30d_tokens: null,
        trial_cost_minutes: null,
        expected_saving_30d_minutes: null,
        measured_saving_30d_minutes: null,
      },
    });
  } catch (error) {
    // The gate refuses the version before it judges the kit: the reason is the kernel's own, and nothing is proposed.
    if (!(error instanceof KernelError)) throw error;
    return { candidate_id, passed: false, reasons: [`${error.code}: ${error.message}`] };
  }
  const receipt = await system.call("promotion.check_part", { candidate_id });
  if (receipt.passed) return { candidate_id, passed: true, reasons: [] };
  const reasons = receipt.failed.map((failure) => JSON.stringify(failure));
  await system.call("promotion.reject", {
    candidate_id,
    reason: reasons.join("; ") || "the kit does not pass it",
  });
  return { candidate_id, passed: false, reasons };
}
