/**
 * Picks a route (plan §8.2, H8). First everything falls away that may not do the work. Then the table of rules says how good a route has to
 * be, and of the ones that have proven it the preference takes the cheapest, the fastest or the surest. Without proof the model that the
 * person uses anyway stays. No model is asked.
 *
 * A model of this computer that does not answer is no reason to send the work to another one (plan H8). So the choice is made as if it
 * answered. When it wins, only the other models of this computer may take its place.
 */
import type { ContractTypes } from "@harness/protocol";
import { isAwayLocal, type Refusal, refusalsOf } from "./eligible.ts";
import { bestRecordOf, type OutcomeRow, recordOf, type TrackRecord } from "./outcomes.ts";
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

export type Basis = "named" | "stays" | "only_one" | "proven" | "usual" | "first_allowed";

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
  /** The model that the person uses when nobody chooses, or the one with which the conversation began. */
  readonly usual: string;
  /** The work goes on with a conversation. Another model would have to read all of it anew. */
  readonly goesOn?: boolean;
  readonly rules: RouterRules;
  readonly outcomes: readonly OutcomeRow[];
  /** What stands behind the counts of a route now. */
  readonly policyOf: (route: Route) => string;
}

export function chooseRoute(errand: Errand, input: RouterInput): RouteChoice | NoRoute {
  const { routes, rules, outcomes, policyOf } = input;
  const judged = routes.map((route): Judged => {
    const isAway = route.isLocal && route.closed !== null;
    const record = isAway
      ? bestRecordOf(route, errand, outcomes, rules.min_tries)
      : recordOf(route, policyOf(route), errand, outcomes, rules.min_tries);
    const candidate = { route, record, option: optionOf(route, errand) };
    return { candidate, refusals: refusalsOf(route, errand) };
  });
  const wanted = pick(
    errand,
    input,
    judged.filter(isOpenOrAway).map(({ candidate }) => candidate),
  );
  const away = judged.find((one) => one.candidate === wanted?.selected && !isOpen(one));
  const known = away === undefined ? judged : judged.map((one) => without(one, away));
  const refused = known.filter((one) => !isOpen(one)).map(refusedOf);
  const eligible = known.filter(isOpen).map(({ candidate }) => candidate);
  const picked = away === undefined ? wanted : pick(errand, input, eligible);
  if (picked === null) return { selected: null, refused, reason: whyNone(refused) };
  const { selected, basis, why } = picked;
  const reason = `${nameOf(selected.route)}: ${why}`.slice(0, MOST_REASON);
  return { errand, rule: ruleFor(errand, rules), selected, basis, reason, eligible, refused };
}

interface Judged {
  readonly candidate: Candidate;
  readonly refusals: readonly Refusal[];
}

const isOpen = ({ refusals }: Judged): boolean => refusals.length === 0;
const isOpenOrAway = (one: Judged): boolean =>
  isOpen(one) || isAwayLocal(one.candidate.route, one.refusals);
const refusedOf = ({ candidate, refusals }: Judged): Refused => ({
  route: candidate.route,
  refusals,
});

/** What is left when the model that should do it does not answer. */
function without(one: Judged, { candidate: away }: Judged): Judged {
  if (one.candidate.route.isLocal || !isOpen(one)) return one;
  const text = `${nameOf(away.route)} should do this. That it does not answer is no reason to send the work to another computer`;
  return { ...one, refusals: [{ code: "instead_of_local", text }] };
}

interface Picked {
  readonly selected: Candidate;
  readonly basis: Basis;
  readonly why: string;
}

function pick(
  errand: Errand,
  { usual, rules, goesOn = false }: RouterInput,
  eligible: readonly Candidate[],
): Picked | null {
  const [first] = eligible;
  if (first === undefined) return null;
  const take = (selected: Candidate, basis: Basis, why: string): Picked => ({
    selected,
    basis,
    why,
  });
  const { named, preference } = errand;
  if (named.routeId !== undefined) return take(first, "named", "you have chosen it");
  const known = eligible.find(({ route }) => route.routeId === usual);
  if (goesOn && known !== undefined) return take(known, "stays", STAYS);
  if (eligible.length === 1)
    return take(first, "only_one", "no other model that you allow may do this work now");
  const rule = ruleFor(errand, rules);
  const percent = `${Math.round(rule.floor * 100)} %`;
  const proven = eligible.filter(({ record }) => record !== null && record.bound >= rule.floor);
  const [best] = [...proven].sort(inOrder(preference, usual));
  if (best !== undefined) {
    const told = tellsApart(best, proven, preference, usual);
    return take(best, "proven", whyProven(best, rule, percent, told));
  }
  const lack = `no model has proven yet that it finishes ${percent} of such tasks (rule ${rule.id})`;
  if (known !== undefined) return take(known, "usual", `it is the one that you use, and ${lack}`);
  // The usual one may not do it. What stays on this computer comes first then, because it costs nothing and tells nobody.
  const nearest = eligible.find(({ route }) => route.isLocal) ?? first;
  const why = `the model that you use may not do this work now, and ${lack}`;
  return take(nearest, "first_allowed", why);
}

const STAYS = "this conversation began with it";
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

interface Aim {
  readonly order: Order;
  readonly isKnown: (one: Candidate) => boolean;
  /** What is true of the one that is ahead in this order. */
  readonly words: string;
}

const CHEAPEST: Aim = {
  order: usd,
  isKnown: ({ record }) => record !== null && record.usdPerSuccess !== null,
  words: "costs least for a finished one",
};
const SOONEST: Aim = {
  order: ms,
  isKnown: ({ record }) => record !== null && record.msPerSuccess !== null,
  words: "finishes one soonest",
};
const SUREST: Aim = { order: sure, isKnown: () => true, words: "is the surest" };

const AIMS: Readonly<Record<Preference, readonly Aim[]>> = {
  economy: [CHEAPEST, SOONEST],
  balanced: [SOONEST, CHEAPEST],
  thorough: [SUREST, CHEAPEST],
};

/** The first difference decides. When all is equal the usual one stays, and then the order of the owner. */
const inOrder =
  (preference: Preference, usual: string): Order =>
  (one, other) => {
    const stays = by(({ route }) => (route.routeId === usual ? 0 : 1));
    for (const order of [...AIMS[preference].map(({ order }) => order), stays]) {
      const difference = order(one, other);
      if (difference !== 0) return difference;
    }
    return 0;
  };

/** What has decided between the best one and the others, as a sentence for the person. */
function tellsApart(
  best: Candidate,
  proven: readonly Candidate[],
  preference: Preference,
  usual: string,
): string {
  let level = proven.filter((one) => one !== best);
  if (level.length === 0) return "It is the only one that reaches it";
  const said: string[] = [];
  for (const { order, isKnown, words } of AIMS[preference]) {
    const behind = level.filter((one) => order(best, one) !== 0);
    if (behind.length === 0) continue;
    said.push(behind.every(isKnown) ? words : `${words}, as far as anybody knows`);
    level = level.filter((one) => !behind.includes(one));
  }
  if (said.length > 0) return `Of the models that reach it, it ${said.join(", and ")}`;
  const place =
    best.route.routeId === usual ? "is the one that you use" : "comes first in your list";
  return `Nothing that is known tells the models that reach it apart, and it ${place}`;
}

const LIKE = {
  same: "tasks of this kind, language and sort of project",
  same_language: "tasks of this kind and language",
  same_class: "tasks of this kind",
} as const;

function whyProven(
  { record }: Candidate,
  rule: RouterRule,
  percent: string,
  /** What has decided between the ones that have proven it. */
  told: string,
): string {
  if (record === null) throw new TypeError("a proven route has a record");
  const { tries, verified, bound, like } = record;
  return (
    `it finished ${verified} of ${tries} ${LIKE[like]}, which proves at least ${Math.floor(bound * 100)} %. ` +
    `${percent} are asked for, because ${rule.why} (rule ${rule.id}). ${told}`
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
