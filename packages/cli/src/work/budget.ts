/** How much a run may use. A word for the usual sizes, and a number for each limit (plan §8.5, H12). */
import type { ContractTypes } from "@harness/protocol";
import { EFFORTS, PREFERENCES } from "@harness/router";
import { type Given, numberOf, textOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";

export type Caps = ContractTypes["BudgetCaps"];

const MINUTE = 60_000;

/** The money counts only for a model with a price. */
export const BUDGETS = {
  small: { max_tokens: 200_000, max_turns: 20, max_wall_ms: 10 * MINUTE, max_cost_usd: 0.25 },
  balanced: { max_tokens: 1_000_000, max_turns: 60, max_wall_ms: 45 * MINUTE, max_cost_usd: 1 },
  large: { max_tokens: 5_000_000, max_turns: 200, max_wall_ms: 240 * MINUTE, max_cost_usd: 5 },
} as const satisfies Record<string, Caps>;

export const BUDGET_OPTIONS = {
  budget: { type: "string" },
  "max-tokens": { type: "string" },
  "max-turns": { type: "string" },
  "max-minutes": { type: "string" },
  "max-cost": { type: "string" },
} as const;

export const BUDGET_HELP = `  --budget SIZE     small, balanced or large (what the preference says: ${sizesByPreference()})
  --max-tokens N, --max-turns N, --max-minutes N, --max-cost USD   one limit by itself`;

/** `usual` is the size when the person has not said one. */
export function capsOf(given: Given, usual: keyof typeof BUDGETS = "balanced"): Caps {
  const size = textOf(given, "budget") ?? usual;
  if (!Object.hasOwn(BUDGETS, size))
    throw new UsageError(`--budget is ${Object.keys(BUDGETS).join(", ")}, not "${size}"`);
  const caps: { -readonly [K in keyof Caps]: Caps[K] } = {
    ...BUDGETS[size as keyof typeof BUDGETS],
  };
  const [tokens, turns, minutes] = ["max-tokens", "max-turns", "max-minutes"].map((name) =>
    positive(given, name),
  );
  if (tokens !== undefined) caps.max_tokens = tokens;
  if (turns !== undefined) caps.max_turns = turns;
  if (minutes !== undefined) caps.max_wall_ms = minutes * MINUTE;
  const cost = dollarsIn(given);
  if (cost !== undefined) caps.max_cost_usd = cost;
  return caps;
}

function sizesByPreference(): string {
  return PREFERENCES.map((name) => `${EFFORTS[name].budget} for ${name}`).join(", ");
}

/** The most minutes a run can be given: the limit of the contract, 30 days. */
const MOST_TIMEOUT_MINUTES = 43_200;

/**
 * What `run --timeout MINUTES` gives the run as its time, in milliseconds. Undefined when no timeout was asked for. It is one time limit
 * with `--max-minutes`, so both together are refused.
 */
export function timeoutIn(given: Given): number | undefined {
  const minutes = numberOf(given, "timeout");
  if (minutes === undefined) return undefined;
  if (minutes === 0) throw new UsageError("--timeout has to be more than 0");
  if (minutes > MOST_TIMEOUT_MINUTES)
    throw new UsageError(`--timeout is at most ${MOST_TIMEOUT_MINUTES} minutes`);
  if (given.options["max-minutes"] !== undefined)
    throw new UsageError("--timeout goes neither with --max-minutes: name one time limit");
  return minutes * MINUTE;
}

/** The caps of a run with the time that `--timeout` gave it, if any. */
export function withTimeLimit(caps: Caps, timeoutMs: number | undefined): Caps {
  return timeoutMs === undefined ? caps : { ...caps, max_wall_ms: timeoutMs };
}

/** What `--max-cost` allows. */
export function dollarsIn(given: Given): number | undefined {
  const cost = textOf(given, "max-cost");
  if (cost !== undefined && !/^\d{1,5}(?:\.\d{1,4})?$/.test(cost))
    throw new UsageError(`--max-cost takes dollars like 0.50, not "${cost}"`);
  return cost === undefined ? undefined : Number(cost);
}

function positive(given: Given, name: string): number | undefined {
  const value = numberOf(given, name);
  if (value === 0) throw new UsageError(`--${name} has to be more than 0`);
  return value;
}
