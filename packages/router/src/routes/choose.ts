/**
 * Picks a route (plan §8.2, H8). First everything falls away that may not do the work. Then the table of rules says how good a route has to
 * be, and of the ones that have proven it the preference takes the cheapest, the fastest or the surest. Without proof the model that the
 * person uses anyway stays. No model is asked.
 */
import type { ContractTypes } from "@harness/protocol";
import { type Refusal, refusalsOf } from "./eligible.ts";
import { type OutcomeRow, recordOf, type TrackRecord } from "./outcomes.ts";
import {
  type Errand,
  nameOf,
  optionOf,
  type Preference,
  type Route,
  type RouteOption,
  type UsageEstimate,
} from "./route.ts";
import { type RouterRule, type RouterRules, ruleFor } from "./rules.ts";

export type Basis = "named" | "only_one" | "proven" | "usual" | "first_allowed";

export interface Refused {
  readonly route: Route;
  readonly refusals: readonly Refusal[];
}

export interface Candidate {
  readonly route: Route;
  readonly option: RouteOption;
  readonly record: TrackRecord | null;
}

export interface RouteChoice {
  readonly errand: Errand;
  readonly rule: RouterRule;
  readonly selected: Candidate;
  readonly basis: Basis;
  readonly reason: string;
  /** Every route that may do it, the selected one with them, in the order of the owner. */
  readonly eligible: readonly Candidate[];
  readonly refused: readonly Refused[];
}

export interface NoRoute {
  readonly selected: null;
  readonly reason: string;
  readonly refused: readonly Refused[];
}

export interface RouterInput {
  /** In the order of the owner, from the smallest to the strongest. */
  readonly routes: readonly Route[];
  /** The model that the person uses when nobody chooses. */
  readonly usual: string;
  readonly rules: RouterRules;
  readonly outcomes: readonly OutcomeRow[];
  /** What stands behind the counts of a route now. */
  readonly policyOf: (route: Route) => string;
}

export function chooseRoute(errand: Errand, input: RouterInput): RouteChoice | NoRoute {
  const { routes, rules, outcomes, usual, policyOf } = input;
  const judged = routes.map((route) => ({ route, refusals: refusalsOf(route, errand) }));
  const refused = judged.filter(({ refusals }) => refusals.length > 0);
  const eligible = judged
    .filter(({ refusals }) => refusals.length === 0)
    .map(({ route }): Candidate => {
      const record = recordOf(route, policyOf(route), errand, outcomes, rules.min_tries);
      return { route, record, option: optionOf(route, errand) };
    });
  const [first] = eligible;
  if (first === undefined) return { selected: null, refused, reason: whyNone(refused) };
  const rule = ruleFor(errand, rules);
  const known = eligible.find(({ route }) => route.routeId === usual);
  const take = (selected: Candidate, basis: Basis, why: string): RouteChoice => ({
    ...{ errand, rule, selected, basis, eligible, refused },
    reason: `${nameOf(selected.route)}: ${why}`.slice(0, MOST_REASON),
  });
  const { named, preference } = errand;
  if (named.routeId !== undefined) return take(first, "named", "you have named it");
  if (eligible.length === 1)
    return take(first, "only_one", "no other model that you allow may do this work now");
  const percent = `${Math.round(rule.floor * 100)} %`;
  const proven = eligible.filter(({ record }) => record !== null && record.bound >= rule.floor);
  const best = [...proven].sort(BY[preference](usual))[0];
  if (best !== undefined) return take(best, "proven", whyProven(best, rule, percent, preference));
  const lack = `no model has proven yet that it finishes ${percent} of such tasks (rule ${rule.id})`;
  if (known !== undefined) return take(known, "usual", `it is the one that you use, and ${lack}`);
  // The usual one may not do it. What stays on this computer comes first then, because it costs nothing and tells nobody.
  const nearest = eligible.find(({ route }) => route.isLocal) ?? first;
  return take(
    nearest,
    "first_allowed",
    `the model that you use may not do this work now, and ${lack}`,
  );
}

const MOST_REASON = 1_000;
const LAST = Number.POSITIVE_INFINITY;

type Order = (one: Candidate, other: Candidate) => number;

/** What is unknown never wins against what is known. */
const by =
  (value: (one: Candidate) => number): Order =>
  (one, other) => {
    const [a, b] = [value(one), value(other)];
    return a === b ? 0 : a - b;
  };

const usd = by(({ record }) => record?.usdPerSuccess ?? LAST);
const ms = by(({ record }) => record?.msPerSuccess ?? LAST);
const sure = by(({ record }) => -(record?.bound ?? 0));

/** The first difference decides. When all is equal the usual one stays, and then the order of the owner. */
const inOrder =
  (orders: readonly Order[]) =>
  (usual: string): Order =>
  (one, other) => {
    for (const order of [...orders, by(({ route }) => (route.routeId === usual ? 0 : 1))]) {
      const difference = order(one, other);
      if (difference !== 0) return difference;
    }
    return 0;
  };

const BY: Readonly<Record<Preference, (usual: string) => Order>> = {
  economy: inOrder([usd, ms]),
  balanced: inOrder([ms, usd]),
  thorough: inOrder([sure, usd]),
};

const WORDS: Readonly<Record<Preference, string>> = {
  economy: "costs least for a finished one",
  balanced: "finishes one soonest",
  thorough: "is the surest",
};

const LIKE = {
  same: "tasks of this kind, language and sort of project",
  same_language: "tasks of this kind and language",
  same_class: "tasks of this kind",
} as const;

function whyProven(
  { record }: Candidate,
  rule: RouterRule,
  percent: string,
  preference: Preference,
): string {
  if (record === null) throw new TypeError("a proven route has a record");
  const { tries, verified, bound, like } = record;
  return (
    `it finished ${verified} of ${tries} ${LIKE[like]}, which proves at least ${Math.floor(bound * 100)} %. ` +
    `${percent} are asked for, because ${rule.why} (rule ${rule.id}). Of the models that reach it, it ${WORDS[preference]}`
  );
}

function whyNone(refused: readonly Refused[]): string {
  if (refused.length === 0) return "no model is set up";
  const lines = refused.map(
    ({ route, refusals }) => `${nameOf(route)}: ${refusals.map(({ text }) => text).join("; ")}`,
  );
  return `no model may do this work. ${lines.join(". ")}`.slice(0, MOST_REASON);
}

export interface Place {
  readonly runId: string;
  readonly step: number;
  readonly policy: string;
  readonly shadow?: string;
  readonly fallback?: string;
}

/** The decision as the kernel keeps it. `explain` reads it from there and never works it out again. */
export function decisionOf(choice: RouteChoice, place: Place): ContractTypes["RouteDecision"] {
  const { errand, rule, selected, eligible, refused, reason } = choice;
  const estimate: UsageEstimate | undefined = selected.option.estimate;
  return {
    run_id: place.runId,
    step: place.step,
    task_class: errand.taskClass,
    language: errand.language,
    project_type: errand.projectType,
    preference: errand.preference,
    rule: rule.id,
    policy: place.policy,
    eligible: eligible.map(({ option }) => option),
    refused: refused.map(({ route, refusals }) => ({
      route_id: route.routeId,
      name: nameOf(route).slice(0, 512),
      reasons: refusals.map(({ text }) => text.slice(0, 300)),
    })),
    selected: selected.route.routeId,
    reason,
    ...(place.fallback === undefined ? {} : { fallback_trigger: place.fallback }),
    ...(place.shadow === undefined ? {} : { shadow_choice: place.shadow }),
    ...(estimate === undefined ? {} : { estimate }),
  };
}
