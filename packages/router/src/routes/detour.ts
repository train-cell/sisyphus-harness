/**
 * When a task goes on with another model (plan §8.2): because its provider does not answer, or because the model fails the same way again
 * and again. Both happen between two runs and never inside of one, both are said aloud, and both stay within what the first choice allowed.
 */
import type { FailureClass } from "@harness/runtime";
import type { Candidate, RouteChoice } from "./choose.ts";
import { nameOf } from "./route.ts";
import type { RouterRules } from "./rules.ts";

export interface Detour {
  readonly kind: "fallback" | "escalation";
  readonly to: Candidate;
  readonly waitMs: number;
  /** For the person, before the next model is asked. */
  readonly notice: string;
}

/** What nobody goes on with, in words for the person. */
export interface NoDetour {
  readonly to: null;
  readonly why: string;
}

const HAPPENED: Readonly<Record<FailureClass, string>> = {
  rate_limit: "takes no more requests at the moment",
  overloaded: "is overloaded",
  server_error: "has an error of its own",
  timeout: "did not answer in time",
  connection: "cannot be reached",
  cut: "broke off its answers",
};

/** `tried` holds every route that this task has had, the first one with them. */
export function fallbackFrom(
  choice: RouteChoice,
  failure: FailureClass,
  tried: readonly string[],
  rules: RouterRules,
): Detour | NoDetour {
  const { most, after, wait_ms } = rules.fallback;
  if (!after.includes(failure)) return no(`${HAPPENED[failure]}, and that is no reason to change`);
  const open = openAfter(choice, tried, most);
  if (typeof open === "string") return no(open);
  const [to] = [...open.filter(isProven(choice)), ...open];
  if (to === undefined) return no("no other model that you allow may do this work");
  const from = lastOf(choice, tried);
  return {
    kind: "fallback",
    to,
    waitMs: wait_ms,
    notice: `${from} ${HAPPENED[failure]}. The work goes on with ${nameOf(to.route)}`,
  };
}

/** `times` is how often the model has failed in the same way without anything new. */
export function escalationFrom(
  choice: RouteChoice,
  times: number,
  tried: readonly string[],
  rules: RouterRules,
): Detour | NoDetour {
  const open = openAfter(choice, tried, rules.escalation.most);
  if (typeof open === "string") return no(open);
  const from = choice.eligible.findIndex(({ route }) => route.routeId === tried.at(-1));
  const weak = choice.eligible[from]?.record ?? null;
  const isStronger = (one: Candidate, place: number): boolean => {
    if (one.record === null) return place > from;
    if (weak !== null) return one.record.bound > weak.bound;
    // Nobody has measured the one that failed. A later one has done something at least, and an earlier one has proven that it can do it.
    return place > from ? one.record.bound > 0 : isProven(choice)(one);
  };
  // The order of the owner says who is stronger, unless the finished tasks say otherwise.
  const [to] = choice.eligible.filter((one, place) => open.includes(one) && isStronger(one, place));
  if (to === undefined) return no("no stronger model that you allow may do this work");
  return {
    kind: "escalation",
    to,
    waitMs: 0,
    notice: `${lastOf(choice, tried)} failed ${times} times in the same way. ${nameOf(to.route)} takes over`,
  };
}

const no = (why: string): NoDetour => ({ to: null, why });

/** The routes that are left, or why there can be none. */
function openAfter(
  { eligible, errand }: RouteChoice,
  tried: readonly string[],
  most: number,
): readonly Candidate[] | string {
  if (errand.named.routeId !== undefined)
    return "you have named this model, so no other one is asked";
  if (tried.length > most) return "this task has had as many models as the rules allow";
  const stayedHere = eligible.some(({ route }) => route.isLocal && tried.includes(route.routeId));
  return eligible.filter(
    ({ route }) =>
      !tried.includes(route.routeId) &&
      // What was said to a model on this computer goes to no other computer by itself.
      (route.isLocal || !stayedHere),
  );
}

const isProven =
  ({ rule }: RouteChoice) =>
  ({ record }: Candidate): boolean =>
    record !== null && record.bound >= rule.floor;

function lastOf({ eligible, selected }: RouteChoice, tried: readonly string[]): string {
  const last = eligible.find(({ route }) => route.routeId === tried.at(-1)) ?? selected;
  return nameOf(last.route);
}

export interface Relay {
  readonly goal: string;
  /** What went wrong each time, as the check or the tool said it. */
  readonly failure: string;
  readonly times: number;
  /** What the first model tried, oldest first. */
  readonly tried: readonly string[];
  /** Files that it has changed. */
  readonly changed: readonly string[];
}

/** A contract holds no longer goal. */
const MOST_TEXT = 100_000;
const MOST_FAILURE = 1_500;
const MOST_LINES = 12;

/**
 * What the stronger model hears in place of the whole conversation. It is short on purpose, because the long way led nowhere. Only the task
 * is there as a whole: a part of it would be another task.
 */
export function relayText({ goal, failure, times, tried, changed }: Relay): string {
  const list = (lead: string, lines: readonly string[]) =>
    lines.length === 0
      ? []
      : [
          lead,
          ...lines.slice(-MOST_LINES).map((line) => `- ${cut(line, 200)}`),
          ...(lines.length > MOST_LINES ? [`- and ${lines.length - MOST_LINES} before them`] : []),
        ];
  const about = [
    "",
    `Another model worked on it and failed ${times} times in the same way:`,
    cut(failure, MOST_FAILURE),
    ...list("It had tried:", tried),
    ...list("Files that are changed already:", changed),
    "",
    "Look at the files as they are now, find the cause, and do not repeat what was tried.",
  ].join("\n");
  return `Task: ${taskIn(goal, MOST_TEXT - [...about].length)}\n${about}`;
}

/** For the words around the task and the ones that say what is missing. */
const FRAME = 100;

function taskIn(goal: string, most: number): string {
  const missing = [...goal.trim()].length - (most - FRAME);
  if (missing <= 0) return goal.trim();
  return `${cut(goal, most - FRAME)}\n[The last ${missing.toLocaleString("en-US")} letters of the task are missing here.]`;
}

const cut = (text: string, most: number): string => {
  const signs = [...text.trim()];
  return signs.length <= most ? signs.join("") : `${signs.slice(0, most - 1).join("")}…`;
};
