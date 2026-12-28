/** One budget for all tasks of a batch: what the ones before have used is gone, and what the running ones may use is taken. */
import type { KernelClient } from "@harness/protocol";
import { codeOf } from "../cause.ts";
import { runsOfTask } from "../runs.ts";
import type { Caps } from "./budget.ts";
import { useOfTask } from "./task-use.ts";

export interface Used {
  readonly max_tokens: number;
  readonly max_turns: number;
  /** Null: nobody can say what it cost, because the model has no price. */
  readonly max_cost_usd: number | null;
}
const NAMES = ["max_tokens", "max_turns", "max_cost_usd"] as const;

/** Dollars are counted in steps of a hundredth of a cent, as `--max-cost` takes them. */
const CENTS = 10_000;

/**
 * What one more task may use, or null when nothing is left. `free` tasks begin now, so the rest is divided among them. The time is not
 * divided: it passes for all of them at once.
 */
export function shareOf(
  whole: Caps,
  gone: { readonly used: readonly Used[]; readonly held: readonly Caps[]; readonly ms: number },
  free: number,
): Caps | null {
  const rest: { -readonly [K in keyof Caps]: Caps[K] } = { ...whole };
  for (const name of NAMES) {
    const limit = whole[name];
    if (limit === undefined || limit === null) continue;
    const used = sum(gone.used.map((one) => one[name] ?? limit));
    const left = (limit - used - sum(gone.held.map((one) => one[name] ?? 0))) / free;
    if (name === "max_cost_usd") {
      // A model without a price goes on when there is no money left, as it does when another model takes a task over.
      const isKnown = gone.used.every((one) => one[name] !== null);
      if (left <= 0 && used > 0 && isKnown) return null;
      rest[name] = Math.max(0, Math.floor(left * CENTS) / CENTS);
    } else {
      if (left < 1) return null;
      rest[name] = Math.floor(left);
    }
  }
  if (whole.max_wall_ms !== undefined && whole.max_wall_ms !== null) {
    const left = Math.floor(whole.max_wall_ms - gone.ms);
    if (left < 1_000) return null;
    rest.max_wall_ms = left;
  }
  return rest;
}

const sum = (all: readonly number[]): number => all.reduce((one, two) => one + two, 0);

/**
 * What a task has used, by the budget of the kernel: a request without an answer counts with the most that it can have used. Null when the
 * kernel has never heard of the run, because the program ended before.
 */
export async function usedBy(
  system: Pick<KernelClient, "call">,
  run_id: string,
): Promise<Used | null> {
  try {
    const { contract } = await system.call("run.get", { run_id });
    // The kernel counts for a run what stands below it, up to the next run with a decision of its own: the one that has taken it over.
    const runs = await runsOfTask(system, run_id);
    const charged = await Promise.all(
      runs.map(async (run) => {
        const { items } = await system.call("route.list", { run_id: run.run_id, limit: 1 });
        return items[0]?.charged;
      }),
    );
    const known = charged.filter((one) => one !== undefined);
    const costs = known.map(({ cost_usd_at_most }) => cost_usd_at_most);
    const { turns } = await useOfTask(system, run_id);
    return {
      max_tokens: sum(known.map(({ tokens }) => tokens)),
      max_turns: turns ?? contract.caps.max_turns ?? 0,
      max_cost_usd: costs.includes(null) ? null : sum(costs.map((cost) => cost ?? 0)),
    };
  } catch (error) {
    if (codeOf(error) === "ERR_NOT_FOUND") return null;
    throw error;
  }
}
