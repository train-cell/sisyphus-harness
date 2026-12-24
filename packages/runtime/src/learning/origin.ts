/**
 * Says what a run came from. A test, a trial, an evaluation or a job of the harness teaches nothing (H10), and neither do words that the
 * harness has written itself.
 *
 * A follow-up is joined to the run before it by their conversation. A run *below* another one is a part of its task: a helper, or the run
 * that took over when it had failed (decision D32).
 */
import type { KernelClient, RunSummary } from "@harness/protocol";
import type { Run } from "../kernel/run-store.ts";

/** The origin that a run was submitted with, for example `user` or `eval_run`. Null when nobody knows it. */
export type OriginOf = (runId: string) => Promise<string | null>;

/** Surfaces on which no person writes. */
const WITHOUT_PERSON: ReadonlySet<string> = new Set(["eval", "cron"]);
/** A longer chain of runs is no task, and a longer chain of sessions no conversation. */
const MAX_ABOVE = 64;
/** The most runs of a conversation that the kernel lists. */
const MOST_RUNS = 500;

type Forked = { readonly surface: string; readonly parent_session_id: string | null };

/** What the runs of a conversation came from. It remembers what it has looked up, so it is made anew for each look. */
export class Lineage {
  readonly #system: KernelClient;
  readonly #originOf: OriginOf;
  readonly #lists = new Map<string, Promise<readonly RunSummary[]>>();
  readonly #sessions = new Map<string, Promise<boolean>>();

  constructor(system: KernelClient, originOf: OriginOf) {
    this.#system = system;
    this.#originOf = originOf;
  }

  /**
   * True only when the run and everything that it came from is of a person, and so is the session. What is not known is not
   * of a person: then something is not learned, which is the smaller harm.
   */
  async isOfPerson(run: Run): Promise<boolean> {
    const task = await this.#task(run);
    if (task.length > MAX_ABOVE) return false;
    for (const { run_id, session_id } of task) {
      if ((await this.#originOf(run_id)) !== "user") return false;
      const isOf = this.#sessions.get(session_id) ?? this.#isTalkOfPerson(session_id);
      this.#sessions.set(session_id, isOf);
      if (!(await isOf)) return false;
    }
    return true;
  }

  /** Whether the goal of the run is what a person asked for. The harness writes the goals of its helpers. */
  async hasOwnGoal(run: Run): Promise<boolean> {
    return (await this.#task(run)).at(-1)?.contract.goal === run.contract.goal;
  }

  /** What was asked for before the task of this run, or null when it is the first one of its conversation. */
  async goalBefore(run: Run): Promise<string | null> {
    const first = (await this.#task(run)).at(-1) ?? run;
    const runs = await this.#runsOf(first.session_id);
    const at = runs.findIndex(({ run_id }) => run_id === first.run_id);
    const earlier = runs.slice(at + 1).find(({ parent_run_id }) => parent_run_id === null);
    if (at < 0 || earlier === undefined) return null;
    return (await this.#system.call("run.get", { run_id: earlier.run_id })).contract.goal;
  }

  /** The run, the one above it and so on. The last one began the task. */
  async #task(run: Run): Promise<readonly Run[]> {
    const line = [run];
    for (let next = run.parent_run_id; next !== undefined && line.length <= MAX_ABOVE; ) {
      const above: Run = await this.#system.call("run.get", { run_id: next });
      line.push(above);
      next = above.parent_run_id;
    }
    return line;
  }

  /** Asks about the whole conversation, and about those that it was forked from: their words are in it too. */
  async #isTalkOfPerson(session_id: string): Promise<boolean> {
    let next: string | null = session_id;
    for (let steps = 0; next !== null; steps += 1) {
      const runs = await this.#runsOf(next);
      // Nobody sees what came before the first one of a full list.
      if (steps > MAX_ABOVE || runs.length >= MOST_RUNS) return false;
      if (runs.some(({ origin_id }) => origin_id !== "user")) return false;
      const session: Forked = await this.#system.call("ledger.session_get", { session_id: next });
      if (WITHOUT_PERSON.has(session.surface)) return false;
      next = session.parent_session_id;
    }
    return true;
  }

  /** The newest first. */
  #runsOf(session_id: string): Promise<readonly RunSummary[]> {
    const listed = async () =>
      (await this.#system.call("run.list", { session_id, limit: MOST_RUNS })).runs;
    const known = this.#lists.get(session_id) ?? listed();
    this.#lists.set(session_id, known);
    return known;
  }
}
