/**
 * The open table of rules (plan §8.2): which share of tasks a route has to finish before it may take a kind of work. The first row that
 * fits holds. A table is used as a whole or not at all.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStrict } from "@harness/protocol";
import { FAILURE_CLASSES, type FailureClass } from "@harness/runtime";
import { RouterError } from "../errors.ts";
import { type Errand, LANGUAGES, PROJECT_SIZES, RISKS } from "./route.ts";

const TASK_CLASSES = [
  "question",
  "small_edit",
  "bug_fix",
  "feature",
  "refactor",
  "review",
  "research",
  "bulk",
] as const;

const CONDITIONS = {
  task_class: TASK_CLASSES,
  risk: RISKS,
  project_size: PROJECT_SIZES,
  language: LANGUAGES,
} as const;
type Condition = keyof typeof CONDITIONS;

export interface RouterRule {
  readonly id: string;
  readonly when: Readonly<Partial<Record<Condition, readonly string[]>>>;
  /** The lower end of the 95 % range of finished tasks that a route has to reach. */
  readonly floor: number;
  /** For people. `explain` says it. */
  readonly why: string;
}

export interface RouterRules {
  readonly format: "router_rules/1";
  readonly version: string;
  /** Fewer finished or failed tasks than this say nothing. */
  readonly min_tries: number;
  readonly rules: readonly RouterRule[];
  readonly fallback: {
    /** Other routes that one task may try. */
    readonly most: number;
    readonly wait_ms: number;
    readonly after: readonly FailureClass[];
  };
  readonly escalation: { readonly after_same_failures: number; readonly most: number };
}

const PLACE = resolve(fileURLToPath(import.meta.url), "../../../../../defaults/router/rules.json");

let shipped: RouterRules | null = null;

export function defaultRules(): RouterRules {
  shipped ??= rulesIn(readFileSync(PLACE, "utf8"), "defaults/router/rules.json");
  return shipped;
}

/** `place` is said in an error, so it is no path of the person. */
export function rulesIn(text: string, place: string): RouterRules {
  const wrong = (why: string) => new RouterError("ERR_ROUTER_RULES", `${place}: ${why}`);
  let value: unknown;
  try {
    value = parseStrict(text);
  } catch (error) {
    throw wrong(error instanceof Error ? error.message : String(error));
  }
  const table = membersOf(value, "the table", wrong, [
    "format",
    "version",
    "min_tries",
    "rules",
    "fallback",
    "escalation",
  ]);
  if (table.format !== "router_rules/1") throw wrong("format is not router_rules/1");
  if (typeof table.version !== "string" || !/^[\w.-]{1,64}$/.test(table.version))
    throw wrong("version is a short text");
  // With fewer tries the range is so wide that luck could decide.
  if (!isWhole(table.min_tries, 5, 100_000)) throw wrong("min_tries is a whole number from 5");
  if (!Array.isArray(table.rules) || table.rules.length === 0) throw wrong("rules is a list");
  const ids = new Set<string>();
  for (const rule of table.rules) {
    const { id, when, floor, why } = membersOf(rule, "a rule", wrong, [
      "id",
      "when",
      "floor",
      "why",
    ]);
    if (typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id)) throw wrong("a rule has no id");
    if (ids.has(id)) throw wrong(`two rules are called ${id}`);
    ids.add(id);
    if (typeof floor !== "number" || !(floor >= 0.5 && floor < 1))
      throw wrong(`${id}: floor is a number from 0.5 and below 1`);
    if (typeof why !== "string" || why === "" || why.length > 200)
      throw wrong(`${id}: why is a sentence for people`);
    const conditions = membersOf(when, `${id}: when`, wrong, Object.keys(CONDITIONS), true);
    for (const [name, wanted] of Object.entries(conditions)) {
      const known: readonly string[] = CONDITIONS[name as Condition];
      if (!Array.isArray(wanted) || wanted.length === 0 || !wanted.every((x) => known.includes(x)))
        throw wrong(`${id}: ${name} is a list of ${known.join(", ")}`);
    }
  }
  const last = table.rules.at(-1) as RouterRule;
  if (Object.keys(last.when).length > 0) throw wrong(`the last rule (${last.id}) fits everything`);
  const fallback = membersOf(table.fallback, "fallback", wrong, ["most", "wait_ms", "after"]);
  const { most, wait_ms, after } = fallback;
  if (!isWhole(most, 0, 3)) throw wrong("fallback.most is 0 to 3");
  if (!isWhole(wait_ms, 0, 60_000)) throw wrong("fallback.wait_ms is 0 to 60000");
  if (!Array.isArray(after) || !after.every((kind) => FAILURE_CLASSES.includes(kind)))
    throw wrong(`fallback.after is a list of ${FAILURE_CLASSES.join(", ")}`);
  const escalation = membersOf(table.escalation, "escalation", wrong, [
    "after_same_failures",
    "most",
  ]);
  if (!isWhole(escalation.after_same_failures, 2, 10))
    throw wrong("escalation.after_same_failures is 2 to 10");
  if (!isWhole(escalation.most, 0, 3)) throw wrong("escalation.most is 0 to 3");
  return value as RouterRules;
}

export function ruleFor(errand: Errand, rules: RouterRules): RouterRule {
  const facts: Readonly<Record<Condition, string>> = {
    task_class: errand.taskClass,
    risk: errand.risk,
    project_size: errand.projectSize,
    language: errand.language,
  };
  const rule = rules.rules.find(({ when }) =>
    Object.entries(when).every(([name, wanted]) => wanted?.includes(facts[name as Condition])),
  );
  if (rule === undefined) throw new RouterError("ERR_ROUTER_RULES", "no rule fits this work");
  return rule;
}

type Members = { readonly [name: string]: unknown };

function membersOf(
  value: unknown,
  what: string,
  wrong: (why: string) => RouterError,
  names: readonly string[],
  mayLack = false,
): Members {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw wrong(`${what} is no object`);
  const other = Object.keys(value).find((name) => !names.includes(name));
  if (other !== undefined) throw wrong(`${what}: "${other}" means nothing`);
  const missing = names.find((name) => !Object.hasOwn(value, name));
  if (missing !== undefined && !mayLack) throw wrong(`${what}: ${missing} is missing`);
  return value as Members;
}

const isWhole = (value: unknown, least: number, most: number): boolean =>
  Number.isInteger(value) && (value as number) >= least && (value as number) <= most;
