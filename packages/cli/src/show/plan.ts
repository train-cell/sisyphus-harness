/** What stands beside a plan, in words. An estimate is called one and says where it is from. */
import { visible } from "@harness/tools/text";
import type { Caps } from "../work/budget.ts";
import type { Estimate, PlanFacts, Range } from "../work/plan.ts";
import { limitsText } from "./contract.ts";
import { count, duration } from "./look.ts";

export function planText({ estimate, missing }: PlanFacts, caps: Caps): string {
  const { plan, work } = estimate;
  const lines = [
    plan === null
      ? `no estimate: no plan has succeeded in this project yet. It stops at ${limitsText(caps)}`
      : `estimate for this plan: ${estimateText(plan, "plan")}`,
    ...(work === null ? [] : [`estimate for the work after it: ${estimateText(work, "task")}`]),
    ...missing.map((one) => `missing: ${visible(one)}`),
    "what else is missing, the plan itself has to say",
  ];
  return lines.map((line) => `· ${line}`).join("\n");
}

const PARTS = [
  ["tokens", (value: number) => count(value, "token")],
  ["ms", duration],
  ["cost_usd", (value: number) => `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`],
] as const;

function estimateText(estimate: Estimate, what: "plan" | "task"): string {
  const known = PARTS.flatMap(([name, text]) => {
    const range: Range | null = estimate[name];
    return range === null ? [] : [{ range, text }];
  });
  const middle = known.map(({ range, text }) => text(range.middle)).join(", ");
  if (estimate.runs === 1)
    return `${middle}, as in the only ${what} that succeeded in this project`;
  const between = known.map(({ range, text }) => betweenText(text(range.least), text(range.most)));
  return `${middle}, the middle of ${count(estimate.runs, what)} that succeeded in this project (${between.join(", ")})`;
}

/** The unit stands once: 1,000 to 4,000 tokens. */
function betweenText(least: string, most: string): string {
  const unit = / tokens?$/;
  return `${unit.test(most) ? least.replace(unit, "") : least} to ${most}`;
}
