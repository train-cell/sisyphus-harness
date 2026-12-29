/**
 * The way that a version of a plugin of somebody else goes to the gate (plan §12, addition): a trial for the artifact, the version in the store,
 * the proposal with its contract and its economics, and the receipt of the kit. Numbers that nobody knows are null; none is invented. A version
 * that does not pass is rejected with its reasons. This module writes no word of the gate.
 *
 * The kernel counts a trial for a run, so there is one, as the engine has one (`python/harness_evolve/propose/runs.py`). It is work of the harness
 * and stands in a session of its own, never in the project of the person. It is open only until the version is proposed, and it is cancelled
 * whatever has happened: a cancelled run is no task that ended well or badly, so no account of real work counts it. Its origin is the one of the
 * calendar, because the kernel begins no trial for work of the harness for itself (`loops.rs`), and this is the wish of a person.
 *
 * Every name comes from the plugin and its version. So a command that was killed in the middle is gone on with by the next one for the same
 * version, and nothing is counted twice; the next one for another version ends what it has left open.
 */
import { createHash, randomUUID } from "node:crypto";
import { type KernelClient, KernelError, type MethodResults } from "@harness/protocol";
import type { Language } from "../history/language.ts";
import { ROOT } from "../trials/python.ts";
import { endRun, NO_WORK, ownSession } from "../work/account.ts";
import type { From } from "./standing.ts";
import { type StoredVersion, stage } from "./version.ts";

type System = Pick<KernelClient, "call">;

export const ADD_SESSION = "plugin-add";
/** What the run works on is the program itself. The home of the owner is never a project. */
const PROJECT = { project_id: "harness", root: ROOT, display_name: "harness" };
/** One command adds at a time. Whoever holds this lock knows that a run that is open in the session belongs to nobody any more. */
const ONE_AT_A_TIME = { kind: "project", name: ADD_SESSION } as const;
/** Another command, or the engine, may be at work with the same part. */
const WAIT_MS = 10_000;

export interface Addition {
  readonly version: StoredVersion;
  /** The version that is in use now, or null for a new part. A part in use changes only as an evolution. */
  readonly live: string | null;
  readonly pin: string;
  readonly license: string;
  readonly rights: readonly string[];
  readonly from: From | null;
  /** Of the person who adds it. The words of a change are written once, and every page shows them as they are. */
  readonly language: Language;
}

export interface Proposed {
  readonly candidate_id: string;
  readonly passed: boolean;
  /** The code of a refusal of the kernel. Null: the kit has said no, or nobody has. */
  readonly code: string | null;
  /** The kit's failures, or the reason of the refusal. */
  readonly reasons: readonly string[];
  /** Nothing is wrong with the plugin: a limit of the owner, or another change of the same part, is in the way now. */
  readonly later?: boolean;
}

/** What the person reads about the change, wherever it is proposed: from where it comes, and what it may do. */
export const saysOf = ({
  version,
  pin,
  license,
  rights,
  from,
  language,
}: Omit<Addition, "live">): { readonly weakness: string; readonly change: string } =>
  language === "el"
    ? {
        weakness: `Ένα plugin κάποιου άλλου${from === null ? "" : `, από το ${from.address} στο ${from.commit}`}, με το αποτύπωμα ${pin} και την άδεια ${license}.`,
        change: `Προσθέτει το ${version.manifest.artifact_id}. Ζητά αυτά τα δικαιώματα και κανένα άλλο: ${rights.join(", ") || "κανένα"}.`,
      }
    : {
        weakness: `A plugin of somebody else${from === null ? "" : `, from ${from.address} at ${from.commit}`}, with the pin ${pin} and the licence ${license}.`,
        change: `Adds ${version.manifest.artifact_id}. It asks for these rights, and no others: ${rights.join(", ") || "none"}.`,
      };

export const CASE_OF_A_PLUGIN = "plugin-";
/** The case of a plugin: the kernel counts the trials of one case, whatever version it is. */
export const caseOf = (artifact_id: string): string =>
  `${CASE_OF_A_PLUGIN}${digestOf(artifact_id)}`;

export async function proposeAddition(
  system: System,
  appHome: string,
  addition: Addition,
): Promise<Proposed> {
  const { manifest } = addition.version;
  // A command that was killed while the kit worked has proposed it already.
  const open = await openChange(system, manifest.artifact_id);
  const isOpen = open?.sha256 === manifest.sha256;
  const candidate_id = isOpen ? open.candidate_id : candidateOf(addition.version);
  if (!isOpen) {
    try {
      await propose(system, appHome, addition, keyOf(manifest));
    } catch (error) {
      // The kernel's own reason: the version is not proposed.
      if (!(error instanceof KernelError)) throw error;
      const reasons = [`${error.code}: ${error.message}`];
      return { candidate_id, passed: false, code: error.code, reasons };
    }
  }
  const receipt = await system.call("promotion.check_part", { candidate_id });
  if (receipt.passed) return { candidate_id, passed: true, code: null, reasons: [] };
  const reasons = receipt.failed.map((failure) => JSON.stringify(failure));
  await system.call("promotion.reject", {
    candidate_id,
    reason: reasons.join("; ") || "the kit does not pass it",
  });
  return { candidate_id, passed: false, code: null, reasons };
}

/** The first half: everything that needs the run. */
async function propose(
  system: System,
  appHome: string,
  addition: Addition,
  key: string,
): Promise<void> {
  const { version, live } = addition;
  const { artifact_id, sha256 } = version.manifest;
  const owner = `add-${key}`;
  const alone = { locks: [ONE_AT_A_TIME], owner };
  const part = { locks: [{ kind: "artifact" as const, name: artifact_id }], owner };
  await system.call("guards.acquire_lock", { ...alone, wait_ms: WAIT_MS });
  try {
    const run_id = await openRun(system, key, artifact_id);
    try {
      const cluster_id = caseOf(artifact_id);
      const { trial } = await system.call("guards.acquire_lock", {
        ...{ command_id: `${run_id}.trial`, ...part, wait_ms: WAIT_MS },
        trial: { cluster_id, artifact_id, run_id, part: live === null ? "growth" : "evolution" },
      });
      if (trial == null) throw new Error("the kernel has given no trial for this addition");
      // After the trial, so that a refusal of the limits leaves nothing in the store.
      await stage(system, appHome, version);
      const candidate_id = `cand-${key}`;
      await system.call("promotion.propose", {
        ...{ command_id: `${run_id}.propose`, trial_id: trial.trial_id },
        ...{ cluster_id, artifact_id, sha256, baseline_sha256: live, authors: [] },
        contract: {
          candidate_id,
          mode: live === null ? "organic_growth" : "repair_optimize",
          ...saysOf(addition),
          // A task that the change puts right, and the outcome that is expected in plain words. The outcome is not a result: the trial decides.
          expected_fixes: [
            {
              task_id: cluster_id,
              outcome: "the owner can try this plugin, and decide about it after a trial",
            },
          ],
          ...{ expected_risks: [], expected_cost_delta: null, expected_time_delta: null },
          undo: [{ step: 1, action: "store.rollback" }],
        },
        economics: { candidate_id, ...NOBODY_KNOWS },
      });
    } finally {
      await endRun(system, run_id, "the addition has gone to the gate");
      await system.call("guards.release_lock", part);
    }
  } finally {
    await system.call("guards.release_lock", alone);
  }
}

const NOBODY_KNOWS = {
  trial_cost_usd: null,
  expected_saving_30d_usd: null,
  measured_saving_30d_usd: null,
  trial_cost_tokens: null,
  expected_saving_30d_tokens: null,
  measured_saving_30d_tokens: null,
  trial_cost_minutes: null,
  expected_saving_30d_minutes: null,
  measured_saving_30d_minutes: null,
} as const;

/**
 * The run of this version: the one that a killed command has left open, or a new one. What is open for another version belongs to nobody, because
 * this command holds the lock, and it ends here.
 */
async function openRun(system: System, key: string, artifact_id: string): Promise<string> {
  await ownSession(system, ADD_SESSION, PROJECT.project_id);
  const left = await system.call("run.list", { session_id: ADD_SESSION, open: true, limit: 500 });
  const own = left.runs.find(({ run_id }) => run_id.startsWith(`add-${key}-`));
  for (const { run_id } of left.runs)
    if (run_id !== own?.run_id)
      await endRun(system, run_id, "the command that began it was killed");
  if (own !== undefined) return own.run_id;
  const run_id = `add-${key}-${randomUUID().slice(0, 8)}`;
  await system.call("run.submit", {
    command_id: `${run_id}.submit`,
    origin_id: "cron_run",
    contract: {
      ...{ ...NO_WORK, run_id, session_id: ADD_SESSION, project: PROJECT, tool_classes: [] },
      goal: `Add ${artifact_id} from a folder of somebody else.`,
      // A run needs one check at least, and here the gate is the one. No tools, no files, and no model is asked.
      acceptance_checks: [
        {
          check_id: "gate",
          kind: "person",
          description: "the promotion gate decides",
          target: "promotion.evaluate",
          required: true,
        },
      ],
    },
  });
  return run_id;
}

interface OpenChange {
  readonly candidate_id: string;
  /** The version that it brings. */
  readonly sha256: string;
  readonly isBeforeTheGate: boolean;
}

/** The change of a part that has not ended yet. The kernel lets one part have one. */
export async function openChange(system: System, artifact_id: string): Promise<OpenChange | null> {
  let cursor: string | null = null;
  do {
    const page: MethodResults["promotion.candidates"] = await system.call("promotion.candidates", {
      ...{ artifact_id, limit: 100, cursor },
    });
    for (const { candidate_id, candidate_sha256: sha256, status } of [
      ...page.items.map(({ candidate }) => candidate),
      ...page.unreadable,
    ]) {
      if (!OPEN.has(status)) continue;
      const word = BEFORE.has(status)
        ? await system.call("promotion.decision", { candidate_id })
        : null;
      const isBeforeTheGate = BEFORE.has(status) && word?.decision !== "accept";
      return { candidate_id, sha256, isBeforeTheGate };
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  return null;
}

/** In these the gate may have said its word or not. Once it has accepted a change, the kit does not check it again. */
const BEFORE: ReadonlySet<string> = new Set(["staged", "evaluating"]);
const OPEN: ReadonlySet<string> = new Set([
  ...BEFORE,
  ...["shadow", "canary", "awaiting_approval", "approved"],
]);

/** The name that the change of a version has at the gate. */
const candidateOf = ({ manifest }: StoredVersion): string => `cand-${keyOf(manifest)}`;

const keyOf = ({ artifact_id, sha256 }: StoredVersion["manifest"]): string =>
  digestOf(`${artifact_id} ${sha256}`);

const digestOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);
