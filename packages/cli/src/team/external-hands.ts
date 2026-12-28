/**
 * Begins a run for a part that the person has given to a program of somebody else, and works on it to its end (plan §8.6). The run lies below
 * the one that leads the task, as those of our own agents do, so the kernel holds it inside of the rights and the limits of that one. It may
 * do one thing: start commands.
 */

import { systemNode } from "@harness/hooks";
import {
  commandsOf,
  type Ended,
  type Errand,
  type ExternalName,
  type Hands,
  type Listening,
  ORCHESTRATION_FLAGS,
  type Ready,
  type Refused,
  type Worked,
  workerOf,
  workOutside,
} from "@harness/orchestrator";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import {
  Cancelled,
  KernelRunStore,
  type NewEvent,
  type RunGrant,
  type TaskContract,
} from "@harness/runtime";
import { KernelTools } from "@harness/tools";
import { codeOf, messageOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import { evidenceText } from "../show/external.ts";
import { WRITE_TAKEN } from "../work/again.ts";
import { RunApprover } from "../work/approver.ts";
import { Opened } from "../work/assemble.ts";
import { CommandChecks, checksFor } from "../work/checks.ts";
import { contractOf } from "../work/contract.ts";
import { flagsFor } from "../work/flags.ts";
import { projectAt } from "../work/project.ts";
import { usedIn } from "../work/used.ts";
import { fileAt, readyIn } from "./external-ready.ts";
import type { HelperGuard } from "./guard.ts";
import { type Around, endedOf, LEAD_STOPPED, notDone, submitBelow, takeBack } from "./hands.ts";
import type { SharedSitting } from "./sitting.ts";

type Run = ContractTypes["Run"];

export interface ExternalHandsOptions {
  readonly around: Pick<Around, "appHome" | "note" | "allOff" | "folder"> & {
    readonly asking: Omit<Around["asking"], "sitting"> & { readonly sitting: SharedSitting | null };
  };
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly system: KernelClient;
  readonly lead: Run;
  /** Of the model that does the rest of the task. Its row of the flag counts. */
  readonly modelId: string;
  /** Nobody works longer than this. Null without a limit. */
  readonly until: number | null;
  readonly guard: Pick<HelperGuard, "start" | "stop">;
  /** Our own hands. They say how a run has ended that ended in another program. */
  readonly own: Pick<Hands, "goOn">;
  /** Tells whoever follows the task. */
  readonly tell: (event: NewEvent) => Promise<unknown>;
}

const SHORTEST_MS = 1_000;

export class ExternalHands implements Pick<Hands, "work" | "goOn"> {
  readonly #options: ExternalHandsOptions;
  /** By the title of the part: why nobody asks this worker for it again. */
  readonly #hopeless = new Map<string, string>();
  #unanswered = 0;
  #started = 0;

  constructor(options: ExternalHandsOptions) {
    this.#options = options;
  }

  /** Questions about its starts that nobody has answered. */
  get unanswered(): number {
    return this.#unanswered;
  }

  get flagsFired(): Readonly<Record<string, number>> {
    return this.#started === 0 ? {} : { [ORCHESTRATION_FLAGS.external.flag_id]: this.#started };
  }

  async work(given: Errand, listening: Listening, signal: AbortSignal): Promise<Ended> {
    const { guard, system, lead } = this.#options;
    const name = nameIn(given);
    const known = this.#hopeless.get(given.title);
    if (known !== undefined) return notDone(known);
    const errand = await guard.start(given, signal);
    if ("refusal" in errand) return notDone(`an agent was refused: ${errand.refusal}`);
    const contract = await this.#contractOf(errand, name);
    let grant: RunGrant;
    try {
      grant = await submitBelow(system, lead.run_id, contract, signal);
    } catch (error) {
      // The last command of another agent still works there, and whoever leads the task finds another way.
      if (codeOf(error) !== WRITE_TAKEN) throw error;
      return notDone(messageOf(error));
    }
    return this.#toEnd(grant, errand, name, listening, signal);
  }

  async goOn(errand: Errand, listening: Listening, signal: AbortSignal): Promise<Ended | null> {
    const { system, own, around } = this.#options;
    const run = await system.call("run.get", { run_id: errand.run_id }).catch((error: unknown) => {
      if (codeOf(error) === "ERR_NOT_FOUND") return null;
      throw error;
    });
    // How a run has ended stands in its record, whoever has worked on it.
    if (run === null || run.receipt !== undefined) return own.goOn(errand, listening, signal);
    const grant = await takeBack(system, run, around.note, signal);
    return this.#toEnd(grant, errand, nameIn(errand), listening, signal);
  }

  async #contractOf(
    { run_id, goal, scope, done, folder }: Errand,
    name: ExternalName,
  ): Promise<TaskContract> {
    const { system, lead, env, until } = this.#options;
    const { mode, caps, tool_classes, deadline_utc, project: above } = lead.contract;
    const found = await projectAt(folder, env);
    // It is the same project, wherever the copy lies.
    const { project_id, display_name } = above;
    const project = { ...found, ref: { ...found.ref, project_id, display_name } };
    const { provider } = workerOf(name);
    const { session_id } = await system.call("ledger.session_create", {
      ...{ surface: "tui", mode, model_profile: `${provider}/${name}`, project_id },
      ...{ repo_root: above.root, worktree_path: folder, git_branch: found.branch },
    });
    const own = mode === "sandbox_eval" ? "worktree" : mode;
    const contract = contractOf({
      ...{ runId: run_id, sessionId: session_id, project, goal, mode: own, scope },
      checks: checksFor(own, done, null),
      privacy: { local_only: false, allowed_providers: [provider] },
      caps: {
        ...caps,
        ...(until === null ? {} : { max_wall_ms: Math.max(SHORTEST_MS, until - Date.now()) }),
      },
    });
    return {
      ...{ ...contract, mode },
      tool_classes: tool_classes.filter((one) => one === "shell"),
      ...(deadline_utc === undefined ? {} : { deadline_utc }),
    };
  }

  async #toEnd(
    grant: RunGrant,
    errand: Errand,
    name: ExternalName,
    listening: Listening,
    signal: AbortSignal,
  ): Promise<Ended> {
    const { session_id, lease_epoch } = grant.run;
    await listening.began({ lease_epoch, session_id });
    // It fills no cache that the others could use, so nobody waits for it.
    listening.answered();
    const worked = await this.#oneRun(grant, errand, name, signal);
    const { receipt, answer, why, again, hasBegun, evidence } = worked;
    if (hasBegun) this.#started += 1;
    if (evidence !== null) this.#options.around.note(`${errand.title}: ${evidenceText(evidence)}`);
    if (why !== null && !again) this.#hopeless.set(errand.title, why);
    const ended = endedOf(receipt, answer, session_id);
    const told = why === null || ended.outcome === "done" ? ended : { ...ended, why };
    await this.#options.guard.stop(errand, told, signal);
    return told;
  }

  async #oneRun(
    grant: RunGrant,
    { title }: Errand,
    name: ExternalName,
    signal: AbortSignal,
  ): Promise<Worked> {
    const { around, system, lead, tell } = this.#options;
    const { appHome, asking, note } = around;
    const { run } = grant;
    const { contract } = run;
    const close = (thing: { close(): unknown }) => thing.close();
    const opened = new Opened();
    const stop = new AbortController();
    const cancel = () => stop.abort(new Cancelled(LEAD_STOPPED));
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const store = opened.add(await KernelRunStore.connect({ appHome, grant }), close);
      // The other program has parts of its own. That it was asked is a use of the run above.
      store.tellsUse(() => usedIn({ modelId: name, fired: {} }));
      const kernel = opened.add(await KernelTools.connect({ appHome, run }), close);
      const approver = new RunApprover({
        ...{ ...asking, system, run, sitting: asking.sitting?.of(title) ?? null },
        note: (text) => note(`${title}: ${text}`),
        async tell(event) {
          await store.append(event);
          const payload = { ...event.payload, asked_by: title, below: run.run_id };
          await tell({ ...event, payload });
        },
      });
      const checks = new CommandChecks({
        ...{ contract, kernel, approver, triage: null },
        ...(around.folder === undefined ? {} : { folder: around.folder.gate }),
        // Only a check that need not pass asks this, and a part has none.
        hasChanged: async () => true,
        // The end condition of the person is for the whole task. A part has only commands.
        goal: null,
      });
      const worked = await workOutside({
        ...{ contract, store, kernel, approver, checks, worker: workerOf(name) },
        ready: () => this.#ready(name),
        commands: commandsOf(lead.contract.acceptance_checks),
        signal: stop.signal,
      });
      this.#unanswered += approver.unanswered;
      return worked;
    } finally {
      signal.removeEventListener("abort", cancel);
      await opened.close();
    }
  }

  /** The owner can switch it off while a task works. */
  async #ready(name: ExternalName): Promise<Ready | Refused> {
    const { around, system, modelId } = this.#options;
    const { appHome } = around;
    try {
      const rows = await flagsFor(system, around);
      const { program, minutes } = await readyIn({ appHome, rows, modelId }, name);
      return {
        program,
        file: await fileAt(program),
        node: nodeHere(),
        mostMs: Math.max(SHORTEST_MS, Math.round(minutes * 60_000)),
      };
    } catch (error) {
      if (error instanceof UsageError) return { refused: error.message };
      throw error;
    }
  }
}

function nameIn({ by, title }: Errand): ExternalName {
  if (by === undefined) throw new TypeError(`${title} is a part for our own agents`);
  return by;
}

function nodeHere(): string | null {
  try {
    return systemNode();
  } catch {
    return null; // intentionally ignored: the command then takes the Node that the sandbox finds by its name
  }
}
