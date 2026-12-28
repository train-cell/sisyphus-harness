/**
 * Says what a run came from. A test, a trial, an evaluation or a job of the harness teaches nothing (H10), and neither do words that the
 * harness has written itself.
 *
 * A follow-up is joined to the run before it by their conversation. A run *below* another one is a part of its task: a helper, or the run
 * that took over when it had failed (decision D32).
 *
 * The same rule stands in `crates/harness-ledger/src/observe/lineage.rs`, and one test holds both against the same record.
 */
import type { KernelClient, RunSummary } from "@harness/protocol";
import { asksNoModel } from "../interaction/command-run.ts";
import type { Run } from "../kernel/run-store.ts";

/** The origin that a run was submitted with, for example `user` or `eval_run`. Null when nobody knows it. */
export type OriginOf = (runId: string) => Promise<string | null>;

/** Surfaces on which no person writes. */
const WITHOUT_PERSON: ReadonlySet<string> = new Set(["eval", "cron"]);
/** A longer chain of runs is no task, and a longer chain of sessions no conversation. */
const MAX_ABOVE = 64;
/** The most runs of a conversation that the kernel lists. */
const MOST_RUNS = 500;

/** `unseen`: nothing speaks against it, and the kernel does not list everything that would have to be looked at. */
export type Whose = "person" | "other" | "unseen";

type Forked = { readonly surface: string; readonly parent_session_id: string | null };

/** What the runs of a conversation came from. It remembers what it has looked up, so it is made anew for each look. */
export class Lineage {
  readonly #system: KernelClient;
  readonly #originOf: OriginOf;
  readonly #lists = new Map<string, Promise<readonly RunSummary[]>>();
  readonly #sessions = new Map<string, Promise<Whose>>();

  constructor(system: KernelClient, originOf: OriginOf) {
    this.#system = system;
    this.#originOf = originOf;
  }

  /**
   * Of a person only when the run and everything that it came from is, and so is the session. What is not known is not of a person:
   * then something is not learned, which is the smaller harm.
   */
  async whose(run: Run): Promise<Whose> {
    const task = await this.#task(run);
    if (task.length > MAX_ABOVE) return "other";
    let found: Whose = "person";
    for (const { run_id, session_id } of task) {
      if ((await this.#originOf(run_id)) !== "user") return "other";
      const talk = this.#sessions.get(session_id) ?? this.#whoseTalk(session_id);
      this.#sessions.set(session_id, talk);
      const whose = await talk;
      if (whose === "other") return "other";
      if (whose === "unseen") found = "unseen";
    }
    return found;
  }

  /** Whether the goal of the run is what a person asked for. The harness writes the goals of its helpers. */
  async hasOwnGoal(run: Run): Promise<boolean> {
    return (await this.#task(run)).at(-1)?.contract.goal === run.contract.goal;
  }

  /** What was asked for before the task of this run, or null when it is the first one of its conversation. A rewind and a command of the person ask for nothing. */
  async goalBefore(run: Run): Promise<string | null> {
    const first = (await this.#task(run)).at(-1) ?? run;
    const runs = await this.#runsOf(first.session_id);
    const at = runs.findIndex(({ run_id }) => run_id === first.run_id);
    if (at < 0) return null;
    for (const { run_id, parent_run_id } of runs.slice(at + 1)) {
      if (parent_run_id !== null) continue;
      const { contract } = await this.#system.call("run.get", { run_id });
      if (!asksNoModel(contract)) return contract.goal;
    }
    return null;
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

  /**
   * Asks about the whole conversation, about those that it was forked from, and about those of the runs above its own: whoever writes next
   * to the helper of a trial writes into a trial.
   */
  async #whoseTalk(session_id: string): Promise<Whose> {
    const talks = new Set([session_id]);
    let found: Whose = "person";
    // What is added here is visited too.
    for (const talk of talks) {
      const runs = await this.#runsOf(talk);
      if (talks.size > MAX_ABOVE || runs.some(({ origin_id }) => origin_id !== "user"))
        return "other";
      // Nobody sees what came before the first one of a full list.
      if (runs.length >= MOST_RUNS) found = "unseen";
      const session: Forked = await this.#system.call("ledger.session_get", { session_id: talk });
      if (WITHOUT_PERSON.has(session.surface)) return "other";
      if (session.parent_session_id !== null) talks.add(session.parent_session_id);
      const here = new Set(runs.map(({ run_id }) => run_id));
      for (const { parent_run_id } of runs) {
        if (parent_run_id === null || here.has(parent_run_id)) continue;
        talks.add((await this.#system.call("run.get", { run_id: parent_run_id })).session_id);
      }
    }
    return found;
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
