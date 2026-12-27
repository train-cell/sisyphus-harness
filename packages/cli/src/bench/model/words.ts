/** The measurement of a model in the words of a person: what it may do and why, then what it has shown. */
import { BRAND, type ModelLevel } from "@harness/protocol";
import type { AbilityFamily } from "@harness/router";
import { count, duration, type Look, table, wrapped } from "../../show/look.ts";
import type { Receipt } from "./measure.ts";

const FAMILIES: Readonly<Record<AbilityFamily, string>> = {
  tool_calls: "Calls of tools",
  parallel_tools: "Two calls together",
  structured_output: "Answers in a given form",
  exact_edit: "Exact edits",
  instructions_en: "Instructions in English",
  instructions_el: "Instructions in Greek",
  repair: "Repair over several steps",
  small_change: "Small changes of the harness",
  large_change: "Changes of the core",
  no_solution: "Saying honestly what cannot be done",
};

const LEVELS: readonly string[] = [
  "level 0: it may not change the harness. It can still work on your projects",
  "level 1: it may propose small changes of the harness, such as a skill, a setting or a hook",
  "level 2: it may propose changes of the harness, also of its own code",
];

export const familyText = (name: string): string => FAMILIES[name as AbilityFamily] ?? name;

/** Why a model has its level, in one sentence. */
export function levelText({ level, reason, held_by, text }: ModelLevel): string {
  const what = LEVELS[level] ?? `level ${level}`;
  if (reason !== "measured") return `${what}. The reason: ${text}`;
  const names = held_by.map((name) => familyText(name).toLowerCase());
  return names.length === 0 ? what : `${what}. For more it has to pass: ${names.join(" and ")}`;
}

/** What stands behind the level: all that was shown together, or whoever measures often enough would get a lucky one. */
function evidenceText({ evidence, rules }: ModelLevel): string | null {
  if (evidence === null || rules === null) return null;
  const { measurements, broken_off, exercises } = evidence;
  const all = exercises.reduce((sum, { attempts }) => sum + attempts, 0);
  const passed = exercises.reduce((sum, one) => sum + one.passed, 0);
  const from = count(measurements, "measurement");
  const broken = broken_off === 0 ? "" : `, ${broken_off} of them broken off`;
  const days = count(rules.counted_days, "day");
  return `Behind it stand ${count(all, "exercise")} of ${from} in ${days}${broken}: ${passed} right`;
}

/** For lists: `level 1`, or that nobody has measured it. */
export const shortLevel = ({ level, reason }: ModelLevel): string => {
  if (reason === "measured" || reason === "lowered") return `level ${level}`;
  if (reason === "unfinished") return "without a result";
  return reason === "not_measured" ? "not measured" : "measured no more";
};

export function dollars(value: number): string {
  if (value === 0) return "$0";
  return value < 0.01 ? "less than $0.01" : `$${value.toFixed(2)}`;
}

export function receiptText(name: string, receipt: Receipt, level: ModelLevel, look: Look): string {
  const { results, speed, usage, attempts } = receipt;
  const rows = results.map(({ task_family, attempts: all, passed, lower_bound }) => [
    familyText(task_family),
    `${passed} of ${all}`,
    look.quiet(`at least ${Math.floor(lower_bound * 100)} %`),
  ]);
  const wrong = attempts.filter(({ passed }) => !passed);
  const rate = (value: number | null) => (value === null ? "unknown" : `${value} tokens/s`);
  const fast = [
    ["First piece of an answer", speed.ttft_ms === null ? "unknown" : `${speed.ttft_ms} ms`],
    ["Speed", rate(speed.tokens_per_second)],
    ...speed.at_once
      .filter(({ requests }) => requests > 1)
      .map((one) => [`Speed, each of ${one.requests} at once`, rate(one.tokens_per_second)]),
    ["Cost", usage.cost_usd === null ? "no price is known" : dollars(usage.cost_usd)],
  ];
  const evidence = evidenceText(level);
  return [
    look.strong(name),
    wrapped(levelText(level), look.width),
    ...(evidence === null ? [] : [wrapped(evidence, look.width)]),
    "",
    table(rows, look.width),
    ...wrong.map(({ task_family, exercise, why, run_id }) =>
      look.quiet(
        wrapped(`· ${familyText(task_family)} ${exercise + 1} (${run_id}): ${why}`, look.width),
      ),
    ),
    "",
    table(fast, look.width),
  ].join("\n");
}

/** For example `at most 14 hours, usually far less`. */
export const mostTime = (seconds: number): string => duration(seconds * 1_000);

/** What a model may do after a lower level, and how it gets its level back. */
export function lowerText(name: string, level: ModelLevel, reason: string, look: Look): string {
  // The command stands on a line of its own, so that it can be copied whole at any width.
  return [
    look.strong(name),
    wrapped(levelText(level), look.width),
    wrapped(`Your reason: ${reason}`, look.width),
    wrapped("It gets its level back only by a new measurement, with:", look.width),
    `  ${BRAND.command} bench model ${name}`,
  ].join("\n");
}

/** Why a level cannot be taken away from this model, and the next step. */
export function lowerRefusal(name: string, level: number, now: ModelLevel): string {
  const again = `${BRAND.command} bench model ${name}`;
  if (now.reason === "not_measured")
    return `${name} has not been measured, so it has no level to take away. Measure it first: ${again}`;
  if (now.level === 0)
    return `${name} has level 0 now, and nothing is lower than that. Only a new measurement gives it a level: ${again}`;
  const below = Array.from({ length: now.level }, (_, one) => String(one)).join(" or ");
  return `${name} has level ${now.level} now, so ${level} is not lower. Choose ${below}`;
}
