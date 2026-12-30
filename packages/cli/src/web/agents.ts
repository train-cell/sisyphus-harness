/**
 * The agents of a run for its page: the list of `/helpers`, with what each has cost. The page looks again and again while the run works, so what was read
 * of an agent is kept, and the next look reads only the events that are new.
 */
import type { RunAgent, RunAgents } from "@harness/bff";
import { questionIn } from "@harness/orchestrator";
import type { ContractTypes, KernelClient, RunSummary } from "@harness/protocol";
import { agentsOf, eventsOf } from "../runs.ts";

type RunEvent = ContractTypes["RunEvent"];

/** More agents than so many are counted and not shown. */
const MOST_AGENTS = 50;
/** So many of the last events say what an agent does now. */
const NEWEST = 60;
/** So long the words of one agent may be in the list. Its own page has all of them. */
const MOST_ASKED = 500;
/** Agents whose cost is kept in mind. The oldest one goes first. */
const MOST_KEPT = 500;

interface Read {
  last: number;
  cost: number;
  isKnown: boolean;
  /** At least one request had no price, because its model is on this computer. */
  isUnpriced: boolean;
  newest: RunEvent[];
}

export class AgentsOfRuns {
  readonly #read = new Map<string, Read>();

  async of(system: Pick<KernelClient, "call">, run_id: string): Promise<RunAgents> {
    const all = await agentsOf(system, run_id);
    const shown = all.slice(0, MOST_AGENTS);
    return {
      agents: await Promise.all(shown.map((one) => this.#agent(system, one))),
      more: all.length - shown.length,
    };
  }

  async #agent(system: Pick<KernelClient, "call">, one: RunSummary): Promise<RunAgent> {
    const { run_id, is_lost } = one;
    const { contract, state, state_reason, receipt, created_at, last_seq } = await system.call(
      "run.get",
      { run_id },
    );
    const about = {
      ...{ run_id, state, is_lost, created_at },
      asked: (questionIn(contract.goal) ?? contract.goal).slice(0, MOST_ASKED).toWellFormed(),
      state_reason: state_reason ?? null,
    };
    if (receipt !== undefined) {
      this.#read.delete(run_id);
      const { cost_usd, cost_source } = receipt.usage;
      const isUnpriced = cost_source === "local_unpriced";
      return {
        ...{ ...about, finished_at: receipt.finished_utc, newest: [] },
        ...{ cost_usd: isUnpriced ? null : cost_usd, is_unpriced: isUnpriced },
      };
    }
    const { cost, isKnown, isUnpriced, newest } = await this.#goesOn(system, run_id, last_seq);
    return {
      ...{ ...about, finished_at: null, newest },
      ...{ cost_usd: isKnown && !(isUnpriced && cost === 0) ? cost : null },
      is_unpriced: isUnpriced && cost === 0,
    };
  }

  /** Reads what is new of one that works. */
  async #goesOn(system: Pick<KernelClient, "call">, run_id: string, last: number): Promise<Read> {
    const before = this.#read.get(run_id);
    const now: Read =
      before === undefined
        ? { last: 0, cost: 0, isKnown: true, isUnpriced: false, newest: [] }
        : { ...before, newest: [...before.newest] };
    for await (const event of eventsOf(system, run_id, last, now.last)) {
      now.last = event.run_seq;
      counts(now, event);
      keeps(now.newest, event);
    }
    now.newest = now.newest.slice(-NEWEST);
    this.#read.delete(run_id);
    this.#read.set(run_id, now);
    const [oldest] = this.#read.keys();
    if (this.#read.size > MOST_KEPT && oldest !== undefined) this.#read.delete(oldest);
    return now;
  }
}

/** What a request has cost stands beside its answer, beside the news that it goes out once more, and beside the end of a question of the program itself. */
function counts(now: Read, { event_type, payload }: RunEvent): void {
  const { phase, use } = payload as { phase?: unknown; use?: { cost?: unknown; usage?: unknown } };
  const isOne = phase === "answer" || phase === "retry" || phase === "aside";
  if (event_type !== "status" || !isOne || !use) return;
  const { cost_usd, cost_source } = (use.usage ?? {}) as {
    cost_usd?: unknown;
    cost_source?: unknown;
  };
  now.cost += Number(use.cost) || 0;
  if (cost_source === "local_unpriced") now.isUnpriced = true;
  else if (typeof cost_usd !== "number") now.isKnown = false;
}

/** The words of a model come in pieces, and a secret can be cut between two of them. So none of the words is here, and that it writes says one event. */
function keeps(newest: RunEvent[], event: RunEvent): void {
  if (event.event_type !== "token_delta") {
    newest.push(event);
    return;
  }
  if (newest.at(-1)?.event_type === "token_delta") newest.pop();
  newest.push({ ...event, payload: { ...event.payload, text: "" } });
}
